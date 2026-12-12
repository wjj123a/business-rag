// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/shop/forest"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import Store from '../src/store/Store'
import { client, type Order } from '../src/store/shop'

const now = '2026-12-10T03:25:00Z'
const baseOrder: Order = {
  id: 'paid-1',
  status: 'paid',
  created_at: now,
  recipient: '测试收件人',
  address: '本地测试地址',
  discount: 2000,
  subtotal: 25900,
  total: 23900,
  items: [
    {
      name: '山野双肩包',
      image: '/store-media/01.webp',
      sku: 'XA-01',
      label: '森绿',
      quantity: 1,
      price: 25900,
    },
  ],
  events: [{ status: 'paid', created_at: now, note: '模拟支付成功，等待商家发货' }],
}
const sale: Order = {
  ...baseOrder,
  id: '00000000ab12cd34',
  status: 'shipped',
  items: [{ ...baseOrder.items[0], name: '山地外套', sku: 'XB-02' }],
  after_sale: {
    id: 'sale',
    ticket_id: 'ticket',
    order_id: '00000000ab12cd34',
    kind: 'return',
    status: 'approved',
    reason: '不合适',
    amount: 23900,
    items: [],
    note: '',
    created_at: now,
  },
}
let orders: Order[]
const calls: { path: string; method: string; auth: string | null }[] = []
let preference: string
let failOrders: boolean
let failRefund: boolean
beforeEach(() => {
  history.replaceState(null, '', '/shop/forest#/account')
  client('forest').save('buyer-at-forest')
  calls.length = 0
  preference = '通勤'
  orders = [baseOrder, sale]
  failOrders = false
  failRefund = false
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.replace(/^\/api\/store\/forest/, '')
    const method = init.method || 'GET'
    calls.push({ path, method, auth: new Headers(init.headers).get('Authorization') })
    if (!path) return Response.json({ name: '山野分店', code: 'forest', id: 's' })
    if (path === '/me') return Response.json({ username: '林间客', id: 'buyer' })
    if (path === '/cart' || path === '/guide/sessions') return Response.json([])
    if (path === '/guide/tickets')
      return Response.json([
        { status: 'waiting', confirmed: false },
        { status: 'resolved', confirmed: true },
      ])
    if (path === '/guide/memory') {
      if (method === 'PUT') preference = JSON.parse(init.body as string).preference
      return Response.json({ preference, expires_at: null })
    }
    if (path === '/orders') {
      if (failOrders) return Response.json({ detail: '暂时无法读取订单' }, { status: 503 })
      return Response.json(orders)
    }
    if (path === '/orders/paid-1/refund' && method === 'POST') {
      orders[0] = { ...baseOrder, status: 'refunded' }
      if (failRefund) throw new Error('reply lost')
      return Response.json(orders[0])
    }
    const order = orders.find((o) => path === '/orders/' + o.id)
    if (order) return Response.json(order)
    return Response.json({ detail: '未知接口' }, { status: 404 })
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

it('links to scoped order filters, counts unresolved tickets and edits the existing customer preference', async () => {
  render(<Store />)
  await screen.findByText('林间客')
  expect(within(screen.getByRole('main')).getByText('山野分店')).toBeTruthy()
  await screen.findByText('1 条等待你回复')
  expect(screen.getByRole('link', { name: '待发货，1 笔' }).getAttribute('href')).toBe(
    '#/orders?status=paid',
  )
  expect(screen.getByRole('link', { name: '售后中，1 笔' }).getAttribute('href')).toBe(
    '#/orders?status=after_sale',
  )
  expect(calls.some((r) => r.path === '/guide/memory')).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: /选购偏好/ }))
  const text = await screen.findByDisplayValue('通勤')
  fireEvent.change(text, { target: { value: '通勤与徒步' } })
  fireEvent.click(screen.getByText('保存偏好'))
  await screen.findByText('已保存选购偏好。')
  expect(preference).toBe('通勤与徒步')
  expect(
    calls
      .filter((r) => r.path.startsWith('/guide/'))
      .every((r) => r.auth === 'Bearer buyer-at-forest'),
  ).toBe(true)
})

it('distinguishes a failed request from zero orders and keeps service links usable', async () => {
  failOrders = true
  render(<Store />)
  await screen.findByText('暂时无法读取订单')
  expect(screen.queryByText('还没有订单')).toBeNull()
  expect(screen.getByRole('link', { name: /我的工单/ }).getAttribute('href')).toBe('#/tickets')
  failOrders = false
  orders = []
  fireEvent.click(screen.getByText('重试'))
  await screen.findByText('还没有订单')
  expect(screen.getByRole('link', { name: '去挑选装备' }).getAttribute('href')).toBe('#/browse')
})

