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
  history.replaceState(null, '', '/admin/#/products')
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
  expect(document.activeElement?.closest('.mc-order')).toBeTruthy()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape', keyCode: 27 })
  await waitFor(() => expect(screen.queryByText('订单详情')).toBeNull())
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

function serve<T>(rows: () => T[]) {
  vi.stubGlobal('fetch', async (url: URL) => {
    if (url.pathname === '/api/merchant/s') return Response.json(shop)
    if (['/api/merchant/s/products', '/api/merchant/s/orders'].includes(url.pathname))
      return Response.json(rows())
    throw new Error('Unexpected request')
  })
}
it('matches overview sales by Beijing day and keeps search, status and page across details', async () => {
  const date = '2026-01-05'
  history.replaceState(
    null,
    '',
    '/admin#/orders?start=' + date + '&end=' + date + '&status=sales&page=2&q=blk',
  )
  const valid = Array.from({ length: 13 }, (_, i) => ({
    ...order,
    id: 'id' + i,
    status: ['paid', 'shipped', 'completed'][i % 3],
    created_at: i ? '2026-01-05T15:59:59Z' : '2026-01-04T16:00:00Z',
  }))
  serve(() => [
    ...valid,
    { ...valid[0], id: 'gone', status: 'refunded' },
    { ...valid[0], id: 'open', status: 'pending' },
    { ...valid[0], id: 'late', created_at: '2026-01-05T16:00:00Z' },
  ])
  render(
    <App>
      <Merchant shopId="s" orders />
    </App>,
  )
  await screen.findByText('id12')
  expect(screen.getByLabelText('筛选结果汇总').textContent).toContain('2,327.00')
  expect(screen.getByText('运营概览').getAttribute('href')).toBe(
    '#/overview?start=' + date + '&end=' + date,
  )
  expect(screen.queryByText('late')).toBeNull()
  fireEvent.click(screen.getByText('处理发货'))
  await screen.findByText('订单详情')
  expect(location.hash).toContain('order=id12')
  fireEvent.click(screen.getByRole('button', { name: /^close$|^关闭$/i }))
  await waitFor(() => expect(screen.queryByText('订单详情')).toBeNull())
  expect(location.hash).toContain('status=sales&page=2&q=blk')
  fireEvent.click(screen.getByRole('button', { name: /已退款/ }))
  expect(screen.getByText('gone')).toBeTruthy()
  expect(location.hash).not.toContain('page=')
  expect(screen.getByLabelText('筛选结果汇总').textContent).toMatch(
    /实收销售额.+?0\.00.*已退金额.+?179\.00/,
  )
  fireEvent.change(screen.getByLabelText('搜索订单'), { target: { value: 'nobody' } })
  await screen.findByText('共 0 条')
  expect(location.hash).toContain('q=nobody')
}, 15000)

it('does not widen invalid overview dates or silently choose a different order', async () => {
  history.replaceState(null, '', '/admin#/orders?start=2026-02-30&order=demo')
  serve(() => [order])
  render(
    <App>
      <Merchant shopId="s" orders />
    </App>,
  )
  await screen.findByText(/下单日期无效/)
  expect(screen.queryByText('模拟发货')).toBeNull()
  fireEvent.click(screen.getByText('清除筛选'))
  await screen.findByText('处理发货')
  history.replaceState(null, '', '#/orders?order=outside')
  fireEvent(window, new Event('popstate'))
  await screen.findByText(/当前店铺未找到该订单/)
  expect(screen.queryByText('订单详情')).toBeNull()
}, 15000)

