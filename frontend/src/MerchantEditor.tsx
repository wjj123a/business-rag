import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Drawer, Input, Space, Switch, type InputRef } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { messageOf } from './api'
import { type Product, type Draft, editProduct, productChanges, money } from './MerchantData'

type Snapshot = { product: Product; draft: Draft }
const lifetime = 24 * 60 * 60 * 1000

// A matching store and user are required before looking for a draft. Never cache tokens.
function restore(key: string, latest: Product): Snapshot | undefined {
  if (!key) return
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return
    const { product, draft, savedAt } = JSON.parse(raw)
    if (
      Number.isFinite(savedAt) &&
      savedAt <= Date.now() &&
      Date.now() - savedAt < lifetime &&
      product.id === latest.id &&
      typeof product.code === 'string' &&
      typeof product.category === 'string' &&
      typeof product.name === 'string' &&
      typeof product.description === 'string' &&
      typeof product.active === 'boolean' &&
      typeof draft.name === 'string' &&
      typeof draft.description === 'string' &&
      typeof draft.active === 'boolean' &&
      Array.isArray(product.variants) &&
      Array.isArray(draft.variants) &&
      product.variants.length === draft.variants.length &&
      product.variants.every(
        (v: Product['variants'][number], i: number) =>
          typeof v.id === 'string' &&
          typeof v.label === 'string' &&
          typeof v.sku === 'string' &&
          Number.isInteger(v.stock) &&
          Number.isInteger(v.price) &&
          typeof draft.variants[i]?.price === 'string' &&
          typeof draft.variants[i]?.stock === 'string',
      )
    )
      return { product, draft }
    sessionStorage.removeItem(key)
  } catch {
    /* A blocked or invalid cache never prevents a fresh edit. */
  }
}

