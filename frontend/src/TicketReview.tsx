import { useState } from 'react'
import { Alert, Button, Checkbox, Drawer, Input, Popconfirm, Select, Space, Tag } from 'antd'
import { CheckCircleOutlined, EditOutlined } from '@ant-design/icons'
import { formatTime } from './api'
import {
  candidateNames,
  colors,
  productName,
  scope,
  short,
  type Candidate,
  type Product,
  type Save,
  type Ticket,
} from './ticketTypes'

export function CandidateEditor({
  ticket,
  source,
  products,
  busy,
  save,
  close,
  created,
  error,
}: {
  ticket: Ticket
  source?: Candidate
  products: Product[]
  busy: boolean
  save: Save
  close: () => void
  created: (id: string) => void
  error: string
}) {
  const [title, setTitle] = useState(source?.title || ticket.question.slice(0, 120))
  const [text, setText] = useState(source?.text || '')
  const [product, setProduct] = useState<string | null>(
    source ? source.product_id : ticket.product_id,
  )
  const last = [...ticket.messages].reverse().find((m) => m.role === 'merchant')
  const invalid = product !== null && !products.some((p) => p.active && p.id === product)
  const submit = () =>
    save(
      'guide/tickets/' + encodeURIComponent(ticket.id) + '/candidates',
      { title: title.trim(), text: text.trim(), product_id: product },
      '已提交审核',
      (result) => created((result as Candidate).id),
    )
  return (
    <Drawer
      open
      width="min(680px,100vw)"
      title={source ? '提交修订版本' : '整理候选答案'}
      closable={!busy}
      onClose={busy ? undefined : close}
      footer={
        <div className="tk-actions">
          <Button disabled={busy} onClick={close}>
            取消
          </Button>
          <Button
            type="primary"
            loading={busy}
            disabled={
              !title.trim() || !text.trim() || title.length > 120 || text.length > 1200 || invalid
            }
            onClick={submit}
          >
            提交审核
          </Button>
        </div>
      }
    >
      <div className="tk-form">
        <Alert
          showIcon
          type="info"
          message="请将个案改写为通用问答，删除姓名、单号、地址和内部信息。提交后需单独审核发布。"
        />
        <div className="tk-source">
          <small>来源工单 {short(ticket.id)}</small>
          <p>{ticket.question}</p>
          {last && (
            <>
              <small>最近一条商家回复</small>
              <p>{last.text}</p>
              <Button
                size="small"
                disabled={busy || !!text.trim()}
                onClick={() => setText(last.text)}
              >
                将回复填入空白答案
              </Button>
            </>
          )}
        </div>
        <label>
          适用范围
          <Select
            aria-label="适用范围"
            value={product || ''}
            disabled={busy}
            showSearch
            optionFilterProp="label"
            onChange={(v) => setProduct(v || null)}
            options={[
              { value: '', label: '全店通用' },
              ...products.map((p) => ({
                value: p.id,
                label: productName(p),
                disabled: !p.active,
              })),
            ]}
          />
        </label>
        {invalid && <Alert type="warning" message="关联商品已不可用，请重新选择适用范围。" />}
        <label>
          公开问题
          <Input
            maxLength={120}
            showCount
            value={title}
            aria-label="公开问题"
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          公开答案
          <Input.TextArea
            rows={7}
            showCount
            maxLength={1200}
            value={text}
            aria-label="公开答案"
            disabled={busy}
            placeholder="说明适用条件、具体做法和例外情况。"
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {error && <Alert type="error" message={error} />}
      </div>
    </Drawer>
  )
}

