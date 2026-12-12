// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/admin#/overview"}
import { act, render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveToken } from '../src/api'
import Overview from '../src/Overview'
import { merchantDay } from '../src/MerchantData'
import { orderLink, rangeError, preset, validateReport, type Report } from '../src/overviewData'
import { drawChart } from '../src/OverviewChart'

vi.mock('../src/OverviewChart', () => ({ drawChart: vi.fn(() => () => {}) }))
vi.mock('../src/Appearance', () => ({ useDark: () => false }))

const first = '2025-12-31',
  last = '2026-01-01'
const period = { start: first, end: last }
const query = 'start=' + first + '&end=' + last
const at = '2025-12-31T16:23:00Z'
const shop = { id: 'alpine', name: '山野测试店', code: 'alpine' }
const report: Report = {
  ...period,
  shop,
  updated_at: at,
  sales_cents: 15999,
  refund_cents: 2500,
  orders: 3,
  paid_orders: 1,
  refunded_orders: 1,
  sessions: 1,
  tasks: { paid: 5, open: 2, sold: 3 },
  recent: [
    {
      id: 'order/1',
      status: 'paid',
      total: 15999,
      item_name: '轻便背包',
      image: '/store-media/01.webp',
      created_at: at,
      quantity: 2,
    },
  ],
  trend: [
    { date: first, sales_cents: 0, refund_cents: 2500, orders: 2, sessions: 1 },
    { date: last, sales_cents: 15999, refund_cents: 0, orders: 1, sessions: 1 },
  ],
}
const empty: Report = {
  ...report,
  sales_cents: 0,
  refund_cents: 0,
  orders: 0,
  sessions: 0,
  paid_orders: 0,
  refunded_orders: 0,
  tasks: { paid: 0, open: 0, sold: 0 },
  recent: [],
  trend: [first, last].map((date) => ({
    date,
    sales_cents: 0,
    refund_cents: 0,
    orders: 0,
    sessions: 0,
  })),
}

const computed = window.getComputedStyle.bind(window)
beforeEach(() => {
  history.replaceState(null, '', '/admin#/overview')
  vi.stubGlobal('getComputedStyle', (node: Element) => computed(node))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  saveToken('test-admin')
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  sessionStorage.clear()
})

