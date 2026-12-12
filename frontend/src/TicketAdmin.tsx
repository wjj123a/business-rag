import { useEffect, useRef, useState } from 'react'
import { Alert, App, Button, Empty, Input, Pagination, Select, Spin, Tabs, Tag } from 'antd'
import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  FileSearchOutlined,
  InboxOutlined,
  MessageOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { api, formatTime, messageOf } from './api'
import TicketDetail from './TicketDetail'
import { CandidateDetail, CandidateEditor } from './TicketReview'
import TicketStats from './TicketStats'
import {
  candidateNames,
  colors,
  reasons,
  saleNames,
  scope,
  short,
  ticketNames,
  type Candidate,
  type Cluster,
  type Product,
  type Save,
  type Ticket,
} from './ticketTypes'
import './ticketAdmin.css'

type Board = {
  tickets: Ticket[]
  candidates: Candidate[]
  products: Product[]
}
type Tab = 'tickets' | 'candidates' | 'stats'
type Editing = { ticket: Ticket; source?: Candidate }
const shortcutIcons = [InboxOutlined, MessageOutlined, FileSearchOutlined, CheckCircleOutlined]
const pageSize = 10
const options = (all: string, labels: Record<string, string>) => [
  { value: '', label: all },
  ...Object.entries(labels).map(([value, label]) => ({ value, label })),
]

