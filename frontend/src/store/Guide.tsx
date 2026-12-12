import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { guideClient, type Ask, type Conversation, type Turn, type Decision } from './guideApi'
import { AgentTrace } from '../AgentTrace'
import { Appearance } from '../Appearance'
import { ActionCard, Preferences } from './GuideControls'
import { GuideFeedback } from './GuideFeedback'
import { Reply } from './GuideReply'
import { useStore } from './session'
import { date, errorText, Failure, useData, type Product } from './shop'
import { Brand, Icon } from './ui'
import './guide.css'
import { Mark } from './GuideLauncher'

const prompts = [
  '500 元以内，推荐一款周末徒步用的防雨背包',
  '对比 A1001 和 B2001，有讲解视频吗？',
  '首单怎么享受优惠？',
  '七天无理由退货有哪些条件？',
]
const contextual = ['这款适合什么场景？', '有哪些规格，多少钱？', '有图片或讲解视频吗？']
const handoffPrefix = '转人工 · '
const personal = [
  '上次买的黑色背包现在便宜吗？',
  '我的最近一笔订单到哪了？',
  '帮我算一下购物车到手价',
  '帮我把 B2001-02 加入购物车',
]
type Props = {
  full: boolean
  open: boolean
  orderQuestion?: string
  onReady: () => void
  close: () => void
  productId?: string
  shopName: string
}

function Drawer({ close, children }: { close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!,
      overflow = document.body.style.overflow
    el.showModal()
    document.body.style.overflow = 'hidden'
    return () => {
      el.close()
      document.body.style.overflow = overflow
    }
  }, [])
  return (
    <dialog
      className="gd-drawer"
      ref={ref}
      aria-label="星禾智能客服"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
        const link = (e.target as Element).closest('a')
        if (link?.hash && link.hash === location.hash) close()
      }}
    >
      {children}
    </dialog>
  )
}
function Trail() {
  return (
    <svg className="gd-trail" viewBox="0 0 400 200" aria-hidden="true">
      <circle cx="285" cy="65" r="36" className="gd-sun" />
      <path
        d="M0 178 62 138 103 148 198 60 222 79 283 28 319 65 346 54 400 95V200H0Z"
        fill="currentColor"
        opacity=".2"
      />
      <path
        d="M94 166 198 60 174 107 192 101 169 135 215 115 283 28 254 93 280 76 257 133 338 80 400 111V200H94Z"
        fill="currentColor"
        opacity=".32"
      />
      <path
        d="M0 200 78 178 158 124 186 135 224 104 254 119 273 114 321 82 375 76 400 60V200Z"
        fill="currentColor"
        opacity=".48"
      />
      <path
        d="M44 200 138 178 167 179 236 143 271 149 304 132 339 132 400 96V200Z"
        fill="currentColor"
        opacity=".65"
      />
      <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
        <path d="M122 154 198 60 222 79 283 28 319 65 346 54 400 95" />
        <path d="m173 91 13 2 12-8 5 13 12-12M246 60l16 6 17-12 11 14 9-8 21 6" />
      </g>
      <path
        d="M115 205C143 173 271 183 242 159S179 144 213 122L280 89Q311 76 330 99"
        fill="none"
        stroke="var(--surface)"
        strokeWidth="2"
        strokeDasharray="4 5"
        strokeLinecap="round"
      />
      <circle cx="330" cy="99" r="6" fill="var(--surface)" stroke="currentColor" strokeWidth="3" />
    </svg>
  )
}

