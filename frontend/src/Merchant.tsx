import { useEffect, useState } from 'react'
import {
  Alert,
  App,
  Button,
  Drawer,
  Empty,
  Input,
  Pagination,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tag,
  Timeline,
  Typography,
} from 'antd'
import {
  AppstoreOutlined,
  CopyOutlined,
  ExportOutlined,
  InboxOutlined,
  ReloadOutlined,
  SearchOutlined,
  ShoppingOutlined,
  TagsOutlined,
  TruckOutlined,
} from '@ant-design/icons'
import { api, formatTime, messageOf } from './api'
import { Loading } from './Loading'
import './merchant.css'
import { storefrontPath } from './site'
import { saleNames, type Sale } from './ticketTypes'

type Shop = { code: string; name: string }
type Variant = {
  id: string
  sku: string
  label: string
  price: number
  stock: number
}
type Product = {
  id: string
  code: string
  name: string
  description: string
  image: string
  category: string
  active: boolean
  variants: Variant[]
}
const states = {
  pending: ['待付款', 'default'],
  paid: ['待发货', 'orange'],
  shipped: ['已发货', 'blue'],
  completed: ['已完成', 'green'],
  cancelled: ['已取消', 'default'],
  refunded: ['已退款', 'default'],
} as const
type OrderState = keyof typeof states
type Order = {
  id: string
  after_sale?: Sale | null
  status: OrderState
  created_at: string
  subtotal: number
  discount: number
  total: number
  recipient: string
  address: string
  items: {
    name: string
    sku: string
    label: string
    image: string
    price: number
    quantity: number
  }[]
  events: { status: OrderState; created_at: string; note: string }[]
}
const currency = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
})
const money = (cents: number) => currency.format(cents / 100)
const matches = (q: string, values: string[]) =>
  values.some((v) => v.toLowerCase().includes(q.trim().toLowerCase()))
const stock = (product: Product) => product.variants.reduce((n, v) => n + v.stock, 0)
const priceRange = (product: Product) => {
  const prices = product.variants.map((v) => v.price)
  if (!prices.length) return '—'
  const low = Math.min(...prices),
    high = Math.max(...prices)
  return low === high ? money(low) : money(low) + ' – ' + money(high)
}

type Draft = ReturnType<typeof editProduct>
function editProduct(p: Product) {
  return {
    name: p.name,
    description: p.description,
    active: p.active,
    variants: p.variants.map((v) => ({
      price: (v.price / 100).toFixed(2),
      stock: String(v.stock),
    })),
  }
}

// Only submit changed fields. A price edit must never replace stock deducted by checkout.
export function productChanges(p: Product, d: Draft) {
  const name = d.name.trim(),
    description = d.description.trim()
  if (!name || !description) throw new Error('请填写商品名称和介绍。')
  const variants = p.variants.flatMap((v, i) => {
    const item = d.variants[i]
    const price = Math.round(Number(item.price) * 100),
      count = Number(item.stock)
    if (!/^\d+(\.\d{1,2})?$/.test(item.price) || price < 1 || price > 100000000)
      throw new Error(v.label + ' 的单价须在 0.01 至 1,000,000 元之间，最多两位小数。')
    if (!/^\d+$/.test(item.stock) || count > 1000000)
      throw new Error(v.label + ' 的库存须为 0 至 1,000,000 的整数。')
    if (price === v.price && count === v.stock) return []
    return [
      {
        id: v.id,
        ...(price !== v.price && { price }),
        ...(count !== v.stock && { stock: count, expected_stock: v.stock }),
      },
    ]
  })
  return {
    ...(name !== p.name && { name }),
    ...(description !== p.description && { description }),
    ...(d.active !== p.active && { active: d.active }),
    ...(variants.length > 0 && { variants }),
  }
}

