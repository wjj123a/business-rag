import { useEffect, useState } from 'react'
import {
  date,
  errorText,
  money,
  returning,
  returnStates,
  states,
  useData,
  type Order,
} from './shop'
import { AfterSalePanel } from './AfterSale'
import { useStore } from './session'
import { Dialog, Empty, Heading, Icon, State, Totals } from './ui'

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
function Stamp({ order: o }: { order: Order }) {
  return (
    <div className="order-stamp">
      <div>
        <time>{date(o.created_at)}</time>
        <small>订单号 {o.id}</small>
        {o.after_sale && <small>售后 · {returnStates[o.after_sale.status]}</small>}
      </div>
      <strong data-state={o.status}>{states[o.status]}</strong>
    </div>
  )
}
function Lines({ order: o }: { order: Order }) {
  return (
    <>
      {o.items.map((l, i) => (
        <div className="line" key={i}>
          <img src={l.image} alt="" />
          <div>
            <b>{l.name}</b>
            <small>
              {l.label} × {l.quantity}
            </small>
          </div>
          <b>{money(l.price * l.quantity)}</b>
        </div>
      ))}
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
export function Orders({ shopName }: { shopName: string }) {
  const { api } = useStore()
  const list = useData<Order[]>(api, '/orders', { retainOnRefresh: true })
  useOnFocus(list.reload)
  const [filter, setFilter] = useState('')
  const rows = list.data?.filter((o) => !filter || o.status === filter)
  return (
    <section className="wrap narrow page">
      <Heading title="我的订单" en="MY ORDERS" shopName={shopName}>
        <Reload reload={list.reload} loading={list.loading} />
      </Heading>
      <div className="filters order-filter">
        {['', ...Object.keys(states)].map((s) => (
          <button key={s} aria-pressed={filter === s} onClick={() => setFilter(s)}>
            {states[s as keyof typeof states] || '全部'}
          </button>
        ))}
      </div>
      {!rows || (list.loading && !rows.length) ? (
        <State variant="table" label="正在加载订单…" error={list.error} retry={list.reload} />
      ) : !rows.length ? (
        <Empty title="暂无符合条件的订单" />
      ) : (
        <div className="stack" aria-busy={list.loading}>
          {rows.map((o) => (
            <a className="panel order-link" href={'#/orders/' + o.id} key={o.id}>
              <Stamp order={o} />
              <Lines order={o} />
              <div className="order-foot">
                <span>
                  合计 <b>{money(o.total)}</b>
                </span>
                <span className="text-icon">
                  {o.status === 'pending' ? '去模拟支付' : '订单详情'}
                  <Icon name="next" size={17} />
                </span>
              </div>
            </a>
          ))}
        </div>
      )}
    </section>
  )
}
export function OrderDetail({ id, shopName }: { id: string; shopName: string }) {
  const { api, refresh, notify } = useStore()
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
    if (busy) return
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
      setFailure(errorText(e))
    } finally {
      setConfirm(undefined)
      setBusy(false)
      reload()
    }
  }
  return (
    <section className="wrap page">
      <nav className="crumb">
        <a className="text-icon" href="#/orders">
          <Icon name="back" size={18} />
          我的订单
        </a>
      </nav>
      <Heading title="订单详情" en="ORDER DETAILS" shopName={shopName}>
        <Reload reload={reload} loading={loading} />
      </Heading>
      {failure && <p role="alert">{failure}</p>}
      {!o ? (
        <State variant="page" label="正在加载订单详情…" error={error} retry={reload} />
      ) : (
        <div className="split">
          <div className="stack">
            <section className="panel">
              <Stamp order={o} />
              <Lines order={o} />
            </section>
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
          <aside className="panel summary">
            <h2>订单金额</h2>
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
            <a className="link" href="#/browse">
              继续选购
            </a>
          </aside>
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
