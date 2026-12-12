import { useEffect, useRef, useState } from 'react'
import { Alert, App, Button, Empty, Input, Pagination, Spin } from 'antd'
import type { TextAreaRef } from 'antd/es/input/TextArea'
import {
  ArrowRightOutlined,
  ClockCircleOutlined,
  DatabaseOutlined,
  DownloadOutlined,
  FileTextOutlined,
  FilterOutlined,
  HistoryOutlined,
  MergeCellsOutlined,
  NodeIndexOutlined,
  ReadOutlined,
  SearchOutlined,
  SortAscendingOutlined,
  SwapOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons'
import { api, download, messageOf, type Hit, type KB } from './api'
import './search.css'

const steps = [
  ['rewrite', '查询改写', SwapOutlined, '补全追问，规范同义词并分词'],
  ['keyword', '关键词召回', SearchOutlined, '用关键词和商品编码检索'],
  ['vector', '向量召回', NodeIndexOutlined, '检索语义接近的片段'],
  ['fusion', '融合排序', MergeCellsOutlined, '用 RRF 合并两路排名'],
  ['rerank', '相关性重排', SortAscendingOutlined, '对融合结果的前 15 条评分'],
  ['context', '引用候选', ReadOutlined, '去除重复原文，最多选入 5 条'],
] as const
const statusName = {
  done: '完成',
  off: '未启用',
  skipped: '未执行',
  partial: '部分可用',
  fallback: '已降级',
}
type Stage = {
  status: keyof typeof statusName
  ms?: number
  count?: number
  engine?: string
  changed?: boolean
}
type Run = {
  hits: Hit[]
  notes: string[]
  query: string
  keyword_query: string
  terms: string[]
  trace: { elapsed_ms: number; stages: Record<(typeof steps)[number][0], Stage> }
}
type Result = Run & { question: string; at: string; previous: string }
const duration = (ms: number) =>
  (ms < 0.01 ? '< 0.01' : ms.toLocaleString('zh-CN', { maximumFractionDigits: 2 })) + ' ms'

function Path({ result, busy }: { result?: Result; busy: boolean }) {
  return (
    <aside className="panel sr-path" aria-label="检索路径">
      <div className="sr-between">
        <h2>检索路径</h2>
        <span className="sr-badge">
          <ClockCircleOutlined aria-hidden="true" />{' '}
          {busy ? '检索中' : result ? duration(result.trace.elapsed_ms) : '等待检索'}
        </span>
      </div>
      <ol>
        {steps.map(([key, name, Icon, help]) => {
          const stage = result?.trace.stages[key]
          const count = stage?.count
          const text = stage?.engine ?? (stage?.status === 'skipped' ? '没有可处理的输入' : help)
          return (
            <li key={key} data-status={stage?.status}>
              <span className="sr-icon">
                <Icon aria-hidden="true" />
              </span>
              <div>
                <strong>{name}</strong>
                {count !== undefined && (
                  <b>
                    {count}
                    {key === 'rewrite' ? ' 词' : ' 条'}
                  </b>
                )}
                <small>
                  {key === 'rewrite' && stage && (stage.changed ? '已改写 · ' : '保留原问 · ')}
                  {text}
                </small>
              </div>
              {stage && (
                <div className="sr-state">
                  {statusName[stage.status]}
                  {stage.ms !== undefined && <small>{duration(stage.ms)}</small>}
                </div>
              )}
            </li>
          )
        })}
      </ol>
      <p>
        {result
          ? '召回条数仅统计有权查看的片段。并行执行的耗时可能重叠。'
          : '检索后可查看各环节实际耗时、命中数量和降级情况。'}
      </p>
    </aside>
  )
}

const examples = [
  ['售后政策', '七天无理由退货有哪些条件？'],
  ['商品参数', '轻行双肩包容量是多少？'],
  ['同义词', '商品退回去，邮费怎么算？'],
  ['多轮追问', '那怎么开票呢？', '我购买了轻行双肩包'],
] as const
function Examples({ pick }: { pick: (value: string, previous: string) => void }) {
  return (
    <section className="panel sr-examples">
      <div className="sr-between">
        <h2>试试这些问题</h2>
        <small>点击填入，可继续编辑</small>
      </div>
      <div>
        {examples.map(([name, text, previous]) => (
          <button key={name} type="button" onClick={() => pick(text, previous || '')}>
            <small>
              {name}
              <ArrowRightOutlined aria-hidden="true" />
            </small>
            {text}
          </button>
        ))}
      </div>
    </section>
  )
}

function Passage({ hit, index, ordinal }: { hit: Hit; index: number; ordinal: number }) {
  const { message } = App.useApp()
  const [open, setOpen] = useState(false)
  const long = hit.content.length > 350
  return (
    <article className="panel sr-passage">
      <div className="sr-between">
        <div className="sr-title">
          <span>{String(index + 1).padStart(2, '0')}</span>
          <h3>{hit.title}</h3>
        </div>
        {ordinal > 0 ? (
          <span className="sr-badge">
            <ReadOutlined aria-hidden="true" />
            引用候选 [{ordinal}]
          </span>
        ) : (
          <small>未选入上下文</small>
        )}
      </div>
      <small>
        <FileTextOutlined aria-hidden="true" /> {hit.locator || '文档级定位'}
      </small>
      <div className="sr-content">
        {long && !open ? hit.content.slice(0, 350) + '…' : hit.content}
        {long && (
          <button aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? '收起' : '展开全文'}
          </button>
        )}
      </div>
      <div className="sr-scores">
        <span>
          关键词排名 <b>{hit.bm25_rank ?? '—'}</b>
        </span>
        <span>
          向量排名 <b>{hit.vector_rank ?? '—'}</b>
        </span>
        <span>
          RRF <b>{hit.rrf_score?.toFixed(4) ?? '—'}</b>
        </span>
        <span>
          重排分 <b>{hit.rerank_score?.toFixed(4) ?? '—'}</b>
        </span>
        <Button
          type="link"
          icon={<DownloadOutlined aria-hidden="true" />}
          onClick={() =>
            download(hit.version_id, hit.title).catch((e) => message.error(messageOf(e)))
          }
        >
          下载原件
        </Button>
      </div>
    </article>
  )
}

