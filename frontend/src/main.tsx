import { createRoot } from 'react-dom/client'
import { useEffect, useState, useCallback, lazy, Suspense } from 'react'
import {
  Alert,
  App,
  Avatar,
  Badge,
  Button,
  ConfigProvider,
  Descriptions,
  Drawer,
  Dropdown,
  Empty,
  Select,
  Spin,
  Tag,
  Tooltip,
} from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { ProLayout } from '@ant-design/pro-layout'
import {
  BookOutlined,
  ExperimentOutlined,
  CheckCircleOutlined,
  CloudServerOutlined,
  CommentOutlined,
  DownOutlined,
  CustomerServiceOutlined,
  SolutionOutlined,
  LogoutOutlined,
  ProfileOutlined,
  SearchOutlined,
  TeamOutlined,
  UserOutlined,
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
import './style.css'

dayjs.locale('zh-cn')
const Chat = lazy(() => import('./Chat'))
const Library = lazy(() => import('./Library'))
const Search = lazy(() => import('./Search'))
const Accounts = lazy(() => import('./People').then((m) => ({ default: m.Accounts })))
const Merchant = lazy(() => import('./Merchant'))
const GuideAdmin = lazy(() => import('./GuideAdmin'))
const TicketAdmin = lazy(() => import('./TicketAdmin'))
const EvalAdmin = lazy(() => import('./EvalAdmin'))
const mark = publicAsset('mark.svg')
const busy = (
  <div className="loading">
    <Spin size="large" />
  </div>
)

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
          <Badge status={!state ? 'default' : state.llm ? 'success' : 'warning'} />
          <span>{!state ? '服务配置' : state.llm ? '模型已配置' : '检索模式'}</span>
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
    [kbId, setKbId] = useState(''),
    [loaded, setLoaded] = useState(false),
    [loadError, setLoadError] = useState('')
  const [status, setStatus] = useState<Status>()
  const [path, setPath] = useState(location.hash.slice(1) || '/chat')
  const [uploads, control] = useUploads()
  const [rev, setRev] = useState(0)
  const refresh = useCallback(
    async (id?: string) => {
      setLoadError('')
      try {
        const rows = await api<KB[]>('kbs')
        setKbs(rows)
        setKbId((prev) => rows.find((k) => k.id === (id || prev))?.id || rows[0]?.id || '')
        setLoaded(true)
      } catch (e) {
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
  }, [refresh, health])
  useEffect(() => {
    const change = () => setPath(location.hash.slice(1) || '/chat')
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  const kb = kbs.find((k) => k.id === kbId)
  const routes = [
    { path: '/chat', name: '智能问答', icon: <CommentOutlined /> },
    { path: '/library', name: '知识库管理', icon: <BookOutlined /> },
    { path: '/search', name: '检索测试', icon: <SearchOutlined /> },
    ...(user.is_admin
      ? [
          { path: '/products', name: '商品与库存', icon: <ShopOutlined /> },
          { path: '/orders', name: '订单管理', icon: <ProfileOutlined /> },
          {
            path: '/guide',
            name: '对客知识与素材',
            icon: <CustomerServiceOutlined />,
          },
          {
            path: '/tickets',
            name: '工单与知识改进',
            icon: <SolutionOutlined />,
          },
          { path: '/eval', name: '评测与调试', icon: <ExperimentOutlined /> },
        ]
      : []),
    ...(user.is_admin ? [{ path: '/users', name: '账户管理', icon: <TeamOutlined /> }] : []),
  ]
  const [route, query = ''] = path.split('?')
  const page = routes.find((r) => r.path === route) || routes[0]
  const trading = ['/products', '/orders', '/guide', '/tickets', '/eval'].includes(page.path)
  const scopeOptions = trading
    ? Array.from(new Set(kbs.map((k) => k.shop_id))).map((id) => ({
        value: id,
        label: kbs.find((k) => k.shop_id === id)!.shop_name,
      }))
    : kbs.map((k) => ({ value: k.id, label: k.shop_name + ' / ' + k.name }))
  const changeScope = (id: string) => {
    setKbId(trading ? kbs.find((k) => k.shop_id === id)?.id || '' : id)
    setRev((x) => x + 1)
  }
  const running = uploads.filter((u) =>
    ['uploading', 'queued', 'hashing', 'merging'].includes(u.state),
  ).length
  const done = uploads.filter((u) => u.state === 'done').length
  const create = () => {
    location.hash = '/library'
  }
  return (
    <ProLayout
      className="shell"
      title="商知"
      logo={<img src={mark} alt="" />}
      layout="side"
      navTheme="light"
      fixedHeader
      fixSiderbar
      siderWidth={216}
      location={{ pathname: page.path }}
      route={{ path: '/', routes }}
      menu={{ locale: false }}
      menuItemRender={(item, dom, menu) => (
        <a href={'#' + item.path} onClick={menu.isMobile ? item.onClick : undefined}>
          {dom}
        </a>
      )}
      onMenuHeaderClick={() => {
        location.hash = '/chat'
      }}
      pageTitleRender={() => page.name + ' · 商知'}
      contentStyle={{ padding: 0, minHeight: 0 }}
      token={{
        sider: {
          colorMenuBackground: '#112a3a',
          colorTextMenu: '#c3d2da',
          colorTextMenuSelected: '#ffffff',
          colorBgMenuItemSelected: '#087d80',
          colorTextMenuTitle: '#ffffff',
          colorTextMenuActive: '#ffffff',
          colorBgMenuItemHover: '#213e4e',
        },
        header: {
          colorBgHeader: '#ffffff',
          colorTextRightActionsItem: '#365163',
        },
      }}
      menuFooterRender={(props) =>
        props?.collapsed ? null : (
          <div className="side-note">
            <CloudServerOutlined /> 商家工作台
          </div>
        )
      }
    >
      <div className="desktop-bar">
        <div className="scope">
          <ShopOutlined />
          <Select
            aria-label={trading ? '当前店铺' : '当前知识库'}
            variant="borderless"
            showSearch
            optionFilterProp="label"
            value={trading ? kb?.shop_id : kbId || undefined}
            onChange={changeScope}
            placeholder={trading ? '选择店铺' : '选择知识库'}
            options={scopeOptions}
            notFoundContent={trading ? '暂无可访问的店铺' : '暂无可访问的知识库'}
          />
          {kb && (
            <Tag bordered={false} className="scope-role">
              {roleNames[kb.role]}
            </Tag>
          )}
        </div>
        <div className="desk-actions">
          {[
            running > 0 ? (
              <Button key="tasks" type="text" onClick={create}>
                上传中 {running}
              </Button>
            ) : null,
            <Health key="health" state={status} reload={health} />,
            <Dropdown key="me" trigger={['click']} menu={accountMenu}>
              <Button type="text" className="account" aria-label={'账户 ' + user.username}>
                <Avatar size={28}>{user.username[0].toUpperCase()}</Avatar>
                <span>{user.username}</span>
                <DownOutlined />
              </Button>
            </Dropdown>,
          ]}
        </div>
      </div>
      <div className="mobile-scope">
        <Select
          aria-label={trading ? '切换店铺' : '切换知识库'}
          placeholder={trading ? '选择店铺' : '选择知识库'}
          value={trading ? kb?.shop_id : kbId || undefined}
          onChange={changeScope}
          options={scopeOptions}
        />
        <Health state={status} reload={health} />
        <Dropdown trigger={['click']} menu={accountMenu}>
          <Button aria-label="账号菜单" icon={<UserOutlined />} />
        </Dropdown>
      </div>
      <Suspense fallback={busy}>
        {!loaded ? (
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
              <Spin aria-label="正在加载知识库" />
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
              user.is_admin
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
            orders={page.path === '/orders'}
          />
        ) : page.path === '/search' ? (
          <Search key={kb.id} kb={kb} />
        ) : (
          <Chat key={kb.id + rev} kb={kb} status={status} />
        )}
      </Suspense>
    </ProLayout>
  )
}

function Root() {
  const [user, setUser] = useState<User>(),
    [loading, setLoading] = useState(true),
    [reason, setReason] = useState('')
  const leave = useCallback((reason = '') => {
    saveToken()
    setUser(undefined)
    setReason(reason)
  }, [])
  useEffect(() => {
    const expire = () => leave('登录已过期，请重新登录')
    window.addEventListener('auth-expired', expire)
    async function restore() {
      if (token()) {
        try {
          setUser(await api<User>('me'))
        } catch (e) {
          leave(messageOf(e))
        }
      }
      setLoading(false)
    }
    void restore()
    return () => window.removeEventListener('auth-expired', expire)
  }, [leave])
  return loading ? (
    busy
  ) : user ? (
    <Workspace user={user} logout={() => leave()} />
  ) : (
    <Access enter={setUser} reason={reason} />
  )
}
createRoot(document.getElementById('root')!).render(
  <ConfigProvider
    locale={zhCN}
    theme={{
      token: {
        colorPrimary: '#007c76',
        colorLink: '#00746e',
        colorInfo: '#0e7390',
        colorText: '#172f42',
        colorTextPlaceholder: '#718490',
        colorTextSecondary: '#526b7a',
        colorBgLayout: '#f5f8fa',
        colorBorder: '#d6e0e6',
        borderRadius: 9,
        fontSize: 15,
        fontFamily:
          'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif',
      },
      components: {
        Button: {
          primaryShadow: '0 2px 4px #004f4914',
          defaultShadow: 'none',
          fontWeight: 500,
        },
        Card: { paddingLG: 22 },
      },
    }}
  >
    <App>
      <Root />
    </App>
  </ConfigProvider>,
)
