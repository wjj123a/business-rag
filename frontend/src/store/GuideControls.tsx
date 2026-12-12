import { useEffect, useRef, useState } from 'react'
import { type Decision, type GuideAction, type GuideService, type Preference } from './guideApi'
import { date, errorText, money, states } from './shop'
import { Dialog, Icon } from './ui'

export function Preferences({ service, close }: { service: GuideService; close: () => void }) {
  const [saved, setSaved] = useState<Preference>()
  const [value, setValue] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [remove, setRemove] = useState(false)
  const [revision, reload] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    setError('')
    service.memory(c.signal).then(
      (v) => {
        if (c.signal.aborted) return
        setSaved(v)
        setValue(v.preference)
      },
      (e) => {
        if (!c.signal.aborted) setError(errorText(e))
      },
    )
    return () => c.abort()
  }, [service, revision])
  async function write(text: string) {
    if (saving) return
    setSaving(true)
    setMessage('')
    setError('')
    try {
      const next = await service.remember(text)
      setSaved(next)
      setValue(next.preference)
      setMessage(text ? '已保存选购偏好。' : '已删除选购偏好。已有对话记录仍会保留。')
      setRemove(false)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog
      title="选购偏好"
      close={() => {
        if (!saving) close()
      }}
    >
      <section className="gd-memory">
        <h2>选购偏好</h2>
        <p>
          只记录你愿意分享的装备偏好。保存后，本店客服可在不同对话中使用，内容可能发送给云端模型。偏好保存
          30 天，可随时删除。请勿填写隐私信息。
        </p>
        {saved ? (
          <>
            <label>
              预算、用途或喜欢的款式
              <textarea
                value={value}
                disabled={saving || remove}
                maxLength={120}
                rows={4}
                placeholder="周末常去徒步，喜欢轻量装备和深色背包，预算 500 元以内。"
                onChange={(e) => {
                  setValue(e.target.value)
                  setMessage('')
                  setError('')
                }}
              />
            </label>
            <small>
              {value.length}/120
              {saved.expires_at ? ' · 当前偏好有效至 ' + date(saved.expires_at) : ''}
            </small>
            {message && <p role="status">{message}</p>}
            {remove ? (
              <>
                <p>删除后，本店客服将不再读取这条偏好。已有对话记录仍会保留。</p>
                <div className="gd-controls">
                  <button
                    className="btn outline"
                    disabled={saving}
                    onClick={() => setRemove(false)}
                  >
                    保留
                  </button>
                  <button className="btn dark" disabled={saving} onClick={() => write('')}>
                    确认删除
                  </button>
                </div>
              </>
            ) : (
              <div className="gd-controls">
                {saved.preference && (
                  <button
                    className="link"
                    disabled={saving}
                    onClick={() => {
                      setRemove(true)
                      setMessage('')
                      setError('')
                    }}
                  >
                    删除偏好
                  </button>
                )}
                <button
                  className="btn dark"
                  disabled={saving || !value.trim() || value.trim() === saved.preference}
                  onClick={() => write(value.trim())}
                >
                  {saving ? '正在保存…' : '保存偏好'}
                </button>
              </div>
            )}
          </>
        ) : (
          !error && <p role="status">正在读取偏好…</p>
        )}
        {error && (
          <p className="gd-error" role="alert">
            {error}{' '}
            {!saved && (
              <button className="link" onClick={() => reload((n) => n + 1)}>
                重试
              </button>
            )}
          </p>
        )}
      </section>
    </Dialog>
  )
}

const labels = {
  pending: '请核对后确认',
  confirmed: '已执行',
  dismissed: '已放弃',
  expired: '已过期',
  stale: '条件已变化',
}

// Keep the original server time budget when moving an open conversation between views.
const deadlines = new WeakMap<GuideAction, number>()
function deadlineFor(action: GuideAction) {
  if (action.status !== 'pending') return 0
  const known = deadlines.get(action)
  if (known !== undefined) return known
  const deadline =
    action.remaining_seconds == null
      ? Date.parse(action.expires_at)
      : Date.now() + Math.max(0, action.remaining_seconds) * 1000
  deadlines.set(action, deadline)
  return deadline
}

