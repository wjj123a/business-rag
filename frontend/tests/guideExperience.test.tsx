// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.invalid/"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Store from '../src/store/Store'
import { readReply } from '../src/store/guideApi'

const encoder = new TextEncoder()
const bytes = (value: string) => encoder.encode(value)
const frame = (data: object) => 'data: ' + JSON.stringify(data) + '\r\n\r\n'
const created = '2026-12-12T01:11:00Z'
const step = { name: '核验库存', status: 'ok', ms: 22, round: 1, detail: '库存核对完毕' }
const turn = (id: string) => ({
  id,
  mode: 'agent',
  created_at: created,
  question: '提问 ' + id,
  answer: '答复 ' + id,
  products: [],
  sources: [],
  media: [],
})
const sessions = ['a', 'b', 'c', 'd'].map((id) => ({
  id,
  title: '会话 ' + id,
  updated_at: created,
}))

beforeEach(() => {
  history.replaceState(null, '', '/chat')
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

it('reads SSE across byte boundaries, skips malformed steps and projects only display fields', async () => {
  const wire = bytes(
    ': keep-alive\r\nevent: message\r\n' +
      frame({ type: 'start', session_id: 'a' }) +
      frame({ type: 'progress', text: '正在核对' }) +
      frame({ type: 'step', step: { ...step, ms: -1 } }) +
      frame({ type: 'step', step: { ...step, args: 'private' } }) +
      frame({ type: 'delta', text: '开始⛺' }) +
      frame({ type: 'done', turn: turn('a') }),
  )
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const byte of wire) c.enqueue(Uint8Array.of(byte))
      c.close()
    },
  })
  const start = vi.fn(),
    delta = vi.fn(),
    progress = vi.fn(),
    completed = vi.fn()
  expect(await readReply(stream, start, delta, progress, completed)).toEqual(turn('a'))
  expect(start).toHaveBeenCalledWith('a')
  expect(delta).toHaveBeenCalledWith('开始⛺')
  expect(progress).toHaveBeenCalledWith('正在核对')
  expect(completed.mock.calls).toEqual([[step]])
  expect(stream.locked).toBe(false)
})

it('releases an idle SSE reader when stopped and rejects a partial response', async () => {
  const cancel = vi.fn()
  const controller = new AbortController()
  const stream = new ReadableStream<Uint8Array>({ cancel })
  const pending = readReply(stream, vi.fn(), vi.fn(), undefined, undefined, controller.signal)
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(stream.locked).toBe(false)
  const broken = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes(frame({ type: 'delta', text: '半句话' })))
      c.close()
    },
  })
  await expect(readReply(broken, vi.fn(), vi.fn())).rejects.toThrow('尚未收到完整结果')
})

function backend(
  history: (id: string) => Promise<Response> = async (id) => Response.json([turn(id)]),
) {
  const calls: RequestInit[] = []
  const stopped = vi.fn()
  let writer!: ReadableStreamDefaultController<Uint8Array>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options: RequestInit) => {
      const path = url.replace('/api/store/main', '')
      if (path === '') return Response.json({ name: '星禾', id: 'shop', code: 'main' })
      if (path === '/products') return Response.json([])
      if (path === '/guide/sessions') return Response.json(sessions)
      if (path.startsWith('/guide/sessions/')) return history(path.split('/').pop()!)
      if (path === '/guide/ask') {
        calls.push(options)
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              writer = c
            },
            cancel: stopped,
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      return Response.json({}, { status: 404 })
    }),
  )
  return {
    calls,
    stopped,
    write: (...events: object[]) =>
      act(async () => {
        writer.enqueue(bytes(events.map(frame).join('')))
      }),
  }
}
const area = () => screen.getByLabelText('咨询问题') as HTMLTextAreaElement
const draft = (text: string) => fireEvent.change(area(), { target: { value: text } })
async function submit(text: string) {
  draft(text)
  fireEvent.click(screen.getByLabelText('发送问题'))
  await screen.findByText('停止接收')
}

