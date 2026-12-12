import { matchPath } from 'react-router'
import { splitHash } from '../navigation'

export type AuthMode = 'login' | 'register'

// Keep page recognition, titles, access checks and permitted return paths in sync.
const pages = [
  ['/', '', '', false],
  ['/browse', 'browse', '全部装备', false],
  ['/p/:id', 'p', '商品详情', false],
  ['/bag', 'bag', '购物车', true],
  ['/account', 'account', '我的账户', true],
  ['/checkout', 'checkout', '确认订单', true],
  ['/orders/:id', 'orders', '订单详情', true],
  ['/orders', 'orders', '我的订单', true],
  ['/guide', 'guide', '智能客服', false],
  ['/tickets/:id', 'tickets', '工单详情', false],
  ['/tickets', 'tickets', '我的工单', false],
] as const

export function shopHome(path: string) {
  return path.match(/^\/shop\/[^/]+/)?.[0] || '/'
}

function matchPage(hash: string) {
  const { path, query } = splitHash(hash)
  if (/[#\\\u0000-\u001f]/.test(hash.slice(1)) || !path || path.includes('//')) return
  for (const [pattern, page, title, gated] of pages) {
    const match = matchPath({ path: pattern, caseSensitive: true }, path)
    if (!match) continue
    const id = match.params.id
    if (id && !/^[\w-]+$/.test(id)) return
    return { page, title, gated, id, query }
  }
}

export function safeDestination(value: string | null) {
  return value && matchPage(value) ? value : '#/'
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

export function readStoreRoute(url = new URL(location.href)) {
  const { pathname, hash, search } = url
  const home = shopHome(pathname)
  const mode = pathname.match(/^\/(?:shop\/[^/]+\/)?(login|register)\/?$/)?.[1] as
    AuthMode | undefined
  const legacy = hash.match(/^#\/(signin|signup)(?:\?(.*))?$/)
  const auth = legacy ? (legacy[1] === 'signup' ? 'register' : 'login') : mode
  if (auth) {
    const params = new URLSearchParams(legacy ? legacy[2] : hash.slice(1) || search)
    const next = safeDestination(params.get('next'))
    return {
      home,
      auth,
      next,
      canonical: authAddress(home, auth, next),
      hash: '',
      page: auth,
      title: auth === 'login' ? '顾客登录' : '注册顾客账号',
      gated: false,
      id: undefined,
      query: '',
    }
  }

  const chat = /^\/chat\/?$/.test(pathname)
  const effective = chat && !hash ? '#/guide' + search : hash
  const route = matchPage(effective)
  let canonical: string | undefined
  if (home === '/' && route?.page === 'guide') {
    canonical = '/chat' + (route.query ? '?' + route.query : '')
  } else if (chat && hash) canonical = '/' + hash

  return {
    home,
    hash: effective,
    auth: undefined,
    next: '#/',
    canonical,
    ...(route ||
      ({ page: 'missing', title: '页面未找到', gated: false, id: undefined, query: '' } as const)),
  }
}