const pageSize = 8
function Results({ result }: { result: Result }) {
  const [context, setContext] = useState(false)
  const [page, setPage] = useState(1)
  const heading = useRef<HTMLHeadingElement>(null)
  const { hits, notes, question, query, keyword_query, terms, previous, at } = result
  const selected = hits.filter((h) => h.in_context)
  const visible = context ? selected : hits
  const emptyScope = result.trace.stages.keyword.status === 'skipped'
  return (
    <section className="sr-results" aria-label="检索结果">
      {notes.length > 0 && <Alert showIcon type="warning" message={notes.join('。')} />}
      <div className="panel sr-query">
        <div className="sr-between">
          <h2>本次检索</h2>
          <small>{at}</small>
        </div>
        <dl>
          {previous && (
            <>
              <dt>上一问</dt>
              <dd>{previous}</dd>
            </>
          )}
          <dt>原始问题</dt>
          <dd>{question}</dd>
          {(previous || query !== question) && (
            <>
              <dt>追问补全</dt>
              <dd>{query}</dd>
            </>
          )}
          <dt>关键词查询</dt>
          <dd>{keyword_query}</dd>
          <dt>检索词</dt>
          <dd>
            {terms.length
              ? terms.slice(0, 24).map((word) => <span key={word}>{word}</span>)
              : '未提取到有效词'}
            {terms.length > 24 && <small>另有 {terms.length - 24} 个词</small>}
          </dd>
        </dl>
      </div>
      <div className="sr-between sr-summary">
        <div>
          <h2 ref={heading} tabIndex={-1} role="status">
            命中 {hits.length} 条，选入上下文 {selected.length} 条
          </h2>
          {hits.length > 0 && <small>候选编号按选入顺序排列，实际引用取决于最终回答。</small>}
        </div>
        {selected.length > 0 && (
          <Button
            icon={<FilterOutlined aria-hidden="true" />}
            size="small"
            aria-pressed={context}
            type={context ? 'primary' : 'default'}
            onClick={() => {
              setContext(!context)
              setPage(1)
            }}
          >
            只看引用候选
          </Button>
        )}
      </div>
      {!hits.length && (
        <Empty
          description={
            emptyScope
              ? '当前时间没有可用的已发布文档，请调整适用时间或检查版本状态。'
              : '没有命中片段，请检查问题用词、商品编码和文档适用时间。'
          }
        />
      )}
      {visible.slice((page - 1) * pageSize, page * pageSize).map((hit) => (
        <Passage
          key={hit.chunk_id}
          hit={hit}
          index={hits.indexOf(hit)}
          ordinal={selected.indexOf(hit) + 1}
        />
      ))}
      {visible.length > pageSize && (
        <Pagination
          size="small"
          responsive
          current={page}
          pageSize={pageSize}
          total={visible.length}
          showSizeChanger={false}
          onChange={(next) => {
            setPage(next)
            heading.current?.focus()
            heading.current?.scrollIntoView?.({ block: 'start' })
          }}
        />
      )}
    </section>
  )
}

