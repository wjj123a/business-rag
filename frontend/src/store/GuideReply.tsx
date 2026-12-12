import { useRef, useState } from 'react'
import { mediaURL, type Turn } from './guideApi'
import { useStore } from './session'
import { errorText, money, type Product } from './shop'
import { Icon } from './ui'

function Recommend({ p }: { p: Product }) {
  const { user, cart, change, busy, openLogin } = useStore()
  const [chosen, choose] = useState('')
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const v =
    p.variants.find((x) => x.id === chosen) || p.variants.find((x) => x.stock > 0) || p.variants[0]
  const href = '#/p/' + encodeURIComponent(p.id)
  if (!v || !p.active) return null
  const target = href + '?v=' + encodeURIComponent(v.id)
  async function add() {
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
    try {
      await change(v.id, quantity)
      setFeedback('已加入购物车')
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <section className="gd-product" aria-label={p.name}>
      <a href={target} className="gd-product-head">
        <img src={p.image} alt="" loading="lazy" />
        <div>
          <small>
            {p.category} · {p.code}
          </small>
          <b>{p.name}</b>
          <strong>{money(v.price)}</strong>
          <small> · {v.stock > 0 ? '库存 ' + v.stock + ' 件' : '已售罄'}</small>
        </div>
        <Icon name="next" size={17} />
      </a>
      <div className="gd-product-actions">
        <select
          value={v.id}
          aria-label={p.name + '规格'}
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
        <button className="btn dark" disabled={!v.stock || busy} onClick={add}>
          <Icon name="bag" size={16} />
          {user ? '加入购物车' : '登录后加购'}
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

function Media({ item }: { item: Turn['media'][number] }) {
  const { api } = useStore()
  const [failed, setFailed] = useState(false)
  const url = mediaURL(item.url, api.code)
  if (!url || failed) return null
  return (
    <figure className="gd-media">
      {item.kind === 'video' ? (
        <video
          aria-label={item.caption}
          src={url}
          preload="metadata"
          playsInline
          controls
          onError={() => setFailed(true)}
        />
      ) : (
        <a href={url} target="_blank" rel="noopener noreferrer" title="打开大图">
          <img src={url} loading="lazy" alt={item.caption} onError={() => setFailed(true)} />
        </a>
      )}
      <figcaption>{item.caption}</figcaption>
    </figure>
  )
}

export function Reply({ turn }: { turn: Turn }) {
  const refs = useRef<HTMLDetailsElement>(null)
  if (turn.mode === 'withdrawn')
    return <p className="gd-note">原资料已失效，本条回复不再展示。请重新提问获取最新信息。</p>
  const table = turn.comparison
  const parts = turn.answer.split(/(\[\d+\]|\*\*[^*\n]+\*\*)/g)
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
              className="gd-cite"
              aria-label={'查看依据 ' + n}
              onClick={() => {
                if (!refs.current) return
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
      {table && table.rows.length > 0 && (
        <div className="gd-table" role="region" aria-label="商品对比" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {table.columns.map((col, i) => (
                  <th key={i} scope="col">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, i) => (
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
      )}
      {turn.media.length > 0 && (
        <div className="gd-media-list">
          {turn.media.map((item) => (
            <Media key={item.id} item={item} />
          ))}
        </div>
      )}
      {turn.products.length > 0 && (
        <>
          <div className="gd-products">
            {turn.products.map((p) => (
              <Recommend key={p.id} p={p} />
            ))}
          </div>
          <small>点击商品查看详情，价格和库存以结算时为准。</small>
        </>
      )}
      {turn.sources.length > 0 && (
        <details ref={refs} className="gd-sources">
          <summary>
            <Icon name="book" size={15} /> 查看依据 · {turn.sources.length} 条
          </summary>
          {turn.sources.map((s) => (
            <section key={s.ordinal} tabIndex={-1} data-cite={s.ordinal}>
              <b>
                [{s.ordinal}] {s.title}
              </b>
              <p>{s.text}</p>
            </section>
          ))}
        </details>
      )}
    </>
  )
}
