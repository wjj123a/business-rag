import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  available,
  errorText,
  Failure,
  money,
  type CartLine,
  type Order,
  type Product,
  type Quote,
  type Selection,
} from './shop'
import { useStore } from './session'
import { Empty, Heading, Icon, State, Stepper } from './ui'
import './purchase.css'

const quantityOf = (items: Selection[]) => items.reduce((n, item) => n + item.quantity, 0)
const variantOf = (line: CartLine) => line.product.variants.find((v) => v.id === line.variant_id)

type Review = { quote: Quote; lines: CartLine[] }

// The cart has a product snapshot. Checkout always fetches a fresh one and checks
// it against the server quote before showing a payable amount.
function useReview(
  items: Selection[] | undefined,
  coupon: boolean,
  revision: number,
  cart?: CartLine[],
) {
  const { api } = useStore()
  const [attempt, setAttempt] = useState(0)
  const request = useMemo(
    () => ({ items, coupon, revision, cart, attempt, api }),
    [items, coupon, revision, cart, attempt, api],
  )
  const [result, setResult] = useState<{
    request: typeof request
    review?: Review
    error?: string
  }>()

  useEffect(() => {
    const { items, coupon, cart, api } = request
    if (!items?.length || items.length > 30) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = window.setTimeout(() => {
      controller.abort()
      setResult({ request, error: '核价超时，请检查网络后重试。' })
    }, 15000)
    Promise.all([
      api.request<Quote>('/quote', 'POST', { items, use_coupon: coupon }, signal),
      cart
        ? Promise.resolve(cart.map((l) => l.product))
        : api.request<Product[]>('/products', 'GET', undefined, signal),
    ])
      .then(([quote, products]) => {
        if (signal.aborted) return
        const lines = items.map((i) => {
          const product = products.find((p) => p.variants.some((v) => v.id === i.variant_id))
          if (!product || !product.active) throw new Error('部分商品已下架，请重新选购。')
          const line = { ...i, product }
          if (available(line) < i.quantity)
            throw new Error('「' + product.name + '」库存不足，请调整数量。')
          return line
        })
        const sum = lines.reduce((n, line) => n + variantOf(line)!.price * line.quantity, 0)
        if (sum !== quote.subtotal || quote.total !== quote.subtotal - quote.discount)
          throw new Error(cart ? '商品价格已变动，请刷新购物车。' : '商品价格已变动，请刷新报价。')
        setResult({ request, review: { quote, lines } })
      })
      .catch((e) => {
        if (!signal.aborted) setResult({ request, error: errorText(e) })
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [request])
  const current = result?.request === request ? result : undefined
  return {
    review: current?.review,
    error: current?.error,
    reload: () => setAttempt((n) => n + 1),
  }
}

function PurchaseHeading({
  checkout,
  shopName,
  fromCart,
}: {
  checkout?: boolean
  shopName?: string
  fromCart?: boolean
}) {
  const steps = [!checkout || fromCart ? '购物车' : '选择商品', '确认订单', '模拟支付']
  const active = checkout ? 1 : 0
  return (
    <Heading
      title={checkout ? '确认订单' : '购物车'}
      en={checkout ? 'CHECKOUT' : 'SHOPPING BAG'}
      shopName={shopName}
    >
      <ol className="purchase-steps" aria-label="购买流程">
        {steps.map((label, index) => (
          <li key={label} aria-current={index === active ? 'step' : undefined}>
            <span>{index < active ? <Icon name="check" size={17} /> : index + 1}</span>
            {label}
          </li>
        ))}
      </ol>
      <a className="text-icon purchase-back" href={fromCart ? '#/bag' : '#/browse'}>
        <Icon name="back" size={17} /> {checkout ? '返回选购' : '继续选购'}
      </a>
    </Heading>
  )
}

function Costs({
  quote,
  quantity,
  onCoupon,
  disabled,
}: {
  quote: Quote
  quantity: number
  onCoupon?: (checked: boolean) => void
  disabled?: boolean
}) {
  const applied = quote.discount > 0
  const Offer = onCoupon ? 'label' : 'div'
  return (
    <>
      <div className="purchase-bill">
        <div>
          <span>商品金额 · {quantity} 件</span>
          <b>{money(quote.subtotal)}</b>
        </div>
        <div>
          <span>配送费</span>
          <b>免运费</b>
        </div>
        {applied && (
          <div className="discount">
            <span>首单优惠</span>
            <b>−{money(quote.discount)}</b>
          </div>
        )}
      </div>
      <Offer className={'purchase-offer' + (quote.coupon_available ? ' eligible' : '')}>
        <Icon name="tag" size={22} />
        <span>
          <b>首单满 ¥199 减 ¥20</b>
          <small>
            {!quote.coupon_available
              ? '当前订单不满足首单优惠条件'
              : !onCoupon
                ? '已计入合计，结算时可以取消'
                : applied
                  ? '已使用首单优惠'
                  : '勾选即可使用优惠'}
          </small>
        </span>
        {onCoupon && (
          <input
            type="checkbox"
            aria-label="首单满 ¥199 减 ¥20"
            disabled={!quote.coupon_available || disabled}
            checked={applied}
            onChange={(e) => onCoupon(e.target.checked)}
          />
        )}
      </Offer>
    </>
  )
}

function BagItem({
  line,
  checked,
  select,
  update,
  busy,
}: {
  line: CartLine
  checked: boolean
  select: (checked: boolean) => void
  update: (quantity: number) => void
  busy: boolean
}) {
  const { product: p, variant_id: id, quantity } = line
  const variant = variantOf(line)
  const stock = available(line)
  const valid = stock >= quantity
  const href = p.active ? '#/p/' + p.id + '?v=' + encodeURIComponent(id) : undefined
  return (
    <article
      className={'bag-row' + (valid ? '' : ' unavailable')}
      aria-label={p.name + ' ' + (variant?.label || '')}
    >
      <label className="purchase-tick">
        <input
          type="checkbox"
          aria-label={'选择' + p.name + (variant?.label || '')}
          disabled={!valid || busy}
          checked={checked}
          onChange={(e) => select(e.target.checked)}
        />
      </label>
      <a href={href} className="purchase-thumb" aria-label={'查看' + p.name}>
        <img src={p.image} alt={p.name} />
      </a>
      <div className="purchase-info">
        <a href={href}>
          <b>{p.name}</b>
        </a>
        <small>{variant ? variant.label + ' · ' + variant.sku : '规格已失效'}</small>
        {variant && <span>{money(variant.price)} / 件</span>}
        {!valid && (
          <small className="warn">
            {!p.active ? '已下架' : stock ? '库存仅剩 ' + stock + ' 件，请减少数量' : '暂时售罄'}
          </small>
        )}
      </div>
      <div className="purchase-edit">
        {valid ? (
          <Stepper value={quantity} max={stock} disabled={busy} change={update} />
        ) : stock > 0 ? (
          <button type="button" className="link" disabled={busy} onClick={() => update(stock)}>
            调整至 {stock} 件
          </button>
        ) : (
          <span className="muted">× {quantity}</span>
        )}
        <b>{variant && money(variant.price * quantity)}</b>
      </div>
      <button
        className="icon purchase-remove"
        title="移除"
        aria-label={'移除' + p.name}
        disabled={busy}
        onClick={() => update(0)}
      >
        <Icon name="trash" size={19} />
      </button>
    </article>
  )
}

export function Bag() {
  const { api, user, shop, cart, change, checkout, busy, refresh } = useStore()
  const [excluded, exclude] = useState<string[]>(() => {
    const draft = api.draft()
    if (!draft?.from_cart || draft.owner !== user?.id) return []
    const previous = new Set(draft.items.map((i) => i.variant_id))
    if (!cart.some((line) => previous.has(line.variant_id))) return []
    return cart.filter((line) => !previous.has(line.variant_id)).map((line) => line.variant_id)
  })
  const [changeError, setChangeError] = useState('')
  const [leaving, setLeaving] = useState(false)
  const submitting = useRef(false)
  const all = useRef<HTMLInputElement>(null)
  const eligible = useMemo(() => cart.filter((l) => available(l) >= l.quantity), [cart])
  const selected = useMemo(
    () =>
      eligible
        .filter((l) => !excluded.includes(l.variant_id))
        .map(({ variant_id, quantity }) => ({ variant_id, quantity })),
    [eligible, excluded],
  )
  const { review, error } = useReview(selected, true, 0, cart)
  const count = quantityOf(selected)
  const tooMany = selected.length > 30
  useEffect(() => {
    if (all.current)
      all.current.indeterminate = !!selected.length && selected.length < eligible.length
  }, [selected, eligible])
  async function update(id: string, n: number) {
    if (busy || submitting.current) return
    submitting.current = true
    setChangeError('')
    try {
      await change(id, n)
      if (!n) exclude((prev) => prev.filter((x) => x !== id))
    } catch (e) {
      setChangeError(errorText(e))
    } finally {
      submitting.current = false
    }
  }

  return (
    <section className="wrap page purchase">
      <PurchaseHeading shopName={shop?.name} />
      {!cart.length ? (
        <Empty title="购物车还是空的">
          <p className="muted">去挑选适合下一次出发的装备吧。</p>
          <a className="btn dark" href="#/browse">
            去逛逛 <Icon name="right" size={18} />
          </a>
        </Empty>
      ) : (
        <div className="split">
          <div className="panel purchase-list">
            <div className="purchase-title">
              <label className="check">
                <input
                  ref={all}
                  type="checkbox"
                  disabled={!eligible.length || busy || leaving}
                  checked={!!eligible.length && selected.length === eligible.length}
                  onChange={(e) =>
                    exclude(e.target.checked ? [] : eligible.map((l) => l.variant_id))
                  }
                />
                全选可购买商品
              </label>
              <span className="muted">共 {quantityOf(cart)} 件</span>
            </div>
            {cart.map((l) => (
              <BagItem
                key={l.variant_id}
                line={l}
                checked={selected.some((i) => i.variant_id === l.variant_id)}
                select={(yes) =>
                  exclude((prev) =>
                    yes ? prev.filter((id) => id !== l.variant_id) : [...prev, l.variant_id],
                  )
                }
                update={(n) => update(l.variant_id, n)}
                busy={busy || leaving}
              />
            ))}
          </div>
          <aside className="panel summary">
            <div className="purchase-balance">
              <h2>购物清单</h2>
              <p className="muted">
                已选 {count} 件商品{eligible.length < cart.length && ' · 不可购商品已排除'}
              </p>
              {changeError || error ? (
                <p role="alert">
                  {changeError || error}
                  <button type="button" className="link" onClick={refresh}>
                    刷新购物车
                  </button>
                </p>
              ) : tooMany ? (
                <p role="alert">单次最多选择 30 种规格，请分次结算。</p>
              ) : !selected.length ? (
                <p className="purchase-tip">请选择有库存的商品</p>
              ) : review ? (
                <Costs quote={review.quote} quantity={count} />
              ) : (
                <p className="purchase-tip" role="status">
                  正在核对库存与优惠…
                </p>
              )}
              <a href="#/orders" className="link">
                查看我的订单
              </a>
            </div>
            <div className="purchase-dock">
              <div className="sum" aria-live="polite">
                <b>合计</b>
                <strong>
                  {!count ? money(0) : review && !changeError ? money(review.quote.total) : '—'}
                </strong>
              </div>
              <button
                className="btn shop-primary"
                disabled={busy || leaving || !review || !!changeError}
                onClick={() => {
                  if (review && !submitting.current) {
                    submitting.current = true
                    setLeaving(true)
                    try {
                      checkout(selected, true)
                    } catch (e) {
                      submitting.current = false
                      setLeaving(false)
                      setChangeError(errorText(e))
                    }
                  }
                }}
              >
                {leaving
                  ? '正在结算…'
                  : count && !tooMany && !error && !review
                    ? '核价中…'
                    : '去结算'}{' '}
                <Icon name="right" size={18} />
              </button>
            </div>
          </aside>
        </div>
      )}
    </section>
  )
}

function CheckoutItems({ lines }: { lines: CartLine[] }) {
  return (
    <>
      {lines.map((line) => {
        const variant = variantOf(line)!
        return (
          <div key={line.variant_id} className="line">
            <img src={line.product.image} alt="" />
            <div>
              <b>{line.product.name}</b>
              <small>
                {variant.label} × {line.quantity}
              </small>
              <small>{money(variant.price)} / 件</small>
            </div>
            <b>{money(variant.price * line.quantity)}</b>
          </div>
        )
      })}
    </>
  )
}

export function Checkout({
  commerceRevision,
  shopName,
}: {
  commerceRevision: number
  shopName: string
}) {
  const { api, user, refresh } = useStore()
  const draft = useMemo(() => {
    const current = api.draft()
    return current?.owner === user?.id ? current : null
  }, [api, user?.id])
  const [recipient, setRecipient] = useState('星禾体验官')
  const [address, setAddress] = useState('示例市 山野区 星禾路 18 号（虚拟地址）')
  const [coupon, setCoupon] = useState(true)
  const { review, error, reload } = useReview(draft?.items, coupon, commerceRevision)
  const [notice, setNotice] = useState('')
  const [sending, setSending] = useState(false)
  // A lost response can mean the server already accepted the order. Reuse the
  // original price, form fields and request key until its outcome is known.
  const [uncertain, setUncertain] = useState<Review>()
  const [blocked, setBlocked] = useState(false)
  const submitting = useRef(false)
  const mounted = useRef(true)
  const alert = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (notice || error) alert.current?.scrollIntoView?.({ block: 'nearest' })
  }, [notice, error])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const confirmed = uncertain ?? review
  const locked = sending || !!uncertain || blocked
  if (!draft || !draft.items.length)
    return (
      <Empty title="请重新选择要结算的商品">
        <a className="btn dark" href="#/orders">
          查看已有订单
        </a>
        <a className="link" href="#/bag">
          返回购物车
        </a>
      </Empty>
    )

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || !confirmed || submitting.current || blocked) return
    if (!recipient.trim() || !address.trim()) {
      setNotice('请填写模拟收件信息')
      return
    }
    if (api.draft()?.request_key !== draft.request_key) {
      setBlocked(true)
      setNotice('结算内容已更新，请返回重新选购。')
      return
    }
    submitting.current = true
    setSending(true)
    setNotice('')
    const token = api.token()
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 30000)
    try {
      const order = await api.request<Order>(
        '/orders',
        'POST',
        {
          items: draft.items,
          use_coupon: coupon,
          recipient: recipient.trim(),
          address: address.trim(),
          request_key: draft.request_key,
          expected_total: confirmed.quote.total,
          from_cart: draft.from_cart,
        },
        controller.signal,
      )
      if (api.token() !== token || api.draft()?.request_key !== draft.request_key) return
      api.setDraft(null)
      refresh()
      if (mounted.current) location.replace('#/orders/' + order.id)
    } catch (e) {
      if (!mounted.current) return
      const message = controller.signal.aborted ? '等待提交结果超时。' : errorText(e)
      setNotice(message)
      if (!(e instanceof Failure) || e.status >= 500) {
        setUncertain(confirmed)
      } else {
        setUncertain(undefined)
        if (e.status === 409) {
          refresh()
          if (/购物车已变化|此请求已提交/.test(message)) setBlocked(true)
          else reload()
        }
      }
    } finally {
      window.clearTimeout(timer)
      setSending(false)
      submitting.current = false
    }
  }
  return (
    <section className="wrap page purchase">
      <PurchaseHeading shopName={shopName} checkout fromCart={draft.from_cart} />
      <form className="split" onSubmit={submit}>
        <div className="stack">
          <section className="panel purchase-address">
            <h2>
              <Icon name="truck" size={22} />
              模拟收件信息
            </h2>
            <p className="muted">
              本店只演示交易流程，不会实际寄送。请保留示例信息或填写虚拟内容。
            </p>
            <div className="purchase-fields">
              <label className="field">
                收件人
                <input
                  value={recipient}
                  required
                  autoComplete="off"
                  disabled={locked}
                  maxLength={40}
                  onChange={(e) => setRecipient(e.target.value)}
                />
              </label>
              <label className="field">
                配送地址
                <textarea
                  rows={1}
                  value={address}
                  required
                  autoComplete="off"
                  disabled={locked}
                  maxLength={160}
                  onChange={(e) => setAddress(e.target.value)}
                />
              </label>
            </div>
          </section>
          <section className="panel purchase-items">
            <h2>
              <Icon name="box" size={22} />
              商品明细 <small>共 {quantityOf(draft.items)} 件</small>
            </h2>
            {confirmed ? (
              <CheckoutItems lines={confirmed.lines} />
            ) : !error ? (
              <State variant="table" label="正在核对商品明细…" />
            ) : (
              <p className="muted">商品信息暂不可用，请刷新报价或返回选购。</p>
            )}
          </section>
        </div>
        <aside className="panel summary">
          <div className="purchase-balance">
            <h2>订单金额</h2>
            {confirmed ? (
              <Costs
                quote={confirmed.quote}
                quantity={quantityOf(draft.items)}
                onCoupon={(value) => {
                  setNotice('')
                  setCoupon(value)
                }}
                disabled={locked}
              />
            ) : (
              !error && (
                <p role="status" className="purchase-tip">
                  正在核对库存与优惠…
                </p>
              )
            )}
            {(notice || (error && !uncertain)) && (
              <div role="alert" ref={alert}>
                {uncertain ? (
                  <>{notice} 请先查看已有订单。若结果仍未确认，可按原信息再次提交。</>
                ) : (
                  error || notice
                )}
                {error && !locked && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setNotice('')
                      reload()
                    }}
                  >
                    刷新报价
                  </button>
                )}
                {blocked && draft.from_cart && (
                  <a href="#/bag" className="link">
                    返回购物车
                  </a>
                )}
              </div>
            )}
            <small>
              提交后请在 30 分钟内完成模拟支付，超时将自动取消并归还库存。不会产生真实扣款。
            </small>
            <a className="link" href="#/orders">
              查看已有订单
            </a>
          </div>
          <div className="purchase-dock">
            <div className="sum" aria-live="polite">
              <b>合计</b>
              <strong>{confirmed ? money(confirmed.quote.total) : '—'}</strong>
            </div>
            <button
              type="submit"
              className="btn shop-primary"
              disabled={!confirmed || sending || blocked}
            >
              {sending ? '正在提交…' : '提交订单'} <Icon name="right" size={18} />
            </button>
          </div>
        </aside>
      </form>
    </section>
  )
}
