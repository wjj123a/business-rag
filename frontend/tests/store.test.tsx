// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/shop/sample"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import Store from '../src/store/Store'
import {
  client,
  money,
  storeCode,
  visibleProducts,
  type CartLine,
  type Order,
  type Product,
} from '../src/store/shop'

const product: Product = {
  id: 'pack',
  category: '户外背包',
  name: '轻行双肩包',
  code: 'A1001',
  description: '适合通勤',
  active: true,
  image: '/store-media/01.webp',
  variants: [
    { id: 'green', label: '苔绿', sku: 'A1001-01', price: 25900, stock: 3 },
    { id: 'black', label: '岩黑', sku: 'A1001-02', price: 27900, stock: 0 },
  ],
}
const shoes: Product = {
  ...product,
  id: 'shoe',
  category: '户外鞋履',
  name: '徒步鞋',
  code: 'S1',
  image: '/store-media/19.webp',
  variants: [{ ...product.variants[0], id: 'size', label: '40', sku: 'S1-40', price: 15900 }],
}
const user = { id: 'buyer', username: 'buyer' }
const token = 'customer-token'
const order: Order = {
  id: 'order1',
  status: 'pending',
  recipient: '示例',
  address: '示例地址',
  created_at: '2026-01-01T00:00:00Z',
  subtotal: 25900,
  total: 23900,
  discount: 2000,
  items: [{ ...product.variants[0], name: product.name, image: product.image, quantity: 1 }],
  events: [],
}
const root = '/api/store/sample'
const calls: { path: string; body: any; method: string; auth: string | null }[] = []
let cart: CartLine[]
let current: Order
function mock(handler?: (path: string, body: any) => Response | undefined) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options: RequestInit) => {
      const path = url.slice(root.length)
      const method = options.method || 'GET'
      const body = options.body ? JSON.parse(options.body as string) : undefined
      const auth = new Headers(options.headers).get('authorization')
      calls.push({ path, body, method, auth })
      const custom = handler?.(path, body)
      if (custom) return custom
      const data: Record<string, unknown> = {
        '': { id: 'shop', name: '测试店铺', code: 'sample' },
        '/products': [product, shoes],
        '/products/pack': product,
        '/me': user,
        '/cart': cart,
        '/register': { user, token },
        '/orders/order1': current,
      }
      if (path === '/cart/green') {
        cart = body.quantity ? [{ product, variant_id: 'green', quantity: body.quantity }] : []
        return Response.json(cart)
      }
      if (path === '/quote')
        return Response.json({
          subtotal: 25900,
          discount: body.use_coupon ? 2000 : 0,
          total: body.use_coupon ? 23900 : 25900,
          coupon_available: true,
        })
      if (path === '/orders' && method === 'POST') {
        cart = []
        return Response.json(current)
      }
      if (path === '/orders/order1/pay') {
        current = { ...current, status: 'paid' }
        return Response.json(current)
      }
      if (path in data) return Response.json(data[path])
      return Response.json({ detail: '未知路径 ' + url }, { status: 404 })
    }),
  )
}
beforeEach(() => {
  history.replaceState(null, '', '/shop/sample')
  calls.length = 0
  cart = []
  current = { ...order }
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

it('scopes customer sessions to a shop and filters product terms, category and price in cents', () => {
  expect(storeCode('/')).toBe('main')
  expect(storeCode('/shop/sample/')).toBe('sample')
  client('sample').save(token)
  expect(client('main').token()).toBeNull()
  expect(money(1905)).toBe('¥19.05')
  expect(visibleProducts([product, shoes], '', 'a1001-01 通勤', '')).toEqual([product])
  expect(visibleProducts([product, shoes], '户外鞋履', '背包', '')).toEqual([])
  expect(visibleProducts([product, shoes], '', '', 'asc')).toEqual([shoes, product])
})
it('registers a customer from a gated bag, then allows logout without touching the merchant session', async () => {
  mock()
  sessionStorage.setItem('business-rag:/api/', 'merchant')
  history.replaceState(null, '', '#/bag')
  render(<Store />)
  fireEvent.click(await screen.findByText('立即注册'))
  await screen.findByLabelText('确认密码')
  fireEvent.change(await screen.findByLabelText('用户名'), { target: { value: 'buyer' } })
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'long-pass' } })
  fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'long-pass' } })
  fireEvent.click(screen.getByRole('button', { name: '注册并登录' }))
  await screen.findByText('购物车还是空的')
  expect(calls.find((c) => c.path === '/register')?.body).toEqual({
    username: 'buyer',
    password: 'long-pass',
  })
  expect(calls.some((c) => c.path === '/cart' && c.auth === 'Bearer ' + token)).toBe(true)
  fireEvent.click(screen.getByLabelText('我的账户'))
  fireEvent.click(await screen.findByText('退出登录'))
  await screen.findByText('精选装备')
  expect(client('sample').token()).toBeNull()
  expect(sessionStorage.getItem('business-rag:/api/')).toBe('merchant')
})
it('blocks sold-out variants, checks out selected stock with the server quote and confirms simulated payment', async () => {
  mock()
  client('sample').save(token)
  history.replaceState(null, '', '#/p/pack')
  render(<Store />)
  fireEvent.click(await screen.findByText('岩黑 · 售罄'))
  expect((screen.getByText('加入购物车') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('苔绿'))
  await waitFor(() =>
    expect((screen.getByText('加入购物车') as HTMLButtonElement).disabled).toBe(false),
  )
  fireEvent.click(screen.getByText('加入购物车'))
  fireEvent.click(await screen.findByText(/查看购物车/))
  fireEvent.click(await screen.findByText('去结算'))
  await screen.findByText('¥239')
  fireEvent.click(screen.getByText('提交订单'))
  fireEvent.click(await screen.findByRole('button', { name: '模拟支付' }))
  expect(calls.some((c) => c.path.endsWith('/pay'))).toBe(false)
  fireEvent.click(within(screen.getByRole('dialog')).getByText('确认模拟支付'))
  await screen.findByText('待发货')
  const submit = calls.find((c) => c.path === '/orders' && c.method === 'POST')!
  expect(submit.body).toMatchObject({
    expected_total: 23900,
    from_cart: true,
    use_coupon: true,
    items: [{ variant_id: 'green', quantity: 1 }],
  })
  expect(submit.body.request_key).toMatch(/^[\da-f-]{36}$/)
  expect(client('sample').draft()).toBeNull()
})
it('retains a checkout key after lost responses and only clears the draft on success', async () => {
  let lost = true
  mock((path) => {
    if (path === '/orders' && lost) {
      lost = false
      return Response.json({ detail: '暂时断开' }, { status: 503 })
    }
  })
  const api = client('sample')
  api.save(token)
  api.setDraft({
    owner: user.id,
    items: [{ variant_id: 'green', quantity: 1 }],
    from_cart: false,
    request_key: 'retry-safe-key',
  })
  history.replaceState(null, '', '#/checkout')
  render(<Store />)
  await screen.findByText('¥239')
  fireEvent.click(screen.getByText('提交订单'))
  await screen.findByText(/暂时断开/)
  expect(api.draft()?.request_key).toBe('retry-safe-key')
  fireEvent.click(screen.getByText('提交订单'))
  await screen.findByText('待付款')
  expect(calls.filter((c) => c.path === '/orders').map((c) => c.body.request_key)).toEqual([
    'retry-safe-key',
    'retry-safe-key',
  ])
})
