import { useCallback, useEffect, useState } from 'react'

export interface User {
  id: string
  username: string
}
export interface Shop {
  id: string
  code: string
  name: string
}
export interface Variant {
  id: string
  sku: string
  label: string
  price: number
  stock: number
}
export interface Product {
  id: string
  code: string
  name: string
  category: string
  description: string
  image: string
  active: boolean
  variants: Variant[]
  media?: {
    id: string
    kind: 'image' | 'video'
    caption: string
    url: string
    product_id: string
  }[]
}
const colors = new Map<string, string>([
  ['苔绿', '#5e6944'],
  ['岩黑', '#323532'],
  ['落日橙', '#cc571f'],
  ['炭灰', '#555954'],
  ['松绿', '#33564b'],
  ['沙色', '#c5ab80'],
  ['黑色', '#27282a'],
  ['深海蓝', '#264963'],
  ['砖红', '#a24837'],
  ['日照橙', '#ee8a23'],
  ['卡其', '#b29c72'],
  ['橄榄绿', '#676c43'],
])
export const swatch = (label: string) => colors.get(label)
export interface Selection {
  variant_id: string
  quantity: number
}
export interface CartLine extends Selection {
  product: Product
}
export type Draft = { owner: string; items: Selection[]; request_key: string; from_cart: boolean }
export type Amounts = { subtotal: number; discount: number; total: number }
export type Quote = Amounts & { coupon_available: boolean }
export const states = {
  pending: '待付款',
  paid: '待发货',
  shipped: '待收货',
  completed: '已完成',
  cancelled: '已取消',
  refunded: '已退款',
}
export const returnStates = {
  requested: '待商家审核',
  approved: '待寄回',
  returned: '待商家收件',
  completed: '已完成',
  rejected: '未通过',
  cancelled: '已撤销',
}
export type AfterSale = {
  id: string
  ticket_id: string
  order_id: string
  kind: 'return' | 'exchange'
  status: keyof typeof returnStates
  reason: string
  amount: number
  items: { sku: string; name: string; label: string; quantity: number }[]
  note: string
  created_at: string
}
export const returning = (sale?: AfterSale | null) =>
  !!sale && ['requested', 'approved', 'returned'].includes(sale.status)
export type Order = Amounts & {
  id: string
  status: keyof typeof states
  created_at: string
  recipient: string
  after_sale?: AfterSale | null
  address: string
  items: {
    name: string
    sku: string
    label: string
    image: string
    price: number
    quantity: number
  }[]
  events: { status: string; created_at: string; note: string }[]
}
export const categories = ['户外背包', '户外服饰', '露营装备', '户外鞋履', '户外配件']
export const orderAmountLabel = (status: Order['status']) =>
  (
    ({
      pending: '应付',
      paid: '实付',
      shipped: '实付',
      completed: '实付',
      cancelled: '订单金额',
      refunded: '已退',
    }) as const
  )[status]
export const matchesOrder = (o: Order, status: string) =>
  status === 'after_sale' ? returning(o.after_sale) : !status || o.status === status
export const money = (n: number) =>
  '¥' +
  (n / 100).toLocaleString('zh-CN', {
    maximumFractionDigits: 2,
    minimumFractionDigits: n % 100 ? 2 : 0,
  })
export const date = (s: string) =>
  new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : s + 'Z').toLocaleString('zh-CN', { hour12: false })
export const minPrice = (p: Product) => Math.min(...p.variants.map((v) => v.price))
export const available = (l: CartLine) =>
  l.product.active ? l.product.variants.find((v) => v.id === l.variant_id)?.stock || 0 : 0
export const errorText = (e: unknown) =>
  e instanceof Error ? e.message : '网络连接失败，请稍后重试'
