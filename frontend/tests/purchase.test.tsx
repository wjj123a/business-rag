// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/shop/trail#/checkout"}
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Bag, Checkout } from '../src/store/Purchase'
import { client, type CartLine, type Product, type Selection } from '../src/store/shop'

const api = client('trail')
const user = { id: 'customer', username: 'customer' }
const change = vi.fn(),
  checkout = vi.fn(),
  refresh = vi.fn()
const item = { variant_id: 'fern', quantity: 1 }
const product: Product = {
  id: 'pack',
  code: 'A1001',
  category: '户外背包',
  name: '轻行双肩包',
  active: true,
  image: '/pack.webp',
  description: '轻徒步',
  variants: [
    { id: 'fern', sku: 'A1001-01', label: '苔绿', price: 25900, stock: 3 },
    { id: 'sand', sku: 'A1001-02', label: '沙色', price: 26900, stock: 0 },
    { id: 'ink', sku: 'A1001-03', label: '黑色', price: 28900, stock: 1 },
  ],
}
let cart: CartLine[]
vi.mock('../src/store/session', () => ({
  useStore: () => ({
    api,
    user,
    cart,
    shop: { name: '山野分店' },
    change,
    checkout,
    refresh,
    busy: false,
  }),
}))
const showCheckout = () => render(<Checkout commerceRevision={0} shopName="山野分店" />)
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const total = () => document.querySelector('.purchase-dock strong')?.textContent
type Body = {
  items: Selection[]
  use_coupon: boolean
  request_key?: string
  expected_total?: number
}
function intercept(
  respond: (path: string, body: Body) => Response | Promise<Response> | undefined,
) {
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const path = url.replace('/api/store/trail', '')
    const body = options.body && JSON.parse(String(options.body))
    const custom = respond(path, body)
    if (custom) return custom
    if (path === '/products') return Response.json([product])
    if (path === '/quote') {
      const subtotal = body.items.reduce(
        (price: number, entry: Selection) =>
          price + product.variants.find((v) => v.id === entry.variant_id)!.price * entry.quantity,
        0,
      )
      const discount = body.use_coupon ? 2000 : 0
      return Response.json({
        subtotal,
        discount,
        total: subtotal - discount,
        coupon_available: true,
      })
    }
    return Response.json({ detail: '提交被拦截' }, { status: 422 })
  })
}
beforeEach(() => {
  cart = [{ ...item, product }]
  api.save('local')
  api.setDraft({ items: [item], owner: user.id, from_cart: true, request_key: 'safe-id' })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

it('times out a stalled quote and recovers without accepting a late price', async () => {
  vi.useFakeTimers()
  let release!: (response: Response) => void
  const stalled = new Promise<Response>((resolve) => {
    release = resolve
  })
  let first = true
  intercept((path) => {
    if (first && path === '/quote') {
      first = false
      return stalled
    }
  })
  showCheckout()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000)
  })
  expect(screen.getByText(/核价超时/)).toBeTruthy()
  expect(button('提交订单').disabled).toBe(true)
  vi.useRealTimers()
  fireEvent.click(button('刷新报价'))
  await screen.findByText('¥239')
  await act(async () =>
    release(Response.json({ subtotal: 25900, total: 25900, discount: 0, coupon_available: false })),
  )
  expect(total()).toBe('¥239')
})

it('excludes sold out or reduced stock from the server quote and lets the buyer reduce to the remaining stock', async () => {
  cart.push(
    { product, variant_id: 'sand', quantity: 1 },
    { product, variant_id: 'ink', quantity: 4 },
  )
  const quotes: Body[] = []
  intercept((path, body) => {
    if (path === '/quote') quotes.push(body)
    return undefined
  })
  render(<Bag />)
  await screen.findByText('¥239')
  expect(screen.getByText('店铺 · 山野分店')).toBeTruthy()
  expect((screen.getByLabelText('选择轻行双肩包沙色') as HTMLInputElement).disabled).toBe(true)
  expect(quotes).toEqual([{ items: [item], use_coupon: true }])
  fireEvent.click(button('调整至 1 件'))
  expect(change).toHaveBeenCalledWith('ink', 1)
})