const display = () => render(<Overview shopId={shop.id} query={query} />)
it('uses Beijing dates, inclusive ranges and exact order links', () => {
  expect(merchantDay('2025-12-31T15:59:59Z')).toBe(first)
  expect(merchantDay('2025-12-31T16:00:00Z')).toBe(last)
  expect(preset(2, last)).toEqual(period)
  expect(rangeError(preset(90, last))).toBe('')
  expect(rangeError(preset(91, last))).toContain('90')
  expect(rangeError({ start: '2025-02-29', end: last })).toBeTruthy()
  expect(rangeError({ start: last, end: first })).toBeTruthy()
  expect(orderLink(period, 'sales_cents')).toBe('#/orders?' + query + '&status=sales')
  expect(orderLink(period, 'refund_cents')).toBe('#/orders?' + query + '&status=refunded')
  expect(orderLink(period, 'orders', 'order/1')).toBe('#/orders?' + query + '&order=order%2F1')
})
it('checks the shop, dates and completeness without summing per-day session counts', () => {
  expect(validateReport(report, shop.id, period).sessions).toBe(1)
  expect(() => validateReport(report, 'other')).toThrow()
  expect(() => validateReport(report, shop.id, { ...period, start: last })).toThrow()
  expect(() => validateReport({ ...report, trend: [report.trend[0]] }, shop.id)).toThrow()
  expect(() => validateReport({ ...report, sales_cents: NaN }, shop.id)).toThrow()
  expect(validateReport(empty, shop.id, period).orders).toBe(0)
})
it('links revenue and recent orders to this date range, tasks to the full queue and sessions to their own page', async () => {
  const paths: string[] = []
  vi.stubGlobal('fetch', async (url: URL, opts: RequestInit) => {
    expect(new Headers(opts.headers).get('Authorization')).toBe('Bearer test-admin')
    paths.push(url.pathname + url.search)
    if (url.pathname.endsWith('/sessions'))
      return Response.json({
        total: 1,
        items: [{ id: 'conversation-1', guest: true, turns: 2, last_at: at }],
      })
    return Response.json(report)
  })
  display()
  const region = await screen.findByRole('region', { name: '关键指标' })
  const cards = within(region)
  expect(paths).toEqual(['/api/merchant/alpine/overview?' + query])
  expect(cards.getByRole('link', { name: /净销售额.*159.99/ }).getAttribute('href')).toBe(
    orderLink(period, 'sales_cents'),
  )
  expect(cards.getByRole('link', { name: /退款金额/ }).getAttribute('href')).toBe(
    orderLink(period, 'refund_cents'),
  )
  expect(screen.getByRole('link', { name: /轻便背包/ }).getAttribute('href')).toBe(
    orderLink(period, 'orders', 'order/1'),
  )
  expect(screen.getByRole('link', { name: /待发货订单/ }).getAttribute('href')).toBe(
    '#/orders?status=paid',
  )
  expect(screen.getByRole('link', { name: /待受理工单/ }).getAttribute('href')).toBe(
    '#/tickets?status=open',
  )
  expect(screen.getByRole('link', { name: /已售罄商品/ }).getAttribute('href')).toBe(
    '#/products?status=sold',
  )
  fireEvent.click(cards.getByRole('button', { name: /客服会话/ }))
  await screen.findByText(/访客 · 2 轮问答/)
  expect(paths.at(-1)).toBe('/api/merchant/alpine/overview/sessions?' + query + '&page=1')
})
it('switches series, disposes the chart, and offers keyboard-accessible daily values', async () => {
  const dispose = vi.fn()
  vi.mocked(drawChart).mockReturnValueOnce(dispose)
  vi.stubGlobal('fetch', async () => Response.json(report))
  display()
  await waitFor(() => expect(drawChart).toHaveBeenCalled())
  fireEvent.click(screen.getByRole('button', { name: '订单总数' }))
  await waitFor(() => expect(vi.mocked(drawChart).mock.calls.at(-1)?.[2]).toBe('orders'))
  expect(dispose).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: '数据表' }))
  const table = within(screen.getByRole('table'))
  expect(table.getAllByRole('row')).toHaveLength(3)
  expect(table.getByRole('link', { name: /2025-12-31 退款金额/ }).getAttribute('href')).toBe(
    '#/orders?start=' + first + '&end=' + first + '&status=refunded',
  )
})
it('keeps daily values available if the chart cannot load', async () => {
  vi.mocked(drawChart).mockImplementationOnce(() => {
    throw new Error('Renderer unavailable')
  })
  vi.stubGlobal('fetch', async () => Response.json(report))
  display()
  await screen.findByText(/图表暂不可用/)
  expect(screen.getByRole('table')).toBeTruthy()
})
it('does not show failed requests as zeroes and recovers with an empty shop', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ detail: '数据源暂时不可用' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json(empty))
  vi.stubGlobal('fetch', fetch)
  display()
  await screen.findByText('运营数据暂不可用')
  expect(screen.queryByRole('region', { name: '关键指标' })).toBeNull()
  fireEvent.click(screen.getByLabelText('重试'))
  await screen.findByText('所选日期内暂无订单')
  expect(screen.getByText('当前没有待办事项')).toBeTruthy()
  expect(screen.getByRole('link', { name: /净销售额.*0.00/ })).toBeTruthy()
  expect(fetch).toHaveBeenCalledTimes(2)
})
it('rejects malformed ranges before requesting or displaying data', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  render(<Overview shopId={shop.id} query="start=2025-02-30&end=2025-03-01" />)
  await screen.findByText('日期范围无效')
  expect(fetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('查看近 7 天'))
  expect(location.hash).toBe('#/overview')
})
it('ignores delayed requests from the previous shop even if the fetch ignores cancellation', async () => {
  let finish!: (v: Response) => void
  const late = new Promise<Response>((resolve) => (finish = resolve))
  const http = vi
    .fn()
    .mockReturnValueOnce(late)
    .mockResolvedValueOnce(Response.json({ ...empty, shop: { ...shop, id: 'next' } }))
  vi.stubGlobal('fetch', http)
  const page = display()
  page.rerender(<Overview shopId="next" query={query} />)
  await screen.findByText('所选日期内暂无订单')
  expect(http.mock.calls[0][1].signal.aborted).toBe(true)
  await act(async () => finish(Response.json(report)))
  expect(screen.queryByText('轻便背包')).toBeNull()
  expect(screen.getByText('所选日期内暂无订单')).toBeTruthy()
})
