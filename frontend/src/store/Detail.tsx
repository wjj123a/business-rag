import { useRef, useState, type ReactNode } from 'react'
import { catalogOrigin, rememberCatalog } from './catalogReturn'
import { mediaURL } from './guideApi'
import { useStore } from './session'
import { browse, errorText, money, swatch, useData, type Product } from './shop'
import { Dialog, Empty, Icon, State, Stepper } from './ui'
import './detail.css'

function Zoom({ children, close }: { children: ReactNode; close: () => void }) {
  const [magnified, setMagnified] = useState(false)
  return (
    <Dialog title="查看大图" close={close}>
      <div className="gear-zoom">
        <button
          type="button"
          aria-label={magnified ? '还原图片' : '放大两倍'}
          aria-pressed={magnified}
          onClick={(e) => {
            // Keep the point under the cursor in view when zooming. Center for keyboard access.
            const box = e.currentTarget.getBoundingClientRect()
            const viewer = e.currentTarget.parentElement!
            const x = e.detail ? e.clientX - box.left : box.width / 2
            const y = e.detail ? e.clientY - box.top : box.height / 2
            setMagnified(!magnified)
            requestAnimationFrame(() => {
              viewer.scrollLeft = magnified ? 0 : x
              viewer.scrollTop = magnified ? 0 : y
            })
          }}
        >
          {children}
        </button>
      </div>
    </Dialog>
  )
}

function Gallery({ product, compact }: { product: Product; compact: boolean }) {
  const { api } = useStore()
  const [active, setActive] = useState(product.image)
  const [failed, setFailed] = useState<string[]>([])
  const [zoom, setZoom] = useState(false)
  const assets = [
    { kind: 'image', caption: product.name, url: product.image },
    ...(compact ? [] : (product.media || []).filter((m) => m.product_id === product.id)),
  ].filter(
    (item, i, items) =>
      mediaURL(item.url, api.code) &&
      !failed.includes(item.url) &&
      items.findIndex((m) => m.url === item.url) === i,
  )
  const index = Math.max(
    0,
    assets.findIndex((m) => m.url === active),
  )
  const current = assets[index]
  const more = assets.length > 1
  const fail = (url: string) => {
    setFailed((prev) => (prev.includes(url) ? prev : [...prev, url]))
    if (active === url) setZoom(false)
  }
  const photo = current?.kind === 'image' && (
    <img src={current.url} alt={current.caption} onError={() => fail(current.url)} />
  )
  return (
    <div className="gear-gallery">
      <div className="detail-photo">
        {!current ? (
          <div className="gear-placeholder">
            <Icon name="box" size={34} />
            暂无商品图片
          </div>
        ) : current.kind === 'video' ? (
          <video
            key={current.url}
            aria-label={current.caption}
            controls
            playsInline
            preload="metadata"
            src={current.url}
            onError={() => fail(current.url)}
          />
        ) : compact ? (
          photo
        ) : (
          <button
            type="button"
            className="gear-expand"
            aria-label={'放大查看' + current.caption}
            onClick={() => setZoom(true)}
          >
            {photo}
            <span>
              <Icon name="expand" size={20} />
            </span>
          </button>
        )}
        {more && (
          <span className="gear-count">
            {index + 1} / {assets.length}
          </span>
        )}
      </div>
      {more && (
        <div className="gear-thumbs" role="group" aria-label="商品图集与视频">
          {assets.map((m, i) => (
            <button
              key={m.url}
              type="button"
              aria-pressed={index === i}
              aria-label={(m.kind === 'video' ? '视频' : '图片') + '，' + m.caption}
              onClick={() => setActive(m.url)}
            >
              {m.kind === 'video' ? (
                <span className="gear-play">
                  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                    <path d="M6 3 21 12 6 21Z" fill="currentColor" />
                  </svg>
                  视频
                </span>
              ) : (
                <img loading="lazy" src={m.url} alt="" onError={() => fail(m.url)} />
              )}
            </button>
          ))}
        </div>
      )}
      {!compact && current && current.url !== product.image && (
        <p className="muted gear-caption" role="status">
          {current.caption}
        </p>
      )}
      {!!failed.length && current && !compact && (
        <p className="muted gear-caption" role="status">
          部分素材暂时无法加载
        </p>
      )}
      {zoom && photo && <Zoom close={() => setZoom(false)}>{photo}</Zoom>}
    </div>
  )
}

