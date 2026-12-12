import { useEffect, useId, useState } from 'react'
import { Button, Modal, Alert } from 'antd'
import {
  ArrowRightOutlined,
  CalendarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CustomerServiceOutlined,
  FileTextOutlined,
  InboxOutlined,
  InfoCircleOutlined,
  ProfileOutlined,
  ReloadOutlined,
  RightOutlined,
  RollbackOutlined,
  ShoppingOutlined,
  TruckOutlined,
  WalletOutlined,
} from '@ant-design/icons'
import { Loading } from './Loading'
import { navigate } from './navigation'
import { money, merchantDay, merchantTime, states } from './MerchantData'
import {
  metrics,
  metricKeys,
  formatMetric,
  preset,
  rangeError,
  orderLink,
  rangeQuery,
  useReportData,
  validateReport,
  type Metric,
  type Period,
  type Report,
} from './overviewData'
import { SessionsDrawer, Trend } from './OverviewTrend'
import './overview.css'

const presets = [1, 7, 30]
function PeriodPicker({
  range,
  choose,
  close,
}: {
  range: Period
  choose: (period: Period) => void
  close: () => void
}) {
  const [dates, setDates] = useState(range)
  const error = rangeError(dates)
  const today = merchantDay(new Date())
  return (
    <Modal
      open
      centered
      width={458}
      title="选择统计日期"
      okText="应用日期"
      cancelText="取消"
      onCancel={close}
      okButtonProps={{ disabled: !!error }}
      onOk={() => {
        if (!error) {
          choose(dates)
          close()
        }
      }}
    >
      <p className="muted">按北京时间统计，含开始和结束当天，最多 90 天。</p>
      <div className="ov-date-fields">
        <label>
          开始日期
          <input
            type="date"
            max={today}
            value={dates.start}
            onChange={(e) => setDates({ ...dates, start: e.target.value })}
          />
        </label>
        <label>
          结束日期
          <input
            type="date"
            max={today}
            value={dates.end}
            onChange={(e) => setDates({ ...dates, end: e.target.value })}
          />
        </label>
      </div>
      {error && (
        <p className="ov-invalid" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
function MetricNotes({ close }: { close: () => void }) {
  return (
    <Modal
      open
      centered
      width={530}
      title="统计口径"
      footer={
        <Button type="primary" onClick={close}>
          知道了
        </Button>
      }
      onCancel={close}
    >
      <dl className="ov-notes">
        <dt>统计时间</dt>
        <dd>
          仅统计当前店铺。日期按北京时间自然日划分，今天统计至本次更新时间。订单按下单日归属，状态以查询时为准。
        </dd>
        <dt>净销售额与退款金额</dt>
        <dd>
          净销售额为待发货、已发货、已完成订单的实付金额之和，已扣除优惠。退款成功后，从原下单日的净销售额移除，并计入该日退款金额。
        </dd>
        <dt>订单总数</dt>
        <dd>包含待付款、已取消和已退款在内的全部订单。金额与订单均为模拟业务数据。</dd>
        <dt>客服会话</dt>
        <dd>
          在所选日期内至少有一轮非处理中的问答，按会话去重。每日趋势独立去重，跨天会话可能在多天出现。
        </dd>
        <dt>待办事项</dt>
        <dd>
          展示全店当前待发货订单、待受理工单，以及所有规格合计库存为零的上架商品，不受日期范围限制。
        </dd>
      </dl>
    </Modal>
  )
}

function Header({
  data,
  period,
  busy,
  refresh,
}: {
  data?: Report
  period: Period
  busy: boolean
  refresh: () => void
}) {
  const [dialog, setDialog] = useState<'dates' | 'notes'>()
  const choose = (value: Period) => navigate('#/overview?' + rangeQuery(value))
  const today = merchantDay(new Date())
  const selected = presets.find(
    (n) => period.end === today && period.start === preset(n, today).start,
  )
  return (
    <div className="ov-header">
      <div>
        <div className="ov-title">
          <h1>运营概览</h1>
          <button
            type="button"
            className="ov-notes-trigger"
            title="统计口径"
            aria-label="统计口径"
            onClick={() => setDialog('notes')}
          >
            <InfoCircleOutlined />
          </button>
          {data && (
            <button className="ov-dates" onClick={() => setDialog('dates')} type="button">
              <CalendarOutlined />
              {data.start.replaceAll('-', '/')}
              {data.start !== data.end
                ? ' – ' +
                  data.end
                    .slice(data.end.slice(0, 4) === data.start.slice(0, 4) ? 5 : 0)
                    .replaceAll('-', '/')
                : ''}
            </button>
          )}
        </div>
        <div className="ov-stamp">
          <ClockCircleOutlined /> 北京时间
          {data && (
            <>
              <span aria-hidden="true">·</span>
              <time dateTime={data.updated_at}>{merchantTime(data.updated_at)} 更新</time>
            </>
          )}
        </div>
      </div>
      <div className="ov-actions">
        <div className="ov-period" role="group" aria-label="统计日期">
          {presets.map((n) => (
            <button
              type="button"
              key={n}
              aria-pressed={selected === n}
              onClick={() => choose(preset(n))}
            >
              {n === 1 ? '今日' : '近 ' + n + ' 天'}
            </button>
          ))}
          <button
            type="button"
            aria-label="自定义日期"
            aria-pressed={!selected}
            onClick={() => setDialog('dates')}
          >
            <CalendarOutlined /> 自定义
          </button>
        </div>
        <button
          type="button"
          className="ov-refresh"
          title="刷新概览"
          aria-label="刷新概览"
          disabled={busy}
          onClick={refresh}
        >
          <ReloadOutlined spin={busy} />
        </button>
      </div>
      {dialog === 'dates' && (
        <PeriodPicker
          range={rangeError(period) ? preset(7) : period}
          choose={choose}
          close={() => setDialog(undefined)}
        />
      )}
      {dialog === 'notes' && <MetricNotes close={() => setDialog(undefined)} />}
    </div>
  )
}

function Spark({ data, metric }: { data: Report; metric: Metric }) {
  const id = useId().replaceAll(':', '')
  const values = data.trend.map((d) => d[metric])
  if (values.length < 2) return null
  const high = Math.max(1, ...values)
  const points = values.map((x, i) => [(i * 90) / (values.length - 1) + 2, 34 - (x / high) * 30])
  const line = 'M' + points.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join(' L')
  const [x, y] = points[points.length - 1]
  return (
    <svg className="ov-spark" viewBox="0 0 96 40" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".28" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".02" />
        </linearGradient>
      </defs>
      <path d={line + ' L92 39 L2 39 Z'} fill={'url(#' + id + ')'} />
      <path
        d={line}
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={x} cy={y} r="3" fill="currentColor" />
    </svg>
  )
}
const icons = {
  sales_cents: WalletOutlined,
  orders: ProfileOutlined,
  sessions: CustomerServiceOutlined,
  refund_cents: RollbackOutlined,
}
function Metrics({ data, show }: { data: Report; show: (range: Period) => void }) {
  const detail = {
    sales_cents: data.paid_orders + ' 笔有效订单',
    orders: '含取消及退款',
    sessions: '区间内去重',
    refund_cents: data.refunded_orders + ' 笔已退款',
  }
  return (
    <section className="ov-metrics" aria-label="关键指标">
      {metricKeys.map((key) => {
        const Icon = icons[key]
        const amount = formatMetric(key, data[key])
        const label = metrics[key].name + ' ' + amount + '，查看明细'
        const content = (
          <>
            <div className="ov-label">
              <span className="ov-key-icon">
                <Icon />
              </span>
              {metrics[key].name}
              <RightOutlined />
            </div>
            <strong className="ov-number" data-long={amount.length > 11}>
              {amount}
            </strong>
            <div className="ov-metric-foot">
              <span>{detail[key]}</span>
              <Spark data={data} metric={key} />
            </div>
          </>
        )
        return key === 'sessions' ? (
          <button
            type="button"
            className="ov-metric"
            key={key}
            aria-label={label}
            data-metric={key}
            onClick={() => show({ start: data.start, end: data.end })}
          >
            {content}
          </button>
        ) : (
          <a
            key={key}
            aria-label={label}
            className="ov-metric"
            data-metric={key}
            href={orderLink(data, key)}
          >
            {content}
          </a>
        )
      })}
    </section>
  )
}

function Tasks({ data }: { data: Report['tasks'] }) {
  const items = [
    {
      key: 'paid',
      icon: TruckOutlined,
      title: '待发货订单',
      href: '#/orders?status=paid',
      unit: '笔',
    },
    {
      key: 'open',
      icon: FileTextOutlined,
      title: '待受理工单',
      href: '#/tickets?status=open',
      unit: '条',
    },
    {
      key: 'sold',
      icon: InboxOutlined,
      title: '已售罄商品',
      href: '#/products?status=sold',
      unit: '款',
    },
  ] as const
  const done = items.every((item) => data[item.key] === 0)
  return (
    <section className="ov-panel ov-tasks" aria-label="全店待办事项">
      <div className="ov-panel-top">
        <h2>待办事项</h2>
        <span className="ov-badge">全店 · 不限日期</span>
      </div>
      <div className="ov-queue">
        {items.map(({ key, icon: Icon, title, href, unit }) => (
          <a key={key} data-task={key} href={href}>
            <span className="ov-task-icon">
              <Icon />
            </span>
            <span>{title}</span>
            <b>
              {data[key].toLocaleString('zh-CN')}
              <small>{unit}</small>
            </b>
            <RightOutlined />
          </a>
        ))}
      </div>
      <div className="ov-caption">
        {done ? (
          <span>
            <CheckCircleOutlined /> 当前没有待办事项
          </span>
        ) : (
          <span>点击待办，进入对应列表处理</span>
        )}
      </div>
    </section>
  )
}

function Recent({ data }: { data: Report }) {
  return (
    <section className="ov-panel ov-recent" aria-label="最近订单">
      <div className="ov-panel-top">
        <h2>最近订单</h2>
        <a className="ov-all" href={orderLink(data)}>
          查看全部 <ArrowRightOutlined />
        </a>
      </div>
      {data.recent.length === 0 ? (
        <div className="ov-empty">
          <ShoppingOutlined /> 所选日期内暂无订单
        </div>
      ) : (
        <>
          <div className="ov-columns" aria-hidden="true">
            <span>商品信息</span>
            <span>订单尾号</span>
            <span>下单时间</span>
            <span>订单金额</span>
            <span>订单状态</span>
            <span />
          </div>
          <ul>
            {data.recent.map((o) => (
              <li key={o.id}>
                <a className="ov-columns ov-row" href={orderLink(data, 'orders', o.id)}>
                  <div className="ov-product">
                    {o.image ? (
                      <img src={o.image} alt="" width="44" height="44" />
                    ) : (
                      <ShoppingOutlined />
                    )}
                    <div>
                      <strong>{o.item_name || '商品快照不可用'}</strong>
                      <small>共 {o.quantity} 件</small>
                    </div>
                  </div>
                  <span className="ov-id" title={o.id}>
                    #{o.id.slice(-8)}
                  </span>
                  <time dateTime={o.created_at}>{merchantTime(o.created_at)}</time>
                  <strong className="ov-price">{money(o.total)}</strong>
                  <span className="ov-status" data-state={o.status}>
                    {states[o.status]?.[0] || '状态待核实'}
                  </span>
                  <RightOutlined />
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

export default function Overview({ shopId, query = '' }: { shopId: string; query?: string }) {
  const p = new URLSearchParams(query)
  const explicit =
    p.has('start') || p.has('end')
      ? { start: p.get('start') || '', end: p.get('end') || '' }
      : undefined
  const invalid = explicit ? rangeError(explicit) : ''
  const root = 'merchant/' + encodeURIComponent(shopId) + '/overview'
  const url = invalid ? '' : root + (explicit ? '?' + rangeQuery(explicit) : '')
  const { data, error, reload, busy } = useReportData<Report>(url, (v) =>
    validateReport(v, shopId, explicit),
  )
  const [drill, setDrill] = useState<Period>()
  useEffect(() => setDrill(undefined), [url])
  return (
    <section className="page ov-page">
      <Header
        key={url}
        data={data}
        period={explicit || data || preset(7)}
        busy={busy}
        refresh={invalid ? () => navigate('#/overview') : reload}
      />
      {busy && <Loading variant="table" label="正在加载运营概览…" />}
      {(error || invalid) && (
        <Alert
          type="error"
          role="alert"
          showIcon
          message={invalid ? '日期范围无效' : '运营数据暂不可用'}
          description={invalid || error}
          action={
            invalid ? (
              <Button onClick={() => navigate('#/overview')}>查看近 7 天</Button>
            ) : (
              <Button aria-label="重试" onClick={reload}>
                重试
              </Button>
            )
          }
        />
      )}
      {data && (
        <>
          <Metrics data={data} show={setDrill} />
          <div className="ov-main">
            <Trend rows={data.trend} sessions={setDrill} />
            <Tasks data={data.tasks} />
          </div>
          <Recent data={data} />
          {drill && (
            <SessionsDrawer
              root={root}
              range={drill}
              shop={data.shop.name}
              close={() => setDrill(undefined)}
            />
          )}
        </>
      )}
    </section>
  )
}
