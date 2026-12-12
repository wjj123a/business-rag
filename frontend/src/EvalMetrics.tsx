import { Tag } from 'antd'
import { statusText } from './AgentTrace'
import { differenceGuard, validCount, type MetricKey } from './evalCompare'
import type { Config, Metrics, Report, Span, Step, Summary } from './evalTypes'
type NumberValue = number | null | undefined
export const pct = (v: NumberValue) => (v == null ? '—' : +(v * 100).toFixed(1) + '%')
export const ms = (v: NumberValue) =>
  v == null ? '—' : v.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' ms'
export const num = (v: NumberValue) => (v == null ? '—' : v.toLocaleString('zh-CN'))
export const money = (v: NumberValue) =>
  v == null
    ? '—'
    : v > 0 && v < 0.000001
      ? '< ¥0.000001'
      : '¥' + v.toLocaleString('zh-CN', { maximumFractionDigits: 6 })
export const settings = (c: Config) =>
  [
    'K=' + c.k,
    '稠密权重 ' + c.dense_weight,
    c.dense_weight ? (c.projection ? c.projection + ' 维投影' : '原始 ' + c.dimension + ' 维') : '',
    c.rerank ? (c.rerank_mode === 'local' ? '本地重排' : '远程重排') : '重排关闭',
    c.cloud
      ? (c.model || '云端') +
        ' · ' +
        (c.prompt_id === 'default' ? '默认提示词' : '提示词 v' + c.version) +
        ' · ' +
        (c.stable_prefix ? '稳定前缀' : '常规前缀')
      : '未开启云端生成',
  ]
    .filter(Boolean)
    .join(' / ')
