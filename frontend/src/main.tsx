import { createRoot } from 'react-dom/client'
import { useEffect, useLayoutEffect, useState, useCallback, useRef, lazy, Suspense } from 'react'
import {
  Alert,
  App,
  Avatar,
  Badge,
  Button,
  ConfigProvider,
  theme,
  Descriptions,
  Drawer,
  Dropdown,
  Empty,
  Select,
  Tag,
  Tooltip,
} from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { Appearance, useDark } from './Appearance'
import {
  BookOutlined,
  AppstoreOutlined,
  TagsOutlined,
  ExperimentOutlined,
  CheckCircleOutlined,
  CloudServerOutlined,
  MenuFoldOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  ArrowUpOutlined,
  CommentOutlined,
  DownOutlined,
  CustomerServiceOutlined,
  SolutionOutlined,
  LogoutOutlined,
  ProfileOutlined,
  SearchOutlined,
  TeamOutlined,
  ReloadOutlined,
  ShopOutlined,
} from '@ant-design/icons'
import 'antd/dist/reset.css'
import 'dayjs/locale/zh-cn'
import dayjs from 'dayjs'
import {
  api,
  token,
  saveToken,
  messageOf,
  publicAsset,
  roleNames,
  type KB,
  type Status,
  type User,
} from './api'
import { useUploads } from './uploads'
import Access from './Access'
import { Loading } from './Loading'
import { PageBoundary, SkipToContent } from './PageBoundary'
import {
  navigate,
  useAddress,
  workspaceHome,
  workspacePages,
  workspaceRoute,
  useWorkspaceKB,
  rememberWorkspaceKB,
} from './navigation'
import { storefrontPath } from './site'
import './style.css'
import './workspaceShell.css'

dayjs.locale('zh-cn')
const Chat = lazy(() => import('./Chat'))
const Library = lazy(() => import('./Library'))
const Search = lazy(() => import('./Search'))
const Accounts = lazy(() => import('./People').then((m) => ({ default: m.Accounts })))
const Overview = lazy(() => import('./Overview'))
const Merchant = lazy(() => import('./Merchant'))
const GuideAdmin = lazy(() => import('./GuideAdmin'))
const TicketAdmin = lazy(() => import('./TicketAdmin'))
const EvalAdmin = lazy(() => import('./EvalAdmin'))
const mark = publicAsset('mark.svg')
const routeIcons = {
  '/overview': <AppstoreOutlined />,
  '/chat': <CommentOutlined />,
  '/library': <BookOutlined />,
  '/search': <SearchOutlined />,
  '/products': <TagsOutlined />,
  '/orders': <ProfileOutlined />,
  '/guide': <CustomerServiceOutlined />,
  '/tickets': <SolutionOutlined />,
  '/eval': <ExperimentOutlined />,
  '/users': <TeamOutlined />,
}

function Health({ state, reload }: { state?: Status; reload: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Tooltip title="查看服务配置">
        <Button
          type="text"
          className="health"
          aria-label="查看服务配置"
          onClick={() => {
            setOpen(true)
            reload()
          }}
        >
          <CloudServerOutlined className="health-icon" />
          <Badge status={!state ? 'default' : state.llm ? 'success' : 'warning'} />
          <span className="health-caption">
            {!state ? '服务配置' : state.llm ? '模型已配置' : '检索模式'}
          </span>
        </Button>
      </Tooltip>
      <Drawer
        open={open}
        title="服务配置"
        width={440}
        onClose={() => setOpen(false)}
        extra={
          <Button icon={<ReloadOutlined />} onClick={reload}>
            刷新
          </Button>
        }
      >
        {state ? (
          <>
            <h3>模型接入</h3>
            {state.llm_model && <p>当前问答模型　{state.llm_model}</p>}
            <Descriptions
              column={1}
              bordered
              size="small"
              items={(
                [
                  ['llm', '问答生成'],
                  ['embedding', '文本向量化'],
                  ['rerank', '候选重排'],
                ] as const
              ).map(([key, label]) => ({
                key,
                label,
                children: state[key] ? (
                  <Tag color="green" icon={<CheckCircleOutlined />}>
                    已配置
                  </Tag>
                ) : (
                  <Tag>未配置</Tag>
                ),
              }))}
            />
            <p className="muted">
              配置状态不代表实时可用性。生成模型不可用时，系统展示检索原文或报表结果。
            </p>
            <h3>基础服务</h3>
            <Descriptions
              column={1}
              bordered
              size="small"
              items={[
                { label: '检索引擎', children: state.search },
                { label: '文件存储', children: state.storage },
                { label: '任务队列', children: state.queue },
              ]}
            />
          </>
        ) : (
          <Empty description="无法读取服务配置" />
        )}
      </Drawer>
    </>
  )
}