function ReviewFacts({ action }: { action: GuideAction }) {
  const review = action.review
  if (!review) return null
  return (
    <dl className="gc-review">
      {review.kind === 'cart' ? (
        <>
          <div>
            <dt>单价</dt>
            <dd>{money(review.unit_price)}</dd>
          </div>
          <div>
            <dt>本次加入</dt>
            <dd>{review.quantity} 件</dd>
          </div>
          <div>
            <dt>同规格数量</dt>
            <dd>
              {review.before} → {review.before + review.quantity} 件
            </dd>
          </div>
          <div>
            <dt>加入后小计</dt>
            <dd>{money(review.total)}</dd>
          </div>
        </>
      ) : (
        <>
          <div>
            <dt>订单尾号</dt>
            <dd>{review.tail}</dd>
          </div>
          <div>
            <dt>提议时状态</dt>
            <dd>{states[review.status]}</dd>
          </div>
          <div>
            <dt>订单金额</dt>
            <dd>{money(review.total)}</dd>
          </div>
        </>
      )}
    </dl>
  )
}

export function ActionCard({
  action,
  disabled,
  saving,
  decide,
  error,
  refresh,
}: {
  action: GuideAction
  disabled: boolean
  saving: boolean
  decide: (d: Decision) => void
  error?: string
  refresh: () => void
}) {
  const status = action.status
  const pending = status === 'pending'
  const deadline = deadlineFor(action)
  const [now, setNow] = useState(Date.now)
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000))
  const elapsed = pending && !seconds
  const submitted = useRef<GuideAction>()
  useEffect(() => {
    if (!pending || error || elapsed) return
    const tick = () => setNow(Date.now())
    const timer = window.setInterval(tick, 1000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [deadline, pending, error, elapsed])
  function choose(decision: Decision) {
    if (disabled || saving || !pending || error || submitted.current === action) return
    if (!(deadline > Date.now())) {
      setNow(Date.now())
      return
    }
    submitted.current = action
    decide(decision)
  }
  const verify = pending && (!!error || elapsed) && !saving
  return (
    <section
      className="gd-action"
      data-pending={pending}
      aria-label={action.title}
      aria-busy={saving}
    >
      <div className="gd-action-heading">
        <Icon
          name={
            status === 'confirmed'
              ? 'check'
              : action.target === 'cart'
                ? 'bag'
                : action.target === 'orders'
                  ? 'box'
                  : 'support'
          }
          size={19}
        />
        <b>{action.title}</b>
        <span>{saving ? '正在提交' : verify ? '请刷新状态' : labels[status]}</span>
      </div>
      <p className="gc-action-copy">{action.summary}</p>
      <ReviewFacts action={action} />
      {pending && !saving && !verify && (
        <div className="gc-time">
          <small>
            确认时将再次校验。
            {action.target === 'cart'
              ? '加购不会自动下单。'
              : action.target === 'orders'
                ? '订单操作仅为模拟。'
                : '确认后才会发送给商家。'}
          </small>
          <span role="timer" title={'有效期至 ' + date(action.expires_at)}>
            <Icon name="history" size={14} />
            剩余 {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
          </span>
        </div>
      )}
      {error && (
        <p role="alert" className="gd-error">
          {error}
        </p>
      )}
      {verify && !error && <small role="status">确认时间已到，请刷新查看最新状态。</small>}
      {action.result && (
        <p className="gd-receipt" role="status">
          {action.result}
        </p>
      )}
      {(status === 'expired' || status === 'stale') && (
        <small>如仍需要，请重新提问并核对新的操作内容。</small>
      )}
      {verify ? (
        <button type="button" className="link text-icon" disabled={disabled} onClick={refresh}>
          <Icon name="refresh" size={16} />
          刷新操作状态
        </button>
      ) : (
        pending && (
          <div className="gd-controls">
            <button
              type="button"
              className="btn dark"
              disabled={disabled || saving}
              onClick={() => choose('confirm')}
            >
              确认执行
            </button>
            <button
              type="button"
              className="btn outline"
              disabled={disabled || saving}
              onClick={() => choose('dismiss')}
            >
              放弃操作
            </button>
          </div>
        )
      )}
      {status === 'confirmed' &&
        (action.target === 'cart' ? (
          <a className="link text-icon" href="#/bag">
            查看购物车
            <Icon name="next" size={14} />
          </a>
        ) : action.target === 'orders' ? (
          <a
            className="link text-icon"
            href={
              action.review?.kind === 'order'
                ? '#/orders?q=' + encodeURIComponent(action.review.tail)
                : '#/orders'
            }
          >
            查看我的订单
            <Icon name="next" size={14} />
          </a>
        ) : (
          <button type="button" className="link text-icon" disabled={disabled} onClick={refresh}>
            <Icon name="refresh" size={16} />
            刷新商家回复
          </button>
        ))}
    </section>
  )
}
