import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Appearance } from '../Appearance'
import {
  date,
  errorText,
  matchesOrder,
  money,
  orderAmountLabel,
  returning,
  returnStates,
  states,
  useData,
  type Order,
  type User,
} from './shop'
import { useStore } from './session'
import { Brand, Icon, State } from './ui'
import { guideClient, type Ticket } from './guideApi'
import './account.css'

const Preferences = lazy(async () => {
  const [controls] = await Promise.all([import('./GuideControls'), import('./guide.css')])
  return { default: controls.Preferences }
})

type AuthProps = {
  register: boolean
  next: string
  shopName: string
  reason?: string
  switchMode: () => void
  homeHref: string
}

const destinations: Record<string, string> = {
  bag: '购物车',
  checkout: '结算页',
  orders: '我的订单',
  account: '我的账户',
  p: '商品详情',
  browse: '商品列表',
  guide: '智能客服',
  tickets: '客服工单',
}

export function Auth({ register, next, shopName, reason, switchMode, homeHref }: AuthProps) {
  const { api, signIn, notify } = useStore()
  const [name, setName] = useState(''),
    [password, setPassword] = useState(''),
    [confirm, setConfirm] = useState('')
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [reveal, setReveal] = useState(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [path] = next.slice(2).split('?')
  const [page, id] = path.split('/')
  const destination = page === 'orders' && id ? '订单详情' : destinations[page]
  return (
    <div className="auth-shell">
      <header className="auth-nav">
        <Brand href={homeHref} />
        <a className="auth-home" href={homeHref}>
          <Icon name="back" size={18} />
          返回商城
        </a>
        <Appearance />
      </header>
      <section className="auth-page" aria-labelledby="customer-title">
        <div className="member-landscape">
          <span className="overline">
            <Icon name="compass" size={18} /> XINGHE OUTDOORS
          </span>
          <strong>下一程，去山野</strong>
          <p>选好出发的装备，随时查看订单和售后进度。</p>
        </div>
        <div className="auth-card">
          <div className="auth-store">
            <Icon name="bag" size={16} />
            <span>{shopName}</span>
          </div>
          <h1 id="customer-title">{register ? '注册顾客账号' : '顾客登录'}</h1>
          <p className="auth-tip">
            {destination
              ? `${register ? '注册' : '登录'}成功后，自动返回${destination}。`
              : register
                ? '账号仅用于当前店铺，注册后将自动登录。'
                : '使用本店的顾客账号继续购物。'}
          </p>
          {reason && (
            <p className="auth-notice" role="status">
              {reason}
            </p>
          )}
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              if (busy) return
              if (!/^[\p{L}\p{N}_.@-]{1,80}$/u.test(name.trim())) {
                setError('用户名限 1 至 80 个字，可用汉字、字母、数字及 _ . @ -')
                return
              }
              if (register && password !== confirm) {
                setError('两次输入的密码不一致')
                return
              }
              const submittedAt = location.href
              setBusy(true)
              setError('')
              try {
                const result = await api.request<{ token: string; user: User }>(
                  register ? '/register' : '/login',
                  'POST',
                  { username: name.trim(), password },
                )
                if (!mounted.current || location.href !== submittedAt) return
                signIn(result.user, result.token)
                notify(register ? '注册成功，已登录' : '已登录')
              } catch (e) {
                if (mounted.current) setError(errorText(e))
              } finally {
                if (mounted.current) setBusy(false)
              }
            }}
          >
            <label className="field">
              用户名
              <input
                name="username"
                required
                maxLength={80}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="输入顾客用户名"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div className="field">
              <label htmlFor="customer-password">密码</label>
              <div className="auth-secret">
                <input
                  id="customer-password"
                  name="password"
                  required
                  minLength={register ? 8 : 1}
                  maxLength={128}
                  autoComplete={register ? 'new-password' : 'current-password'}
                  type={reveal ? 'text' : 'password'}
                  placeholder={register ? '设置 8 至 128 位密码' : '输入密码'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="icon"
                  aria-label={reveal ? '隐藏密码' : '显示密码'}
                  onClick={() => setReveal(!reveal)}
                >
                  <svg
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.65"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M2 12Q6 5 12 5T22 12Q18 19 12 19T2 12Z" />
                    <circle cx="12" cy="12" r="3" />
                    {reveal && <path d="M3 3L21 21" />}
                  </svg>
                </button>
              </div>
            </div>
            {register && (
              <label className="field">
                确认密码
                <input
                  name="confirm"
                  required
                  minLength={8}
                  maxLength={128}
                  autoComplete="new-password"
                  type={reveal ? 'text' : 'password'}
                  placeholder="再次输入密码"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
              </label>
            )}
            {error && <p role="alert">{error}</p>}
            <button type="submit" className="btn dark full" disabled={busy}>
              {busy ? '请稍候…' : register ? '注册并登录' : '登录'}
            </button>
          </form>
          <p className="auth-switch">
            {register ? '已有账号？' : '还没有顾客账号？'}
            <button type="button" className="link" onClick={switchMode} disabled={busy}>
              {register ? '返回登录' : '立即注册'}
            </button>
          </p>
        </div>
      </section>
      <footer className="auth-foot">
        <a href="/admin">
          商家后台 <Icon name="external" size={16} />
        </a>
      </footer>
    </div>
  )
}

// Only show counts for this customer's authenticated shop. No statuses come
// from cached merchant data or from the guest ticket history.
const shortcuts = [
  ['pending', '待付款', 'tag'],
  ['paid', '待发货', 'box'],
  ['shipped', '待收货', 'truck'],
  ['after_sale', '售后中', 'refresh'],
] as const

