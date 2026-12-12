import { useEffect, useState } from 'react'
import { Alert, Button, Empty, Input, Pagination, Space, Spin, Tag } from 'antd'
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import { api, messageOf } from './api'
import { AgentTrace, type Trace, statusText } from './AgentTrace'

type Run = Trace & { created_at: string }
type Handoff = {
  id: string
  ticket_id?: string | null
  created_at: string
  username: string
  question: string
  status: 'open' | 'handled'
  reply: string
}
const date = (s: string) =>
  new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : s + 'Z').toLocaleString('zh-CN', { hour12: false })

function RequestRow({
  item,
  root,
  update,
}: {
  item: Handoff
  root: string
  update: (item: Handoff) => void
}) {
  const [text, setText] = useState(''),
    [saving, setSaving] = useState(false),
    [error, setError] = useState('')
  async function send() {
    if (saving || !text.trim() || text.length > 500) return
    setSaving(true)
    setError('')
    try {
      const next = await api<Handoff>(root + '/handoffs/' + encodeURIComponent(item.id), 'POST', {
        reply: text.trim(),
      })
      update(next)
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <article className="ga-request">
      <Space wrap>
        <Tag color={item.status === 'open' ? 'orange' : 'green'}>
          {item.status === 'open' ? '待回复' : item.ticket_id ? '已回复' : '已处理'}
        </Tag>
        <b>{item.username}</b>
        <time>{date(item.created_at)}</time>
      </Space>
      <p>{item.question}</p>
      {item.ticket_id && (
        <Button href={'#/tickets?ticket=' + encodeURIComponent(item.ticket_id)}>打开工单</Button>
      )}
      {item.status === 'handled' ? (
        <div className="ga-reply">
          <b>商家回复</b>
          <p>{item.reply}</p>
        </div>
      ) : item.ticket_id ? null : (
        <>
          <Input.TextArea
            rows={3}
            maxLength={500}
            showCount
            aria-label={'回复 ' + item.username}
            placeholder="请写下可直接展示给这位顾客的答复。请勿填写内部资料或其他顾客信息。"
            value={text}
            disabled={saving}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="ga-reply-submit">
            <Button
              type="primary"
              loading={saving}
              disabled={!text.trim() || text.length > 500}
              onClick={send}
            >
              站内回复并标为已处理
            </Button>
          </div>
          {error && <Alert type="error" message={error} />}
        </>
      )}
    </article>
  )
}

export default function GuideOperations({ root, tab }: { root: string; tab: 'runs' | 'handoffs' }) {
  const [rows, setRows] = useState<(Run | Handoff)[]>(),
    [error, setError] = useState(''),
    [rev, reload] = useState(0)
  const [query, setQuery] = useState(''),
    [page, setPage] = useState(1)
  useEffect(() => {
    const ctrl = new AbortController()
    setError('')
    api<(Run | Handoff)[]>(root + '/' + tab, 'GET', undefined, ctrl.signal).then(
      (data) => {
        if (!ctrl.signal.aborted) setRows(data)
      },
      (e) => {
        if (!ctrl.signal.aborted) setError(messageOf(e))
      },
    )
    return () => ctrl.abort()
  }, [root, tab, rev])
  const runs = tab === 'runs'
  const needle = query.trim().toLowerCase()
  const filtered = (rows || []).filter((r) =>
    ('steps' in r
      ? [r.id, statusText(r.status), ...r.steps.map((s) => s.name + ' ' + s.detail)]
      : [r.username, r.question, r.reply, r.status === 'open' ? '待回复' : '已处理']
    )
      .join(' ')
      .toLowerCase()
      .includes(needle),
  )
  const current = Math.min(page, Math.max(1, Math.ceil(filtered.length / 10)))
  const placeholder = runs ? '搜索记录编号、步骤或状态' : '搜索顾客、问题、回复或处理状态'
  return (
    <section className="ga-operations">
      {!runs && (
        <Alert
          showIcon
          type="info"
          message="多轮回复、售后处理和公开问答审核已集中到工单页。"
          action={<Button href="#/tickets">前往工单</Button>}
        />
      )}
      <p>
        {runs
          ? '最近 50 条客服运行记录。展开可核对每一步的结果、耗时和模型用量。这里只展示脱敏后的执行信息。'
          : '这里显示顾客确认转人工时的留言和首次答复。请打开对应工单查看后续对话和最新进度。'}
      </p>
      <div className="ga-toolbar">
        {runs && <Button href="#/eval?tab=traces">查看耗时与成本</Button>}
        <Input
          allowClear
          prefix={<SearchOutlined />}
          aria-label={placeholder}
          placeholder={placeholder}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setPage(1)
          }}
        />
        <Button icon={<ReloadOutlined />} onClick={() => reload((x) => x + 1)}>
          刷新
        </Button>
      </div>
      {error && <Alert type="error" message={error} />}
      {!rows && !error && <Spin />}
      {rows && !filtered.length && (
        <Empty description={needle ? '没有匹配的记录' : runs ? '暂无运行记录' : '暂无人工请求'} />
      )}
      {filtered.slice((current - 1) * 10, current * 10).map((r) =>
        'steps' in r ? (
          <article key={r.id} className="ga-run">
            <div>
              <time>{date(r.created_at)}</time>
              <b>
                {r.steps
                  .map((s) => s.name)
                  .slice(0, 3)
                  .join(' / ') || '客服处理'}
                {r.steps.length > 3 ? ' …' : ''}
              </b>
            </div>
            <AgentTrace trace={r} merchant />
          </article>
        ) : (
          <RequestRow
            key={r.id}
            item={r}
            root={root}
            update={(updated) =>
              setRows((old) => old?.map((row) => (row.id === updated.id ? updated : row)))
            }
          />
        ),
      )}
      <Pagination
        className="ga-pager"
        current={current}
        pageSize={10}
        total={filtered.length}
        onChange={setPage}
        showSizeChanger={false}
        hideOnSinglePage
      />
    </section>
  )
}
