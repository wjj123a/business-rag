// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/admin#/tickets"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { App } from 'antd'
import TicketAdmin from '../src/TicketAdmin'
import GuideAdmin from '../src/GuideAdmin'
import { saveToken } from '../src/api'
import type { Ticket, Candidate } from '../src/ticketTypes'

const now = '2026-12-05T11:00:00Z'
let tickets: Ticket[],
  candidates: Candidate[],
  posts: { path: string; body: Record<string, unknown> }[]
let fail = false
const readStyle = window.getComputedStyle.bind(window)
beforeEach(() => {
  tickets = [
    {
      id: 'ticket1',
      kind: 'unknown',
      question: '团购支持刺绣吗',
      status: 'open',
      created_at: now,
      updated_at: now,
      messages: [],
      confirmed: false,
      assignee: null,
      feedback: null,
      answer: '暂时没有依据',
      turn_id: 't1',
      product_id: null,
    },
  ]
  candidates = []
  posts = []
  fail = false
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('getComputedStyle', (el: Element) => readStyle(el))
  saveToken('merchant-token')
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    expect(url.pathname.startsWith('/api/merchant/s/')).toBe(true)
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer merchant-token')
    const path = url.pathname.slice('/api/merchant/s/'.length)
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body))
      posts.push({ path, body })
      if (fail) return Response.json({ detail: '网络异常，请重试' }, { status: 503 })
      if (path === 'guide/tickets/ticket1') {
        tickets[0].assignee = '店员'
        tickets[0].status = body.action === 'claim' ? 'active' : 'waiting'
        if (body.text)
          tickets[0].messages.push({ role: 'merchant', text: body.text, created_at: now })
        return Response.json(tickets[0])
      }
      if (path === 'guide/tickets/ticket1/candidates') {
        candidates.push({
          ...body,
          id: 'c1',
          ticket_id: 'ticket1',
          version: 1,
          status: 'pending',
          author: '店员',
          reviewer: null,
          note: '',
          created_at: now,
          updated_at: now,
          hits: 0,
        })
        return Response.json(candidates[0])
      }
      if (path === 'guide/candidates/c1') {
        candidates[0].status = body.action === 'publish' ? 'published' : 'withdrawn'
        return Response.json(candidates[0])
      }
      if (path === 'returns/a1') return Response.json(tickets[0].after_sale)
    }
    if (path === 'guide/tickets') return Response.json(tickets)
    if (path === 'guide/candidates') return Response.json(candidates)
    if (path === 'products') return Response.json([])
    if (path === 'guide')
      return Response.json({
        code: 'main',
        products: [],
        media: [],
        versions: [],
        excerpts: [
          {
            id: 'e',
            title: '可公开问题',
            text: '旧版文字',
            candidate_id: 'c1',
            active: false,
            product_id: null,
            version_id: null,
            builtin: false,
            source_ok: true,
          },
        ],
      })
    if (path === 'guide/handoffs')
      return Response.json([
        {
          id: 'request',
          username: '顾客',
          question: '留言',
          ticket_id: 'ticket1',
          created_at: now,
          status: 'open',
          reply: '',
        },
      ])
    if (path === 'guide/ticket-stats')
      return Response.json({
        total: 4,
        resolved: 2,
        confirmed: 1,
        positive: 3,
        negative: 1,
        handoffs: 0,
        first_contact_resolved: 1,
        repeat_hits: 3,
        by_reason: { unknown: 4 },
        clusters: [{ question: '刺绣服务', count: 2, ticket_ids: ['ticket1'] }],
      })
    throw Error(path)
  })
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})
const show = (query = '') =>
  render(
    <App>
      <TicketAdmin shopId="s" query={query} />
    </App>,
  )
it('opens only unclaimed tickets from the all-time overview queue', async () => {
  tickets.push({ ...tickets[0], id: 'closed', question: '已经关闭的工单', status: 'resolved' })
  show('status=open')
  expect(
    (await screen.findByRole('button', { name: /待受理工单/ })).getAttribute('aria-pressed'),
  ).toBe('true')
  expect(screen.queryByText('已经关闭的工单')).toBeNull()
  expect(screen.getAllByText(tickets[0].question).length).toBeGreaterThan(0)
})

