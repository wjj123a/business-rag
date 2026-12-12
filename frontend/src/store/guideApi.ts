import { Failure, type AfterSale, type Client, type Order, type Product } from './shop'
import type { Trace } from '../AgentTrace'

export type GuideAction = {
  review?:
    | { kind: 'cart'; quantity: number; before: number; unit_price: number; total: number }
    | { kind: 'order'; tail: string; status: Order['status']; total: number }
  id: string
  title: string
  summary: string
  status: 'pending' | 'confirmed' | 'dismissed' | 'expired' | 'stale'
  expires_at: string
  remaining_seconds?: number
  result: string
  target?: 'cart' | 'orders' | null
}
export type Decision = 'confirm' | 'dismiss'
export type Preference = { preference: string; expires_at: string | null }

export type Conversation = { id: string; title: string; updated_at: string }
export type Feedback = { rating: 'up' | 'down'; reason: string }
export type Ticket = {
  id: string
  kind: 'unknown' | 'negative' | 'handoff' | 'failure' | 'return' | 'exchange'
  status: 'open' | 'active' | 'waiting' | 'resolved'
  question: string
  created_at: string
  updated_at: string
  messages: { role: 'customer' | 'merchant' | 'system'; text: string; created_at: string }[]
  confirmed: boolean
  after_sale?: AfterSale | null
}
export type Review = { feedback: Feedback | null; ticket: Ticket | null }
export type TicketUpdate = { action: 'message' | 'resolve'; text?: string; request_key: string }
export type GuideStep = Trace['steps'][number]
export type GuideOrder = {
  tail: string
  status: Order['status']
  total: number
  created_at: string
  items: Pick<Order['items'][number], 'name' | 'label' | 'quantity' | 'image'>[]
  events: { status: Order['status']; created_at: string }[]
  after_sale: Pick<AfterSale, 'kind' | 'status'> | null
}
export type Turn = {
  orders?: GuideOrder[]
  id: string
  question: string
  answer: string
  created_at: string
  mode: string
  trace?: Trace | null
  action?: GuideAction | null
  feedback?: Feedback | null
  ticket?: Ticket | null
  sources: { ordinal: number; title: string; text: string }[]
  products: Product[]
  media: { id: string; kind: 'image' | 'video'; caption: string; url: string; product_id: string }[]
  comparison: { columns: string[]; rows: string[][] } | null
}
export type Ask = {
  question: string
  session_id: string | null
  product_id: string | null
  request_key: string
}

function guestID(code: string) {
  const key = 'xinghe:' + code + ':guest'
  let id = sessionStorage.getItem(key)
  if (!id) {
    id = crypto.randomUUID()
    sessionStorage.setItem(key, id)
  }
  return id
}

export function mediaURL(url: string, code: string) {
  const path = '/api/store/' + encodeURIComponent(code) + '/media/'
  if (url.startsWith(path) && /^[a-zA-Z0-9_-]+$/.test(url.slice(path.length))) return url
  if (/^\/store-media\/[a-zA-Z0-9_-]+\.(webp|png|jpe?g|mp4)$/.test(url)) return url
  return ''
}

