import { useState, useCallback, useEffect, useRef } from 'react'
import {
  Alert,
  App,
  Button,
  DatePicker,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Upload,
} from 'antd'
import {
  CloudUploadOutlined,
  DownloadOutlined,
  FileExcelOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  FileWordOutlined,
  InboxOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import type { Dayjs } from 'dayjs'
import {
  api,
  download,
  formatTime,
  messageOf,
  roleNames,
  type Doc,
  type KB,
  type Sheet,
  type Fact,
  type User,
} from './api'
import type { Control, UploadTask } from './uploads'
import { Members } from './People'
import { PdfPreview } from './PdfPreview'
import './library.css'

const states: Record<string, [string, string]> = {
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
  uploading: '上传中',
  merging: '合并校验',
  paused: '已暂停',
  done: '上传完成',
  error: '上传失败',
}
function FileIcon({ name }: { name: string }) {
  const ext = name.split('.').pop()?.toLowerCase()
  if (ext === 'pdf') return <FilePdfOutlined className="file-pdf" />
  if (ext === 'xlsx') return <FileExcelOutlined className="file-sheet" />
  if (ext === 'docx') return <FileWordOutlined className="file-word" />
  return <FileTextOutlined />
}
const kinds = [
  ['general', '综合资料'],
  ['product', '商品资料'],
  ['policy', '售后规则'],
  ['promotion', '营销活动'],
  ['operations', '经营报表'],
].map(([value, label]) => ({ value, label }))
type Props = {
  kb?: KB
  kbs: KB[]
  user: User
  refresh: (id?: string) => Promise<void>
  uploads: UploadTask[]
  control: Control
  done: number
}
export default function Library(p: Props) {
  const { kb, user, refresh } = p
  const { message } = App.useApp()
  const [create, setCreate] = useState(false),
    [sending, setSending] = useState(false)
  const [form] = Form.useForm()
  async function add(v: { name: string; kind: string }) {
    setSending(true)
    try {
      const r = await api<KB>('kbs', 'POST', { ...v, name: v.name.trim(), shop_id: kb?.shop_id })
      await refresh(r.id)
      form.resetFields()
      setCreate(false)
    } catch (e) {
      message.error(messageOf(e))
    } finally {
      setSending(false)
    }
  }
  return (
    <div className="page library-page">
      <div className="page-head">
        <div>
          <h1>知识库管理</h1>
          <p>管理资料、版本和成员权限。文档发布后才会参与问答。</p>
        </div>
        {user.is_admin && (
          <Button icon={<PlusOutlined />} onClick={() => setCreate(true)}>
            新建知识库
          </Button>
        )}
      </div>
      {kb ? <Versions {...p} kb={kb} key={kb.id} /> : <Empty description="暂无知识库" />}
      <Modal
        title="新建知识库"
        open={create}
        onCancel={() => setCreate(false)}
        okText="创建"
        confirmLoading={sending}
        onOk={() => form.submit()}
      >
        <Form form={form} layout="vertical" initialValues={{ kind: 'general' }} onFinish={add}>
          <Form.Item
            name="name"
            label="知识库名称"
            rules={[{ required: true, whitespace: true, message: '请填写名称' }]}
          >
            <Input placeholder="例如，旗舰店售后规则" maxLength={80} />
          </Form.Item>
          <Form.Item name="kind" label="所属类别">
            <Select options={kinds} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

function Versions({ kb, kbs, user, control, uploads, done, refresh }: Props & { kb: KB }) {
  const { message } = App.useApp()
  const admin = user.is_admin || kb.role === 'admin',
    edit = admin || kb.role === 'editor'
  const [rows, setRows] = useState<Doc[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('')
  const [tab, setTab] = useState('docs'),
    [filter, setFilter] = useState<string>(),
    [query, setQuery] = useState('')
  const [newUpload, setUpload] = useState<{ doc?: Doc }>(),
    [failureId, setFailureId] = useState<string>(),
    [previewId, setPreviewId] = useState<string>(),
    [deleteId, setDeleteId] = useState<string>(),
    [publish, setPublish] = useState<Doc>(),
    [review, setReview] = useState<Doc>()
  const [from, setFrom] = useState<Dayjs | null>(null),
    [to, setTo] = useState<Dayjs | null>(null),
    [saving, setSaving] = useState(false)
  const request = useRef<AbortController>()
  const timer = useRef<number>()
  const mounted = useRef(false)
  const [refreshing, setRefreshing] = useState(false)
  const load = useCallback(
    async (manual = false) => {
      // A publish or retry can finish after navigation. It must not restart polling.
      if (!mounted.current) return
      setRefreshing(manual)
      window.clearTimeout(timer.current)
      request.current?.abort()
      const controller = new AbortController()
      request.current = controller
      const { signal } = controller
      let delay = 4500
      try {
        const docs = await api<Doc[]>(
          'documents?kb_id=' + encodeURIComponent(kb.id),
          'GET',
          undefined,
          signal,
        )
        if (!signal.aborted) {
          setRows(docs)
          setError('')
          if (!docs.some((d) => d.status === 'queued' || d.status === 'processing')) delay = 20000
        }
      } catch (e) {
        if (!signal.aborted) setError(messageOf(e))
      } finally {
        // Schedule after completion so a slow response is never superseded by the polling timer.
        if (!signal.aborted) {
          setLoading(false)
          setRefreshing(false)
          if (!document.hidden) timer.current = window.setTimeout(() => void load(), delay)
        }
      }
    },
    [kb.id],
  )
  useEffect(() => {
    mounted.current = true
    void load()
    const onVisibility = () => {
      if (document.hidden) window.clearTimeout(timer.current)
      else void load()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      mounted.current = false
      request.current?.abort()
      window.clearTimeout(timer.current)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [load, done])
  async function change(d: Doc, action: 'publish' | 'withdraw' | 'retry' | 'delete') {
    if (saving) return
    setSaving(true)
    try {
      const path = 'versions/' + encodeURIComponent(d.version_id)
      await api(
        action === 'delete' ? path : path + '/' + action,
        action === 'delete' ? 'DELETE' : 'POST',
        action === 'publish'
          ? { valid_from: from?.toISOString(), valid_to: to?.toISOString() }
          : undefined,
      )
      // Keep the controls consistent even if the subsequent refresh fails.
      if (action === 'delete') {
        setDeleteId(undefined)
        setRows((current) => current.filter((row) => row.version_id !== d.version_id))
      } else if (action === 'withdraw') {
        setRows((current) =>
          current.map((row) =>
            row.version_id === d.version_id ? { ...row, status: 'withdrawn' } : row,
          ),
        )
      }
      message.success(
        {
          publish: '已发布版本',
          withdraw: '已撤回版本',
          retry: '已提交重试',
          delete: '已删除此版本',
        }[action],
      )
      setPublish(undefined)
      if (action === 'retry') setFailureId(undefined)
      await load()
    } catch (e) {
      message.error(messageOf(e))
      if (action === 'delete') void load()
    } finally {
      setSaving(false)
    }
  }
  const mine = uploads.filter((u) => u.kb === kb.id)
  const toDelete = admin && rows.find((d) => d.version_id === deleteId && d.status === 'withdrawn')
  const failure = rows.find((d) => d.version_id === failureId && d.status === 'failed')
  const canPreview = (d: Doc) =>
    edit && /\.pdf$/i.test(d.title) && ['ready', 'published'].includes(d.status)
  const preview = rows.find((d) => d.version_id === previewId && canPreview(d))
  const docs = (
    <>
      <div className="toolbar document-toolbar">
        <div className="document-filters">
          <Input
            aria-label="按文档名搜索"
            prefix={<SearchOutlined />}
            placeholder="按文档名搜索"
            value={query}
            allowClear
            onChange={(e) => setQuery(e.target.value)}
          />
          <Select
            aria-label="处理状态"
            placeholder="全部状态"
            allowClear
            value={filter}
            onChange={setFilter}
            options={Object.entries(states).map(([value, [label]]) => ({ value, label }))}
          />
          <Tooltip title="刷新文档">
            <Button
              icon={<ReloadOutlined />}
              aria-label="刷新文档"
              loading={refreshing}
              onClick={() => void load(true)}
            />
          </Tooltip>
        </div>
        {edit && (
          <Button
            aria-label="上传文档"
            type="primary"
            icon={<CloudUploadOutlined />}
            onClick={() => setUpload({})}
          >
            上传文档
          </Button>
        )}
      </div>
      {error && (
        <Alert
          type="error"
          showIcon
          message={rows.length ? '刷新失败，当前显示上次结果' : '未能加载文档'}
          description={error}
        />
      )}
      <Table
        className="library-list"
        tableLayout="fixed"
        rowKey="version_id"
        dataSource={rows.filter(
          (d) =>
            (!filter || filter === d.status) &&
            d.title.toLowerCase().includes(query.trim().toLowerCase()),
        )}
        loading={loading}
        pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
        locale={{
          emptyText:
            loading || error ? null : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  rows.length ? '没有匹配的文档，请调整搜索词或状态' : '知识库中暂无可见文档'
                }
              />
            ),
        }}
        columns={[
          {
            title: '文档名称',
            width: '36%',
            render: (_, d) => (
              <div className="doc-name">
                <FileIcon name={d.title} />
                <div>
                  <b>{d.title}</b>
                  <small>
                    V{d.version_no} · {formatTime(d.created_at)}
                  </small>
                  {canPreview(d) && (
                    <Button
                      type="link"
                      size="small"
                      aria-haspopup="dialog"
                      onClick={() => setPreviewId(d.version_id)}
                    >
                      查看解析
                    </Button>
                  )}
                  {d.status === 'failed' && (
                    <>
                      {d.error?.trim() && <small className="error-text">{d.error.trim()}</small>}
                      <Button
                        type="link"
                        danger
                        size="small"
                        aria-label="查看失败原因与处理建议"
                        aria-haspopup="dialog"
                        onClick={() => setFailureId(d.version_id)}
                      >
                        查看处理建议
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ),
          },
          {
            title: '状态',
            width: '13%',
            render: (_, d) => (
              <>
                <Tag color={states[d.status]?.[1]}>{states[d.status]?.[0] || d.status}</Tag>
                {d.error && d.status !== 'failed' && (
                  <small className="error-text">{d.error}</small>
                )}
              </>
            ),
          },
          {
            title: '有效时间',
            width: '21%',
            render: (_, d) => (
              <div className="document-validity">
                <span className="compact-label">有效时间</span>
                {d.valid_from || d.valid_to ? (
                  <>
                    <div>{d.valid_from ? formatTime(d.valid_from) : '不限开始时间'}</div>
                    <small>至 {d.valid_to ? formatTime(d.valid_to) : '长期有效'}</small>
                  </>
                ) : (
                  '—'
                )}
              </div>
            ),
          },
          {
            title: '操作',
            render: (_, d) => (
              <Space wrap size={[16, 2]} style={{ columnGap: 'var(--action-gap, 16px)' }}>
                {d.status === 'ready' && admin && (
                  <Button
                    type="link"
                    onClick={() => {
                      setFrom(null)
                      setTo(null)
                      setPublish(d)
                    }}
                  >
                    发布
                  </Button>
                )}
                {d.status === 'review' && edit && (
                  <Button type="link" onClick={() => setReview(d)}>
                    复核表格
                  </Button>
                )}
                {d.status === 'failed' && edit && (
                  <Button type="link" disabled={saving} onClick={() => change(d, 'retry')}>
                    重试
                  </Button>
                )}
                {d.status !== 'withdrawn' && (
                  <Button
                    type="link"
                    icon={<DownloadOutlined />}
                    onClick={() =>
                      download(d.version_id, d.title).catch((e) => message.error(messageOf(e)))
                    }
                  >
                    原件
                  </Button>
                )}
                {edit && (
                  <Button type="link" onClick={() => setUpload({ doc: d })}>
                    上传新版
                  </Button>
                )}
                {d.status === 'published' && admin && (
                  <Popconfirm
                    title="撤回这个版本？"
                    description="撤回后，此版本将停止参与问答，所有人都无法再下载原件。"
                    okText="撤回"
                    onConfirm={() => change(d, 'withdraw')}
                  >
                    <Button danger type="link">
                      撤回
                    </Button>
                  </Popconfirm>
                )}
                {d.status === 'withdrawn' && admin && (
                  <Button
                    danger
                    type="link"
                    disabled={saving}
                    aria-haspopup="dialog"
                    onClick={() => setDeleteId(d.version_id)}
                  >
                    删除版本
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
      />
    </>
  )
  const tasks = (
    <>
      <div className="toolbar">
        <span className="muted">这里只显示本次上传。刷新页面后，重新选择相同文件即可续传。</span>
        <Button
          onClick={() => control.clear(kb.id)}
          disabled={!mine.some((t) => t.state === 'done')}
        >
          清除已完成
        </Button>
      </div>
      <Table
        className="library-list upload-list"
        tableLayout="fixed"
        rowKey="id"
        dataSource={mine}
        locale={{
          emptyText: (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="本次还没有上传任务" />
          ),
        }}
        columns={[
          {
            title: '文件',
            width: '34%',
            render: (_, t) => (
              <div className="doc-name">
                <FileIcon name={t.name} />
                <div>
                  <b>{t.name}</b>
                  <small>
                    {t.size < 1048576
                      ? Math.ceil(t.size / 1024) + ' KB'
                      : (t.size / 1048576).toFixed(2) + ' MB'}
                  </small>
                </div>
              </div>
            ),
          },
          {
            title: '进度',
            width: '26%',
            render: (_, t) => (
              <Progress
                aria-label={t.name + ' 上传进度'}
                percent={t.progress}
                status={
                  t.state === 'error' ? 'exception' : t.state === 'done' ? 'success' : 'normal'
                }
              />
            ),
          },
          {
            title: '状态',
            width: '21%',
            render: (_, t) => (
              <>
                <Tag
                  color={
                    t.state === 'error'
                      ? 'red'
                      : t.state === 'done'
                        ? 'green'
                        : t.state === 'paused' || t.state === 'queued'
                          ? 'default'
                          : 'processing'
                  }
                >
                  {uploadState[t.state]}
                </Tag>
                {t.error && <small className="error-text">{t.error}</small>}
              </>
            ),
          },
          {
            title: '操作',
            render: (_, t) =>
              ['error', 'paused'].includes(t.state) ? (
                <Button onClick={() => control.resume(t.id)}>继续上传</Button>
              ) : ['queued', 'uploading', 'hashing'].includes(t.state) ? (
                <Button onClick={() => control.pause(t.id)}>暂停</Button>
              ) : t.state === 'done' ? (
                <Button type="link" onClick={() => setTab('docs')}>
                  查看文档
                </Button>
              ) : null,
          },
        ]}
      />
    </>
  )
  return (
    <>
      <div className="panel library-panel">
        <div className="library-title">
          <div>
            <Select
              aria-label="管理的知识库"
              value={kb.id}
              onChange={(id) => refresh(id)}
              options={kbs.map((k) => ({ value: k.id, label: k.name }))}
              variant="borderless"
            />
            <Tag>{roleNames[kb.role]}</Tag>
          </div>
          <span>
            {kb.shop_name} · {rows.length} 个文档版本
          </span>
        </div>
        <Tabs
          activeKey={tab}
          onChange={setTab}
          items={[
            { key: 'docs', label: '文档版本', children: docs },
            ...(edit
              ? [
                  {
                    key: 'uploads',
                    label: '上传任务' + (mine.length ? ' (' + mine.length + ')' : ''),
                    children: tasks,
                  },
                ]
              : []),
            ...(admin
              ? [{ key: 'members', label: '成员权限', children: <Members kb={kb} user={user} /> }]
              : []),
          ]}
        />
      </div>
      {toDelete && (
        <Modal
          open
          title="删除已撤回版本？"
          okText="确认删除"
          cancelText="取消"
          okButtonProps={{ danger: true }}
          cancelButtonProps={{ disabled: saving }}
          confirmLoading={saving}
          onOk={() => change(toDelete, 'delete')}
          onCancel={() => {
            if (!saving) setDeleteId(undefined)
          }}
        >
          <p className="wrap">
            将从知识库移除「{toDelete.title}」的 V{toDelete.version_no}，其他版本不受影响。
          </p>
          <p className="muted">后台保留原件和历史记录。删除后无法在工作台恢复此版本。</p>
        </Modal>
      )}
      {preview && (
        <PdfPreview key={preview.version_id} doc={preview} close={() => setPreviewId(undefined)} />
      )}
      {failure && (
        <Modal
          title="文档处理失败"
          open
          centered
          onCancel={() => setFailureId(undefined)}
          styles={{ body: { maxHeight: '60dvh', overflowY: 'auto', overflowWrap: 'anywhere' } }}
          footer={
            <Space wrap>
              <Button
                icon={<DownloadOutlined />}
                onClick={() =>
                  download(failure.version_id, failure.title).catch((e) =>
                    message.error(messageOf(e)),
                  )
                }
              >
                下载原件
              </Button>
              {edit && (
                <>
                  <Button
                    disabled={saving}
                    onClick={() => {
                      setFailureId(undefined)
                      setUpload({ doc: failure })
                    }}
                  >
                    上传新版
                  </Button>
                  <Button type="primary" loading={saving} onClick={() => change(failure, 'retry')}>
                    重试当前版本
                  </Button>
                </>
              )}
            </Space>
          }
        >
          <p>
            {failure.title} · V{failure.version_no}
          </p>
          <Alert
            type="error"
            showIcon
            message="失败原因"
            description={
              <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {failure.error?.trim() ||
                  '服务未返回具体原因。请将文件名、版本号和上传时间提供给管理员排查。'}
              </div>
            }
          />
          <h4>接下来怎么做</h4>
          {edit ? (
            <>
              {/\.pdf$/i.test(failure.title) && (
                <p>
                  检查 PDF
                  能否正常打开、是否需要密码。扫描件还需检查页面清晰度和方向，并请管理员确认 OCR
                  服务可用。
                </p>
              )}
              <p>
                如果修正了文件，请上传新版。若文件正常，或服务已恢复，可直接重试当前版本，无需重复上传。
              </p>
              <p className="muted">若仍失败，请将上述原因、文件名和版本号提供给管理员。</p>
            </>
          ) : (
            <p>请联系知识库编辑者或管理员检查原件并重新处理。</p>
          )}
        </Modal>
      )}
      {newUpload && (
        <UploadDialog
          doc={newUpload.doc}
          close={() => setUpload(undefined)}
          submit={(files) => {
            control.add(kb.id, files, newUpload.doc?.id)
            setUpload(undefined)
            setTab('uploads')
          }}
        />
      )}
      <Modal
        className="library-dialog"
        title={'发布 ' + (publish?.title || '')}
        open={!!publish}
        onCancel={() => setPublish(undefined)}
        okText="确认发布"
        confirmLoading={saving}
        okButtonProps={{ disabled: !!to && !to.isAfter(from || undefined) }}
        onOk={() => publish && change(publish, 'publish')}
      >
        <p>发布时间按浏览器本地时区填写。留空时立即生效，持续到后续版本替换或手动撤回。</p>
        <Space direction="vertical" style={{ width: '100%' }}>
          <DatePicker showTime placeholder="开始时间，默认立即" value={from} onChange={setFrom} />
          <DatePicker showTime placeholder="结束时间，默认不限" value={to} onChange={setTo} />
          {to && !to.isAfter(from || undefined) && (
            <Alert type="warning" message="结束时间须晚于开始时间" />
          )}
        </Space>
      </Modal>
      {review && (
        <Review
          doc={review}
          close={() => {
            setReview(undefined)
            load()
          }}
        />
      )}
    </>
  )
}

function UploadDialog({
  doc,
  close,
  submit,
}: {
  doc?: Doc
  close: () => void
  submit: (files: File[]) => void
}) {
  const [files, setFiles] = useState<File[]>([])
  return (
    <Modal
      className="library-dialog"
      open
      title={doc ? '更新「' + doc.title + '」' : '上传文档'}
      onCancel={close}
      onOk={() => submit(files)}
      okText="开始上传"
      okButtonProps={{ disabled: !files.length }}
    >
      <Upload.Dragger
        multiple={!doc}
        accept=".pdf,.docx,.md,.txt,.xlsx"
        maxCount={doc ? 1 : undefined}
        beforeUpload={() => false}
        onChange={(info) =>
          setFiles(info.fileList.flatMap((f) => (f.originFileObj ? [f.originFileObj] : [])))
        }
      >
        <p className="ant-upload-drag-icon">
          <InboxOutlined />
        </p>
        <p>拖入文件，或点击选择</p>
        <p className="muted">支持 PDF、DOCX、Markdown、TXT 和 XLSX</p>
      </Upload.Dragger>
      <p className="muted">文件按分片上传，重复选择相同文件可恢复进度。入库后由管理员发布。</p>
    </Modal>
  )
}
function Review({ doc, close }: { doc: Doc; close: () => void }) {
  const { message } = App.useApp()
  const [sheets, set] = useState<Sheet[]>(),
    [pending, save] = useState(false),
    [error, setError] = useState('')
  const path = 'versions/' + doc.version_id + '/review'
  useEffect(() => {
    api<Sheet[]>(path)
      .then(set)
      .catch((e) => setError(messageOf(e)))
  }, [path])
  function patch(s: Sheet, f: Fact, change: Partial<Fact>) {
    set((prev) =>
      prev?.map((t) =>
        t.id === s.id
          ? { ...t, facts: t.facts.map((r) => (r.id === f.id ? { ...r, ...change } : r)) }
          : t,
      ),
    )
  }
  async function approve(s: Sheet) {
    const bad = s.facts.find(
      (f) => !f.metric.trim() || !String(f.value ?? '').trim() || !Number.isFinite(Number(f.value)),
    )
    if (bad) {
      setError(bad.cell_addr + ' 需要填写指标和有效数值')
      return
    }
    save(true)
    setError('')
    try {
      await api(path + '/' + s.id, 'PUT', { approved: true, facts: s.facts })
      message.success('已确认表格')
      if (sheets?.every((t) => t.id === s.id || t.approved)) close()
      else set((prev) => prev?.map((t) => (t.id === s.id ? { ...t, approved: true } : t)))
    } catch (e) {
      setError(messageOf(e))
    } finally {
      save(false)
    }
  }
  return (
    <Drawer
      title={'表格复核 · ' + doc.title}
      width="min(1120px, 100vw)"
      open
      onClose={close}
      extra={
        <Button
          onClick={() =>
            download(doc.version_id, doc.title).catch((e) => message.error(messageOf(e)))
          }
        >
          下载原件核对
        </Button>
      }
    >
      {error && <Alert type="error" message={error} />}
      {!sheets && !error && <Spin />}
      {sheets?.length === 0 && <Empty description="未找到可复核的表格" />}
      <Tabs
        items={sheets?.map((s) => ({
          key: s.id,
          label: s.sheet_name + ' ' + s.range_addr + (s.approved ? ' · 已确认' : ''),
          children: (
            <>
              {s.issue && <Alert type="warning" message={s.issue} showIcon />}
              <p className="muted">表头 · {s.headers.join(' / ')}</p>
              <Table
                rowKey="id"
                size="small"
                dataSource={s.facts}
                expandable={{
                  expandedRowRender: (f) => (
                    <div>
                      原始值 · {f.raw_value ?? '无'}{' '}
                      {f.formula && (
                        <div>
                          公式 · <code>{f.formula}</code>
                        </div>
                      )}
                    </div>
                  ),
                }}
                scroll={{ x: 960 }}
                pagination={{ pageSize: 12, showSizeChanger: false }}
                columns={[
                  { title: '位置', dataIndex: 'cell_addr', width: 80 },
                  ...(
                    [
                      ['metric', '指标'],
                      ['region', '地区'],
                      ['sku', 'SKU'],
                      ['period', '期间'],
                      ['value', '数值'],
                      ['unit', '单位'],
                    ] as const
                  ).map(([key, title]) => ({
                    title,
                    width: key === 'period' ? 160 : 125,
                    render: (_: unknown, f: Fact) => (
                      <Input
                        aria-label={f.cell_addr + title}
                        disabled={s.approved || pending}
                        value={f[key] ?? ''}
                        onChange={(e) => patch(s, f, { [key]: e.target.value })}
                      />
                    ),
                  })),
                  {
                    title: '类型',
                    width: 110,
                    render: (_, f) => (
                      <Select
                        aria-label={f.cell_addr + '类型'}
                        value={f.role}
                        disabled={s.approved || pending}
                        onChange={(role) => patch(s, f, { role })}
                        options={[
                          { value: 'detail', label: '明细' },
                          { value: 'total', label: '合计' },
                        ]}
                      />
                    ),
                  },
                ]}
              />
              {!s.approved && (
                <Popconfirm
                  title="确认该表全部明细均已核对？"
                  description="全部表格确认后会继续入库。"
                  onConfirm={() => approve(s)}
                >
                  <Button type="primary" loading={pending}>
                    保存并确认本表
                  </Button>
                </Popconfirm>
              )}
            </>
          ),
        }))}
      />
    </Drawer>
  )
}
