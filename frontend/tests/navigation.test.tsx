// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/"}
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, it, expect, vi } from 'vitest'
import {
  navigate,
  useAddress,
  workspaceRoute,
  useWorkspaceKB,
  rememberWorkspaceKB,
} from '../src/navigation'
import { readStoreRoute, safeDestination } from '../src/store/customerRoutes'
import { client } from '../src/store/shop'
import Store from '../src/store/Store'
import { PageBoundary, SkipToContent } from '../src/PageBoundary'

afterEach(() => {
  cleanup()
  history.replaceState(null, '', '/')
  sessionStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const route = (path: string) => readStoreRoute(new URL(path, location.origin))

it('retains store codes, product context and encoded filters without rewriting during render', () => {
  expect(route('/shop/abc#/p/SKU_1?v=lime&n=2')).toMatchObject({
    home: '/shop/abc',
    page: 'p',
    id: 'SKU_1',
    gated: false,
    query: 'v=lime&n=2',
  })
  expect(route('/#/browse?q=a?b&sort=desc').query).toBe('q=a?b&sort=desc')
  expect(route('/#/guide?product=boot').canonical).toBe('/chat?product=boot')
  expect(route('/chat?product=boot')).toMatchObject({ page: 'guide', query: 'product=boot' })
  expect(route('/chat#/orders/123')).toMatchObject({
    canonical: '/#/orders/123',
    gated: true,
    id: '123',
  })
  expect(route('/shop/abc#/guide?product=boot').canonical).toBeUndefined()
  expect(route('/shop/abc#/tickets/T_123')).toMatchObject({
    page: 'tickets',
    gated: false,
    id: 'T_123',
  })
  expect(location.href).toBe('https://example.invalid/')
})

it('normalizes only the original storefront login destinations', () => {
  expect(route('/shop/abc#/signup?next=%23%2Fbag')).toMatchObject({
    auth: 'register',
    next: '#/bag',
    canonical: '/shop/abc/register#next=%23%2Fbag',
  })
  expect(route('/login/?next=%23%2Forders%2FABC').canonical).toBe('/login#next=%23%2Forders%2FABC')
  for (const target of [
    '#/p/ab%2Fcd',
    '#/p/..',
    '#/orders/x/extra',
    '#/orders//',
    '//outside.invalid',
    '#/signup',
    '#/orders#next=foo',
  ]) {
    expect(safeDestination(target)).toBe('#/')
  }
  expect(route('/shop/abc#/orders/o/extra').page).toBe('missing')
})

it('preserves merchant filters and never resolves admin routes for members', () => {
  for (const hash of ['', '#/', '#/register']) {
    expect(workspaceRoute(hash, true).page.path).toBe('/overview')
    expect(workspaceRoute(hash, false).page.path).toBe('/chat')
  }
  expect(workspaceRoute('#/chat', true).page.path).toBe('/chat')
  expect(workspaceRoute('#/overview?start=2026-12-01&end=2026-12-07', true)).toMatchObject({
    page: { path: '/overview', scope: 'shop' },
    query: 'start=2026-12-01&end=2026-12-07',
  })
  expect(workspaceRoute('#/tickets?candidate=AB?1', true)).toMatchObject({
    page: { scope: 'shop', path: '/tickets' },
    query: 'candidate=AB?1',
  })
  expect(workspaceRoute('#/eval?tab=traces', true).query).toBe('tab=traces')
  for (const path of ['overview', 'orders', 'products', 'guide', 'tickets', 'users', 'eval']) {
    expect(workspaceRoute('#/' + path + '?id=bad', false)).toMatchObject({
      forbidden: true,
      page: { path: '/chat' },
      query: '',
    })
  }
  expect(workspaceRoute('#/library', false).forbidden).toBe(false)
  expect(workspaceRoute('#/unknown', true).missing).toBe(true)
})

it('keeps history and reload scope local to each signed-in user', () => {
  history.replaceState({ other: 7 }, '', '/admin#/orders?order=A')
  const owner = renderHook(() => useWorkspaceKB('owner'))
  const member = renderHook(() => useWorkspaceKB('member'))
  act(() => rememberWorkspaceKB('owner', 'kb-a'))
  expect(owner.result.current).toBe('kb-a')
  expect(member.result.current).toBe('')
  const original = history.state
  expect(original.other).toBe(7)
  act(() => rememberWorkspaceKB('owner', 'kb-b', '#/orders'))
  expect(location.hash).toBe('#/orders')
  expect(owner.result.current).toBe('kb-b')
  act(() => navigate('#/overview'))
  expect(owner.result.current).toBe('kb-b')
  act(() => {
    history.replaceState(original, '', '#/orders?order=A')
    window.dispatchEvent(new PopStateEvent('popstate', { state: original }))
  })
  expect(owner.result.current).toBe('kb-a')
  expect(member.result.current).toBe('')
})

it('syncs explicit navigation and native history events with duplicate and cross-origin protection', () => {
  const view = renderHook(() => useAddress())
  const push = vi.spyOn(history, 'pushState')
  act(() => {
    navigate('/login')
    navigate('/login')
    navigate('https://outside.invalid/')
  })
  expect(push).toHaveBeenCalledTimes(1)
  expect(view.result.current.pathname).toBe('/login')
  act(() => navigate('/register', true))
  expect(view.result.current.pathname).toBe('/register')
  act(() => {
    history.replaceState(null, '', '/shop/example#/browse')
    window.dispatchEvent(new PopStateEvent('popstate'))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
  expect(view.result.current.hash).toBe('#/browse')
})

it('isolates private state and stale session events when navigating between shops', async () => {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    calls.push(url)
    if (url.endsWith('/me')) return Response.json({ id: 'A', username: 'shop A buyer' })
    if (url.endsWith('/cart')) return Response.json([])
    return Response.json({ name: url.endsWith('main') ? '主店' : '分店', code: 'demo' })
  })
  const main = client('main')
  main.save('only-A')
  history.replaceState(null, '', '/#/account')
  render(<Store />)
  await screen.findByText('shop A buyer')
  act(() => navigate('/shop/demo#/account'))
  expect(screen.queryByText('shop A buyer')).toBeNull()
  await screen.findByText('登录成功后，自动返回我的账户。')
  expect(location.pathname).toBe('/shop/demo/login')
  expect(calls.some((path) => path.endsWith('/demo/me') || path.endsWith('/demo/cart'))).toBe(false)
  act(() => main.expire())
  expect(screen.queryByText('登录已过期，请重新登录')).toBeNull()
  expect(location.pathname).toBe('/shop/demo/login')
})
it('keeps keyboard navigation usable and resets a failed route when leaving it', ({
  onTestFinished,
}) => {
  const failure = new Error('chunk unavailable')
  const expectedFailure = (event: ErrorEvent) => {
    if (event.error === failure) event.preventDefault()
  }
  window.addEventListener('error', expectedFailure)
  onTestFinished(() => window.removeEventListener('error', expectedFailure))
  function Failed(): never {
    throw failure
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const view = render(
    <>
      <SkipToContent />
      <main data-content tabIndex={-1}>
        <PageBoundary home="#/chat" route="#/orders">
          <Failed />
        </PageBoundary>
      </main>
    </>,
  )
  fireEvent.click(screen.getByText('跳到主要内容'))
  expect(document.activeElement).toBe(screen.getByRole('main'))
  expect(screen.getByRole('alert').textContent).toContain('重新加载')
  view.rerender(
    <>
      <SkipToContent />
      <main data-content tabIndex={-1}>
        <PageBoundary home="#/chat" route="#/chat">
          已恢复
        </PageBoundary>
      </main>
    </>,
  )
  expect(screen.getByText('已恢复')).toBeTruthy()
})