export default function TicketAdmin({ shopId, query = '' }: { shopId: string; query?: string }) {
  const { message } = App.useApp()
  const merchant = 'merchant/' + encodeURIComponent(shopId) + '/'
  const root = merchant + 'guide'
  const params = new URLSearchParams(query)
  const initialId = params.get('candidate') || params.get('ticket') || ''
  const [tab, setTab] = useState<Tab>(params.has('candidate') ? 'candidates' : 'tickets')
  const [selected, select] = useState(initialId)
  const [data, setData] = useState<Board>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, reload] = useState(0)
  const [saving, setSaving] = useState(false)
  const writing = useRef(false)
  const [search, setSearch] = useState(''),
    [status, setStatus] = useState(() => {
      const filter = params.get('status') || ''
      return !initialId && !params.has('candidate') && Object.hasOwn(ticketNames, filter)
        ? filter
        : ''
    }),
    [kind, setKind] = useState('')
  const [cluster, setCluster] = useState<Cluster>()
  const [page, setPage] = useState(1),
    [days, setDays] = useState(7)
  const [editing, edit] = useState<Editing>()
  useEffect(() => {
    const ctrl = new AbortController()
    const read = <T,>(path: string) => api<T>(path, 'GET', undefined, ctrl.signal)
    setLoading(true)
    setError('')
    Promise.all([
      read<Ticket[]>(root + '/tickets'),
      read<Candidate[]>(root + '/candidates'),
      read<Product[]>(merchant + 'products'),
    ])
      .then(([tickets, candidates, products]) => {
        if (!ctrl.signal.aborted) setData({ tickets, candidates, products })
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(messageOf(e))
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false)
      })
    return () => ctrl.abort()
  }, [merchant, root, revision])

  const save: Save = async (path, body, notice, after) => {
    if (writing.current) return false
    writing.current = true
    setSaving(true)
    setError('')
    try {
      const result = await api<unknown>(merchant + path, 'POST', body)
      message.success(notice)
      // Keep the edited record in view even if its new status removes it from a filter.
      if (after) after(result)
      else if (item) {
        select(item.id)
        setStatus('')
        setSearch('')
      }
      setLoading(true)
      reload((x) => x + 1)
      return true
    } catch (e) {
      const msg = messageOf(e)
      setError(msg)
      message.error(msg)
      return false
    } finally {
      writing.current = false
      setSaving(false)
    }
  }
  const reset = () => {
    select('')
    setPage(1)
  }
  function open(next: Tab, id = '', filter = '', group?: Cluster) {
    setTab(next)
    setSearch('')
    setStatus(filter)
    setKind('')
    setCluster(group)
    select(id)
    setPage(1)
  }
  const busy = saving || loading
  const header = (
    <div className="page-head">
      <div>
        <h1>工单与知识改进</h1>
        <p>跟进顾客问题，将可复用的答复整理成公开知识。</p>
      </div>
      <div className="tk-actions">
        <Button href="#/guide">对客知识与素材</Button>
        <Button
          icon={<ReloadOutlined />}
          loading={loading}
          disabled={saving}
          onClick={() => reload((x) => x + 1)}
        >
          刷新
        </Button>
      </div>
    </div>
  )
  const warning = error && (
    <Alert showIcon type="error" message={error} description="可刷新后核对最新处理状态。" />
  )
  if (!data)
    return (
      <section className="page tk">
        {header}
        {warning || <Spin />}
      </section>
    )
  const { tickets, candidates, products } = data
  const reviewing = tab === 'candidates'
  const summaries: [string, number, Tab, string][] = [
    ['待受理工单', tickets.filter((t) => t.status === 'open').length, 'tickets', 'open'],
    ['处理中工单', tickets.filter((t) => t.status === 'active').length, 'tickets', 'active'],
    [
      '待审核答案',
      candidates.filter((c) => c.status === 'pending').length,
      'candidates',
      'pending',
    ],
    [
      '已发布答案',
      candidates.filter((c) => c.status === 'published').length,
      'candidates',
      'published',
    ],
  ]
  const needle = search.trim().toLowerCase()
  const groupIds = cluster && new Set(cluster.ticket_ids)
  const labels = reviewing ? candidateNames : ticketNames
  const rows: (Ticket | Candidate)[] = reviewing ? candidates : tickets
  const filtered = rows.filter((row) => {
    if (status && row.status !== status) return false
    if ('question' in row) {
      if ((kind && row.kind !== kind) || (groupIds && !groupIds.has(row.id))) return false
      return [
        row.id,
        row.question,
        row.assignee,
        row.feedback?.reason,
        row.after_sale?.order_id,
        ...row.messages.map((m) => m.text),
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle)
    }
    return [
      row.id,
      row.ticket_id,
      row.title,
      row.text,
      row.author,
      row.reviewer,
      scope(products, row.product_id),
    ]
      .join(' ')
      .toLowerCase()
      .includes(needle)
  })
  const index = filtered.findIndex((row) => row.id === selected)
  const current =
    index >= 0
      ? Math.floor(index / pageSize) + 1
      : Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)))
  const visible = filtered.slice((current - 1) * pageSize, current * pageSize)
  // A missing deep link must never silently send the next action to a different ticket.
  const item = selected ? filtered[index] : visible[0]
  const sourceTicket =
    item && ('ticket_id' in item ? tickets.find((t) => t.id === item.ticket_id) : item)
  const versions = candidates
    .filter((c) => c.ticket_id === sourceTicket?.id)
    .sort((a, b) => b.version - a.version)
  const revise = () => {
    if (sourceTicket) {
      setError('')
      edit({ ticket: sourceTicket, source: versions[0] })
    }
  }
  const placeholder = reviewing ? '搜索问题、答案、商品或审核人' : '搜索工单、订单号、回复或处理人'

  return (
    <section className="page tk">
      {header}
      {warning}
      <div className="tk-metrics tk-shortcuts">
        {summaries.map(([label, num, next, filter], index) => {
          const Icon = shortcutIcons[index]
          return (
            <button
              key={label}
              disabled={saving}
              aria-pressed={tab === next && status === filter}
              onClick={() => open(next, '', filter)}
            >
              <Icon aria-hidden />
              <small>{label}</small>
              <strong>{num}</strong>
            </button>
          )
        })}
      </div>
      <Tabs
        activeKey={tab}
        items={[
          { key: 'tickets', label: '工单队列' },
          { key: 'candidates', label: '知识审核' },
          { key: 'stats', label: '问题分析' },
        ].map((t) => ({ ...t, disabled: saving }))}
        onChange={(t) => open(t as Tab)}
      />
      {tab === 'stats' ? (
        <TicketStats
          {...{ root, revision, days, setDays }}
          open={(group) => open('tickets', '', '', group)}
        />
      ) : (
        <>
          {cluster && (
            <Alert
              type="info"
              message={'相似问题 · ' + cluster.question}
              action={<Button onClick={() => open('tickets')}>查看全部工单</Button>}
            />
          )}
          <div
            className={
              'tk-board' + (selected ? ' tk-selected' : !visible.length ? ' tk-no-matches' : '')
            }
          >
            <section className="panel tk-queue" aria-label={reviewing ? '候选列表' : '工单列表'}>
              <Input
                allowClear
                prefix={<SearchOutlined />}
                placeholder={placeholder}
                aria-label={placeholder}
                value={search}
                disabled={saving}
                onChange={(e) => {
                  setSearch(e.target.value)
                  reset()
                }}
              />
              <div className="tk-filters">
                <Select
                  aria-label="筛选状态"
                  value={status}
                  options={options('全部状态', labels)}
                  disabled={saving}
                  onChange={(v) => {
                    setStatus(v)
                    reset()
                  }}
                />
                {!reviewing && (
                  <Select
                    aria-label="筛选来源"
                    value={kind}
                    options={options('全部来源', reasons)}
                    disabled={saving}
                    onChange={(v) => {
                      setKind(v)
                      reset()
                    }}
                  />
                )}
                <small>{filtered.length} 条</small>
              </div>
              {!visible.length && (
                <Empty
                  description={
                    needle || status || kind || cluster
                      ? '没有匹配的记录'
                      : reviewing
                        ? '从工单整理答案后，在这里审核。'
                        : '暂无工单'
                  }
                />
              )}
              {visible.map((row) => {
                const ticket = 'question' in row
                return (
                  <button
                    type="button"
                    key={row.id}
                    className="tk-row"
                    disabled={saving}
                    aria-pressed={row.id === item?.id}
                    onClick={() => select(row.id)}
                  >
                    <span className="tk-between">
                      <span>
                        <Tag color={colors[row.status]}>
                          {ticket ? ticketNames[row.status] : candidateNames[row.status]}
                        </Tag>
                        {ticket ? reasons[row.kind] : 'V' + row.version}
                      </span>
                      <time>{formatTime(row.updated_at)}</time>
                    </span>
                    <b>{ticket ? row.question : row.title}</b>
                    <small>
                      {ticket
                        ? [
                            row.after_sale && saleNames[row.after_sale.status],
                            row.assignee || '待分配',
                            row.confirmed ? '顾客已确认' : null,
                            short(row.id),
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : scope(products, row.product_id) + ' · 引用 ' + row.hits + ' 次'}
                    </small>
                  </button>
                )
              })}
              <Pagination
                size="small"
                hideOnSinglePage
                showSizeChanger={false}
                current={current}
                pageSize={pageSize}
                total={filtered.length}
                disabled={saving}
                onChange={(n) => {
                  setPage(n)
                  select('')
                }}
              />
            </section>
            <section className="panel tk-work">
              <Button
                className="tk-back"
                type="link"
                icon={<ArrowLeftOutlined />}
                disabled={saving}
                onClick={() => {
                  setPage(current)
                  select('')
                }}
              >
                返回列表
              </Button>
              {!item ? (
                <Empty
                  className="tk-empty-detail"
                  description={
                    loading
                      ? '正在更新…'
                      : selected
                        ? '这条记录已离开当前列表，请重新选择。'
                        : '选择左侧记录查看详情'
                  }
                />
              ) : 'question' in item ? (
                <TicketDetail
                  key={item.id}
                  ticket={item}
                  versions={versions}
                  save={save}
                  busy={busy}
                  edit={revise}
                  review={(id) => open('candidates', id)}
                />
              ) : (
                <CandidateDetail
                  key={item.id + '-' + item.updated_at}
                  candidate={item}
                  products={products}
                  save={save}
                  busy={busy}
                  openSource={() => open('tickets', item.ticket_id)}
                  revise={revise}
                  canRevise={!!sourceTicket && !versions.some((c) => c.status === 'pending')}
                />
              )}
            </section>
          </div>
        </>
      )}
      {editing && (
        <CandidateEditor
          {...editing}
          products={products}
          busy={busy}
          save={save}
          error={error}
          close={() => edit(undefined)}
          created={(id) => {
            edit(undefined)
            open('candidates', id)
          }}
        />
      )}
    </section>
  )
}
