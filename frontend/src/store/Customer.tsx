import { useLayoutEffect, useRef, useState } from 'react'
import { Appearance } from '../Appearance'
import { errorText, type User } from './shop'
import { useStore } from './session'
import { Brand, Heading, Icon } from './ui'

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
export function Account() {
  const { user, signOut } = useStore()
  return (
    <section className="wrap page account-page">
      <Heading en="MY ACCOUNT" title="我的账户" />
      <div className="panel account">
        <div className="account-owner">
          <Icon name="user" size={32} />
          <div>
            <h2>{user?.username}</h2>
            <p className="muted">当前店铺的顾客账号</p>
          </div>
        </div>
        <a href="#/orders">
          <Icon name="box" />
          我的订单
          <Icon name="next" size={16} />
        </a>
        <a href="#/tickets">
          <Icon name="support" />
          我的工单
          <Icon name="next" size={16} />
        </a>
        <a href="#/bag">
          <Icon name="bag" />
          购物车
          <Icon name="next" size={16} />
        </a>
        <button className="btn outline" onClick={signOut}>
          退出登录
        </button>
      </div>
    </section>
  )
}