it('discards delayed quotes when selection changes and submits only the selected variants once', async () => {
  api.setDraft(null)
  cart.push({ product, variant_id: 'ink', quantity: 1 })
  let resolve!: (value: Response) => void
  const deferred = new Promise<Response>((done) => {
    resolve = done
  })
  intercept((path, body) => (path === '/quote' && body.items.length === 2 ? deferred : undefined))
  render(<Bag />)
  expect(button('核价中…').disabled).toBe(true)
  fireEvent.click(screen.getByLabelText('选择轻行双肩包黑色'))
  await screen.findByText('¥239')
  expect((screen.getByLabelText('全选可购买商品') as HTMLInputElement).indeterminate).toBe(true)
  await act(async () =>
    resolve(
      Response.json({ subtotal: 54800, total: 52800, discount: 2000, coupon_available: true }),
    ),
  )
  expect(total()).toBe('¥239')
  const proceed = button('去结算')
  fireEvent.click(proceed)
  fireEvent.click(proceed)
  expect(proceed.disabled).toBe(true)
  expect(checkout).toHaveBeenCalledTimes(1)
  expect(checkout).toHaveBeenCalledWith([item], true)
})

it('blocks inconsistent prices, allows refreshing, and rechecks the server amount after coupon edits', async () => {
  let changed = true
  intercept((path) =>
    path === '/quote' && changed
      ? Response.json({ subtotal: 26600, total: 24600, discount: 2000, coupon_available: true })
      : undefined,
  )
  showCheckout()
  await screen.findByText(/商品价格已变动/)
  expect(button('提交订单').disabled).toBe(true)
  changed = false
  fireEvent.click(button('刷新报价'))
  await screen.findByText('¥239')
  fireEvent.click(screen.getByLabelText('首单满 ¥199 减 ¥20'))
  expect(button('提交订单').disabled).toBe(true)
  await waitFor(() => expect(total()).toBe('¥259'))
  expect(button('提交订单').disabled).toBe(false)
})

it('locks a pending order and reuses an identical body after a lost response', async () => {
  let resolve!: (r: Response) => void
  const deferred = new Promise<Response>((done) => {
    resolve = done
  })
  const submits: Body[] = []
  intercept((path, body) => {
    if (path !== '/orders') return
    submits.push(body)
    return submits.length === 1
      ? deferred
      : Response.json({ detail: '此请求已提交，请在订单中核对' }, { status: 409 })
  })
  showCheckout()
  await screen.findByText('¥239')
  const recipient = screen.getByLabelText('收件人') as HTMLInputElement
  const address = screen.getByLabelText('配送地址') as HTMLTextAreaElement
  fireEvent.change(recipient, { target: { value: '   ' } })
  fireEvent.click(button('提交订单'))
  expect(screen.getByText('请填写模拟收件信息')).toBeTruthy()
  expect(submits).toEqual([])
  fireEvent.change(recipient, { target: { value: ' 模拟用户 ' } })
  fireEvent.change(address, { target: { value: '山野路 1 号（模拟）' } })
  const form = document.querySelector('form')!
  fireEvent.submit(form)
  fireEvent.submit(form)
  expect(submits).toHaveLength(1)
  await act(async () => resolve(Response.json({ detail: '暂时断开' }, { status: 503 })))
  await screen.findByText(/暂时断开/)
  expect(recipient.disabled && address.disabled).toBe(true)
  expect((screen.getByLabelText('首单满 ¥199 减 ¥20') as HTMLInputElement).disabled).toBe(true)
  fireEvent.click(button('提交订单'))
  await screen.findByText(/此请求已提交/)
  expect(submits).toHaveLength(2)
  expect(submits[0]).toMatchObject({
    recipient: '模拟用户',
    request_key: 'safe-id',
    expected_total: 23900,
  })
  expect(submits[1]).toEqual(submits[0])
  expect(button('提交订单').disabled).toBe(true)
})

it('re-quotes a conflict without auto-submitting the new amount', async () => {
  let submissions = 0
  intercept((path) => {
    if (path === '/orders') {
      submissions++
      return Response.json({ detail: '价格或优惠已变化，请重新结算' }, { status: 409 })
    }
    if (path === '/quote' && submissions)
      return Response.json({ subtotal: 25900, discount: 0, total: 25900, coupon_available: false })
  })
  showCheckout()
  await screen.findByText('¥239')
  fireEvent.click(button('提交订单'))
  await screen.findByText('价格或优惠已变化，请重新结算')
  await waitFor(() => expect(total()).toBe('¥259'))
  expect(submissions).toBe(1)
  expect(refresh).toHaveBeenCalledOnce()
  expect((screen.getByLabelText('首单满 ¥199 减 ¥20') as HTMLInputElement).disabled).toBe(true)
  expect(button('提交订单').disabled).toBe(false)
})
