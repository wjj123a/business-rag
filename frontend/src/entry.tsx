import './Appearance'
import { createRoot } from 'react-dom/client'
import { legacyAdmin } from './site'

async function start() {
  const bookmark = legacyAdmin(new URL(location.href))
  if (bookmark) history.replaceState(null, '', bookmark)
  if (/^\/admin\/?$/.test(location.pathname)) {
    document.title = '商知 · 商家工作台'
    document.querySelector('link[rel="icon"]')?.setAttribute('href', '/mark.svg')
    await import('./main')
    return
  }
  // Opening a saved hash link while already on the storefront need not reload the document.
  window.addEventListener('hashchange', () => {
    const target = legacyAdmin(new URL(location.href))
    if (target) location.replace(target)
  })
  if (
    /^\/(?:shop\/[^/]+\/?)?$/.test(location.pathname) &&
    (!location.hash || location.hash === '#/')
  ) {
    const hero = document.createElement('link')
    hero.rel = 'preload'
    hero.as = 'image'
    hero.href = '/store-media/hero.webp'
    hero.fetchPriority = 'high'
    document.head.append(hero)
  }
  const { default: Store } = await import('./store/Store')
  createRoot(document.getElementById('root')!).render(<Store />)
}

void start().catch(() => {
  const root = document.getElementById('root')
  if (!root) return
  const panel = document.createElement('div')
  panel.className = 'route-failure'
  panel.setAttribute('role', 'alert')
  const text = document.createElement('p')
  text.textContent = '页面资源加载失败，请检查网络后重试。'
  const retry = document.createElement('button')
  retry.textContent = '重新加载'
  retry.onclick = () => location.reload()
  panel.append(text, retry)
  root.replaceChildren(panel)
})