export default function Search({ kb }: { kb: KB }) {
  // Key all local request state to the authorized scope, including embedded uses.
  return <SearchPanel kb={kb} key={kb.id} />
}
function SearchPanel({ kb }: { kb: KB }) {
  const [q, setQ] = useState('')
  const [date, setDate] = useState('')
  const [previous, setPrevious] = useState('')
  const [history, setHistory] = useState(false)
  const [timed, setTimed] = useState(false)
  const [result, setResult] = useState<Result>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<TextAreaRef>(null)
  const active = useRef<AbortController>()
  useEffect(
    () => () => {
      active.current?.abort()
    },
    [],
  )
  const valid = q.trim() && (!timed || Number.isFinite(Date.parse(date)))
  async function search() {
    if (!valid || active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError('')
    setResult(undefined)
    const question = q.trim(),
      prev = history ? previous.trim() : ''
    try {
      const data = await api<Run>(
        'search/trace',
        'POST',
        {
          kb_id: kb.id,
          question,
          previous_question: prev || undefined,
          as_of: timed ? new Date(date).toISOString() : undefined,
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (
        !Array.isArray(data?.hits) ||
        !Array.isArray(data.terms) ||
        !Array.isArray(data.notes) ||
        !Number.isFinite(data?.trace?.elapsed_ms) ||
        !steps.every(([key]) => data.trace.stages?.[key]?.status in statusName)
      )
        throw new Error('未收到完整的检索记录，请重新检索。')
      setResult({
        ...data,
        question,
        previous: prev,
        at: timed ? date.replace('T', ' ') + ' · 本地时间' : '检索时有效',
      })
    } catch (e) {
      if (!controller.signal.aborted) setError(messageOf(e))
    } finally {
      if (active.current === controller) {
        active.current = undefined
        setBusy(false)
      }
    }
  }
  return (
    <div className="page sr-page">
      <header className="page-head">
        <div>
          <h1>检索测试</h1>
          <p>查看文档如何被召回、排序和选入上下文。本次测试不生成回答。</p>
        </div>
        <span className="sr-kb">
          <DatabaseOutlined aria-hidden="true" />
          {kb.name}
        </span>
      </header>
      <div className="sr-grid">
        <section className="panel sr-form" aria-label="检索设置">
          <div className="sr-between">
            <h2>
              <SearchOutlined aria-hidden="true" /> 检索问题
            </h2>
            <small>Enter 检索 · Shift + Enter 换行</small>
          </div>
          {history && (
            <Input
              aria-label="上一问"
              placeholder="上一问，例如“轻行双肩包能退货吗？”"
              disabled={busy}
              value={previous}
              onChange={(e) => setPrevious(e.target.value)}
              maxLength={2000}
            />
          )}
          <Input.TextArea
            ref={input}
            value={q}
            className="sr-text"
            aria-label="检索问题"
            rows={4}
            disabled={busy}
            placeholder="输入想要验证的问题，或从示例中选择"
            maxLength={2000}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                search()
              }
            }}
          />
          {timed && (
            <label className="sr-date">
              适用时间（本地）
              <input
                aria-label="适用时间"
                type="datetime-local"
                step={1}
                value={date}
                disabled={busy}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
          )}
          <div className="sr-between sr-actions">
            <div>
              <Button
                type="text"
                icon={<HistoryOutlined aria-hidden="true" />}
                aria-pressed={history}
                disabled={busy}
                onClick={() => setHistory(!history)}
              >
                添加上一问
              </Button>
              <Button
                type="text"
                icon={<ClockCircleOutlined aria-hidden="true" />}
                aria-pressed={timed}
                disabled={busy}
                onClick={() => setTimed(!timed)}
              >
                适用时间
              </Button>
            </div>
            {busy ? (
              <Button
                onClick={() => {
                  active.current?.abort()
                  active.current = undefined
                  setBusy(false)
                }}
              >
                停止等待
              </Button>
            ) : (
              <Button
                type="primary"
                icon={<ThunderboltOutlined aria-hidden="true" />}
                disabled={!valid}
                onClick={search}
              >
                开始检索
              </Button>
            )}
          </div>
        </section>
        <Path result={result} busy={busy} />
        <div className="sr-output">
          {error && <Alert message={error} type="error" showIcon />}
          {busy ? (
            <div role="status" className="sr-loading">
              <Spin />
              正在检索有效文档…
            </div>
          ) : result ? (
            <Results result={result} />
          ) : (
            <Examples
              pick={(value, prev) => {
                setQ(value)
                setHistory(!!prev)
                setPrevious(prev)
                setError('')
                input.current?.focus()
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}
