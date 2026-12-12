// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/admin#/guide"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { App } from 'antd'
import GuideAdmin from '../src/GuideAdmin'
import { saveToken } from '../src/api'

const data = {
  code: 'main',
  versions: [],
  products: [{ id: 'p', code: 'A1001', name: '背包', active: true }],
  excerpts: [],
  media: [
    { id: 'm', kind: 'video', caption: '背负系统', product_id: 'p', active: false, builtin: true },
  ],
}
beforeEach(() => {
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
  const readStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (el: Element) => readStyle(el))
  saveToken('staff')
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

it('requires fresh approval after each edit and submits only the public copy', async () => {
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (url: URL, opts: RequestInit) => {
    expect(new Headers(opts.headers).get('Authorization')).toBe('Bearer staff')
    if (url.pathname.endsWith('/excerpts')) {
      writes.push(JSON.parse(String(opts.body)))
      return Response.json({ id: 'e' })
    }
    return Response.json(data)
  })
  render(
    <App>
      <GuideAdmin shopId="s" />
    </App>,
  )
  expect((await screen.findByText('体验客服')).closest('a')?.getAttribute('href')).toBe('/chat')
  fireEvent.click(await screen.findByText('新增对客知识'))
  fireEvent.change(await screen.findByPlaceholderText(/轻行背包/), {
    target: { value: '适用范围' },
  })
  const text = screen.getByPlaceholderText(/写清适用商品/)
  fireEvent.change(text, { target: { value: '待核实' } })
  const confirm = screen.getByRole('checkbox')
  const submit = screen.getByRole('button', { name: '审核并发布' }) as HTMLButtonElement
  expect(submit.disabled).toBe(true)
  fireEvent.click(confirm)
  expect(submit.disabled).toBe(false)
  fireEvent.change(text, { target: { value: '适合通勤' } })
  expect(submit.disabled).toBe(true)
  fireEvent.click(confirm)
  fireEvent.click(submit)
  await waitFor(() =>
    expect(writes).toEqual([
      { title: '适用范围', text: '适合通勤', reviewed: true, product_id: null, chunk_id: null },
    ]),
  )
}, 20000)

it('requires confirmation before publishing media, and links to the selected branch', async () => {
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (url: URL, opts: RequestInit) => {
    if (opts.method === 'PATCH') {
      writes.push([url.pathname, JSON.parse(String(opts.body))])
      return Response.json({ active: true })
    }
    return Response.json({ ...data, code: 'branch' })
  })
  render(
    <App>
      <GuideAdmin shopId="s" />
    </App>,
  )
  expect((await screen.findByText('体验客服')).closest('a')?.getAttribute('href')).toBe(
    '/shop/branch#/guide',
  )
  fireEvent.click(screen.getByText(/商品素材 · 1/))
  expect(await screen.findByText('背负系统')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /发\s*布/ }))
  expect(writes).toHaveLength(0)
  fireEvent.click(await screen.findByText('确认发布'))
  await waitFor(() => expect(writes).toEqual([['/api/merchant/s/guide/media/m', { active: true }]]))
}, 20000)

it('shows only the trace projection and replies to an explicit handoff in the current shop', async () => {
  const calls: string[] = []
  const created_at = '2026-12-05T10:00:00Z'
  const item = {
    id: 'request1',
    created_at,
    username: '小星',
    question: '请帮忙核对规格',
    status: 'open',
    reply: '',
  }
  vi.stubGlobal('fetch', async (url: URL, opts: RequestInit) => {
    calls.push(url.pathname)
    expect(new Headers(opts.headers).get('Authorization')).toBe('Bearer staff')
    if (url.pathname.endsWith('/runs'))
      return Response.json([
        {
          id: 'run1',
          created_at,
          status: 'ok',
          total_ms: 812,
          usage: { total_tokens: 93 },
          secret: 'unrendered',
          steps: [{ name: '查询商品', status: 'ok', detail: '已核对规格', ms: 8, round: 1 }],
        },
      ])
    if (url.pathname.endsWith('/handoffs')) return Response.json([item])
    if (url.pathname.endsWith('/handoffs/request1')) {
      expect(opts.method).toBe('POST')
      const body = JSON.parse(String(opts.body))
      expect(body).toEqual({ reply: '可选择岩黑款。' })
      return Response.json({ ...item, ...body, status: 'handled' })
    }
    return Response.json(data)
  })
  render(
    <App>
      <GuideAdmin shopId="s" />
    </App>,
  )
  fireEvent.click(await screen.findByText('运行轨迹'))
  fireEvent.click(await screen.findByText('执行明细'))
  expect(screen.getByText('已核对规格').closest('details')?.open).toBe(true)
  expect(screen.getByText(/总计 93/)).toBeTruthy()
  expect(screen.queryByText(/unrendered/)).toBeNull()
  fireEvent.click(screen.getByText('人工请求'))
  await screen.findByText('请帮忙核对规格')
  fireEvent.change(screen.getByLabelText('回复 小星'), { target: { value: '可选择岩黑款。' } })
  fireEvent.click(screen.getByText('站内回复并标为已处理'))
  await screen.findByText('已处理')
  expect(screen.getByText('可选择岩黑款。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '站内回复并标为已处理' })).toBeNull()
  expect(calls.every((path) => path.startsWith('/api/merchant/s/guide'))).toBe(true)
}, 20000)
