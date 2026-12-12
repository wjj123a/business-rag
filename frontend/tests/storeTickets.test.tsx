// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import Store from '../src/store/Store'
import { client, type Order, type AfterSale } from '../src/store/shop'
import type { Ticket, Turn } from '../src/store/guideApi'

const now = '2026-12-05T11:25:00Z'
const guestQuestion = '能否定制背包刺绣？'
const buyer = { id: 'buyer', username: '测试顾客' }
const row = {
  name: '远途背包',
  sku: 'B2001-02',
  label: '岩黑',
  quantity: 1,
  price: 39900,
  image: '/bag.webp',
}
let order: Order
let ticket: Ticket
let turn: Turn
let lost = false
const calls: { path: string; headers: Headers; method: string; body: any }[] = []
function setup(path: string, signed = false) {
  if (signed) client('sample').save('signed')
  history.replaceState(null, '', '/shop/sample#/' + path)
  render(<Store />)
}
beforeEach(() => {
  sessionStorage.clear()
  calls.length = 0
  lost = false
  order = {
    id: 'order1',
    created_at: now,
    status: 'shipped',
    recipient: '演示',
    address: '演示',
    subtotal: 39900,
    discount: 2000,
    total: 37900,
    items: [row],
    events: [],
  }
  ticket = {
    id: 'ticket01',
    question: guestQuestion,
    kind: 'unknown',
    status: 'open',
    created_at: now,
    updated_at: now,
    messages: [],
    confirmed: false,
  }
  turn = {
    id: 'turn1',
    created_at: now,
    question: guestQuestion,
    answer: '缺少依据',
    mode: 'unknown',
    comparison: null,
    sources: [],
    products: [],
    media: [],
    ticket,
  }
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options: RequestInit) => {
      const path = url.replace(/^\/api\/store\/sample/, '')
      const body = options.body ? JSON.parse(String(options.body)) : null
      const method = options.method || 'GET'
      calls.push({ path, method, body, headers: new Headers(options.headers) })
      if (!path) return Response.json({ id: 'shop', code: 'sample', name: '户外' })
      if (path === '/me') return Response.json(buyer)
      if (path === '/cart') return Response.json([])
      if (path === '/guide/sessions') return Response.json([])
      if (path === '/guide/sessions/s1') return Response.json([turn])
      if (path === '/guide/ask')
        return new Response(
          [
            { type: 'start', session_id: 's1' },
            { type: 'done', turn },
          ]
            .map((x) => JSON.stringify(x))
            .join('\n'),
        )
      if (path === '/guide/turns/turn1/feedback' && method === 'PUT') {
        turn = { ...turn, feedback: body, ticket }
        return Response.json({ feedback: body, ticket })
      }
      if (path === '/guide/tickets') return Response.json([ticket])
      if (path === '/guide/tickets/ticket01') {
        if (body) {
          if (lost) {
            lost = false
            throw Error('lost')
          }
          ticket =
            body.action === 'resolve'
              ? { ...ticket, status: 'resolved', confirmed: true }
              : {
                  ...ticket,
                  status: 'active',
                  confirmed: false,
                  messages: [
                    ...ticket.messages,
                    { role: 'customer', created_at: now, text: body.text },
                  ],
                }
          turn.ticket = ticket
        }
        return Response.json(ticket)
      }
      if (path === '/orders/order1') return Response.json(order)
      if (path === '/orders/order1/receive?case_id=sale') {
        order = { ...order, status: 'completed' }
        return Response.json(order)
      }
      if (path === '/orders/order1/returns') {
        const sale: AfterSale = {
          id: 'sale',
          order_id: 'order1',
          ticket_id: ticket.id,
          kind: body.kind,
          status: 'requested',
          reason: body.reason,
          amount: body.kind === 'return' ? order.total : 0,
          items: order.items,
          note: '',
          created_at: now,
        }
        order = { ...order, after_sale: sale }
        ticket = { ...ticket, kind: body.kind, after_sale: sale }
        return Response.json(sale)
      }
      if (path === '/returns/sale') {
        const sale: AfterSale = {
          ...order.after_sale!,
          status: body.action === 'send' ? 'returned' : 'cancelled',
        }
        order = { ...order, after_sale: sale }
        ticket = { ...ticket, after_sale: sale }
        return Response.json(sale)
      }
      throw Error('unexpected ' + path)
    }),
  )
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})
const click = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole('button', { name }))
async function ask() {
  fireEvent.change(await screen.findByLabelText('咨询问题'), { target: { value: guestQuestion } })
  await click('发送问题')
}