function Workspace({ user, logout }: { user: User; logout: () => void }) {
  const { message } = App.useApp()
  const accountMenu = {
    items: [
      {
        key: 'role',
        disabled: true,
        label: user.is_admin ? '工作空间管理员' : '工作空间成员',
      },
      {
        key: 'logout',
        icon: <LogoutOutlined />,
        label: '退出登录',
        onClick: logout,
      },
    ],
  }
  const [kbs, setKbs] = useState<KB[]>([]),
    [loaded, setLoaded] = useState(false),
    [loadError, setLoadError] = useState('')
  const [status, setStatus] = useState<Status>()
  const { hash } = useAddress()
  const { page, query: requestedQuery, forbidden, missing } = workspaceRoute(hash, user.is_admin)
  const home = workspaceHome(user.is_admin)
  const homeHash = '#' + home.path
  const saved = useWorkspaceKB(user.id)
  // Commit a newly created KB together with the refreshed list before persisting its ID.
  const [nextKB, setNextKB] = useState('')
  const selected = nextKB || saved
  const kb = kbs.find((k) => k.id === selected) || kbs[0]
  const stale = !!selected && !!kb && selected !== kb.id
  const query = stale ? '' : requestedQuery
  const listRequest = useRef<AbortController>()
  const [uploads, control] = useUploads()
  const refresh = useCallback(
    async (id?: string) => {
      listRequest.current?.abort()
      const request = new AbortController()
      listRequest.current = request
      const from = location.href
      setLoadError('')
      try {
        const rows = await api<KB[]>('kbs', 'GET', undefined, request.signal)
        if (request.signal.aborted) return
        setKbs(rows)
        if (id && from === location.href && rows.some((k) => k.id === id)) {
          setNextKB(id)
        }
        setLoaded(true)
      } catch (e) {
        if (request.signal.aborted) return
        setLoadError(messageOf(e))
        message.error(messageOf(e))
      }
    },
    [message],
  )
  const health = useCallback(() => {
    api<Status>('status')
      .then(setStatus)
      .catch((e) => message.error(messageOf(e)))
  }, [message])
  useEffect(() => {
    refresh()
    health()
    return () => listRequest.current?.abort()
  }, [refresh, health])
  useEffect(() => {
    if (forbidden) message.warning('当前账号无权访问该页面，已返回智能问答。')
    if (forbidden || !hash || hash === '#/' || hash === '#/register') navigate(homeHash, true)
  }, [forbidden, hash, homeHash, message])
  // Preserve each entry's scope across Back/Forward without changing deep-link formats.
  // If membership changed, drop filters and detail IDs before showing a different shop.
  useLayoutEffect(() => {
    if (!kb) return
    const reset = stale && requestedQuery && !missing ? '#' + page.path : undefined
    rememberWorkspaceKB(user.id, kb.id, reset)
    if (nextKB) setNextKB('')
  }, [hash, kb, user.id, stale, requestedQuery, missing, page.path, nextKB])
  const storeLink = storefrontPath(kb?.shop_code)
  const routes = workspacePages.filter((r) => user.is_admin || r.scope === 'kb')
  const trading = page.scope === 'shop'
  const loading = (
    <Loading
      variant={page.path === '/chat' ? 'chat' : 'table'}
      label={'正在加载' + page.name + '…'}
    />
  )
  const scopeOptions = trading
    ? Array.from(new Set(kbs.map((k) => k.shop_id))).map((id) => ({
        value: id,
        label: kbs.find((k) => k.shop_id === id)!.shop_name,
      }))
    : kbs.map((k) => ({ value: k.id, label: k.shop_name + ' / ' + k.name }))
  const changeScope = (id: string) => {
    const next = kbs.find((k) => (trading ? k.shop_id : k.id) === id)
    if (!next || kb?.id === next.id) return
    listRequest.current?.abort()
    rememberWorkspaceKB(user.id, next.id, query && !missing ? '#' + page.path : undefined)
    if (window.scrollY) window.scrollTo(0, 0)
  }
  const running = uploads.filter((u) =>
    ['uploading', 'queued', 'hashing', 'merging'].includes(u.state),
  ).length
  const done = uploads.filter((u) => u.state === 'done').length
  const create = () => {
    location.hash = '/library'
  }

  const [compact, setCompact] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => {
    if (!menuOpen) return
    const desktop = window.matchMedia('(min-width: 901px)')
    const dismiss = () => {
      if (desktop.matches) setMenuOpen(false)
    }
    desktop.addEventListener('change', dismiss)
    return () => desktop.removeEventListener('change', dismiss)
  }, [menuOpen])
  useEffect(() => {
    document.title = (missing ? '页面未找到' : page.name) + ' · 商知'
    setMenuOpen(false)
    if (window.scrollY) window.scrollTo(0, 0)
  }, [page.name, missing])
  const toggle = compact ? '展开侧栏' : '收起侧栏'
  const navigation = (collapsed: boolean) => (
    <nav className="admin-nav" aria-label="工作台导航">
      <a
        className="desk-brand"
        href={homeHash}
        aria-label="商知工作台"
        onClick={() => setMenuOpen(false)}
      >
        <img src={mark} alt="" />
        {!collapsed && (
          <>
            <strong>商知</strong>
            <span>商家工作台</span>
          </>
        )}
      </a>
      <div className="nav-groups">
        {Array.from(new Set(routes.map((r) => r.group))).map((label) => {
          const links = routes.filter((r) => r.group === label)
          return (
            <div key={label} className="nav-group" role="group" aria-label={label}>
              {!collapsed && <div className="nav-label">{label}</div>}
              {links.map((r) => (
                <Tooltip key={r.path} placement="right" title={collapsed ? r.name : null}>
                  <a
                    href={'#' + r.path}
                    aria-label={r.name}
                    aria-current={!missing && page.path === r.path ? 'page' : undefined}
                    onClick={() => setMenuOpen(false)}
                  >
                    {routeIcons[r.path]}
                    {!collapsed && <span>{r.name}</span>}
                  </a>
                </Tooltip>
              ))}
            </div>
          )
        })}
      </div>
      <div className="nav-end">
        {storeLink && (
          <a href={storeLink} aria-label="前往商城" title={`前往${kb?.shop_name}`}>
            <ShopOutlined />
            {!collapsed && (
              <>
                前往商城
                <ArrowUpOutlined rotate={45} />
              </>
            )}
          </a>
        )}
        <button
          type="button"
          aria-label={toggle}
          title={toggle}
          onClick={() => setCompact(!compact)}
        >
          {compact ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
          {!collapsed && toggle}
        </button>
      </div>
    </nav>
  )
  return (
    <div className={compact ? 'shell compact' : 'shell'}>
      <SkipToContent />
      <aside className="desk-side">{navigation(compact)}</aside>
      <Drawer
        width={268}
        open={menuOpen}
        destroyOnHidden
        afterOpenChange={(open) => {
          if (open)
            document
              .querySelector<HTMLElement>('.mobile-desk-nav .nav-group [aria-current="page"]')
              ?.focus()
        }}
        rootClassName="mobile-desk-nav"
        placement="left"
        onClose={() => setMenuOpen(false)}
        title="工作台导航"
        styles={{ body: { padding: 0 }, header: { minHeight: 52, padding: '8px 16px' } }}
      >
        {navigation(false)}
      </Drawer>
      <div className="workspace-content">
        <header className="desktop-bar">
          <Button
            aria-label="打开导航"
            aria-expanded={menuOpen}
            className="desk-menu"
            type="text"
            icon={<MenuOutlined />}
            onClick={() => setMenuOpen(true)}
          />
          {page.scope === 'workspace' ? (
            <div className="scope desk-workspace">
              <TeamOutlined />
              工作空间
            </div>
          ) : (
            <div className="scope">
              {trading ? <ShopOutlined /> : <BookOutlined />}
              <Select
                aria-label={trading ? '当前店铺' : '当前知识库'}
                variant="borderless"
                showSearch
                loading={!loaded && !loadError}
                popupMatchSelectWidth={false}
                classNames={{ popup: { root: 'desk-scope-list' } }}
                optionFilterProp="label"
                value={trading ? kb?.shop_id : kb?.id}
                onChange={changeScope}
                placeholder={trading ? '选择店铺' : '选择知识库'}
                options={scopeOptions}
                notFoundContent={trading ? '暂无可访问的店铺' : '暂无可访问的知识库'}
              />
              {kb && !trading && (
                <Tag bordered={false} className="scope-role">
                  {roleNames[kb.role]}
                </Tag>
              )}
            </div>
          )}
          <div className="desk-actions">
            {running > 0 && (
              <Button
                className="upload-activity"
                aria-label={`上传中 ${running}`}
                type="text"
                onClick={create}
              >
                <span>上传中</span> {running}
              </Button>
            )}
            <Health state={status} reload={health} />
            <Appearance />
            <Dropdown key="me" trigger={['click']} menu={accountMenu}>
              <Button type="text" className="account" aria-label={'账户 ' + user.username}>
                <Avatar size={28}>{user.username[0].toUpperCase()}</Avatar>
                <span>{user.username}</span>
                <DownOutlined />
              </Button>
            </Dropdown>
          </div>
        </header>
        <main className="workspace-view" data-content tabIndex={-1}>
          <PageBoundary route={hash + ':' + (kb?.id || '')} home={homeHash}>
            <Suspense fallback={loading}>
              {missing ? (
                <Empty className="no-kb" description="没有找到这个工作台页面">
                  <Button type="primary" href={homeHash}>
                    返回{home.name}
                  </Button>
                </Empty>
              ) : !loaded ? (
                <div className="loading">
                  {loadError ? (
                    <Alert
                      type="error"
                      showIcon
                      message="暂时无法加载知识库"
                      description={loadError}
                      action={<Button onClick={() => refresh()}>重试</Button>}
                    />
                  ) : (
                    <Loading variant="page" label="正在加载知识库…" />
                  )}
                </div>
              ) : page.path === '/users' ? (
                <Accounts />
              ) : page.path === '/library' ? (
                <Library {...{ kb, kbs, user, refresh, uploads, control, done }} />
              ) : !kb ? (
                <Empty
                  className="no-kb"
                  description={
                    trading
                      ? '当前没有可管理的店铺。'
                      : user.is_admin
                        ? '先创建知识库并发布文档，再来提问。'
                        : '暂无可访问的知识库，请联系管理员授权。'
                  }
                >
                  {user.is_admin && (
                    <Button type="primary" onClick={create}>
                      管理知识库
                    </Button>
                  )}
                </Empty>
              ) : page.path === '/overview' && user.is_admin ? (
                <Overview key={kb.shop_id} shopId={kb.shop_id} query={query} />
              ) : page.path === '/eval' && user.is_admin ? (
                <EvalAdmin key={kb.shop_id + query} shopId={kb.shop_id} query={query} />
              ) : page.path === '/tickets' && user.is_admin ? (
                <TicketAdmin key={kb.shop_id + query} shopId={kb.shop_id} query={query} />
              ) : page.path === '/guide' && user.is_admin ? (
                <GuideAdmin key={kb.shop_id} shopId={kb.shop_id} />
              ) : trading && user.is_admin ? (
                <Merchant
                  key={kb.shop_id + page.path}
                  shopId={kb.shop_id}
                  query={query}
                  userId={user.id}
                  orders={page.path === '/orders'}
                />
              ) : page.path === '/search' ? (
                <Search key={kb.id} kb={kb} />
              ) : (
                <Chat
                  key={kb.id}
                  kb={kb}
                  status={status}
                  canTrace={user.is_admin && !!kb.shop_id}
                />
              )}
            </Suspense>
          </PageBoundary>
        </main>
      </div>
    </div>
  )
}