export function storeCode(path: string) {
  const code = path.match(/^\/shop\/([^/]+)/)?.[1]
  if (!code) return 'main'
  try {
    return decodeURIComponent(code)
  } catch {
    return code
  }
}
export class Failure extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}
export function client(code: string) {
  const key = 'xinghe:' + code + ':'
  const root = '/api/store/' + encodeURIComponent(code)
  const token = () => sessionStorage.getItem(key + 'token')
  function save(t?: string) {
    if (t) sessionStorage.setItem(key + 'token', t)
    else {
      sessionStorage.removeItem(key + 'token')
      sessionStorage.removeItem(key + 'checkout')
    }
  }
  function expire() {
    // Keep the checkout key for the same buyer to retry after re-authentication.
    sessionStorage.removeItem(key + 'token')
    window.dispatchEvent(new CustomEvent('xinghe-expired', { detail: code }))
  }
  function draft(): Draft | null {
    try {
      return JSON.parse(sessionStorage.getItem(key + 'checkout') || 'null')
    } catch {
      return null
    }
  }
  function setDraft(d: Draft | null) {
    if (d) sessionStorage.setItem(key + 'checkout', JSON.stringify(d))
    else sessionStorage.removeItem(key + 'checkout')
  }
  async function request<T>(
    url: string,
    method = 'GET',
    data?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const t = token()
    const headers: Record<string, string> = {}
    if (t && url != '/login' && url != '/register') headers.Authorization = 'Bearer ' + t
    if (data !== undefined) headers['Content-Type'] = 'application/json'
    let r: Response
    try {
      r = await fetch(root + url, {
        method,
        headers,
        signal,
        body: JSON.stringify(data),
        cache: 'no-store',
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new Error('网络连接失败，请检查网络后重试')
    }
    const body = await r.json().catch(() => null)
    signal?.throwIfAborted()
    if (!r.ok) {
      if (r.status === 401 && headers.Authorization && t === token()) {
        expire()
      }
      const detail = body?.detail
      throw new Failure(
        r.status,
        typeof detail === 'string'
          ? detail
          : r.status === 422
            ? '请检查填写的内容和数量'
            : '请求未完成，请稍后重试',
      )
    }
    if (body == null) throw new Error('未收到商城数据，请刷新重试')
    return body as T
  }
  return { code, save, expire, token, draft, setDraft, request }
}
export type Client = ReturnType<typeof client>
export function useData<T>(api: Client, path: string | null, { retainOnRefresh = false } = {}) {
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{
    scope: string
    revision: number
    data?: T
    error?: string
  }>()
  const reload = useCallback(() => setRevision((v) => v + 1), [])
  // Only a refresh of this exact shop, resource and session may keep previous rows.
  const scope = JSON.stringify([api.code, path, api.token()])
  useEffect(() => {
    if (path === null) return
    const abort = new AbortController()
    api.request<T>(path, 'GET', undefined, abort.signal).then(
      (data) => {
        if (!abort.signal.aborted) setResult({ scope, revision, data })
      },
      (e) => {
        if (!abort.signal.aborted) setResult({ scope, revision, error: errorText(e) })
      },
    )
    return () => abort.abort()
  }, [api, path, scope, revision])
  const active = result?.scope === scope ? result : undefined
  const loading = path !== null && active?.revision !== revision
  return {
    data: loading && !retainOnRefresh ? undefined : active?.data,
    error: loading ? undefined : active?.error,
    reload,
    loading,
  }
}
export function browse(category = '', query = '', sort = '') {
  const args = new URLSearchParams()
  if (category) args.set('category', category)
  if (query) args.set('q', query)
  if (sort) args.set('sort', sort)
  return '#/browse' + (args.size ? '?' + args : '')
}
export function visibleProducts(all: Product[], category: string, query: string, sort: string) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/)
  const rows = all.filter((p) => {
    if (category && category !== p.category) return false
    const haystack = [
      p.name,
      p.code,
      p.description,
      p.category,
      ...p.variants.flatMap((v) => [v.sku, v.label]),
    ]
      .join(' ')
      .toLocaleLowerCase()
    return words.every((w) => haystack.includes(w))
  })
  if (sort === 'asc' || sort === 'desc')
    return rows.sort((a, b) => (minPrice(a) - minPrice(b)) * (sort === 'asc' ? 1 : -1))
  // Alternate categories in the default shelf so the full range is visible.
  const buckets = new Map<string, Product[]>()
  for (const p of rows) {
    if (!buckets.has(p.category)) buckets.set(p.category, [])
    buckets.get(p.category)!.push(p)
  }
  const result: Product[] = []
  const order = ['户外背包', '户外服饰', '户外鞋履', '露营装备', '户外配件']
  const groups = Array.from(buckets.entries())
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([, items]) => items.sort((a, b) => a.image.localeCompare(b.image)))
  for (let i = 0; result.length < rows.length; i++)
    for (const group of groups) if (group[i]) result.push(group[i])
  return result
}