export function Selection({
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
  const v =
    p.variants.find((v) => v.id === id) || p.variants.find((v) => v.stock > 0) || p.variants[0]
  const [quantity, setQuantity] = useState(
    Math.max(1, Math.min(20, v?.stock || 1, Math.floor(Number(args?.get('n'))) || 1)),
  )
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const inFlight = useRef(false)
  const selected = useRef<HTMLButtonElement>(null)
  if (!v) return <Empty title="暂无可选规格" />
  const stocked = p.active && v.stock > 0
  const target = '#/p/' + p.id + '?v=' + encodeURIComponent(v.id) + '&n=' + quantity
  const compact = !!quickClose
  const locked = adding || busy || id !== v.id
  async function buy(direct: boolean) {
    if (!stocked || locked || inFlight.current) return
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
    inFlight.current = true
    setAdding(true)
    setError('')
    try {
      await change(v.id, qty)
      quickClose?.()
      notify('已加入购物车', true)
    } catch (e) {
      setError(errorText(e))
    } finally {
      inFlight.current = false
      setAdding(false)
    }
  }

  return (
    <div className={'selection gear ' + (compact ? 'compact' : 'gear-full')}>
      <Gallery product={p} compact={compact} />
      <div className="details">
        <div className="gear-title">
          <span className="overline">
            {p.category}
            <i />
            {p.code}
          </span>
          {compact ? <h2>{p.name}</h2> : <h1>{p.name}</h1>}
          <div className="gear-rate">
            <strong className="price" aria-live="polite">
              {money(v.price)}
            </strong>
            {!compact && (
              <div className="promo">
                <Icon name="tag" size={16} />
                新人首单满 ¥199 减 ¥20
              </div>
            )}
          </div>
          {!compact && p.description && <p className="description">{p.description}</p>}
        </div>
        <div className="gear-options">
          <div className="field-title">
            选择规格
            {!compact && swatch(v.label) && p.variants.length > 1 && (
              <small className="gear-color-note">图片为示意，颜色以所选规格为准</small>
            )}
          </div>
          <div className="options" role="group" aria-label="选择规格">
            {p.variants.map((opt) => {
              const tone = swatch(opt.label)
              return (
                <button
                  key={opt.id}
                  ref={opt.id === v.id ? selected : undefined}
                  aria-pressed={opt.id === v.id}
                  disabled={adding}
                  className={opt.stock ? '' : 'gear-sold'}
                  onClick={() => {
                    setId(opt.id)
                    setQuantity(1)
                    setError('')
                  }}
                >
                  {tone && <i aria-hidden="true" style={{ backgroundColor: tone }} />}
                  {opt.label}
                  {!opt.stock ? ' · 售罄' : ''}
                </button>
              )
            })}
          </div>
          {id !== v.id && (
            <p className="muted" role="status">
              原规格已不可用，请重新确认。
            </p>
          )}
          <div className="field-title">数量</div>
          <div className="quantity">
            <Stepper
              value={quantity}
              max={v.stock}
              disabled={adding || !stocked}
              change={(n) => {
                setQuantity(n)
                setError('')
              }}
            />
            <small className={stocked ? 'stock' : ''}>库存 {v.stock} 件</small>
            {quantity > 1 && (
              <span className="gear-subtotal">
                小计 <b>{money(v.price * quantity)}</b>
              </span>
            )}
          </div>
          {!user && <p className="muted">登录顾客账号后即可加购和下单。</p>}
          <div className="actions">
            {error && <p role="alert">{error}</p>}
            {!compact && (
              <button
                className="gear-current"
                type="button"
                aria-label={'更改规格，当前' + v.label + '，' + quantity + ' 件'}
                onClick={() => {
                  selected.current?.focus({ preventScroll: true })
                  selected.current?.scrollIntoView({ block: 'center' })
                }}
              >
                <span>
                  {v.label} × {quantity} <Icon name="next" size={14} />
                </span>
                <b>小计 {money(v.price * quantity)}</b>
              </button>
            )}
            <button
              className="btn outline"
              disabled={!stocked || locked}
              onClick={() => buy(false)}
            >
              <Icon name="bag" size={18} />
              {adding ? '正在加入…' : '加入购物车'}
            </button>
            <button
              className="btn shop-primary"
              disabled={!stocked || locked}
              onClick={() => buy(true)}
            >
              {stocked ? '立即购买' : '暂时售罄'}
            </button>
          </div>
          {compact ? (
            <a
              className="text-icon link"
              href={target}
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0)
                  rememberCatalog(p.id)
              }}
            >
              查看完整详情 <Icon name="right" size={16} />
            </a>
          ) : (
            <>
              <div className="shipping">
                <Icon name="truck" size={20} />
                全场免运费 · 本店为演示商城，仅模拟支付与配送
              </div>
              <button type="button" className="guide-detail" onClick={openGuide}>
                <Icon name="support" size={20} /> 问问智能客服 <span>了解这款装备</span>
                <Icon name="next" size={16} />
              </button>
              <details className="gear-specs">
                <summary>
                  商品参数
                  <Icon name="down" size={18} />
                </summary>
                <dl>
                  <dt>商品分类</dt>
                  <dd>{p.category}</dd>
                  <dt>商品货号</dt>
                  <dd>{p.code}</dd>
                  <dt>当前规格编号</dt>
                  <dd>{v.sku}</dd>
                  <dt>可选规格</dt>
                  <dd>{p.variants.map((opt) => opt.label).join(' / ')}</dd>
                </dl>
              </details>
            </>
          )}
        </div>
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
      <nav className="crumb" aria-label="商品导航">
        <a className="gear-return" href={catalogOrigin(id) || '#/browse'}>
          <Icon name="back" size={18} />
          返回列表
        </a>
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
