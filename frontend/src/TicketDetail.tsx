import { useRef, useState } from 'react'
import { Button, Input, Popconfirm, Space, Tag } from 'antd'
import { EditOutlined, SendOutlined, UserSwitchOutlined } from '@ant-design/icons'
import { formatTime } from './api'
import {
  candidateNames,
  colors,
  reasons,
  saleNames,
  short,
  ticketNames,
  type Candidate,
  type Sale,
  type Save,
  type Ticket,
} from './ticketTypes'

function SalePanel({ sale, save, busy }: { sale: Sale; save: Save; busy: boolean }) {
  const [note, setNote] = useState('')
  const refund = sale.kind === 'return'
  const money = '¥' + (sale.amount / 100).toFixed(2)
  const pending = sale.status === 'requested',
    returned = sale.status === 'returned'
  const effect = refund
    ? '确认收到整单商品后，将模拟退款 ' + money + ' 并回补库存。'
    : '确认收到整单商品后，将按原规格模拟换新发货。请核对新件库存及退回商品的可售状态。'
  async function decide(action: 'approve' | 'reject' | 'complete') {
    const done = await save(
      'returns/' + encodeURIComponent(sale.id),
      { action, note: note.trim(), expected_status: sale.status },
      '已更新售后进度',
    )
    if (done) setNote('')
  }
  return (
    <section className="tk-sale">
      <div className="tk-between">
        <h3>整单{refund ? '退货' : '换货'} · 模拟售后</h3>
        <Tag color="blue">{saleNames[sale.status]}</Tag>
      </div>
      <small>订单 {sale.order_id}</small>
      {sale.items.map((i) => (
        <p key={i.sku}>
          {i.name} · {i.label} · {i.sku} × {i.quantity}
        </p>
      ))}
      <p>申请原因　{sale.reason}</p>
      {refund && (
        <p>
          模拟退款　<strong>{money}</strong>
        </p>
      )}
      {sale.note && <p>处理说明　{sale.note}</p>}
      {sale.status === 'approved' && <small>等待顾客在商城确认模拟寄回后，再核对收货。</small>}
      {(pending || returned) && (
        <>
          {returned && <p>{effect} 如驳回，将模拟退还原件。</p>}
          <Input.TextArea
            maxLength={300}
            showCount
            rows={2}
            aria-label="售后处理说明"
            value={note}
            disabled={busy}
            onChange={(e) => setNote(e.target.value)}
            placeholder="填写顾客可见的处理说明，驳回时必填"
          />
          <div className="tk-actions">
            <Popconfirm
              title="驳回本次售后申请？"
              description={returned ? '将模拟退还原件，结束本次售后。' : '顾客将收到驳回原因。'}
              okText="确认驳回"
              cancelText="返回"
              onConfirm={() => decide('reject')}
            >
              <Button danger disabled={busy || !note.trim()}>
                驳回申请
              </Button>
            </Popconfirm>
            {pending ? (
              <Button type="primary" disabled={busy} onClick={() => decide('approve')}>
                同意寄回
              </Button>
            ) : (
              <Popconfirm
                title="已收到并核对退回的整单商品？"
                description={effect}
                okText={refund ? '确认模拟退款' : '确认模拟换货'}
                cancelText="返回核对"
                onConfirm={() => decide('complete')}
              >
                <Button type="primary" disabled={busy}>
                  {refund ? '收货并模拟退款' : '收货并模拟换货'}
                </Button>
              </Popconfirm>
            )}
          </div>
        </>
      )}
    </section>
  )
}

