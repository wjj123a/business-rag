// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/admin#/eval"}
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { App, ConfigProvider } from 'antd'
import { saveToken } from '../src/api'
import EvalAdmin from '../src/EvalAdmin'
import { money, pct } from '../src/EvalMetrics'

const q = {
  id: 'q',
  question: '轻行背包容量',
  kind: 'product',
  expected: ['A1001'],
  enabled: true,
  builtin: true,
}
const p = { id: 'default', version: 0, body: '', stable_prefix: true, created_at: null }
const config = {
  k: 3,
  dense_weight: 0,
  projection: 0,
  rerank: false,
  cloud: false,
  prompt_id: p.id,
  version: 0,
  stable_prefix: true,
  model: '',
}
const summary = { n: 1, reviewed: 0, pass_rate: 0, recall: 0, total_p95: 52, counts: { recall: 1 } }
const result = {
  id: 'result',
  case: q,
  answer: '暂无依据',
  actual: [],
  passed: false,
  reason: '未命中目标',
  detail: '核对标注',
  metrics: { recall: 0 },
  steps: [],
  review: null,
  note: '',
}
const record = {
  id: 'r',
  name: '基准组',
  status: 'completed',
  created_at: '2026-12-05T12:00:00Z',
  dataset_hash: 'same',
  total: 1,
  done: 1,
  config,
  summary,
  results: [result],
}
const style = window.getComputedStyle.bind(window)
let runs: (typeof record)[],
  prompts: (typeof p)[],
  active: string,
  calls: [string, unknown][],
  attempt: number
beforeEach(() => {
  runs = []
  prompts = [p]
  active = p.id
  calls = []
  attempt = 0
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
  vi.stubGlobal('getComputedStyle', (el: Element) => style(el))
  saveToken('test')
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    expect(url.pathname.startsWith('/api/merchant/demo/eval/')).toBe(true)
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer test')
    const path = url.pathname.slice('/api/merchant/demo/eval'.length)
    const body = init.body ? JSON.parse(String(init.body)) : {}
    if (init.method !== 'GET') calls.push([path, body])
    if (path === '/overview')
      return Response.json({
        cases: [q, { ...q, id: 'disabled', enabled: false }],
        prompts,
        active_id: active,
        runs,
        rates: { input: null, cached: null, output: null },
        capabilities: {
          products: ['A1001'],
          policies: [],
          dimension: 512,
          dense_available: false,
          cloud_available: true,
          rerank_available: true,
          rerank_mode: 'local',
        },
      })
    if (path === '/runs') {
      runs = [{ ...record, status: 'running' }]
      return Response.json(runs[0])
    }
    if (path.startsWith('/runs/')) {
      const row = runs.find((r) => r.id === path.split('/')[2])
      if (row?.status === 'running' && attempt++ === 0)
        return Response.json({ ...row, results: [], summary: { n: 0 }, done: 0 })
      if (row) row.status = 'completed'
      return Response.json(row)
    }
    if (path === '/prompts') {
      const next = { ...p, ...body, id: 'v1', version: 1 }
      prompts = [next, p]
      return Response.json(next)
    }
    if (path.endsWith('/activate')) {
      active = path.split('/')[2]
      return Response.json(p)
    }
    if (path === '/traces')
      return Response.json({
        summary,
        items: [
          {
            id: 'trace-id',
            mode: 'model',
            created_at: record.created_at,
            status: 'ok',
            total_ms: 131,
            prompt_version: 1,
            spans: [
              {
                id: 's',
                name: '公开检索',
                start_ms: 24,
                ms: 31,
                status: 'ok',
                detail: '仅公开资料',
              },
            ],
          },
        ],
      })
    return Response.json({})
  })
})
afterEach(() => {
  cleanup()
  saveToken()
  vi.unstubAllGlobals()
})
async function mount(tab = 'runs') {
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <App>
        <EvalAdmin shopId="demo" query={'tab=' + tab} />
      </App>
    </ConfigProvider>,
  )
  await screen.findByText('新建实验')
}
const click = (name: string) =>
  fireEvent.click(screen.getByText(name, { selector: 'button span' }).closest('button')!)
it('submits only enabled cases offline, polls completion and records review separately', async () => {
  await mount()
  click('开始评测')
  await waitFor(() =>
    expect(calls[0]).toEqual([
      '/runs',
      expect.objectContaining({ case_ids: ['q'], cloud: false, k: 3, dense_weight: 0 }),
    ]),
  )
  const row = await screen.findByText('未命中目标', {}, { timeout: 4800 })
  fireEvent.click(row)
  const drawer = within(await screen.findByRole('dialog'))
  fireEvent.click(drawer.getByRole('radio', { name: '通过' }))
  fireEvent.change(drawer.getByLabelText('复核备注'), { target: { value: '需补标注' } })
  click('保存复核')
  await waitFor(() =>
    expect(calls.at(-1)).toEqual(['/results/result/review', { review: 'pass', note: '需补标注' }]),
  )
}, 12000)
it('requires a separate cloud confirmation before creating a billable run', async () => {
  await mount()
  fireEvent.click(screen.getByRole('checkbox', { name: '调用云端生成' }))
  click('开始评测')
  await screen.findByText('确认并评测')
  expect(calls).toEqual([])
  click('返回检查')
  expect(calls).toEqual([])
})
it('filters comparisons by fingerprint and shows paired score differences', async () => {
  runs = [
    record,
    { ...record, id: 'b', name: '同题组', summary: { ...summary, recall: 1 } },
    { ...record, id: 'z', name: '不可比组', dataset_hash: 'other' },
  ]
  await mount()
  await screen.findByText('逐题复核')
  fireEvent.mouseDown(screen.getByRole('combobox', { name: '同题集对照' }))
  const option = await screen.findByText(/同题组/)
  expect(screen.queryByText(/不可比组/)).toBeNull()
  fireEvent.click(option)
  await screen.findByText('同题集指标对照')
  expect(screen.getByText('-100 个百分点')).toBeTruthy()
})
it('saves a separate version, activates it explicitly and supports a guarded rollback', async () => {
  await mount('prompts')
  fireEvent.change(screen.getByLabelText('补充说明'), { target: { value: '先列出规格' } })
  click('保存新版本')
  await screen.findByText('设为线上版本')
  expect(calls).toEqual([['/prompts', { body: '先列出规格', stable_prefix: true }]])
  click('设为线上版本')
  fireEvent.click(await screen.findByText('确认切换'))
  await waitFor(() =>
    expect(calls.at(-1)).toEqual(['/prompts/v1/activate', { expected_id: 'default' }]),
  )
  await waitFor(() => expect(screen.getByText('线上 · 版本 1')).toBeTruthy())
  click('内置默认版')
  click('回滚到此版')
  fireEvent.click(await screen.findByText('确认切换'))
  await waitFor(() =>
    expect(calls.at(-1)).toEqual(['/prompts/default/activate', { expected_id: 'v1' }]),
  )
})
it('distinguishes missing usage from zero and renders trace offsets', async () => {
  expect(money(null)).toBe('—')
  expect(money(0)).toBe('¥0')
  expect(pct(0)).toBe('0%')
  await mount('traces')
  await screen.findByText('仅公开资料')
  expect(screen.getByText('开始于 +24 ms')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('费率 input'), { target: { value: '0' } })
  click('保存费率')
  await waitFor(() =>
    expect(calls[0]).toEqual(['/rates', { input: 0, output: null, cached: null }]),
  )
})
