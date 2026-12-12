import { useEffect, useRef, useState } from 'react'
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
  Tag,
  Timeline,
  Typography,
} from 'antd'
import {
  AppstoreOutlined,
  ArrowLeftOutlined,
  CopyOutlined,
  DollarOutlined,
  EnvironmentOutlined,
  ExportOutlined,
  InboxOutlined,
  ProfileOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SearchOutlined,
  ShoppingOutlined,
  TagsOutlined,
  TruckOutlined,
} from '@ant-design/icons'
import { api, messageOf } from './api'
import { Loading } from './Loading'
import { storefrontPath } from './site'
import { saleNames } from './ticketTypes'
import { navigate, splitHash, useAddress } from './navigation'
import {
  type Product,
  type Order,
  type OrderState,
  type Shop,
  stock,
  money,
  priceRange,
  matches,
  merchantDay,
  merchantTime,
  isSale,
  states,
  orderMatch,
  productMatch,
  listFilters,
  listAddress,
} from './MerchantData'
import { ProductEditor } from './MerchantEditor'
import './merchant.css'
export { productChanges } from './MerchantData'

function OrderTag({ status }: { status: OrderState }) {
  return <Tag color={states[status][1]}>{states[status][0]}</Tag>
}

function OrderDetail({
  order,
  ship,
  close,
  busy,
  refresh,
  failed,
}: {
  order: Order
  ship: () => Promise<void>
  close: () => void
  busy: boolean
  refresh: () => void
  failed: string
}) {
  const locked = useRef(false)
  const statusLine = useRef<HTMLDivElement>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function send() {
    if (locked.current || busy || failed || order.status !== 'paid') return
    locked.current = true
    setPending(true)
    setError('')
    try {
      await ship()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      locked.current = false
      setPending(false)
      // The confirmation lives outside the drawer and its trigger disappears on success.
      statusLine.current?.focus()
    }
  }
  return (
    <Drawer
      title="订单详情"
      rootClassName="mc-drawer"
      extra={
        <Button
          size="small"
          icon={<ReloadOutlined />}
          onClick={() => {
            setError('')
            refresh()
          }}
          loading={busy}
          disabled={pending}
        >
          刷新状态
        </Button>
      }
      width="min(580px, 100vw)"
      open
      onClose={() => {
        if (!pending) close()
      }}
      closable={!pending}
      footer={
        order.status === 'paid' && (
          <div className="mc-footer">
            <div className="mc-between">
              <small>核对商品与收货信息后发货</small>
              <Popconfirm
                title="确认模拟发货？"
                styles={{ root: { maxWidth: 'min(336px, calc(100vw - 24px))' } }}
                description={
                  <>
                    订单尾号 {order.id.slice(-8)} · 共{' '}
                    {order.items.reduce((n, item) => n + item.quantity, 0)} 件 ·{' '}
                    {money(order.total)}。确认后顾客可查看模拟物流，无需寄送实物。
                  </>
                }
                onConfirm={send}
                okText="确认发货"
                cancelText="取消"
              >
                <Button type="primary" disabled={busy || !!failed || !!error} loading={pending}>
                  模拟发货
                </Button>
              </Popconfirm>
            </div>
          </div>
        )
      }
    >
      <div className="mc-order">
        {(failed || error) && (
          <Alert
            type="error"
            showIcon
            message={failed || error}
            description="请刷新状态并核对结果，避免重复发货。"
          />
        )}
        <div className="mc-between" tabIndex={-1} ref={statusLine}>
          <OrderTag status={order.status} />
          <small>{merchantTime(order.created_at)}</small>
        </div>
        <Typography.Text copyable>{order.id}</Typography.Text>
        <h3>
          <EnvironmentOutlined /> 模拟收货信息
        </h3>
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
        <h3>
          <ShoppingOutlined /> 订单商品
        </h3>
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
        <h3>
          <TruckOutlined /> 订单与模拟物流
        </h3>
        <Timeline
          items={order.events.map((event) => ({
            color: event.status === 'cancelled' || event.status === 'refunded' ? 'gray' : 'green',
            children: (
              <>
                <strong>{states[event.status][0]}</strong>
                <small>{merchantTime(event.created_at)}</small>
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

function Results({ orders, sales, goods }: { orders: boolean; sales: Order[]; goods: Product[] }) {
  const variants = goods.filter((p) => p.active).flatMap((p) => p.variants)
  const paid = sales.filter(isSale)
  const refunded = sales.filter((o) => o.status === 'refunded')
  const total = (rows: Order[]) => money(rows.reduce((sum, row) => sum + row.total, 0))
  const stats = orders
    ? [
        {
          title: '订单数',
          amount: sales.length.toLocaleString('zh-CN'),
          unit: '单',
          icon: ProfileOutlined,
        },
        {
          title: '实收销售额',
          amount: total(paid),
          unit: paid.length + ' 单',
          icon: DollarOutlined,
        },
        {
          title: '已退金额',
          amount: total(refunded),
          unit: refunded.length + ' 单',
          icon: RollbackOutlined,
        },
      ]
    : [
        {
          title: '商品数',
          amount: goods.length.toLocaleString('zh-CN'),
          unit: '款',
          icon: AppstoreOutlined,
        },
        {
          title: '可售库存',
          amount: variants.reduce((sum, row) => sum + row.stock, 0).toLocaleString('zh-CN'),
          unit: '件',
          icon: InboxOutlined,
        },
        {
          title: '缺货规格',
          amount: variants.filter((v) => v.stock === 0).length.toLocaleString('zh-CN'),
          unit: '个',
          icon: TagsOutlined,
        },
      ]
  return (
    <dl className="mc-overview" aria-label="筛选结果汇总">
      {stats.map(({ title, amount, unit, icon: Icon }) => (
        <div key={title}>
          <dt>
            <Icon aria-hidden />
            {title}
          </dt>
          <dd>
            {amount}
            <span>{unit}</span>
          </dd>
        </div>
      ))}
    </dl>
  )
}

type Props = { shopId: string; orders: boolean; query?: string; userId?: string }
const perPage = 12
export default function Merchant(props: Props) {
  return (
    <MerchantList key={JSON.stringify([props.userId, props.shopId, props.orders])} {...props} />
  )
}

function MerchantList({ shopId, orders, query, userId }: Props) {
  const { message } = App.useApp()
  const base = 'merchant/' + encodeURIComponent(shopId)
  const scope = base + (orders ? '/orders' : '/products')
  const [shop, setShop] = useState<Shop>()
  const [goods, setGoods] = useState<Product[]>([])
  const [sales, setSales] = useState<Order[]>([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [rev, setRev] = useState(0)
  const address = useAddress()
  const route = splitHash(address.hash)
  const raw = query ?? (route.path === (orders ? '/orders' : '/products') ? route.query : '')
  const { q, status, category, selected, page, start, end, invalid, overview } = listFilters(
    raw,
    orders,
  )
  const idKey = orders ? 'order' : 'product'
  const rowsRef = useRef<HTMLDivElement>(null)
  const mounted = useRef(false)
  const detailLink = useRef('')
  const refresh = () => setRev((v) => v + 1)
  const updated = useRef(0)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    const ctrl = new AbortController()
    const revision = updated.current
    const get = <T,>(path: string) => api<T>(path, 'GET', undefined, ctrl.signal)
    setBusy(true)
    setError('')
    Promise.all([
      get<Shop>(base),
      orders
        ? get<Order[]>(scope).then((sales) => ({ sales, goods: [] }))
        : get<Product[]>(scope).then((goods) => ({ goods, sales: [] })),
    ])
      .then(([s, rows]) => {
        if (ctrl.signal.aborted || revision !== updated.current) return
        if (!s || !Array.isArray(rows.goods) || !Array.isArray(rows.sales))
          throw new Error('店铺数据不完整，请稍后重试。')
        setShop(s)
        setSales(rows.sales)
        setGoods(rows.goods)
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(messageOf(e))
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setBusy(false)
      })
    return () => ctrl.abort()
  }, [base, orders, scope, rev])
  useEffect(() => {
    if (!orders || busy || sales.some((row) => row.id === selected)) return
    // Avoid refreshing underneath an active shipment confirmation.
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [orders, selected, busy, sales])
  const link = storefrontPath(shop?.code)
  const categories = Array.from(new Set(goods.map((p) => p.category)))
  const searched = goods.filter(
    (p) =>
      (!category || category === p.category) &&
      matches(q, [p.name, p.code, ...p.variants.flatMap((v) => [v.label, v.sku])]),
  )
  const found = sales.filter((o) => {
    const day = merchantDay(o.created_at)
    return (
      (!start || day >= start) &&
      (!end || day <= end) &&
      matches(q, [
        o.id,
        o.recipient,
        ...o.items.flatMap((item) => [item.name, item.label, item.sku]),
      ])
    )
  })
  const products = searched.filter((p) => productMatch(p, status))
  const ordersList = found.filter((o) => orderMatch(o, status))
  const count = orders ? ordersList.length : products.length
  const target = selected
    ? (orders ? ordersList : products).findIndex((row) => row.id === selected)
    : -1
  const current =
    target >= 0
      ? Math.floor(target / perPage) + 1
      : Math.max(1, Math.min(page, Math.ceil(count / perPage)))
  const offset = (current - 1) * perPage
  const edit = shop && goods.find((p) => p.id === selected)
  const detail = shop && sales.find((o) => o.id === selected)
  const tabs = orders
    ? [
        ['', '全部'],
        ['sales', '已实收'],
        ...Object.entries(states).map(([key, [label]]) => [key, label]),
      ]
    : [
        ['', '全部'],
        ['active', '在售'],
        ['sold', '已售罄'],
        ['hidden', '已下架'],
      ]
  const filtered = !!(status || q || start || end || category)
  function filter(patch: Record<string, string>, replace = false) {
    navigate(listAddress(orders, raw, { [idKey]: '', page: 1, ...patch }), replace)
  }
  function openRow(id: string) {
    const to = listAddress(orders, raw, { [idKey]: id })
    detailLink.current = to
    navigate(to)
  }
  function closeRow() {
    if (!mounted.current || splitHash(location.hash).path !== (orders ? '/orders' : '/products'))
      return
    const active = new URLSearchParams(splitHash(location.hash).query).get(idKey)
    if (active !== selected) return
    if (detailLink.current && detailLink.current === location.hash) history.back()
    else navigate(listAddress(orders, raw, { [idKey]: '', page: current }), true)
    detailLink.current = ''
  }
  function changePage(next: number) {
    navigate(listAddress(orders, raw, { [idKey]: '', page: next }))
    rowsRef.current?.scrollIntoView?.({ block: 'start' })
  }
  const clear = () => navigate(orders ? '#/orders' : '#/products')
  return (
    <section className="page mc" data-orders={orders}>
      <div className="page-head">
        <div>
          <a className="mc-crumb" href={overview}>
            <ArrowLeftOutlined /> 运营概览
          </a>
          <h1>{orders ? '订单管理' : '商品与库存'}</h1>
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

      {shop && !error && !invalid && (
        <Results orders={orders} sales={ordersList} goods={products} />
      )}
      <div ref={rowsRef} className="panel">
        <div className="mc-controls">
          <Input
            allowClear
            prefix={<SearchOutlined />}
            aria-label={orders ? '搜索订单' : '搜索商品'}
            placeholder={orders ? '订单号、收件人、商品或 SKU' : '商品名称、货号、规格或 SKU'}
            maxLength={100}
            value={q}
            onChange={(e) => filter({ q: e.target.value }, true)}
          />
          {orders ? (
            <div className="mc-dates" role="group" aria-label="按北京时间筛选下单日期">
              <label>
                <input
                  type="date"
                  aria-label="下单开始日期"
                  value={start}
                  max={end || undefined}
                  onChange={(e) => filter({ start: e.target.value })}
                />
                {!start && <span aria-hidden>开始日期</span>}
              </label>
              <span>至</span>
              <label>
                <input
                  type="date"
                  aria-label="下单结束日期"
                  value={end}
                  min={start || undefined}
                  onChange={(e) => filter({ end: e.target.value })}
                />
                {!end && <span aria-hidden>结束日期</span>}
              </label>
            </div>
          ) : (
            <Select
              aria-label="商品分类"
              value={category}
              options={[
                { value: '', label: '全部分类' },
                ...categories.map((value) => ({ value, label: value })),
              ]}
              onChange={(value) => filter({ category: value })}
            />
          )}
          <Space className="mc-actions">
            {filtered && (
              <Button type="text" onClick={clear}>
                重置
              </Button>
            )}
            <Button aria-label="刷新" icon={<ReloadOutlined />} loading={busy} onClick={refresh}>
              <span className="mc-refresh-label">刷新</span>
            </Button>
          </Space>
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
        ) : invalid ? (
          <Alert
            type="warning"
            showIcon
            message={invalid}
            action={<Button onClick={clear}>清除筛选</Button>}
          />
        ) : (
          <>
            <div className="mc-tabs" role="group" aria-label="按状态筛选">
              {tabs.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={status === key}
                  onClick={() => filter({ status: key })}
                >
                  {label}{' '}
                  <span>
                    {orders
                      ? found.filter((o) => orderMatch(o, key)).length
                      : searched.filter((p) => productMatch(p, key)).length}
                  </span>
                </button>
              ))}
            </div>
            <div className="mc-note">
              <strong aria-live="polite">
                {count
                  ? '显示 ' +
                    (offset + 1) +
                    '–' +
                    Math.min(count, offset + perPage) +
                    ' / ' +
                    count +
                    ' 条'
                  : '共 0 条'}
              </strong>
              <span>
                {orders
                  ? '按北京时间下单日筛选，实收含待发货、已发货、已完成，扣除已退款订单。'
                  : '库存按筛选结果中的上架规格汇总。'}
              </span>
            </div>
            {selected && !edit && !detail && (
              <Alert
                type="warning"
                showIcon
                message={orders ? '当前店铺未找到该订单。' : '当前店铺未找到该商品。'}
                action={<Button onClick={closeRow}>返回列表</Button>}
              />
            )}
            {!count ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  orders && !sales.length
                    ? `「${shop?.name}」还没有订单。点击「打开商城」进入本店下单，其他店铺的订单不会显示在这里。`
                    : '没有匹配的记录，请调整搜索或筛选条件。'
                }
              >
                {filtered && <Button onClick={clear}>查看全部</Button>}
              </Empty>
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
                    ? ordersList.slice(offset, offset + perPage).map((o) => (
                        <tr key={o.id} data-selected={selected === o.id}>
                          <td>
                            <Line
                              image={o.items[0]?.image || ''}
                              title={o.items[0]?.name || '订单商品'}
                              note={
                                (o.items[0]?.label || '—') +
                                ' · 共 ' +
                                o.items.reduce((n, v) => n + v.quantity, 0) +
                                ' 件'
                              }
                            />
                          </td>
                          <td data-label="订单">
                            <span className="mc-id" title={o.id}>
                              {o.id}
                            </span>
                            <small>{merchantTime(o.created_at)}</small>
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
                              onClick={() => openRow(o.id)}
                            >
                              {o.status === 'paid' ? '处理发货' : '查看详情'}
                            </Button>
                          </td>
                        </tr>
                      ))
                    : products.slice(offset, offset + perPage).map((p) => (
                        <tr key={p.id} data-selected={selected === p.id}>
                          <td>
                            <Line
                              image={p.image}
                              title={p.name}
                              note={p.code + ' · ' + p.variants.length + ' 个规格'}
                            />
                          </td>
                          <td data-label="分类">{p.category}</td>
                          <td data-label="售价">{priceRange(p)}</td>
                          <td data-label="可售库存">
                            <span className="mc-stock" data-zero={!stock(p)}>
                              {stock(p)} 件
                            </span>
                          </td>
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
                            <Button disabled={busy} onClick={() => openRow(p.id)}>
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
              onChange={changePage}
            />
          </>
        )}
      </div>

      {!invalid && edit && (
        <ProductEditor
          key={edit.id}
          latest={edit}
          cacheKey={userId ? 'merchant:draft:' + JSON.stringify([userId, shopId, edit.id]) : ''}
          close={closeRow}
          refresh={refresh}
          busy={busy}
          failed={error}
          save={async (changes) => {
            const result = await api<Product>(
              base + '/products/' + encodeURIComponent(edit.id),
              'PATCH',
              changes,
            )
            if (result.id !== edit.id) throw new Error('商品信息不一致，请刷新核对。')
            if (!mounted.current) return
            updated.current++
            setGoods((rows) => rows.map((p) => (p.id === result.id ? result : p)))
            message.success('商品已更新')
          }}
        />
      )}
      {!invalid && detail && (
        <OrderDetail
          key={detail.id}
          order={detail}
          close={closeRow}
          refresh={refresh}
          busy={busy}
          failed={error}
          ship={async () => {
            const result = await api<Order>(
              base + '/orders/' + encodeURIComponent(detail.id) + '/ship',
              'POST',
            )
            if (result.id !== detail.id || result.status !== 'shipped')
              throw new Error('未能确认发货结果，请刷新核对。')
            if (!mounted.current) return
            updated.current++
            setSales((rows) => rows.map((o) => (o.id === result.id ? result : o)))
            message.success('模拟发货成功，顾客可查看物流进度。')
          }}
        />
      )}
    </section>
  )
}
