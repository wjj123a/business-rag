import { useEffect, useState } from 'react'
import { Alert, App, Button, Drawer, Empty, Pagination, Space, Spin, Tag } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import { api, download, messageOf, type Doc } from './api'

const pageSize = 10
type Chunk = { chunk_no: number; kind: string; locator: string; content: string }
type Result = { items: Chunk[]; total: number }

export function PdfPreview({ doc, close }: { doc: Doc; close: () => void }) {
  const { message } = App.useApp()
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState<number>()
  return (
    <Drawer
      open
      title="查看解析"
      width="min(680px, 100vw)"
      onClose={close}
      extra={
        <Button
          icon={<DownloadOutlined />}
          onClick={() => download(doc.version_id, doc.title).catch((e) => message.error(messageOf(e)))}
        >
          下载原件
        </Button>
      }
      styles={{ body: { display: 'flex', flexDirection: 'column', overflowWrap: 'anywhere' } }}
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
              onChange={setPage}
            />
          </Space>
        ) : null
      }
    >
      <p>
        {doc.title} · V{doc.version_no}
      </p>
      <PreviewPage key={page} version={doc.version_id} page={page} setTotal={setTotal} />
    </Drawer>
  )
}

// Each page owns its scroll position and request. Switching pages or libraries unmounts it.
function PreviewPage({
  version,
  page,
  setTotal,
}: {
  version: string
  page: number
  setTotal: (value: number) => void
}) {
  const [items, setItems] = useState<Chunk[]>()
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const offset = (page - 1) * pageSize
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setError('')
    api<Result>(
      'versions/' + encodeURIComponent(version) + '/preview?offset=' + offset + '&limit=' + pageSize,
      'GET',
      undefined,
      signal,
    )
      .then((result) => {
        if (signal.aborted) return
        setItems(result.items)
        setTotal(result.total)
      })
      .catch((e) => {
        if (!signal.aborted) setError(messageOf(e))
      })
    return () => controller.abort()
  }, [version, offset, attempt, setTotal])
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
  return (
    <div style={{ overflowY: 'auto', paddingRight: 6 }} aria-label="解析片段" tabIndex={0}>
      {items.some((item) => item.kind === 'ocr') && (
        <Alert
          type="warning"
          showIcon
          message="OCR 机器识别可能有误，请对照原件核对数字、日期和商品名称。"
          style={{ marginBottom: 18 }}
        />
      )}
      {items.map((item, index) => (
        <section key={item.chunk_no}>
          <Space wrap>
            <b>{item.locator || '未标注位置'}</b>
            <span className="muted">片段 {offset + index + 1}</span>
            {item.kind === 'ocr' && <Tag color="orange">OCR 识别</Tag>}
          </Space>
          <div className="excerpt">{item.content}</div>
        </section>
      ))}
    </div>
  )
}
