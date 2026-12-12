import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import '@fontsource-variable/noto-sans-sc'
import './appearance.css'

const key = 'shangzhi:appearance:v1'
type Mode = 'system' | 'light' | 'dark'
type Options = { mode: Mode; clarity: number; solid: boolean }
const dark = window.matchMedia?.('(prefers-color-scheme: dark)')
const solid = window.matchMedia?.('(prefers-reduced-transparency: reduce)')
const listeners = new Set<() => void>()
function read(): Options {
  try {
    const o = JSON.parse(localStorage.getItem(key) || '{}')
    return {
      mode: o.mode === 'dark' || o.mode === 'light' ? o.mode : 'system',
      clarity: Number.isInteger(o.clarity) ? Math.min(100, Math.max(0, o.clarity)) : 60,
      solid: o.solid === true,
    }
  } catch {
    return { mode: 'system', clarity: 60, solid: false }
  }
}
let options = read()
function sync() {
  const root = document.documentElement
  const night = options.mode === 'system' ? !!dark?.matches : options.mode === 'dark'
  root.dataset.theme = night ? 'dark' : 'light'
  root.dataset.reduceTransparency = String(options.solid || !!solid?.matches)
  root.style.setProperty('--clarity', String(options.clarity / 100))
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', night ? '#101920' : '#f1f6f8')
  listeners.forEach((fn) => fn())
}
function update(patch: Partial<Options>) {
  options = { ...options, ...patch }
  try {
    localStorage.setItem(key, JSON.stringify(options))
  } catch {
    /* Session-only preferences. */
  }
  sync()
}
function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export function useDark() {
  return useSyncExternalStore(subscribe, () => document.documentElement.dataset.theme === 'dark')
}
function onStorage(e: StorageEvent) {
  if (e.key === key || e.key === null) {
    options = read()
    sync()
  }
}
function track(e: PointerEvent) {
  if (!(e.target instanceof Element)) return
  const control = e.target.closest<HTMLElement>(
    '.craft-control,.craft-glass,.admin-nav a,.shell .ant-btn-primary,.entry .ant-btn-primary',
  )
  if (!control || document.documentElement.dataset.reduceTransparency === 'true') return
  const box = control.getBoundingClientRect()
  control.style.setProperty('--mx', e.clientX - box.left + 'px')
  control.style.setProperty('--my', e.clientY - box.top + 'px')
}
sync()
for (const m of [dark, solid]) m?.addEventListener?.('change', sync)
window.addEventListener('storage', onStorage)
document.addEventListener('pointermove', track, { passive: true })
document.addEventListener('pointerdown', track, { passive: true })
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    for (const m of [dark, solid]) m?.removeEventListener?.('change', sync)
    window.removeEventListener('storage', onStorage)
    document.removeEventListener('pointermove', track)
    document.removeEventListener('pointerdown', track)
  })

const modes = [
  ['system', '自动'],
  ['light', '浅色'],
  ['dark', '深色'],
] as const
export function Appearance() {
  const state = useSyncExternalStore(subscribe, () => options)
  const forced = useSyncExternalStore(subscribe, () => !!solid?.matches)
  const [show, setShow] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const el = panel.current
    if (!show || !el) return
    el.showModal()
    const place = () => {
      const r = anchor.current?.getBoundingClientRect()
      if (!r) return
      el.style.left =
        Math.max(12, Math.min(innerWidth - el.offsetWidth - 12, r.right - el.offsetWidth)) + 'px'
      el.style.top = Math.max(12, Math.min(innerHeight - el.offsetHeight - 12, r.bottom + 8)) + 'px'
    }
    place()
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('resize', place)
      el.close()
    }
  }, [show])
  useEffect(() => {
    if (!show) return
    const close = () => setShow(false)
    window.addEventListener('hashchange', close)
    window.addEventListener('popstate', close)
    return () => {
      window.removeEventListener('hashchange', close)
      window.removeEventListener('popstate', close)
    }
  }, [show])
  return (
    <>
      <button
        type="button"
        className="craft-control craft-settings"
        ref={anchor}
        aria-label="外观设置"
        title="外观设置"
        aria-haspopup="dialog"
        aria-expanded={show}
        onClick={() => setShow(true)}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M3 7h4m6 0h8M3 17h10m6 0h2" />
          <circle cx="10" cy="7" r="3" />
          <circle cx="16" cy="17" r="3" />
        </svg>
      </button>
      {show &&
        createPortal(
          <dialog
            className="craft-preferences"
            ref={panel}
            aria-labelledby={id}
            onCancel={() => setShow(false)}
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                const r = e.currentTarget.getBoundingClientRect()
                if (
                  e.clientX < r.left ||
                  e.clientX > r.right ||
                  e.clientY < r.top ||
                  e.clientY > r.bottom
                )
                  setShow(false)
              }
            }}
          >
            <div>
              <strong id={id}>外观设置</strong>
              <button type="button" aria-label="关闭外观设置" onClick={() => setShow(false)}>
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  aria-hidden="true"
                >
                  <path d="M3 3l10 10M13 3 3 13" />
                </svg>
              </button>
            </div>
            <div className="craft-modes" role="group" aria-label="主题">
              {modes.map(([mode, label]) => (
                <button
                  type="button"
                  key={mode}
                  aria-pressed={state.mode === mode}
                  onClick={() => update({ mode })}
                >
                  {label}
                </button>
              ))}
            </div>
            <label>
              通透度 <output>{state.clarity}%</output>
              <input
                aria-label="通透度"
                type="range"
                min="0"
                max="100"
                step="5"
                disabled={forced || state.solid}
                value={state.clarity}
                onChange={(e) => update({ clarity: e.currentTarget.valueAsNumber })}
              />
            </label>
            <label>
              降低透明度{forced && <small>系统已开启</small>}
              <input
                type="checkbox"
                role="switch"
                disabled={forced}
                checked={forced || state.solid}
                onChange={(e) => update({ solid: e.target.checked })}
              />
            </label>
          </dialog>,
          document.body,
        )}
    </>
  )
}