const actor = { customer: '顾客', merchant: '商家', system: '系统' }
export default function TicketDetail({
  ticket: t,
  versions,
  save,
  busy,
  edit,
  review,
}: {
  ticket: Ticket
  versions: Candidate[]
  save: Save
  busy: boolean
  edit: () => void
  review: (id: string) => void
}) {
  const [text, setText] = useState('')
  // Keep a retry of the same failed request idempotent. Never reuse it for edited text.
  const last = useRef<{ signature: string; key: string }>()
  const closed = t.status === 'resolved'
  const afterSale = t.kind === 'return' || t.kind === 'exchange'
  const pending = versions.find((c) => c.status === 'pending')
  async function act(action: 'message' | 'resolve' | 'claim' | 'reopen') {
    const body = action === 'message' || action === 'resolve' ? text.trim() : ''
    const signature = JSON.stringify([t.id, action, body])
    if (last.current?.signature !== signature)
      last.current = { signature, key: crypto.randomUUID() }
    const labels = {
      message: '已回复顾客',
      resolve: '工单已解决',
      claim: '已接管工单',
      reopen: '已重新打开',
    }
    const done = await save(
      'guide/tickets/' + encodeURIComponent(t.id),
      { action, text: body, request_key: last.current.key },
      labels[action],
    )
    if (done) {
      last.current = undefined
      if (action === 'message' || action === 'resolve') setText('')
    }
  }
  return (
    <article className="tk-detail">
      <div className="tk-between">
        <Space wrap>
          <Tag color={colors[t.status]}>{ticketNames[t.status]}</Tag>
          <span>{reasons[t.kind]}</span>
          <small>工单 {short(t.id)}</small>
        </Space>
        {!closed && (
          <Button disabled={busy} icon={<UserSwitchOutlined />} onClick={() => act('claim')}>
            接管工单
          </Button>
        )}
        {closed && !afterSale && (
          <Button disabled={busy} onClick={() => act('reopen')}>
            重新打开
          </Button>
        )}
      </div>
      <h2>{t.question}</h2>
      <small>
        {formatTime(t.created_at)} 创建　
        {t.assignee ? '处理人 ' + t.assignee : '待分配'}
        {t.confirmed ? '　顾客已确认解决' : ''}
      </small>
      {t.answer && (
        <details className="tk-original">
          <summary>查看原客服回答</summary>
          <p>{t.answer}</p>
        </details>
      )}
      {t.feedback && (
        <p className="tk-feedback">
          {t.feedback.rating === 'up' ? '顾客认可回答' : '顾客反馈未解决'}
          {t.feedback.reason ? ' · ' + t.feedback.reason : ''}
        </p>
      )}
      {t.after_sale && <SalePanel sale={t.after_sale} save={save} busy={busy} />}
      <h3>处理记录</h3>
      <ol className="tk-thread">
        {t.messages.map((m, i) => (
          <li key={i} className={'tk-' + m.role}>
            <div>
              <b>{actor[m.role]}</b> <time>{formatTime(m.created_at)}</time>
            </div>
            <p>{m.text}</p>
          </li>
        ))}
      </ol>
      {!t.messages.length && <p className="tk-hint">暂无后续回复</p>}
      {!closed && (
        <div className="tk-composer">
          <Input.TextArea
            aria-label="回复顾客"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={600}
            showCount
            disabled={busy}
            placeholder="写给这位顾客的站内回复，请勿包含联系方式或内部资料。"
          />
          <div className="tk-actions">
            {!afterSale && (
              <Popconfirm
                title={text.trim() ? '发送回复并标为已解决？' : '将工单标为已解决？'}
                description="顾客可以继续补充问题。"
                okText="标为已解决"
                cancelText="返回"
                onConfirm={() => act('resolve')}
              >
                <Button disabled={busy}>{text.trim() ? '回复并解决' : '标为已解决'}</Button>
              </Popconfirm>
            )}
            <Button
              type="primary"
              icon={<SendOutlined aria-hidden />}
              disabled={busy || !text.trim()}
              onClick={() => act('message')}
            >
              发送回复
            </Button>
          </div>
        </div>
      )}
      <section className="tk-related">
        <div className="tk-between">
          <h3>整理为对客知识</h3>
          {pending ? (
            <Button onClick={() => review(pending.id)}>查看待审版本</Button>
          ) : (
            <Button icon={<EditOutlined />} disabled={busy} onClick={edit}>
              {versions.length ? '提交修订' : '整理候选答案'}
            </Button>
          )}
        </div>
        {versions.length ? (
          versions.map((c) => (
            <button type="button" key={c.id} className="tk-version" onClick={() => review(c.id)}>
              <span>
                V{c.version} · {c.title}
              </span>
              <Tag color={colors[c.status]}>{candidateNames[c.status]}</Tag>
            </button>
          ))
        ) : (
          <small>提取可复用的答复，去除顾客信息和个案细节。审核发布后，商城客服可以引用。</small>
        )}
      </section>
    </article>
  )
}
