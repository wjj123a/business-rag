// The original merchant app lived at /#/library, /#/register, etc.
// Normalize only known bookmarks. Never treat a shop's order page as an admin page.
export function legacyAdmin(url: URL): string | null {
  if (url.pathname !== '/') return null
  const legacy = /^#\/(chat|library|search|users|register)(?:[/?]|$)/.test(url.hash)
  if (!legacy && url.searchParams.get('app') !== 'rag') return null
  const target = new URL(url)
  target.searchParams.delete('app')
  return '/admin' + target.search + (url.hash || '#/chat')
}

// A missing shop code must never silently direct a merchant to another storefront.
export function storefrontPath(code?: string) {
  if (!code || code === '.' || code === '..') return undefined
  return code === 'main' ? '/' : '/shop/' + encodeURIComponent(code)
}