const quality = [
  ['recall', 'Recall@K'],
  ['price', '价格正确率'],
  ['citation', '引用正确率'],
  ['tool', '工具成功率'],
  ['guard', '越权拦截率'],
] as const
const usage = [
  ['input_tokens', '输入 Token', num],
  ['output_tokens', '输出 Token', num],
  ['cached_tokens', '缓存命中 Token', num],
  ['cost', '估算费用', money],
] as const
type Cell = [MetricKey, string, (v: NumberValue) => string]
const perf: Cell[] = [
  ['ttft_p50', '首字 P50', ms],
  ['ttft_p95', '首字 P95', ms],
  ['total_p50', '总耗时 P50', ms],
  ['total_p95', '总耗时 P95', ms],
]
const score: Cell[] = [
  ['pass_rate', '自动通过率', pct],
  ['hit_rate', '命中率 Hit@K', pct],
  ['human_pass_rate', '人工通过率', pct],
  ...quality.map(([k, l]): Cell => [k, l, pct]),
]
export function Breakdown({
  current,
  comparison,
  live = false,
  rag = false,
}: {
  current: Summary
  comparison?: { report: Report; baseline: Report }
  rag?: boolean
  live?: boolean
}) {
  const base = comparison?.baseline.summary
  const rows: Cell[] = [
    ...(rag ? [] : live ? [['tool', '工具成功率', pct] as Cell] : score),
    ...perf,
    ['cache_share', '输入 Token 缓存命中占比', pct],
    ...usage.map(([k, l, f]): Cell => [k, l, f]),
  ]
  return (
    <>
      <div className="ev-scroll">
        <table className="ev-table">
          <thead>
            <tr>
              <th>指标</th>
              <th>{live ? '线上记录' : '当前实验'}</th>
              {base && (
                <>
                  <th>对照实验</th>
                  <th>当前减对照</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map(([key, title, format]) => {
              const a = current[key],
                b = base?.[key]
              const delta = a == null || b == null ? null : a - b
              const guard =
                comparison && delta != null
                  ? differenceGuard(comparison.report, comparison.baseline, key)
                  : ''
              const cell = (s: Summary) => (
                <td>
                  {format(s[key])}
                  {validCount(s, key) != null && <small>有效数 {validCount(s, key)}</small>}
                </td>
              )
              return (
                <tr key={key}>
                  <th>{title}</th>
                  {cell(current)}
                  {base && (
                    <>
                      {cell(base)}
                      <td>
                        {guard ? (
                          <small>{guard}</small>
                        ) : delta == null ? (
                          '—'
                        ) : (
                          (delta > 0 ? '+' : '') +
                          (format === pct ? +(100 * delta).toFixed(2) + ' 个百分点' : format(delta))
                        )}
                      </td>
                    </>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="ev-hint">
        {!live && '命中率统计至少命中一项预期来源的题目比例，Recall@K 统计每题覆盖比例的均值。'}
        {base && '有效题目一致时才计算差值，估算费用还需费率一致。'}
        横线表示不适用或缺少数据。Token 和费用为已知值合计，部分缺报时可能偏低。费用仅供估算。
      </p>
    </>
  )
}
export function Numbers({ values }: { values: [string, string | number][] }) {
  return (
    <div className="ev-numbers">
      {values.map(([key, value]) => (
        <div key={key}>
          <small>{key}</small>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  )
}
export function Details({ m }: { m: Partial<Metrics> }) {
  return (
    <dl className="ev-data">
      {quality.map(
        ([k, l]) =>
          m[k] != null && (
            <div key={k}>
              <dt>{l}</dt>
              <dd>{pct(m[k])}</dd>
            </div>
          ),
      )}
      <div>
        <dt>首字</dt>
        <dd>{ms(m.ttft_ms)}</dd>
      </div>
      <div>
        <dt>总耗时</dt>
        <dd>{ms(m.total_ms)}</dd>
      </div>
      {usage.map(([key, name, format]) => (
        <div key={key}>
          <dt>{name}</dt>
          <dd>{format(m[key])}</dd>
        </div>
      ))}
    </dl>
  )
}
const failures = [
  'error',
  'failed',
  'timeout',
  'invalid_args',
  'unknown_tool',
  'budget',
  'not_found',
  'repeat',
  'invalid',
  'denied',
  'blocked',
  'stale',
]
export const severity = (s: Step) =>
  failures.includes(s.status)
    ? 'error'
    : ['partial', 'fallback'].includes(s.status) || s.name === '本地规则'
      ? 'fallback'
      : ['ok', 'done', 'model', 'confirmed', 'success'].includes(s.status)
        ? 'normal'
        : 'other'

export function Timeline({ steps }: { steps: (Step | Span)[] }) {
  if (!steps.length) return <p className="ev-hint">此记录没有可展示的步骤。</p>
  const names = new Map(steps.flatMap((s) => ('id' in s ? [[s.id, s.name] as const] : [])))
  const max = Math.max(
    1,
    ...steps.map((s) => ('start_ms' in s && s.start_ms != null ? s.start_ms + (s.ms ?? 0) : 0)),
  )
  return (
    <ol className="ev-line">
      {steps.map((s, i) => {
        const start = 'start_ms' in s ? s.start_ms : null,
          parent = 'parent_id' in s && s.parent_id ? names.get(s.parent_id) : null
        return (
          <li key={i} data-severity={severity(s)}>
            <div className="ev-between">
              <strong>{s.name}</strong>
              <span>
                <Tag
                  color={
                    { error: 'red', normal: 'green', fallback: 'orange', other: undefined }[
                      severity(s)
                    ]
                  }
                >
                  {statusText(s.status)}
                </Tag>
                {ms(s.ms)}
              </span>
            </div>
            {(parent || start != null) && (
              <small>
                {[parent && '上级 ' + parent, start != null && '开始于 +' + ms(start)]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            )}
            {start != null && s.ms != null && (
              <div aria-hidden className="ev-bar">
                <i
                  style={{ marginLeft: (100 * start) / max + '%', width: (100 * s.ms) / max + '%' }}
                />
              </div>
            )}
            {s.detail && <p>{s.detail}</p>}
          </li>
        )
      })}
    </ol>
  )
}
