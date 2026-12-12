import { useEffect, useState } from 'react'
import {
  Alert,
  App,
  Button,
  Checkbox,
  Drawer,
  Empty,
  Input,
  Modal,
  Pagination,
  Popconfirm,
  Radio,
  Select,
  Space,
  Spin,
  Tabs,
  Tag,
} from 'antd'
import {
  CommentOutlined,
  FileTextOutlined,
  PictureOutlined,
  PlayCircleOutlined,
  ExportOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  UploadOutlined,
} from '@ant-design/icons'
import { api, messageOf, request } from './api'
import GuideOperations from './GuideOperations'
import './guideAdmin.css'

type Product = { id: string; name: string; code: string; active: boolean }
type Version = { id: string; kb: string; title: string; version_no: number }
type Entry = {
  id: string
  candidate_id?: string | null
  title: string
  text: string
  active: boolean
  product_id: string | null
  version_id: string | null
  builtin: boolean
  source_ok: boolean
}
type Media = {
  id: string
  kind: 'image' | 'video'
  caption: string
  active: boolean
  product_id: string
  builtin: boolean
}
type Data = {
  code: string
  products: Product[]
  versions: Version[]
  excerpts: Entry[]
  media: Media[]
}
type Chunk = { id: string; text: string; locator: string }
type FormProps = {
  root: string
  data: Data
  close: () => void
  done: () => void
}
function productLabel(p: Product) {
  return p.code + ' · ' + p.name + (p.active ? '' : '（已下架）')
}
function versionLabel(v: Version) {
  return v.kb + ' / ' + v.title + ' · V' + v.version_no
}

function ProductSelect({
  products,
  value,
  set,
  optional = false,
}: {
  products: Product[]
  value: string
  set: (s: string) => void
  optional?: boolean
}) {
  return (
    <Select
      aria-label="关联商品"
      showSearch
      optionFilterProp="label"
      placeholder="搜索商品名称或货号"
      value={value || (optional ? '' : undefined)}
      onChange={set}
      options={[
        ...(optional ? [{ value: '', label: '全店通用' }] : []),
        ...products.map((p) => ({ value: p.id, label: productLabel(p) })),
      ]}
    />
  )
}

function Source({
  root,
  versions,
  choose,
}: {
  root: string
  versions: Version[]
  choose: (c?: Chunk) => void
}) {
  const [version, setVersion] = useState<string>(),
    [page, setPage] = useState(1),
    [chunks, setChunks] = useState<{ total: number; items: Chunk[] }>(),
    [error, setError] = useState(''),
    [selected, select] = useState('')
  useEffect(() => {
    if (!version) return
    const ctrl = new AbortController()
    setError('')
    setChunks(undefined)
    api<{ total: number; items: Chunk[] }>(
      root + '/versions/' + version + '/chunks?offset=' + (page - 1) * 10,
      'GET',
      undefined,
      ctrl.signal,
    )
      .then(setChunks)
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(messageOf(e))
      })
    return () => ctrl.abort()
  }, [root, version, page])
  return (
    <div className="ga-source">
      <p>
        仅显示本店已发布且当前有效的资料。经营报表库和 Excel
        文件不能对客发布。原版撤回或到期后，关联摘录会停止使用。
      </p>
      <Select
        showSearch
        aria-label="来源版本"
        optionFilterProp="label"
        value={version}
        placeholder="选择知识库文档版本"
        notFoundContent="暂无可用版本，请先在知识库发布非报表资料"
        options={versions.map((v) => ({ value: v.id, label: versionLabel(v) }))}
        onChange={(v) => {
          setVersion(v)
          setPage(1)
          setChunks(undefined)
          select('')
          choose()
        }}
      />
      {error ? (
        <Alert type="error" message={error} />
      ) : version && !chunks ? (
        <Spin />
      ) : (
        chunks && (
          <>
            <div className="ga-chunks" key={page}>
              {chunks.items.map((c) => (
                <button
                  type="button"
                  key={c.id}
                  aria-pressed={selected === c.id}
                  onClick={() => {
                    select(c.id)
                    choose(c)
                  }}
                >
                  <strong>
                    {selected === c.id ? '已选择 · ' : ''}
                    {c.locator || '原文片段'}
                  </strong>
                  <span>{c.text}</span>
                </button>
              ))}
              {!chunks.items.length && <Empty description="该版本没有可选文字" />}
            </div>
            <Pagination
              size="small"
              hideOnSinglePage
              current={page}
              pageSize={10}
              showSizeChanger={false}
              total={chunks.total}
              onChange={setPage}
            />
          </>
        )
      )}
    </div>
  )
}

