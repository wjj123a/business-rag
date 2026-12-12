import { useState } from 'react'
import { Alert, Button, DatePicker, Empty, Input, Tag, Spin, App } from 'antd'
import { SearchOutlined, DownloadOutlined } from '@ant-design/icons'
import type { Dayjs } from 'dayjs'
import { api, download, messageOf, type Hit, type KB } from './api'
export default function Search({ kb }: { kb: KB }) {
  const { message } = App.useApp()
  const [q, setQ] = useState(''),
    [date, setDate] = useState<Dayjs | null>(null),
    [result, setResult] = useState<{ question: string; at: string; rows: Hit[] }>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function search() {
    if (!q.trim() || busy) return
    setBusy(true)
    setError('')
    setResult(undefined)
    const question = q.trim()
    try {
      const rows = await api<Hit[]>('search', 'POST', {
        kb_id: kb.id,
        question,
        as_of: date?.toISOString(),
      })
      setResult({ question, at: date?.format('YYYY-MM-DD HH:mm:ss') || '检索时有效', rows })
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setBusy(false)
    }
  }
  const rows = result?.rows
  return (
    <div className="page retrieval-page">
      <div className="page-head">
        <div>
          <h1>检索测试</h1>
          <p>查看「{kb.name}」命中了哪些原文，以及哪些片段会用于回答。测试不会调用问答模型。</p>
        </div>
      </div>
      <div className="panel search-box">
        <Input.TextArea
          variant="borderless"
          maxLength={2000}
          aria-label="检索问题"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="输入一条真实的客服或运营问题"
          autoSize={{ minRows: 3, maxRows: 8 }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              search()
            }
          }}
        />
        <div className="toolbar">
          <DatePicker showTime placeholder="适用时间，默认当前" value={date} onChange={setDate} />
          <Button
            type="primary"
            icon={<SearchOutlined />}
            onClick={search}
            loading={busy}
            disabled={!q.trim()}
          >
            开始检索
          </Button>
        </div>
      </div>
      {!rows && !error && !busy && kb.name.includes('示例') && (
        <div className="search-examples">
          <span>试试检索</span>
          {['七天无理由退货', '轻行双肩包容量', '电子发票开具流程'].map((text) => (
            <button type="button" key={text} onClick={() => setQ(text)}>
              {text}
            </button>
          ))}
        </div>
      )}
      {error && <Alert message={error} type="error" showIcon />}
      {busy && (
        <div className="loading">
          <Spin />
        </div>
      )}
      {rows && (
        <>
          <h3>
            命中 {rows.length} 条，选入上下文 {rows.filter((r) => r.in_context).length} 条
          </h3>
          <p className="muted wrap">
            本次检索「{result?.question}」 · {result?.at}
          </p>
          {!rows.length && (
            <Empty description="没有命中片段，请检查文档是否发布、适用时间及问题用词。" />
          )}
          {rows.map((r, i) => (
            <article className="panel hit" key={r.chunk_id}>
              <div className="toolbar">
                <strong>
                  {i + 1}. {r.title}
                </strong>
                <Tag color={r.in_context ? 'cyan' : 'default'}>
                  {r.in_context ? '已选入上下文' : '候选片段'}
                </Tag>
              </div>
              <p className="muted">{r.locator}</p>
              <div className="excerpt">{r.content}</div>
              <div className="scores">
                <span>
                  关键词排名 <b>{r.bm25_rank ?? '—'}</b>
                </span>
                <span>
                  向量排名 <b>{r.vector_rank ?? '—'}</b>
                </span>
                <span>
                  RRF <b>{r.rrf_score?.toFixed(4) ?? '—'}</b>
                </span>
                <span>
                  重排分 <b>{r.rerank_score?.toFixed(4) ?? '—'}</b>
                </span>
                <Button
                  type="link"
                  icon={<DownloadOutlined />}
                  onClick={() =>
                    download(r.version_id, r.title).catch((e) => message.error(messageOf(e)))
                  }
                >
                  下载原件
                </Button>
              </div>
            </article>
          ))}
        </>
      )}
    </div>
  )
}
