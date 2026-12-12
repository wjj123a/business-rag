import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react'
import { Icon } from './ui'
import './guideImage.css'

const formats = ['image/png', 'image/jpeg', 'image/webp']
const maxBytes = 5 * 1024 * 1024
const maxPixels = 12_000_000

type Options = {
  service: { image: (file: File, signal: AbortSignal) => Promise<{ text: string }> }
  scope: string
  onUse: (text: string) => void
  maxLength: number
  disabled?: boolean
}
type Selection = { file?: File; error?: string }

function validate(files: FileList | File[]): Selection {
  if (files.length !== 1) return { error: '每次可识别一张截图，请重新选择。' }
  const file = files[0]
  if (!formats.includes(file.type)) return { error: '请选择 PNG、JPG 或 WebP 图片。' }
  if (!file.size) return { error: '图片为空，请重新选择。' }
  if (file.size > maxBytes) return { error: '图片超过 5 MB，请裁剪后重试。' }
  return { file }
}

function PictureIcon() {
  return (
    <svg
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="3.5" width="18" height="17" rx="4" />
      <circle cx="8.6" cy="9" r="1.65" />
      <path d="m3.7 17.4 3.7-3.6a1.7 1.7 0 0 1 2.3 0l1.9 1.9 4.9-5a1.8 1.8 0 0 1 2.5 0l2 2" />
    </svg>
  )
}

function ImageReview({
  service,
  maxLength,
  onUse,
  file,
  error: initialError,
  remove,
  choose,
}: Selection &
  Pick<Options, 'service' | 'maxLength' | 'onUse'> & { remove: () => void; choose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const [preview, setPreview] = useState('')
  const [error, setError] = useState(initialError || '')
  const [valid, setValid] = useState(!!file)
  const [text, setText] = useState<string>()
  const [reading, setReading] = useState(false)
  const call = useRef<AbortController>()
  const limit = Math.max(0, maxLength)
  const result = text?.trim() || ''
  useLayoutEffect(() => {
    const el = dialog.current!
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    el.showModal()
    const url = file && URL.createObjectURL(file)
    if (url) setPreview(url)
    return () => {
      call.current?.abort()
      if (url) URL.revokeObjectURL(url)
      el.close()
      document.body.style.overflow = previous
    }
  }, [file])

  function cancel() {
    call.current?.abort()
    call.current = undefined
    setReading(false)
  }

  function invalid(message: string) {
    cancel()
    setValid(false)
    setError(message)
  }

  async function recognize() {
    if (!valid || !file || call.current) return
    const controller = new AbortController()
    call.current = controller
    setError('')
    setReading(true)
    const timer = window.setTimeout(() => {
      if (call.current !== controller) return
      cancel()
      setError('识别超时，请稍后重试。')
    }, 30000)
    controller.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true })
    try {
      const response = await service.image(file, controller.signal)
      if (controller.signal.aborted) return
      if (!response.text?.trim()) setError('没有读到文字，请换一张清晰的截图。')
      else setText(response.text.trim())
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : '图片识别失败，请重试。')
    } finally {
      window.clearTimeout(timer)
      if (call.current === controller) {
        call.current = undefined
        setReading(false)
      }
    }
  }

  return (
    <dialog
      ref={dialog}
      className="gd-image-dialog"
      aria-labelledby={title}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        remove()
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <header>
        <span className="gd-image-symbol">
          <PictureIcon />
        </span>
        <h2 id={title}>图片识字</h2>
        <button
          type="button"
          aria-label="移除图片"
          title="移除图片"
          className="icon"
          onClick={remove}
        >
          <Icon name="close" size={18} />
        </button>
      </header>
      <div className="gd-image-content">
        {valid && file && preview && (
          <>
            <div
              className="gd-image-preview"
              data-reading={reading}
              data-reviewed={text !== undefined}
            >
              <img
                alt="待识别截图"
                src={preview}
                onError={() => invalid('图片无法读取，请重新选择。')}
                onLoad={(e) => {
                  const { naturalWidth: w, naturalHeight: h } = e.currentTarget
                  if (w * h > maxPixels || Math.max(w, h) > 8192)
                    invalid('图片尺寸过大，请裁剪后重试。')
                }}
              />
            </div>
            <div className="gd-image-meta">
              <span>{file.name || '剪贴板图片'}</span>
              <span>
                {file.size >= 1048576
                  ? (file.size / 1048576).toFixed(1) + ' MB'
                  : Math.ceil(file.size / 1024) + ' KB'}
              </span>
            </div>
          </>
        )}
        {error && (
          <p className="gd-image-error" role="alert">
            {error}
          </p>
        )}
        {reading && (
          <p className="gd-image-progress" role="status">
            正在识别图片中的文字…
          </p>
        )}
        {text !== undefined ? (
          <>
            <label className="gd-image-result">
              <span>识别结果</span>
              <textarea
                aria-label="识别结果"
                value={text}
                rows={4}
                maxLength={2000}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            <div className="gd-image-review">
              {result.length > limit ? (
                <p role="alert">请再删减 {result.length - limit} 个字符。</p>
              ) : (
                <p>填入后请核对，手动发送。</p>
              )}
              <span>
                {result.length}/{limit}
              </span>
            </div>
          </>
        ) : (
          !reading &&
          !error && (
            <p>图片将上传至本店服务识别文字，原图不保存。请先遮住电话、地址、单号等私人信息。</p>
          )
        )}
      </div>
      <footer>
        {reading ? (
          <button type="button" onClick={cancel}>
            取消识别
          </button>
        ) : (
          <>
            <button type="button" onClick={choose}>
              重新选图
            </button>
            {text !== undefined ? (
              <button
                type="button"
                className="gd-image-primary"
                disabled={!result || result.length > limit}
                onClick={() => {
                  remove()
                  onUse(result)
                }}
              >
                使用文字
              </button>
            ) : (
              valid && (
                <button type="button" className="gd-image-primary" onClick={recognize}>
                  {error ? '重新识别' : '识别文字'}
                </button>
              )
            )}
          </>
        )}
      </footer>
    </dialog>
  )
}