it('uses a single live request through floating, resized, full and minimized views', async () => {
  history.replaceState(null, '', '/#/browse')
  const mock = backend()
  render(<Store />)
  fireEvent.click(await screen.findByLabelText('打开智能客服'))
  await screen.findByLabelText('咨询问题')
  draft('查看库存')
  fireEvent.click(screen.getByLabelText('切换到可调侧栏'))
  const sash = screen.getByRole('separator', { name: '调整客服侧栏宽度' })
  fireEvent.keyDown(sash, { key: 'Home' })
  expect(sash.getAttribute('aria-valuenow')).toBe('416')
  fireEvent.keyDown(sash, { key: 'ArrowLeft' })
  expect(sash.getAttribute('aria-valuenow')).toBe('448')
  expect(area().value).toBe('查看库存')
  await submit('查看库存')
  await mock.write({ type: 'start', session_id: 'x' }, { type: 'step', step })
  await screen.findByText('库存核对完毕')
  draft('保留下一条')
  fireEvent.click(screen.getByLabelText('展开独立客服页'))
  await screen.findByLabelText('收回客服浮窗')
  expect(location.pathname).toBe('/chat')
  expect(area().value).toBe('保留下一条')
  expect(screen.getByText('库存核对完毕')).toBeTruthy()
  await mock.write({ type: 'delta', text: '在途片段' })
  await screen.findByText('在途片段')
  fireEvent.click(screen.getByLabelText('收回客服浮窗'))
  await screen.findByRole('dialog')
  expect(location.hash).toBe('#/browse')
  expect(
    screen.getByRole('separator', { name: '调整客服侧栏宽度' }).getAttribute('aria-valuenow'),
  ).toBe('448')
  expect(area().value).toBe('保留下一条')
  expect(screen.getByText('在途片段')).toBeTruthy()
  expect(mock.calls).toHaveLength(1)
  expect(new Headers(mock.calls[0].headers).get('Accept')).toContain('text/event-stream')
  expect(mock.stopped).not.toHaveBeenCalled()
  await mock.write({ type: 'done', turn: turn('x') })
  await screen.findByText('答复 x')
  expect(screen.queryByText('在途片段')).toBeNull()
})

it('reconciles a lost final frame only when history contains that exact turn', async () => {
  const mock = backend()
  render(<Store />)
  await screen.findByLabelText('咨询问题')
  await submit('提问 a')
  await mock.write(
    { type: 'start', session_id: 'a', turn_id: 'a' },
    { type: 'error', message: '回复中断' },
  )
  await screen.findByText('答复 a')
  expect(screen.getAllByText('提问 a')).toHaveLength(1)
  expect(screen.queryByText('重试本次提问')).toBeNull()
  await submit('提问 a')
  await mock.write(
    { type: 'start', session_id: 'a', turn_id: 'newer' },
    { type: 'error', message: '回复中断' },
  )
  await screen.findByText('重试本次提问')
  expect(mock.calls).toHaveLength(2)
})

it('keeps drafts per conversation and ignores a late history fetch', async () => {
  let unblock!: (value: Response) => void
  const slow = new Promise<Response>((resolve) => (unblock = resolve))
  backend(async (id) => (id === 'a' ? slow : Response.json([turn(id)])))
  render(<Store />)
  await screen.findByText('会话 a')
  draft('还没有发出去的问题')
  fireEvent.click(screen.getByText('会话 a'))
  await screen.findByText('正在读取对话…')
  fireEvent.click(screen.getByText('会话 b'))
  await screen.findByText('答复 b')
  expect(area().value).toBe('')
  draft('会话 b 的草稿')
  await act(async () => unblock(Response.json([turn('a')])))
  expect(screen.queryByText('答复 a')).toBeNull()
  fireEvent.click(screen.getByLabelText('开始新对话'))
  expect(area().value).toBe('还没有发出去的问题')
  fireEvent.change(screen.getByLabelText('搜索历史对话'), { target: { value: 'B' } })
  expect(screen.queryByText('会话 a')).toBeNull()
  fireEvent.click(screen.getByText('会话 b'))
  await screen.findByText('答复 b')
  expect(area().value).toBe('会话 b 的草稿')
})

it('cancels on history switches and retries a stopped request with its original key', async () => {
  const mock = backend()
  render(<Store />)
  fireEvent.click(await screen.findByText('会话 a'))
  await screen.findByText('答复 a')
  await submit('查库存')
  await mock.write({ type: 'start', session_id: 'a' }, { type: 'delta', text: '只属于 a' })
  await screen.findByText('只属于 a')
  fireEvent.click(screen.getByText('会话 b'))
  await screen.findByText('答复 b')
  expect(mock.calls[0].signal?.aborted).toBe(true)
  expect(mock.stopped).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('只属于 a')).toBeNull()
  expect(screen.queryByText('重试本次提问')).toBeNull()
  fireEvent.click(screen.getByText('会话 a'))
  await screen.findByText('答复 a')
  fireEvent.click(screen.getByText('重试本次提问'))
  await waitFor(() => expect(mock.calls).toHaveLength(2))
  expect(mock.calls[1].body).toBe(mock.calls[0].body)
  fireEvent.click(screen.getByText('停止接收'))
  await screen.findByText(/已停止接收/)
  expect(mock.stopped).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByText('编辑问题'))
  expect(area().value).toBe('查库存')
})
