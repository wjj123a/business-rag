import { useMemo, useSyncExternalStore } from 'react'
import { matchPath, parsePath } from 'react-router'

// Both apps combine document URLs with hash links. The browser emits two events for
// some traversals and none for pushState. Subscribe to one stable URL snapshot.
const changed = 'business-rag:navigation'
const events = ['popstate', 'hashchange', changed] as const
function subscribe(listener: () => void) {
  for (const name of events) window.addEventListener(name, listener)
  return () => {
    for (const name of events) window.removeEventListener(name, listener)
  }
}
const current = () => location.href
export function useAddress() {
  const href = useSyncExternalStore(subscribe, current)
  return useMemo(() => new URL(href), [href])
}
export function navigate(path: string, replace = false) {
  const next = new URL(path, location.href)
  if (next.origin !== location.origin || next.href === location.href) return
  if (replace) history.replaceState(history.state, '', next)
  else history.pushState(null, '', next)
  window.dispatchEvent(new Event(changed))
}

export function splitHash(hash: string) {
  const { pathname, search, hash: extra } = parsePath(hash.slice(1))
  return {
    path: extra || (hash && !hash.startsWith('#/')) ? '' : pathname || '/',
    query: search?.slice(1) || '',
  }
}

// The active KB also determines the shop. Store identifiers only, never credentials
// or permission flags. Workspace revalidates the selection against the user's KBs.
const selectionKey = (userId: string) => 'business-rag:kb:' + userId
export function useWorkspaceKB(userId: string) {
  return useSyncExternalStore(subscribe, () => {
    const entry = history.state?.workspaceKB
    return entry?.userId === userId && typeof entry.id === 'string'
      ? entry.id
      : sessionStorage.getItem(selectionKey(userId)) || ''
  })
}
export function rememberWorkspaceKB(userId: string, id: string, hash?: string) {
  const entry = history.state?.workspaceKB
  sessionStorage.setItem(selectionKey(userId), id)
  if (entry?.userId === userId && entry.id === id && !hash) return
  history.replaceState({ ...history.state, workspaceKB: { userId, id } }, '', hash || location.href)
  window.dispatchEvent(new Event(changed))
}

const overview = { path: '/overview', name: '运营概览', scope: 'shop', group: '店铺运营' } as const
const chat = { path: '/chat', name: '智能问答', scope: 'kb', group: '知识中心' } as const
export const workspaceHome = (admin: boolean) => (admin ? overview : chat)
export const workspacePages = [
  overview,
  { path: '/products', name: '商品与库存', scope: 'shop', group: '店铺运营' },
  { path: '/orders', name: '订单管理', scope: 'shop', group: '店铺运营' },
  { path: '/tickets', name: '工单与知识改进', scope: 'shop', group: '客服与工单' },
  { path: '/guide', name: '对客知识与素材', scope: 'shop', group: '客服与工单' },
  chat,
  { path: '/library', name: '知识库管理', scope: 'kb', group: '知识中心' },
  { path: '/search', name: '检索测试', scope: 'kb', group: '知识中心' },
  { path: '/eval', name: '评测与调试', scope: 'shop', group: 'AI 运营' },
  { path: '/users', name: '账户管理', scope: 'workspace', group: '系统设置' },
] as const

export function workspaceRoute(hash: string, admin: boolean) {
  const { path, query } = splitHash(hash)
  const home = workspaceHome(admin)
  const target = path === '/' || path === '/register' ? home.path : path
  const requested = workspacePages.find((r) =>
    matchPath({ path: r.path, caseSensitive: true }, target),
  )
  const forbidden = !!requested && !admin && requested.scope !== 'kb'
  const page = !requested || forbidden ? home : requested
  return { page, query: forbidden ? '' : query, forbidden, missing: !requested }
}
