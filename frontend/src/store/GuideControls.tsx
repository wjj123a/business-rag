import { useEffect, useState } from 'react'
import { type Decision, type GuideAction, type GuideService, type Preference } from './guideApi'
import { date, errorText } from './shop'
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
  // Use server-relative validity. A skewed device clock must not extend a confirmation.
  const [elapsed, setElapsed] = useState(false)
  useEffect(() => {
    setElapsed(false)
    if (action.status !== 'pending' || action.remaining_seconds == null) return
    const timer = setTimeout(() => setElapsed(true), Math.max(0, action.remaining_seconds) * 1000)
    return () => clearTimeout(timer)
  }, [action])
  const status = action.status
  const pending = status === 'pending'
  return (
    <section className="gd-action" data-pending={pending} aria-label={action.title}>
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
        <span>{saving ? '正在提交' : elapsed && pending ? '请刷新状态' : labels[status]}</span>
      </div>
      <p>{action.summary}</p>
      {pending && (
        <small>
          请在 {date(action.expires_at)} 前核对。点击确认后，系统会再次校验并执行这项操作。
        </small>
      )}
      {error && (
        <p role="alert" className="gd-error">
          {error}
        </p>
      )}
      {action.result && (
        <p className="gd-receipt" role="status">
          {action.result}
        </p>
      )}
      {(status === 'expired' || status === 'stale') && (
        <small>如仍需要，请重新提问并核对新的操作内容。</small>
      )}
      {pending && (error || elapsed) && !saving ? (
        <button className="link" disabled={disabled} onClick={refresh}>
          刷新操作状态
        </button>
      ) : (
        pending && (
          <div className="gd-controls">
            <button className="btn dark" disabled={disabled} onClick={() => decide('confirm')}>
              确认执行
            </button>
            <button className="btn outline" disabled={disabled} onClick={() => decide('dismiss')}>
              放弃操作
            </button>
          </div>
        )
      )}
      {status === 'confirmed' &&
        (action.target === 'cart' ? (
          <a className="link" href="#/bag">
            查看购物车
          </a>
        ) : action.target === 'orders' ? (
          <a className="link" href="#/orders">
            查看我的订单
          </a>
        ) : (
          <button className="link" disabled={disabled} onClick={refresh}>
            刷新商家回复
          </button>
        ))}
    </section>
  )
}
