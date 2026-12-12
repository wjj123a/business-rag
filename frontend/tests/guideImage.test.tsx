// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/shop/ridge"}
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useGuideImage } from '../src/store/GuideImage'
import { guideClient } from '../src/store/guideApi'
import { client } from '../src/store/shop'

const image = vi.fn<(file: File, signal: AbortSignal) => Promise<{ text: string }>>()
const onUse = vi.fn()
const file = new File(['image bytes'], 'shot.png', { type: 'image/png' })
const revoke = vi.fn()
function Harness({
  scope = 'visitor-a',
  maxLength = 500,
  disabled = false,
}: {
  scope?: string
  maxLength?: number
  disabled?: boolean
}) {
  const upload = useGuideImage({ scope, maxLength, service: { image }, disabled, onUse })
  return (
    <section {...upload.dropProps} aria-label="输入区" data-over={upload.dragging}>
      {upload.button}
      {upload.panel}
    </section>
  )
}
const select = (...files: File[]) =>
  fireEvent.change(screen.getByLabelText('选择截图'), { target: { files } })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
beforeEach(() => {
  image.mockResolvedValue({ text: '轻行 18L' })
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  URL.createObjectURL = () => 'blob:preview'
  URL.revokeObjectURL = revoke
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

it('requires a preview and a separate review before copying any text into a draft', async () => {
  render(<Harness maxLength={4} />)
  select(file)
  expect(screen.getByAltText('待识别截图').getAttribute('src')).toBe('blob:preview')
  expect(image).not.toHaveBeenCalled()
  press('识别文字')
  const input = await screen.findByLabelText('识别结果')
  expect(image).toHaveBeenCalledTimes(1)
  expect(onUse).not.toHaveBeenCalled()
  expect((screen.getByRole('button', { name: '使用文字' }) as HTMLButtonElement).disabled).toBe(
    true,
  )
  fireEvent.change(input, { target: { value: ' 18L ' } })
  press('使用文字')
  expect(onUse).toHaveBeenCalledWith('18L')
  expect(revoke).toHaveBeenCalledWith('blob:preview')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('leaves text paste alone and accepts one file by paste or drop', () => {
  render(<Harness />)
  const region = screen.getByLabelText('输入区')
  expect(fireEvent.paste(region, { clipboardData: { files: [] } })).toBe(true)
  expect(fireEvent.paste(region, { clipboardData: { files: [file] } })).toBe(false)
  expect(screen.getByRole('dialog')).toBeTruthy()
  press('移除图片')
  const transfer = { dataTransfer: { types: ['Files'], files: [file] } }
  fireEvent.dragEnter(region, transfer)
  expect(region.getAttribute('data-over')).toBe('true')
  fireEvent.drop(region, transfer)
  expect(region.getAttribute('data-over')).toBe('false')
  expect(screen.getByAltText('待识别截图')).toBeTruthy()
  expect(image).not.toHaveBeenCalled()
})

it('rejects invalid selections and recovers when a new image is chosen', () => {
  render(<Harness />)
  select(file, file)
  expect(screen.getByRole('alert').textContent).toContain('每次')
  select(new File(['text'], 'doc.txt', { type: 'text/plain' }))
  expect(screen.getByRole('alert').textContent).toContain('WebP')
  const large = new File(['image'], 'big.png', { type: 'image/png' })
  Object.defineProperty(large, 'size', { value: 5 * 1024 * 1024 + 1 })
  select(large)
  expect(screen.getByRole('alert').textContent).toContain('5 MB')
  select(file)
  fireEvent.error(screen.getByAltText('待识别截图'))
  expect(screen.getByRole('alert').textContent).toContain('无法读取')
  select(file)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByAltText('待识别截图')).toBeTruthy()
  expect(image).not.toHaveBeenCalled()
})

it('allows a retry and does not copy a previous selection into the next result', async () => {
  image.mockRejectedValueOnce(new Error('暂时无法识别'))
  render(<Harness />)
  select(file)
  press('识别文字')
  await screen.findByText('暂时无法识别')
  press('重新识别')
  await screen.findByLabelText('识别结果')
  select(file)
  expect(screen.queryByLabelText('识别结果')).toBeNull()
  expect(onUse).not.toHaveBeenCalled()
  expect(image).toHaveBeenCalledTimes(2)
})

it('discards delayed responses when cancelled or switched to another session', async () => {
  let finish!: (value: { text: string }) => void
  const stale = new Promise<{ text: string }>((resolve) => {
    finish = resolve
  })
  image.mockReturnValue(stale)
  const view = render(<Harness />)
  select(file)
  press('识别文字')
  press('取消识别')
  expect(image.mock.calls[0][1].aborted).toBe(true)
  press('识别文字')
  view.rerender(<Harness scope="buyer-b" />)
  expect(image.mock.calls[1][1].aborted).toBe(true)
  await act(async () => finish({ text: '上个会话的内容' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(onUse).not.toHaveBeenCalled()
})

it('stops an unresponsive upload and keeps the original preview available for retry', () => {
  vi.useFakeTimers()
  image.mockReturnValue(new Promise(() => {}))
  render(<Harness />)
  select(file)
  press('识别文字')
  act(() => vi.advanceTimersByTime(30000))
  expect(image.mock.calls[0][1].aborted).toBe(true)
  expect(screen.getByRole('alert').textContent).toContain('超时')
  expect(screen.getByRole('button', { name: '重新识别' })).toBeTruthy()
})

it('sends raw bytes only to the scoped store endpoint with the current identity', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ text: '露营' }))
  vi.stubGlobal('fetch', fetch)
  const api = client('ridge')
  const guest = guideClient(api)
  const signal = new AbortController().signal
  await expect(guest.image(file, signal)).resolves.toEqual({ text: '露营' })
  const [url, options] = fetch.mock.calls[0]
  expect(url).toBe('/api/store/ridge/guide/image')
  expect(options.body).toBe(file)
  expect(options.signal).toBe(signal)
  expect(new Headers(options.headers).get('Content-Type')).toBe('image/png')
  expect(new Headers(options.headers).get('X-Guest-ID')).toBeTruthy()
  api.save('local-test-only')
  await expect(guest.image(file, signal)).rejects.toThrow('登录状态已变化')
  await guideClient(api, 'buyer').image(file, signal)
  const headers = new Headers(fetch.mock.calls[1][1].headers)
  expect(headers.get('Authorization')).toBe('Bearer local-test-only')
  expect(headers.has('X-Guest-ID')).toBe(false)
  expect(fetch).toHaveBeenCalledTimes(2)
})
