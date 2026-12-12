import type { Report, Result, Summary } from './evalTypes'

export type MetricKey = keyof Omit<Summary, 'counts'>

// Equivalent, re-created cases can have different IDs. Verify the ordered inputs as well
// as the dataset hash before pairing results, including when reading older reports.
export function canPair(a: Report, b: Report) {
  if (
    !a.dataset_hash ||
    a.dataset_hash !== b.dataset_hash ||
    a.total !== b.total ||
    !a.total ||
    a.id === b.id
  )
    return false
  if (
    ![a, b].every(
      (r) =>
        r.status === 'completed' &&
        r.done === r.total &&
        r.summary.n === r.total &&
        r.results.length === r.total,
    )
  )
    return false
  return a.results.every(({ case: q }, i) => {
    const other = b.results[i].case
    return (
      q.kind === other.kind &&
      q.question === other.question &&
      JSON.stringify(q.expected) === JSON.stringify(other.expected)
    )
  })
}

export function validCount(s: Summary, key: MetricKey) {
  if (key === 'pass_rate') return s.counts?.pass_rate ?? s.n
  if (key === 'human_pass_rate') return s.reviewed
  const field = key.replace(/_p(50|95)$/, '_ms')
  return s.counts?.[field]
}

function included(r: Result, key: MetricKey) {
  if (key === 'pass_rate') return r.passed != null
  if (key === 'human_pass_rate') return !!r.review
  if (key === 'hit_rate') return r.metrics.recall != null
  if (key === 'cache_share') {
    const { input_tokens: i, cached_tokens: c } = r.metrics
    return i != null && i > 0 && c != null && c >= 0 && c <= i
  }
  const field = key.replace(/_p(50|95)$/, '_ms') as keyof Result['metrics']
  return r.metrics[field] != null
}

export function differenceGuard(a: Report, b: Report, key: MetricKey) {
  if (
    key === 'cost' &&
    (['input', 'cached', 'output'] as const).some((k) => a.rates?.[k] !== b.rates?.[k])
  )
    return '费率不同'
  const n = validCount(a.summary, key)
  if (!n || n !== validCount(b.summary, key)) return '有效数不一致'
  let matching = 0
  for (let i = 0; i < a.results.length; i++) {
    const left = included(a.results[i], key)
    if (left !== included(b.results[i], key)) return '有效题目不同'
    if (left) matching++
  }
  return matching === n ? '' : '无法核对样本'
}

export function settingsDiff(a: Report, b: Report) {
  const x = a.config,
    y = b.config
  return [
    x.k !== y.k && '召回 K',
    x.dense_weight !== y.dense_weight && '稠密权重',
    (x.dense_weight || y.dense_weight) &&
      (x.projection || x.dimension) !== (y.projection || y.dimension) &&
      '向量维度',
    (x.rerank !== y.rerank || x.rerank_mode !== y.rerank_mode) && '重排',
    x.cloud !== y.cloud && '生成方式',
    x.cloud && y.cloud && x.model !== y.model && '生成模型',
    x.cloud && y.cloud && x.prompt_id !== y.prompt_id && '提示词版本',
    x.cloud && y.cloud && x.stable_prefix !== y.stable_prefix && '稳定前缀',
  ]
    .filter(Boolean)
    .join('、')
}