it('shows an automatic ticket in guest history, carries the same guest credential and retries a lost message with the same key', async () => {
  setup('guide')
  await ask()
  await screen.findByText(/已自动建单/)
  ticket.messages = [{ role: 'merchant', text: '可选刺绣颜色', created_at: now }]
  await click(/人工工单/)
  await screen.findByText('可选刺绣颜色')
  fireEvent.change(screen.getByLabelText('给商家留言'), { target: { value: '请给我色卡' } })
  turn.ticket = {
    ...ticket,
    messages: [...ticket.messages, { role: 'merchant', text: '另有蓝色可选', created_at: now }],
  }
  fireEvent(window, new Event('pageshow'))
  await screen.findByText('另有蓝色可选')
  expect((screen.getByLabelText('给商家留言') as HTMLTextAreaElement).value).toBe('请给我色卡')
  lost = true
  await click('发送给商家')
  await screen.findByRole('alert')
  await click('发送给商家')
  await screen.findByText('请给我色卡')
  const posted = calls.filter((c) => c.path.endsWith('/ticket01') && c.body)
  expect(posted).toHaveLength(2)
  expect(posted[0].body.request_key).toBeTruthy()
  expect(posted[1].body).toEqual(posted[0].body)
  await click('确认已解决')
  await screen.findByText('你已确认问题解决。')
  fireEvent.change(screen.getByLabelText(/仍需帮助/), { target: { value: '还能调整字体吗' } })
  await click('重新打开并留言')
  await screen.findByText('还能调整字体吗')
  const guideCalls = calls.filter((c) => c.path.startsWith('/guide/'))
  expect(guideCalls[0].headers.get('X-Guest-ID')).toBeTruthy()
  expect(
    guideCalls.every(
      (c) =>
        c.headers.get('X-Guest-ID') === guideCalls[0].headers.get('X-Guest-ID') &&
        !c.headers.has('Authorization'),
    ),
  ).toBe(true)
})

it('submits optional negative reasons, displays the returned thread and supports correcting a rating without closing the ticket', async () => {
  turn = { ...turn, mode: 'model', ticket: null }
  ticket.kind = 'negative'
  setup('guide', true)
  await ask()
  await click('没解决')
  await click('缺少细节')
  await click('提交反馈')
  await screen.findByText('已收到反馈')
  expect(screen.getByRole('button', { name: '没解决' }).getAttribute('aria-pressed')).toBe('true')
  await click('有帮助')
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '有帮助' }).getAttribute('aria-pressed')).toBe(
      'true',
    ),
  )
  const ratings = calls.filter((c) => c.path.endsWith('/feedback'))
  expect(ratings.map((c) => c.body)).toEqual([
    { rating: 'down', reason: '缺少细节' },
    { rating: 'up', reason: '' },
  ])
  expect(
    ratings.every(
      (c) => c.headers.get('Authorization') === 'Bearer signed' && !c.headers.has('X-Guest-ID'),
    ),
  ).toBe(true)
  expect(screen.getByText('待商家处理')).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: '我的工单' }))
  fireEvent.click(await screen.findByRole('link', { name: new RegExp(guestQuestion) }))
  await screen.findByRole('heading', { name: '工单详情' })
  await screen.findByLabelText('给商家留言')
})

it('does not offer to forward a private handoff through feedback before confirmation', async () => {
  turn = {
    ...turn,
    mode: 'agent',
    ticket: null,
    action: {
      id: 'a',
      title: '提交人工留言',
      summary: '确认后发送给本店',
      status: 'pending',
      expires_at: now,
      result: '',
    },
  }
  setup('guide', true)
  await ask()
  await screen.findByText('确认后发送给本店')
  expect(screen.queryByText('没解决')).toBeNull()
})

it('requests a whole-order return after explicit confirmation, blocks receipt, and links the order to its support thread', async () => {
  setup('orders/order1', true)
  await click('申请退换货')
  const form = within(screen.getByRole('dialog'))
  expect(form.getByText(/模拟退回整单实付 ¥379/)).toBeTruthy()
  expect((form.getByText('确认提交申请') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(form.getByLabelText('申请原因'), { target: { value: '背带不合适' } })
  expect(calls.some((c) => c.path.endsWith('/returns'))).toBe(false)
  await click('确认提交申请')
  const link = await screen.findByRole('link', { name: '查看售后工单' })
  expect(screen.queryByRole('button', { name: '确认收货' })).toBeNull()
  expect(calls.find((c) => c.path.endsWith('/returns'))?.body).toMatchObject({
    kind: 'return',
    reason: '背带不合适',
    request_key: expect.stringMatching(/^[a-f\d-]{36}$/),
  })
  fireEvent.click(link)
  await screen.findByRole('heading', { name: '工单详情' })
  const orderLink = await screen.findByRole('link', { name: /售后进度/ })
  expect(orderLink.getAttribute('href')).toBe('#/orders/order1')
  expect(screen.queryByRole('button', { name: '确认已解决' })).toBeNull()
  fireEvent.click(orderLink)
  await click('撤销申请')
  await click('确认撤销')
  await screen.findByRole('button', { name: '确认收货' })
})

it('offers same-spec exchange and simulated return shipping once approved', async () => {
  setup('orders/order1', true)
  await click('申请退换货')
  fireEvent.click(screen.getByLabelText('同规格换新'))
  fireEvent.change(screen.getByLabelText('申请原因'), { target: { value: '扣件损坏' } })
  await click('确认提交申请')
  await screen.findByText('撤销申请')
  expect(order.after_sale!.kind).toBe('exchange')
  order.after_sale!.status = 'approved'
  await click('刷新订单')
  await click('模拟寄回')
  await click('确认模拟寄回')
  await screen.findByText('已模拟寄回，等待商家确认收件。')
  expect(calls.find((c) => c.path === '/returns/sale')?.body).toEqual({ action: 'send' })
  expect(screen.queryByText('撤销申请')).toBeNull()
  order.after_sale!.status = 'completed'
  await click('刷新订单')
  await click('确认收货')
  const confirmation = within(screen.getByRole('dialog'))
  expect(confirmation.getByText(/本次换新补发/)).toBeTruthy()
  fireEvent.click(confirmation.getByRole('button', { name: '确认收货' }))
  await waitFor(() =>
    expect(calls.some((c) => c.path === '/orders/order1/receive?case_id=sale')).toBe(true),
  )
})
