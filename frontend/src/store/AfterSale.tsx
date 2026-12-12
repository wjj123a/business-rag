import { useRef, useState } from 'react'
import './tickets.css'
import { date, errorText, money, returning, returnStates, type AfterSale, type Order } from './shop'
import { useStore } from './session'
import { ticketLink } from './Tickets'
import { Dialog, Icon } from './ui'

const actions = {
  apply: '申请退换货',
  cancel: '撤销售后申请',
  send: '模拟寄回',
}
const instructions = {
  requested: '申请已提交，等待商家审核。可在售后工单里补充情况。',
  approved: '商家已同意申请。请点击「模拟寄回」，无需实际寄件。',
  returned: '已模拟寄回，等待商家确认收件。',
  completed: '本次售后已完成。',
  rejected: '如需进一步帮助，请通过客服咨询。',
  cancelled: '本次申请已撤销。',
}

export function AfterSalePanel({ order, reload }: { order: Order; reload: () => void }) {
  const { api, notify, refresh } = useStore()
  const sale = order.after_sale
  const [mode, setMode] = useState<keyof typeof actions>()
  const [kind, setKind] = useState<AfterSale['kind']>('return')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const retry = useRef<{ kind: AfterSale['kind']; reason: string; request_key: string }>()
  const canApply = ['shipped', 'completed'].includes(order.status) && !returning(sale)
  if (!sale && !canApply) return null

  function open(value?: keyof typeof actions) {
    if (lock.current) return
    setError('')
    setMode(value)
  }
  async function submit() {
    if (lock.current || !mode) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      if (mode === 'apply') {
        const trimmed = reason.trim()
        if (!trimmed) return
        if (retry.current?.kind !== kind || retry.current.reason !== trimmed)
          retry.current = { kind, reason: trimmed, request_key: crypto.randomUUID() }
        await api.request<AfterSale>(
          '/orders/' + encodeURIComponent(order.id) + '/returns',
          'POST',
          retry.current,
        )
        retry.current = undefined
        notify('售后申请已提交，可在订单详情查看进度。')
      } else if (sale) {
        await api.request<AfterSale>('/returns/' + encodeURIComponent(sale.id), 'POST', {
          action: mode,
        })
        notify(mode === 'cancel' ? '已撤销售后申请' : '已模拟寄回，等待商家收件。')
      }
      setMode(undefined)
      refresh()
      reload()
    } catch (e) {
      setError(errorText(e) + ' 如不确定是否提交成功，请关闭窗口并刷新订单核对。')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <section className="panel tk-sale">
      <h2>
        <Icon name="refresh" size={20} />
        退换货服务
      </h2>
      {sale ? (
        <>
          <div className="tk-row">
            <b>{sale.kind === 'return' ? '整单退货' : '同款换新'}</b>
            <span className="tk-status">{returnStates[sale.status]}</span>
          </div>
          <small>
            {date(sale.created_at)} 提交
            {sale.kind === 'return' && ' · 申请退款 ' + money(sale.amount)}
          </small>
          <p>申请原因 · {sale.reason}</p>
          {sale.note && <p>商家说明 · {sale.note}</p>}
          <p className="muted">{instructions[sale.status]}</p>
          <div className="tk-row tk-controls">
            {sale.status === 'approved' && (
              <button className="btn dark" onClick={() => open('send')}>
                模拟寄回
              </button>
            )}
            {(sale.status === 'approved' || sale.status === 'requested') && (
              <button className="btn outline" onClick={() => open('cancel')}>
                撤销申请
              </button>
            )}
            <a className="text-icon" href={ticketLink(sale.ticket_id)}>
              查看售后工单
              <Icon name="next" size={16} />
            </a>
          </div>
        </>
      ) : (
        <p className="muted">可申请整单退货或同规格换新。寄送、退款均为模拟操作。</p>
      )}
      {canApply && (
        <button className="btn outline" onClick={() => open('apply')}>
          申请退换货
        </button>
      )}
      {mode && (
        <Dialog title={actions[mode]} close={() => open()}>
          <form
            className="tk-sale-form"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <h2>{actions[mode]}</h2>
            <small>
              订单尾号 {order.id.slice(-8)} · 实付 {money(order.total)}
            </small>
            <ul>
              {order.items.map((item) => (
                <li key={item.sku}>
                  {item.name} · {item.label} × {item.quantity}
                </li>
              ))}
            </ul>
            {mode === 'apply' ? (
              <>
                <fieldset disabled={busy}>
                  <legend>选择整单售后方式</legend>
                  <label>
                    <input
                      type="radio"
                      name="kind"
                      checked={kind === 'return'}
                      onChange={() => setKind('return')}
                    />
                    退货退款
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="kind"
                      checked={kind === 'exchange'}
                      onChange={() => setKind('exchange')}
                    />
                    同规格换新
                  </label>
                </fieldset>
                <p>
                  {kind === 'return'
                    ? '商家审核并确认收件后，模拟退回整单实付 ' + money(order.total) + '。'
                    : '商家审核并确认收件后，按原商品、规格和数量模拟补发。'}
                </p>
                <label className="tk-field">
                  申请原因
                  <textarea
                    required
                    rows={3}
                    maxLength={300}
                    disabled={busy}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="请说明遇到的问题，勿填写联系方式或地址"
                  />
                </label>
                <small>提交后会生成售后工单。处理中暂时无法确认收货，请勿实际寄件。</small>
              </>
            ) : (
              <p>
                {mode === 'send'
                  ? '确认整单已模拟寄回？提交后等待商家收件，无法再撤销申请。请勿实际寄件。'
                  : '确认撤销本次整单售后申请？商家将停止处理这次申请。'}
              </p>
            )}
            {error && (
              <p role="alert" className="tk-error">
                {error}
              </p>
            )}
            <div className="tk-row tk-controls">
              <button type="button" className="btn outline" disabled={busy} onClick={() => open()}>
                返回
              </button>
              <button className="btn dark" disabled={busy || (mode === 'apply' && !reason.trim())}>
                {busy
                  ? '正在提交…'
                  : mode === 'apply'
                    ? '确认提交申请'
                    : mode === 'send'
                      ? '确认模拟寄回'
                      : '确认撤销'}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  )
}