it('restores the selected status and search across detail navigation without leaking the shipping address into the list', async () => {
  history.replaceState(null, '', '#/orders?status=after_sale')
  render(<Store />)
  await screen.findByText('山地外套')
  expect(screen.queryByText('山野双肩包')).toBeNull()
  expect(screen.queryByText(/本地测试地址/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '全部' }))
  fireEvent.change(screen.getByLabelText('搜索订单'), { target: { value: 'xa-01' } })
  expect(screen.queryByText('山地外套')).toBeNull()
  expect(screen.getByText('¥239')).toBeTruthy()
  const link = screen.getByRole('link', { name: '订单详情' })
  expect(link.getAttribute('href')).toBe('#/orders/paid-1?q=xa-01')
  fireEvent.click(link)
  await screen.findByRole('heading', { name: '订单详情' })
  await screen.findByText('实付金额')
  expect(
    screen.getByRole('list', { name: '订单进度' }).querySelector('[aria-current]')?.textContent,
  ).toBe('付款')
  fireEvent.click(within(screen.getByRole('main')).getByRole('link', { name: '我的订单' }))
  expect(((await screen.findByLabelText('搜索订单')) as HTMLInputElement).value).toBe('xa-01')
})

it('prefills only the selected order reference for consultation, never auto-sends it', async () => {
  history.replaceState(null, '', '#/orders')
  render(<Store />)
  const order = await screen.findByRole('article', { name: '订单 00000000ab12cd34' })
  fireEvent.click(screen.getByLabelText('打开智能客服'))
  fireEvent.change(await screen.findByLabelText('咨询问题'), {
    target: { value: '待编辑的商品咨询' },
  })
  fireEvent.click(screen.getByLabelText('关闭智能客服'))
  fireEvent.click(within(order).getByRole('button', { name: '咨询订单' }))
  const input = (await screen.findByLabelText('咨询问题')) as HTMLTextAreaElement
  await waitFor(() => expect(input.value).toContain('ab12cd34'))
  expect(input.value).not.toMatch(/00000000|paid-1|本地测试地址|测试收件人/)
  const note = input.value + '谢谢'
  fireEvent.change(input, { target: { value: note } })
  fireEvent.click(screen.getByLabelText('展开独立客服页'))
  await screen.findByLabelText('收回客服浮窗')
  expect(location.href).not.toContain('ab12cd34')
  expect((screen.getByLabelText('咨询问题') as HTMLTextAreaElement).value).toBe(note)
  fireEvent.click(screen.getByLabelText('收回客服浮窗'))
  await screen.findByLabelText('关闭智能客服')
  expect(location.hash).toBe('#/orders')
  expect((screen.getByLabelText('咨询问题') as HTMLTextAreaElement).value).toBe(note)
  fireEvent.click(screen.getByLabelText('关闭智能客服'))
  fireEvent.click(screen.getByLabelText('打开智能客服'))
  expect(((await screen.findByLabelText('咨询问题')) as HTMLTextAreaElement).value).toBe(
    '待编辑的商品咨询',
  )
  fireEvent.click(screen.getByLabelText('关闭智能客服'))
  const currentOrder = await screen.findByRole('article', { name: '订单 00000000ab12cd34' })
  fireEvent.click(within(currentOrder).getByRole('button', { name: '咨询订单' }))
  fireEvent.click(await screen.findByLabelText('开始新对话'))
  expect((screen.getByLabelText('咨询问题') as HTMLTextAreaElement).value).toBe('')
  expect(calls.every((c) => c.method === 'GET')).toBe(true)
})

it('reconciles a lost simulated refund response before offering any further operation', async () => {
  history.replaceState(null, '', '#/orders/paid-1')
  failRefund = true
  render(<Store />)
  fireEvent.click(await screen.findByRole('button', { name: '模拟退款' }))
  expect(calls.every((c) => c.method === 'GET')).toBe(true)
  const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: '确认模拟退款' })
  fireEvent.click(confirm)
  fireEvent.click(confirm)
  await screen.findByText('已退款')
  expect(screen.getByRole('alert').textContent).toContain('核对最新订单状态')
  expect(screen.queryByRole('button', { name: '模拟退款' })).toBeNull()
  expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
})

it('keeps large orders compact until a search reveals the matching item', async () => {
  orders = [
    {
      ...baseOrder,
      items: ['折叠椅', '营地灯', '炊具套装'].map((name, i) => ({
        ...baseOrder.items[0],
        name,
        sku: 'XC-' + i,
        price: 10000,
      })),
      subtotal: 30000,
      total: 28000,
    },
  ]
  history.replaceState(null, '', '#/orders')
  render(<Store />)
  await screen.findByText(/另有 1 项商品/)
  expect(screen.queryByText('炊具套装')).toBeNull()
  expect(screen.getByText('¥280')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('搜索订单'), { target: { value: 'xc-2' } })
  expect(screen.getByText('炊具套装')).toBeTruthy()
  expect(screen.queryByText(/另有 1 项商品/)).toBeNull()
})