it('recovers an inventory draft only for its owner, rebases by ID and sends the new expected stock', async () => {
  history.replaceState(null, '', '/admin#/products?product=p')
  let row = product
  const edits: unknown[] = []
  vi.stubGlobal('fetch', async (url: URL, opts: RequestInit) => {
    if (url.pathname === '/api/merchant/s') return Response.json(shop)
    if (url.pathname === '/api/merchant/s/products') return Response.json([row])
    edits.push(JSON.parse(String(opts.body)))
    return Response.json(row)
  })
  const view = (userId: string) => (
    <App>
      <Merchant shopId="s" orders={false} userId={userId} />
    </App>
  )
  const app = render(view('first'))
  const stockField = () => screen.getByLabelText('A-BLK 库存') as HTMLInputElement
  await screen.findByText('编辑商品与库存')
  fireEvent.change(stockField(), { target: { value: '3' } })
  app.rerender(view('other'))
  await waitFor(() => expect(stockField().value).toBe('11'))
  expect(screen.queryByText(/已恢复/)).toBeNull()
  app.rerender(view('first'))
  await screen.findByText(/已恢复/)
  expect(stockField().value).toBe('3')
  row = {
    ...product,
    variants: [
      { ...product.variants[1], stock: 1 },
      { ...product.variants[0], stock: 9 },
    ],
  }
  fireEvent.click(screen.getByText('刷新核对'))
  await screen.findByText('商品或库存有新变化')
  expect(stockField().value).toBe('3')
  expect((screen.getByText('保存修改').closest('button') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('同步最新值并保留修改'))
  expect(stockField().value).toBe('3')
  expect((screen.getByLabelText('A-RED 库存') as HTMLInputElement).value).toBe('1')
  fireEvent.click(screen.getByText('保存修改'))
  await waitFor(() => expect(screen.queryByText('编辑商品与库存')).toBeNull())
  expect(edits).toEqual([{ variants: [{ id: 'a', stock: 3, expected_stock: 9 }] }])
  expect(Object.keys(sessionStorage).some((key) => key.startsWith('merchant:draft:'))).toBe(false)
}, 15000)

it('can explicitly discard a recovered draft and opens only sold-out active products', async () => {
  history.replaceState(null, '', '/admin#/products?status=sold')
  const sold = {
    ...product,
    id: 'sold',
    name: '暂无库存款',
    variants: product.variants.map((v) => ({ ...v, stock: 0 })),
  }
  serve(() => [product, sold, { ...sold, active: false, id: 'hidden', name: '不再销售款' }])
  const view = (
    <App>
      <Merchant shopId="s" orders={false} userId="owner" />
    </App>
  )
  const app = render(view)
  await screen.findByText('暂无库存款')
  expect(screen.queryByText('不再销售款')).toBeNull()
  expect(screen.queryByText('轻行背包')).toBeNull()
  fireEvent.click(screen.getByText('编辑商品'))
  fireEvent.change(await screen.findByLabelText('A-BLK 库存'), { target: { value: '8' } })
  expect(location.hash).toContain('product=sold')
  app.unmount()
  render(view)
  fireEvent.click(await screen.findByText('放弃草稿'))
  expect((screen.getByLabelText('A-BLK 库存') as HTMLInputElement).value).toBe('0')
  expect(screen.queryByText(/已恢复/)).toBeNull()
}, 15000)

it('requires a state refresh after a lost shipment response and never resends automatically', async () => {
  history.replaceState(null, '', '/admin#/orders?status=paid&order=demo')
  let writes = 0
  vi.stubGlobal('fetch', async (url: URL, opts: RequestInit) => {
    if (url.pathname === '/api/merchant/s') return Response.json(shop)
    if (opts.method === 'POST') {
      writes++
      throw new Error('网络中断')
    }
    return Response.json([{ ...order, status: writes ? 'shipped' : 'paid' }])
  })
  render(
    <App>
      <Merchant shopId="s" orders />
    </App>,
  )
  fireEvent.click(await screen.findByText('模拟发货'))
  fireEvent.click(await screen.findByText('确认发货'))
  await screen.findByText('网络中断')
  expect((screen.getByText('模拟发货').closest('button') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('刷新状态'))
  await waitFor(() => expect(screen.queryByText('模拟发货')).toBeNull())
  expect(screen.getByText('订单详情')).toBeTruthy()
  expect(screen.getByText('共 0 条')).toBeTruthy()
  expect(writes).toBe(1)
}, 15000)
