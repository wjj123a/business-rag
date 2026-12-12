import { readStoreRoute } from './customerRoutes'

// Keep only the last list position in this tab. No search terms or browsing history go to storage.
type Origin = { home: string; hash: string; id: string; y: number; offset?: number }
let origin: Origin | undefined

function productLink(id: string) {
  return Array.from(document.querySelectorAll<HTMLAnchorElement>('.product-card > a')).find(
    (link) => link.hash === '#/p/' + id,
  )
}

export function rememberCatalog(id: string) {
  const route = readStoreRoute()
  if (route.page !== '' && route.page !== 'browse') return
  origin = {
    home: route.home,
    hash: route.hash || '#/',
    id,
    y: window.scrollY,
    offset: productLink(id)?.getBoundingClientRect().top,
  }
}

export function catalogOrigin(id: string) {
  return origin?.id === id && origin.home === readStoreRoute().home ? origin.hash : undefined
}

export function restoreCatalog() {
  const route = readStoreRoute()
  if (!origin || route.home !== origin.home || (route.hash || '#/') !== origin.hash) return
  const { id, y, offset } = origin
  origin = undefined
  const link = productLink(id)
  const page = document.scrollingElement
  if (page)
    page.scrollTop =
      link && offset !== undefined ? page.scrollTop + link.getBoundingClientRect().top - offset : y
  link?.focus({ preventScroll: true })
}
