import { useState } from 'react'
import { Alert, Button, Empty, Input, InputNumber, Segmented, Select, Spin, Tag } from 'antd'
import {
  ArrowLeftOutlined,
  LinkOutlined,
  RadarChartOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { statusText } from './AgentTrace'
import { Breakdown, Details, Numbers, Timeline, money, ms, pct, severity } from './EvalMetrics'
import { date, type Controls, type Rates, type Trace, type Traces } from './evalTypes'
import { navigate } from './navigation'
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
  fallback: '依据直出',
  unknown: '未命中',
  agent: '交易助手',
  refused: '拒答',
  pending: '处理中',
  facts: '结构化事实',
  document: '文档问答',
}
const state = (r: Trace) => {
  const issues = r.spans.filter((s) => severity(s) === 'error')
  const fallback = r.status === 'fallback' || r.spans.some((s) => severity(s) === 'fallback')
  return {
    issues,
    fallback,
    failed: issues.length > 0 || ['error', 'timeout', 'failed', 'blocked'].includes(r.status),
  }
}
function TraceBody({ row: r, exact, first }: { row: Trace; exact: boolean; first: boolean }) {
  const [open, setOpen] = useState(first)
  const { issues, failed, fallback } = state(r)
  const rag = r.source === 'rag'
  return (
    <details className="ev-trace" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="ev-trace-line">
          <span className="ev-trace-mode">
            <i data-tone={failed ? 'bad' : fallback ? 'warn' : 'normal'} />
            {modes[r.mode] || '其他请求'}
          </span>
          <span>{date(r.created_at)}</span>
          <Tag color={failed ? 'red' : fallback ? 'orange' : 'cyan'}>{statusText(r.status)}</Tag>
          <b>{ms(r.total_ms)}</b>
        </span>
        <small>
          #{r.id.slice(-10)} · {r.spans.length} 步{failed && ' · 异常'}
          {fallback && ' · 含降级或备用路径'}
        </small>
      </summary>
      {open && (
        <div className="ev-trace-content">
          <div className="ev-between">
            <small>记录编号 {r.id}</small>
            {!exact && (
              <a href={'#/eval?tab=traces&trace=' + encodeURIComponent(r.id)}>
                <LinkOutlined /> 单独查看
              </a>
            )}
          </div>
          <div className="ev-strategy">
            <span>{r.model || '未记录模型'}</span>
            <span>
              {r.prompt_version == null ? '未记录提示词版本' : '提示词 v' + r.prompt_version}
            </span>
            {!rag && r.tool_total != null && r.tool_total > 0 && (
              <span>
                工具成功 {r.tool_ok ?? '—'} / {r.tool_total}
              </span>
            )}
            {r.stable_prefix != null && <span>{r.stable_prefix ? '稳定前缀' : '常规前缀'}</span>}
            {r.parameters?.map((t) => (
              <span key={t}>{t}</span>
            ))}
          </div>
          {issues.length > 0 && (
            <div className="ev-notice">
              需核对 · {issues.map((s) => s.name + '（' + statusText(s.status) + '）').join('、')}
            </div>
          )}
          <Details m={r} />
          <div className="ev-between">
            <h3>{rag ? '知识问答路径' : '执行时间线'}</h3>
            <small>按已记录步骤展示</small>
          </div>
          <Timeline steps={r.spans} />
        </div>
      )}
    </details>
  )
}