export default function Guide({
  full,
  open,
  onReady,
  close,
  productId,
  shopName,
  orderQuestion,
}: Props) {
  useLayoutEffect(onReady, [onReady])
  const visible = full || open
  const { api, user, openLogin, busy, refreshCommerce } = useStore()
  const service = useMemo(() => guideClient(api, user?.id), [api, user?.id])
  const [selected, setSelected] = useState(service.selected)
  const [sessions, setSessions] = useState<Conversation[]>([])
  const [historyError, setHistoryError] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [loading, setLoading] = useState(!!selected)
  const [error, setError] = useState('')
  const [failed, setFailed] = useState<Ask | null>(null)
  // The general draft and the current order question must not replace each other.
  const [general, setGeneral] = useState({ draft: '', handoff: false })
  const [orderDraft, setOrderDraft] = useState<{
    question: string
    draft: string
    handoff: boolean
  }>()
  const initialOrder = { question: orderQuestion || '', draft: orderQuestion || '', handoff: false }
  const { draft, handoff } = orderQuestion
    ? orderDraft?.question === orderQuestion
      ? orderDraft
      : initialOrder
    : general
  function edit(patch: Partial<typeof general>) {
    if (orderQuestion) {
      setOrderDraft((prev) => ({
        ...(prev?.question === orderQuestion ? prev : initialOrder),
        ...patch,
      }))
    } else setGeneral((prev) => ({ ...prev, ...patch }))
  }
  const setDraft = (value: string) => edit({ draft: value })
  const setHandoff = (value: boolean) => edit({ handoff: value })
  const maxLength = 500 - (handoff ? handoffPrefix.length : 0)
  const canSend = !!draft.trim() && draft.length <= maxLength
  const composed = (handoff ? handoffPrefix : '') + draft.trim()
  const [pending, setPending] = useState<Ask | null>(null)
  const [partial, setPartial] = useState('')
  const [progress, setProgress] = useState('')
  const [preferences, setPreferences] = useState(false)
  const [deciding, setDeciding] = useState('')
  const [uncertain, setUncertain] = useState<{ id: string; message: string }>()
  const decisionLock = useRef(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const showHistory = useRef<HTMLButtonElement>(null)
  const hideHistory = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!historyOpen) return
    hideHistory.current?.focus({ preventScroll: true })
    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setHistoryOpen(false)
      }
    }
    document.addEventListener('keydown', cancel)
    return () => {
      document.removeEventListener('keydown', cancel)
      showHistory.current?.focus({ preventScroll: true })
    }
  }, [historyOpen])
  const [revision, reload] = useState(0)
  const [withoutProduct, setWithoutProduct] = useState(false)
  const [listRevision, refreshList] = useState(0)
  const sending = useRef<AbortController | null>(null)
  const scroll = useRef<HTMLDivElement>(null),
    input = useRef<HTMLTextAreaElement>(null)
  const follow = useRef(true),
    lastReply = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (open && orderQuestion) {
      input.current?.focus({ preventScroll: true })
    } else if (!open) {
      setOrderDraft((prev) => (prev?.draft ? prev : undefined))
    }
  }, [open, orderQuestion])
  const product = useData<Product>(
    api,
    visible && productId ? '/products/' + encodeURIComponent(productId) : null,
  )
  const current = withoutProduct ? undefined : product.data
  const waitingProduct = !!(productId && !withoutProduct && !current && !product.error)
  const fullLink =
    '#/guide' + (productId && !withoutProduct ? '?product=' + encodeURIComponent(productId) : '')
  const shopLink = productId ? '#/p/' + encodeURIComponent(productId) : '#/'
  useEffect(() => setWithoutProduct(false), [productId])
  useEffect(() => {
    setHistoryOpen(false)
    setPreferences(false)
    follow.current = true
  }, [visible, full])
  useEffect(
    () => () => {
      sending.current?.abort()
      sending.current = null
    },
    [],
  )
  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    setHistoryError('')
    service.sessions(controller.signal).then(
      (items) => {
        if (!controller.signal.aborted) setSessions(items)
      },
      (e) => {
        if (!controller.signal.aborted) setHistoryError(errorText(e))
      },
    )
    return () => controller.abort()
  }, [visible, service, listRevision])
  // A reopened panel must fetch currently visible answers, including withdrawn-source markers.
  useLayoutEffect(() => {
    if (!visible || sending.current || decisionLock.current) return
    if (!selected) {
      setTurns([])
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    service
      .history(selected, controller.signal)
      .then(
        (rows) => {
          if (controller.signal.aborted) return
          setTurns(rows)
          setUncertain(undefined)
          if (!failed) setError('')
        },
        (e) => {
          if (controller.signal.aborted) return
          setTurns([])
          if (e instanceof Failure && (e.status === 403 || e.status === 404)) {
            service.select(null)
            setSelected(null)
          }
          setError(errorText(e))
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [visible, selected, service, revision])
  useEffect(() => {
    if (!visible) return
    const resume = () => {
      if (!document.hidden && !sending.current) {
        reload((x) => x + 1)
        refreshList((x) => x + 1)
      }
    }
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pageshow', resume)
    return () => {
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pageshow', resume)
    }
  }, [visible])
  useLayoutEffect(() => {
    const el = scroll.current
    if (el && follow.current) {
      if (!pending && !turns.length && !error) {
        el.scrollTop = 0
        return
      }
      const last = lastReply.current
      el.scrollTop =
        !pending && !error && last
          ? Math.min(
              el.scrollHeight - el.clientHeight,
              el.scrollTop + last.getBoundingClientRect().top - el.getBoundingClientRect().top - 12,
            )
          : el.scrollHeight
    }
  }, [partial, progress, pending, turns, loading, visible, full, error])
  function select(id: string | null) {
    if (sending.current || decisionLock.current) return
    follow.current = true
    service.select(id)
    setSelected(id)
    setHistoryOpen(false)
    setTurns([])
    setLoading(!!id)
    setDraft('')
    setHandoff(false)
    setFailed(null)
    setError('')
    reload((x) => x + 1)
  }
  function updateTurn(id: string, patch: Partial<Turn>) {
    follow.current = false
    setTurns((rows) => rows.map((t) => (t.id === id ? { ...t, ...patch } : t)))
  }
  async function decide(id: string, decision: Decision) {
    if (!user || busy || decisionLock.current || sending.current || loading) return
    decisionLock.current = true
    setDeciding(id)
    const ctrl = new AbortController()
    const timeout = setTimeout(() => ctrl.abort(), 30000)
    try {
      const updated = await service.decide(id, decision, ctrl.signal)
      if (updated.id !== id || updated.status === 'pending')
        throw new Error('暂时无法核实操作结果。')
      setTurns((rows) => rows.map((t) => (t.action?.id === id ? { ...t, action: updated } : t)))
      setUncertain(undefined)
      refreshList((x) => x + 1)
      reload((x) => x + 1)
    } catch (e) {
      setUncertain({ id, message: errorText(e) + ' 请先刷新核对结果，避免重复操作。' })
    } finally {
      clearTimeout(timeout)
      decisionLock.current = false
      setDeciding('')
      refreshCommerce()
    }
  }
  async function send(question: string, retry?: Ask) {
    if (
      sending.current ||
      decisionLock.current ||
      loading ||
      waitingProduct ||
      !question.trim() ||
      question.length > 500
    )
      return
    const request = retry || {
      question: question.trim(),
      product_id: current?.id || null,
      session_id: selected,
      request_key: crypto.randomUUID(),
    }
    const controller = new AbortController()
    sending.current = controller
    setHistoryOpen(false)
    setPending(request)
    setProgress('')
    setPartial('')
    setDraft('')
    setHandoff(false)
    setFailed(null)
    setError('')
    follow.current = true
    const timeout = setTimeout(() => controller.abort(), 120000)
    try {
      const result = await service.ask(
        request,
        controller.signal,
        (id) => {
          if (sending.current !== controller) return
          service.select(id)
          setSelected(id)
        },
        (text) => {
          if (sending.current === controller) setPartial((old) => old + text)
        },
        (text) => {
          if (sending.current === controller) setProgress(text)
        },
      )
      if (sending.current !== controller) return
      setTurns((old) => [...old.filter((t) => t.id !== result.id), result])
      // Earlier answers may now refer to withdrawn knowledge or superseded product data.
      if (turns.length) reload((x) => x + 1)
      refreshList((x) => x + 1)
    } catch (e) {
      if (sending.current !== controller) return
      setFailed(request)
      setError(controller.signal.aborted ? '已停止接收。可重试或查看历史对话。' : errorText(e))
      refreshList((x) => x + 1)
    } finally {
      clearTimeout(timeout)
      if (sending.current === controller) {
        sending.current = null
        setPending(null)
        setPartial('')
      }
    }
  }
  if (!visible) return null
  const history = (
    <aside
      className={'gd-history' + (historyOpen ? ' gd-shown' : '')}
      aria-label="历史对话"
      id="gd-history"
    >
      {full && <Brand />}
      <div className="gd-history-title">
        <b>历史对话</b>
        <button
          ref={hideHistory}
          className="icon gd-history-close"
          aria-label="收起历史"
          onClick={() => setHistoryOpen(false)}
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <button
        className="gd-new craft-control"
        disabled={!!pending || !!deciding}
        onClick={() => select(null)}
      >
        <Icon name="plus" size={17} />
        新对话
      </button>
      <div className="gd-history-list">
        {historyError ? (
          <p role="alert">
            {historyError}{' '}
            <button className="link" onClick={() => refreshList((x) => x + 1)}>
              重试
            </button>
          </p>
        ) : !sessions.length ? (
          <div className="gd-history-empty">
            <Icon name="history" size={24} />
            <small>开始咨询后，对话会显示在这里。</small>
          </div>
        ) : (
          sessions.map((s) => (
            <button
              key={s.id}
              disabled={!!pending || !!deciding}
              aria-current={selected === s.id ? 'true' : undefined}
              onClick={() => select(s.id)}
            >
              <Icon name="book" size={16} />
              <span>{s.title}</span>
              <small>{date(s.updated_at)}</small>
            </button>
          ))
        )}
      </div>
      <small>
        {user ? '当前顾客 · ' + user.username : '访客记录仅限当前浏览器会话，登录后单独保存。'}
      </small>
    </aside>
  )
  const pane = (
    <div className={'gd-shell ' + (full ? 'gd-full' : 'gd-side')}>
      {history}
      <div className="gd-chat">
        <header className="gd-head">
          {full && (
            <a href={shopLink} className="gd-back" aria-label="返回商城">
              <Icon name="back" size={19} />
              <span>返回商城</span>
            </a>
          )}
          <Mark />
          <div className="gd-name">
            <b>星禾智能客服</b>
            <small>{shopName}</small>
          </div>
          <a className="tk-head-link" href="#/tickets" aria-label="我的工单">
            <Icon name="book" size={18} />
            <span>我的工单</span>
          </a>
          <button
            ref={showHistory}
            className="icon gd-history-toggle"
            aria-label="历史对话"
            title="历史对话"
            aria-controls="gd-history"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen(true)}
          >
            <Icon name="history" size={20} />
          </button>
          <button
            className="icon"
            aria-label="开始新对话"
            title="开始新对话"
            disabled={!!pending || !!deciding}
            onClick={() => select(null)}
          >
            <Icon name="plus" size={20} />
          </button>
          {full && <Appearance />}
          {!full && (
            <>
              <a
                className="icon"
                aria-label="展开独立客服页"
                title="展开独立客服页"
                href={fullLink}
              >
                <Icon name="expand" size={18} />
              </a>
              <button className="icon" aria-label="关闭智能客服" onClick={close}>
                <Icon name="close" size={20} />
              </button>
            </>
          )}
        </header>
        <div
          className="gd-scroll"
          ref={scroll}
          onScroll={(e) => {
            const el = e.currentTarget
            follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 100
          }}
        >
          <div className="gd-feed">
            {loading && (
              <p className="gd-note" role="status">
                正在读取对话…
              </p>
            )}
            {/* Keep unsent service notes while the tab refreshes. Hide old answers until revalidated. */}
            <div hidden={loading}>
              {!turns.length && !pending && !failed && handoff && (
                <section className="gd-welcome">
                  <div className="gd-scene">
                    <Trail />
                    <span>
                      <Icon name="support" size={16} /> 人工服务
                    </span>
                    <h1>给店铺留言</h1>
                    <p>
                      请在下方描述遇到的问题。商家稍后会在这里回复，你可以通过历史对话回来查看。
                    </p>
                  </div>
                  <p className="gd-note">
                    确认提交后，店铺管理员将看到你的商城用户名和这条留言。请勿提供手机号、地址或支付信息。
                  </p>
                </section>
              )}
              {!turns.length && !pending && !failed && !handoff && (
                <section className="gd-welcome">
                  <div className="gd-scene">
                    <Trail />
                    <span>
                      <Icon name="support" size={16} /> 星禾装备向导
                    </span>
                    <h1>{current ? '想了解这款装备？' : '这次，准备去哪儿？'}</h1>
                    <p>挑装备、比价格、查物流。改动购物车或订单前，先请你确认。</p>
                  </div>
                  <h2>试着问我</h2>
                  {(current ? contextual : prompts).map((q, i) => (
                    <button key={q} disabled={waitingProduct} onClick={() => send(q)}>
                      <Icon
                        name={
                          (current
                            ? (['search', 'tag', 'book'] as const)
                            : (['bag', 'book', 'tag', 'box'] as const))[i]
                        }
                        size={18}
                      />
                      <span>{q}</span>
                      <Icon name="next" size={16} />
                    </button>
                  ))}
                  {user ? (
                    <>
                      <h2>我的购物与订单</h2>
                      {personal.map((q, i) => (
                        <button
                          key={q}
                          className="gd-personal"
                          disabled={waitingProduct}
                          onClick={() => send(q)}
                        >
                          <Icon name={(['history', 'truck', 'tag', 'bag'] as const)[i]} size={18} />
                          <span>{q}</span>
                          <Icon name="next" size={16} />
                        </button>
                      ))}
                    </>
                  ) : (
                    <div className="gd-signin">
                      <Icon name="user" size={18} />
                      <span>登录后可查订单、比历史价格，也能保存选购偏好。</span>
                      <button className="link" onClick={() => openLogin(fullLink)}>
                        顾客登录
                      </button>
                    </div>
                  )}
                </section>
              )}
              {turns.map((turn, i) => (
                <article
                  key={turn.id}
                  ref={i === turns.length - 1 ? lastReply : null}
                  className="gd-turn"
                >
                  <p className="gd-question">{turn.question}</p>
                  <div className="gd-by">
                    <Mark />
                    星禾智能客服 <time>{date(turn.created_at)}</time>
                  </div>
                  {turn.mode !== 'withdrawn' && turn.trace && <AgentTrace trace={turn.trace} />}
                  {(!turn.action || turn.mode === 'withdrawn') && <Reply turn={turn} />}
                  {turn.mode === 'agent' && !turn.action && turn.trace?.status === 'ok' && (
                    <small className="gd-note">
                      查询结果以当时为准，最新价格和订单状态请重新查询。
                    </small>
                  )}
                  {turn.mode !== 'withdrawn' &&
                    turn.action &&
                    user &&
                    !(turn.ticket && !turn.action.target && turn.action.status === 'confirmed') && (
                      <ActionCard
                        key={turn.action.id}
                        action={turn.action}
                        disabled={busy || !!pending || !!deciding}
                        saving={deciding === turn.action.id}
                        error={uncertain?.id === turn.action.id ? uncertain.message : undefined}
                        decide={(d) => decide(turn.action!.id, d)}
                        refresh={() => {
                          reload((x) => x + 1)
                          refreshCommerce()
                        }}
                      />
                    )}
                  {!user && turn.trace?.status === 'login' && (
                    <button className="link" onClick={() => openLogin(fullLink)}>
                      登录顾客账号后重新提问
                    </button>
                  )}
                  <GuideFeedback
                    turn={turn}
                    service={service}
                    disabled={!!pending || !!deciding}
                    change={(patch) => updateTurn(turn.id, patch)}
                  />
                </article>
              ))}
              {pending && (
                <article className="gd-turn">
                  <p className="gd-question">{pending.question}</p>
                  <div className="gd-by">
                    <Mark />
                    星禾智能客服
                  </div>
                  <div className="gd-answer gd-live" role="status">
                    {partial || progress || '正在查找店铺资料…'}
                  </div>
                </article>
              )}
              {failed && <p className="gd-question">{failed.question}</p>}
              {error && (
                <div className="gd-error" role="alert">
                  {error}{' '}
                  {failed ? (
                    <>
                      <button className="link" onClick={() => send(failed.question, failed)}>
                        重试本次提问
                      </button>{' '}
                      <button
                        className="link"
                        onClick={() => {
                          const message = !!user && failed.question.startsWith(handoffPrefix)
                          setHandoff(message)
                          setDraft(
                            message ? failed.question.slice(handoffPrefix.length) : failed.question,
                          )
                          setError('')
                          setFailed(null)
                          input.current?.focus()
                        }}
                      >
                        编辑问题
                      </button>
                    </>
                  ) : (
                    <button className="link" onClick={() => reload((x) => x + 1)}>
                      重新加载
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="gd-compose">
          <div>
            {current && (
              <div className="gd-context">
                <img src={current.image} alt="" />
                <span>
                  正在咨询 <b>{current.name}</b>
                </span>
                <button
                  className="icon"
                  title="取消关联"
                  aria-label="取消关联商品"
                  onClick={() => setWithoutProduct(true)}
                >
                  <Icon name="close" size={15} />
                </button>
              </div>
            )}
            {productId && !withoutProduct && !current && (
              <small>
                {product.error ? '该商品暂不可用，可继续咨询其他装备。' : '正在读取商品…'}
              </small>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (canSend) void send(composed)
              }}
            >
              {handoff && (
                <p className="gd-handoff-note">
                  请写明需要商家处理的问题。发送后还需确认，商家会在本对话中留言回复。
                </p>
              )}
              <textarea
                aria-label="咨询问题"
                rows={2}
                maxLength={maxLength}
                placeholder={
                  handoff
                    ? '想请店铺管理员帮你处理什么？'
                    : current
                      ? '想了解它的规格、用途或搭配？'
                      : '说说你的需求、预算或想了解的商品…'
                }
                value={draft}
                ref={input}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    if (canSend) void send(composed)
                  }
                }}
              />
              <div className="gd-send-row">
                <small>
                  {draft.length}/{maxLength}
                </small>
                {user && (
                  <button
                    type="button"
                    className="gd-pref-button"
                    onClick={() => setPreferences(true)}
                  >
                    <Icon name="user" size={15} />
                    选购偏好
                  </button>
                )}
                {user && !pending && (
                  <button
                    type="button"
                    className="gd-pref-button"
                    aria-pressed={handoff}
                    disabled={!handoff && draft.length + handoffPrefix.length > 500}
                    onClick={() => {
                      setHandoff(!handoff)
                      input.current?.focus()
                    }}
                  >
                    <Icon name="support" size={15} />
                    {handoff ? '退出留言' : '人工留言'}
                  </button>
                )}
                {pending ? (
                  <button
                    type="button"
                    className="gd-stop"
                    onClick={() => sending.current?.abort()}
                  >
                    停止接收
                  </button>
                ) : (
                  <button
                    className="gd-send"
                    type="submit"
                    aria-label={handoff ? '预览留言' : '发送问题'}
                    disabled={loading || !canSend || waitingProduct || !!deciding}
                  >
                    <Icon name="send" size={20} />
                  </button>
                )}
              </div>
            </form>
            <small className="gd-privacy">
              问题可能由云端 AI
              处理。未解答或收到负反馈时，本条问题可能转为店内工单。留言不会自动公开，请勿发送隐私信息。
            </small>
          </div>
        </div>
      </div>
    </div>
  )
  return (
    <>
      {full ? pane : <Drawer close={close}>{pane}</Drawer>}
      {user && preferences && <Preferences service={service} close={() => setPreferences(false)} />}
    </>
  )
}
