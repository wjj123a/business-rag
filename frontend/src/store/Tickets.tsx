import { useEffect, useMemo, useRef, useState } from 'react'
import { guideClient, type GuideService, type Ticket, type TicketUpdate } from './guideApi'
import { date, errorText, returnStates } from './shop'
import { useStore } from './session'
import { Heading, Icon, State } from './ui'
import './tickets.css'

const kinds = {
  unknown: '待补充的问题',
  negative: '回答反馈',
  handoff: '人工留言',
  failure: '咨询跟进',
  return: '退货',
  exchange: '换货',
}
const statuses = {
  open: '待商家处理',
  active: '人工处理中',
  waiting: '等待你回复',
  resolved: '已结案',
}
const roles = { customer: '你', merchant: '商家客服', system: '工单动态' }
export const ticketLink = (id: string) => '#/tickets/' + encodeURIComponent(id)

function Status({ ticket }: { ticket: Ticket }) {
  return (
    <span className="tk-status" data-status={ticket.status}>
      {ticket.status === 'resolved' && <Icon name="check" size={14} />}
      {ticket.confirmed ? '已确认解决' : statuses[ticket.status]}
    </span>
  )
}

type ThreadProps = {
  ticket: Ticket
  service: GuideService
  change: (value: Ticket) => void
  inline?: boolean
  disabled?: boolean
}

