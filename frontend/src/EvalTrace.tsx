import { useState } from 'react'
import { Alert, Button, Empty, Input, InputNumber, Select, Spin, Tag } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import { statusText } from './AgentTrace'
import { Breakdown, Details, Numbers, Timeline, money, ms, pct } from './EvalMetrics'
import { date, type Controls, type Rates, type Trace, type Traces } from './evalTypes'
import { useRead } from './evalRead'

function Prices({ data, busy, save }: Controls) {
  const [draft, set] = useState(data.rates)
  return (
    <section className="panel ev-form">
      <h2>模型费率</h2>
      <p>单位为人民币元 / 百万 Token。按本店填写的统一费率估算，最终以供应商账单为准。</p>
      {(['input', 'output', 'cached'] as (keyof Rates)[]).map((key) => (
        <label key={key}>
          {{ input: '常规输入', output: '输出', cached: '缓存命中输入' }[key]}
          <InputNumber
            aria-label={'费率 ' + key}
            min={0}
            max={100000}
            precision={6}
            value={draft[key]}
            onChange={(v) => set({ ...draft, [key]: v })}
            placeholder="未知请留空"
            addonBefore="¥"
          />
        </label>
      ))}
      <small>未知请留空，免费才填 0。保存后线上追踪按现价重算，实验报告沿用创建时的费率。</small>
      <Button disabled={busy} onClick={() => save('/rates', 'PUT', draft, '已更新本店估算费率')}>
        保存费率
      </Button>
    </section>
  )
}
const modes: Record<string, string> = {
  model: '模型回答',
  fallback: '备用回答',
  unknown: '未命中',
  agent: '交易助手',
  refused: '拒答',
  pending: '处理中',
}
function TraceBody({ row: r }: { row: Trace }) {
  return (
    <details className="ev-trace">
      <summary>
        <span>
          {date(r.created_at)} · {modes[r.mode] || r.mode} <Tag>{statusText(r.status)}</Tag>{' '}
          <b>{ms(r.total_ms)}</b>
        </span>
      </summary>
      <p className="ev-hint">记录编号 {r.id}</p>
      <p>
        {r.model || '未记录模型'} ·{' '}
        {r.prompt_version == null ? '未记录提示词版本' : '提示词 v' + r.prompt_version} · 工具成功{' '}
        {r.tool_total == null ? '—' : (r.tool_ok ?? '—') + ' / ' + r.tool_total}
        {r.stable_prefix != null && (r.stable_prefix ? ' · 稳定前缀' : ' · 常规前缀')}
      </p>
      <Details m={r} />
      <Timeline steps={r.spans} />
    </details>
  )
}
export function Live(props: Controls & { root: string; revision: number }) {
  const [days, setDays] = useState(7),
    [query, search] = useState('')
  const { value, error, loading } = useRead<Traces>(
    props.root + '/traces?days=' + days,
    props.revision,
  )
  const s = value?.summary
  const needle = query.trim().toLowerCase()
  const visible = value?.items.filter((r) =>
    [
      r.id,
      r.model,
      r.mode,
      modes[r.mode],
      r.status,
      statusText(r.status),
      ...r.spans.map((x) => x.name + ' ' + x.detail),
    ]
      .join(' ')
      .toLowerCase()
      .includes(needle),
  )
  return (
    <div className="ev-grid">
      <Prices key={JSON.stringify(props.data.rates)} {...props} />
      <section className="panel">
        <div className="ev-between">
          <h2>线上客服追踪</h2>
          <Select
            aria-label="追踪时间范围"
            value={days}
            onChange={setDays}
            options={[
              { value: 7, label: '近 7 天' },
              { value: 30, label: '近 30 天' },
            ]}
          />
        </div>
        <p className="ev-hint">
          仅展示本店脱敏记录。旧记录可能缺少首字、步骤起点或缓存用量。并行步骤可能重叠，总耗时请以整次记录为准。
        </p>
        {error && <Alert type="error" message={error} showIcon />}
        {loading && !value && <Spin />}
        {s && (
          <>
            <Numbers
              values={[
                ['统计记录', s.n],
                ['工具成功率', pct(s.tool)],
                ['总耗时 P95', ms(s.total_p95)],
                ['已知估算费用', money(s.cost)],
              ]}
            />
            <details>
              <summary>查看首字耗时、用量与有效数</summary>
              <Breakdown current={s} live />
            </details>
            <h3>执行时间线</h3>
            <Input
              allowClear
              prefix={<SearchOutlined />}
              aria-label="搜索线上记录"
              placeholder="按编号、模型、状态或步骤筛选最近 100 条记录"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {visible?.map((r) => (
              <TraceBody key={r.id} row={r} />
            ))}
            {!visible?.length && (
              <Empty
                description={needle ? '没有匹配记录' : '暂无线上记录，可先在本店商城咨询客服。'}
              />
            )}
          </>
        )}
      </section>
    </div>
  )
}
