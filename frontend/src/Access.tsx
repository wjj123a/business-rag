import { Appearance } from './Appearance'
import { useEffect, useState } from 'react'
import { Alert, App, Button, Form, Input } from 'antd'
import { ArrowLeftOutlined, LockOutlined, UserOutlined } from '@ant-design/icons'
import { api, messageOf, publicAsset, saveToken, type User } from './api'

type Credentials = { username: string; password: string; confirm?: string }
const registering = () => location.hash === '#/register'

export default function Access({ enter, reason }: { enter: (user: User) => void; reason: string }) {
  const { message } = App.useApp()
  const [register, setRegister] = useState(registering)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(reason)
  const action = register ? 'register' : 'login'
  const title = register ? '注册商知账号' : '登录工作台'

  useEffect(() => {
    const change = () => {
      setRegister(registering())
      setError('')
    }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  useEffect(() => {
    document.title = title + ' · 商知'
  }, [title])

  async function submit({ username, password }: Credentials) {
    if (pending) return
    setPending(true)
    setError('')
    try {
      const result = await api<{ token: string; user: User }>(action, 'POST', {
        username: username.trim(),
        password,
      })
      saveToken(result.token)
      if (register) {
        history.replaceState(null, '', '#/chat')
        message.success('店铺已创建。到「商品与库存」查看商城，或到「知识库管理」查看示例文档。', 5)
      }
      enter(result.user)
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setPending(false)
    }
  }

  const brand = (
    <>
      <img src={publicAsset('mark.svg')} alt="" />
      商知 <small>商家工作台</small>
    </>
  )
  return (
    <main className="entry">
      <div className="entry-settings">
        <Appearance />
      </div>
      <div className="login-card">
        <section className="brand-panel">
          <div className="brand">{brand}</div>
          <div className="cover-copy">
            <h1>店铺里的事，问商知。</h1>
            <p>查商品、读报表、跟进每一笔订单。</p>
          </div>
          <img className="cover-graphic" src={publicAsset('valley.svg')} alt="" />
        </section>
        <section className={register ? 'login-panel register-panel' : 'login-panel'}>
          <div className="mobile-brand brand">{brand}</div>
          <h2>{title}</h2>
          <p>
            {register
              ? '注册会创建一家新店，包含示例商品和 5 份示例文档。同名顾客在其他店铺购买的订单不会转入新店。'
              : '请使用订单所属店铺的商家账号登录。顾客可在商城的「我的订单」查看购买记录。'}
          </p>
          <Form<Credentials>
            key={action}
            layout="vertical"
            size="large"
            onFinish={submit}
            requiredMark={false}
            disabled={pending}
          >
            <Form.Item
              label="用户名"
              name="username"
              rules={[
                { required: true, whitespace: true, message: '请输入用户名' },
                ...(register
                  ? [
                      {
                        transform: (value?: string) => value?.trim(),
                        pattern: /^[\p{L}\p{N}\p{M}_.@-]{1,80}$/u,
                        message: '用户名限 1 至 80 个字符，可用中文、字母、数字和 _ . @ -',
                      },
                    ]
                  : []),
              ]}
            >
              <Input prefix={<UserOutlined />} autoComplete="username" placeholder="输入用户名" />
            </Form.Item>
            <Form.Item
              label="密码"
              name="password"
              rules={[
                { required: true, message: '请输入密码' },
                ...(register
                  ? [{ min: 12, max: 256, message: '密码长度为 12 至 256 个字符' }]
                  : []),
              ]}
            >
              <Input.Password
                prefix={<LockOutlined />}
                autoComplete={register ? 'new-password' : 'current-password'}
                placeholder={register ? '设置密码，至少 12 个字符' : '输入密码'}
              />
            </Form.Item>
            {register && (
              <Form.Item
                label="确认密码"
                name="confirm"
                dependencies={['password']}
                rules={[
                  { required: true, message: '请再次输入密码' },
                  ({ getFieldValue }) => ({
                    validator(_, value) {
                      return !value || value === getFieldValue('password')
                        ? Promise.resolve()
                        : Promise.reject(new Error('两次输入的密码不一致'))
                    },
                  }),
                ]}
              >
                <Input.Password
                  prefix={<LockOutlined />}
                  autoComplete="new-password"
                  placeholder="再次输入密码"
                />
              </Form.Item>
            )}
            {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 20 }} />}
            <Button type="primary" htmlType="submit" block loading={pending}>
              {register ? '注册并进入工作台' : '登录'}
            </Button>
          </Form>
          <div className="access-switch">
            {register ? '已有账号？' : '还没有账号？'}
            <a
              href={pending ? undefined : register ? '#/chat' : '#/register'}
              aria-disabled={pending}
            >
              {register ? '返回登录' : '立即注册'}
            </a>
            <div>
              <a href="/" aria-label="返回商城">
                <ArrowLeftOutlined /> 返回商城
              </a>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}
