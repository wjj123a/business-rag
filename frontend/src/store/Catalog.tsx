import { lazy, Suspense, useEffect, useLayoutEffect, useState } from 'react'
import { Loading } from '../Loading'
import { browse, categories, minPrice, money, swatch, useData, type Product } from './shop'
import { useStore } from './session'
import { Dialog, Empty, Heading, Icon, State } from './ui'
import { collection, collectionUrl, hasStock, readFilters, scenes, type Filter } from './curation'
import { rememberCatalog, restoreCatalog } from './catalogReturn'
import './catalog.css'

const Selection = lazy(() => import('./Detail').then((m) => ({ default: m.Selection })))

export function SearchBox({
  initial = '',
  close,
  onSearch,
}: {
  initial?: string
  close?: () => void
  onSearch?: (query: string) => void
}) {
  const [term, setTerm] = useState(initial)
  return (
    <form
      role="search"
      className="search-box"
      onSubmit={(e) => {
        e.preventDefault()
        if (onSearch) onSearch(term.trim())
        else location.hash = browse('', term.trim())
        close?.()
      }}
    >
      <Icon name="search" />
      <input
        aria-label="搜索商品"
        type="search"
        autoFocus={!!close}
        value={term}
        maxLength={100}
        onChange={(e) => setTerm(e.target.value)}
        placeholder="搜索装备、货号或场景"
      />
      <button className="btn dark" type="submit">
        搜索
      </button>
    </form>
  )
}
function Hero() {
  return (
    <section className="wrap hero outdoor-cover" aria-label="星禾户外装备系列">
      <img src="/store-media/hero.webp" alt="日照雪山，背着登山包的徒步者眺望山谷" />
      <div className="hero-content">
        <span className="overline">
          <Icon name="compass" size={18} /> XINGHE OUTDOORS
        </span>
        <h1>向山野，出发</h1>
        <p>从城市通勤到山间远行，挑选适合你的户外装备。</p>
        <a className="btn hero-cta craft-control" href="#/browse">
          探索装备 <Icon name="right" size={20} />
        </a>
      </div>
      <div className="hero-offer">
        <Icon name="tag" size={16} />
        新人首单满 ¥199 减 ¥20 <i /> 全场免运费
      </div>
      <a className="hero-pack" href={browse('户外背包')} aria-label="探索户外背包">
        <span className="craft-control">
          户外背包 <Icon name="external" size={15} />
          <b className="pack-mark">
            <Icon name="pack" size={18} />
          </b>
        </span>
        <i aria-hidden="true" />
      </a>
    </section>
  )
}
const categoryIcons = ['grid', 'pack', 'jacket', 'tent', 'boot', 'cap'] as const

function SceneLinks() {
  return (
    <nav className="wrap scene-links" aria-label="按出行场景选购">
      {scenes.map((scene) => (
        <a key={scene.key} href={collectionUrl({ scene: scene.key })} aria-label={scene.name}>
          <span className="scene-photo" aria-hidden="true" />
          <span className="scene-copy">
            <span lang="en">{scene.en}</span>
            <strong>
              {scene.name} <Icon name="right" size={18} />
            </strong>
          </span>
        </a>
      ))}
    </nav>
  )
}

function Card({
  product: p,
  choose,
  index,
}: {
  product: Product
  choose: () => void
  index: number
}) {
  const stocked = hasStock(p)
  const [failed, setFailed] = useState(false)
  const shades = p.variants.filter((v) => swatch(v.label))
  return (
    <article className="product-card">
      <a
        href={'#/p/' + p.id}
        aria-label={'查看' + p.name}
        onClick={(e) => {
          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0)
            rememberCatalog(p.id)
        }}
      >
        <div className="card-image">
          {failed ? (
            <div className="photo-missing">
              <Icon name="box" size={32} />
              暂无图片
            </div>
          ) : (
            <img
              src={p.image}
              alt=""
              loading={index < 4 ? 'eager' : 'lazy'}
              onError={() => setFailed(true)}
            />
          )}
          {!stocked && <span className="sold">暂时售罄</span>}
          {!!shades.length && (
            <div
              className="card-shades"
              aria-label={'可选颜色 ' + shades.map((v) => v.label).join('、')}
            >
              {shades.map((v) => (
                <i
                  key={v.id}
                  title={v.label + (v.stock ? '' : ' · 售罄')}
                  className={v.stock ? '' : 'unavailable'}
                  style={{ backgroundColor: swatch(v.label) }}
                />
              ))}
            </div>
          )}
        </div>
        <div className="card-meta">
          {p.category}
          <span /> {p.code}
        </div>
        <h3>{p.name}</h3>
        <strong>{money(minPrice(p))}</strong>
        {new Set(p.variants.map((v) => v.price)).size > 1 && <small> 起</small>}
      </a>
      <button
        type="button"
        className="quick craft-control"
        aria-label={'快速选购' + p.name}
        title={stocked ? '快速选购' : '查看售罄规格'}
        onClick={choose}
        aria-haspopup="dialog"
      >
        <Icon name={stocked ? 'addBag' : 'next'} size={20} />
      </button>
    </article>
  )
}