export function useGuideImage({ service, scope, onUse, maxLength, disabled = false }: Options) {
  const picker = useRef<HTMLInputElement>(null)
  const revision = useRef(0)
  const [selection, setSelection] = useState<Selection & { revision: number }>()
  function select(files: FileList) {
    setSelection({ ...validate(files), revision: ++revision.current })
  }
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)
  const clear = useCallback(() => {
    depth.current = 0
    setDragging(false)
    setSelection(undefined)
  }, [])
  useLayoutEffect(() => {
    clear()
  }, [scope, disabled, clear])

  function choose() {
    if (!disabled) picker.current?.click()
  }
  function onPaste(e: ClipboardEvent<HTMLElement>) {
    const items = e.clipboardData
    if (!items.files.length) return
    e.preventDefault()
    if (!disabled && !selection) select(items.files)
  }
  const hasFiles = (e: DragEvent<HTMLElement>) => Array.from(e.dataTransfer.types).includes('Files')
  const dropProps = {
    onPaste,
    onDragEnter(e: DragEvent<HTMLElement>) {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (!disabled && !selection && ++depth.current === 1) setDragging(true)
    },
    onDragOver(e: DragEvent<HTMLElement>) {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = disabled || selection ? 'none' : 'copy'
    },
    onDragLeave(e: DragEvent<HTMLElement>) {
      if (!depth.current || !hasFiles(e)) return
      if (--depth.current === 0) setDragging(false)
    },
    onDrop(e: DragEvent<HTMLElement>) {
      if (!hasFiles(e) && !e.dataTransfer.files.length) return
      e.preventDefault()
      depth.current = 0
      setDragging(false)
      if (!disabled && !selection) select(e.dataTransfer.files)
    },
  }
  const button = (
    <button
      type="button"
      className="gd-image-button"
      title="图片识字 · 支持粘贴或拖入截图"
      aria-label="从图片识别文字"
      disabled={disabled}
      onClick={choose}
      aria-haspopup="dialog"
    >
      <PictureIcon />
    </button>
  )
  const panel = (
    <>
      <input
        hidden
        type="file"
        aria-label="选择截图"
        ref={picker}
        accept={formats.join(',')}
        disabled={disabled}
        onChange={(e) => {
          const files = e.currentTarget.files
          if (files?.length && !disabled) select(files)
          e.currentTarget.value = ''
        }}
      />
      {selection && (
        <ImageReview
          key={selection.revision}
          {...selection}
          service={service}
          maxLength={maxLength}
          remove={clear}
          choose={choose}
          onUse={onUse}
        />
      )}
    </>
  )
  return { button, panel, dropProps, dragging, clear, active: !!selection }
}
