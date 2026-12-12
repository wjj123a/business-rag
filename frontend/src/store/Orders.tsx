import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  date,
  errorText,
  money,
  matchesOrder,
  orderAmountLabel,
  returning,
  returnStates,
  states,
  useData,
  type Order,
} from './shop'
import { navigate, splitHash, useAddress } from '../navigation'
import { AfterSalePanel } from './AfterSale'
import { useStore } from './session'
import { Dialog, Empty, Heading, Icon, State, Totals } from './ui'
import './account.css'

const actions = {
  pay: ['模拟支付', '确认后订单会进入待发货状态，不会扣除任何真实资金。'],
  cancel: ['取消订单', '取消后将释放库存。此操作无法撤销。'],
  refund: ['模拟退款', '确认后将整单模拟退款并释放库存，不涉及真实资金。'],
  receive: ['确认收货', '确认后本次模拟订单将完成。'],
}
type Action = keyof typeof actions
const next: Record<Order['status'], Action[]> = {
  pending: ['pay', 'cancel'],
  paid: ['refund'],
  shipped: ['receive'],
  completed: [],
  cancelled: [],
  refunded: [],
}

const filters = { ...states, after_sale: '售后中' }

function orderQuery(status: string, q: string) {
  const args = new URLSearchParams()
  if (status) args.set('status', status)
  if (q) args.set('q', q)
  return args.size ? '?' + args : ''
}
function useFilters() {
  const params = new URLSearchParams(splitHash(useAddress().hash).query)
  const selection = params.get('status') || ''
  const status = Object.hasOwn(filters, selection) ? selection : ''
  const q = params.get('q')?.slice(0, 100) || ''
  return { status, q, query: orderQuery(status, q) }
}

function Stamp({ order: o, shopName }: { order: Order; shopName: string }) {
  return (
    <div className="order-stamp">
      <div>
        <b>
          <Icon name="bag" size={17} /> {shopName}
        </b>
        <time>{date(o.created_at)}</time>
        <small>订单号 {o.id}</small>
        {o.after_sale && (
          <small className="order-return">售后 · {returnStates[o.after_sale.status]}</small>
        )}
      </div>
      <strong data-state={o.status}>{states[o.status]}</strong>
    </div>
  )
}
const progressSteps = [
  ['pending', '下单'],
  ['paid', '付款'],
  ['shipped', '发货'],
  ['completed', '收货'],
] as const

