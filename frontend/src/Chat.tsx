import { useState, useEffect, useRef } from 'react'
import {
  Alert,
  App,
  Button,
  DatePicker,
  Drawer,
  Empty,
  Input,
  List,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import {
  ArrowUpOutlined,
  ArrowRightOutlined,
  ShoppingOutlined,
  BookOutlined,
  CalendarOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExperimentOutlined,
  FileExcelOutlined,
  FileTextOutlined,
  HistoryOutlined,
  PlusOutlined,
  ReadOutlined,
  StopOutlined,
} from '@ant-design/icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Dayjs } from 'dayjs'
import {
  api,
  download,
  formatTime,
  messageOf,
  publicAsset,
  token,
  uid,
  wsURL,
  type Citation,
  type KB,
  type Msg,
  type Session,
  type Status,
} from './api'

const suggestions = [
  { icon: <ShoppingOutlined />, type: '商品资料', q: '轻行双肩包有多大容量？', tone: 'amber' },
  { icon: <ReadOutlined />, type: '售后规则', q: '七天无理由退货有哪些条件？', tone: 'jade' },
  {
    icon: <FileExcelOutlined />,
    type: '经营报表',
    q: '2026 年一季度华东销售额是多少？',
    tone: 'blue',
  },
]
function statusTag(s: string) {
  switch (s.toUpperCase()) {
    case 'FALLBACK':
      return <Tag color="gold">检索参考</Tag>
    case 'ERROR':
    case 'FAILED':
    case 'INTERRUPTED':
      return <Tag color="red">未完成</Tag>
    case 'CANCELLED':
    case 'CANCELED':
      return <Tag>已停止</Tag>
    default:
      return null
  }
}
export default function Chat({
  kb,
  status,
  canTrace = false,
}: {
  kb: KB
  status?: Status
  canTrace?: boolean
}) {
  const { message } = App.useApp()
  const [session, setSession] = useState<string>(),
    [messages, setMessages] = useState<Msg[]>([]),
    [question, setQuestion] = useState(''),
    [date, setDate] = useState<Dayjs | null>(null)
  const [busy, setBusy] = useState(false),
    [stopping, setStopping] = useState(false),
    [loading, setLoading] = useState(false),
    [error, setError] = useState('')
  const [history, setHistory] = useState<Session[]>([]),
    [showHistory, setShowHistory] = useState(false),
    [cite, setCite] = useState<Citation>()
  const ws = useRef<WebSocket | null>(null),
    timeout = useRef<number>(),
    frame = useRef<number>(),
    feed = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    request = useRef(0)
  useEffect(
    () => () => {
      request.current++
      window.clearTimeout(timeout.current)
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
      ws.current?.close()
      ws.current = null
    },
    [],
  )
  useEffect(() => {
    if (feed.current && follow.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [messages])
  async function sessions() {
    try {
      setHistory((await api<Session[]>('sessions')).filter((s) => s.kb_id === kb.id))
      setShowHistory(true)
    } catch (e) {
      message.error(messageOf(e))
    }
  }
  async function select(s?: Session) {
    if (busy) return
    const ticket = ++request.current
    setShowHistory(false)
    setLoading(true)
    setError('')
    try {
      const rows = s ? await api<Msg[]>('sessions/' + s.id + '/messages') : []
      if (ticket !== request.current) return
      setSession(s?.id)
      setDate(null)
      setQuestion('')
      follow.current = true
      setMessages(rows)
    } catch (e) {
      setError(messageOf(e))
    } finally {
      if (ticket === request.current) setLoading(false)
    }
  }
  function send(q = question) {
    q = q.trim()
    if (!q || busy || loading || ws.current) return
    const id = uid(),
      answerId = uid()
    let socket: WebSocket
    try {
      socket = new WebSocket(wsURL)
    } catch (e) {
      setError(messageOf(e))
      return
    }
    ws.current = socket
    setBusy(true)
    setStopping(false)
    setError('')
    setQuestion('')
    follow.current = true
    setMessages((old) => [
      ...old,
      { id, role: 'user', content: q, status: 'done' },
      { id: answerId, role: 'assistant', content: '', status: 'pending' },
    ])
    const update = (fn: (m: Msg) => Msg) =>
      setMessages((old) => old.map((m) => (m.id === answerId ? fn(m) : m)))
    // Coalesce streamed fragments so Markdown is rendered at most once per frame.
    let pending = ''
    function flush() {
      frame.current = undefined
      const text = pending
      pending = ''
      if (text && ws.current === socket) update((m) => ({ ...m, content: m.content + text }))
    }
    timeout.current = window.setTimeout(
      () => finish('ERROR', '连接超时，请检查服务后再试。'),
      20000,
    )
    function finish(type: string, text?: string, refs?: Citation[], runId?: string) {
      if (ws.current !== socket) return
      clearTimeout(timeout.current)
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
      flush()
      ws.current = null
      socket.close()
      setBusy(false)
      setStopping(false)
      update((m) => ({
        ...m,
        status: type,
        run_id: runId,
        content:
          type === 'ERROR'
            ? text || '回答已中断。'
            : text || m.content || (type === 'CANCELLED' ? '已停止生成。' : '未收到回答。'),
        citations: refs || m.citations || [],
      }))
    }
    socket.onopen = () => {
      if (ws.current !== socket) return
      clearTimeout(timeout.current)
      timeout.current = window.setTimeout(
        () => finish('ERROR', '等待回答超时，请稍后在历史记录中查看。'),
        240000,
      )
      socket.send(
        JSON.stringify({
          token: token(),
          kb_id: kb.id,
          question: q,
          session_id: session,
          as_of: date?.toISOString(),
          request_key: id,
        }),
      )
    }
    socket.onmessage = (e) => {
      if (ws.current !== socket) return
      try {
        const data = JSON.parse(e.data),
          type = String(data.type).toUpperCase()
        if (type === 'START') {
          if (data.session_id) setSession(data.session_id)
        } else if (type === 'TOKEN') {
          pending += data.text || ''
          if (frame.current === undefined) frame.current = requestAnimationFrame(flush)
        } else if (['DONE', 'FALLBACK', 'ERROR', 'CANCELLED', 'CANCELED'].includes(type))
          finish(
            type === 'ERROR' && cancelled.has(socket) ? 'CANCELLED' : type,
            data.content || data.message || data.detail,
            data.citations,
            data.run_id,
          )
      } catch {
        finish('ERROR', '收到无法解析的回答。')
      }
    }
    socket.onerror = () => finish('ERROR', '问答连接失败，请检查网络或重新登录。')
    socket.onclose = () =>
      finish(
        cancelled.has(socket) ? 'CANCELLED' : 'ERROR',
        cancelled.has(socket) ? '已停止生成。' : '连接中断，请在历史记录中核对。',
      )
  }
  const cancelled = useRef(new WeakSet<WebSocket>()).current
  function stop() {
    const s = ws.current
    if (!s) return
    setStopping(true)
    cancelled.add(s)
    if (s.readyState === 1) {
      s.send(JSON.stringify({ type: 'CANCEL' }))
      window.setTimeout(() => {
        if (ws.current === s) s.close()
      }, 3000)
    } else s.close()
  }
  const fresh = !loading && !messages.length
  return (
    <section className={fresh ? 'chat chat-start' : 'chat'}>
      <div className="chat-bar">
        <div>
          <h2>智能问答</h2>
        </div>
        <Space>
          <Button icon={<HistoryOutlined />} onClick={sessions} disabled={busy || loading}>
            历史记录
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => select()}
            disabled={busy || loading}
          >
            新对话
          </Button>
        </Space>
      </div>
      <div className="chat-body">
        <div
          className="feed"
          ref={feed}
          onScroll={(e) => {
            const el = e.currentTarget
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90
          }}
        >
          {loading ? (
            <div className="loading">
              <Spin />
            </div>
          ) : !messages.length ? (
            <div className="welcome">
              <div>
                <h1>今天想查什么？</h1>
                <p>在「{kb.name}」中查找资料，回答附带原文出处。</p>
              </div>
              <img src={publicAsset('valley.svg')} alt="" />
            </div>
          ) : (
            <div className="thread">
              {messages.map((m) =>
                m.role === 'user' ? (
                  <div className="question" key={m.id}>
                    <div>{m.content}</div>
                  </div>
                ) : (
                  <article className="answer" key={m.id}>
                    <header>
                      <img src={publicAsset('mark.svg')} width="26" height="26" alt="" />
                      <b>商知</b>
                      {statusTag(m.status)}
                      {m.status === 'pending' && <Spin size="small" />}
                    </header>
                    {m.status === 'pending' && !m.content ? (
                      <p className="muted">正在检索知识库…</p>
                    ) : (
                      <div className="markdown">
                        <ReactMarkdown
                          remarkPlugins={[remarkGfm]}
                          components={{
                            img: () => null,
                            a: ({ children }) => <span>{children}</span>,
                          }}
                        >
                          {m.content}
                        </ReactMarkdown>
                      </div>
                    )}
                    {!!m.citations?.length && (
                      <div className="sources">
                        <b>引用来源</b>
                        {m.citations.map((c) => (
                          <button key={c.ordinal} onClick={() => setCite(c)}>
                            <FileTextOutlined />
                            <span>
                              [{c.ordinal}] {c.title}
                            </span>
                            <small>{c.locator}</small>
                          </button>
                        ))}
                      </div>
                    )}
                    {m.status !== 'pending' && m.content && (
                      <Typography.Text
                        className="copy"
                        copyable={{
                          text: m.content,
                          icon: <CopyOutlined />,
                          tooltips: ['复制回答', '已复制'],
                        }}
                      >
                        复制
                      </Typography.Text>
                    )}
                    {canTrace && m.run_id && (
                      <Button
                        size="small"
                        type="link"
                        icon={<ExperimentOutlined />}
                        href={'#/eval?tab=traces&trace=' + encodeURIComponent(m.run_id)}
                      >
                        查看检索路径
                      </Button>
                    )}
                  </article>
                ),
              )}
            </div>
          )}
        </div>
        <footer className="chat-bottom">
          {error && <Alert type="error" message={error} closable onClose={() => setError('')} />}
          <div className="composer">
            <Input.TextArea
              maxLength={2000}
              aria-label="输入问题"
              variant="borderless"
              autoSize={{ minRows: 2, maxRows: 6 }}
              value={question}
              placeholder={fresh ? '输入商品、售后或经营问题…' : '继续提问…'}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  send()
                }
              }}
            />
            <div className="composer-tools">
              <Tooltip title="指定规则适用日期。销售月份等报表范围请写在问题中。">
                <DatePicker
                  showTime
                  prefix={<CalendarOutlined />}
                  suffixIcon={null}
                  size="small"
                  placeholder="规则适用时间"
                  value={date}
                  onChange={setDate}
                  disabled={busy}
                  showNow
                />
              </Tooltip>
              <span className="key-hint">Enter 发送 · Shift + Enter 换行</span>
              {busy ? (
                <Button danger icon={<StopOutlined />} loading={stopping} onClick={stop}>
                  停止生成
                </Button>
              ) : (
                <Button
                  type="primary"
                  aria-label="发送问题"
                  icon={<ArrowUpOutlined />}
                  disabled={loading || !question.trim()}
                  onClick={() => send()}
                >
                  发送
                </Button>
              )}
            </div>
          </div>
          {fresh &&
            (kb.name.includes('示例') ? (
              <div className="examples">
                <h3>试试这些问题</h3>
                <div className="suggestions">
                  {suggestions.map((s) => (
                    <button key={s.type} className={s.tone} onClick={() => send(s.q)}>
                      <strong>
                        <span className="topic-icon">{s.icon}</span>
                        {s.type}
                        <ArrowRightOutlined />
                      </strong>
                      <span>{s.q}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <Button className="browse-library" href="#/library" icon={<BookOutlined />}>
                查看知识库文档
              </Button>
            ))}
          <div className="chat-hint">
            {status && !status.llm
              ? '当前使用检索模式，可以查看资料原文和报表结果。'
              : '重要条款和金额请核对原始资料。'}
          </div>
        </footer>
      </div>
      <Drawer
        title={'历史记录 · ' + kb.name}
        open={showHistory}
        onClose={() => setShowHistory(false)}
      >
        <List
          dataSource={history}
          locale={{ emptyText: <Empty description="该知识库还没有对话" /> }}
          renderItem={(s) => (
            <List.Item>
              <button className="history-item" onClick={() => select(s)}>
                <strong>{s.title || '未命名对话'}</strong>
                <small>{formatTime(s.created_at)}</small>
              </button>
            </List.Item>
          )}
        />
      </Drawer>
      <Drawer title="引用来源" open={!!cite} onClose={() => setCite(undefined)} width={520}>
        {cite && (
          <>
            <h3>{cite.title}</h3>
            <p className="muted">{cite.locator}</p>
            <div className="excerpt">{cite.excerpt}</div>
            <Button
              icon={<DownloadOutlined />}
              onClick={() =>
                download(cite.version_id, cite.title).catch((e) => message.error(messageOf(e)))
              }
            >
              下载对应版本
            </Button>
          </>
        )}
      </Drawer>
    </section>
  )
}
