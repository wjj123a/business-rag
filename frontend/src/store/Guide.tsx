import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  guideClient,
  type Ask,
  type Conversation,
  type GuideStep,
  type Turn,
  type Decision,
} from './guideApi'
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

import { GuidePanel, LiveSteps, ViewToggle, useDockWidth } from './GuidePanel'
import { GuideWelcome } from './GuideWelcome'
import { useGuideImage } from './GuideImage'
import './guideExperience.css'

const handoffPrefix = '转人工 · '
type Props = {
  expand: (link: string) => void
  minimize: (link: string) => void
  full: boolean
  open: boolean
  clearOrder: () => void
  orderQuestion?: string
  onReady: () => void
  close: () => void
  productId?: string
  shopName: string
}

export default function Guide({
  expand,
  minimize,
  full,
  open,
  onReady,
  close,
  productId,
  shopName,
  orderQuestion,
  clearOrder,
}: Props) {
  useLayoutEffect(onReady, [onReady])
  const visible = full || open
  const [dock, setDock] = useState(false)
  const dockWidth = useDockWidth()
  const [searchHistory, setSearchHistory] = useState('')
  const [newer, setNewer] = useState(false)
  const [steps, setSteps] = useState<GuideStep[]>([])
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
  const cachedDrafts = useRef(
    new Map<
      string,
      { general: typeof general; orderDraft?: typeof orderDraft; retry?: Ask | null }
    >(),
  )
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
  const [detachedProduct, setDetachedProduct] = useState<string>()
  const withoutProduct = !!productId && productId === detachedProduct
  const [listRevision, refreshList] = useState(0)
  const sending = useRef<AbortController | null>(null)
  // Correlate a lost final frame without matching by question text or resending automatically.
  const turnIds = useRef(new WeakMap<Ask, string>())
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
  const attachment = useGuideImage({
    service,
    scope: JSON.stringify([api.code, user?.id, selected]),
    maxLength: maxLength - draft.length - (draft.length ? 1 : 0),
    disabled: !visible || !!pending || !!deciding,
    onUse: (text) => {
      setDraft(draft ? draft + '\n' + text : text)
      requestAnimationFrame(() => input.current?.focus())
    },
  })
  const product = useData<Product>(
    api,
    visible && productId ? '/products/' + encodeURIComponent(productId) : null,
  )
  const current = withoutProduct ? undefined : product.data
  const waitingProduct = !!(productId && !withoutProduct && !current && !product.error)
  const historyMatches = sessions.filter((s) =>
    s.title.toLocaleLowerCase().includes(searchHistory.trim().toLocaleLowerCase()),
  )
  const fullLink =
    '#/guide' + (productId && !withoutProduct ? '?product=' + encodeURIComponent(productId) : '')
  const shopLink = productId ? '#/p/' + encodeURIComponent(productId) : '#/'
  useEffect(() => {
    if (!visible || (productId && productId !== detachedProduct)) setDetachedProduct(undefined)
  }, [visible, productId, detachedProduct])
  useLayoutEffect(() => {
    setHistoryOpen(false)
    setPreferences(false)
    setNewer(false)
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
          const expected = failed && turnIds.current.get(failed)
          if (!failed || (expected && rows.some((row) => row.id === expected))) {
            setFailed(null)
            setError('')
          }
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
  }, [partial, progress, steps, pending, turns, loading, visible, full, error])
  function select(id: string | null) {
    if (decisionLock.current) return
    if (id && id === selected) {
      setHistoryOpen(false)
      return
    }
    // A first question can be interrupted before it appears in the server's history list.
    const saved = cachedDrafts.current
    const slot =
      selected && (turns.length || sessions.some((s) => s.id === selected)) ? selected : ''
    saved.delete(slot)
    if ((slot || id) && (general.draft || orderDraft?.draft || failed || pending))
      saved.set(slot, { general, orderDraft, retry: pending || failed })
    if (saved.size > 20) saved.delete(saved.keys().next().value!)
    const previous = saved.get(id || '')
    saved.delete(id || '')
    if (orderQuestion) clearOrder()
    sending.current?.abort()
    sending.current = null
    setPartial('')
    setSteps([])
    setPending(null)
    setNewer(false)
    setUncertain(undefined)
    attachment.clear()
    follow.current = true
    service.select(id)
    setSelected(id)
    setHistoryOpen(false)
    setSearchHistory('')
    setTurns([])
    setLoading(!!id)
    setGeneral(previous?.general || { draft: '', handoff: false })
    setOrderDraft(previous?.orderDraft)
    setFailed(previous?.retry || null)
    setError(previous?.retry ? '上次回复尚未确认完成，请先查看记录。' : '')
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
      attachment.active ||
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
    setSteps([])
    setNewer(false)
    setPartial('')
    if (!retry && question === composed) edit({ draft: '', handoff: false })
    setFailed(null)
    setError('')
    follow.current = true
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, 120000)
    try {
      const result = await service.ask(
        request,
        controller.signal,
        (id, turnId) => {
          if (sending.current !== controller) return
          if (turnId) turnIds.current.set(request, turnId)
          service.select(id)
          setSelected(id)
        },
        (text) => {
          if (sending.current === controller) setPartial((old) => old + text)
        },
        (text) => {
          if (sending.current === controller) setProgress(text)
        },
        (step) => {
          if (sending.current !== controller) return
          setProgress('')
          setSteps((prev) => [...prev, step])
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
      if (!controller.signal.aborted && turnIds.current.has(request)) reload((x) => x + 1)
      setError(
        timedOut
          ? '等待客服回复超时。可重试或查看历史对话。'
          : controller.signal.aborted
            ? '已停止接收。可重试或查看历史对话。'
            : errorText(e),
      )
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
      <button className="gd-new craft-control" disabled={!!deciding} onClick={() => select(null)}>
        <Icon name="plus" size={17} />
        新对话
      </button>
      {sessions.length > 3 && (
        <label className="gd-history-search">
          <Icon name="search" size={17} />
          <input
            aria-label="搜索历史对话"
            type="search"
            placeholder="搜索历史对话"
            value={searchHistory}
            onChange={(e) => setSearchHistory(e.target.value)}
          />
        </label>
      )}
      {pending && <small>切换对话会停止当前回复</small>}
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
        ) : !historyMatches.length ? (
          <p className="gd-note">找不到匹配的对话</p>
        ) : (
          historyMatches.map((s) => (
            <button
              key={s.id}
              disabled={!!deciding}
              aria-current={selected === s.id ? 'true' : undefined}
              onClick={() => select(s.id)}
            >
              <Icon name="chat" size={16} />
              <span>{s.title}</span>
              <small>{date(s.updated_at)}</small>
            </button>
          ))
        )}
      </div>
      <div className="gd-who">
        <Icon name="user" size={20} />
        <div>
          <b>{user ? user.username : '访客模式'}</b>
          <small>{user ? '记录保存在当前店铺' : '仅限本次浏览器会话'}</small>
        </div>
      </div>
    </aside>
  )
  const pane = (
    <div className={'gd-shell ' + (full ? 'gd-full' : 'gd-side')}>
      {history}
      <div className="gd-chat" {...attachment.dropProps}>
        {attachment.dragging && (
          <div className="gd-drop-hint" role="status">
            松开即可预览截图
          </div>
        )}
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
            className="icon gd-start"
            aria-label="开始新对话"
            title="开始新对话"
            disabled={!!deciding || !!pending}
            onClick={() => select(null)}
          >
            <Icon name="plus" size={20} />
          </button>
          {full && (
            <>
              <button
                className="icon gd-minimize"
                aria-label="收回客服浮窗"
                title="收回客服浮窗"
                onClick={() => minimize(shopLink)}
              >
                <Icon name="collapse" size={18} />
              </button>
              <Appearance />
            </>
          )}
          {!full && (
            <>
              <ViewToggle dock={dock} toggle={() => setDock((prev) => !prev)} />
              <a
                className="icon"
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
                  e.preventDefault()
                  expand(fullLink)
                }}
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
            setNewer(!follow.current && (!!turns.length || !!pending))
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
              {!turns.length && !pending && !failed && (
                <GuideWelcome
                  current={current}
                  handoff={handoff}
                  fullLink={fullLink}
                  disabled={waitingProduct || attachment.active}
                  send={send}
                  order={orderQuestion}
                />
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
                  {(!partial || steps.length > 0) && (
                    <LiveSteps progress={progress} steps={steps} />
                  )}
                  {partial && <div className="gd-answer gd-live">{partial}</div>}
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
            {newer && (
              <button
                className="gd-jump"
                onClick={() => {
                  if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
                  setNewer(false)
                  follow.current = true
                }}
              >
                <Icon name="down" size={16} />
                回到最新
              </button>
            )}
            {attachment.panel}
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
                  onClick={() => setDetachedProduct(productId)}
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
                      : '说说你的需求，或粘贴商品截图…'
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
                {attachment.button}
                <small className={'gd-length' + (draft.length > maxLength - 50 ? ' near' : '')}>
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
                    disabled={
                      loading || !canSend || waitingProduct || !!deciding || attachment.active
                    }
                  >
                    <Icon name="send" size={20} />
                  </button>
                )}
              </div>
            </form>
            <small className="gd-privacy">
              问题可能由云端 AI 解答。未解决或收到负反馈时可能转为店内工单，请勿发送隐私信息。
            </small>
          </div>
        </div>
      </div>
    </div>
  )
  return (
    <>
      {full ? (
        pane
      ) : (
        <GuidePanel close={close} dock={dock} {...dockWidth}>
          {pane}
        </GuidePanel>
      )}
      {user && preferences && <Preferences service={service} close={() => setPreferences(false)} />}
    </>
  )
}
