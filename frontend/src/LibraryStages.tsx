import { Button, Empty, Pagination, Progress, Tag } from 'antd'
import {
  CheckCircleFilled,
  MinusCircleOutlined,
  LoadingOutlined,
  CloseCircleFilled,
} from '@ant-design/icons'
import { useState, type ReactNode } from 'react'
import type { Doc } from './api'
import type { Control, UploadTask } from './uploads'

export type Version = Doc & {
  filename?: string
  stage?: 'parse' | 'index'
  attempt?: number
  vectors_enabled?: boolean
}

export const states: Record<string, [string, string]> = {
  queued: ['排队中', 'default'],
  processing: ['处理中', 'processing'],
  review: ['待复核', 'orange'],
  ready: ['待发布', 'blue'],
  published: ['已发布', 'green'],
  withdrawn: ['已撤回', 'default'],
  failed: ['处理失败', 'red'],
}
const uploadState = {
  queued: '等待上传',
  hashing: '计算指纹',
  uploading: '分片上传中',
  merging: '合并校验中',
  paused: '已暂停',
  done: '上传完成',
  error: '上传失败',
}
export function stageName(row: Version) {
  if (row.stage === 'parse') return '解析与切分'
  if (row.stage === 'index') return row.vectors_enabled ? '向量化与索引' : '建立索引'
  return ''
}
const step = (t: UploadTask, d?: Version) => {
  if (t.state !== 'done')
    return t.state === 'merging' ||
      (t.state === 'error' && t.parts && t.parts.confirmed === t.parts.total)
      ? 1
      : 0
  if (!d || d.status === 'withdrawn') return -1
  if (d.status === 'published') return 5
  if (d.status === 'ready') return 4
  return d.stage === 'index' ? 3 : 2
}

function Flow({ task: t, doc: d }: { task: UploadTask; doc?: Version }) {
  const current = step(t, d)
  const labels = [
    '分片上传',
    '合并校验',
    d?.status === 'review' ? '表格复核' : '解析与切分',
    d?.vectors_enabled ? '向量化与索引' : '建立索引',
    '发布',
  ]
  const failed = t.state === 'error' || d?.status === 'failed'
  const idle =
    ['queued', 'hashing', 'paused'].includes(t.state) ||
    ['review', 'ready', 'queued'].includes(d?.status || '')
  const badge = d ? states[d.status] : undefined
  return (
    <>
      <div className="kb-job-head">
        <Tag
          color={
            badge?.[1] ?? (failed ? 'red' : idle || t.state === 'done' ? 'default' : 'processing')
          }
        >
          {badge?.[0] || uploadState[t.state]}
        </Tag>
        {d && <span>V{d.version_no}</span>}
        {t.reused && <span>已复用相同文件</span>}
        {!!d?.attempt && d.attempt > 1 && <span>第 {d.attempt} 次处理</span>}
        {d?.vectors_enabled === false && <span>当前未启用向量化</span>}
      </div>
      {current >= 0 ? (
        <ol className="kb-flow" aria-label="入库进度">
          {labels.map((label, i) => {
            const active = i === current,
              complete = i < current
            const state = complete
              ? '完成'
              : !active
                ? '未开始'
                : failed
                  ? '失败'
                  : idle
                    ? '等待'
                    : '进行中'
            return (
              <li
                key={i}
                data-state={state}
                aria-label={label + '，' + state}
                aria-current={active ? 'step' : undefined}
              >
                {complete ? (
                  <CheckCircleFilled />
                ) : active && failed ? (
                  <CloseCircleFilled />
                ) : active && !idle ? (
                  <LoadingOutlined />
                ) : (
                  <MinusCircleOutlined />
                )}
                {label}
              </li>
            )
          })}
        </ol>
      ) : (
        <div className="muted">
          {d ? '此版本已停止参与问答' : '已收到上传回执，当前列表中暂无该版本'}
        </div>
      )}
      {(d?.error || t.error) && <small className="error-text">{d?.error || t.error}</small>}
    </>
  )
}

export function UploadJobs({
  mine,
  rows,
  control,
  kb,
  icon,
  show,
}: {
  mine: UploadTask[]
  rows: Version[]
  control: Control
  kb: string
  icon: (name: string) => ReactNode
  show: (row: Version) => void
}) {
  const [page, setPage] = useState(1)
  const current = Math.min(page, Math.ceil(mine.length / 8) || 1)
  const versions = new Map(rows.map((row) => [row.version_id, row]))
  return (
    <>
      <div className="toolbar">
        <span className="muted">
          显示本次上传。刷新后重新选择相同文件可续传，已入库版本请在文档列表中查看。
        </span>
        <Button onClick={() => control.clear(kb)} disabled={!mine.some((t) => t.state === 'done')}>
          清除已完成上传
        </Button>
      </div>
      {!mine.length && (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="本次还没有上传任务" />
      )}
      <div className="kb-jobs library-list">
        {mine.slice((current - 1) * 8, current * 8).map((t) => {
          const row = t.versionId ? versions.get(t.versionId) : undefined
          return (
            <article key={t.id}>
              <div className="doc-name">
                {icon(t.name)}
                <div>
                  <b>{t.name}</b>
                  <small>
                    {t.size < 1048576
                      ? Math.ceil(t.size / 1024) + ' KB'
                      : (t.size / 1048576).toFixed(2) + ' MB'}
                    {t.parts && ' · 分片 ' + t.parts.confirmed + ' / ' + t.parts.total}
                    {t.parts && t.state === 'done' && !t.reused && ' · 传输 100%'}
                  </small>
                  {t.parts && t.state !== 'done' && t.parts.confirmed < t.parts.total && (
                    <Progress
                      size="small"
                      aria-label={t.name + ' 传输进度'}
                      percent={t.progress}
                      status={t.state === 'error' ? 'exception' : 'normal'}
                    />
                  )}
                </div>
              </div>
              <div>
                <Flow task={t} doc={row} />
              </div>
              <div>
                {['error', 'paused'].includes(t.state) ? (
                  <Button onClick={() => control.resume(t.id)}>继续上传</Button>
                ) : ['queued', 'uploading', 'hashing'].includes(t.state) ? (
                  <Button onClick={() => control.pause(t.id)}>暂停</Button>
                ) : row ? (
                  <Button onClick={() => show(row)}>查看文档</Button>
                ) : null}
              </div>
            </article>
          )
        })}
      </div>
      <Pagination
        hideOnSinglePage
        showSizeChanger={false}
        pageSize={8}
        current={current}
        total={mine.length}
        onChange={setPage}
      />
    </>
  )
}
