import { useRef, useState } from 'react'
import { mediaURL, type Turn, type GuideOrder } from './guideApi'
import { useStore } from './session'
import {
  date,
  errorText,
  money,
  orderAmountLabel,
  returnStates,
  states,
  swatch,
  type Product,
} from './shop'
import { Dialog, Icon } from './ui'
import './guideCards.css'

type Asset = Turn['media'][number]

function ProductPhoto({ src }: { src: string }) {
  const { api } = useStore()
  const [failed, setFailed] = useState(false)
  const url = mediaURL(src, api.code)
  return url && !failed ? (
    <img src={url} alt="" loading="lazy" onError={() => setFailed(true)} />
  ) : (
    <span className="gc-placeholder">
      <Icon name="box" />
    </span>
  )
}

function Recommend({ p }: { p: Product }) {
  const { user, cart, change, busy, openLogin } = useStore()
  const [chosen, choose] = useState('')
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const lock = useRef(false)
  const v =
    p.variants.find((x) => x.id === chosen) || p.variants.find((x) => x.stock > 0) || p.variants[0]
  const href = '#/p/' + encodeURIComponent(p.id)
  if (!v || !p.active) return null
  const target = href + '?v=' + encodeURIComponent(v.id)
  const tone = swatch(v.label)
  async function add() {
    if (lock.current || busy || v.stock < 1) return
    if (!user) {
      openLogin(target)
      return
    }
    setError('')
    setFeedback('')
    const quantity = 1 + (cart.find((l) => l.variant_id === v.id)?.quantity || 0)
    if (quantity > Math.min(20, v.stock)) {
      setError('已达到可购数量，请在购物车中调整。')
      return
    }
    lock.current = true
    setAdding(true)
    try {
      await change(v.id, quantity)
      setFeedback('已加入购物车')
    } catch (e) {
      setError(errorText(e))
    } finally {
      lock.current = false
      setAdding(false)
    }
  }
  return (
    <section className="gd-product" aria-label={p.name}>
      <a href={target} className="gd-product-head">
        <ProductPhoto src={p.image} />
        <div>
          <small>
            {p.category} · {p.code}
          </small>
          <b>{p.name}</b>
          <div className="gc-price">
            <strong>{money(v.price)}</strong>
            <small>{v.stock > 0 ? '库存 ' + v.stock + ' 件' : '已售罄'}</small>
          </div>
        </div>
        <Icon name="next" size={17} />
      </a>
      <div className="gd-product-actions">
        <label className="gc-picker">
          {tone && <i aria-hidden="true" style={{ backgroundColor: tone }} />}
          <select
            value={v.id}
            aria-label={p.name + '规格'}
            disabled={adding}
            onChange={(e) => {
              choose(e.target.value)
              setFeedback('')
              setError('')
            }}
          >
            {p.variants.map((item) => (
              <option key={item.id} value={item.id} disabled={!item.stock}>
                {item.label}
                {!item.stock ? ' · 售罄' : ''}
              </option>
            ))}
          </select>
          <Icon name="down" size={15} />
        </label>
        <button
          type="button"
          className="btn dark"
          disabled={!v.stock || busy || adding}
          onClick={add}
        >
          <Icon name="addBag" size={17} />
          {!v.stock ? '暂时售罄' : adding ? '正在加入…' : user ? '加入购物车' : '登录后加购'}
        </button>
      </div>
      {feedback && (
        <p role="status">
          {feedback} ·{' '}
          <a className="link" href="#/bag">
            查看购物车
          </a>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

function Media({ item }: { item: Asset }) {
  const { api } = useStore()
  const [failed, setFailed] = useState(false)
  const [zoom, setZoom] = useState(false)
  const [large, setLarge] = useState(false)
  const url = mediaURL(item.url, api.code)
  if (!url) return null
  function close() {
    setZoom(false)
    setLarge(false)
  }
  function unavailable() {
    close()
    setFailed(true)
  }
  const video = item.kind === 'video'
  return (
    <figure className="gd-media">
      {failed ? (
        <div className="gc-retry">
          <small role="status">这{video ? '段视频' : '张图片'}暂时无法加载</small>
          <button type="button" className="text-icon" onClick={() => setFailed(false)}>
            <Icon name="refresh" size={16} />
            重试加载
          </button>
        </div>
      ) : video ? (
        <video
          aria-label={item.caption}
          src={url}
          preload="metadata"
          playsInline
          controls
          onError={unavailable}
        />
      ) : (
        <button
          type="button"
          className="gc-photo"
          onClick={() => setZoom(true)}
          aria-label={'放大查看' + item.caption}
          aria-haspopup="dialog"
        >
          <img src={url} loading="lazy" alt={item.caption} onError={unavailable} />
          <span>
            <Icon name="expand" size={18} />
          </span>
        </button>
      )}
      <figcaption>
        <span>{video ? '视频' : '图片'}</span>
        {item.caption}
      </figcaption>
      {zoom && (
        <Dialog title="图片预览" close={close}>
          <section className="gc-view">
            <h2>{item.caption}</h2>
            <div className="gc-scroll" tabIndex={0} role="region" aria-label="查看图片细节">
              <button
                type="button"
                aria-label={large ? '缩小图片' : '放大图片'}
                aria-pressed={large}
                onClick={() => setLarge(!large)}
              >
                <img alt={item.caption} src={url} onError={unavailable} />
              </button>
            </div>
            <small>
              {large ? '已放大，可滚动查看。点击图片恢复大小。' : '点击图片放大查看细节。'}
            </small>
          </section>
        </Dialog>
      )}
    </figure>
  )
}

function Comparison({
  table,
  products,
}: {
  table: NonNullable<Turn['comparison']>
  products: Product[]
}) {
  const [different, setDifferent] = useState(false)
  const differences = table.rows.filter((row) => new Set(row.slice(1)).size > 1)
  const canFilter = differences.length > 0 && differences.length < table.rows.length
  const rows = canFilter && different ? differences : table.rows
  return (
    <section className="gc-compare">
      <header>
        <b>
          <Icon name="grid" size={16} />
          装备对比
        </b>
        {canFilter && (
          <button type="button" onClick={() => setDifferent(!different)} aria-pressed={different}>
            <Icon name="check" size={14} />
            只看差异
          </button>
        )}
      </header>
      <div className="gd-table" role="region" aria-label="商品对比" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {table.columns.map((col, i) => {
                const p = i && products.find((product) => product.name === col)
                return (
                  <th key={i} scope="col">
                    {p ? (
                      <a href={'#/p/' + encodeURIComponent(p.id)}>
                        <ProductPhoto src={p.image} />
                        {col}
                      </a>
                    ) : (
                      col
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) =>
                  j === 0 ? (
                    <th scope="row" key={j}>
                      {cell}
                    </th>
                  ) : (
                    <td key={j}>{cell}</td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function OrderCard({ order }: { order: GuideOrder }) {
  const sale = order.after_sale
  const totalCount = order.items.reduce((n, item) => n + item.quantity, 0)
  const [expanded, toggle] = useState(false)
  const lines = expanded ? order.items : order.items.slice(0, 2)
  return (
    <section className="gc-order" aria-label={'订单尾号 ' + order.tail}>
      <header>
        <b>
          <Icon name="box" size={17} />
          尾号 {order.tail}
        </b>
        <span>{states[order.status]}</span>
      </header>
      <small>下单于 {date(order.created_at)}</small>
      <ul>
        {lines.map((line, i) => (
          <li key={i}>
            <ProductPhoto src={line.image} />
            <div>
              <b>{line.name}</b>
              <small>{line.label}</small>
            </div>
            <span>× {line.quantity}</span>
          </li>
        ))}
      </ul>
      {order.items.length > 2 && (
        <button
          type="button"
          className="link"
          aria-expanded={expanded}
          onClick={() => toggle(!expanded)}
        >
          {expanded ? '收起商品' : '展开其余 ' + (order.items.length - 2) + ' 款'}
        </button>
      )}
      {sale && (
        <p className="gc-service">
          <Icon name="refresh" size={15} />
          {sale.kind === 'return' ? '退货' : '换货'} · {returnStates[sale.status]}
        </p>
      )}
      {!!order.events.length && (
        <details>
          <summary>
            <Icon name="truck" size={17} />
            模拟物流与订单动态
            <Icon name="down" size={16} />
          </summary>
          <ol>
            {[...order.events].reverse().map((event, i) => (
              <li key={i}>
                <b>{states[event.status]}</b>
                <time>{date(event.created_at)}</time>
              </li>
            ))}
          </ol>
        </details>
      )}
      <footer>
        <div>
          {totalCount > 0 && <small>共 {totalCount} 件</small>}
          {orderAmountLabel(order.status)} <strong>{money(order.total)}</strong>
        </div>
        <a className="link text-icon" href={'#/orders?q=' + encodeURIComponent(order.tail)}>
          查看订单
          <Icon name="next" size={14} />
        </a>
      </footer>
    </section>
  )
}

export function Reply({ turn }: { turn: Turn }) {
  const { user, api } = useStore()
  const refs = useRef<HTMLDetailsElement>(null)
  const citation = useRef<HTMLButtonElement | null>(null)
  const [highlight, setHighlight] = useState<number>()
  if (turn.mode === 'withdrawn')
    return <p className="gd-note">原资料已失效，本条回复不再展示。请重新提问获取最新信息。</p>
  const table = turn.comparison
  const parts = turn.answer.split(/(\[\d+\]|\*\*[^*\n]+\*\*)/g)
  const products = turn.products.filter((p) => p.active && p.variants.length)
  const media = turn.media.filter((item) => mediaURL(item.url, api.code))
  return (
    <>
      <div className="gd-answer">
        {parts.map((text, i) => {
          if (i % 2 === 0) return text
          if (text.startsWith('**')) return <strong key={i}>{text.slice(2, -2)}</strong>
          const n = Number(text.slice(1, -1))
          if (!turn.sources.some((s) => s.ordinal === n)) return text
          return (
            <button
              key={i}
              type="button"
              className="gd-cite"
              aria-label={'查看依据 ' + n}
              onClick={(event) => {
                if (!refs.current) return
                citation.current = event.currentTarget
                setHighlight(n)
                refs.current.open = true
                const item = refs.current.querySelector<HTMLElement>('[data-cite="' + n + '"]')
                item?.focus({ preventScroll: true })
                item?.scrollIntoView?.({ block: 'nearest' })
              }}
            >
              {n}
            </button>
          )
        })}
      </div>
      {turn.mode === 'fallback' && <small className="gd-note">本次直接展示店铺资料</small>}
      {user && !!turn.orders?.length && (
        <div className="gc-orders">
          {turn.orders.map((order, i) => (
            <OrderCard key={order.tail + '-' + i} order={order} />
          ))}
        </div>
      )}
      {table && table.rows.length > 0 && <Comparison table={table} products={products} />}
      {media.length > 0 && (
        <div className="gd-media-list">
          {media.map((item) => (
            <Media key={item.id} item={item} />
          ))}
        </div>
      )}
      {products.length > 0 && (
        <>
          <div className="gd-products">
            {products.map((p) => (
              <Recommend key={p.id} p={p} />
            ))}
          </div>
          <small>点击商品查看详情，价格和库存以结算时为准。</small>
        </>
      )}
      {turn.sources.length > 0 && (
        <details ref={refs} className="gd-sources">
          <summary>
            <Icon name="book" size={16} /> 查看依据 · {turn.sources.length} 条
          </summary>
          {turn.sources.map((s) => (
            <section
              key={s.ordinal}
              tabIndex={-1}
              data-cite={s.ordinal}
              data-selected={s.ordinal === highlight}
            >
              <b>
                [{s.ordinal}] {s.title}
              </b>
              <p>{s.text}</p>
              {highlight === s.ordinal && (
                <button
                  type="button"
                  className="link text-icon"
                  onClick={() => {
                    citation.current?.focus({ preventScroll: true })
                    citation.current?.scrollIntoView?.({ block: 'nearest' })
                  }}
                >
                  <Icon name="back" size={15} />
                  回到引用处
                </button>
              )}
            </section>
          ))}
        </details>
      )}
    </>
  )
}
