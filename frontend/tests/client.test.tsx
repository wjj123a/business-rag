// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/rag/#/chat"}
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  act,
  render,
  renderHook,
  cleanup,
  waitFor,
  within,
  screen,
  fireEvent,
} from '@testing-library/react'
import { App } from 'antd'
import Chat from '../src/Chat'
import Library from '../src/Library'
import type { KB } from '../src/api'
import { api, saveToken, wsURL } from '../src/api'
import { useUploads } from '../src/uploads'

beforeEach(() => {
  saveToken('test-token')
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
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
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  saveToken()
})
it('previews eligible PDFs for editors, pages OCR text and clears it on a library switch', async () => {
  const readStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (el: Element) => readStyle(el))
  let pageSignal: AbortSignal | undefined
  const urls: string[] = []
  vi.stubGlobal('fetch', async (url: URL, options: RequestInit) => {
    if (url.pathname.endsWith('/documents'))
      return Response.json(
        [
          ['待核对.PDF', 'ready'],
          ['已发布.pdf', 'published'],
          ['表格.xlsx', 'ready'],
          ['排队.pdf', 'queued'],
        ].map(([title, status], i) => ({
          id: 'd' + i,
          version_id: 'v' + i,
          version_no: 1,
          title,
          status,
          created_at: '2026-12-01T00:00:00Z',
        })),
      )
    urls.push(url.pathname + url.search)
    pageSignal = options.signal!
    const first = url.searchParams.get('offset') === '0'
    return Response.json({
      total: 11,
      items: [
        {
          chunk_no: first ? 0 : 10,
          kind: first ? 'ocr' : 'text',
          locator: first ? '第 1 页' : '第 9 页',
          content: first ? '识别到的订单金额' : '原生文本末段',
        },
      ],
    })
  })
  function workspace(id: string, role: KB['role']) {
    const kb = {
      id,
      name: id,
      kind: 'general',
      shop_id: 's',
      shop_code: 'main',
      shop_name: '店铺',
      role,
    }
    return (
      <App>
        <Library
          kb={kb}
          kbs={[kb]}
          user={{ id: 'u', username: '编辑', is_admin: false }}
          refresh={async () => {}}
          uploads={[]}
          control={{ add() {}, pause() {}, resume() {}, clear() {} }}
          done={0}
        />
      </App>
    )
  }
  const view = render(workspace('first', 'editor'))
  const buttons = await screen.findAllByRole('button', { name: '查看解析' })
  expect(buttons).toHaveLength(2)
  fireEvent.click(buttons[0])
  expect(await screen.findByText('识别到的订单金额')).toBeTruthy()
  expect(screen.getByText(/机器识别可能有误/)).toBeTruthy()
  fireEvent.click(within(screen.getByRole('dialog')).getByText('2'))
  expect(await screen.findByText('原生文本末段')).toBeTruthy()
  expect(screen.queryByText(/机器识别可能有误/)).toBeNull()
  expect(urls).toEqual([
    '/rag/api/versions/v0/preview?offset=0&limit=10',
    '/rag/api/versions/v0/preview?offset=10&limit=10',
  ])
  view.rerender(workspace('other', 'viewer'))
  await screen.findByText('已发布.pdf')
  expect(pageSignal?.aborted).toBe(true)
  expect(screen.queryByText('原生文本末段')).toBeNull()
  expect(screen.queryByText('查看解析')).toBeNull()
}, 12000)
it('keeps HTTP and WS under the deployment prefix and credentials out of URLs', async () => {
  const fetch = vi.fn(async () => Response.json({ ok: true }))
  vi.stubGlobal('fetch', fetch)
  await api('me')
  const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit]
  expect(url.href).toBe('https://example.invalid/rag/api/me')
  expect(new Headers(init.headers).get('Authorization')).toBe('Bearer test-token')
  expect(wsURL).toBe('wss://example.invalid/rag/api/chat')
})
it('resumes a file by SHA256, skipping confirmed parts and merging once', async () => {
  const requests: { url: string; body: unknown }[] = []
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    requests.push({ url: url.pathname, body: init.body })
    return Response.json(
      url.pathname.endsWith('uploads') ? { id: 'up', part_size: 1, uploaded: [2] } : {},
    )
  })
  const { result } = renderHook(() => useUploads())
  const file = {
    name: 'sample.md',
    size: 3,
    slice: (a: number, b: number) => ({
      arrayBuffer: async () => new TextEncoder().encode('abc'.slice(a, b)).buffer,
    }),
  } as File
  act(() => result.current[1].add('kb', [file]))
  await waitFor(() => expect(result.current[0][0].state).toBe('done'))
  expect(JSON.parse(requests[0].body as string).sha256).toBe(
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  )
  expect(requests.map((r) => r.url)).toEqual([
    '/rag/api/uploads',
    '/rag/api/uploads/up/parts/1',
    '/rag/api/uploads/up/parts/3',
    '/rag/api/uploads/up/complete',
  ])
})
it('renders tokens once, replaces them with the final answer and shows verified sources', async () => {
  class Socket {
    static instance: Socket
    readyState = 1
    send = vi.fn()
    close = vi.fn()
    onopen!: () => void
    onmessage!: (e: { data: string }) => void
    constructor() {
      Socket.instance = this
    }
    emit(data: unknown) {
      this.onmessage({ data: JSON.stringify(data) })
    }
  }
  vi.stubGlobal('WebSocket', Socket)
  render(
    <App>
      <Chat
        kb={{
          id: 'kb',
          name: '电商示例库',
          shop_name: '店铺',
          shop_code: 'main',
          shop_id: '1',
          kind: 'general',
          role: 'viewer',
        }}
      />
    </App>,
  )
  fireEvent.click(screen.getByText('七天无理由退货有哪些条件？'))
  const ws = Socket.instance
  act(() => {
    ws.onopen()
    ws.emit({ type: 'START', session_id: '1' })
    ws.emit({ type: 'TOKEN', text: '正在' })
    ws.emit({ type: 'TOKEN', text: '查询' })
  })
  expect(JSON.parse(ws.send.mock.calls[0][0])).toMatchObject({ token: 'test-token', kb_id: 'kb' })
  expect(await screen.findByText('正在查询')).toBeTruthy()
  // A terminal event can arrive before the next frame. Its verified text must win.
  act(() => ws.emit({ type: 'TOKEN', text: '未核对的草稿' }))
  act(() =>
    ws.emit({
      type: 'DONE',
      content: '请保留包装',
      citations: [
        {
          ordinal: 1,
          title: '售后手册',
          locator: '第 8 页',
          version_id: 'v1',
          excerpt: '商品需保留包装',
        },
      ],
    }),
  )
  expect(screen.queryByText('正在查询')).toBeNull()
  expect(screen.queryByText(/未核对的草稿/)).toBeNull()
  expect(screen.getByText('请保留包装')).toBeTruthy()
  expect(screen.getByText('[1] 售后手册')).toBeTruthy()
})