const canLocate = (q: string) => /^[A-Za-z0-9_.:-]{1,128}$/.test(q)
export function Live(props: Controls & { root: string; revision: number; trace?: string }) {
  const [days, setDays] = useState(7),
    [query, search] = useState(''),
    [source, setSource] = useState('agent'),
    [filter, select] = useState('all')
  const exact = props.trace || ''
  const valid = !exact || canLocate(exact)
  const path = valid
    ? props.root +
      '/traces?' +
      (exact ? 'trace_id=' + encodeURIComponent(exact) : 'source=' + source + '&days=' + days)
    : ''
  const { value, error, loading } = useRead<Traces>(path, props.revision)
  const s = value?.summary
  const rag = exact ? value?.items[0]?.source === 'rag' : source === 'rag'
  const needle = query.trim().toLowerCase()
  const visible = value?.items.filter((r) => {
    const { failed, fallback } = state(r)
    if ((filter === 'failed' && !failed) || (filter === 'fallback' && !fallback)) return false
    return [
      r.id,
      r.model,
      r.mode,
      modes[r.mode],
      r.status,
      statusText(r.status),
      ...r.spans.map((x) => x.name + ' ' + x.detail + ' ' + statusText(x.status)),
    ]
      .join(' ')
      .toLowerCase()
      .includes(needle)
  })
  const locate = () => {
    if (canLocate(needle)) navigate('#/eval?tab=traces&trace=' + encodeURIComponent(query.trim()))
  }
  return (
    <div className="ev-grid ev-observe">
      <section className="panel">
        <div className="ev-between">
          <h2>
            <RadarChartOutlined /> {exact ? '按编号定位' : '请求追踪'}
          </h2>
          {exact ? (
            <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('#/eval?tab=traces')}>
              查看最近请求
            </Button>
          ) : (
            <Select
              aria-label="追踪时间范围"
              value={days}
              onChange={setDays}
              options={[
                { value: 7, label: '近 7 天' },
                { value: 30, label: '近 30 天' },
              ]}
            />
          )}
        </div>
        {!exact && (
          <Segmented
            className="ev-source"
            aria-label="追踪来源"
            options={[
              { label: '顾客咨询', value: 'agent' },
              { label: '我的知识问答', value: 'rag' },
            ]}
            value={source}
            onChange={(key) => {
              setSource(String(key))
              search('')
              select('all')
            }}
          />
        )}
        <p className="ev-hint">
          {exact
            ? '仅定位本店的顾客咨询或本人的知识问答。'
            : (rag ? '只显示本人在本店的知识问答。' : '仅显示本店顾客咨询。') +
              '指标基于最近 100 条脱敏记录，列表筛选不会改变指标。'}{' '}
          未采集的数据以横线表示，耗时重叠的步骤不可累加。
        </p>
        {!valid && (
          <Alert type="error" showIcon message="记录编号格式不正确，请返回列表重新定位。" />
        )}
        {error && <Alert type="error" message={error} showIcon />}
        {loading && !value && <Spin />}
        {!exact && s && (
          <>
            <Numbers
              values={[
                ['统计记录', s.n],
                rag ? ['首字 P50', ms(s.ttft_p50)] : ['工具成功率', pct(s.tool)],
                ['总耗时 P95', ms(s.total_p95)],
                ['已知估算费用', money(s.cost)],
              ]}
            />
            <details>
              <summary>查看首字耗时、用量与有效数</summary>
              <Breakdown current={s} live rag={rag} />
            </details>
            <div className="ev-locate">
              <Input
                allowClear
                prefix={<SearchOutlined />}
                aria-label="搜索线上记录"
                placeholder="按编号、模型、状态或步骤筛选"
                maxLength={128}
                value={query}
                onChange={(e) => search(e.target.value)}
                onPressEnter={locate}
              />
              <Button onClick={locate} disabled={!canLocate(needle)}>
                按编号定位
              </Button>
            </div>
            <small>输入完整请求编号可跨日期定位，请勿输入顾客资料。</small>
            <div className="ev-between ev-gap">
              <strong>匹配 {visible?.length || 0} 条</strong>
              <Select
                aria-label="筛选执行异常"
                value={filter}
                onChange={select}
                options={[
                  { label: '全部状态', value: 'all' },
                  { label: '含异常步骤', value: 'failed' },
                  { label: '含降级或备用路径', value: 'fallback' },
                ]}
              />
            </div>
          </>
        )}
        {visible?.map((r, i) => (
          <TraceBody key={r.id} row={r} first={i === 0} exact={!!exact} />
        ))}
        {value && !visible?.length && (
          <Empty
            description={
              exact
                ? '本店没有可查看的对应请求，请核对记录编号和店铺。'
                : needle || filter !== 'all'
                  ? '没有匹配记录'
                  : rag
                    ? '暂无知识问答，可先在智能问答中提问。'
                    : '暂无线上记录，可先在本店商城咨询客服。'
            }
          />
        )}
      </section>
      <Prices key={JSON.stringify(props.data.rates)} {...props} />
    </div>
  )
}
