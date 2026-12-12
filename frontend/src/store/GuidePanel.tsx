import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { statusText } from '../AgentTrace'
import { Icon } from './ui'
import type { GuideStep } from './guideApi'

const limits = () => ({ min: 416, max: Math.max(416, Math.min(880, window.innerWidth - 160)) })
function widthFor(value: number) {
  const { min, max } = limits()
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function useDockWidth() {
  const [width, setWidth] = useState(() => widthFor(window.innerWidth * 0.42))
  useEffect(() => {
    const fit = () => setWidth(widthFor)
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  return { width, setWidth }
}

export function GuidePanel({
  close,
  dock,
  children,
  width,
  setWidth,
}: { close: () => void; dock: boolean; children: ReactNode } & ReturnType<typeof useDockWidth>) {
  const ref = useRef<HTMLDialogElement>(null)

  const drag = useRef<{ start: number; width: number }>()
  useLayoutEffect(() => {
    const el = ref.current!
    const overflow = document.body.style.overflow
    el.showModal()
    document.body.style.overflow = 'hidden'
    return () => {
      el.close()
      document.body.style.overflow = overflow
    }
  }, [])

  return (
    <dialog
      className={'gd-drawer ' + (dock ? 'gd-docked' : 'gd-floating')}
      ref={ref}
      aria-label="星禾智能客服"
      style={dock ? { width: 'min(100vw,' + width + 'px)' } : undefined}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        if (!ref.current?.querySelector('.gd-history.gd-shown')) close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) {
          const rect = e.currentTarget.getBoundingClientRect()
          if (
            e.clientX < rect.left ||
            e.clientX > rect.right ||
            e.clientY < rect.top ||
            e.clientY > rect.bottom
          )
            close()
        }
        const link = (e.target as Element).closest('a')
        if (!e.defaultPrevented && link?.hash && link.hash === location.hash) close()
      }}
    >
      {dock && (
        <div
          className="gd-resizer"
          tabIndex={0}
          role="separator"
          aria-label="调整客服侧栏宽度"
          aria-orientation="vertical"
          aria-valuemin={limits().min}
          aria-valuemax={limits().max}
          aria-valuenow={width}
          title="拖动或使用左右方向键调整宽度，双击恢复默认"
          onPointerDown={(e) => {
            if (e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = { start: e.clientX, width }
          }}
          onPointerMove={(e) => {
            if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
              setWidth(widthFor(drag.current.width + drag.current.start - e.clientX))
          }}
          onLostPointerCapture={() => {
            drag.current = undefined
          }}
          onDoubleClick={() => setWidth(widthFor(window.innerWidth * 0.42))}
          onKeyDown={(e) => {
            const { min, max } = limits()
            const choices: Record<string, number> = {
              ArrowLeft: width + 32,
              ArrowRight: width - 32,
              Home: min,
              End: max,
            }
            if (!Object.hasOwn(choices, e.key)) return
            e.preventDefault()
            setWidth(widthFor(choices[e.key]))
          }}
        />
      )}
      {children}
    </dialog>
  )
}

export function LiveSteps({ steps, progress }: { steps: GuideStep[]; progress: string }) {
  return (
    <div className="gd-progress" aria-live="polite" aria-relevant="additions text">
      {steps.length > 0 && (
        <ol aria-label="本次处理步骤">
          {steps.map((step, index) => (
            <li key={index}>
              <i aria-hidden="true" />
              <div>
                <b>{step.name}</b> <span>{statusText(step.status)}</span>
                {step.detail && <small>{step.detail}</small>}
              </div>
              <time>
                {step.ms < 1000 ? step.ms + ' 毫秒' : (step.ms / 1000).toFixed(2) + ' 秒'}
              </time>
            </li>
          ))}
        </ol>
      )}
      <p role="status">
        <span className="gd-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        {progress || (steps.length ? '正在整理查询结果…' : '正在处理你的问题…')}
      </p>
    </div>
  )
}

export function ViewToggle({ dock, toggle }: { dock: boolean; toggle: () => void }) {
  const label = dock ? '切换为浮窗' : '切换到可调侧栏'
  return (
    <button
      type="button"
      className="icon gd-view-toggle"
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      <Icon name={dock ? 'window' : 'dock'} size={20} />
    </button>
  )
}
