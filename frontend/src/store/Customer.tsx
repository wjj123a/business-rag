import { useState } from 'react'
import { errorText, type User } from './shop'
import { useStore } from './session'
import { Heading, Icon } from './ui'

export function Auth({ register, next }: { register: boolean; next: string }) {
  const { api, signIn, notify } = useStore()
  const [name, setName] = useState(''),
    [password, setPassword] = useState(''),
    [confirm, setConfirm] = useState('')
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  return (
    <section className="wrap auth-page">
      <div className="member-landscape">
        <span className="overline">
          <Icon name="compass" size={18} /> XINGHE OUTDOORS
        </span>
        <strong>下一程，去山野</strong>
        <p>把喜欢的装备加入购物车，随时查看订单和售后进度。</p>
      </div>
      <div className="auth-card">
        <span className="overline">XINGHE MEMBERS</span>
        <h1>{register ? '注册顾客账号' : '顾客登录'}</h1>
        <p className="muted">
          账号仅用于当前店铺。商家请前往{' '}
          <a className="link" href="/admin">
            商家后台
          </a>
          。
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (busy) return
            if (!/^[\p{L}\p{N}_.@-]{1,80}$/u.test(name.trim())) {
              setError('用户名限 1 至 80 个字，可用汉字、字母、数字及 . @ _ -')
              return
            }
            if (register && password !== confirm) {
              setError('两次输入的密码不一致')
              return
            }
            setBusy(true)
            setError('')
            try {
              const result = await api.request<{ token: string; user: User }>(
                register ? '/register' : '/login',
                'POST',
                { username: name.trim(), password },
              )
              signIn(result.user, result.token)
              location.replace(next)
              notify(register ? '注册成功，已登录' : '已登录')
            } catch (e) {
              setError(errorText(e))
            } finally {
              setBusy(false)
            }
          }}
        >
          <label className="field">
            用户名
            <input
              required
              maxLength={80}
              autoComplete="username"
              placeholder="输入顾客用户名"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            密码
            <input
              required
              minLength={register ? 8 : 1}
              maxLength={128}
              autoComplete={register ? 'new-password' : 'current-password'}
              type="password"
              placeholder={register ? '设置 8 至 128 位密码' : '输入密码'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {register && (
            <label className="field">
              确认密码
              <input
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                type="password"
                placeholder="再次输入密码"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          <button className="btn dark full" disabled={busy}>
            {busy ? '请稍候…' : register ? '注册并登录' : '登录'}
          </button>
        </form>
        <p>
          {register ? '已有账号？' : '还没有顾客账号？'}{' '}
          <a
            className="link"
            href={'#/' + (register ? 'signin' : 'signup') + '?next=' + encodeURIComponent(next)}
          >
            {register ? '返回登录' : '立即注册'}
          </a>
        </p>
      </div>
    </section>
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