function persist(key: string, next?: Snapshot) {
  if (!key) return false
  try {
    if (next) sessionStorage.setItem(key, JSON.stringify({ ...next, savedAt: Date.now() }))
    else sessionStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

// Rebase by variant ID, never by its position in a refreshed catalog.
function merge({ product, draft }: Snapshot, latest: Product): Draft {
  const initial = editProduct(product),
    current = editProduct(latest)
  return {
    name: initial.name === draft.name ? current.name : draft.name,
    description:
      initial.description === draft.description ? current.description : draft.description,
    active: initial.active === draft.active ? current.active : draft.active,
    variants: current.variants.map((value, index) => {
      const old = product.variants.findIndex((v) => v.id === latest.variants[index].id)
      if (old < 0) return value
      const original = initial.variants[old],
        edited = draft.variants[old]
      return {
        price: original.price === edited.price ? value.price : edited.price,
        stock: original.stock === edited.stock ? value.stock : edited.stock,
      }
    }),
  }
}

export function ProductEditor({
  latest,
  cacheKey,
  save,
  close,
  busy,
  refresh,
  failed,
}: {
  latest: Product
  cacheKey: string
  save: (changes: ReturnType<typeof productChanges>) => Promise<void>
  close: () => void
  busy: boolean
  refresh: () => void
  failed: string
}) {
  const [recovered] = useState(() => restore(cacheKey, latest))
  const [restored, setRestored] = useState(!!recovered)
  const [snapshot, setSnapshot] = useState<Snapshot>(
    () => recovered || { product: latest, draft: editProduct(latest) },
  )
  const { product, draft } = snapshot
  const nameField = useRef<InputRef>(null)
  const review = useRef<HTMLButtonElement>(null)
  const [pending, setPending] = useState(false)
  const locked = useRef(false)
  const [error, setError] = useState('')
  const [cached, setCached] = useState(!!recovered)
  const changed = JSON.stringify(latest) !== JSON.stringify(product)
  const dirty = JSON.stringify(draft) !== JSON.stringify(editProduct(product))
  useEffect(() => {
    if (changed && !busy) review.current?.scrollIntoView?.({ block: 'center' })
  }, [changed, busy])
  function change(next: Draft, base = product) {
    const updated = { product: base, draft: next }
    setSnapshot(updated)
    setCached(
      persist(
        cacheKey,
        JSON.stringify(next) === JSON.stringify(editProduct(base)) ? undefined : updated,
      ),
    )
    setError('')
  }
  function discard() {
    setRestored(false)
    change(editProduct(latest), latest)
    nameField.current?.focus({ preventScroll: true })
  }
  function rebase() {
    setRestored(false)
    change(merge(snapshot, latest), latest)
    nameField.current?.focus({ preventScroll: true })
  }
  function update(index: number, key: 'price' | 'stock', value: string) {
    change({
      ...draft,
      variants: draft.variants.map((v, i) => (i === index ? { ...v, [key]: value } : v)),
    })
  }
  async function submit() {
    if (locked.current || changed || busy || failed) return
    locked.current = true
    setPending(true)
    setError('')
    try {
      const changes = productChanges(product, draft)
      if (Object.keys(changes).length) await save(changes)
      persist(cacheKey)
      close()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      locked.current = false
      setPending(false)
    }
  }
  return (
    <Drawer
      title="编辑商品与库存"
      open
      rootClassName="mc-drawer"
      width="min(640px, 100vw)"
      onClose={() => {
        if (!pending) close()
      }}
      closable={!pending}
      footer={
        <div className="mc-footer">
          {(failed || error) && (
            <Alert
              type="error"
              showIcon
              message={failed || error}
              description={
                failed ? '未获取最新列表，请重新核对。' : '库存有冲突时请刷新核对，输入内容将保留。'
              }
              action={
                <Button onClick={refresh} loading={busy} size="small">
                  重试刷新
                </Button>
              }
            />
          )}
          <div className="mc-between">
            <small>
              {dirty
                ? cached
                  ? '草稿暂存本标签页，24 小时内可恢复'
                  : '无法暂存草稿，刷新浏览器将丢失输入'
                : '保存后同步到商城'}
            </small>
            <Space>
              <Button
                disabled={pending}
                onClick={() => {
                  persist(cacheKey)
                  close()
                }}
              >
                {dirty ? '放弃修改' : '取消'}
              </Button>
              <Button
                type="primary"
                disabled={changed || busy || !!failed}
                loading={pending}
                onClick={submit}
              >
                保存修改
              </Button>
            </Space>
          </div>
        </div>
      }
    >
      <div className="mc-edit">
        {restored && (
          <Alert
            type="info"
            message="已恢复本次浏览器会话中的商品草稿"
            showIcon
            action={
              <Button size="small" onClick={discard} disabled={pending}>
                放弃草稿
              </Button>
            }
          />
        )}
        {changed && (
          <Alert
            type="warning"
            message="商品或库存有新变化"
            showIcon
            description={
              <>
                {product.variants.map((v) => {
                  const live = latest.variants.find((row) => row.id === v.id)
                  if (!live || (live.stock === v.stock && live.price === v.price)) return null
                  return (
                    <div key={v.id}>
                      {v.sku}
                      {v.stock !== live.stock && ' · 库存 ' + v.stock + ' → ' + live.stock}
                      {v.price !== live.price &&
                        ' · 单价 ' + money(v.price) + ' → ' + money(live.price)}
                    </div>
                  )
                })}
                <p>请先核对最新值。同步后保留你改过的字段，仍需点击保存才会提交。</p>
                <Button ref={review} onClick={rebase} disabled={pending || busy || !!failed}>
                  同步最新值并保留修改
                </Button>
              </>
            }
          />
        )}
        <div className="mc-line">
          <img src={latest.image} alt="" />
          <div>
            <strong>{product.name}</strong>
            <small>
              {product.code} · {product.category}
            </small>
          </div>
        </div>
        <label>
          商品名称
          <Input
            ref={nameField}
            maxLength={100}
            value={draft.name}
            disabled={pending}
            onChange={(e) => change({ ...draft, name: e.target.value })}
          />
        </label>
        <label>
          商品介绍
          <Input.TextArea
            rows={4}
            maxLength={2000}
            value={draft.description}
            disabled={pending}
            onChange={(e) => change({ ...draft, description: e.target.value })}
          />
        </label>
        <div className="mc-between">
          <div>
            商城上架<small>下架后无法购买，已提交的订单仍可处理。</small>
          </div>
          <Switch
            aria-label="商城上架"
            checked={draft.active}
            disabled={pending}
            onChange={(active) => change({ ...draft, active })}
          />
        </div>
        <div className="mc-between">
          <strong>规格与库存</strong>
          <Button
            icon={<ReloadOutlined />}
            size="small"
            onClick={refresh}
            loading={busy}
            disabled={pending}
          >
            刷新核对
          </Button>
        </div>
        {product.variants.map((v, i) => (
          <div key={v.id} className="mc-variant">
            <div>
              <strong>{v.label}</strong>
              <small>{v.sku}</small>
            </div>
            <label>
              单价（元）
              <Input
                aria-label={v.sku + ' 单价'}
                inputMode="decimal"
                disabled={pending}
                value={draft.variants[i].price}
                onChange={(e) => update(i, 'price', e.target.value)}
              />
            </label>
            <label>
              可售库存
              <Input
                aria-label={v.sku + ' 库存'}
                inputMode="numeric"
                disabled={pending}
                value={draft.variants[i].stock}
                onChange={(e) => update(i, 'stock', e.target.value)}
              />
            </label>
          </div>
        ))}
      </div>
    </Drawer>
  )
}
