import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Loading, type LoadingVariant } from '../Loading'
import { money, type Amounts } from './shop'
const icons = {
  compass: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="m16.5 7.5-3 6-6 3 3-6z" />
    </>
  ),
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="2" />
      <rect x="14" y="3" width="7" height="7" rx="2" />
      <rect x="3" y="14" width="7" height="7" rx="2" />
      <rect x="14" y="14" width="7" height="7" rx="2" />
    </>
  ),
  pack: (
    <path d="M9 5V4a3 2 0 0 1 6 0v1M4 11q0-6 6-6h4q6 0 6 6v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM8 21v-7h8v7M10 10h4" />
  ),
  jacket: <path d="m8 4 2-1h4l2 1 4 2 2 11-4 1-2-8v11H8V10l-2 8-4-1L4 6zM8 4l4 4 4-4M12 8v13" />,
  tent: <path d="m10 3 11 17H3L14 3M8 20l4-6 4 6M2 20h20" />,
  boot: <path d="M4 4h7l2 7 7 3q2 1 1 5H3V9zM3 16h18M9 8h3M10 11h3" />,
  cap: <path d="M3 14c0-7 3-10 8-10s8 4 8 10H3zm0 0c0 2 4 2 7 2l8 3c4 1 5-1 1-5M10 4q5 2 5 10" />,
  addBag: <path d="M4.5 7.5h15l1 13h-17zM8.5 8V6a3.5 3.5 0 0 1 7 0v2M12 11.5v6M9 14.5h6" />,

  support: (
    <>
      <path d="M4 13v-2a8 8 0 0 1 16 0v5a5 5 0 0 1-5 5h-3" />
      <rect x="2" y="10" width="5" height="8" rx="2" />
      <rect x="17" y="10" width="5" height="8" rx="2" />
      <path d="M11 21h2" />
    </>
  ),
  history: (
    <>
      <path d="M3 4v5h5M4 8a9 9 0 1 1-.5 7M12 7v5l4 2" />
    </>
  ),
  expand: <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />,
  collapse: <path d="M20 4l-6 6m0-6v6h6M4 20l6-6m-6 0h6v6" />,
  dock: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M14 4v16" />
    </>
  ),
  window: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <rect x="11" y="11" width="7" height="6" rx="1" />
    </>
  ),
  chat: (
    <path d="M20 14a4 4 0 0 1-4 4H9l-5 3v-5a5 5 0 0 1-1-3V8a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v5zM8 9h8M8 13h5" />
  ),
  send: <path d="M12 20V4M5 11l7-7 7 7" />,
  book: <path d="M12 5Q7 2 2 5v14q5-3 10 0 5-3 10 0V5q-5-3-10 0v14" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="7" />
      <path d="m16 16 5 5" />
    </>
  ),
  bag: (
    <>
      <path d="M4.5 7.5h15l1 13h-17zM8.5 8V6a3.5 3.5 0 0 1 7 0v2" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="7.5" r="3.8" />
      <path d="M4.5 21a7.5 7.5 0 1 1 15 0" />
    </>
  ),
  right: <path d="M3 12h17m-7-7 7 7-7 7" />,
  back: <path d="M21 12H4m7-7-7 7 7 7" />,
  next: <path d="m9 5 7 7-7 7" />,
  down: <path d="m5 9 7 7 7-7" />,
  external: <path d="M6 18 18 6M7 6h11v11" />,
  plus: <path d="M5 12h14M12 5v14" />,
  minus: <path d="M5 12h14" />,
  close: <path d="m5 5 14 14M5 19 19 5" />,
  menu: <path d="M2 6h20M2 12h20M2 18h20" />,
  box: (
    <>
      <path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M8 4l9 5v4" />
    </>
  ),
  truck: (
    <>
      <path d="M2 17V5h12v12H8m6-9h4l4 5v4h-2m-6 0h2" />
      <circle cx="6" cy="17" r="2" />
      <circle cx="18" cy="17" r="2" />
    </>
  ),
  tag: (
    <>
      <path d="M3 3h9l9 9-9 9-9-9Z" />
      <circle cx="8" cy="8" r="1" />
    </>
  ),
  check: <path d="m4 12 5 5L20 6" />,
  sort: <path d="M4 6h16M4 12h11M4 18h6" />,
  refresh: <path d="M20 6v5h-5m4.8-.5A8 8 0 1 0 19 16" />,
  trash: <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />,
}
export function Icon({ name, size = 22 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {icons[name]}
    </svg>
  )
}
export function Brand({ href = '#/' }: { href?: string }) {
  return (
    <a className="brand" href={href} aria-label="星禾户外首页">
      <svg width="48" height="38" viewBox="0 0 54 40" aria-hidden="true">
        <path
          d="M1 35 20 5l5 8-4 6-1-2-11 18zm12 0L33 3l20 32h-9L33 16l-4 7 7 12h-9l-2-5-3 5z"
          fill="currentColor"
        />
        <path fill="var(--shop-sun)" d="M39 6l2-4 2 4 4 2-4 2-2 4-2-4-4-2z" />
      </svg>
      <span>
        星禾户外<small>XINGHE OUTDOORS</small>
      </span>
    </a>
  )
}
export function State({
  error,
  retry,
  variant,
  label,
}: {
  error?: string
  retry?: () => void
  variant?: LoadingVariant
  label?: string
}) {
  if (!error) return <Loading variant={variant} label={label} />
  return (
    <section className="notice" role="alert">
      {error}
      {retry && (
        <button className="btn outline" onClick={retry}>
          重试
        </button>
      )}
    </section>
  )
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name="bag" size={40} />
      <h2>{title}</h2>
      {children || (
        <a className="btn dark" href="#/browse">
          去逛逛 <Icon name="right" size={18} />
        </a>
      )}
    </div>
  )
}
export function Heading({
  title,
  en,
  shopName,
  children,
}: {
  title: string
  en: string
  shopName?: string
  children?: ReactNode
}) {
  return (
    <div className="page-head">
      <div>
        <span className="overline">{en}</span>
        <h1>{title}</h1>
        {shopName && <p className="muted order-shop">店铺 · {shopName}</p>}
      </div>
      {children}
    </div>
  )
}
export function Stepper({
  value,
  max,
  change,
  disabled = false,
}: {
  value: number
  max: number
  change: (n: number) => void
  disabled?: boolean
}) {
  return (
    <div className="stepper">
      <button
        type="button"
        aria-label="减少数量"
        disabled={disabled || value <= 1}
        onClick={() => change(value - 1)}
      >
        <Icon name="minus" size={16} />
      </button>
      <output aria-label="购买数量">{value}</output>
      <button
        type="button"
        aria-label="增加数量"
        disabled={disabled || value >= Math.min(max, 20)}
        onClick={() => change(value + 1)}
      >
        <Icon name="plus" size={16} />
      </button>
    </div>
  )
}
export function Totals({ value }: { value: Amounts }) {
  return (
    <div className="totals">
      <div>
        <span>商品金额</span>
        {money(value.subtotal)}
      </div>
      <div>
        <span>配送费</span>免运费
      </div>
      {value.discount > 0 && (
        <div className="discount">
          <span>首单优惠</span>−{money(value.discount)}
        </div>
      )}
      <div className="sum">
        <b>合计</b>
        <strong>{money(value.total)}</strong>
      </div>
    </div>
  )
}
export function Dialog({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  // Close while the dialog is still connected so the browser restores focus.
  useLayoutEffect(() => {
    const el = ref.current!
    const trigger = document.activeElement?.getBoundingClientRect()
    el.showModal()
    if (trigger && trigger.width && trigger.height) {
      const box = el.getBoundingClientRect()
      // Keep the opening motion anchored to the nearest edge of the sheet.
      el.style.setProperty(
        '--open-x',
        Math.min(box.width, Math.max(0, trigger.x + trigger.width / 2 - box.x)) + 'px',
      )
      el.style.setProperty(
        '--open-y',
        Math.min(box.height, Math.max(0, trigger.y + trigger.height / 2 - box.y)) + 'px',
      )
    }
    const saved = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      el.close()
      document.body.style.overflow = saved
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className="shop-dialog"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="dialog-body">
        <button className="icon close" aria-label="关闭" onClick={close}>
          <Icon name="close" />
        </button>
        {children}
      </div>
    </dialog>
  )
}
