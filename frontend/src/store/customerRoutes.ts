export type AuthMode = 'login' | 'register'

export function shopHome(path: string) {
  return path.match(/^\/shop\/[^/]+/)?.[0] || '/'
}

export function safeDestination(value: string | null) {
  if (!value || /[#\\\u0000-\u001f]/.test(value.slice(1))) return '#/'
  const path = value.split('?', 1)[0]
  return /^#\/(?:browse|bag|account|checkout|guide|p\/[\w-]+|(?:orders|tickets)(?:\/[\w-]+)?)?$/.test(
    path,
  )
    ? value
    : '#/'
}

export function authAddress(home: string, mode: AuthMode, destination: string) {
  const next = safeDestination(destination)
  // Keep product choices, search terms and order identifiers out of access logs.
  return (
    (home === '/' ? '' : home) +
    '/' +
    mode +
    (next === '#/' ? '' : '#next=' + encodeURIComponent(next))
  )
}

type Route = { home: string; hash: string; auth?: AuthMode; next?: string }
export function readStoreRoute(): Route {
  const { pathname, hash, search } = location
  const home = shopHome(pathname)
  const mode = pathname.match(/^\/(?:shop\/[^/]+\/)?(login|register)\/?$/)?.[1] as
    AuthMode | undefined
  const legacy = hash.match(/^#\/(signin|signup)(?:\?(.*))?$/)
  const auth = legacy ? (legacy[1] === 'signup' ? 'register' : 'login') : mode
  if (auth) {
    const params = new URLSearchParams(legacy ? legacy[2] : hash.slice(1) || search)
    const next = safeDestination(params.get('next'))
    const url = authAddress(home, auth, next)
    if (pathname + search + hash !== url) history.replaceState(null, '', url)
    return { home, auth, next, hash: '' }
  }
  if (/^\/chat\/?$/.test(pathname)) {
    if (!hash) return { home, hash: '#/guide' + search }
    history.replaceState(null, '', '/' + hash)
  }
  if (home === '/' && /^#\/guide(?:\?|$)/.test(hash)) {
    history.replaceState(null, '', '/chat' + hash.slice('#/guide'.length))
  }
  return { home, hash }
}

export function isProtected(page: string) {
  // Customer care and guest tickets have their own visitor identity.
  return ['bag', 'orders', 'checkout', 'account'].includes(page)
}