export function guideClient(api: Client, customer?: string) {
  const root = '/api/store/' + encodeURIComponent(api.code) + '/guide'
  const token = api.token()
  const selectedKey =
    'xinghe:' + api.code + ':guide:' + (customer ? 'customer:' + customer : 'guest')
  const select = (id: string | null) =>
    id ? sessionStorage.setItem(selectedKey, id) : sessionStorage.removeItem(selectedKey)
  async function request(
    path: string,
    signal?: AbortSignal,
    body?: object,
    method = body ? 'POST' : 'GET',
  ) {
    if (token !== api.token() || Boolean(token) !== Boolean(customer))
      throw new Error('登录状态已变化，请刷新页面')
    const headers: Record<string, string> = token
      ? { Authorization: 'Bearer ' + token }
      : { 'X-Guest-ID': guestID(api.code) }
    if (body) headers['Content-Type'] = body instanceof File ? body.type : 'application/json'
    if (path === '/ask') headers.Accept = 'text/event-stream, application/x-ndjson'
    let res: Response
    try {
      res = await fetch(root + path, {
        method,
        headers,
        body: body instanceof File ? body : body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        signal,
      })
    } catch {
      throw new Error('连接中断，请检查网络后重试。')
    }
    if (!res.ok) {
      if (res.status === 401 && token && api.token() === token) {
        api.expire()
      }
      const detail = (await res.json().catch(() => null))?.detail
      throw new Failure(
        res.status,
        typeof detail === 'string' ? detail : '暂时无法访问客服，请稍后重试。',
      )
    }
    return res
  }
  return {
    selected: () => sessionStorage.getItem(selectedKey),
    select,
    image: async (file: File, signal: AbortSignal): Promise<{ text: string }> =>
      (await request('/image', signal, file)).json(),
    feedback: async (id: string, value: Feedback): Promise<Review> =>
      (
        await request('/turns/' + encodeURIComponent(id) + '/feedback', undefined, value, 'PUT')
      ).json(),
    tickets: async (signal: AbortSignal): Promise<Ticket[]> =>
      (await request('/tickets', signal)).json(),
    ticket: async (id: string, signal?: AbortSignal): Promise<Ticket> =>
      (await request('/tickets/' + encodeURIComponent(id), signal)).json(),
    updateTicket: async (id: string, update: TicketUpdate): Promise<Ticket> =>
      (await request('/tickets/' + encodeURIComponent(id), undefined, update)).json(),
    memory: async (signal: AbortSignal): Promise<Preference> =>
      (await request('/memory', signal)).json(),
    remember: async (preference: string): Promise<Preference> =>
      (await request('/memory', undefined, { preference }, 'PUT')).json(),
    decide: async (id: string, decision: Decision, signal: AbortSignal): Promise<GuideAction> =>
      (await request('/actions/' + encodeURIComponent(id), signal, { decision })).json(),
    sessions: async (signal: AbortSignal): Promise<Conversation[]> =>
      (await request('/sessions', signal)).json(),
    history: async (id: string, signal: AbortSignal): Promise<Turn[]> =>
      (await request('/sessions/' + encodeURIComponent(id), signal)).json(),
    ask: async (
      body: Ask,
      signal: AbortSignal,
      onStart: (id: string, turnId?: string) => void,
      onDelta: (s: string) => void,
      onProgress?: (s: string) => void,
      onStep?: (step: GuideStep) => void,
    ) => {
      const response = await request('/ask', signal, body)
      if (!response.body) throw new Error('未收到客服回复，请重试。')
      return readReply(response.body, onStart, onDelta, onProgress, onStep, signal)
    },
  }
}

// Decode bytes incrementally. The network can split a UTF-8 character or bundle many events.
export async function readReply(
  stream: ReadableStream<Uint8Array>,
  onStart: (id: string, turnId?: string) => void,
  onDelta: (text: string) => void,
  onProgress?: (text: string) => void,
  onStep?: (step: GuideStep) => void,
  signal?: AbortSignal,
): Promise<Turn> {
  const reader = stream.getReader(),
    decoder = new TextDecoder()
  let tail = ''
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      signal?.throwIfAborted()
      const { value, done } = await reader.read()
      signal?.throwIfAborted()
      const lines = (tail + decoder.decode(value, { stream: !done })).split('\n')
      tail = done ? '' : lines.pop()!
      if (tail.length > 2_000_000) throw new Error('客服消息过长，请重新获取。')
      for (const line of lines) {
        // The guide uses one JSON value per SSE data field. Older servers return NDJSON.
        if (!line.trim() || /^(?:event:|id:|retry:|:)/.test(line)) continue
        const payload = line.startsWith('data:') ? line.slice(5).trim() : line
        if (!payload) continue
        let event
        try {
          event = JSON.parse(payload)
        } catch {
          throw new Error('回复格式异常，请重新获取。')
        }
        if (typeof event?.type !== 'string') throw new Error('回复格式异常，请重新获取。')
        if (event.type === 'start' && typeof event.session_id === 'string' && event.session_id) {
          if (typeof event.turn_id === 'string') onStart(event.session_id, event.turn_id)
          else onStart(event.session_id)
        }
        if (event.type === 'progress' && typeof event.text === 'string') onProgress?.(event.text)
        if (event.type === 'step' && event.step) {
          const { name, status, ms, detail, round } = event.step
          if (
            typeof name === 'string' &&
            typeof status === 'string' &&
            Number.isFinite(ms) &&
            ms >= 0 &&
            typeof detail === 'string' &&
            Number.isInteger(round) &&
            round >= 0
          )
            onStep?.({ name, status, ms, detail, round })
        }
        if (event.type === 'delta' && typeof event.text === 'string') onDelta(event.text)
        if (event.type === 'error') throw new Error(event.message || '回复中断，请重试。')
        if (event.type === 'done' && event.turn?.id) return event.turn
      }
      if (done) throw new Error('回复中断，尚未收到完整结果。请重试或查看历史对话。')
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export type GuideService = ReturnType<typeof guideClient>
