import { useEffect, useState } from 'react'
import { api, messageOf } from './api'
import { merchantDay, money, type OrderState } from './MerchantData'

export type Period = { start: string; end: string }
export const metrics = {
  sales_cents: { name: '净销售额', unit: '元', filter: 'sales', color: '#087f77', dark: '#62dbc7' },
  orders: { name: '订单总数', unit: '笔', filter: '', color: '#3974cf', dark: '#84b6ff' },
  sessions: { name: '客服会话', unit: '次', filter: '', color: '#795abd', dark: '#b098eb' },
  refund_cents: {
    name: '退款金额',
    unit: '元',
    filter: 'refunded',
    color: '#b26322',
    dark: '#f3b378',
  },
} as const
export type Metric = keyof typeof metrics
export const metricKeys = Object.keys(metrics) as Metric[]
export const formatMetric = (key: Metric, n: number) =>
  metrics[key].unit === '元' ? money(n) : n.toLocaleString('zh-CN')
export type Day = Record<Metric, number> & { date: string }
export type Report = Period &
  Record<Metric, number> & {
    shop: { id: string; name: string; code: string }
    updated_at: string
    paid_orders: number
    refunded_orders: number
    tasks: { paid: number; open: number; sold: number }
    trend: Day[]
    recent: {
      id: string
      item_name: string
      quantity: number
      image: string
      status: OrderState
      total: number
      created_at: string
    }[]
  }
export type SessionPage = {
  total: number
  items: { id: string; turns: number; last_at: string; guest: boolean }[]
}

const dayMs = 86400000
export function preset(days: number, end = merchantDay(new Date())): Period {
  return { start: new Date(Date.parse(end) - (days - 1) * dayMs).toISOString().slice(0, 10), end }
}
function validDate(s: string) {
  const n = Date.parse(s)
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(n) &&
    new Date(n).toISOString().slice(0, 10) === s
  )
}
export function rangeError({ start, end }: Period) {
  if (!validDate(start) || !validDate(end)) return '请选择有效的开始和结束日期。'
  if (end < start) return '结束日期不能早于开始日期。'
  if (end > merchantDay(new Date())) return '结束日期不能晚于今天。'
  if (Date.parse(end) - Date.parse(start) >= 90 * dayMs)
    return '一次最多查看 90 天，请缩短日期范围。'
  return ''
}
export function rangeQuery({ start, end }: Period) {
  return new URLSearchParams({ start, end }).toString()
}
export function orderLink(
  period: Period,
  metric: Exclude<Metric, 'sessions'> = 'orders',
  order?: string,
) {
  const params = new URLSearchParams(rangeQuery(period))
  if (metrics[metric].filter) params.set('status', metrics[metric].filter)
  if (order) params.set('order', order)
  return '#/orders?' + params.toString()
}

const count = (value: number) => Number.isSafeInteger(value) && value >= 0
// An incomplete response must not silently become a day with zero sales.
export function validateReport(data: Report, shopId: string, range?: Period) {
  const fail = () => {
    throw new Error('统计结果不完整或店铺不匹配，请重新加载。')
  }
  if (
    data?.shop?.id !== shopId ||
    !data.shop.name ||
    !validDate(data.start) ||
    !validDate(data.end) ||
    (range && (data.start !== range.start || data.end !== range.end)) ||
    !Number.isFinite(Date.parse(data.updated_at))
  )
    fail()
  const days = (Date.parse(data.end) - Date.parse(data.start)) / dayMs + 1
  if (
    days < 1 ||
    days > 90 ||
    data.trend?.length !== days ||
    !Array.isArray(data.recent) ||
    ![
      data.paid_orders,
      data.refunded_orders,
      data.tasks?.sold,
      data.tasks?.open,
      data.tasks?.paid,
      ...metricKeys.map((k) => data[k]),
    ].every(count)
  )
    fail()
  for (const [i, point] of data.trend.entries()) {
    if (
      point?.date !== preset(days - i, data.end).start ||
      !metricKeys.every((k) => count(point[k]))
    )
      fail()
  }
  if (
    data.recent.some(
      (o) =>
        !o?.id ||
        !count(o.total) ||
        !count(o.quantity) ||
        !Number.isFinite(Date.parse(o.created_at)),
    )
  )
    fail()
  return data
}

export function useReportData<T>(path: string, read: (v: T) => T) {
  const [revision, refresh] = useState(0)
  const [state, setState] = useState<{ path: string; revision: number; data?: T; error?: string }>()
  const key = state?.path === path && state.revision === revision ? state : undefined
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    api<T>(path, 'GET', undefined, controller.signal)
      .then(read)
      .then((data) => {
        if (!controller.signal.aborted) setState({ path, revision, data })
      })
      .catch((e) => {
        if (!controller.signal.aborted) setState({ path, revision, error: messageOf(e) })
      })
    return () => controller.abort()
    // The request URL includes the complete shop, period and page used to validate its result.
  }, [path, revision])
  return {
    data: key?.data,
    error: key?.error,
    busy: !!path && !key,
    reload: () => refresh((x) => x + 1),
  }
}
