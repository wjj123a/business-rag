// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import { Loading } from '../src/Loading'
import { State } from '../src/store/ui'
import { client, useData } from '../src/store/shop'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

it('announces one status without exposing fake controls or progress', () => {
  const view = render(<Loading />)
  for (const variant of ['catalog', 'table', 'detail', 'form', 'chat', 'page'] as const) {
    view.rerender(<Loading variant={variant} />)
    expect(screen.getByRole('status').textContent).toContain('正在加载')
    expect(view.container.querySelector('[aria-busy="true"]')?.getAttribute('aria-hidden')).toBe(
      'true',
    )
    expect(view.container.querySelector('button, input, a, [role="progressbar"]')).toBeNull()
  }
})

it('replaces loading with an alert and a working retry when a request fails', () => {
  const retry = vi.fn()
  const view = render(<State variant="table" label="正在加载订单…" retry={retry} />)
  expect(screen.getByRole('status').textContent).toBe('正在加载订单…')
  view.rerender(<State error="暂时无法访问" retry={retry} />)
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('暂时无法访问')
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(retry).toHaveBeenCalledOnce()
})

function pendingRequests() {
  const requests: { signal: AbortSignal; send: (response: Response) => void }[] = []
  vi.stubGlobal(
    'fetch',
    (_url: string, options: RequestInit) =>
      new Promise<Response>((send) => requests.push({ signal: options.signal!, send })),
  )
  return requests
}

it.each(['shop', 'session', 'path'])(
  'retains rows on refresh only until %s changes',
  async (change) => {
    const requests = pendingRequests()
    const api = client('main')
    api.save('buyer')
    const view = renderHook(
      ({ api, path }) => useData<string[]>(api, path, { retainOnRefresh: true }),
      {
        initialProps: { api, path: '/orders' },
      },
    )
    requests[0].send(Response.json(['first']))
    await waitFor(() => expect(view.result.current.data).toEqual(['first']))
    act(() => view.result.current.reload())
    expect(view.result.current).toMatchObject({ loading: true, data: ['first'] })
    const next = change === 'shop' ? client('other') : api
    next.save(change === 'session' ? 'another-buyer' : 'buyer')
    view.rerender({ api: next, path: change === 'path' ? '/orders/2' : '/orders' })
    expect(requests[1].signal.aborted).toBe(true)
    expect(view.result.current.data).toBeUndefined()
    requests[2].send(Response.json(['current']))
    await waitFor(() => expect(view.result.current.data).toEqual(['current']))
    // A slow request may resolve even after the mock transport was cancelled.
    await act(async () => requests[1].send(Response.json({ detail: 'expired' }, { status: 401 })))
    expect(api.token()).toBe(change === 'session' ? 'another-buyer' : 'buyer')
    expect(view.result.current.data).toEqual(['current'])
  },
)

it('distinguishes an empty list from a failed refresh and aborts on unmount', async () => {
  const requests = pendingRequests()
  const api = client('main')
  const view = renderHook(() => useData<string[]>(api, '/products'))
  requests[0].send(Response.json([]))
  await waitFor(() => expect(view.result.current).toMatchObject({ loading: false, data: [] }))
  act(() => view.result.current.reload())
  expect(view.result.current.data).toBeUndefined()
  requests[1].send(Response.json({ detail: '维护中' }, { status: 503 }))
  await waitFor(() => expect(view.result.current.error).toBe('维护中'))
  act(() => view.result.current.reload())
  expect(view.result.current.error).toBeUndefined()
  view.unmount()
  expect(requests[2].signal.aborted).toBe(true)
})