function Editor({ root, data, close, done }: FormProps) {
  const [source, setSource] = useState(false),
    [chunk, setChunk] = useState<Chunk>(),
    [product, setProduct] = useState(''),
    [title, setTitle] = useState(''),
    [text, setText] = useState(''),
    [reviewed, review] = useState(false),
    [saving, save] = useState(false),
    [error, setError] = useState('')
  const choose = (c?: Chunk) => {
    setChunk(c)
    setText(c?.text || '')
    review(false)
  }
  async function publish() {
    save(true)
    setError('')
    try {
      await api(root + '/excerpts', 'POST', {
        title: title.trim(),
        text: text.trim(),
        product_id: product || null,
        chunk_id: source ? chunk?.id : null,
        reviewed,
      })
      done()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      save(false)
    }
  }
  return (
    <Drawer
      open
      title="新增对客知识"
      width={660}
      onClose={saving ? undefined : close}
      closable={!saving}
      footer={
        <div className="ga-actions">
          <Button disabled={saving} onClick={close}>
            取消
          </Button>
          <Button
            type="primary"
            loading={saving}
            disabled={
              !reviewed || !title.trim() || !text.trim() || text.length > 1800 || (source && !chunk)
            }
            onClick={publish}
          >
            审核并发布
          </Button>
        </div>
      }
    >
      <div className="ga-form">
        <Radio.Group
          disabled={saving}
          value={source}
          onChange={(e) => {
            setSource(e.target.value)
            choose()
          }}
          options={[
            { value: false, label: '手写问答' },
            { value: true, label: '从文档摘录' },
          ]}
        />
        {source && <Source root={root} versions={data.versions} choose={choose} />}
        {chunk && (
          <small>
            已选原文 · {chunk.locator}
            。请将下方内容整理为可以公开的答复。选择其他片段会替换正文。
          </small>
        )}
        <div>
          关联商品
          <ProductSelect
            products={data.products}
            optional
            value={product}
            set={(v) => {
              setProduct(v)
              review(false)
            }}
          />
        </div>
        <label>
          顾客可见标题
          <Input
            value={title}
            maxLength={80}
            placeholder="例如：轻行背包能淋雨吗？"
            onChange={(e) => {
              setTitle(e.target.value)
              review(false)
            }}
          />
        </label>
        <label>
          顾客可见内容
          <Input.TextArea
            rows={6}
            value={text}
            showCount
            status={text.length > 1800 ? 'error' : undefined}
            count={{ max: 1800 }}
            placeholder="写清适用商品、条件和例外。请删除内部标题、话术和敏感信息。"
            onChange={(e) => {
              setText(e.target.value)
              review(false)
            }}
          />
        </label>
        <Checkbox checked={reviewed} onChange={(e) => review(e.target.checked)}>
          已核对适用范围、标题和正文，确认可向顾客展示并用于云端客服回答，不含内部数据或个人信息。
        </Checkbox>
        <small>发布后需要修改时，请先停用旧内容，再新建并审核。</small>
        {error && <Alert type="error" message={error} />}
      </div>
    </Drawer>
  )
}

function Uploader({ root, data, close, done }: FormProps) {
  const [product, setProduct] = useState(''),
    [caption, setCaption] = useState(''),
    [file, setFile] = useState<File>(),
    [saving, save] = useState(false),
    [error, setError] = useState('')
  async function submit() {
    if (!file) return
    save(true)
    setError('')
    try {
      const body = new FormData()
      body.set('product_id', product)
      body.set('caption', caption.trim())
      body.set('file', file)
      await request(root + '/media', 'POST', body)
      done()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      save(false)
    }
  }
  return (
    <Modal
      open
      title="上传商品素材"
      onCancel={close}
      onOk={submit}
      okText="保存待审核素材"
      cancelText="取消"
      confirmLoading={saving}
      closable={!saving}
      maskClosable={!saving}
      cancelButtonProps={{ disabled: saving }}
      okButtonProps={{ disabled: !product || !file || !caption.trim() }}
    >
      <div className="ga-form">
        <div>
          关联商品
          <ProductSelect products={data.products} value={product} set={setProduct} />
        </div>
        <label>
          素材说明
          <Input.TextArea
            rows={3}
            maxLength={180}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="例如：远途 28L 背包的防雨罩和侧袋展示。客服会依据这段说明匹配素材。"
          />
        </label>
        <label>
          图片或视频
          <input
            type="file"
            accept=".jpg,.jpeg,.png,.webp,.mp4"
            onChange={(e) => {
              const f = e.target.files?.[0]
              const tooBig = !!f && f.size > 12 * 1024 * 1024
              setFile(tooBig ? undefined : f)
              setError(tooBig ? '文件过大，请选择 12 MiB 以内的素材。' : '')
            }}
          />
        </label>
        <small>
          支持 JPG、PNG、WebP 静态图片（最多 1200 万像素）和 H.264 MP4 视频，每份不超过 12
          MiB。请只使用有权公开的素材，并先移除视频中的个人信息。保存后可预览，再手动发布。
        </small>
        {error && <Alert type="error" message={error} />}
      </div>
    </Modal>
  )
}

