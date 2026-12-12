// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/shop/forest"}
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ActionCard } from '../src/store/GuideControls'
import { Reply } from '../src/store/GuideReply'
import type { GuideAction, GuideOrder, Turn } from '../src/store/guideApi'
import { Context, type Session } from '../src/store/session'
import { client } from '../src/store/shop'

const date = '2026-12-01T08:00:00Z'
const turn: Turn = {
  id: 'a1',
  question: '有哪些选择',
  answer: '推荐以下几款。',
  created_at: date,
  mode: 'model',
  sources: [],
  media: [],
  products: [],
  comparison: null,
}
const order: GuideOrder = {
  tail: '0123ABC9',
  status: 'completed',
  total: 32990,
  created_at: date,
  items: ['手杖', '背包', '地垫'].map((name) => ({
    name,
    label: '苔绿',
    image: '/store-media/01.webp',
    quantity: 1,
  })),
  events: [
    { status: 'shipped', created_at: date },
    { status: 'completed', created_at: '2026-12-03T01:00:00Z' },
  ],
  after_sale: { kind: 'exchange', status: 'approved' },
}
const pending: GuideAction = {
  id: 'a1',
  title: '加入购物车',
  summary: '轻行背包 · 苔绿',
  expires_at: date,
  remaining_seconds: 2,
  status: 'pending',
  result: '',
  target: 'cart',
  review: { kind: 'cart', before: 1, quantity: 2, unit_price: 12990, total: 38970 },
}
function reply(data: Partial<Turn>, session: Partial<Session> = {}) {
  const value: Session = {
    api: client('forest'),
    user: { id: 'u', username: 'buyer' },
    cart: [],
    busy: false,
    refresh: vi.fn(),
    refreshCommerce: vi.fn(),
    change: vi.fn(),
    checkout: vi.fn(),
    openLogin: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    notify: vi.fn(),
    openGuide: vi.fn(),
    openOrderGuide: vi.fn(),
    ...session,
  }
  return (
    <Context.Provider value={value}>
      <Reply turn={{ ...turn, ...data }} />
    </Context.Provider>
  )
}
const button = (name: string) => screen.getByRole('button', { name })
const card = () => ({ disabled: false, saving: false, decide: vi.fn(), refresh: vi.fn() })

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('shows the cart mutation and keeps the server time budget across remounts', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2030-01-01'))
  const callbacks = card()
  const { unmount } = render(<ActionCard action={pending} {...callbacks} />)
  expect(screen.getByText('1 → 3 件')).toBeTruthy()
  expect(screen.getByText('¥389.70')).toBeTruthy()
  expect(screen.getByRole('timer').textContent).toContain('0:02')
  act(() => {
    vi.advanceTimersByTime(1000)
  })
  unmount()
  render(<ActionCard action={pending} {...callbacks} />)
  expect(screen.getByRole('timer').textContent).toContain('0:01')
  act(() => {
    vi.advanceTimersByTime(1000)
  })
  expect(screen.queryByText('确认执行')).toBeNull()
  fireEvent.click(button('刷新操作状态'))
  expect(callbacks.refresh).toHaveBeenCalledOnce()
  expect(callbacks.decide).not.toHaveBeenCalled()
})

it('allows one decision only, reconciles an ambiguous result, then links to the related order', () => {
  const callbacks = card()
  const action: GuideAction = {
    ...pending,
    title: '确认收货',
    summary: '模拟订单',
    target: 'orders',
    remaining_seconds: 60,
    review: { kind: 'order', tail: order.tail, status: 'shipped', total: order.total },
  }
  const { rerender } = render(<ActionCard action={action} {...callbacks} />)
  expect(screen.getByText('待收货')).toBeTruthy()
  expect(screen.getByText('¥329.90')).toBeTruthy()
  fireEvent.click(button('确认执行'))
  fireEvent.click(button('确认执行'))
  fireEvent.click(button('放弃操作'))
  expect(callbacks.decide.mock.calls).toEqual([['confirm']])
  rerender(<ActionCard action={action} {...callbacks} error="连接中断" />)
  expect(screen.getByRole('alert').textContent).toContain('连接中断')
  expect(screen.queryByText('确认执行')).toBeNull()
  fireEvent.click(button('刷新操作状态'))
  expect(callbacks.refresh).toHaveBeenCalledOnce()
  rerender(
    <ActionCard action={{ ...action, status: 'confirmed', result: '已收货' }} {...callbacks} />,
  )
  expect(screen.getByRole('link', { name: '查看我的订单' }).getAttribute('href')).toBe(
    '#/orders?q=0123ABC9',
  )
  expect(screen.queryByText('放弃操作')).toBeNull()
})