const reviewNames = {
  submit: '提交审核',
  publish: '审核发布',
  withdraw: '撤回',
  reject: '驳回',
  supersede: '由新版替代',
}
export function CandidateDetail({
  candidate: c,
  products,
  busy,
  save,
  openSource,
  revise,
  canRevise,
}: {
  candidate: Candidate
  products: Product[]
  busy: boolean
  save: Save
  openSource: () => void
  revise: () => void
  canRevise: boolean
}) {
  const [reviewed, setReviewed] = useState(false)
  const [note, setNote] = useState('')
  const pending = c.status === 'pending',
    published = c.status === 'published'
  const unavailable = !!c.product_id && !products.some((p) => p.active && p.id === c.product_id)
  async function decide(action: 'publish' | 'reject' | 'withdraw') {
    const done = await save(
      'guide/candidates/' + encodeURIComponent(c.id),
      {
        action,
        note: note.trim(),
        ...(action === 'publish' ? { reviewed: true } : {}),
      },
      {
        publish: '已发布到本店对客知识',
        reject: '已驳回，可从来源工单修订',
        withdraw: '已撤回，客服已停止使用此版本',
      }[action],
    )
    if (done) {
      setReviewed(false)
      setNote('')
    }
  }
  return (
    <article className="tk-detail">
      <div className="tk-between">
        <Space wrap>
          <Tag color={colors[c.status]}>{candidateNames[c.status]}</Tag>
          <b>V{c.version}</b>
          <small>被引用 {c.hits} 次</small>
        </Space>
        <Button onClick={openSource}>来源工单 {short(c.ticket_id)}</Button>
      </div>
      <div className="tk-public">
        <small>顾客可见内容 · {scope(products, c.product_id)}</small>
        <h2>{c.title}</h2>
        <p>{c.text}</p>
      </div>
      {pending && (
        <p className="tk-hint">
          发布后，本店顾客再次提出相同问题时，客服可在适用范围内匹配这条答案。原工单留言仅供相关顾客和本店管理员查看。
        </p>
      )}
      {unavailable && <Alert type="warning" message="关联商品已下架或移除，当前无法对客使用。" />}
      {pending || published ? (
        <section className="tk-composer">
          <Input.TextArea
            aria-label="审核备注"
            rows={2}
            value={note}
            disabled={busy}
            maxLength={300}
            showCount
            placeholder={
              pending ? '审核备注，可写明需修改的地方' : '撤回时可记录原因，仅供店内查阅'
            }
            onChange={(e) => setNote(e.target.value)}
          />
          {pending && (
            <Checkbox
              checked={reviewed}
              disabled={busy || unavailable}
              onChange={(e) => setReviewed(e.target.checked)}
            >
              已核实内容和适用范围，确认不含隐私或内部信息。发布后将替代同工单的旧版答案。
            </Checkbox>
          )}
          <div className="tk-actions">
            {pending ? (
              <>
                <Button danger disabled={busy} onClick={() => decide('reject')}>
                  驳回候选
                </Button>
                <Button
                  type="primary"
                  icon={<CheckCircleOutlined aria-hidden />}
                  disabled={!reviewed || busy || unavailable}
                  onClick={() => decide('publish')}
                >
                  审核并发布
                </Button>
              </>
            ) : (
              <Popconfirm
                title="撤回这个版本？"
                description="商城客服将停止引用，旧版不会自动恢复。"
                okText="确认撤回"
                cancelText="取消"
                onConfirm={() => decide('withdraw')}
              >
                <Button danger disabled={busy}>
                  撤回发布
                </Button>
              </Popconfirm>
            )}
          </div>
        </section>
      ) : null}
      <div className="tk-between">
        <h3>审核记录</h3>
        {canRevise && (
          <Button icon={<EditOutlined />} disabled={busy} onClick={revise}>
            提交修订
          </Button>
        )}
      </div>
      {c.reviews?.length ? (
        <ol className="tk-thread">
          {c.reviews.map((r, i) => (
            <li key={i}>
              <b>
                {r.actor} · {reviewNames[r.action]}
              </b>{' '}
              <time>{formatTime(r.created_at)}</time>
              {r.note && <p>{r.note}</p>}
            </li>
          ))}
        </ol>
      ) : (
        <p>
          {c.author} 提交于 {formatTime(c.created_at)}
          {c.reviewer ? ' · 审核人 ' + c.reviewer : ''}
          {c.note && ' · ' + c.note}
        </p>
      )}
    </article>
  )
}