function Preview({ root, item, close }: { root: string; item: Media; close: () => void }) {
  const [url, setUrl] = useState(''),
    [error, setError] = useState('')
  useEffect(() => {
    const ctrl = new AbortController()
    let object = ''
    request(root + '/media/' + item.id + '/preview', 'GET', undefined, ctrl.signal)
      .then((r) => r.blob())
      .then((blob) => {
        if (!ctrl.signal.aborted) {
          object = URL.createObjectURL(blob)
          setUrl(object)
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(messageOf(e))
      })
    return () => {
      ctrl.abort()
      if (object) URL.revokeObjectURL(object)
    }
  }, [root, item.id])
  return (
    <Modal open title="素材预览" width={720} footer={null} onCancel={close}>
      <p>{item.caption}</p>
      {error ? (
        <Alert type="error" message={error} />
      ) : !url ? (
        <Spin />
      ) : item.kind === 'image' ? (
        <img className="ga-preview" src={url} alt={item.caption} />
      ) : (
        <video
          className="ga-preview"
          controls
          playsInline
          src={url}
          onError={() => setError('浏览器无法播放该视频，请核对编码。')}
        />
      )}
    </Modal>
  )
}

export default function GuideAdmin({ shopId }: { shopId: string }) {
  const root = 'merchant/' + shopId + '/guide'
  const { message } = App.useApp()
  const [data, setData] = useState<Data>(),
    [error, setError] = useState(''),
    [rev, setRev] = useState(0),
    [tab, setTab] = useState('text'),
    [query, search] = useState(''),
    [page, setPage] = useState(1),
    [editing, edit] = useState(false),
    [preview, show] = useState<Media>(),
    [saving, save] = useState('')
  const media = tab === 'media'
  const reload = () => setRev((x) => x + 1)
  useEffect(() => {
    const ctrl = new AbortController()
    setError('')
    api<Data>(root, 'GET', undefined, ctrl.signal)
      .then(setData)
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(messageOf(e))
      })
    return () => ctrl.abort()
  }, [root, rev])
  if (!data)
    return (
      <section className="page">
        {error ? (
          <Alert type="error" message={error} action={<Button onClick={reload}>重试</Button>} />
        ) : (
          <Spin />
        )}
      </section>
    )
  const products = new Map(data.products.map((p) => [p.id, p]))
  const versions = new Map(data.versions.map((v) => [v.id, v]))
  const scope = (id: string | null) =>
    id ? (products.has(id) ? productLabel(products.get(id)!) : '商品已移除') : '全店通用'
  const rows: (Media | Entry)[] = media ? data.media : data.excerpts
  const filtered = rows.filter((r) =>
    [scope(r.product_id), 'title' in r ? r.title + ' ' + r.text : r.caption]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
  const current = Math.min(page, Math.max(1, Math.ceil(filtered.length / 10)))
  const reset = () => {
    search('')
    setPage(1)
  }
  async function toggle(r: Entry | Media) {
    save(r.id)
    try {
      await api(root + ('/' + ('title' in r ? 'excerpts' : 'media') + '/' + r.id), 'PATCH', {
        active: !r.active,
      })
      message.success(r.active ? '已停用' : '已发布')
      reload()
    } catch (e) {
      message.error(messageOf(e))
      reload()
    } finally {
      save('')
    }
  }
  const props = {
    root,
    data,
    close: () => edit(false),
    done: () => {
      edit(false)
      reset()
      reload()
      message.success(media ? '已保存，请预览并确认发布' : '对客知识已发布')
    },
  }
  return (
    <section className="page ga">
      <div className="page-head">
        <div>
          <h1>对客知识与素材</h1>
          <p>商城客服只引用审核过的内容。知识库中的内部文档不会自动公开。</p>
        </div>
        <Button
          href={
            data.code === 'main' ? '/chat' : '/shop/' + encodeURIComponent(data.code) + '#/guide'
          }
          target="_blank"
          rel="noopener noreferrer"
          icon={<ExportOutlined />}
        >
          体验客服
        </Button>
      </div>
      {error && <Alert type="error" message={error} />}
      <section className="panel">
        <Tabs
          activeKey={tab}
          onChange={(k) => {
            setTab(k)
            reset()
          }}
          items={[
            { key: 'text', label: '对客知识 · ' + data.excerpts.length },
            { key: 'media', label: '商品素材 · ' + data.media.length },
            { key: 'handoffs', label: '人工请求' },
            { key: 'runs', label: '运行轨迹' },
          ]}
        />
        {tab === 'runs' || tab === 'handoffs' ? (
          <GuideOperations key={root + tab} root={root} tab={tab} />
        ) : (
          <>
            <div className="ga-toolbar">
              <Input
                allowClear
                prefix={<SearchOutlined />}
                aria-label="搜索对客内容"
                placeholder="搜索商品、货号或内容"
                value={query}
                onChange={(e) => {
                  search(e.target.value)
                  setPage(1)
                }}
              />
              <Button icon={<ReloadOutlined />} onClick={reload}>
                刷新
              </Button>
              <Button
                type="primary"
                icon={media ? <UploadOutlined /> : <PlusOutlined />}
                onClick={() => edit(true)}
              >
                {media ? '上传素材' : '新增对客知识'}
              </Button>
            </div>
            {!filtered.length && (
              <Empty
                description={
                  query
                    ? '没有匹配的内容'
                    : media
                      ? '上传规格图或讲解视频，审核发布后可供客服展示。'
                      : '添加公开问答，或从已发布的资料中选择片段。'
                }
              />
            )}
            {filtered.slice((current - 1) * 10, current * 10).map((r) => {
              const text = 'title' in r
              const missing =
                text && !!r.version_id && (!r.source_ok || !versions.has(r.version_id))
              const offline = !!r.product_id && !products.get(r.product_id)?.active
              const title = text ? r.title : r.caption
              const type = text
                ? r.version_id
                  ? '文档摘录'
                  : '公开问答'
                : r.kind === 'image'
                  ? '图片'
                  : '视频'
              const origin = text && r.version_id && versions.get(r.version_id)
              const blocked = missing || offline
              const EntryIcon = text
                ? r.version_id
                  ? FileTextOutlined
                  : CommentOutlined
                : r.kind === 'image'
                  ? PictureOutlined
                  : PlayCircleOutlined
              return (
                <article key={r.id} className="ga-row">
                  <span className="ga-kind">
                    <EntryIcon aria-hidden />
                  </span>
                  <div className="ga-content">
                    <Space size={[0, 4]} wrap>
                      <Tag color={!r.active ? 'default' : blocked ? 'orange' : 'green'}>
                        {!r.active
                          ? '未公开'
                          : missing
                            ? '来源失效'
                            : offline
                              ? '随商品暂停'
                              : '已公开'}
                      </Tag>
                      <Tag>{type}</Tag>
                      {text && r.candidate_id && <Tag color="cyan">来自工单</Tag>}
                      {r.builtin && <Tag>内置示例</Tag>}
                    </Space>
                    <h3>{title}</h3>
                    {text && <div className="ga-text">{r.text}</div>}
                    <small>
                      {scope(r.product_id)}
                      {origin && '　·　内部来源 ' + versionLabel(origin)}
                      {missing && '　·　请重新审核有效的原文片段'}
                    </small>
                  </div>
                  <Space wrap>
                    {!text && <Button onClick={() => show(r)}>预览</Button>}
                    {text && r.candidate_id ? (
                      <Button href={'#/tickets?candidate=' + encodeURIComponent(r.candidate_id)}>
                        查看审核与版本
                      </Button>
                    ) : (
                      <Popconfirm
                        title={r.active ? '停用这条内容？' : '确认审核并公开？'}
                        description={
                          r.active
                            ? '客服将停止使用这条内容。已保存到顾客设备的副本无法收回。'
                            : '确认内容适合公开且不含敏感信息。顾客将能通过客服查看。'
                        }
                        okText={r.active ? '停用' : '确认发布'}
                        cancelText="取消"
                        onConfirm={() => toggle(r)}
                      >
                        <Button
                          danger={r.active}
                          loading={saving === r.id}
                          disabled={!!saving || (!r.active && !!blocked)}
                        >
                          {r.active ? '停用' : '发布'}
                        </Button>
                      </Popconfirm>
                    )}
                  </Space>
                </article>
              )
            })}
            <Pagination
              className="ga-pager"
              current={current}
              pageSize={10}
              total={filtered.length}
              onChange={setPage}
              showSizeChanger={false}
              hideOnSinglePage
            />
          </>
        )}
      </section>
      {editing && (media ? <Uploader {...props} /> : <Editor {...props} />)}
      {preview && <Preview root={root} item={preview} close={() => show(undefined)} />}
    </section>
  )
}