function Root() {
  const [user, setUser] = useState<User>(),
    [loading, setLoading] = useState(true),
    [reason, setReason] = useState('')
  const [restoreError, setRestoreError] = useState('')
  const [attempt, retry] = useState(0)
  const leave = useCallback((reason = '') => {
    saveToken()
    setUser(undefined)
    setLoading(false)
    setRestoreError('')
    setReason(reason)
  }, [])
  useEffect(() => {
    const expire = () => leave('登录已过期，请重新登录')
    window.addEventListener('auth-expired', expire)
    return () => window.removeEventListener('auth-expired', expire)
  }, [leave])
  useEffect(() => {
    const saved = token()
    if (!saved) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    const active = () => !controller.signal.aborted && saved === token()
    api<User>('me', 'GET', undefined, controller.signal)
      .then((u) => {
        if (active()) setUser(u)
      })
      .catch((e) => {
        if (active()) setRestoreError(messageOf(e))
      })
      .finally(() => {
        if (active()) setLoading(false)
      })
    return () => controller.abort()
  }, [attempt])
  return loading ? (
    <Loading variant="form" label="正在恢复工作台会话…" />
  ) : restoreError ? (
    <section className="route-failure" role="alert">
      <strong>暂时无法确认登录状态</strong>
      <p>{restoreError}</p>
      <button
        type="button"
        onClick={() => {
          setRestoreError('')
          setLoading(true)
          retry((x) => x + 1)
        }}
      >
        重试
      </button>
      <Button type="link" onClick={() => leave()}>
        重新登录
      </Button>
    </section>
  ) : user ? (
    <Workspace user={user} logout={() => leave()} />
  ) : (
    <Access enter={setUser} reason={reason} />
  )
}
function WorkspaceTheme() {
  const night = useDark()
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: night ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: night ? '#4ac3b6' : '#087979',
          colorPrimaryHover: night ? '#71d4ca' : '#006968',
          colorLink: night ? '#7adbd2' : '#006d72',
          colorLinkHover: night ? '#b0eee9' : '#004f53',
          colorInfo: night ? '#6bbcdf' : '#19769a',
          colorText: night ? '#e5eff4' : '#192f40',
          colorTextPlaceholder: night ? '#94abba' : '#677f8e',
          colorTextSecondary: night ? '#a0b7c6' : '#566d7c',
          colorBgLayout: night ? '#101a23' : '#eff5f8',
          colorBgContainer: night ? '#19242f' : '#ffffff',
          colorBgElevated: night ? '#202f3c' : '#ffffff',
          colorBorder: night ? '#344858' : '#d4e1e7',
          colorBorderSecondary: night ? '#314453' : '#e5edf1',
          controlHeight: 38,
          controlHeightLG: 46,
          controlHeightSM: 30,
          borderRadius: 12,
          borderRadiusLG: 16,
          borderRadiusSM: 8,
          fontSize: 14,
          fontFamily: '"Noto Sans SC Variable","Noto Sans SC","Source Han Sans SC",sans-serif',
          fontFamilyCode: '"Noto Sans SC Variable","Noto Sans SC","Source Han Sans SC",sans-serif',
        },
        components: {
          Button: {
            primaryShadow: '0 3px 8px #0c616516',
            defaultShadow: 'none',
            fontWeight: 500,
            primaryColor: night ? '#082d30' : '#fff',
          },
          Card: { paddingLG: 24 },
          Table: {
            headerBg: night ? '#243542' : '#eff5f7',
            headerSplitColor: 'transparent',
            cellPaddingBlock: 16,
            rowHoverBg: night ? '#203844' : '#f2f9f8',
          },
          Tabs: { horizontalItemGutter: 28, titleFontSize: 15 },
          Modal: { borderRadiusLG: 24 },
        },
      }}
    >
      <App>
        <Root />
      </App>
    </ConfigProvider>
  )
}
createRoot(document.getElementById('root')!).render(<WorkspaceTheme />)