it('routes reviewed excerpts and migrated handoffs through the ticket desk', async () => {
  render(
    <App>
      <GuideAdmin shopId="s" />
    </App>,
  )
  expect((await screen.findByText('查看审核与版本')).closest('a')?.getAttribute('href')).toBe(
    '#/tickets?candidate=c1',
  )
  expect(screen.queryByRole('button', { name: /发\s*布/ })).toBeNull()
  fireEvent.click(screen.getByText('人工请求'))
  expect((await screen.findByText('打开工单')).closest('a')?.getAttribute('href')).toBe(
    '#/tickets?ticket=ticket1',
  )
  expect(screen.queryByText('站内回复并标为已处理')).toBeNull()
}, 15000)
const click = async (label: string) => fireEvent.click(await screen.findByText(label))
const input = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
it('keeps the ticket after claiming, retries the same reply and requires explicit approval before publication', async () => {
  show()
  await click('待受理工单')
  await click('接管工单')
  await screen.findByText(/处理人 店员/)
  input('回复顾客', '请联系店铺说明数量。')
  fail = true
  await click('发送回复')
  await waitFor(() => expect(posts).toHaveLength(2))
  fail = false
  await waitFor(() =>
    expect((screen.getByRole('button', { name: '发送回复' }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  )
  await click('发送回复')
  await screen.findByText('请联系店铺说明数量。')
  expect(posts[1]).toEqual(posts[2])
  expect(posts[2].body.request_key).toMatch(/^[a-f0-9-]{36}$/)
  await click('整理候选答案')
  await screen.findByLabelText('公开答案')
  expect((screen.getByLabelText('公开答案') as HTMLTextAreaElement).value).toBe('')
  input('公开问题', '团购刺绣如何申请')
  input('公开答案', '请先向店铺说明数量和图案。')
  await click('提交审核')
  const publish = await screen.findByRole('button', { name: '审核并发布' })
  expect((publish as HTMLButtonElement).disabled).toBe(true)
  expect(posts[3]).toEqual({
    path: 'guide/tickets/ticket1/candidates',
    body: { title: '团购刺绣如何申请', text: '请先向店铺说明数量和图案。', product_id: null },
  })
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(publish)
  await click('撤回发布')
  expect(posts[4].body).toEqual({ action: 'publish', reviewed: true, note: '' })
  expect(posts).toHaveLength(5)
  await click('确认撤回')
  await waitFor(() => expect(posts[5].body.action).toBe('withdraw'))
}, 20000)

it('opens a cluster and keeps a missing or cross-shop deep link from targeting another ticket', async () => {
  tickets.push({ ...tickets[0], id: 'ticket2', question: '别的问题' })
  show('ticket=missing')
  await screen.findByText(/离开当前列表/)
  expect(screen.queryByText('发送回复')).toBeNull()
  await click('问题分析')
  expect(await screen.findByText('25%')).toBeTruthy()
  await click('刺绣服务')
  await screen.findByText('相似问题 · 刺绣服务')
  expect(
    within(screen.getByRole('region', { name: '工单列表' })).queryByText('别的问题'),
  ).toBeNull()
}, 15000)

it('requires receipt confirmation and sends the expected return stage instead of closing a sale as a normal ticket', async () => {
  tickets[0].kind = 'return'
  tickets[0].after_sale = {
    id: 'a1',
    ticket_id: 'ticket1',
    order_id: 'order1',
    kind: 'return',
    status: 'returned',
    amount: 37900,
    reason: '尺寸不合适',
    items: [{ sku: 'B2001-02', name: '远途', label: '岩黑', quantity: 1 }],
    note: '',
    created_at: now,
  }
  show('ticket=ticket1')
  await screen.findByText('¥379.00')
  expect(screen.queryByText('标为已解决')).toBeNull()
  await click('收货并模拟退款')
  expect(posts).toHaveLength(0)
  await click('确认模拟退款')
  await waitFor(() =>
    expect(posts).toEqual([
      { path: 'returns/a1', body: { action: 'complete', expected_status: 'returned', note: '' } },
    ]),
  )
}, 15000)
