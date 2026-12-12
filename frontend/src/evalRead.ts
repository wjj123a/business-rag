import { useEffect, useState } from 'react'
import { api, messageOf } from './api'

// Keep a report visible during refresh. Never show the last report under a newly selected ID.
export function useRead<T>(path: string, revision: number, poll?: (value: T) => boolean) {
  const [state, set] = useState<{ path: string; value?: T; error?: string; loading: boolean }>({
    path: '',
    loading: false,
  })
  useEffect(() => {
    if (!path) return
    const ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    set((old) => ({ path, value: old.path === path ? old.value : undefined, loading: true }))
    async function read() {
      try {
        const value = await api<T>(path, 'GET', undefined, ctrl.signal)
        if (ctrl.signal.aborted) return
        set({ path, value, loading: false })
        if (poll?.(value)) timer = setTimeout(read, 1800)
      } catch (e) {
        if (!ctrl.signal.aborted) set((old) => ({ ...old, error: messageOf(e), loading: false }))
      }
    }
    void read()
    return () => {
      ctrl.abort()
      clearTimeout(timer)
    }
  }, [path, revision, poll])
  return path && state.path === path
    ? state
    : { path, loading: !!path, value: undefined, error: undefined }
}
