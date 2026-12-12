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

export const workspacePages = [
  { path: '/chat', name: '智能问答', scope: 'kb' },
  { path: '/library', name: '知识库管理', scope: 'kb' },
  { path: '/search', name: '检索测试', scope: 'kb' },
  { path: '/products', name: '商品与库存', scope: 'shop' },
  { path: '/orders', name: '订单管理', scope: 'shop' },
  { path: '/guide', name: '对客知识与素材', scope: 'shop' },
  { path: '/tickets', name: '工单与知识改进', scope: 'shop' },
  { path: '/eval', name: '评测与调试', scope: 'shop' },
  { path: '/users', name: '账户管理', scope: 'workspace' },
] as const

export function workspaceRoute(hash: string, admin: boolean) {
  const { path, query } = splitHash(hash)
  const target = path === '/' || path === '/register' ? '/chat' : path
  const requested = workspacePages.find((r) =>
    matchPath({ path: r.path, caseSensitive: true }, target),
  )
  const forbidden = !!requested && !admin && requested.scope !== 'kb'
  const page = !requested || forbidden ? workspacePages[0] : requested
  return { page, query: forbidden ? '' : query, forbidden, missing: !requested }
}
