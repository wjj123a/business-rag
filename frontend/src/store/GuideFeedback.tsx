import { useRef, useState } from 'react'
import './tickets.css'
import type { Feedback, GuideService, Turn } from './guideApi'
import { errorText } from './shop'
import { Thread } from './Tickets'
import { Icon } from './ui'

const reasons = ['没有回答问题', '信息有误', '缺少细节', '操作未完成']

export function GuideFeedback({
  turn,
  service,
  disabled,
  change,
}: {
  turn: Turn
  service: GuideService
  disabled: boolean
  change: (patch: Partial<Turn>) => void
}) {
  const [editing, edit] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const rating = turn.feedback?.rating
  const ticket = turn.ticket
  const unsharedHandoff = turn.action && !turn.action.target && turn.action.status !== 'confirmed'
  const pending = busy || disabled
  async function save(rating: Feedback['rating']) {
    if (lock.current || disabled) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      change(
        await service.feedback(turn.id, { rating, reason: rating === 'down' ? reason.trim() : '' }),
      )
      edit(false)
    } catch (e) {
      setError(errorText(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <>
      {turn.mode !== 'withdrawn' && !unsharedHandoff && (
        <div className="tk-feedback" aria-busy={busy}>
          <div className="tk-row">
            <small role="status">
              {busy ? '正在提交反馈…' : rating ? '已收到反馈' : '这条回答有帮助吗？'}
            </small>
            <button
              aria-pressed={rating === 'up'}
              disabled={pending || (rating === 'up' && !editing)}
              onClick={() => save('up')}
            >
              <Icon name="check" size={15} />
              有帮助
            </button>
            <button
              aria-pressed={rating === 'down'}
              aria-expanded={editing}
              disabled={pending}
              onClick={() => {
                setReason(turn.feedback?.reason || '')
                edit(!editing)
                setError('')
              }}
            >
              <Icon name="support" size={15} />
              没解决
            </button>
          </div>
          {editing && (
            <form
              className="tk-comment"
              onSubmit={(e) => {
                e.preventDefault()
                void save('down')
              }}
            >
              <b>哪里需要改进？</b>
              <div className="tk-row">
                {reasons.map((value) => (
                  <button
                    key={value}
                    type="button"
                    disabled={pending}
                    aria-pressed={reason === value}
                    onClick={() => setReason(value === reason ? '' : value)}
                  >
                    {value}
                  </button>
                ))}
              </div>
              <textarea
                aria-label="反馈原因"
                placeholder="也可以直接描述问题（选填，最多 200 字）"
                rows={2}
                disabled={pending}
                maxLength={200}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <div className="gc-feedback-hint">
                <small>提交后，本条问题和反馈会交给本店商家跟进。请勿填写隐私信息。</small>
                <small>{reason.length} / 200</small>
              </div>
              <div className="tk-row tk-controls">
                <button type="submit" className="btn dark" disabled={pending}>
                  {busy ? '提交中…' : '提交反馈'}
                </button>
                <button
                  type="button"
                  className="btn outline"
                  disabled={pending}
                  onClick={() => edit(false)}
                >
                  取消
                </button>
              </div>
            </form>
          )}
          {error && (
            <p role="alert" className="tk-error">
              {error}
            </p>
          )}
        </div>
      )}
      {ticket && (
        <Thread
          key={ticket.id}
          inline
          service={service}
          ticket={ticket}
          disabled={pending}
          change={(ticket) => change({ ticket })}
        />
      )}
    </>
  )
}
