// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/"}
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/react'
import Store from '../src/store/Store'
import { client, type CartLine } from '../src/store/shop'
import { mediaURL, readReply, type Turn, type GuideAction } from '../src/store/guideApi'

const product = {
  id: 'pack',
  code: 'A1001',
  name: '轻行双肩包',
  active: true,
  category: '户外背包',
  image: '/store-media/01.webp',
  description: '通勤',
  variants: [
    { id: 'green', label: '苔绿', sku: 'A1001-01', price: 25900, stock: 4 },
    { id: 'black', label: '岩黑', sku: 'A1001-02', price: 25900, stock: 3 },
  ],
}
const turn: Turn = {
  id: 'a1',
  question: '适合通勤吗',
  answer: '**适合通勤** [1]',
  created_at: '2026-12-05T02:00:00Z',
  mode: 'model',
  sources: [{ ordinal: 1, title: '公开指南', text: '18 升通勤包' }],
  products: [product],
  media: [
    {
      id: 'video',
      kind: 'video',
      caption: '背负讲解',
      url: '/api/store/main/media/video',
      product_id: 'pack',
    },
  ],
  comparison: { columns: ['项目', '轻行'], rows: [['容量', '18 L']] },
}
let rows: Turn[]
let answer: Turn
let preference: string
let lostDecision: boolean
let cart: CartLine[]
let interrupted: boolean
let calls: { path: string; headers: Headers; body: any }[]
beforeEach(() => {
  history.replaceState(null, '', '/')
  rows = []
  answer = turn
  preference = ''
  lostDecision = false
  cart = []
  calls = []
  interrupted = false
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options: RequestInit) => {
      const path = url.replace(/^\/api\/store\/[^/]+/, '')
      const body = options.body ? JSON.parse(options.body as string) : null
      calls.push({ path, headers: new Headers(options.headers), body })
      if (path === '') return Response.json({ name: '星禾户外', code: 'main', id: 'shop' })
      if (path === '/me') return Response.json({ id: 'buyer', username: '顾客' })
      if (path === '/cart') return Response.json(cart)
      if (path === '/cart/black') {
        cart = [{ product, quantity: body.quantity, variant_id: 'black' }]
        return Response.json(cart)
      }
      if (path === '/products/pack') return Response.json(product)
      if (path === '/products') return Response.json([product])
      if (path === '/guide/sessions')
        return Response.json(
          rows.length ? [{ id: 's1', title: '选包', updated_at: turn.created_at }] : [],
        )
      if (path === '/guide/sessions/s1') return Response.json(rows)
      if (path === '/guide/memory') {
        if (options.method === 'PUT') preference = body.preference
        return Response.json({ preference, expires_at: preference ? '2030-01-01T00:00:00Z' : null })
      }
      if (path === '/guide/actions/a') {
        const accepted = body.decision === 'confirm'
        const action: GuideAction = {
          ...rows[0].action!,
          status: accepted ? 'confirmed' : 'dismissed',
          result: accepted ? '已添加一件岩黑背包' : '已放弃，没有执行。',
        }
        if (accepted) cart = [{ product, quantity: 1, variant_id: 'black' }]
        rows = [{ ...rows[0], action }]
        if (lostDecision) throw new Error('response lost')
        return Response.json(action)
      }
      if (path === '/guide/ask') {
        const events: unknown[] = [
          { type: 'start', session_id: 's1' },
          { type: 'delta', text: '临时回复' },
        ]
        if (!interrupted) {
          rows = [answer]
          events.push({ type: 'done', turn: answer })
        }
        return new Response(events.map((x) => JSON.stringify(x)).join('\n'))
      }
      return Response.json({ detail: 'unexpected ' + url }, { status: 404 })
    }),
  )
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})
async function ask() {
  fireEvent.change(await screen.findByLabelText('咨询问题'), { target: { value: turn.question } })
  await waitFor(() =>
    expect((screen.getByLabelText('发送问题') as HTMLButtonElement).disabled).toBe(false),
  )
  fireEvent.click(screen.getByLabelText('发送问题'))
}
it('carries the current product, replaces drafts, expands evidence and keeps guest history across views', async () => {
  history.replaceState(null, '', '/#/p/pack')
  render(<Store />)
  fireEvent.click(await screen.findByText('了解这款装备'))
  await ask()
  await screen.findByText('适合通勤')
  const call = calls.find((c) => c.path === '/guide/ask')!
  expect(call.body.product_id).toBe('pack')
  expect(call.headers.has('authorization')).toBe(false)
  expect(call.headers.get('x-guest-id')).toMatch(/^[0-9a-f-]{36}$/)
  expect(screen.queryByText('临时回复')).toBeNull()
  const drawer = within(screen.getByRole('dialog'))
  expect(drawer.getByText('18 L')).toBeTruthy()
  expect(drawer.getByLabelText('背负讲解').getAttribute('src')).toBe('/api/store/main/media/video')
  fireEvent.click(drawer.getByLabelText('查看依据 1'))
  expect(drawer.getByText('18 升通勤包').closest('details')?.open).toBe(true)
  fireEvent.click(drawer.getByLabelText('展开独立客服页'))
  await waitFor(() => expect(location.pathname).toBe('/chat'))
  expect(location.search).toBe('?product=pack')
  expect(await screen.findByText('适合通勤')).toBeTruthy()
  expect(
    calls
      .filter((c) => c.path.startsWith('/guide/'))
      .every((c) => c.headers.get('x-guest-id') === call.headers.get('x-guest-id')),
  ).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '登录后加购' }))
  await screen.findByLabelText('用户名')
  expect(decodeURIComponent(location.hash)).toContain('#/p/pack?v=green')
})
it('uses customer authorization, updates the selected variant and redacts revoked history', async () => {
  client('main').save('customer')
  history.replaceState(null, '', '/chat')
  const first = render(<Store />)
  await ask()
  fireEvent.change(await screen.findByLabelText('轻行双肩包规格'), { target: { value: 'black' } })
  fireEvent.click(screen.getByRole('button', { name: '加入购物车' }))
  await screen.findByText('查看购物车')
  expect(cart[0].variant_id).toBe('black')
  const call = calls.find((c) => c.path === '/guide/ask')!
  expect(call.headers.get('authorization')).toBe('Bearer customer')
  expect(call.headers.has('x-guest-id')).toBe(false)
  first.unmount()
  rows = [{ ...turn, mode: 'withdrawn' }]
  render(<Store />)
  await screen.findByText(/原资料已失效/)
  expect(screen.queryByText('适合通勤')).toBeNull()
  expect(screen.queryByText('18 升通勤包')).toBeNull()
  expect(screen.queryByLabelText('背负讲解')).toBeNull()
})
it('retries interrupted streams with the same idempotency key and keeps branch routing', async () => {
  history.replaceState(null, '', '/shop/branch#/guide')
  interrupted = true
  render(<Store />)
  await ask()
  const retry = await screen.findByText('重试本次提问')
  interrupted = false
  fireEvent.click(retry)
  await screen.findByText('适合通勤')
  const posted = calls.filter((c) => c.path === '/guide/ask')
  expect(posted).toHaveLength(2)
  expect(posted[1].body).toEqual(posted[0].body)
  expect(location.pathname).toBe('/shop/branch')
  expect(screen.queryByLabelText('背负讲解')).toBeNull()
  fireEvent.click(screen.getByLabelText('开始新对话'))
  await screen.findByText('试着问我')
  fireEvent.click(await screen.findByText('选包'))
  expect(await screen.findByText('适合通勤')).toBeTruthy()
})
it('decodes arbitrary UTF-8 boundaries and rejects external media URLs', async () => {
  const bytes = new TextEncoder().encode(
    [
      JSON.stringify({ type: 'progress', text: '核验订单' }),
      JSON.stringify({ type: 'delta', text: '户外' }),
      JSON.stringify({ type: 'done', turn }),
    ].join('\r\n'),
  )
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const b of bytes) c.enqueue(Uint8Array.of(b))
      c.close()
    },
  })
  const delta = vi.fn()
  const progress = vi.fn()
  expect(await readReply(stream, vi.fn(), delta, progress)).toEqual(turn)
  expect(progress).toHaveBeenCalledWith('核验订单')
  expect(delta).toHaveBeenCalledWith('户外')
  expect(mediaURL('https://foreign.example/photo.png', 'main')).toBe('')
  expect(mediaURL('/api/store/other/media/item', 'main')).toBe('')
  expect(mediaURL('/store-media/01.webp', 'main')).toBe('/store-media/01.webp')
})