it('shows the latest event first and limits order details to a signed-in, available reply', () => {
  const { rerender } = render(reply({ orders: [order] }))
  const result = within(screen.getByRole('region', { name: '订单尾号 0123ABC9' }))
  expect(result.getByText('换货 · 待寄回')).toBeTruthy()
  expect(result.queryByText('地垫')).toBeNull()
  fireEvent.click(result.getByText('展开其余 1 款'))
  expect(result.getByText('地垫')).toBeTruthy()
  const summary = result.getByText('模拟物流与订单动态')
  fireEvent.click(summary)
  expect(summary.parentElement?.querySelector('li')?.textContent).toContain('已完成')
  expect(result.getByRole('link', { name: '查看订单' }).getAttribute('href')).toBe(
    '#/orders?q=0123ABC9',
  )
  rerender(reply({ orders: [order] }, { user: null }))
  expect(screen.queryByText(/0123ABC9/)).toBeNull()
  rerender(reply({ orders: [order], mode: 'withdrawn' }))
  expect(screen.queryByText(/0123ABC9/)).toBeNull()
})

it('retries broken images, zooms locally and hides media from other shops', () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  const asset: Turn['media'][number] = {
    id: 'photo',
    kind: 'image',
    url: '/store-media/01.webp',
    caption: '侧袋细节',
    product_id: 'pack',
  }
  render(
    reply({
      media: [
        asset,
        { ...asset, id: 'other', url: '/api/store/other/media/x', caption: '其他店的图片' },
        {
          ...asset,
          id: 'video',
          kind: 'video',
          url: '/api/store/forest/media/v',
          caption: '背负说明',
        },
      ],
    }),
  )
  expect(screen.queryByText('其他店的图片')).toBeNull()
  expect(screen.getByLabelText('背负说明').hasAttribute('controls')).toBe(true)
  fireEvent.error(screen.getByAltText('侧袋细节'))
  fireEvent.click(button('重试加载'))
  fireEvent.click(button('放大查看侧袋细节'))
  fireEvent.click(button('放大图片'))
  expect(button('缩小图片').getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(button('缩小图片'))
  expect(button('放大图片').getAttribute('aria-pressed')).toBe('false')
})

it('restores focus to the exact citation even when the same source appears twice', () => {
  render(
    reply({
      answer: '轻量 [1]，可折叠 [1]。',
      sources: [{ ordinal: 1, title: '使用指南', text: '规格说明' }],
    }),
  )
  const second = screen.getAllByRole('button', { name: '查看依据 1' })[1]
  fireEvent.click(second)
  expect(document.activeElement?.textContent).toContain('规格说明')
  fireEvent.click(button('回到引用处'))
  expect(document.activeElement).toBe(second)
})

it('filters equal comparison rows while preserving meaningful differences', () => {
  render(
    reply({
      comparison: {
        columns: ['项目', '轻行', '山野'],
        rows: [
          ['材质', '尼龙', '尼龙'],
          ['容量', '18 L', '40 L'],
        ],
      },
    }),
  )
  fireEvent.click(button('只看差异'))
  expect(screen.queryByText('材质')).toBeNull()
  expect(screen.getByText('40 L')).toBeTruthy()
  fireEvent.click(button('只看差异'))
  expect(screen.getByText('材质')).toBeTruthy()
})

it('does not exceed stock when adding an item already in the cart', () => {
  const change = vi.fn()
  const product = {
    id: 'pack',
    code: 'A1',
    name: '背包',
    active: true,
    image: '/store-media/01.webp',
    category: '装备',
    description: '',
    variants: [{ id: 'green', sku: 'A1-1', label: '苔绿', stock: 1, price: 12000 }],
  }
  render(
    reply(
      { products: [product] },
      { change, cart: [{ product, variant_id: 'green', quantity: 1 }] },
    ),
  )
  fireEvent.click(button('加入购物车'))
  expect(screen.getByRole('alert').textContent).toContain('已达到可购数量')
  expect(change).not.toHaveBeenCalled()
})
