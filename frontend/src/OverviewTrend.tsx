import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Drawer, Pagination } from 'antd'
import { LineChartOutlined, TableOutlined, RightOutlined } from '@ant-design/icons'
import { useDark } from './Appearance'
import { merchantTime } from './MerchantData'
import { Loading } from './Loading'
import { navigate } from './navigation'
import {
  metrics,
  metricKeys,
  formatMetric,
  orderLink,
  rangeQuery,
  useReportData,
  type Day,
  type Metric,
  type Period,
  type SessionPage,
} from './overviewData'

type ShowSessions = (range: Period) => void

export function SessionsDrawer({
  root,
  range,
  close,
  shop,
}: {
  root: string
  range: Period
  close: () => void
  shop: string
}) {
  const [page, setPage] = useState(1)
  const intro = useRef<HTMLDivElement>(null)
  const [total, setTotal] = useState(0)
  const { data, error, reload, busy } = useReportData<SessionPage>(
    root + '/sessions?' + rangeQuery(range) + '&page=' + page,
    (result) => {
      if (
        !Number.isSafeInteger(result?.total) ||
        result.total < 0 ||
        !Array.isArray(result.items) ||
        result.items.some(
          (r) => !r.id || !Number.isFinite(Date.parse(r.last_at)) || !Number.isInteger(r.turns),
        )
      )
        throw new Error('会话数据不完整，请重试。')
      return result
    },
  )
  useEffect(() => {
    if (data) setTotal(data.total)
  }, [data])
  return (
    <Drawer
      open
      width="min(560px,100vw)"
      onClose={close}
      title="客服会话明细"
      rootClassName="ov-session-drawer"
      footer={
        total > 10 ? (
          <Pagination
            responsive
            size="small"
            current={page}
            pageSize={10}
            total={total}
            onChange={(next) => {
              intro.current?.focus()
              setPage(next)
            }}
            showSizeChanger={false}
          />
        ) : null
      }
    >
      <div className="ov-scope" ref={intro} tabIndex={-1}>
        <strong>{shop}</strong>
        <span>
          {range.start === range.end ? range.start : range.start + ' 至 ' + range.end} · 北京时间
        </span>
        <small>按会话去重，展示所选日期内已完成的问答，不含聊天正文。</small>
      </div>
      {busy && <Loading variant="table" label="正在加载会话…" />}
      {error && (
        <Alert
          type="error"
          showIcon
          message="会话明细暂不可用"
          description={error}
          action={
            <Button aria-label="重试" onClick={reload}>
              重试
            </Button>
          }
        />
      )}
      {data && (
        <>
          <div className="ov-session-count">共 {data.total} 个会话</div>
          {!data.total ? (
            <div className="ov-empty">这段时间没有客服会话</div>
          ) : (
            <>
              <ul className="ov-session-list">
                {data.items.map((item) => (
                  <li key={item.id}>
                    <div>
                      <b>
                        {item.guest ? '访客' : '顾客'} · {item.turns} 轮问答
                      </b>
                      <time dateTime={item.last_at}>{merchantTime(item.last_at)}</time>
                    </div>
                    <small>会话编号 {item.id}</small>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </Drawer>
  )
}

function DailyTable({ rows, sessions }: { rows: Day[]; sessions: ShowSessions }) {
  return (
    <div className="ov-table-scroll" tabIndex={0} role="region" aria-label="每日指标明细">
      <table className="ov-days">
        <thead>
          <tr>
            <th scope="col">日期</th>
            {metricKeys.map((key) => (
              <th key={key} scope="col">
                {metrics[key].name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...rows].reverse().map((row) => {
            const period = { start: row.date, end: row.date }
            return (
              <tr key={row.date}>
                <th scope="row">
                  <time dateTime={row.date}>{row.date.slice(5).replace('-', '/')}</time>
                </th>
                {metricKeys.map((key) => (
                  <td key={key}>
                    {key === 'sessions' ? (
                      <button
                        type="button"
                        onClick={() => sessions(period)}
                        aria-label={row.date + ' 客服会话 ' + row.sessions}
                      >
                        {formatMetric(key, row[key])}
                      </button>
                    ) : (
                      <a
                        href={orderLink(period, key)}
                        aria-label={
                          row.date + ' ' + metrics[key].name + ' ' + formatMetric(key, row[key])
                        }
                      >
                        {formatMetric(key, row[key])}
                      </a>
                    )}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Chart({
  rows,
  metric,
  sessions,
  fallback,
}: {
  rows: Day[]
  metric: Metric
  sessions: ShowSessions
  fallback: () => void
}) {
  const node = useRef<HTMLDivElement>(null)
  const night = useDark()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let dispose: (() => void) | undefined,
      cancelled = false
    setReady(false)
    import('./OverviewChart')
      .then(({ drawChart }) => {
        if (cancelled || !node.current) return
        dispose = drawChart(node.current, rows, metric, night, (day) => {
          const range = { start: day, end: day }
          if (metric === 'sessions') sessions(range)
          else navigate(orderLink(range, metric))
        })
        setReady(true)
      })
      .catch(() => {
        if (!cancelled) fallback()
      })
    return () => {
      cancelled = true
      dispose?.()
    }
  }, [night, metric, rows, sessions, fallback])
  const info = metrics[metric]
  return (
    <div className="ov-plot">
      <div
        ref={node}
        className="ov-chart"
        role="img"
        aria-label={info.name + '每日趋势，单位' + info.unit + '。可切换数据表查询每天数值。'}
      />
      {!ready && (
        <div className="ov-chart-loading" role="status">
          正在绘制趋势…
        </div>
      )}
    </div>
  )
}

export function Trend({ rows, sessions }: { rows: Day[]; sessions: ShowSessions }) {
  const [metric, setMetric] = useState<Metric>('sales_cents')
  const [view, setView] = useState<'chart' | 'table' | 'failed'>('chart')
  const table = view !== 'chart'
  const fail = useCallback(() => setView('failed'), [])
  return (
    <section className="ov-panel ov-trend" aria-label="经营趋势">
      <div className="ov-panel-top">
        <h2>经营趋势</h2>
        <div className="ov-switch" role="group" aria-label="趋势展示方式">
          <button
            type="button"
            aria-label="趋势图"
            aria-pressed={!table}
            onClick={() => setView('chart')}
            title="趋势图"
          >
            <LineChartOutlined />
          </button>
          <button
            type="button"
            aria-label="数据表"
            aria-pressed={table}
            onClick={() => setView('table')}
            title="数据表"
          >
            <TableOutlined />
          </button>
        </div>
      </div>
      {table ? (
        <>
          {view === 'failed' && (
            <div className="ov-fallback" role="status">
              图表暂不可用，已切换为数据表。
              <button onClick={() => setView('chart')}>重新加载</button>
            </div>
          )}
          <DailyTable rows={rows} sessions={sessions} />
        </>
      ) : (
        <>
          <div className="ov-legend" role="group" aria-label="趋势指标">
            {metricKeys.map((k) => (
              <button
                type="button"
                key={k}
                data-metric={k}
                aria-pressed={metric === k}
                onClick={() => setMetric(k)}
              >
                {metrics[k].name}
              </button>
            ))}
          </div>
          <Chart rows={rows} metric={metric} sessions={sessions} fallback={fail} />
        </>
      )}
      <div className="ov-caption">
        <span>
          {table ? '按日期查看明细' : metrics[metric].name + '（' + metrics[metric].unit + '）'}
        </span>
        <span>
          {table ? '点击数值查看记录' : '点击图表查看当日明细'} <RightOutlined />
        </span>
      </div>
    </section>
  )
}