function CollectionFilters({ filters, count }: { filters: Filter; count?: number }) {
  const { category, q, sort, scene, inStock } = filters
  const apply = (patch: Partial<Filter>) => {
    location.hash = collectionUrl({ ...filters, ...patch })
  }
  const active = scenes.find((s) => s.key === scene)
  return (
    <>
      <Heading
        title={q ? '搜索结果' : active?.name || '全部装备'}
        en={active?.en || 'GEAR COLLECTION'}
      >
        <SearchBox key={q} initial={q} onSearch={(newQuery) => apply({ q: newQuery })} />
      </Heading>
      <div className="shelf-head">
        <div className="filters" role="group" aria-label="商品分类">
          {['', ...categories].map((c, index) => (
            <button key={c} aria-pressed={category === c} onClick={() => apply({ category: c })}>
              <Icon name={categoryIcons[index]} size={18} />
              {c || '全部'}
            </button>
          ))}
        </div>
        <div className="collection-sorts">
          <label className="scene-select">
            <select
              aria-label="出行场景"
              value={scene}
              onChange={(e) => apply({ scene: e.target.value })}
            >
              <option value="">全部场景</option>
              {scenes.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.name}
                </option>
              ))}
            </select>
            <Icon name="down" size={14} />
          </label>
          <label className="sort">
            <Icon name="sort" size={18} />
            <select
              aria-label="商品排序"
              value={sort}
              onChange={(e) => apply({ sort: e.target.value })}
            >
              <option value="">推荐排序</option>
              <option value="asc">价格从低到高</option>
              <option value="desc">价格从高到低</option>
            </select>
            <Icon name="down" size={14} />
          </label>
        </div>
      </div>
      <div className="collection-tools">
        <label className="stock-only">
          <input
            type="checkbox"
            checked={inStock}
            onChange={(e) => apply({ inStock: e.target.checked })}
          />
          仅看有货
        </label>
        {q && (
          <button className="remove-term" onClick={() => apply({ q: '' })} aria-label="清除搜索">
            <span>“{q}”</span>
            <Icon name="close" size={14} />
          </button>
        )}
        <div className="collection-count">
          <span role="status">{count === undefined ? '正在查找…' : '共 ' + count + ' 款'}</span>
          {(category || q || scene || inStock || sort) && (
            <a className="link" href="#/browse">
              重置筛选
            </a>
          )}
        </div>
      </div>
    </>
  )
}

export function Catalog({ home, args }: { home: boolean; args: URLSearchParams }) {
  const { api } = useStore()
  const list = useData<Product[]>(api, '/products')
  const [quick, setQuick] = useState<Product | null>(null)
  const filters = readFilters(args)
  const filtered = collection(list.data || [], filters)
  const listing = collectionUrl(filters)
  // Old bookmarked home filters still show the full matching shelf.
  const featured = home && listing === '#/browse'
  const rows = featured ? filtered.slice(0, 12) : filtered
  useLayoutEffect(() => {
    if (list.data) restoreCatalog()
  }, [list.data, listing])
  useEffect(() => setQuick(null), [listing])
  return (
    <>
      {featured && (
        <>
          <Hero />
          <SceneLinks />
        </>
      )}
      <section className={'wrap shelf ' + (featured ? 'home' : 'collection')}>
        {featured ? (
          <div className="shelf-head curated-head">
            <h2>精选装备</h2>
            <a className="collection-more" href="#/browse">
              查看全部装备 <Icon name="right" size={18} />
            </a>
          </div>
        ) : (
          <CollectionFilters filters={filters} count={list.data ? rows.length : undefined} />
        )}
        {!list.data ? (
          <State variant="catalog" error={list.error} retry={list.reload} />
        ) : rows.length ? (
          <>
            <div className="grid">
              {rows.map((p, i) => (
                <Card key={p.id} product={p} index={i} choose={() => setQuick(p)} />
              ))}
            </div>
            {featured && (
              <div className="explore-all">
                <a className="btn outline" href="#/browse">
                  浏览全部 {filtered.length} 款装备 <Icon name="right" size={18} />
                </a>
              </div>
            )}
          </>
        ) : (
          <Empty title={list.data.length ? '没有找到符合条件的装备' : '本店暂时没有在售装备'}>
            <a className="btn dark" href={list.data.length ? '#/browse' : '#/guide'}>
              {list.data.length ? '查看全部装备' : '咨询智能客服'}
            </a>
          </Empty>
        )}
      </section>
      {quick && (
        <Dialog title="快速选购" close={() => setQuick(null)}>
          <Suspense fallback={<Loading variant="detail" />}>
            <Selection product={quick} quickClose={() => setQuick(null)} />
          </Suspense>
        </Dialog>
      )}
    </>
  )
}
