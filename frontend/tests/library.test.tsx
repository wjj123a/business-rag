// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { App } from 'antd'
import Library from '../src/Library'
import { useUploads } from '../src/uploads'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function pending<T>() {
  let finish!: (value: T) => void
  const promise = new Promise<T>((resolve) => {
    finish = resolve
  })
  return { promise, finish }
}

beforeEach(() => {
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
  const styles = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (el: Element) => styles(el))
})

function showLibrary(role: 'admin' | 'editor') {
  const kb = {
    id: 'k',
    name: '店铺资料',
    shop_id: 's',
    shop_name: '旗舰店',
    shop_code: 'main',
    role,
    kind: 'general',
  }
  return render(
    <App>
      <Library
        kb={kb}
        kbs={[kb]}
        user={{ id: 'u', username: role, is_admin: false }}
        refresh={async () => {}}
        uploads={[]}
        control={{ add() {}, pause() {}, resume() {}, clear() {} }}
        done={0}
      />
    </App>,
  )
}

const versions = ['withdrawn', 'published'].map((status, i) => ({
  id: 'doc',
  version_id: 'v' + (i + 1),
  version_no: i + 1,
  title: '退货规则.pdf',
  status,
  created_at: '2026-12-01T00:00:00Z',
}))

it('hides withdrawn downloads and deletion for editors but allows a new version', async () => {
  vi.stubGlobal('fetch', async () => Response.json(versions))
  showLibrary('editor')
  const withdrawn = within((await screen.findByText('已撤回')).closest('tr')!)
  expect(withdrawn.queryByText('原件')).toBeNull()
  expect(withdrawn.queryByText('删除版本')).toBeNull()
  expect(withdrawn.getByText('上传新版')).toBeTruthy()
  expect(screen.getAllByText('原件')).toHaveLength(1)
}, 15000)

it('requires confirmation, keeps failed deletions visible and removes only the selected version', async () => {
  let rows = versions
  const deletes: string[] = []
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    if (init.method === 'DELETE') {
      deletes.push(url.pathname)
      if (deletes.length === 1) return Response.json({ detail: '暂时无法删除' }, { status: 409 })
      rows = versions.slice(1)
      return Response.json({ status: 'deleted' })
    }
    return Response.json(rows)
  })
  showLibrary('admin')
  const remove = await screen.findByRole('button', { name: '删除版本' })
  expect(screen.getAllByText('原件')).toHaveLength(1)
  expect(within(remove.closest('tr')!).queryByText('原件')).toBeNull()
  fireEvent.click(remove)
  const dialog = within(await screen.findByRole('dialog', { name: '删除已撤回版本？' }))
  expect(dialog.getByText(/退货规则.pdf.*V1/)).toBeTruthy()
  expect(dialog.getByText(/后台保留原件/)).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: /取\s*消/ }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(deletes).toEqual([])
  fireEvent.click(remove)
  fireEvent.click(await screen.findByRole('button', { name: '确认删除' }))
  expect(await screen.findByText('暂时无法删除')).toBeTruthy()
  expect(screen.getByText('已撤回')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
  await waitFor(() => expect(screen.queryByText('已撤回')).toBeNull())
  expect(screen.getByText('已发布')).toBeTruthy()
  expect(screen.getByText('原件')).toBeTruthy()
  expect(deletes).toEqual(['/api/versions/v1', '/api/versions/v1'])
}, 25000)

it('keeps a slow document response, displays the whole error, and stops polling on exit', async () => {
  vi.useFakeTimers()
  const first = pending<Response>()
  const fetch = vi.fn(() => first.promise)
  vi.stubGlobal('fetch', fetch)
  const view = showLibrary('editor')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(9500)
  })
  expect(fetch).toHaveBeenCalledTimes(1)
  const title = 'A'.repeat(120) + '.pdf'
  const error = '文档解析失败，第 23 页无法识别文字。请检查页面是否清晰。'
  await act(async () => {
    first.finish(
      Response.json([
        {
          id: 'd',
          version_id: 'v',
          version_no: 2,
          title,
          status: 'failed',
          error,
          created_at: '2026-12-01T00:00:00Z',
        },
      ]),
    )
    await vi.advanceTimersByTimeAsync(10)
  })
  expect(screen.getByText(title)).toBeTruthy()
  expect(screen.getByText(error)).toBeTruthy()
  expect(screen.getByRole('button', { name: '查看失败原因与处理建议' })).toBeTruthy()
  view.unmount()
  await vi.advanceTimersByTimeAsync(60000)
  expect(fetch).toHaveBeenCalledTimes(1)
}, 15000)

