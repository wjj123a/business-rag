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
  const { default: Store } = await import('./store/Store')
  createRoot(document.getElementById('root')!).render(<Store />)
}

void start().catch(() => {
  const label = document.querySelector('[role="status"]')
  if (label) label.textContent = '页面资源加载失败，请刷新重试。'
})
