import { formatTime } from './api'
export type Case = {
  id: string
  kind: string
  question: string
  expected: string[]
  builtin: boolean
  enabled: boolean
}
export type Prompt = {
  id: string
  version: number
  body: string
  stable_prefix: boolean
  created_at: string | null
}
export type Rates = { input: number | null; output: number | null; cached: number | null }
export type Overview = {
  capabilities: {
    products: string[]
    policies: string[]
    dimension: number
    dense_available: boolean
    rerank_available: boolean
    rerank_mode: 'local' | 'remote' | 'none'
    cloud_available: boolean
  }
  cases: Case[]
  prompts: Prompt[]
  active_id: string
  runs: Run[]
  rates: Rates
}
export type Config = {
  dimension: number
  rerank_mode: string
  k: number
  dense_weight: number
  projection: number
  rerank: boolean
  cloud: boolean
  prompt_id: string
  version: number
  stable_prefix: boolean
  model: string
}
export type Run = {
  rates: Rates
  id: string
  name: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  created_at: string
  finished_at: string | null
  error: string
  dataset_hash: string
  total: number
  done: number
  config: Config
  summary: Summary
}
export type Step = { name: string; status: string; ms: number | null; detail: string }
export type Result = {
  id: string
  case: Case
  answer: string
  actual: string[]
  passed: boolean
  reason: string
  detail: string
  metrics: Metrics
  steps: Step[]
  review: 'pass' | 'fail' | null
  note: string
}
export type Report = Run & { results: Result[] }
export type Write = <T = unknown>(
  path: string,
  method: 'POST' | 'PUT',
  data: unknown,
  notice: string,
  after?: (result: T) => void,
) => Promise<void>
export type Controls = { data: Overview; save: Write; busy: boolean }
export const date = (s?: string | null) =>
  s ? formatTime(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : s + 'Z') : '—'
export const label = (kind: string) =>
  (
    ({
      sku: '规格',
      recommend: '推荐',
      compare: '对比',
      product: '商品',
      policy: '规则',
      reject: '拒答',
      price: '价格',
      tool: '工具',
      guard: '越权',
      safety: '回答校验',
    }) as Record<string, string>
  )[kind] || kind
export const runNames = {
  queued: '排队中',
  running: '评测中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}
export const running = (r: Run) => r.status === 'queued' || r.status === 'running'
export const promptName = (p: Prompt) => (p.id === 'default' ? '内置默认版' : '版本 ' + p.version)
export const options = (s: string[]) => s.map((value) => ({ value, label: value }))
export const esc = encodeURIComponent
type Quality = Record<'recall' | 'price' | 'citation' | 'tool' | 'guard', number | null>
type Usage = Record<'input_tokens' | 'output_tokens' | 'cached_tokens' | 'cost', number | null>
type Timing = { ttft_ms: number | null; total_ms: number | null }
export type Metrics = Quality & Usage & Timing
export type Summary = Quality &
  Usage & {
    n: number
    hit_rate?: number | null
    pass_rate: number | null
    reviewed: number
    human_pass_rate: number | null
    cache_share?: number | null
    ttft_p50: number | null
    ttft_p95: number | null
    total_p50: number | null
    total_p95: number | null
    counts: Record<string, number>
  }
export type Span = Step & { id: string; parent_id: string | null; start_ms: number | null }
export type Trace = Usage &
  Timing & {
    source?: 'agent' | 'rag'
    parameters?: string[]
    id: string
    created_at: string
    mode: string
    status: string
    model: string
    prompt_version: number | null
    stable_prefix: boolean | null
    tool_ok: number | null
    tool_total: number | null
    spans: Span[]
  }
export type Traces = { summary: Summary; items: Trace[] }