function propose() {
  client('main').save('buyer-token')
  answer = {
    ...turn,
    mode: 'agent',
    answer: '请核对商品',
    products: [],
    sources: [],
    media: [],
    comparison: null,
    trace: {
      id: 'run1',
      status: 'confirm',
      total_ms: 1220,
      usage: { total_tokens: 23 },
      steps: [{ name: '核验库存', status: 'ok', ms: 14, detail: '已核对可售规格', round: 1 }],
    },
    action: {
      id: 'a',
      title: '加入购物车',
      summary: '岩黑背包，1 件，259 元',
      target: 'cart',
      status: 'pending',
      remaining_seconds: 300,
      expires_at: '2030-01-01T00:00:00Z',
      result: '',
    },
  }
}
it('requires explicit confirmation, shows a safe trace, resyncs the storefront and prevents repeat clicks', async () => {
  propose()
  render(<Store />)
  fireEvent.click(await screen.findByLabelText('打开智能客服'))
  await ask()
  const confirm = await screen.findByText('确认执行')
  expect(screen.getByText('岩黑背包，1 件，259 元')).toBeTruthy()
  fireEvent.click(screen.getByText('查看处理过程'))
  expect(screen.getByText('已核对可售规格').closest('details')?.open).toBe(true)
  expect(screen.queryByText(/Token 用量/)).toBeNull()
  expect(calls.filter((c) => c.path.includes('/actions/'))).toHaveLength(0)
  fireEvent.click(confirm)
  fireEvent.click(confirm)
  expect(await screen.findByText('已添加一件岩黑背包')).toBeTruthy()
  expect(screen.queryByText('确认执行')).toBeNull()
  const posted = calls.filter((c) => c.path.includes('/actions/'))
  expect(posted).toHaveLength(1)
  expect(posted[0].body).toEqual({ decision: 'confirm' })
  expect(posted[0].headers.get('authorization')).toBe('Bearer buyer-token')
  expect(await screen.findByLabelText('购物车，1 件')).toBeTruthy()
})
it('resolves a lost confirmation response through history without posting again', async () => {
  propose()
  lostDecision = true
  history.replaceState(null, '', '/chat')
  render(<Store />)
  await ask()
  fireEvent.click(await screen.findByText('确认执行'))
  fireEvent.click(await screen.findByText('刷新操作状态'))
  await screen.findByText('已添加一件岩黑背包')
  expect(calls.filter((c) => c.path.includes('/actions/'))).toHaveLength(1)
  expect(screen.queryByText('确认执行')).toBeNull()
})
it('dismisses a proposed change and never re-enables expired or handled history', async () => {
  propose()
  history.replaceState(null, '', '/chat')
  const view = render(<Store />)
  await ask()
  fireEvent.click(await screen.findByText('放弃操作'))
  await screen.findByText('已放弃，没有执行。')
  expect(calls.find((c) => c.path.includes('/actions/'))?.body).toEqual({ decision: 'dismiss' })
  expect(cart).toEqual([])
  view.unmount()
  rows.push({ ...answer, id: 'a2', action: { ...answer.action!, id: 'b', status: 'expired' } })
  render(<Store />)
  await screen.findByText('已过期')
  expect(screen.queryByText('确认执行')).toBeNull()
})
it('keeps preferences opt-in and allows the customer to remove them', async () => {
  client('main').save('buyer-token')
  history.replaceState(null, '', '/chat')
  render(<Store />)
  fireEvent.click(await screen.findByText('选购偏好'))
  fireEvent.change(await screen.findByLabelText('预算、用途或喜欢的款式'), {
    target: { value: '喜欢轻量背包' },
  })
  fireEvent.click(screen.getByText('保存偏好'))
  await screen.findByText('已保存选购偏好。')
  expect(preference).toBe('喜欢轻量背包')
  fireEvent.click(screen.getByText('删除偏好'))
  fireEvent.click(screen.getByText('确认删除'))
  await screen.findByText(/已删除选购偏好/)
  expect(preference).toBe('')
})
it('does not show customer actions or memory management to a visitor', async () => {
  propose()
  client('main').save()
  answer = { ...answer, trace: { ...answer.trace!, status: 'login' }, answer: '请先登录商城' }
  history.replaceState(null, '', '/shop/branch#/guide')
  render(<Store />)
  await ask()
  fireEvent.click(await screen.findByText('登录顾客账号后重新提问'))
  expect(screen.queryByText('确认执行')).toBeNull()
  expect(screen.queryByText('选购偏好')).toBeNull()
  await screen.findByLabelText('用户名')
  expect(decodeURIComponent(location.hash)).toContain('#/guide')
  expect(calls.some((c) => c.path.includes('/memory') || c.path.includes('/actions/'))).toBe(false)
})

it('previews a handoff only after the customer writes a message and fetches the merchant reply on refresh', async () => {
  propose()
  answer = {
    ...answer,
    action: { ...answer.action!, title: '提交人工留言', target: null, summary: '请核对岩黑款' },
  }
  history.replaceState(null, '', '/chat')
  render(<Store />)
  fireEvent.click(await screen.findByText('人工留言'))
  const send = screen.getByLabelText('预览留言') as HTMLButtonElement
  expect(send.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('咨询问题'), { target: { value: '请核对岩黑款' } })
  fireEvent.click(send)
  await screen.findByText('提交人工留言')
  expect(calls.find((c) => c.path === '/guide/ask')?.body.question).toBe('转人工 · 请核对岩黑款')
  expect(calls.some((c) => c.path.includes('/actions/'))).toBe(false)
  fireEvent.click(screen.getByText('确认执行'))
  const refresh = await screen.findByText('刷新商家回复')
  rows = [
    {
      ...answer,
      action: { ...answer.action!, status: 'confirmed', result: '商家回复 · 岩黑款可选' },
    },
  ]
  fireEvent.click(refresh)
  await screen.findByText('商家回复 · 岩黑款可选')
  expect(screen.queryByText('确认执行')).toBeNull()
})
