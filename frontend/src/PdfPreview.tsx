import { useEffect, useRef, useState } from 'react'
import { Alert, App, Button, Drawer, Empty, Pagination, Space, Spin, Tag } from 'antd'
import {
  DownloadOutlined,
  FileSearchOutlined,
  PartitionOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons'
import { api, download, messageOf, request } from './api'
import type { Version } from './LibraryStages'
import './documentPreview.css'

const pageSize = 10
type Chunk = { chunk_no: number; kind: string; locator: string; content: string }
type Result = { items: Chunk[]; total: number }
type Sheet = {
  type: 'sheet'
  sheet: string
  area: string
  headers: string[]
  issue: string
  approved: boolean
  columns?: string[]
  merged?: string[]
  diagonal?: Record<string, string>
  rows?: { n: number; cells: { hit: boolean; value: string; anchor?: string }[] }[]
}
type Source =
  | { type: 'document' }
  | Sheet
  | { type: 'image'; url: string }
  | { type: 'lines'; rows: { n: number; hit: boolean; value: string }[]; truncated: boolean }

export function PdfPreview({ doc, close }: { doc: Version; close: () => void }) {
  const { message } = App.useApp()
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState<number>()
  const title = useRef<HTMLDivElement>(null)
  return (
    <Drawer
      open
      title="查看解析"
      width="min(1240px, 100vw)"
      rootClassName="kb-preview"
      onClose={close}
      extra={
        <Button
          icon={<DownloadOutlined />}
          onClick={() =>
            download(doc.version_id, doc.title).catch((e) => message.error(messageOf(e)))
          }
        >
          下载原件
        </Button>
      }
      footer={
        total !== undefined && total > 0 ? (
          <Space wrap>
            <span>共 {total} 个片段</span>
            <Pagination
              size="small"
              current={page}
              pageSize={pageSize}
              total={total}
              showSizeChanger={false}
              showLessItems
              responsive
              hideOnSinglePage
              onChange={(n) => {
                title.current?.focus()
                setPage(n)
              }}
            />
          </Space>
        ) : null
      }
    >
      <div className="kb-preview-title" ref={title} tabIndex={-1}>
        <b>{doc.filename || doc.title}</b> <Tag>V{doc.version_no}</Tag>
      </div>
      <PreviewPage key={page} doc={doc} page={page} setTotal={setTotal} />
    </Drawer>
  )
}

function PreviewPage({
  doc,
  page,
  setTotal,
}: {
  doc: Version
  page: number
  setTotal: (value: number) => void
}) {
  const [items, setItems] = useState<Chunk[]>()
  const [index, setIndex] = useState(0)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const offset = (page - 1) * pageSize
  const root = 'versions/' + encodeURIComponent(doc.version_id)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setError('')
    api<Result>(root + '/preview?offset=' + offset + '&limit=' + pageSize, 'GET', undefined, signal)
      .then((result) => {
        if (signal.aborted) return
        setItems(result.items)
        setTotal(result.total)
      })
      .catch((e) => {
        if (!signal.aborted) setError(messageOf(e))
      })
    return () => controller.abort()
  }, [root, offset, attempt, setTotal])
  if (error)
    return (
      <Alert
        type="error"
        showIcon
        message={error}
        action={<Button onClick={() => retry((n) => n + 1)}>重新加载</Button>}
      />
    )
  if (!items)
    return (
      <Spin tip="读取解析内容">
        <div style={{ height: 100 }} />
      </Spin>
    )
  if (!items.length) return <Empty description="暂无可预览的文字片段" />
  const active = items[index]
  return (
    <div className="kb-preview-grid">
      <section className="kb-source">
        <header>
          <FileSearchOutlined />
          原文定位 <span>{active.locator || '文档级'}</span>
        </header>
        <div key={active.chunk_no} className="kb-source-view" tabIndex={0} aria-label="原件预览">
          {doc.filename && active.locator ? (
            <Original path={root + '/source/' + active.chunk_no} locator={active.locator} />
          ) : (
            <Fallback />
          )}
        </div>
      </section>
      <section className="kb-chunks">
        <header>
          <PartitionOutlined />
          解析片段<span>选择片段核对原文</span>
        </header>
        <div className="kb-chunk-list">
          {items.some((item) => item.kind === 'ocr') && (
            <Alert
              type="warning"
              showIcon
              message="OCR 机器识别可能有误，请对照原件核对数字、日期和商品名称。"
            />
          )}
          {items.map((item, i) => (
            <button
              type="button"
              key={item.chunk_no}
              aria-pressed={index === i}
              onClick={() => setIndex(i)}
            >
              <span className="kb-chunk-top">
                <b>片段 {offset + i + 1}</b>
                {item.kind === 'ocr' && <Tag color="orange">OCR 识别</Tag>}
                {item.kind === 'table_summary' && <Tag>表格摘要</Tag>}
                <span>{item.locator || '未标注位置'}</span>
              </span>
              <span className="kb-chunk-text">{item.content}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}

function Fallback() {
  return (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description="此片段没有精确位置，请下载原件对照。"
    />
  )
}

// Keep the selected row visible even when the original and chunks stack on a phone.
function revealMark(element: HTMLElement | null) {
  const focus = element?.querySelector<HTMLElement>('[data-mark=true]')
  const viewport = focus?.closest<HTMLElement>('.kb-source-view')
  if (!focus || !viewport) return
  const rect = focus.getBoundingClientRect()
  const bounds = viewport.getBoundingClientRect()
  if (rect.bottom > bounds.bottom || rect.top < bounds.top)
    viewport.scrollTop +=
      rect.top - bounds.top - Math.max(8, (viewport.clientHeight - rect.height) / 2)
}

function Original({ path, locator }: { path: string; locator: string }) {
  const [data, setData] = useState<Source>()
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const [zoom, setZoom] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let blobURL = ''
    setError('')
    async function read() {
      const response = await request(path, 'GET', undefined, signal)
      if (response.headers.get('content-type')?.startsWith('image/jpeg')) {
        const blob = await response.blob()
        if (signal.aborted) return
        blobURL = URL.createObjectURL(blob)
        setData({ type: 'image', url: blobURL })
      } else {
        const value = await response.json()
        if (!signal.aborted) setData(value)
      }
    }
    read().catch((e) => {
      if (!signal.aborted) setError(messageOf(e))
    })
    return () => {
      controller.abort()
      if (blobURL) URL.revokeObjectURL(blobURL)
    }
  }, [path, attempt])
  if (error)
    return (
      <Alert
        type="warning"
        message={error}
        showIcon
        action={
          <Button
            onClick={() => {
              setData(undefined)
              retry((n) => n + 1)
            }}
          >
            重试
          </Button>
        }
      />
    )
  if (!data)
    return (
      <div className="kb-source-wait" role="status">
        <Spin />
        读取原件…
      </div>
    )
  if (data.type === 'image')
    return (
      <div className="kb-source-pdf">
        <Button
          size="small"
          icon={zoom ? <ZoomOutOutlined /> : <ZoomInOutlined />}
          onClick={() => setZoom(!zoom)}
        >
          {zoom ? '适应宽度' : '放大'}
        </Button>
        <img
          src={data.url}
          alt={'原件 · ' + locator}
          width={zoom ? '165%' : '100%'}
          onError={() => setError('页面渲染失败，可重试或下载原件。')}
        />
      </div>
    )
  if (data.type === 'lines')
    return (
      <div className="kb-source-lines" ref={revealMark}>
        {data.rows.map((row) => (
          <div key={row.n} data-mark={row.hit}>
            <small>{row.n}</small>
            <span>{row.value}</span>
          </div>
        ))}
        {data.truncated && <small>内容较长，此处仅显示部分原文。</small>}
      </div>
    )
  if (data.type === 'sheet') return <SheetExcerpt data={data} />
  return <Fallback />
}
function SheetExcerpt({ data: d }: { data: Sheet }) {
  const grid = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const viewport = grid.current
    const focus = viewport?.querySelector<HTMLElement>('[data-mark=true]')
    if (viewport && focus)
      viewport.scrollLeft = Math.max(0, focus.offsetLeft - viewport.clientWidth / 2)
    revealMark(viewport)
  }, [])
  return (
    <div className="kb-excel">
      <b>工作表 · {d.sheet}</b>
      <p>表格范围　{d.area}</p>
      {d.rows && (
        <>
          <div className="kb-sheet-grid" ref={grid} tabIndex={0} aria-label="原表局部">
            <table>
              <thead>
                <tr>
                  <th scope="col"></th>
                  {d.columns?.map((c) => (
                    <th scope="col" key={c}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.rows.map((row) => (
                  <tr key={row.n}>
                    <th scope="row">{row.n}</th>
                    {row.cells.map((c, i) => (
                      <td
                        key={i}
                        data-mark={c.hit}
                        title={c.anchor ? '合并自 ' + c.anchor : undefined}
                      >
                        {c.value}
                        {c.anchor && <small> · {c.anchor}</small>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <small>原表局部，突出显示来源位置。合并区域按左上角单元格展开。</small>
        </>
      )}
      {!!d.merged?.length && (
        <p>
          <b>合并区域</b>　{d.merged.join('、')}
        </p>
      )}
      {Object.entries(d.diagonal || {}).map(([address, value]) => (
        <p key={address}>
          <b>斜线表头 · {address}</b>　{value.replace(/[\r\n]+/g, ' / ')}
        </p>
      ))}
      <p>
        <b>解析表头</b>　{d.headers.join('　·　')}
      </p>
      {d.issue && (
        <Alert
          message={d.approved ? '已复核原表' : '表格需复核'}
          description={d.issue}
          type={d.approved ? 'info' : 'warning'}
        />
      )}
    </div>
  )
}
