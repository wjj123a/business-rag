import type { Sale } from './ticketTypes'

export type Shop = { code: string; name: string }
type Variant = {
  id: string
  sku: string
  label: string
  price: number
  stock: number
}
export type Product = {
  id: string
  code: string
  name: string
  description: string
  image: string
  category: string
  active: boolean
  variants: Variant[]
}
export const states = {
  pending: ['待付款', 'default'],
  paid: ['待发货', 'orange'],
  shipped: ['已发货', 'blue'],
  completed: ['已完成', 'green'],
  cancelled: ['已取消', 'default'],
  refunded: ['已退款', 'default'],
} as const
export type OrderState = keyof typeof states
export type Order = {
  id: string
  after_sale?: Sale | null
  status: OrderState
  created_at: string
  subtotal: number
  discount: number
  total: number
  recipient: string
  address: string
  items: {
    name: string
    sku: string
    label: string
    image: string
    price: number
    quantity: number
  }[]
  events: { status: OrderState; created_at: string; note: string }[]
}
const currency = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
})
export const money = (cents: number) => currency.format(cents / 100)
export const matches = (q: string, values: string[]) =>
  values.some((v) => v.toLowerCase().includes(q.trim().toLowerCase()))
export const stock = (product: Product) => product.variants.reduce((n, v) => n + v.stock, 0)
export const priceRange = (product: Product) => {
  const prices = product.variants.map((v) => v.price)
  if (!prices.length) return '—'
  const low = Math.min(...prices),
    high = Math.max(...prices)
  return low === high ? money(low) : money(low) + ' – ' + money(high)
}

export type Draft = ReturnType<typeof editProduct>
export function editProduct(p: Product) {
  return {
    name: p.name,
    description: p.description,
    active: p.active,
    variants: p.variants.map((v) => ({
      price: (v.price / 100).toFixed(2),
      stock: String(v.stock),
    })),
  }
}

// Only submit changed fields. A price edit must never replace stock deducted by checkout.
export function productChanges(p: Product, d: Draft) {
  const name = d.name.trim(),
    description = d.description.trim()
  if (!name || !description) throw new Error('请填写商品名称和介绍。')
  const variants = p.variants.flatMap((v, i) => {
    const item = d.variants[i]
    const price = Math.round(Number(item.price) * 100),
      count = Number(item.stock)
    if (!/^\d+(\.\d{1,2})?$/.test(item.price) || price < 1 || price > 100000000)
      throw new Error(v.label + ' 的单价须在 0.01 至 1,000,000 元之间，最多两位小数。')
    if (!/^\d+$/.test(item.stock) || count > 1000000)
      throw new Error(v.label + ' 的库存须为 0 至 1,000,000 的整数。')
    if (price === v.price && count === v.stock) return []
    return [
      {
        id: v.id,
        ...(price !== v.price && { price }),
        ...(count !== v.stock && { stock: count, expected_stock: v.stock }),
      },
    ]
  })
  return {
    ...(name !== p.name && { name }),
    ...(description !== p.description && { description }),
    ...(d.active !== p.active && { active: d.active }),
    ...(variants.length > 0 && { variants }),
  }
}

const clock = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Shanghai',
})
export const merchantTime = (value: string) => clock.format(new Date(value))
const shanghaiDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
export const merchantDay = (value: string | Date) => shanghaiDay.format(new Date(value))
export const isSale = (order: Order) => ['paid', 'shipped', 'completed'].includes(order.status)
export const orderMatch = (order: Order, status: string) =>
  !status || (status === 'sales' ? isSale(order) : order.status === status)
export const productMatch = (p: Product, status: string) =>
  status === 'sold'
    ? p.active && !stock(p)
    : status === 'active'
      ? p.active && stock(p) > 0
      : status === 'hidden'
        ? !p.active
        : true

function validDay(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const day = new Date(s + 'T00:00Z')
  return Number.isFinite(day.valueOf()) && day.toISOString().slice(0, 10) === s
}

export function listFilters(query: string, orders: boolean) {
  const params = new URLSearchParams(query)
  const q = params.get('q') || ''
  const status = params.get('status') || ''
  const category = orders ? '' : params.get('category') || ''
  const selected = params.get(orders ? 'order' : 'product') || ''
  const page = Number(params.get('page'))
  const start = orders ? params.get('start') || '' : ''
  const end = orders ? params.get('end') || '' : ''
  const invalidStatus =
    status &&
    !(orders
      ? Object.hasOwn(states, status) || status === 'sales'
      : ['active', 'hidden', 'sold'].includes(status))
  const invalidPeriod =
    (start && !validDay(start)) || (end && !validDay(end)) || (start && end && start > end)
  const invalid = invalidStatus
    ? '无法识别当前状态，请重新筛选。'
    : invalidPeriod
      ? '下单日期无效，请检查起止日期。'
      : ''
  const returnPeriod =
    start &&
    end &&
    !invalidPeriod &&
    end <= merchantDay(new Date()) &&
    Date.parse(end) - Date.parse(start) < 90 * 86400000
  return {
    q,
    status,
    category,
    selected,
    start,
    end,
    invalid,
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    overview: '#/overview' + (returnPeriod ? '?start=' + start + '&end=' + end : ''),
  }
}

export function listAddress(
  orders: boolean,
  query: string,
  patch: Record<string, string | number>,
) {
  const next = new URLSearchParams(query)
  for (const [key, value] of Object.entries(patch)) {
    if (!value || (key === 'page' && value === 1)) next.delete(key)
    else next.set(key, String(value))
  }
  return (orders ? '#/orders' : '#/products') + (next.size ? '?' + next.toString() : '')
}
