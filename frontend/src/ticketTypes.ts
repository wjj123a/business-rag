export const reasons = {
  unknown: '缺少依据',
  negative: '负面反馈',
  handoff: '顾客转人工',
  failure: '处理失败',
  return: '退货',
  exchange: '换货',
}
export const ticketNames = {
  open: '待受理',
  active: '处理中',
  waiting: '待顾客回复',
  resolved: '已解决',
}
export const candidateNames = {
  pending: '待审核',
  published: '已发布',
  rejected: '已驳回',
  withdrawn: '已撤回',
}
export const saleNames = {
  requested: '待审核',
  approved: '待顾客寄回',
  returned: '待商家收货',
  completed: '已完成',
  rejected: '已驳回',
  cancelled: '已取消',
}
export type Sale = {
  id: string
  ticket_id: string
  order_id: string
  kind: 'return' | 'exchange'
  status: keyof typeof saleNames
  reason: string
  amount: number
  items: { sku: string; name: string; label: string; quantity: number }[]
  note: string
  created_at: string
}
export type Ticket = {
  id: string
  kind: keyof typeof reasons
  status: keyof typeof ticketNames
  question: string
  created_at: string
  updated_at: string
  messages: {
    role: 'customer' | 'merchant' | 'system'
    text: string
    created_at: string
  }[]
  confirmed: boolean
  assignee: string | null
  feedback: { rating: 'up' | 'down'; reason: string } | null
  answer: string
  turn_id: string | null
  product_id: string | null
  after_sale?: Sale | null
}
export type Candidate = {
  id: string
  ticket_id: string
  title: string
  text: string
  product_id: string | null
  version: number
  status: keyof typeof candidateNames
  author: string
  reviewer: string | null
  note: string
  created_at: string
  updated_at: string
  hits: number
  reviews?: {
    action: 'submit' | 'publish' | 'withdraw' | 'reject' | 'supersede'
    actor: string
    note: string
    created_at: string
  }[]
}
export type Product = {
  id: string
  name: string
  code: string
  active: boolean
}
export type Cluster = { question: string; count: number; ticket_ids: string[] }
export type Stats = {
  total: number
  resolved: number
  confirmed: number
  positive: number
  negative: number
  handoffs: number
  first_contact_resolved: number
  repeat_hits: number
  by_reason: Record<string, number>
  clusters: Cluster[]
}
export type Save = (
  path: string,
  body: object,
  notice: string,
  after?: (result: unknown) => void,
) => Promise<boolean>
export const colors: Record<string, string> = {
  open: 'orange',
  active: 'blue',
  waiting: 'cyan',
  resolved: 'green',
  pending: 'orange',
  published: 'green',
  rejected: 'red',
}
export const short = (id: string) => id.slice(-8)
export const productName = (p: Product) => p.code + ' · ' + p.name + (p.active ? '' : '（已下架）')
export const scope = (products: Product[], id: string | null) => {
  if (!id) return '全店通用'
  const p = products.find((item) => item.id === id)
  return p ? productName(p) : '关联商品已移除'
}
