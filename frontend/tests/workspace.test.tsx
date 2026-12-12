// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/rag/#/chat"}
import { it, expect, vi } from 'vitest'
import { act, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { navigate } from '../src/navigation'

// Test the frame independently from chart layout and data aggregation.
vi.mock('../src/Overview', () => ({
  default: ({ shopId, query }: { shopId: string; query: string }) => (
    <div data-testid="overview">
      {shopId}:{query}
    </div>
  ),
}))

it('signs in with a password, opens documents and retrieval, then signs out', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: /min-width/.test(query),
    media: query,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  const readStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (el: Element) => readStyle(el))
  const reason = '解析失败，请确认文件格式。\n第 12 页无法提取文字，请核对原件。'
  let retried = false
  const requests: string[] = []
  let admin = true
  vi.stubGlobal('fetch', async (url: URL, options: RequestInit) => {
    requests.push(options.method + ' ' + url.pathname)
    if (url.pathname === '/rag/api/versions/pdf/retry' && options.method === 'POST') {
      retried = true
      return Response.json({ status: 'queued' })
    }
    const map: Record<string, unknown> = {
      login: {
        token: 'mock',
        user: { id: '1', username: admin ? 'admin' : 'member', is_admin: admin },
      },
      kbs: [
        {
          id: 'kb',
          name: '电商示例库',
          shop_name: '店铺',
          shop_id: 'shop',
          shop_code: 'alpine',
          kind: 'general',
          role: 'admin',
        },
        ...(admin
          ? [
              {
                id: 'kb-b',
                name: '户外指南',
                shop_name: '分店',
                shop_id: 'second',
                shop_code: 'branch',
                kind: 'general',
                role: 'admin',
              },
            ]
          : []),
      ],
      status: {
        llm: false,
        embedding: false,
        rerank: false,
        storage: '本地文件',
        queue: '数据库任务队列',
        search: '本地 BM25',
      },
      documents: [
        {
          id: 'd2',
          version_id: 'pdf',
          version_no: 2,
          title: '售后附件.pdf',
          status: retried ? 'queued' : 'failed',
          error: retried ? null : reason,
          created_at: '2026-12-01T00:00:00Z',
        },
        {
          id: 'd',
          version_id: 'v',
          version_no: 1,
          title: '售后政策.md',
          status: 'published',
          created_at: '2026-12-01T00:00:00Z',
        },
      ],
    }
    return Response.json(map[url.pathname.split('/').pop()!] || [])
  })
  await import('../src/main')
  fireEvent.change(await screen.findByPlaceholderText('输入用户名'), { target: { value: 'admin' } })
  fireEvent.change(screen.getByPlaceholderText('输入密码'), { target: { value: 'mock' } })
  fireEvent.submit(document.querySelector('form')!)
  expect(await screen.findByText('今天想查什么？', {}, { timeout: 6000 })).toBeTruthy()
  expect(requests[0]).toBe('POST /rag/api/login')
  expect(screen.getByRole('combobox', { name: '当前知识库' })).toBeTruthy()
  const link = (hash: string) =>
    document.querySelector<HTMLAnchorElement>('a[href="#/' + hash + '"]')!
  expect(link('products')).toBeTruthy()
  expect(link('orders')).toBeTruthy()
  expect(link('overview')).toBeTruthy()
  const nav = within(screen.getByRole('navigation', { name: '工作台导航' }))
  for (const label of ['店铺运营', '客服与工单', '知识中心', 'AI 运营', '系统设置']) {
    expect(nav.getByRole('group', { name: label })).toBeTruthy()
  }
  expect(screen.getByLabelText('前往商城').getAttribute('href')).toBe('/shop/alpine')
  fireEvent.click(link('library'))
  expect(await screen.findByText('售后政策.md', {}, { timeout: 6000 })).toBeTruthy()
  expect(screen.getByText('上传文档')).toBeTruthy()
  // Touch and keyboard users should not need to hover over a clipped status cell.
  fireEvent.click(screen.getByRole('button', { name: '查看失败原因与处理建议' }))
  const details = within(await screen.findByRole('dialog', { name: '文档处理失败' }))
  expect(details.getByText(/第 12 页/).textContent).toBe(reason)
  expect(details.getByText(/页面清晰度和方向/)).toBeTruthy()
  expect(details.getByRole('button', { name: '上传新版' })).toBeTruthy()
  fireEvent.click(details.getByRole('button', { name: '重试当前版本' }))
  expect(await screen.findByText('排队中')).toBeTruthy()
  expect(screen.queryByText('查看失败原因与处理建议')).toBeNull()
  fireEvent.click(link('search'))
  await waitFor(() => expect(screen.getByText('开始检索')).toBeTruthy())
  act(() => navigate('#/'))
  expect((await screen.findByTestId('overview')).textContent).toBe('shop:')
  expect(location.hash).toBe('#/overview')
  act(() => navigate('#/overview?start=2026-12-01&end=2026-12-07'))
  expect(screen.getByTestId('overview').textContent).toContain('shop:start=2026-12-01')
  const scope = screen.getByRole('combobox', { name: '当前店铺' })
  fireEvent.mouseDown(scope.closest('.ant-select-selector')!)
  fireEvent.click(await screen.findByText('分店', { selector: '.ant-select-item-option-content' }))
  await waitFor(() => expect(screen.getByTestId('overview').textContent).toBe('second:'))
  expect(location.hash).toBe('#/overview')
  expect(screen.getByLabelText('前往商城').getAttribute('href')).toBe('/shop/branch')
  fireEvent.click(screen.getByLabelText('收起侧栏'))
  expect(nav.getByRole('link', { name: '运营概览' }).getAttribute('aria-current')).toBe('page')
  expect(nav.queryByText('店铺运营')).toBeNull()
  fireEvent.click(screen.getByLabelText('展开侧栏'))
  fireEvent.click(screen.getByLabelText('账户 admin'))
  fireEvent.click(await screen.findByText('退出登录'))
  expect(await screen.findByText('登录工作台')).toBeTruthy()
  // Even a knowledge-base admin cannot open the shop tools without workspace admin rights.
  admin = false
  history.replaceState(null, '', '#/orders')
  fireEvent.change(screen.getByPlaceholderText('输入用户名'), { target: { value: 'member' } })
  fireEvent.change(screen.getByPlaceholderText('输入密码'), { target: { value: 'mock' } })
  fireEvent.submit(document.querySelector('form')!)
  expect(await screen.findByText('今天想查什么？', {}, { timeout: 6000 })).toBeTruthy()
  expect(link('products')).toBeNull()
  expect(link('orders')).toBeNull()
  expect(link('overview')).toBeNull()
  expect(link('tickets')).toBeNull()
  expect(link('eval')).toBeNull()
  expect(link('users')).toBeNull()
  expect(screen.getByLabelText('前往商城').getAttribute('href')).toBe('/shop/alpine')
  expect(requests.some((request) => request.includes('/api/merchant/'))).toBe(false)
  fireEvent.click(screen.getByLabelText('账户 member'))
  fireEvent.click(await screen.findByText('退出登录'))
  expect(await screen.findByText('登录工作台')).toBeTruthy()
  expect(requests.some((request) => request.includes('/api/device'))).toBe(false)
  vi.unstubAllGlobals()
}, 45000)