export function Thread({ ticket, service, change, inline, disabled }: ThreadProps) {
  const [expanded, expand] = useState(!inline)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const retry = useRef<TicketUpdate | null>(null)
  const lock = useRef(false)
  const resolved = ticket.status === 'resolved'
  const afterSale = !!ticket.after_sale || ticket.kind === 'return' || ticket.kind === 'exchange'
  const canMessage = !afterSale || !resolved
  const canConfirm = !ticket.confirmed && (!afterSale || resolved)
  const latest = ticket.messages.at(-1)
  const title = kinds[ticket.kind] + ' · ' + ticket.id.slice(-8)
  const pending = busy || disabled

  async function update(action?: TicketUpdate['action']) {
    if (lock.current || disabled) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      if (!action) {
        change(await service.ticket(ticket.id))
        return
      }
      const text = action === 'message' ? draft.trim() : undefined
      if (action === 'message' && !text) return
      if (retry.current?.action !== action || retry.current.text !== text)
        retry.current = { action, text, request_key: crypto.randomUUID() }
      change(await service.updateTicket(ticket.id, retry.current))
      retry.current = null
      if (action === 'message') setDraft('')
    } catch (e) {
      setError(errorText(e) + ' 请刷新工单核对进度。')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return (
    <section className={'tk-thread' + (inline ? ' tk-inline' : '')} aria-label={'工单 ' + title}>
      {inline ? (
        <button
          className="tk-toggle"
          aria-expanded={expanded}
          disabled={pending}
          onClick={() => {
            expand(!expanded)
            if (!expanded) void update()
          }}
        >
          <Icon name="support" size={20} />
          <span>人工工单 · {ticket.id.slice(-8)}</span>
          <Status ticket={ticket} />
          <Icon name={expanded ? 'down' : 'next'} size={17} />
        </button>
      ) : (
        <div className="tk-row">
          <span className="tk-kind">
            <Icon name={afterSale ? 'box' : 'support'} size={20} />
            <b>{title}</b>
          </span>
          <Status ticket={ticket} />
        </div>
      )}
      {!expanded && (
        <p className="tk-preview">
          {latest?.role === 'merchant'
            ? '商家回复 · ' + latest.text
            : ticket.kind === 'unknown' || ticket.kind === 'failure'
              ? '这次咨询已自动建单。展开可向商家补充情况、查看回复。'
              : '展开工单查看处理进度和商家回复。'}
        </p>
      )}
      {expanded && (
        <>
          <div className="tk-row tk-tools">
            <small>更新于 {date(ticket.updated_at)}</small>
            <button className="text-icon" disabled={pending} onClick={() => update()}>
              <Icon name="refresh" size={16} />
              刷新工单
            </button>
            {inline && (
              <a className="link" href={ticketLink(ticket.id)}>
                工单详情
              </a>
            )}
          </div>
          {!inline && (
            <div className="tk-origin">
              <small>提交的问题</small>
              <p>{ticket.question}</p>
            </div>
          )}
          {ticket.after_sale && (
            <a
              className="tk-order"
              href={'#/orders/' + encodeURIComponent(ticket.after_sale.order_id)}
            >
              <Icon name="box" size={20} />
              售后进度 · {returnStates[ticket.after_sale.status]}
              <span>
                查看订单 <Icon name="next" size={15} />
              </span>
            </a>
          )}
          {ticket.messages.length > 0 && (
            <ol className="tk-messages" aria-label="工单对话">
              {ticket.messages.map((m, i) => (
                <li key={i} data-role={m.role}>
                  <small>
                    {roles[m.role]} · {date(m.created_at)}
                  </small>
                  <p>{m.text}</p>
                </li>
              ))}
            </ol>
          )}
          {canMessage && (
            <label className="tk-field">
              {resolved ? '仍需帮助？补充留言会重新打开工单' : '给商家留言'}
              <textarea
                rows={3}
                maxLength={600}
                value={draft}
                disabled={pending}
                placeholder="请描述需要人工处理的问题，勿填写联系方式或地址"
                onChange={(e) => setDraft(e.target.value)}
              />
            </label>
          )}
          <div className="tk-row tk-controls">
            {canMessage && (
              <button
                className="btn dark"
                disabled={pending || !draft.trim()}
                onClick={() => update('message')}
              >
                {resolved ? '重新打开并留言' : '发送给商家'}
              </button>
            )}
            {canConfirm && (
              <button
                className="btn outline"
                disabled={pending || !!draft.trim()}
                onClick={() => update('resolve')}
              >
                <Icon name="check" size={16} />
                确认已解决
              </button>
            )}
            {ticket.confirmed && <small role="status">你已确认问题解决。</small>}
          </div>
          {error && (
            <p className="tk-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </section>
  )
}

export function Tickets({ id }: { id?: string }) {
  const { api, user } = useStore()
  const service = useMemo(() => guideClient(api, user?.id), [api, user?.id])
  const [rows, setRows] = useState<Ticket[]>()
  const [error, setError] = useState('')
  const [revision, reload] = useState(0)
  const [openOnly, setOpenOnly] = useState(false)
  useEffect(() => {
    const ctrl = new AbortController()
    setError('')
    setRows(undefined)
    const request = id
      ? service.ticket(id, ctrl.signal).then((t) => [t])
      : service.tickets(ctrl.signal)
    request.then(
      (items) => {
        if (!ctrl.signal.aborted) setRows(items)
      },
      (e) => {
        if (!ctrl.signal.aborted) setError(errorText(e))
      },
    )
    return () => ctrl.abort()
  }, [id, service, revision])
  const shown = rows?.filter((t) => !openOnly || t.status !== 'resolved')
  return (
    <section className="wrap page tk-page">
      <nav className="crumb">
        <a className="text-icon" href={id ? '#/tickets' : '#/guide'}>
          <Icon name="back" size={18} />
          {id ? '我的工单' : '返回智能客服'}
        </a>
      </nav>
      <Heading title={id ? '工单详情' : '我的工单'} en="CUSTOMER SUPPORT">
        {!id && (
          <button className="text-icon" onClick={() => reload((v) => v + 1)}>
            <Icon name="refresh" size={17} />
            刷新列表
          </button>
        )}
      </Heading>
      {!user && (
        <p className="muted tk-guest">
          访客工单仅在当前浏览器会话中可见。登录后会切换到顾客账号的工单。
        </p>
      )}
      {!rows ? (
        <State error={error} retry={() => reload((v) => v + 1)} />
      ) : id ? (
        <Thread ticket={rows[0]} service={service} change={(t) => setRows([t])} />
      ) : (
        <>
          <div className="tk-filters" role="group" aria-label="工单状态">
            <button aria-pressed={!openOnly} onClick={() => setOpenOnly(false)}>
              全部工单 · {rows.length}
            </button>
            <button aria-pressed={openOnly} onClick={() => setOpenOnly(true)}>
              处理中 · {rows.filter((t) => t.status !== 'resolved').length}
            </button>
          </div>
          {!shown?.length ? (
            <div className="empty">
              <Icon name="support" size={40} />
              <h2>{openOnly ? '暂无处理中的工单' : '还没有工单'}</h2>
              <a className="btn dark" href="#/guide">
                咨询智能客服
              </a>
            </div>
          ) : (
            <div className="tk-list">
              {shown.map((t) => (
                <a key={t.id} className="tk-card" href={ticketLink(t.id)}>
                  <div className="tk-row">
                    <small className="tk-kind">
                      <Icon
                        name={t.kind === 'return' || t.kind === 'exchange' ? 'box' : 'support'}
                        size={18}
                      />
                      {kinds[t.kind]} · {t.id.slice(-8)}
                    </small>
                    <Status ticket={t} />
                  </div>
                  <b>{t.question}</b>
                  <span>{t.messages.at(-1)?.text || '点击查看工单'}</span>
                  <div className="tk-row">
                    <small>更新于 {date(t.updated_at)}</small>
                    <Icon name="right" size={18} />
                  </div>
                </a>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
