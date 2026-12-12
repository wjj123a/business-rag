// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/admin/#/search"}
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { App } from 'antd'
import Search from '../src/Search'
import type { KB } from '../src/api'

const kb: KB = {
  id: 'k',
  name: '测试库',
  shop_name: '本店',
  shop_id: 'a',
  shop_code: 's',
  role: 'viewer',
  kind: 'general',
}
const hit = {
  chunk_id: 'c',
  version_id: 'v',
  title: '售后规定',
  locator: '第 1 页',
  content: '退货运费',
  in_context: true,
  bm25_rank: 1,
  vector_rank: null,
  rrf_score: 1 / 61,
  rerank_score: null,
}
const data = {
  hits: [hit, { ...hit, chunk_id: 'd', title: '相同内容', in_context: false, bm25_rank: 2 }],
  query: '退货规则 那邮费呢？',
  keyword_query: '退货规则 那运费呢？',
  terms: ['退货', '规则', '运费'],
  notes: [],
  trace: {
    elapsed_ms: 12.5,
    stages: {
      rewrite: { status: 'done', count: 3, changed: true, ms: 2, engine: '同义词与分词' },
      keyword: { status: 'done', count: 2, engine: '本地 BM25', ms: 8 },
      vector: { status: 'off' },
      fusion: { status: 'done', count: 2, ms: 1 },
      rerank: { status: 'off' },
      context: { status: 'done', count: 1, ms: 0 },
    },
  },
}
const click = (text: string) => fireEvent.click(screen.getByRole('button', { name: text }))
const fill = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
const app = (id = 'k') => (
  <App>
    <Search kb={{ ...kb, id }} />
  </App>
)

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  const read = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (el: Element) => read(el))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('uses the active KB, prior question and effective date, then shows the measured stages and filters candidates', async () => {
  const fetcher = vi.fn(async (_url: URL, _options: RequestInit) => Response.json(data))
  vi.stubGlobal('fetch', fetcher)
  render(app())
  click('添加上一问')
  fill('上一问', '退货规则')
  fill('检索问题', '那邮费呢？')
  click('适用时间')
  fill('适用时间', '2026-01-01T12:12:12')
  click('开始检索')
  expect(await screen.findByText('命中 2 条，选入上下文 1 条')).toBeTruthy()
  const [url, options] = fetcher.mock.calls[0]
  expect(url.pathname).toBe('/api/search/trace')
  expect(JSON.parse(String(options.body))).toEqual({
    kb_id: 'k',
    previous_question: '退货规则',
    question: '那邮费呢？',
    as_of: new Date('2026-01-01T12:12:12').toISOString(),
  })
  expect(screen.getAllByText('未启用')).toHaveLength(2)
  expect(screen.getByText('12.5 ms')).toBeTruthy()
  expect(screen.getByText(data.keyword_query)).toBeTruthy()
  expect(screen.getByText('相同内容')).toBeTruthy()
  click('只看引用候选')
  expect(screen.queryByText('相同内容')).toBeNull()
  expect(screen.getByText('引用候选 [1]')).toBeTruthy()
  expect(screen.getByText('第 1 页')).toBeTruthy()
})

it('surfaces channel failure, handles invalid responses and distinguishes an empty effective period', async () => {
  const trace = {
    elapsed_ms: 3,
    stages: {
      ...data.trace.stages,
      keyword: { status: 'skipped' },
      context: { status: 'skipped' },
      fusion: { status: 'skipped' },
    },
  }
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        ...data,
        notes: ['向量检索暂不可用'],
        trace: {
          ...data.trace,
          stages: { ...data.trace.stages, vector: { status: 'fallback', ms: 1 } },
        },
      }),
    )
    .mockResolvedValueOnce(Response.json({ hits: [] }))
    .mockResolvedValueOnce(Response.json({ ...data, trace, hits: [] }))
  vi.stubGlobal('fetch', fetcher)
  render(app())
  fill('检索问题', '退货')
  click('开始检索')
  expect(await screen.findByText('向量检索暂不可用')).toBeTruthy()
  expect(screen.getByText('已降级')).toBeTruthy()
  click('开始检索')
  await screen.findByText(/未收到完整的检索记录/)
  expect(screen.queryByText('售后规定')).toBeNull()
  click('开始检索')
  await screen.findByText(/当前时间没有可用的已发布文档/)
})

it('cancels waiting on user action and on switching KB without exposing the previous query', async () => {
  const fetcher = vi.fn((_url: URL, _options: RequestInit) => new Promise(() => {}))
  vi.stubGlobal('fetch', fetcher)
  const { rerender } = render(app())
  fill('检索问题', '退货')
  fireEvent.keyDown(screen.getByLabelText('检索问题'), { key: 'Enter', isComposing: true })
  expect(fetcher).not.toHaveBeenCalled()
  click('开始检索')
  click('停止等待')
  expect(fetcher.mock.calls[0][1].signal?.aborted).toBe(true)
  click('开始检索')
  rerender(app('other'))
  expect(fetcher.mock.calls[1][1].signal?.aborted).toBe(true)
  expect((screen.getByLabelText('检索问题') as HTMLTextAreaElement).value).toBe('')
})
