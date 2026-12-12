// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/shop/branch"}
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, it, expect, vi } from 'vitest'
import Store from '../src/store/Store'
import type { Product } from '../src/store/shop'
import { collection, collectionUrl, readFilters } from '../src/store/curation'
import { rememberCatalog, catalogOrigin, restoreCatalog } from '../src/store/catalogReturn'

const gear = (id: string, description: string, stock: number, price: number): Product => ({
  id,
  name: '背包' + id,
  category: '户外背包',
  code: 'A' + id,
  image: '/store-media/01.webp',
  description,
  active: true,
  variants: [{ id: 'sku' + id, sku: 'A' + id + '-01', label: '苔绿', price, stock }],
})
const products = [
  gear('hut', '通勤和徒步', 0, 9900),
  gear('hill', '山地徒步', 4, 29900),
  gear('road', '自驾露营', 2, 14000),
]
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  history.replaceState(null, '', '/shop/branch')
  vi.unstubAllGlobals()
})

function catalog(products: Product[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/store/branch')
        return Response.json({ id: 's', code: 'branch', name: '本地测试店' })
      if (url === '/api/store/branch/products') return Response.json(products)
      throw Error('unexpected endpoint')
    }),
  )
  render(<Store />)
}

it('uses live products for each scene, prioritizes stock and respects an explicit sort', () => {
  const run = (query: string) =>
    collection(
      [
        ...products,
        { ...products[1], id: 'hidden', active: false },
        { ...products[1], id: 'none', variants: [] },
      ],
      readFilters(new URLSearchParams(query)),
    ).map((p) => p.id)
  expect(run('scene=hike')).toEqual(['hill', 'hut'])
  expect(run('scene=city')).toEqual(['hut'])
  expect(run('scene=camp')).toEqual(['road'])
  expect(run('scene=travel')).toEqual(['road'])
  expect(run('scene=hike&sort=asc')).toEqual(['hut', 'hill'])
  expect(run('scene=hike&stock=1')).toEqual(['hill'])
  expect(run('scene=hike&q=Ahill-01&category=户外背包')).toEqual(['hill'])
  expect(run('scene=hike&q=露营')).toEqual([])
})

it('round trips compound filters and reserved search characters in shop-local links', () => {
  const params = {
    scene: 'city',
    q: '双肩 ?#+&/ A',
    sort: 'desc',
    category: '户外背包',
    inStock: true,
  }
  const link = collectionUrl(params)
  expect(link.startsWith('#/browse?')).toBe(true)
  expect(readFilters(new URLSearchParams(link.split('?')[1]))).toEqual(params)
  expect(collectionUrl()).toBe('#/browse')
})

it('shows a curated home shelf with links to scenes and the full shop catalog', async () => {
  catalog(Array.from({ length: 30 }, (_, n) => gear(String(n), '通勤', 2, 15000)))
  await screen.findByText('浏览全部 30 款装备')
  expect(screen.getAllByLabelText(/^查看背包/)).toHaveLength(12)
  fireEvent.click(screen.getByRole('link', { name: '城市通勤' }))
  await screen.findByText('共 30 款')
  expect(location.pathname + location.hash).toBe('/shop/branch#/browse?scene=city')
  expect(screen.getAllByLabelText(/^查看背包/)).toHaveLength(30)
  expect(screen.queryByText('精选装备')).toBeNull()
})

it('keeps filters while searching, supports empty results and resets to the full list', async () => {
  history.replaceState(null, '', '#/browse?scene=hike&sort=asc')
  catalog(products)
  await screen.findByText('共 2 款')
  expect(screen.getByText('暂时售罄')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('仅看有货'))
  await screen.findByText('共 1 款')
  fireEvent.change(screen.getByLabelText('搜索商品'), { target: { value: '自驾' } })
  fireEvent.submit(screen.getByRole('search'))
  await screen.findByText('没有找到符合条件的装备')
  expect(location.hash).toContain('scene=hike&stock=1')
  fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
  await screen.findByText('共 1 款')
  fireEvent.click(screen.getByRole('link', { name: '重置筛选' }))
  await screen.findByText('共 3 款')
  expect(location.hash).toBe('#/browse')
})

it('only restores the matching product origin in the same store, without writing browsing history to storage', async () => {
  const origin = '#/browse?scene=hike&sort=asc'
  history.replaceState(null, '', origin)
  catalog(products)
  const link = await screen.findByRole('link', { name: '查看背包hill' })
  rememberCatalog('hill')
  history.replaceState(null, '', '#/p/hill')
  expect(catalogOrigin('different')).toBeUndefined()
  expect(catalogOrigin('hill')).toBe(origin)
  history.replaceState(null, '', '/shop/another#/p/hill')
  expect(catalogOrigin('hill')).toBeUndefined()
  history.replaceState(null, '', '/shop/branch' + origin)
  restoreCatalog()
  await waitFor(() => expect(document.activeElement).toBe(link))
  expect(catalogOrigin('hill')).toBeUndefined()
  expect(sessionStorage.length).toBe(0)
})

it('uses a real empty shop state when there is no inventory', async () => {
  catalog([])
  await screen.findByText('本店暂时没有在售装备')
  expect(screen.queryAllByLabelText(/^快速选购/)).toHaveLength(0)
  expect(screen.getByRole('link', { name: '咨询智能客服' }).getAttribute('href')).toBe('#/guide')
})
