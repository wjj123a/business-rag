import { Icon } from './ui'
import { useStore } from './session'
import type { Product } from './shop'

const prompts = [
  ['pack', '徒步选包', '500 元内，推荐一款徒步防雨背包'],
  ['grid', '装备对比', '对比 A1001 和 B2001，有讲解视频吗？'],
  ['tag', '新人优惠', '首单怎么享受优惠？'],
  ['box', '退换服务', '七天无理由退货有哪些条件？'],
] as const
const contextual = [
  ['compass', '适用场景', '这款适合什么场景？'],
  ['tag', '规格与价格', '有哪些规格，多少钱？'],
  ['book', '图片与视频', '有图片或讲解视频吗？'],
] as const
const personal = [
  ['history', '上次买的黑色背包现在便宜吗？'],
  ['truck', '我的最近一笔订单到哪了？'],
  ['tag', '帮我算一下购物车到手价'],
  ['bag', '帮我把 B2001-02 加入购物车'],
] as const

export function GuideWelcome({
  current,
  disabled,
  handoff,
  send,
  fullLink,
  order,
}: {
  current?: Product
  disabled: boolean
  handoff: boolean
  send: (s: string) => void
  fullLink: string
  order?: string
}) {
  const { user, openLogin } = useStore()
  const orderTail = order?.match(/尾号 (\w+)/)?.[1]
  return (
    <section className="gd-welcome">
      <div className="gd-scene">
        <span>
          <Icon name={handoff ? 'support' : orderTail ? 'box' : 'compass'} size={17} />
          {handoff ? '人工服务' : orderTail ? '订单咨询' : '星禾装备向导'}
        </span>
        <h1>
          {handoff
            ? '给店铺留言'
            : orderTail
              ? '想问问这笔订单？'
              : current
                ? '想了解这款装备？'
                : '这次，准备去哪儿？'}
        </h1>
        <p>
          {handoff ? (
            '描述遇到的问题，商家稍后会在这里回复。'
          ) : orderTail ? (
            '已带入订单尾号 ' + orderTail + '。核对下方的问题后再发送。'
          ) : (
            <>
              挑装备、比价格、查物流。
              <wbr />
              加购前会请你确认。
            </>
          )}
        </p>
      </div>
      {handoff ? (
        <p className="gd-note">
          确认提交后，店铺管理员将看到你的商城用户名和这条留言。请勿提供手机号、地址或支付信息。
        </p>
      ) : (
        <>
          <h2>试着问我</h2>
          <div className="gd-suggestions">
            {(current ? contextual : prompts).map(([icon, title, q]) => (
              <button
                type="button"
                key={q}
                aria-label={q}
                disabled={disabled}
                onClick={() => send(q)}
              >
                <span className="gd-prompt-icon">
                  <Icon name={icon} size={21} />
                </span>
                <span>
                  <b>{title}</b>
                  <small>{q}</small>
                </span>
                <Icon name="next" size={16} />
              </button>
            ))}
          </div>
          {user ? (
            <>
              <h2>我的购物与订单</h2>
              <div className="gd-personal-links">
                {personal.map(([icon, q]) => (
                  <button type="button" key={q} disabled={disabled} onClick={() => send(q)}>
                    <Icon name={icon} size={17} />
                    <span>{q}</span>
                    <Icon name="next" size={15} />
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="gd-signin">
              <Icon name="user" size={18} />
              <span>登录后可查订单、比价和保存选购偏好。</span>
              <button className="link" onClick={() => openLogin(fullLink)}>
                顾客登录 <Icon name="right" size={15} />
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
