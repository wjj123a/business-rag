import { useEffect, useRef, useState } from 'react'
import { sha256 } from '@noble/hashes/sha256'
import { api, messageOf, uid } from './api'
export type UploadTask = {
  id: string
  kb: string
  name: string
  size: number
  state: 'queued' | 'hashing' | 'uploading' | 'merging' | 'done' | 'paused' | 'error'
  progress: number
  parts?: { confirmed: number; total: number }
  versionId?: string
  reused?: boolean
  error?: string
}
type Job = {
  task: UploadTask
  file?: File
  doc?: string
  hash?: string
  controller?: AbortController
}
export type Control = {
  add: (kb: string, files: File[], doc?: string) => void
  pause: (id: string) => void
  resume: (id: string) => void
  clear: (kb: string) => void
}
export function useUploads(): [UploadTask[], Control] {
  const [list, set] = useState<UploadTask[]>([])
  const jobs = useRef<Job[]>([]),
    live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      jobs.current.forEach((j) => j.controller?.abort())
    }
  }, [])
  function sync() {
    if (live.current) set(jobs.current.map((j) => ({ ...j.task })))
  }
  function pump() {
    if (!live.current) return
    let active = jobs.current.filter((j) => j.controller).length
    for (const job of jobs.current) {
      if (active >= 2) break
      if (job.task.state !== 'queued' || job.controller) continue
      active++
      const ac = new AbortController()
      job.controller = ac
      send(job, ac.signal)
        .catch((e) => {
          if (!ac.signal.aborted) Object.assign(job.task, { state: 'error', error: messageOf(e) })
        })
        .finally(() => {
          job.controller = undefined
          sync()
          pump()
        })
    }
  }
  async function send(job: Job, signal: AbortSignal) {
    const { task, file } = job
    if (!file || !file.size) throw new Error('不能上传空文件')
    const update = (change: Partial<UploadTask>) => {
      signal.throwIfAborted()
      Object.assign(task, change)
      sync()
    }
    if (!job.hash) {
      update({ state: 'hashing', progress: 0 })
      const digest = sha256.create()
      for (let i = 0; i < file.size; i += 4194304) {
        signal.throwIfAborted()
        digest.update(new Uint8Array(await file.slice(i, i + 4194304).arrayBuffer()))
      }
      job.hash = Array.from(digest.digest(), (b) => b.toString(16).padStart(2, '0')).join('')
    }
    update({ state: 'uploading' })
    const init = await api<{
      id: string
      part_size: number
      uploaded: number[]
      version_id?: string
    }>(
      'uploads',
      'POST',
      {
        kb_id: task.kb,
        filename: file.name,
        size: file.size,
        sha256: job.hash,
        document_id: job.doc,
      },
      signal,
    )
    let versionId = init.version_id
    if (!versionId) {
      const path = 'uploads/' + init.id
      const count = Math.ceil(file.size / init.part_size)
      const sent = new Set(init.uploaded)
      const pending = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !sent.has(n))
      // Confirmed parts can arrive out of order, and the last one can be much smaller.
      // Ant Progress shows success at 100%, so reserve it for a confirmed merge.
      const progress = () => {
        const padding = sent.has(count) ? count * init.part_size - file.size : 0
        const bytes = sent.size * init.part_size - padding
        update({
          progress: Math.min(99, Math.floor((bytes / file.size) * 100)),
          parts: { confirmed: sent.size, total: count },
        })
      }
      progress()
      let failed = false
      async function worker() {
        while (pending.length && !failed) {
          signal.throwIfAborted()
          const n = pending.shift()!
          const body = file!.slice(
            (n - 1) * init.part_size,
            n * init.part_size,
            'application/octet-stream',
          )
          try {
            for (let attempt = 0; ; attempt++) {
              signal.throwIfAborted()
              try {
                await api(path + '/parts/' + n, 'PUT', body, signal)
                break
              } catch (e) {
                if (signal.aborted || attempt >= 2) throw e
                await new Promise((r) => setTimeout(r, 500 * 2 ** attempt))
              }
            }
            sent.add(n)
            progress()
          } catch (e) {
            failed = true
            throw e
          }
        }
      }
      const results = await Promise.allSettled([worker(), worker()])
      for (const result of results) if (result.status === 'rejected') throw result.reason
      update({ state: 'merging' })
      const result = await api<{ version_id: string }>(
        path + '/complete',
        'POST',
        undefined,
        signal,
      )
      versionId = result.version_id
    }
    update({ state: 'done', progress: 100, versionId, reused: !!init.version_id })
    job.file = undefined
  }
  return [
    list,
    {
      add(kb, files, doc) {
        for (const file of files)
          jobs.current.push({
            file,
            doc,
            task: { id: uid(), kb, name: file.name, size: file.size, state: 'queued', progress: 0 },
          })
        sync()
        pump()
      },
      pause(id) {
        const j = jobs.current.find((j) => j.task.id === id)
        if (j && ['queued', 'hashing', 'uploading'].includes(j.task.state)) {
          j.task.state = 'paused'
          j.controller?.abort()
          sync()
          pump()
        }
      },
      resume(id) {
        const j = jobs.current.find((j) => j.task.id === id)
        if (j && ['paused', 'error'].includes(j.task.state)) {
          Object.assign(j.task, { state: 'queued', error: undefined })
          sync()
          pump()
        }
      },
      clear(kb) {
        jobs.current = jobs.current.filter((j) => j.task.kb !== kb || j.task.state !== 'done')
        sync()
      },
    },
  ]
}
