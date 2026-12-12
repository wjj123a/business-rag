import { useState } from 'react'
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Popconfirm,
  Progress,
  Radio,
  Select,
  Spin,
  Tag,
} from 'antd'
import {
  DownloadOutlined,
  ExperimentOutlined,
  CheckCircleOutlined,
  WarningOutlined,
  DiffOutlined,
} from '@ant-design/icons'
import { Breakdown, Details, Numbers, Timeline, ms, pct, settings } from './EvalMetrics'
import { canPair, settingsDiff } from './evalCompare'
import { Launch } from './EvalLaunch'
import { useRead } from './evalRead'
import {
  date,
  esc,
  label,
  running,
  runNames,
  type Controls,
  type Report,
  type Result,
  type Run,
  type Write,
} from './evalTypes'

function exportReport(current: Report, baseline?: Report) {
  const content = JSON.stringify({ current, baseline }, null, 2)
  const href = URL.createObjectURL(new Blob([content], { type: 'application/json;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = href
  a.download = 'evaluation-' + current.id + '.json'
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(href), 1000)
}
const runTitle = (r: Run) =>
  r.name + ' · ' + date(r.created_at) + ' · ' + runNames[r.status] + ' · ' + r.id.slice(-5)
const mark = (r: Result) => (
  <Tag color={r.passed ? 'green' : 'red'}>{r.passed ? '通过' : '未通过'}</Tag>
)
const human = (r: Result) =>
  r.review === 'pass' ? '人工通过' : r.review === 'fail' ? '人工未通过' : '待复核'
const expected = (r: Result) => r.case.expected.join('、') || '拒答'

function Review({
  item,
  other,
  busy,
  save,
  close,
}: {
  item: Result
  other?: Result
  busy: boolean
  save: Write
  close: () => void
}) {
  const [note, setNote] = useState(item.note || ''),
    [review, set] = useState(item.review)
  return (
    <Drawer
      open
      width="min(680px, 100vw)"
      onClose={close}
      title="样本详情与人工复核"
      rootClassName="ev"
      footer={
        <div className="ev-actions">
          <Button onClick={close}>关闭</Button>
          <Button
            type="primary"
            disabled={busy}
            onClick={() =>
              save(
                '/results/' + esc(item.id) + '/review',
                'PUT',
                { review, note: note.trim() },
                '已保存人工复核，自动评分保持不变',
                close,
              )
            }
          >
            保存复核
          </Button>
        </div>
      }
    >
      <div className="ev-actions">
        {mark(item)}
        <Tag>{label(item.case.kind)}</Tag>
        {human(item)}
      </div>
      <h3>{item.case.question}</h3>
      <p>预期依据　{expected(item)}</p>
      <p>实际返回　{item.actual.join('、') || '无'}</p>
      {item.reason && (
        <Alert
          className="ev-gap"
          type={item.passed ? 'info' : 'warning'}
          message={item.reason}
          description={item.detail}
          showIcon
        />
      )}
      {!item.reason && item.detail && <p>{item.detail}</p>}
      <div className="ev-copy">{item.answer || '本题没有生成回答。'}</div>
      {other && (
        <details>
          <summary>查看对照实验的同题结果</summary>
          <p>
            {mark(other)} {other.reason}
          </p>
          <p>实际返回　{other.actual.join('、') || '无'}</p>
          <div className="ev-copy">{other.answer || '未生成回答'}</div>
          <Details m={other.metrics} />
          <Timeline steps={other.steps} />
        </details>
      )}
      <h3>人工判断</h3>
      <Radio.Group
        aria-label="人工判断"
        value={review || 'clear'}
        onChange={(e) => set(e.target.value === 'clear' ? null : e.target.value)}
        options={[
          { value: 'pass', label: '通过' },
          { value: 'fail', label: '未通过' },
          { value: 'clear', label: '暂不判定' },
        ]}
      />
      <Input.TextArea
        aria-label="复核备注"
        value={note}
        maxLength={400}
        rows={2}
        onChange={(e) => setNote(e.target.value)}
        placeholder="记录评分依据或误判原因，勿填写隐私信息"
        className="ev-gap"
      />
      <h3>样本指标</h3>
      <Details m={item.metrics} />
      <h3>执行步骤</h3>
      <Timeline steps={item.steps} />
    </Drawer>
  )
}

function Samples({
  report,
  baseline,
  save,
  busy,
}: {
  report: Report
  baseline?: Report
  save: Write
  busy: boolean
}) {
  const [filter, setFilter] = useState('all'),
    [id, select] = useState('')
  // The fingerprint includes ordered sample contents, even if an equivalent case has a new ID.
  const other = new Map(baseline?.results.map((r, i) => [report.results[i].case.id, r]))
  const item = report.results.find((r) => r.id === id)
  const failed = report.results.filter((r) => !r.passed).length
  const changed = report.results.filter(
    (r) => other.has(r.case.id) && other.get(r.case.id)!.passed !== r.passed,
  )
  const regressions = changed.filter((r) => !r.passed).length
  const rows = report.results.filter((r) =>
    filter === 'failed'
      ? !r.passed
      : filter === 'regression' && baseline
        ? !r.passed && other.get(r.case.id)?.passed
        : filter === 'pending'
          ? !r.review
          : filter === 'changed' && baseline
            ? other.has(r.case.id) && other.get(r.case.id)!.passed !== r.passed
            : true,
  )
  return (
    <section className="panel">
      <div className="ev-between">
        <h2>逐题复核</h2>
        <Select
          aria-label="筛选评测结果"
          value={['changed', 'regression'].includes(filter) && !baseline ? 'all' : filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: '全部 ' + report.results.length + ' 题' },
            { value: 'failed', label: '未通过 ' + failed + ' 题' },
            { value: 'pending', label: '待人工复核' },
            ...(baseline
              ? [
                  { value: 'changed', label: '通过状态有变化' },
                  { value: 'regression', label: '由通过变为未通过' },
                ]
              : []),
          ]}
        />
      </div>
      <div className="ev-focus-row">
        <button
          type="button"
          aria-pressed={filter === 'failed'}
          onClick={() => setFilter(filter === 'failed' ? 'all' : 'failed')}
        >
          <WarningOutlined /> 未通过 {failed} 题
        </button>
        {baseline && (
          <>
            <button
              type="button"
              aria-pressed={filter === 'regression'}
              onClick={() => setFilter(filter === 'regression' ? 'all' : 'regression')}
            >
              <DiffOutlined /> 退步 {regressions} 题
            </button>
            <button
              type="button"
              aria-pressed={filter === 'changed'}
              onClick={() => setFilter(filter === 'changed' ? 'all' : 'changed')}
            >
              <CheckCircleOutlined /> 变化 {changed.length} 题
            </button>
          </>
        )}
      </div>
      {!rows.length && <Empty description="暂无匹配结果" />}
      {rows.map((r) => (
        <button type="button" className="ev-row ev-sample" key={r.id} onClick={() => select(r.id)}>
          <span>
            <strong>{r.case.question}</strong>
            <small>
              {label(r.case.kind)} · 预期 {expected(r)} · 返回 {r.actual.join('、') || '无'}
            </small>
            {r.reason && <small className={r.passed ? '' : 'ev-warn'}>{r.reason}</small>}
          </span>
          <span>
            {mark(r)}
            {other.has(r.case.id) && <>对照 {mark(other.get(r.case.id)!)}</>}
            <small>{human(r)} · 查看详情 ›</small>
          </span>
        </button>
      ))}
      {item && (
        <Review
          key={item.id}
          item={item}
          other={other.get(item.case.id)}
          save={save}
          busy={busy}
          close={() => select('')}
        />
      )}
    </section>
  )
}
function Strategy({ r }: { r: Report }) {
  const c = r.config
  const prompt =
    c.prompt_id === 'default' ? '内置版' : c.version != null ? 'v' + c.version : '未记录'
  return (
    <div className="ev-strategy">
      <span>
        {c.dense_weight ? (c.dense_weight === 1 ? '向量检索' : '混合检索') : '词法检索'} · K={c.k}
      </span>
      <span>{c.rerank ? (c.rerank_mode === 'local' ? '本地重排' : '远程重排') : '未启用重排'}</span>
      <span>
        提示词 {prompt}
        {!c.cloud && ' · 未调用'}
      </span>
    </div>
  )
}

