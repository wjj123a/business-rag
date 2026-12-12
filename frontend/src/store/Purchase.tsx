import { useEffect, useMemo, useRef, useState } from 'react'
import {
  available,
  errorText,
  Failure,
  money,
  type CartLine,
  type Order,
  type Product,
  type Quote,
} from './shop'
import { useStore } from './session'
import { Empty, Heading, Icon, State, Stepper, Totals } from './ui'

export function Bag() {
  const { cart, change, checkout, busy, refresh } = useStore()
  const [excluded, exclude] = useState<string[]>([]),
    [error, setError] = useState('')
  const valid = (l: CartLine) => available(l) >= l.quantity
  const eligible = cart.filter(valid)
  const selected = eligible.filter((l) => !excluded.includes(l.variant_id))
  const sum = selected.reduce(
    (n, l) => n + l.quantity * l.product.variants.find((v) => v.id === l.variant_id)!.price,
    0,
  )
  async function update(id: string, n: number) {
    setError('')
    try {
      await change(id, n)
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <section className="wrap page">
      <Heading title="购物车" en="SHOPPING BAG">
        <a className="link" href="#/browse">
          继续选购
        </a>
      </Heading>
      {!cart.length ? (
        <Empty title="购物车还是空的" />
      ) : (
        <div className="split">
          <div className="panel">
            <label className="check">
              <input
                type="checkbox"
                disabled={!eligible.length}
                checked={!!eligible.length && selected.length === eligible.length}
                onChange={(e) => exclude(e.target.checked ? [] : eligible.map((l) => l.variant_id))}
              />
              全选可购买商品
            </label>
            {cart.map((l) => {
              const id = l.variant_id,
                p = l.product,
                v = p.variants.find((v) => v.id === id)
              return (
                <div className="bag-row" key={id}>
                  <input
                    type="checkbox"
                    aria-label={'选择' + p.name + v?.label}
                    disabled={!valid(l) || busy}
                    checked={valid(l) && !excluded.includes(id)}
                    onChange={(e) =>
                      exclude(
                        e.target.checked ? excluded.filter((x) => x !== id) : [...excluded, id],
                      )
                    }
                  />
                  <img src={p.image} alt="" />
                  <div className="row-data">
                    {p.active ? (
                      <a href={'#/p/' + p.id + '?v=' + id}>
                        <b>{p.name}</b>
                      </a>
                    ) : (
                      <b>{p.name}</b>
                    )}
                    <small>
                      {v?.label} · {v ? money(v.price) : '规格已失效'}
                    </small>
                    {!valid(l) && (
                      <small className="warn">
                        {!p.active
                          ? '已下架'
                          : available(l)
                            ? '库存仅剩 ' + available(l) + ' 件，请减少数量'
                            : '暂时售罄'}
                      </small>
                    )}
                    <Stepper
                      value={l.quantity}
                      max={available(l)}
                      disabled={busy}
                      change={(n) => update(id, n)}
                    />
                  </div>
                  <div className="row-end">
                    <b>{v && money(v.price * l.quantity)}</b>
                    <button
                      className="icon"
                      title="移除"
                      aria-label={'移除' + p.name}
                      disabled={busy}
                      onClick={() => update(id, 0)}
                    >
                      <Icon name="trash" size={18} />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
          <aside className="panel summary">
            <h2>购物清单</h2>
            <p>已选 {selected.reduce((n, l) => n + l.quantity, 0)} 件商品</p>
            <div className="sum">
              <b>商品金额</b>
              <strong>{money(sum)}</strong>
            </div>
            <p className="muted">全场免运费。可用的首单优惠将在结算时显示。</p>
            {error && (
              <p role="alert">
                {error}{' '}
                <button className="link" onClick={refresh}>
                  刷新购物车
                </button>
              </p>
            )}
            {selected.length > 30 && <p role="alert">单次最多选择 30 种规格，请分次结算。</p>}
            <button
              className="btn shop-primary full"
              disabled={busy || !selected.length || selected.length > 30}
              onClick={() =>
                checkout(
                  selected.map(({ variant_id, quantity }) => ({ variant_id, quantity })),
                  true,
                )
              }
            >
              去结算 <Icon name="right" size={18} />
            </button>
            <a href="#/orders" className="link">
              查看我的订单
            </a>
          </aside>
        </div>
      )}
    </section>
  )
}

type Review = { quote: Quote; lines: CartLine[] }
export function Checkout({
  commerceRevision,
  shopName,
}: {
  commerceRevision: number
  shopName: string
}) {
  const { api, user, refresh } = useStore()
  const draft = useMemo(() => api.draft(), [api])
  const [recipient, setRecipient] = useState('星禾体验官'),
    [address, setAddress] = useState('示例市 山野区 星禾路 18 号（虚拟地址）')
  const [coupon, setCoupon] = useState(true),
    [revision, setRevision] = useState(0)
  const [review, setReview] = useState<Review>(),
    [error, setError] = useState(''),
    [sending, setSending] = useState(false)
  const submitting = useRef(false)
  useEffect(() => {
    if (!draft || draft.owner !== user?.id) return
    let active = true
    setReview(undefined)
    Promise.all([
      api.request<Quote>('/quote', 'POST', { items: draft.items, use_coupon: coupon }),
      api.request<Product[]>('/products'),
    ])
      .then(([quote, products]) => {
        if (!active) return
        const lines = draft.items.map((i) => {
          const product = products.find((p) => p.variants.some((v) => v.id === i.variant_id))
          if (!product) throw new Error('部分商品已下架，请重新选购。')
          return { ...i, product }
        })
        const sum = lines.reduce(
          (n, l) => n + l.quantity * l.product.variants.find((v) => v.id === l.variant_id)!.price,
          0,
        )
        if (sum !== quote.subtotal) throw new Error('商品价格已变动，请刷新报价。')
        setReview({ quote, lines })
      })
      .catch((e) => {
        if (active) setError(errorText(e))
      })
    return () => {
      active = false
    }
  }, [api, draft, coupon, revision, user?.id, commerceRevision])
  if (!draft || draft.owner !== user?.id)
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
  return (
    <section className="wrap page">
      <Heading title="确认订单" en="CHECKOUT" shopName={shopName}>
        <a className="link" href={draft.from_cart ? '#/bag' : '#/browse'}>
          返回选购
        </a>
      </Heading>
      <form
        className="split"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!review || submitting.current) return
          if (!recipient.trim() || !address.trim()) {
            setError('请填写模拟收件信息')
            return
          }
          submitting.current = true
          setSending(true)
          setError('')
          try {
            const order = await api.request<Order>('/orders', 'POST', {
              items: draft.items,
              use_coupon: coupon,
              recipient: recipient.trim(),
              address: address.trim(),
              request_key: draft.request_key,
              expected_total: review.quote.total,
              from_cart: draft.from_cart,
            })
            api.setDraft(null)
            refresh()
            location.replace('#/orders/' + order.id)
          } catch (e) {
            setError(errorText(e))
            if (e instanceof Failure && e.status === 409) {
              setReview(undefined)
              setRevision((n) => n + 1)
              refresh()
            }
          } finally {
            setSending(false)
            submitting.current = false
          }
        }}
      >
        <div className="stack">
          <section className="panel">
            <h2>
              <Icon name="truck" size={22} />
              模拟收件信息
            </h2>
            <p className="muted">
              本店只演示交易流程，不会实际寄送。请保留示例信息或填写虚拟内容。
            </p>
            <label className="field">
              收件人
              <input
                value={recipient}
                required
                autoComplete="off"
                maxLength={40}
                onChange={(e) => setRecipient(e.target.value)}
              />
            </label>
            <label className="field">
              配送地址
              <input
                value={address}
                required
                autoComplete="off"
                maxLength={160}
                onChange={(e) => setAddress(e.target.value)}
              />
            </label>
          </section>
          <section className="panel">
            <h2>
              <Icon name="box" size={22} />
              商品明细
            </h2>
            {review?.lines.map((l) => {
              const v = l.product.variants.find((v) => v.id === l.variant_id)!
              return (
                <div key={v.id} className="line">
                  <img src={l.product.image} alt="" />
                  <div>
                    <b>{l.product.name}</b>
                    <small>
                      {v.label} × {l.quantity}
                    </small>
                  </div>
                  <b>{money(v.price * l.quantity)}</b>
                </div>
              )
            })}
          </section>
        </div>
        <aside className="panel summary">
          <h2>订单金额</h2>
          {review ? (
            <>
              <label className="check">
                <input
                  type="checkbox"
                  disabled={!review.quote.coupon_available || sending}
                  checked={coupon && review.quote.coupon_available}
                  onChange={(e) => {
                    setError('')
                    setReview(undefined)
                    setCoupon(e.target.checked)
                  }}
                />
                首单满 ¥199 减 ¥20
              </label>
              {!review.quote.coupon_available && <small>当前订单不满足首单优惠条件</small>}
              <Totals value={review.quote} />
            </>
          ) : (
            !error && <State />
          )}
          {error && (
            <div role="alert">
              {error}{' '}
              <button
                type="button"
                className="link"
                onClick={() => {
                  setError('')
                  setReview(undefined)
                  setRevision((n) => n + 1)
                }}
              >
                刷新报价
              </button>
            </div>
          )}
          <button className="btn shop-primary full" disabled={!review || sending}>
            {sending ? '正在提交…' : '提交订单'}
          </button>
          <small>
            提交后请在 30 分钟内完成模拟支付，超时将自动取消并归还库存。不会产生真实扣款。
          </small>
          <a className="link" href="#/orders">
            查看已有订单
          </a>
        </aside>
      </form>
    </section>
  )
}
