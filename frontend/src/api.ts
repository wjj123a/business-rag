export type User = { id: string; username: string; is_admin: boolean }
export type Role = 'admin' | 'editor' | 'viewer'
export type KB = {
  id: string
  name: string
  kind: string
  shop_id: string
  shop_name: string
  shop_code: string
  role: Role
}
export type Member = { user_id: string; username: string; role: Role }
export type Status = {
  llm: boolean
  llm_model?: string | null
  embedding: boolean
  rerank: boolean
  search: string
  storage: string
  queue: string
}
export type Doc = {
  id: string
  title: string
  version_id: string
  version_no: number
  status: string
  error?: string
  created_at: string
  valid_from?: string
  valid_to?: string
}
export type Fact = {
  id: string
  cell_addr: string
  formula?: string | null
  raw_value?: string | null
  metric: string
  region: string | null
  sku: string | null
  period: string | null
  value: number | string | null
  unit: string | null
  role: 'detail' | 'total'
}
export type Sheet = {
  id: string
  sheet_name: string
  range_addr: string
  headers: string[]
  issue?: string
  approved: boolean
  facts: Fact[]
}
export type Hit = {
  chunk_id: string
  title: string
  content: string
  locator: string
  version_id: string
  bm25_rank?: number
  vector_rank?: number
  rrf_score?: number
  rerank_score?: number
  in_context: boolean
}
export type Session = { id: string; title: string; kb_id: string; created_at: string }
export type Citation = {
  ordinal: number
  title: string
  version_id: string
  locator: string
  excerpt: string
}
export type Msg = {
  id: string
  run_id?: string
  role: 'user' | 'assistant'
  content: string
  status: string
  citations?: Citation[]
}
// /admin and /admin/ both share the site's API and assets. Preserve the
// relative base for installations served under an existing subdirectory.
const site = new URL(/^\/admin\/?$/.test(location.pathname) ? '/' : './', document.baseURI)
export const publicAsset = (path: string) => new URL(path, site).pathname
const base = new URL('api/', site)
const tokenKey = 'business-rag:' + base.pathname
export const token = () => sessionStorage.getItem(tokenKey)
export const saveToken = (value?: string) =>
  value ? sessionStorage.setItem(tokenKey, value) : sessionStorage.removeItem(tokenKey)
export const wsURL = new URL('chat', base).href.replace(/^http/, 'ws')
export const messageOf = (e: unknown) => (e instanceof Error ? e.message : '请求失败，请稍后重试')
export function uid() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('')
}
export async function request(path: string, method: string, body?: unknown, signal?: AbortSignal) {
  const current = token()
  const headers = new Headers()
  if (current) headers.set('Authorization', 'Bearer ' + current)
  const raw = body instanceof Blob
  const form = body instanceof FormData
  if (body !== undefined && !form)
    headers.set('Content-Type', raw ? 'application/octet-stream' : 'application/json')
  const response = await fetch(new URL(path, base), {
    method,
    headers,
    body: raw || form ? body : JSON.stringify(body),
    signal,
    cache: 'no-store',
  })
  if (!response.ok) {
    if (response.status === 401 && path !== 'login' && current === token())
      window.dispatchEvent(new Event('auth-expired'))
    const err = await response.json().catch(() => null)
    let detail = err?.detail
    if (Array.isArray(detail)) detail = detail.map((x: { msg: string }) => x.msg).join('，')
    throw new Error(
      typeof detail === 'string' ? detail : '请求未完成（HTTP ' + response.status + '）',
    )
  }
  return response
}
export async function api<T = void>(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await request(path, method, body, signal)
  if (response.status === 204 || response.headers.get('content-length') === '0')
    return undefined as T
  if (!response.headers.get('content-type')?.includes('json'))
    throw new Error('未收到接口数据，请检查服务地址')
  return response.json()
}
export async function download(version: string, title: string) {
  const res = await request('versions/' + encodeURIComponent(version) + '/file', 'GET')
  const cd = res.headers.get('content-disposition') || ''
  const filename = cd.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  const fallback = cd.match(/filename="([^"]+)"/i)?.[1]
  const el = document.createElement('a')
  el.download = fallback || title
  if (filename) {
    try {
      el.download = decodeURIComponent(filename)
    } catch {
      el.download = title
    }
  }
  const url = URL.createObjectURL(await res.blob())
  el.href = url
  el.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
export const roleNames: Record<Role, string> = {
  admin: '管理员',
  editor: '编辑者',
  viewer: '只读成员',
}
export const formatTime = (v?: string) =>
  v
    ? new Date(v).toLocaleString('zh-CN', {
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—'