function ProductEditor({
  product,
  save,
  close,
}: {
  product: Product
  save: (changes: ReturnType<typeof productChanges>) => Promise<void>
  close: () => void
}) {
  const [draft, setDraft] = useState(() => editProduct(product))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const update = (index: number, key: 'price' | 'stock', value: string) =>
    setDraft((prev) => ({
      ...prev,
      variants: prev.variants.map((v, i) => (i === index ? { ...v, [key]: value } : v)),
    }))
  async function submit() {
    if (pending) return
    setPending(true)
    setError('')
    try {
      const changes = productChanges(product, draft)
      if (Object.keys(changes).length) await save(changes)
      close()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setPending(false)
    }
  }
  return (
    <Drawer
      title="编辑商品与库存"
      open
      width="min(640px, 100vw)"
      onClose={() => {
        if (!pending) close()
      }}
      closable={!pending}
      footer={
        <div className="mc-footer">
          {error && (
            <Alert
              type="error"
              showIcon
              message={error}
              description="若库存已变化，请关闭编辑并刷新列表，再按最新库存调整。"
            />
          )}
          <Space>
            <Button disabled={pending} onClick={close}>
              取消
            </Button>
            <Button type="primary" loading={pending} onClick={submit}>
              保存修改
            </Button>
          </Space>
        </div>
      }
    >
      <div className="mc-edit">
        <div className="mc-line">
          <img src={product.image} alt="" />
          <div>
            <strong>{product.code}</strong>
            <small>{product.category}</small>
          </div>
        </div>
        <label>
          商品名称
          <Input
            maxLength={100}
            value={draft.name}
            disabled={pending}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        <label>
          商品介绍
          <Input.TextArea
            rows={4}
            maxLength={2000}
            value={draft.description}
            disabled={pending}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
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
            onChange={(active) => setDraft({ ...draft, active })}
          />
        </div>
        <strong>规格与库存</strong>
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

function OrderTag({ status }: { status: OrderState }) {
  return <Tag color={states[status][1]}>{states[status][0]}</Tag>
}

function OrderDetail({
  order,
  ship,
  close,
}: {
  order: Order
  ship: () => Promise<void>
  close: () => void
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function send() {
    if (pending) return
    setPending(true)
    setError('')
    try {
      await ship()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setPending(false)
    }
  }
  return (
    <Drawer
      title="订单详情"
      width="min(580px, 100vw)"
      open
      onClose={() => {
        if (!pending) close()
      }}
      closable={!pending}
      footer={
        order.status === 'paid' && (
          <div className="mc-footer">
            {error && (
              <Alert
                type="error"
                showIcon
                message={error}
                description="可重试发货，或关闭详情并刷新订单状态。"
              />
            )}
            <Popconfirm
              title="确认模拟发货？"
              description="顾客将看到发货记录，无需寄送实物。"
              onConfirm={send}
              okText="确认发货"
              cancelText="取消"
            >
              <Button type="primary" loading={pending}>
                模拟发货
              </Button>
            </Popconfirm>
          </div>
        )
      }
    >
      <div className="mc-order">
        <div className="mc-between">
          <OrderTag status={order.status} />
          <small>{formatTime(order.created_at)}</small>
        </div>
        <Typography.Text copyable>{order.id}</Typography.Text>
        <h3>模拟收货信息</h3>
        <p>
          {order.recipient} · {order.address}
        </p>
        {order.after_sale && (
          <Alert
            type="info"
            message={
              (order.after_sale.kind === 'return' ? '退货' : '换货') +
              ' · ' +
              saleNames[order.after_sale.status]
            }
            action={
              <Button href={'#/tickets?ticket=' + encodeURIComponent(order.after_sale.ticket_id)}>
                查看售后工单
              </Button>
            }
          />
        )}
        <h3>订单商品</h3>
        {order.items.map((item) => (
          <div key={item.sku} className="mc-line">
            <img src={item.image} alt="" />
            <div>
              <strong>{item.name}</strong>
              <small>
                {item.label} · {item.sku}
              </small>
            </div>
            <span>
              {money(item.price)} × {item.quantity}
            </span>
          </div>
        ))}
        <dl className="mc-totals">
          <div>
            <dt>商品小计</dt>
            <dd>{money(order.subtotal)}</dd>
          </div>
          <div>
            <dt>优惠</dt>
            <dd>−{money(order.discount)}</dd>
          </div>
          <div>
            <dt>订单金额</dt>
            <dd>
              <strong>{money(order.total)}</strong>
            </dd>
          </div>
        </dl>
        <h3>订单与模拟物流</h3>
        <Timeline
          items={order.events.map((event) => ({
            color: event.status === 'cancelled' || event.status === 'refunded' ? 'gray' : 'green',
            children: (
              <>
                <strong>{states[event.status][0]}</strong>
                <small>{formatTime(event.created_at)}</small>
                <p>{event.note}</p>
              </>
            ),
          }))}
        />
      </div>
    </Drawer>
  )
}

function Line({ image, title, note }: { image: string; title: string; note: string }) {
  return (
    <div className="mc-line">
      <img src={image} alt="" loading="lazy" />
      <div>
        <strong>{title}</strong>
        <small>{note}</small>
      </div>
    </div>
  )
}

// The overview covers the whole shop. State filters below reflect the current search.
function ShopOverview({
  orders,
  sales,
  goods,
}: {
  orders: boolean
  sales: Order[]
  goods: Product[]
}) {
  const queued = sales.filter((order) => order.status === 'paid')
  const variants = goods.filter((p) => p.active).flatMap((p) => p.variants)
  const stats = orders
    ? [
        {
          title: '待发商品',
          amount: queued.reduce(
            (total, order) => total + order.items.reduce((n, i) => n + i.quantity, 0),
            0,
          ),
          unit: '件',
          icon: TruckOutlined,
        },
        { title: '待发订单', amount: queued.length, unit: '单', icon: InboxOutlined },
        {
          title: '运输中',
          amount: sales.filter((o) => o.status === 'shipped').length,
          unit: '单',
          icon: ShoppingOutlined,
        },
      ]
    : [
        {
          title: '可售库存',
          amount: variants.reduce((total, v) => total + v.stock, 0),
          unit: '件',
          icon: InboxOutlined,
        },
        { title: '上架规格', amount: variants.length, unit: '个', icon: AppstoreOutlined },
        {
          title: '缺货规格',
          amount: variants.filter((v) => v.stock === 0).length,
          unit: '个',
          icon: TagsOutlined,
        },
      ]
  return (
    <dl className="mc-overview" aria-label={orders ? '全店发货概览' : '全店库存概览'}>
      {stats.map(({ title, amount, unit, icon: Icon }) => (
        <div key={title}>
          <dt>
            <Icon aria-hidden />
            {title}
          </dt>
          <dd>
            {amount.toLocaleString('zh-CN')} <span>{unit}</span>
          </dd>
        </div>
      ))}
    </dl>
  )
}

const perPage = 12
export default function Merchant({ shopId, orders }: { shopId: string; orders: boolean }) {
  const { message } = App.useApp()
  const base = 'merchant/' + encodeURIComponent(shopId)
  const scope = base + (orders ? '/orders' : '/products')
  const [loaded, setLoaded] = useState<{ shop: Shop; scope: string }>()
  const shop = loaded?.scope === scope ? loaded.shop : undefined
  const [goods, setGoods] = useState<Product[]>([])
  const [sales, setSales] = useState<Order[]>([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [rev, setRev] = useState(0)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('')
  const [category, setCategory] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    const get = <T,>(path: string) => api<T>(path, 'GET', undefined, abort.signal)
    setBusy(true)
    setError('')
    Promise.all([
      get<Shop>(base),
      orders
        ? get<Order[]>(scope).then((sales) => ({ sales, goods: [] }))
        : get<Product[]>(scope).then((goods) => ({
            goods,
            sales: [],
          })),
    ])
      .then(([s, rows]) => {
        if (abort.signal.aborted) return
        setLoaded({ shop: s, scope })
        setSales(rows.sales)
        setGoods(rows.goods)
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(messageOf(e))
      })
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false)
      })
    return () => abort.abort()
  }, [base, orders, rev, scope])
  const refresh = () => setRev((v) => v + 1)
  useEffect(() => {
    if (!orders || selected || busy) return
    // A merchant may have just placed a test order in a separate storefront tab.
    // Keep open shipment confirmations intact.
    const onFocus = () => setRev((v) => v + 1)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [orders, selected, busy])
  const link = storefrontPath(shop?.code)
  const categories = Array.from(new Set(goods.map((p) => p.category)))
  const searched = goods.filter(
    (p) =>
      (!category || category === p.category) &&
      matches(q, [p.name, p.code, ...p.variants.flatMap((v) => [v.label, v.sku])]),
  )
  const found = sales.filter((o) =>
    matches(q, [o.id, o.recipient, ...o.items.flatMap((i) => [i.name, i.sku])]),
  )
  const visible = (p: Product, key: string) =>
    key === 'sold'
      ? p.active && stock(p) === 0
      : key === 'active'
        ? p.active && stock(p) > 0
        : key === 'hidden'
          ? !p.active
          : true
  const products = searched.filter((p) => visible(p, filter))
  const ordersList = found.filter((o) => !filter || o.status === filter)
  const count = orders ? ordersList.length : products.length
  const current = Math.max(1, Math.min(page, Math.ceil(count / perPage)))
  const start = (current - 1) * perPage
  const edit = shop && goods.find((p) => p.id === selected)
  const detail = shop && sales.find((o) => o.id === selected)
  const tabs = orders
    ? [['', '全部'], ...Object.entries(states).map(([key, [label]]) => [key, label])]
    : [
        ['', '全部'],
        ['active', '在售'],
        ['hidden', '已下架'],
        ['sold', '已售罄'],
      ]
  return (
    <section className="page mc">
      <div className="page-head">
        <div>
          <h1>{orders ? '订单管理' : '商品与库存'}</h1>
          <p>
            {orders
              ? '查看本店模拟订单，核对收货信息并处理发货。'
              : '按规格维护售价和库存。保存后，商城会同步显示最新信息。'}
          </p>
        </div>
        {link && (
          <Space wrap>
            <Button
              icon={<CopyOutlined />}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(new URL(link, location.origin).href)
                  message.success('已复制店铺链接')
                } catch {
                  message.error('复制失败，请打开商城后复制地址栏链接。')
                }
              }}
            >
              复制店铺链接
            </Button>
            <Button
              type="primary"
              icon={<ExportOutlined />}
              href={link}
              target="_blank"
              rel="noopener noreferrer"
            >
              打开商城
            </Button>
          </Space>
        )}
      </div>
      {!error && shop && (orders ? sales.length > 0 : goods.length > 0) && (
        <ShopOverview orders={orders} sales={sales} goods={goods} />
      )}
      <div className="panel">
        <div className="mc-controls">
          <Input
            allowClear
            prefix={<SearchOutlined />}
            aria-label={orders ? '搜索订单' : '搜索商品'}
            placeholder={orders ? '订单号、收件人、商品或 SKU' : '商品名称、货号、规格或 SKU'}
            value={q}
            onChange={(e) => {
              setQ(e.target.value)
              setPage(1)
            }}
          />
          {!orders && (
            <Select
              aria-label="商品分类"
              value={category}
              options={[
                { value: '', label: '全部分类' },
                ...categories.map((value) => ({ value, label: value })),
              ]}
              onChange={(value) => {
                setCategory(value)
                setPage(1)
              }}
            />
          )}
          <Button icon={<ReloadOutlined />} loading={busy} onClick={refresh}>
            刷新
          </Button>
        </div>
        {error ? (
          <Alert
            type="error"
            showIcon
            message="无法加载店铺数据"
            description={error}
            action={<Button onClick={refresh}>重试</Button>}
          />
        ) : !shop ? (
          <Loading variant="table" label={orders ? '正在加载订单…' : '正在加载商品与库存…'} />
        ) : (
          <>
            <div className="mc-tabs" role="group" aria-label="按状态筛选">
              {tabs.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={filter === key}
                  onClick={() => {
                    setFilter(key)
                    setPage(1)
                  }}
                >
                  {label}{' '}
                  <span>
                    {orders
                      ? found.filter((o) => !key || o.status === key).length
                      : searched.filter((p) => visible(p, key)).length}
                  </span>
                </button>
              ))}
            </div>
            {!count ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  orders && !sales.length
                    ? `「${shop?.name}」还没有订单。点击「打开商城」进入本店下单，其他店铺的订单不会显示在这里。`
                    : '没有匹配的记录，请调整搜索或筛选条件。'
                }
              />
            ) : (
              <table
                className="mc-table"
                aria-busy={busy}
                aria-label={orders ? '订单列表' : '商品列表'}
              >
                <thead>
                  <tr>
                    {(orders
                      ? ['订单商品', '订单号与时间', '订单金额', '收件人', '状态', '操作']
                      : ['商品', '分类', '售价', '可售库存', '状态', '操作']
                    ).map((t) => (
                      <th key={t} scope="col">
                        {t}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {orders
                    ? ordersList.slice(start, start + perPage).map((o) => (
                        <tr key={o.id}>
                          <td>
                            <Line
                              image={o.items[0].image}
                              title={o.items[0].name}
                              note={
                                o.items[0].label +
                                ' · 共 ' +
                                o.items.reduce((n, v) => n + v.quantity, 0) +
                                ' 件'
                              }
                            />
                          </td>
                          <td data-label="订单">
                            <span className="mc-id">{o.id}</span>
                            <small>{formatTime(o.created_at)}</small>
                          </td>
                          <td data-label="订单金额">{money(o.total)}</td>
                          <td data-label="收件人">{o.recipient}</td>
                          <td data-label="状态">
                            <OrderTag status={o.status} />
                            {o.after_sale && (
                              <small>
                                <a
                                  href={
                                    '#/tickets?ticket=' + encodeURIComponent(o.after_sale.ticket_id)
                                  }
                                >
                                  {o.after_sale.kind === 'return' ? '退货' : '换货'} ·{' '}
                                  {saleNames[o.after_sale.status]}
                                </a>
                              </small>
                            )}
                          </td>
                          <td>
                            <Button
                              type={o.status === 'paid' ? 'primary' : 'default'}
                              disabled={busy}
                              onClick={() => setSelected(o.id)}
                            >
                              {o.status === 'paid' ? '处理发货' : '查看详情'}
                            </Button>
                          </td>
                        </tr>
                      ))
                    : products.slice(start, start + perPage).map((p) => (
                        <tr key={p.id}>
                          <td>
                            <Line
                              image={p.image}
                              title={p.name}
                              note={p.code + ' · ' + p.variants.length + ' 个规格'}
                            />
                          </td>
                          <td data-label="分类">{p.category}</td>
                          <td data-label="售价">{priceRange(p)}</td>
                          <td data-label="可售库存">{stock(p)} 件</td>
                          <td data-label="状态">
                            {!p.active ? (
                              <Tag>已下架</Tag>
                            ) : stock(p) ? (
                              <Tag color="green">已上架</Tag>
                            ) : (
                              <Tag color="orange">已售罄</Tag>
                            )}
                          </td>
                          <td>
                            <Button disabled={busy} onClick={() => setSelected(p.id)}>
                              编辑商品
                            </Button>
                          </td>
                        </tr>
                      ))}
                </tbody>
              </table>
            )}
            <Pagination
              className="mc-pagination"
              hideOnSinglePage
              responsive
              current={current}
              total={count}
              pageSize={perPage}
              showSizeChanger={false}
              onChange={setPage}
            />
          </>
        )}
      </div>
      {edit && (
        <ProductEditor
          product={edit}
          close={() => setSelected('')}
          save={async (changes) => {
            const updated = await api<Product>(
              base + '/products/' + encodeURIComponent(edit.id),
              'PATCH',
              changes,
            )
            setGoods((rows) => rows.map((p) => (p.id === updated.id ? updated : p)))
            message.success('商品已更新')
          }}
        />
      )}
      {detail && (
        <OrderDetail
          order={detail}
          close={() => setSelected('')}
          ship={async () => {
            const updated = await api<Order>(
              base + '/orders/' + encodeURIComponent(detail.id) + '/ship',
              'POST',
            )
            setSales((rows) => rows.map((o) => (o.id === updated.id ? updated : o)))
            message.success('模拟发货成功，顾客可查看物流进度。')
          }}
        />
      )}
    </section>
  )
}
