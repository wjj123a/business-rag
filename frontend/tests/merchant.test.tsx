// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/admin/#/products"}
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { App } from 'antd'
import Merchant, { productChanges } from '../src/Merchant'
import { publicAsset, saveToken, wsURL } from '../src/api'

const shop = { id: 's', code: 'alpine', name: '山野' }
const product = {
  id: 'p',
  code: 'A1001',
  name: '轻行背包',
  description: '通勤',
  image: '/01.webp',
  category: '背包',
  active: true,
  variants: [
    { id: 'a', sku: 'A-BLK', label: '黑色', price: 19900, stock: 11 },
    { id: 'b', sku: 'A-RED', label: '红色', price: 20900, stock: 8 },
  ],
}
const order = {
  id: 'demo',
  status: 'paid',
  created_at: '2026-12-05T10:00:00Z',
  subtotal: 19900,
  discount: 2000,
  total: 17900,
  recipient: '模拟用户',
  address: '示例地址',
  items: [{ ...product, ...product.variants[0], quantity: 1 }],
  events: [],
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
it('uses the same API, WebSocket and assets under /admin/ as at the site root', () => {
  expect(wsURL).toBe('wss://example.invalid/api/chat')
  expect(publicAsset('mark.svg')).toBe('/mark.svg')
  expect(sessionStorage.getItem('business-rag:/api/')).toBe('staff')
})
it('validates exact cents and stock, omitting all unchanged fields', () => {
  const draft = {
    ...product,
    variants: [
      { price: '199.00', stock: '11' },
      { price: '209', stock: '8' },
    ],
  }
  expect(productChanges(product, draft)).toEqual({})
  draft.variants[1].price = '0.001'
  expect(() => productChanges(product, draft)).toThrow(/单价/)
  draft.variants[1].price = '199.01'
  draft.variants[0].stock = '-1'
  expect(() => productChanges(product, draft)).toThrow(/库存/)
  draft.variants[0].stock = '0'
  expect(productChanges(product, draft)).toEqual({
    variants: [
      { id: 'a', stock: 0, expected_stock: 11 },
      { id: 'b', price: 19901 },
    ],
  })
})
it('links the correct store, sends only edited fields and retains the draft on a stock conflict', async () => {
  const edits: unknown[] = []
  vi.stubGlobal('fetch', async (url: URL, opts: RequestInit) => {
    expect(new Headers(opts.headers).get('Authorization')).toBe('Bearer staff')
    if (url.pathname === '/api/merchant/s') return Response.json(shop)
    if (url.pathname === '/api/merchant/s/products') return Response.json([product])
    expect(url.pathname).toBe('/api/merchant/s/products/p')
    expect(opts.method).toBe('PATCH')
    edits.push(JSON.parse(String(opts.body)))
    if (edits.length === 1) return Response.json({ detail: '库存冲突' }, { status: 409 })
    return Response.json({ ...product, active: false })
  })
  render(
    <App>
      <Merchant shopId="s" orders={false} />
    </App>,
  )
  expect((await screen.findByText('打开商城')).closest('a')?.getAttribute('href')).toBe(
    '/shop/alpine',
  )
  fireEvent.click(await screen.findByText('编辑商品'))
  fireEvent.change(await screen.findByLabelText('A-BLK 库存'), { target: { value: '4' } })
  fireEvent.click(screen.getByRole('switch', { name: '商城上架' }))
  fireEvent.click(screen.getByText('保存修改'))
  expect(await screen.findByText('库存冲突')).toBeTruthy()
  expect((screen.getByLabelText('A-BLK 库存') as HTMLInputElement).value).toBe('4')
  expect(edits[0]).toEqual({ active: false, variants: [{ id: 'a', stock: 4, expected_stock: 11 }] })
  fireEvent.click(screen.getByText('保存修改'))
  await waitFor(() => expect(screen.queryByText('保存修改')).toBeNull())
  expect(edits).toHaveLength(2)
}, 15000)
it('retries a failed list request and ships only after explicit confirmation', async () => {
  let loads = 0,
    sent = 0
  vi.stubGlobal('fetch', async (url: URL, opts: RequestInit) => {
    if (url.pathname === '/api/merchant/s') return Response.json(shop)
    if (url.pathname === '/api/merchant/s/orders') {
      loads++
      if (loads === 1) return Response.json({ detail: '暂不可用' }, { status: 503 })
      return Response.json([order])
    }
    expect(url.pathname).toBe('/api/merchant/s/orders/demo/ship')
    expect(opts.method).toBe('POST')
    sent++
    return Response.json({
      ...order,
      status: 'shipped',
      events: [{ status: 'shipped', created_at: order.created_at, note: '包裹运输中' }],
    })
  })
  render(
    <App>
      <Merchant shopId="s" orders />
    </App>,
  )
  fireEvent.click(await screen.findByText(/重\s*试/))
  fireEvent.click(await screen.findByText('处理发货'))
  fireEvent.click(await screen.findByText('模拟发货'))
  expect(sent).toBe(0)
  fireEvent.click(await screen.findByText('确认发货'))
  expect(await screen.findByText('包裹运输中')).toBeTruthy()
  expect(sent).toBe(1)
  expect(screen.queryByText('模拟发货')).toBeNull()
}, 15000)

it('names the empty shop and loads new orders on return from the storefront', async () => {
  let rows: (typeof order)[] = []
  vi.stubGlobal('fetch', async (url: URL) => {
    if (url.pathname === '/api/merchant/s') return Response.json(shop)
    expect(url.pathname).toBe('/api/merchant/s/orders')
    return Response.json(rows)
  })
  render(
    <App>
      <Merchant shopId="s" orders />
    </App>,
  )
  await screen.findByText(/「山野」还没有订单/)
  expect(screen.getByText('打开商城').closest('a')?.getAttribute('href')).toBe('/shop/alpine')
  rows = [order]
  fireEvent.focus(window)
  await screen.findByText('处理发货')
  expect(screen.queryByText(/还没有订单/)).toBeNull()
}, 15000)
