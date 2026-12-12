// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/shop/sample"}
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Selection } from '../src/store/Detail'
import { client, type Product } from '../src/store/shop'
import { Context, type Session } from '../src/store/session'

const product: Product = {
  id: 'pack',
  name: '星禾双肩包',
  code: 'A1001',
  image: '/store-media/01.webp',
  active: true,
  description: '可轻松收纳水壶。',
  category: '户外背包',
  variants: [
    { id: 'green', sku: 'A1001-01', stock: 5, label: '苔绿', price: 25900 },
    { id: 'black', sku: 'A1001-02', stock: 2, label: '岩黑', price: 26900 },
    { id: 'red', sku: 'A1001-03', stock: 0, label: '砖红', price: 26900 },
  ],
  media: [
    {
      id: 'image',
      product_id: 'pack',
      kind: 'image',
      caption: '尺寸图',
      url: '/api/store/sample/media/image',
    },
    {
      id: 'video',
      product_id: 'pack',
      kind: 'video',
      caption: '背包讲解',
      url: '/api/store/sample/media/video',
    },
    {
      id: 'duplicate',
      product_id: 'pack',
      kind: 'image',
      caption: '重复',
      url: '/api/store/sample/media/image',
    },
    {
      id: 'other',
      product_id: 'other',
      kind: 'image',
      caption: '不同商品',
      url: '/api/store/sample/media/other',
    },
    {
      id: 'bad',
      product_id: 'pack',
      kind: 'video',
      caption: '其他店铺',
      url: '/api/store/main/media/bad',
    },
    {
      id: 'external',
      product_id: 'pack',
      kind: 'image',
      caption: '外链',
      url: 'https://example.invalid/external.webp',
    },
  ],
}

function session(): Session {
  return {
    api: client('sample'),
    user: { username: '买家', id: 'buyer' },
    cart: [],
    busy: false,
    change: vi.fn(async () => {}),
    checkout: vi.fn(),
    refresh: vi.fn(),
    refreshCommerce: vi.fn(),
    openGuide: vi.fn(),
    openOrderGuide: vi.fn(),
    openLogin: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    notify: vi.fn(),
  }
}
function select(value: Session, query = '', quickClose?: () => void, item = product) {
  return render(
    <Context.Provider value={value}>
      <Selection product={item} args={new URLSearchParams(query)} quickClose={quickClose} />
    </Context.Provider>,
  )
}
afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

it('uses the selected shop and product, deduplicates gallery items and mounts video on demand', () => {
  select(session())
  const gallery = within(screen.getByRole('group', { name: '商品图集与视频' }))
  expect(gallery.getAllByRole('button')).toHaveLength(3)
  expect(document.querySelector('video')).toBeNull()
  fireEvent.click(gallery.getByRole('button', { name: '图片，尺寸图' }))
  expect(screen.getByAltText('尺寸图').getAttribute('src')).toBe('/api/store/sample/media/image')
  fireEvent.click(gallery.getByRole('button', { name: '视频，背包讲解' }))
  const video = screen.getByLabelText('背包讲解') as HTMLVideoElement
  expect(video.getAttribute('src')).toBe('/api/store/sample/media/video')
  expect(video.controls).toBe(true)
  expect(video.autoplay).toBe(false)
  fireEvent.error(video)
  expect(screen.getByText('部分素材暂时无法加载')).toBeTruthy()
  expect(screen.getByAltText(product.name)).toBeTruthy()
  expect(document.querySelector('video')).toBeNull()
})

it('handles an unavailable main image without losing access to selection', () => {
  select(session(), '', undefined, { ...product, media: [] })
  fireEvent.error(screen.getByAltText(product.name))
  expect(screen.getByText('暂无商品图片')).toBeTruthy()
  expect(screen.queryByLabelText('商品图集与视频')).toBeNull()
  expect(screen.getByText('立即购买')).toBeTruthy()
})

it('reflects selected pricing, stock limits and SKU, without offering stale quantities', () => {
  const value = session()
  select(value, 'v=black&n=39')
  expect(screen.getByText('A1001-02')).toBeTruthy()
  expect(screen.getByLabelText('购买数量').textContent).toBe('2')
  expect(screen.getByText('¥538')).toBeTruthy()
  expect((screen.getByLabelText('增加数量') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('砖红 · 售罄'))
  expect((screen.getByText('加入购物车') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('苔绿'))
  expect(screen.getByLabelText('购买数量').textContent).toBe('1')
  expect(screen.getByText('¥259')).toBeTruthy()
  expect(screen.getByText('A1001-01')).toBeTruthy()
  fireEvent.click(screen.getByText('立即购买'))
  expect(value.checkout).toHaveBeenCalledWith([{ variant_id: 'green', quantity: 1 }], false)
})

it('keeps the quick preview lightweight, preserves choices at login and never submits for guests', () => {
  const value = session()
  value.user = null
  select(value, '', vi.fn())
  expect(screen.queryByLabelText('商品图集与视频')).toBeNull()
  fireEvent.click(screen.getByText('岩黑'))
  fireEvent.click(screen.getByLabelText('增加数量'))
  const target = '#/p/pack?v=black&n=2'
  expect(screen.getByText('查看完整详情').getAttribute('href')).toBe(target)
  fireEvent.click(screen.getByText('加入购物车'))
  expect(value.openLogin).toHaveBeenCalledWith(target)
  expect(value.change).not.toHaveBeenCalled()
  expect(value.checkout).not.toHaveBeenCalled()
})

it('prevents duplicate adds and preserves choices when retrying after a network error', async () => {
  const value = session()
  const close = vi.fn()
  value.cart = [{ product, variant_id: 'green', quantity: 1 }]
  let reject!: (e: Error) => void
  value.change = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<void>((_, fail) => {
          reject = fail
        }),
    )
    .mockResolvedValue(undefined)
  select(value, 'n=2', close)
  const add = screen.getByText('加入购物车')
  fireEvent.click(add)
  fireEvent.click(add)
  expect(value.change).toHaveBeenCalledTimes(1)
  expect(value.change).toHaveBeenCalledWith('green', 3)
  reject(new Error('网络故障'))
  await screen.findByText('网络故障')
  expect(close).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('加入购物车'))
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  expect(value.change).toHaveBeenLastCalledWith('green', 3)
})

it('checks combined cart quantity before requesting an update', () => {
  const value = session()
  value.cart = [{ product, variant_id: 'black', quantity: 2 }]
  select(value, 'v=black')
  fireEvent.click(screen.getByText('加入购物车'))
  expect(screen.getByRole('alert').textContent).toContain('超过可购数量')
  expect(value.change).not.toHaveBeenCalled()
})

it('requires an explicit selection when a bookmarked variant is gone', () => {
  const value = session()
  select(value, 'v=missing&n=2')
  expect(screen.getByText('原规格已不可用，请重新确认。')).toBeTruthy()
  fireEvent.click(screen.getByText('立即购买'))
  expect(value.checkout).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('苔绿'))
  fireEvent.click(screen.getByText('立即购买'))
  expect(value.checkout).toHaveBeenCalledWith([{ variant_id: 'green', quantity: 1 }], false)
})

it('blocks both purchase paths if the whole product is out of stock', () => {
  const value = session()
  select(value, '', undefined, {
    ...product,
    variants: product.variants.map((v) => ({ ...v, stock: 0 })),
  })
  fireEvent.click(screen.getByText('暂时售罄'))
  fireEvent.click(screen.getByText('加入购物车'))
  expect(value.change).not.toHaveBeenCalled()
  expect(value.checkout).not.toHaveBeenCalled()
})
