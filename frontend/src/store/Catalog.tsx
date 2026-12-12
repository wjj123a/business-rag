import { useEffect, useState } from 'react'
import {
  browse,
  categories,
  errorText,
  minPrice,
  money,
  useData,
  visibleProducts,
  type Product,
} from './shop'
import { useStore } from './session'
import { Dialog, Empty, Heading, Icon, State, Stepper } from './ui'

export function SearchBox({ initial = '', close }: { initial?: string; close?: () => void }) {
  const [term, setTerm] = useState(initial)
  return (
    <form
      role="search"
      className="search-box"
      onSubmit={(e) => {
        e.preventDefault()
        location.hash = browse('', term.trim())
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
        placeholder="搜索装备、货号或使用场景"
      />
      <button className="btn dark" type="submit">
        搜索
      </button>
    </form>
  )
}
function Hero() {
  return (
    <section className="wrap hero" aria-label="星禾户外装备系列">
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
function Card({
  product: p,
  choose,
  index,
}: {
  product: Product
  choose: () => void
  index: number
}) {
  const stocked = p.variants.some((v) => v.stock > 0)
  return (
    <article className="product-card">
      <a href={'#/p/' + p.id} aria-label={'查看' + p.name}>
        <div className="card-image">
          <img src={p.image} alt="" loading={index < 4 ? 'eager' : 'lazy'} />
          {!stocked && <span className="sold">暂时售罄</span>}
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
        className="quick craft-control"
        aria-label={'快速选购' + p.name}
        title="选择规格"
        onClick={choose}
      >
        <Icon name="addBag" size={20} />
      </button>
    </article>
  )
}
export function Catalog({ home, args }: { home: boolean; args: URLSearchParams }) {
  const { api } = useStore()
  const list = useData<Product[]>(api, '/products')
  const [quick, setQuick] = useState<Product | null>(null)
  const category = args.get('category') || '',
    query = args.get('q') || '',
    sort = args.get('sort') || ''
  const rows = visibleProducts(list.data || [], category, query, sort)
  const update = (cat: string, q: string, s: string) => {
    if (!home || q) {
      location.hash = browse(cat, q, s)
      return
    }
    const params = new URLSearchParams()
    if (cat) params.set('category', cat)
    if (s) params.set('sort', s)
    location.hash = '#/' + (params.size ? '?' + params : '')
  }
  return (
    <>
      {home && <Hero />}
      <section className={'wrap shelf ' + (home ? 'home' : '')}>
        {!home && (
          <>
            <Heading title={query ? '搜索结果' : '全部装备'} en="GEAR COLLECTION">
              <SearchBox key={query} initial={query} />
            </Heading>
            {query && (
              <p>
                “{query}”{list.data && ` · 找到 ${rows.length} 款装备`}{' '}
                <a className="link" href="#/browse">
                  清除搜索
                </a>
              </p>
            )}
          </>
        )}
        <div className="shelf-head">
          {home && <h2>精选装备</h2>}
          <div className="filters" role="group" aria-label="商品分类">
            {['', ...categories].map((c, index) => (
              <button key={c} aria-pressed={category === c} onClick={() => update(c, query, sort)}>
                <Icon name={categoryIcons[index]} size={18} />
                {c || '全部'}
              </button>
            ))}
          </div>
          <label className="sort">
            <Icon name="sort" size={18} />
            <select
              aria-label="商品排序"
              value={sort}
              onChange={(e) => update(category, query, e.target.value)}
            >
              <option value="">推荐排序</option>
              <option value="asc">价格从低到高</option>
              <option value="desc">价格从高到低</option>
            </select>
            <Icon name="down" size={14} />
          </label>
        </div>
        {!list.data ? (
          <State variant="catalog" error={list.error} retry={list.reload} />
        ) : rows.length ? (
          <div className="grid">
            {rows.map((p, i) => (
              <Card key={p.id} product={p} index={i} choose={() => setQuick(p)} />
            ))}
          </div>
        ) : (
          <Empty title="没有找到符合条件的装备">
            <a className="btn dark" href="#/browse">
              查看全部装备
            </a>
          </Empty>
        )}
      </section>
      {quick && (
        <Dialog title="快速选购" close={() => setQuick(null)}>
          <Selection product={quick} quickClose={() => setQuick(null)} />
        </Dialog>
      )}
    </>
  )
}
function Selection({
  product: p,
  quickClose,
  args,
}: {
  product: Product
  quickClose?: () => void
  args?: URLSearchParams
}) {
  const { user, cart, change, checkout, busy, openLogin, notify, openGuide } = useStore()
  const [id, setId] = useState(
    args?.get('v') || p.variants.find((v) => v.stock > 0)?.id || p.variants[0]?.id,
  )
  const v = p.variants.find((v) => v.id === id) || p.variants[0]
  const [quantity, setQuantity] = useState(
    Math.max(1, Math.min(20, v?.stock || 1, Math.floor(Number(args?.get('n'))) || 1)),
  )
  const [error, setError] = useState('')
  useEffect(() => setError(''), [id, quantity])
  if (!v) return <Empty title="暂无可选规格" />
  const stocked = p.active && v.stock > 0
  const target = '#/p/' + p.id + '?v=' + encodeURIComponent(v.id) + '&n=' + quantity
  async function buy(direct: boolean) {
    if (!user) {
      openLogin(target)
      return
    }
    if (direct) {
      checkout([{ variant_id: v.id, quantity }], false)
      return
    }
    const qty = (cart.find((l) => l.variant_id === v.id)?.quantity || 0) + quantity
    if (qty > Math.min(v.stock, 20)) {
      setError('加上购物车已有数量后超过可购数量，请先调整购物车。')
      return
    }
    try {
      await change(v.id, qty)
      quickClose?.()
      notify('已加入购物车', true)
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <div className={'selection ' + (quickClose ? 'compact' : '')}>
      <div className="detail-photo">
        <img src={p.image} alt={p.name} />
      </div>
      <div className="details">
        <span className="overline">
          {p.category}　/　{p.code}
        </span>
        <h1>{p.name}</h1>
        <strong className="price">{money(v.price)}</strong>
        {!quickClose && <p className="description">{p.description}</p>}
        <div className="promo">
          <Icon name="tag" size={17} />
          新人首单满 ¥199 减 ¥20
        </div>
        <div className="field-title">选择规格</div>
        <div className="options">
          {p.variants.map((opt) => (
            <button
              key={opt.id}
              aria-pressed={opt.id === v.id}
              onClick={() => {
                setId(opt.id)
                setQuantity(1)
              }}
            >
              {opt.label}
              {!opt.stock ? ' · 售罄' : ''}
            </button>
          ))}
        </div>
        <div className="field-title">数量</div>
        <div className="quantity">
          <Stepper value={quantity} max={v.stock} change={setQuantity} />
          <small className={stocked ? 'stock' : ''}>库存 {v.stock} 件</small>
        </div>
        {!user && <p className="muted">登录顾客账号后即可加购和下单。</p>}
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button className="btn outline" disabled={!stocked || busy} onClick={() => buy(false)}>
            <Icon name="bag" size={18} />
            加入购物车
          </button>
          <button
            className="btn shop-primary"
            disabled={!stocked || busy}
            onClick={() => buy(true)}
          >
            {stocked ? '立即购买' : '暂时售罄'}
          </button>
        </div>
        {quickClose ? (
          <a className="text-icon link" href={target}>
            查看完整详情 <Icon name="right" size={16} />
          </a>
        ) : (
          <>
            <button type="button" className="guide-detail" onClick={openGuide}>
              <Icon name="support" size={20} /> 问问智能客服 <span>了解这款装备</span>
              <Icon name="next" size={16} />
            </button>
            <div className="shipping">
              <Icon name="truck" />
              全场免运费 · 本店为演示商城，仅模拟支付与配送
            </div>
          </>
        )}
      </div>
    </div>
  )
}
export function Detail({ id, args }: { id: string; args: URLSearchParams }) {
  const { api } = useStore()
  const item = useData<Product>(api, '/products/' + encodeURIComponent(id))
  const p = item.data
  return (
    <section className="wrap detail-page">
      <nav className="crumb">
        <a href="#/browse">全部装备</a>
        {p && (
          <>
            <Icon name="next" size={14} />
            <a href={browse(p.category)}>{p.category}</a>
            <Icon name="next" size={14} />
            <span>{p.name}</span>
          </>
        )}
      </nav>
      {p ? (
        <Selection product={p} args={args} />
      ) : (
        <State variant="detail" label="正在加载商品详情…" error={item.error} retry={item.reload} />
      )}
    </section>
  )
}