it('reports confirmed bytes on resume and waits for the merge before displaying 100%', async () => {
  const part = pending<Response>()
  const merge = pending<Response>()
  vi.stubGlobal('fetch', async (url: URL) => {
    if (url.pathname.endsWith('/uploads'))
      return Response.json({ id: 'up', part_size: 4, uploaded: [2] })
    if (url.pathname.endsWith('/parts/1')) return part.promise
    if (url.pathname.endsWith('/complete')) return merge.promise
    throw new Error('Unexpected upload request')
  })
  const file = {
    name: 'sample.md',
    size: 5,
    slice: () => ({ arrayBuffer: async () => new Uint8Array(5).buffer }),
  } as File
  const { result } = renderHook(() => useUploads())
  act(() => result.current[1].add('kb', [file]))
  await waitFor(() =>
    expect(result.current[0][0]).toMatchObject({ state: 'uploading', progress: 20 }),
  )
  part.finish(Response.json({}))
  await waitFor(() =>
    expect(result.current[0][0]).toMatchObject({ state: 'merging', progress: 99 }),
  )
  merge.finish(Response.json({ version_id: 'v' }))
  await waitFor(() =>
    expect(result.current[0][0]).toMatchObject({
      state: 'done',
      progress: 100,
      versionId: 'v',
      parts: { confirmed: 2, total: 2 },
    }),
  )
})

it('carries the version filename and status filters across card and table views', async () => {
  const current = { ...versions[1], filename: '新规则.xlsx' }
  vi.stubGlobal('fetch', async () => Response.json([versions[0], current]))
  showLibrary('editor')
  fireEvent.click(await screen.findByText('已发布版本'))
  fireEvent.change(screen.getByLabelText('按文档名搜索'), { target: { value: '新规则' } })
  fireEvent.click(screen.getByRole('button', { name: '卡片视图' }))
  expect(screen.queryByText('已撤回')).toBeNull()
  expect(screen.getByText('查看表格').closest('article')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '表格视图' }))
  expect(screen.getByText('查看表格').closest('tr')).toBeTruthy()
  expect((screen.getByLabelText('按文档名搜索') as HTMLInputElement).value).toBe('新规则')
  expect(screen.getByText('已发布版本').closest('button')?.getAttribute('aria-pressed')).toBe(
    'true',
  )
}, 15000)

it('only reads the selected source and cancels stale excerpts when the selection changes', async () => {
  const stale = pending<Response>()
  let firstSignal: AbortSignal | undefined
  const calls: string[] = []
  vi.stubGlobal('fetch', async (url: URL, opts: RequestInit) => {
    if (url.pathname.endsWith('/documents'))
      return Response.json([{ ...versions[1], filename: '客服.md' }])
    if (url.pathname.endsWith('/preview'))
      return Response.json({
        total: 2,
        items: [1, 2].map((n) => ({
          chunk_no: n,
          locator: '第 ' + n + ' 行',
          content: '样本内容 ' + n,
          kind: 'text',
        })),
      })
    calls.push(url.pathname)
    if (url.pathname.endsWith('/source/1')) {
      firstSignal = opts.signal!
      return stale.promise
    }
    return Response.json({ type: 'lines', rows: [{ n: 2, hit: true, value: '最新原文' }] })
  })
  showLibrary('editor')
  fireEvent.click(await screen.findByText('查看解析'))
  await waitFor(() => expect(firstSignal).toBeDefined())
  fireEvent.click(screen.getByText('样本内容 2'))
  expect(await screen.findByText('最新原文')).toBeTruthy()
  expect(firstSignal?.aborted).toBe(true)
  await act(async () =>
    stale.finish(Response.json({ type: 'lines', rows: [{ n: 1, hit: true, value: '旧原文' }] })),
  )
  expect(screen.queryByText('旧原文')).toBeNull()
  expect(calls).toEqual(['/api/versions/v2/source/1', '/api/versions/v2/source/2'])
}, 15000)