function RecentOrder({ order }: { order: Order }) {
  const first = order.items[0]
  const quantity = order.items.reduce((sum, l) => sum + l.quantity, 0)
  const status =
    order.after_sale && returning(order.after_sale)
      ? '售后 · ' + returnStates[order.after_sale.status]
      : states[order.status]
  return (
    <a href={'#/orders/' + encodeURIComponent(order.id)} className="member-recent">
      {first && <img src={first.image} alt="" loading="lazy" />}
      <span className="member-copy">
        <b>
          {first?.name || '订单 ' + order.id}
          {order.items.length > 1 && ' 等'}
        </b>
        <small>
          {date(order.created_at)} · 共 {quantity} 件
        </small>
      </span>
      <span className="member-recent-amount">
        <b>{status}</b>
        <small>
          {orderAmountLabel(order.status)} {money(order.total)}
        </small>
      </span>
      <Icon name="next" size={17} />
    </a>
  )
}

function OrderOverview() {
  const { api } = useStore()
  const list = useData<Order[]>(api, '/orders')
  const orders = Array.isArray(list.data) ? list.data : undefined
  return (
    <section className="panel member-orders">
      <div className="member-panel-title">
        <h2>我的订单</h2>
        <a href="#/orders" className="text-icon">
          全部订单 <Icon name="next" size={16} />
        </a>
      </div>
      {orders ? (
        <>
          <nav aria-label="按订单状态查看" className="member-states">
            {shortcuts.map(([key, title, icon]) => {
              const count = orders.filter((o) => matchesOrder(o, key)).length
              return (
                <a
                  href={'#/orders?status=' + key}
                  key={key}
                  aria-label={title + '，' + count + ' 笔'}
                >
                  <span>
                    <Icon name={icon} size={25} />
                    {count > 0 && <b>{count}</b>}
                  </span>
                  {title}
                </a>
              )
            })}
          </nav>
          {orders.length ? (
            <>
              <h3>最近订单</h3>
              {orders.slice(0, 3).map((order) => (
                <RecentOrder key={order.id} order={order} />
              ))}
            </>
          ) : (
            <div className="member-no-orders">
              <Icon name="pack" size={32} />
              <p>还没有订单</p>
              <a className="btn dark" href="#/browse">
                去挑选装备 <Icon name="right" size={18} />
              </a>
            </div>
          )}
        </>
      ) : (
        <State
          variant="table"
          label="正在读取订单…"
          error={list.error || (list.data ? '订单暂时不可用' : '')}
          retry={list.reload}
        />
      )}
    </section>
  )
}

function ticketSummary(rows: Ticket[] | undefined) {
  if (!Array.isArray(rows)) return '查看咨询与售后进度'
  if (!rows.length) return '暂无工单'
  const active = rows.filter((t) => !t.confirmed && t.status !== 'resolved')
  const waiting = active.filter((t) => t.status === 'waiting').length
  if (waiting) return waiting + ' 条等待你回复'
  return active.length ? active.length + ' 条正在处理中' : '查看历史工单'
}

function TicketShortcut() {
  const { api } = useStore()
  const tickets = useData<Ticket[]>(api, '/guide/tickets')
  const note = tickets.loading ? '正在读取工单…' : ticketSummary(tickets.data)
  return (
    <a className="member-tool" href="#/tickets">
      <Icon name="book" />
      <span className="member-copy">
        <b>我的工单</b>
        <small>{note}</small>
      </span>
      <Icon name="next" size={17} />
    </a>
  )
}

export function Account() {
  const { api, shop, user, cart, signOut, openGuide } = useStore()
  const [editPreferences, setEditPreferences] = useState(false)
  const service = useMemo(() => guideClient(api, user?.id), [api, user?.id])
  const quantity = cart.reduce((sum, row) => sum + row.quantity, 0)
  return (
    <section className="wrap page member-page">
      <header className="member-profile">
        <div className="member-avatar" aria-hidden="true">
          <Icon name="user" size={34} />
        </div>
        <div className="member-identity">
          <span>我的账户</span>
          <h1>{user?.username}</h1>
          <p>
            <Icon name="bag" size={15} />
            {shop?.name || '当前店铺的顾客账号'}
          </p>
        </div>
        <button type="button" onClick={signOut}>
          退出登录
        </button>
      </header>
      <div className="member-content">
        <OrderOverview />
        <section className="panel member-tools">
          <h2>常用服务</h2>
          <a className="member-tool" href="#/bag">
            <Icon name="bag" />
            <span className="member-copy">
              <b>购物车</b>
              <small>{quantity ? '已加入 ' + quantity + ' 件装备' : '查看已选装备'}</small>
            </span>
            <Icon name="next" size={17} />
          </a>
          <TicketShortcut />
          <button className="member-tool" type="button" onClick={() => setEditPreferences(true)}>
            <Icon name="compass" />
            <span className="member-copy">
              <b>选购偏好</b>
              <small>为本店客服设置预算与喜好</small>
            </span>
            <Icon name="next" size={17} />
          </button>
          <button className="member-tool" type="button" onClick={openGuide}>
            <Icon name="support" />
            <span className="member-copy">
              <b>智能客服</b>
              <small>咨询装备、订单或售后</small>
            </span>
            <Icon name="next" size={17} />
          </button>
        </section>
      </div>
      {editPreferences && (
        <Suspense fallback={<p role="status">正在打开选购偏好…</p>}>
          <Preferences service={service} close={() => setEditPreferences(false)} />
        </Suspense>
      )}
    </section>
  )
}