function RunSummary({ r, baseline }: { r: Report; baseline?: Report }) {
  const s = r.summary
  const diff = baseline && settingsDiff(r, baseline)
  const prices = (run: Report) =>
    '每百万 Token 费率（元） · 输入 ' +
    (run.rates?.input ?? '—') +
    ' · 缓存 ' +
    (run.rates?.cached ?? '—') +
    ' · 输出 ' +
    (run.rates?.output ?? '—')
  return (
    <>
      <div className="ev-between">
        <h2>{r.name}</h2>
        <Tag color={running(r) ? 'blue' : r.status === 'completed' ? 'green' : 'orange'}>
          {runNames[r.status]} · {r.done}/{r.total}
        </Tag>
      </div>
      <Strategy r={r} />
      <p className="ev-hint">{settings(r.config)}</p>
      <small title={r.dataset_hash}>
        创建于 {date(r.created_at)} · 题集指纹 {r.dataset_hash.slice(0, 12)}
      </small>
      {running(r) && (
        <Progress
          percent={Math.round((100 * r.done) / Math.max(r.total, 1))}
          status="active"
          showInfo={false}
        />
      )}
      {r.error && <Alert type="error" message={r.error} showIcon />}
      {!!s?.n && (
        <>
          <Numbers
            values={[
              ['自动通过率', pct(s.pass_rate)],
              ['Recall@' + r.config.k, pct(s.recall)],
              ['总耗时 P95', ms(s.total_p95)],
              ['工具成功率', pct(s.tool)],
            ]}
          />
          <div className="ev-quality">
            {(
              [
                ['hit_rate', '命中率'],
                ['citation', '引用正确率'],
                ['price', '价格正确率'],
              ] as const
            ).map(([key, name]) => (
              <div key={key}>
                <div className="ev-between">
                  <span>{name}</span>
                  <strong>{pct(s[key])}</strong>
                </div>
                <div className="ev-gauge" data-empty={s[key] == null}>
                  <i style={{ width: (s[key] ?? 0) * 100 + '%' }} />
                </div>
                <small>
                  {s[key] == null ? '无有效样本' : '有效 ' + (s.counts?.[key] ?? '—') + ' 题'}
                </small>
              </div>
            ))}
          </div>
          <small>
            已复核 {s.reviewed} / {s.n} 题 · 未上报或不适用的指标显示为横线
          </small>
          {baseline && (
            <div className="ev-copy">
              <strong>对照 · {baseline.name}</strong>
              <Strategy r={baseline} />
              <p>{settings(baseline.config)}</p>
              {baseline.config.cloud && <small>{prices(baseline)}</small>}
              <small>
                同一题集与评分规则 · {diff ? '实验差异为' + diff : '记录的执行参数相同'}
              </small>
              {diff?.includes('、') && <small>多项参数同时变化，无法将差异归因于单一因素。</small>}
            </div>
          )}
          <details key={baseline?.id || 'single'} open={!!baseline}>
            <summary>{baseline ? '同题集指标对照' : '全部指标、用量与样本数'}</summary>
            {r.config.cloud && <small>{prices(r)}</small>}
            <Breakdown current={s} comparison={baseline ? { report: r, baseline } : undefined} />
          </details>
        </>
      )}
    </>
  )
}
export function Experiments({
  data,
  save,
  busy,
  root,
  revision,
  open,
}: Controls & { root: string; revision: number; open: (tab: string) => void }) {
  const [picked, choose] = useState(''),
    [compare, against] = useState('')
  const id = picked || data.runs[0]?.id || ''
  const detail = useRead<Report>(id ? root + '/runs/' + esc(id) : '', revision, running)
  const r = detail.value
  const peers = data.runs.filter(
    (x) =>
      r?.status === 'completed' &&
      x.status === 'completed' &&
      x.id !== r.id &&
      !!x.dataset_hash &&
      x.dataset_hash === r.dataset_hash &&
      x.total === r.total &&
      x.total === x.done &&
      r.done === r.total,
  )
  const selected = peers.find((x) => x.id === compare)?.id
  const base = useRead<Report>(selected ? root + '/runs/' + esc(selected) : '', revision)
  const baseline = r && base.value && canPair(r, base.value) ? base.value : undefined
  const select = (id: string) => {
    choose(id)
    against('')
  }
  return (
    <div className="ev-grid">
      <Launch {...{ data, save, busy, open }} started={(run) => select(run.id)} />
      <div>
        {!id ? (
          <section className="panel ev-first">
            <div className="ev-first-overview">
              <ExperimentOutlined aria-hidden />
              <span>已启用题目</span>
              <strong>{data.cases.filter((item) => item.enabled).length}</strong>
              <span>共 {data.cases.length} 题</span>
            </div>
            <h2>建立第一份基准报告</h2>
            <p>先用默认参数运行一次，查看召回、拒答和工具执行结果。</p>
            <ol>
              <li>
                <b>保持题集一致</b>，第二次只改变一项参数，例如召回数量 K。
              </li>
              <li>在报告中选择第一份实验作为对照，检查同一道题是否由通过变成失败。</li>
              <li>打开失败题查看预期依据、实际返回和执行步骤，记录人工判断。</li>
            </ol>
            <div className="ev-actions">
              <Button onClick={() => open('cases')}>浏览 {data.cases.length} 道题</Button>
              <Button onClick={() => open('traces')}>查看线上追踪</Button>
            </div>
          </section>
        ) : (
          <section className="panel">
            <div className="ev-pair ev-selects">
              <label>
                实验报告
                <Select
                  aria-label="实验报告"
                  showSearch
                  optionFilterProp="label"
                  value={id}
                  onChange={select}
                  options={data.runs.map((x) => ({ value: x.id, label: runTitle(x) }))}
                />
              </label>
              <label>
                同题集对照
                <Select
                  aria-label="同题集对照"
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  value={selected}
                  disabled={!peers.length}
                  onChange={(v) => against(v || '')}
                  placeholder={peers.length ? '选择另一份已完成报告' : '暂无同题集的已完成报告'}
                  options={peers.map((x) => ({ value: x.id, label: runTitle(x) }))}
                />
              </label>
            </div>
            {((detail.loading && !r) || base.loading) && <Spin />}
            {base.value && !baseline && (
              <Alert
                type="warning"
                showIcon
                message="报告不完整或样本顺序与内容不匹配，已暂停对照。"
              />
            )}
            {(detail.error || base.error) && (
              <Alert type="error" message={detail.error || base.error} showIcon />
            )}
            {r && (
              <>
                <RunSummary r={r} baseline={baseline} />
                <div className="ev-actions ev-gap">
                  {running(r) ? (
                    <>
                      <Popconfirm
                        title="取消本次评测？"
                        description="已产生的云端费用不会退回。"
                        onConfirm={() =>
                          save('/runs/' + esc(r.id) + '/cancel', 'POST', {}, '已提交取消请求')
                        }
                      >
                        <Button disabled={busy}>取消评测</Button>
                      </Popconfirm>
                      <small>后台执行中，可离开页面，稍后回来查看。</small>
                    </>
                  ) : (
                    <Button
                      icon={<DownloadOutlined />}
                      disabled={!!selected && !baseline}
                      onClick={() => exportReport(r, baseline)}
                    >
                      导出{baseline ? '对照' : ''}报告 JSON
                    </Button>
                  )}
                  <Button type="link" onClick={() => open('traces')}>
                    线上追踪与费率
                  </Button>
                </div>
              </>
            )}
          </section>
        )}
        {r && r.results.length > 0 && (
          <Samples key={r.id} report={r} baseline={baseline} save={save} busy={busy} />
        )}
      </div>
    </div>
  )
}
