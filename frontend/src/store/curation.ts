import { browse, type Product, visibleProducts } from './shop'

// Merchandising rules for this demo collection. They only select from the current store response.
export const scenes = [
  {
    key: 'hike',
    name: '山野徒步',
    en: 'HIKING',
    tags: /徒步|登山|山地|山径|越野|小径|步道|防雨罩/,
  },
  { key: 'camp', name: '户外露营', en: 'CAMPING', tags: /露营|营地|野餐|过夜|帐篷/ },
  { key: 'city', name: '城市通勤', en: 'COMMUTE', tags: /通勤|城市|日常|随行|防晒|斜挎/ },
  {
    key: 'travel',
    name: '公路旅行',
    en: 'TRAVEL',
    tags: /旅行|自驾|装车|短途|随行|遮阳|过夜|漫游/,
  },
]

export type Filter = {
  category: string
  q: string
  sort: string
  scene: string
  inStock: boolean
}

export function readFilters(args: URLSearchParams): Filter {
  const sort = args.get('sort')
  return {
    category: args.get('category') || '',
    q: (args.get('q') || '').trim(),
    sort: sort === 'asc' || sort === 'desc' ? sort : '',
    scene: scenes.find((s) => s.key === args.get('scene'))?.key || '',
    inStock: args.get('stock') === '1',
  }
}
export function collectionUrl({ category, q, sort, scene, inStock }: Partial<Filter> = {}) {
  const url = browse(category, q, sort)
  const extra = new URLSearchParams()
  if (scene) extra.set('scene', scene)
  if (inStock) extra.set('stock', '1')
  return extra.size ? url + (url.includes('?') ? '&' : '?') + extra : url
}
export function hasStock(product: Product) {
  return product.active && product.variants.some((v) => v.stock > 0)
}
export function collection(all: Product[], filters: Filter) {
  const scene = scenes.find((s) => s.key === filters.scene)
  const candidates = all.filter(
    (p) =>
      p.active &&
      p.variants.length > 0 &&
      (!filters.inStock || hasStock(p)) &&
      (!scene || scene.tags.test([p.name, p.category, p.description].join(' '))),
  )
  const rows = visibleProducts(candidates, filters.category, filters.q, filters.sort)
  // Within the default mix favor purchasable products. Never change an explicit price sort.
  if (!filters.sort) rows.sort((a, b) => Number(hasStock(b)) - Number(hasStock(a)))
  return rows
}