function DeliveryProgress({ order }: { order: Order }) {
  const current = progressSteps.findIndex(([status]) => status === order.status)
  if (current < 0 || returning(order.after_sale)) return null
  return (
    <ol className="order-progress" aria-label="订单进度">
      {progressSteps.map(([step, label], index) => (
        <li
          key={step}
          aria-current={index === current ? 'step' : undefined}
          data-reached={index <= current}
        >
          <span>{index <= current ? <Icon name="check" size={15} /> : index + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  )
}

function Lines({ order: o, preview = false }: { order: Order; preview?: boolean }) {
  const items = preview ? o.items.slice(0, 2) : o.items
  return (
    <>
      {items.map((l, i) => (
        <div className="line" key={i}>
          <img src={l.image} alt="" loading="lazy" />
          <div>
            <b>{l.name}</b>
            <small>
              {l.label} × {l.quantity}
            </small>
          </div>
          <b>{money(l.price * l.quantity)}</b>
        </div>
      ))}
      {items.length < o.items.length && (
        <p className="order-more muted">
          另有 {o.items.length - items.length} 项商品，进入订单详情查看
        </p>
      )}
    </>
  )
}
function Reload({ reload, loading }: { reload: () => void; loading: boolean }) {
  return (
    <button className="text-icon" onClick={reload} disabled={loading}>
      <Icon name="refresh" size={17} />
      {loading ? '正在刷新…' : '刷新订单'}
    </button>
  )
}
function useOnFocus(reload: () => void) {
  useEffect(() => {
    // Keep a partially written return reason and the reviewed shipment intact.
    const refresh = () => {
      if (!document.querySelector('dialog[open]')) reload()
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [reload])
}

function OrderPreview({
  order: o,
  shopName,
  query,
  preview,
  loading,
}: {
  order: Order
  shopName: string
  query: string
  preview: boolean
  loading: boolean
}) {
  const { openOrderGuide } = useStore()
  const update = o.events.at(-1)
  const quantity = o.items.reduce((sum, line) => sum + line.quantity, 0)
  return (
    <article className="panel order-card" aria-label={'订单 ' + o.id}>
      <Stamp order={o} shopName={shopName} />
      <Lines order={o} preview={preview} />
      {update?.note && (
        <p className="order-latest">
          <Icon name={o.status === 'shipped' ? 'truck' : 'history'} size={17} />
          {update.note}
        </p>
      )}
      <div className="order-foot">
        <div className="order-cost">
          <small>共 {quantity} 件</small>
          {orderAmountLabel(o.status)}
          <b>{money(o.total)}</b>
        </div>
        <div className="order-buttons">
          <button
            type="button"
            className="text-icon"
            disabled={loading}
            onClick={() => openOrderGuide(o)}
          >
            <Icon name="support" size={17} /> 咨询订单
          </button>
          <a
            className={'btn order-link ' + (o.status === 'pending' ? 'shop-primary' : 'outline')}
            href={'#/orders/' + encodeURIComponent(o.id) + query}
          >
            {o.status === 'pending' ? '去模拟支付' : '订单详情'}
            <Icon name="next" size={15} />
          </a>
        </div>
      </div>
    </article>
  )
}

export function Orders({ shopName }: { shopName: string }) {
  const { api } = useStore()
  const list = useData<Order[]>(api, '/orders', { retainOnRefresh: true })
  useOnFocus(list.reload)
  const { status, q, query } = useFilters()
  const group = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const bar = group.current
    const target = bar?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!bar || !target || bar.scrollWidth <= bar.clientWidth) return
    const delta = target.getBoundingClientRect().left - bar.getBoundingClientRect().left
    bar.scrollLeft += delta - (bar.clientWidth - target.clientWidth) / 2
  }, [status])
  const term = q.trim().toLowerCase()
  const rows = list.data?.filter(
    (o) =>
      matchesOrder(o, status) &&
      (!term ||
        o.id.toLowerCase().includes(term) ||
        o.items.some((l) => [l.name, l.sku, l.label].some((s) => s.toLowerCase().includes(term)))),
  )
  const update = (filter: string, term: string) =>
    navigate('#/orders' + orderQuery(filter, term), true)
  return (
    <section className="wrap page order-page">
      <Heading title="我的订单" en="MY ORDERS" shopName={shopName}>
        <Reload reload={list.reload} loading={list.loading} />
      </Heading>
      <div className="order-tools">
        <div ref={group} className="filters order-filter" role="group" aria-label="订单状态">
          {['', ...Object.keys(filters)].map((key) => (
            <button key={key} aria-pressed={status === key} onClick={() => update(key, q)}>
              {filters[key as keyof typeof filters] || '全部'}
            </button>
          ))}
        </div>
        <label className="order-search">
          <Icon name="search" size={18} />
          <input
            type="search"
            aria-label="搜索订单"
            placeholder="搜索订单号、商品名称或货号"
            value={q}
            maxLength={100}
            onChange={(event) => update(status, event.target.value)}
          />
        </label>
      </div>
      {!rows || (list.loading && !rows.length) ? (
        <State variant="table" label="正在加载订单…" error={list.error} retry={list.reload} />
      ) : !rows.length ? (
        <Empty title="暂无符合条件的订单">
          {query ? (
            <button type="button" className="btn dark" onClick={() => update('', '')}>
              查看全部订单
            </button>
          ) : undefined}
        </Empty>
      ) : (
        <div className="order-cards" aria-busy={list.loading}>
          {rows.map((o) => (
            <OrderPreview
              key={o.id}
              order={o}
              shopName={shopName}
              query={query}
              preview={!term}
              loading={list.loading}
            />
          ))}
        </div>
      )}
    </section>
  )
}
export function OrderDetail({ id, shopName }: { id: string; shopName: string }) {
  const { api, refresh, notify, openOrderGuide } = useStore()
  const { query } = useFilters()
  const lock = useRef(false)
  const path = '/orders/' + encodeURIComponent(id)
  const { data: o, error, reload, loading } = useData<Order>(api, path)
  useOnFocus(reload)
  const [review, setConfirm] = useState<{ action: Action; caseId?: string }>(),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState('')
  const confirm =
    o &&
    review &&
    review.caseId === o.after_sale?.id &&
    !returning(o.after_sale) &&
    next[o.status].includes(review.action)
      ? review.action
      : undefined
  async function submit(action: Action) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setFailure('')
    try {
      const batch =
        action === 'receive' && review?.caseId
          ? '?case_id=' + encodeURIComponent(review.caseId)
          : ''
      const result = await api.request<Order>(path + '/' + action + batch, 'POST')
      notify('订单' + states[result.status])
      refresh()
    } catch (e) {
      setFailure(errorText(e) + ' 请核对最新订单状态后再操作。')
    } finally {
      setConfirm(undefined)
      lock.current = false
      setBusy(false)
      reload()
    }
  }
  return (
    <section className="wrap page order-detail">
      <nav className="crumb">
        <a className="text-icon" href={'#/orders' + query}>
          <Icon name="back" size={18} />
          我的订单
        </a>
      </nav>
      <Heading title="订单详情" en="ORDER DETAILS">
        <Reload reload={reload} loading={loading || busy} />
      </Heading>
      {failure && <p role="alert">{failure}</p>}
      {!o ? (
        <State variant="page" label="正在加载订单详情…" error={error} retry={reload} />
      ) : (
        <div className="split order-insight">
          <section className="panel order-goods">
            <Stamp order={o} shopName={'店铺 · ' + shopName} />
            <DeliveryProgress order={o} />
            <Lines order={o} />
          </section>
          <aside className="panel summary">
            <h2>{o.status === 'cancelled' ? '订单金额' : orderAmountLabel(o.status) + '金额'}</h2>
            <Totals value={o} />
            <small>仅用于体验，所有支付、配送与退款均为模拟操作。</small>
            {o.status === 'pending' && (
              <p>请在下单后 30 分钟内支付，超时订单将自动取消并释放库存。</p>
            )}
            {returning(o.after_sale) && <small>售后处理中，请在退换货服务中查看进度。</small>}
            {!returning(o.after_sale) &&
              next[o.status].map((a, i) => (
                <button
                  key={a}
                  className={'btn full ' + (!i && a !== 'refund' ? 'shop-primary' : 'outline')}
                  disabled={busy}
                  onClick={() => setConfirm({ action: a, caseId: o.after_sale?.id })}
                >
                  {actions[a][0]}
                </button>
              ))}
            <button
              type="button"
              className="btn outline full"
              disabled={busy}
              onClick={() => openOrderGuide(o)}
            >
              <Icon name="support" size={18} /> 咨询订单
            </button>
            <a className="link" href="#/browse">
              继续选购
            </a>
          </aside>
          <div className="stack order-journey">
            <AfterSalePanel order={o} reload={reload} />
            <section className="panel">
              <h2>
                <Icon name="truck" size={22} />
                订单动态与模拟物流
              </h2>
              <p className="muted">
                模拟配送至 {o.address} · {o.recipient}
              </p>
              <ol className="timeline">
                {[...o.events].reverse().map((ev, i) => (
                  <li key={i}>
                    <b>{ev.note || states[ev.status as keyof typeof states]}</b>
                    <small>{date(ev.created_at)}</small>
                  </li>
                ))}
              </ol>
              {o.status === 'paid' && <p>等待商家在后台模拟发货。发货后刷新即可查看进度。</p>}
            </section>
          </div>
          {confirm && (
            <Dialog
              title={actions[confirm][0]}
              close={() => {
                if (!busy) setConfirm(undefined)
              }}
            >
              <div className="confirm">
                <h2>{actions[confirm][0]}</h2>
                <p>{actions[confirm][1]}</p>
                {confirm === 'receive' &&
                  o.after_sale?.kind === 'exchange' &&
                  o.after_sale.status === 'completed' && <p>请确认已收到本次换新补发的商品。</p>}
                <p>
                  订单金额 <strong>{money(o.total)}</strong>
                </p>
                <div className="actions">
                  <button
                    className="btn outline"
                    disabled={busy}
                    onClick={() => setConfirm(undefined)}
                  >
                    返回
                  </button>
                  <button className="btn dark" disabled={busy} onClick={() => submit(confirm)}>
                    {busy
                      ? '处理中…'
                      : '确认' + (confirm === 'receive' ? '收货' : actions[confirm][0])}
                  </button>
                </div>
              </div>
            </Dialog>
          )}
        </div>
      )}
    </section>
  )
}
