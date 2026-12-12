// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/rag/#/register"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { App } from 'antd'
import Access from '../src/Access'
import { token } from '../src/api'
import { navigate } from '../src/navigation'

beforeEach(() => {
  history.replaceState(null, '', '#/register')
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  const readStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (el: Element) => readStyle(el))
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

function fill(placeholder: string, value: string) {
  fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } })
}

it('links login and registration, clears secrets and keeps short legacy login passwords valid', async () => {
  const enter = vi.fn()
  const fetch = vi.fn(async () => Response.json({ token: 'old', user: { username: 'old' } }))
  vi.stubGlobal('fetch', fetch)
  render(
    <App>
      <Access enter={enter} reason="" />
    </App>,
  )
  expect(screen.getByText(/5 份示例文档/)).toBeTruthy()
  fill('输入用户名', '用户名')
  fill('设置密码，至少 12 个字符', 'sample-password')
  fireEvent.click(screen.getByText('返回登录'))
  await screen.findByText('登录工作台')
  expect((screen.getByPlaceholderText('输入密码') as HTMLInputElement).value).toBe('')
  fireEvent.click(screen.getByText('立即注册'))
  await screen.findByText('注册商知账号')
  expect((screen.getByPlaceholderText('输入用户名') as HTMLInputElement).value).toBe('')
  fireEvent.click(screen.getByText('返回登录'))
  await screen.findByText('登录工作台')
  fill('输入用户名', 'old')
  fill('输入密码', 'short')
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => expect(enter).toHaveBeenCalledWith({ username: 'old' }))
  expect(token()).toBe('old')
}, 20000)

it('validates registration, handles duplicate names and signs in without sending password confirmation or role', async () => {
  const enter = vi.fn()
  const user = { id: 'new', username: '商知_test', is_admin: true }
  const requests: { url: string; method: string | undefined; body: unknown }[] = []
  vi.stubGlobal('fetch', async (url: URL, options: RequestInit) => {
    requests.push({
      url: url.pathname,
      method: options.method,
      body: JSON.parse(options.body as string),
    })
    return requests.length === 1
      ? Response.json({ detail: '该用户名已被使用' }, { status: 409 })
      : Response.json({ user, token: 'registered' }, { status: 201 })
  })
  render(
    <App>
      <Access enter={enter} reason="" />
    </App>,
  )
  const submit = () => fireEvent.click(screen.getByText('注册并进入工作台'))
  fill('输入用户名', 'invalid username')
  fill('设置密码，至少 12 个字符', 'short')
  fill('再次输入密码', 'different')
  submit()
  // Each Ant Design field publishes its validation result asynchronously.
  await waitFor(
    () => {
      expect(screen.getByText('两次输入的密码不一致')).toBeTruthy()
      expect(screen.getByText(/用户名限 1/)).toBeTruthy()
      expect(screen.getByText('密码长度为 12 至 256 个字符')).toBeTruthy()
    },
    { timeout: 4000 },
  )
  expect(requests).toHaveLength(0)
  fill('输入用户名', 'taken')
  fill('设置密码，至少 12 个字符', 'sample-password')
  fill('再次输入密码', 'sample-password')
  submit()
  await screen.findByText('该用户名已被使用')
  expect(enter).not.toHaveBeenCalled()
  expect(token()).toBeNull()
  fill('输入用户名', ' 商知_test ')
  submit()
  await waitFor(() => expect(enter).toHaveBeenCalledWith(user))
  expect(requests[1]).toEqual({
    url: '/rag/api/register',
    method: 'POST',
    body: { username: '商知_test', password: 'sample-password' },
  })
  expect(token()).toBe('registered')
  expect(location.hash).toBe('#/overview')
}, 20000)

it('ignores a late merchant login response after navigating to registration', async () => {
  const enter = vi.fn()
  let resolve!: (response: Response) => void
  const reply = new Promise<Response>((done) => {
    resolve = done
  })
  const fetch = vi.fn(() => reply)
  vi.stubGlobal('fetch', fetch)
  history.replaceState(null, '', '#/orders')
  render(
    <App>
      <Access enter={enter} reason="" />
    </App>,
  )
  fill('输入用户名', 'test-shop')
  fill('输入密码', 'test-only')
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1), { timeout: 4000 })
  act(() => navigate('#/register'))
  await act(async () => resolve(Response.json({ token: 'stale', user: { username: 'test-shop' } })))
  expect(screen.getByText('注册商知账号')).toBeTruthy()
  expect(enter).not.toHaveBeenCalled()
  expect(token()).toBeNull()
}, 20000)
