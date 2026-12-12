import {
  lazy,
  Suspense,
  useLayoutEffect,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Appearance } from '../Appearance'
import { Catalog, SearchBox } from './Catalog'
import { rememberCatalog } from './catalogReturn'
import { navigate, useAddress } from '../navigation'
import { PageBoundary, SkipToContent } from '../PageBoundary'
import { Loading, type LoadingVariant } from '../Loading'
import { GuideLauncher } from './GuideLauncher'
import { Context, useStore } from './session'
import { authAddress, readStoreRoute, shopHome } from './customerRoutes'
import {
  browse,
  categories,
  client,
  errorText,
  storeCode,
  useData,
  type CartLine,
  type Selection,
  type Shop,
  type User,
} from './shop'
import { Brand, Dialog, Empty, Icon, State } from './ui'
import './store.css'

const Detail = lazy(() => import('./Detail').then((m) => ({ default: m.Detail })))
const Guide = lazy(() => import('./Guide'))
const Auth = lazy(() => import('./Customer').then((m) => ({ default: m.Auth })))
const Account = lazy(() => import('./Customer').then((m) => ({ default: m.Account })))
const Bag = lazy(() => import('./Purchase').then((m) => ({ default: m.Bag })))
const Checkout = lazy(() => import('./Purchase').then((m) => ({ default: m.Checkout })))
const Orders = lazy(() => import('./Orders').then((m) => ({ default: m.Orders })))
const OrderDetail = lazy(() => import('./Orders').then((m) => ({ default: m.OrderDetail })))
const Tickets = lazy(() => import('./Tickets').then((m) => ({ default: m.Tickets })))

function Header({ page, name }: { page: string; name: string }) {
  const { user, cart, api, openGuide, openLogin } = useStore()
  const [overlay, setOverlay] = useState<'menu' | 'search'>()
  const close = () => setOverlay(undefined)
  useEffect(() => {
    window.addEventListener('hashchange', close)
    return () => window.removeEventListener('hashchange', close)
  }, [])
  const count = cart.reduce((n, l) => n + l.quantity, 0)
  const nav = [
    ['首页', '#/', ''],
    ['全部装备', '#/browse', 'browse'],
    ['我的订单', '#/orders', 'orders'],
    ['客服工单', '#/tickets', 'tickets'],
  ]
  return (
    <>
      <header className="header craft-glass">
        <div className="nav-inner">
          <button
            className="icon mobile-menu"
            aria-label="打开导航"
            onClick={() => setOverlay('menu')}
          >
            <Icon name="menu" />
          </button>
          <Brand />
          <nav className="desktop-nav" aria-label="商城导航">
            {nav.map(([label, url, route]) => (
              <a
                href={url}
                key={url}
                aria-current={
                  page === route || (page === 'p' && route === 'browse') ? 'page' : undefined
                }
              >
                {label}
              </a>
            ))}
          </nav>
          <div className="nav-tools">
            <button
              className="icon guide-nav"
              aria-label="咨询智能客服"
              title="智能客服"
              onClick={openGuide}
            >
              <Icon name="support" />
            </button>
            <button
              className="icon"
              aria-label="搜索"
              title="搜索"
              onClick={() => setOverlay('search')}
            >
              <Icon name="search" />
            </button>
            <a
              className="icon"
              href={
                user
                  ? '#/account'
                  : authAddress(shopHome(location.pathname), 'login', location.hash)
              }
              onClick={(event) => {
                if (
                  !user &&
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey
                ) {
                  event.preventDefault()
                  openLogin()
                }
              }}
              aria-label={user ? '我的账户' : '顾客登录'}
              title={user ? user.username : '顾客登录'}
            >
              <Icon name="user" />
            </a>
            <a
              className="icon bag-icon"
              href="#/bag"
              aria-label={'购物车，' + count + ' 件'}
              title="购物车"
            >
              <Icon name="bag" />
              {count > 0 && <span>{count > 99 ? '99+' : count}</span>}
            </a>
            <a className="merchant" href="/admin">
              商家后台 <Icon name="external" size={15} />
            </a>
            <Appearance />
          </div>
        </div>
      </header>
      {api.code !== 'main' && <div className="shop-name">{name}</div>}
      {overlay && (
        <Dialog title={overlay === 'menu' ? '商城导航' : '搜索装备'} close={close}>
          {overlay === 'menu' ? (
            <nav className="mobile-links" onClick={close}>
              <Brand />
              {[
                ...nav.slice(0, 2),
                ...categories.map((c) => [c, browse(c)]),
                ['智能客服', '#/guide'],
                ['我的工单', '#/tickets'],
                ['我的订单', '#/orders'],
                ['商家后台', '/admin'],
              ].map(([label, url]) => (
                <a key={url} href={url}>
                  {label}
                  <Icon name="next" size={16} />
                </a>
              ))}
            </nav>
          ) : (
            <div className="search-panel">
              <h2>搜索装备</h2>
              <SearchBox close={close} />
              <div className="options">
                {categories.map((c) => (
                  <a key={c} href={browse(c)} onClick={close}>
                    {c}
                  </a>
                ))}
              </div>
            </div>
          )}
        </Dialog>
      )}
    </>
  )
}
function Footer() {
  return (
    <footer className="footer">
      <div className="wrap">
        <Brand />
        <small>演示商城 · 商品与交易均为模拟，不涉及真实支付或配送</small>
        <nav>
          <a href="#/guide">智能客服</a>
          <a href="#/orders">我的订单</a>
          <a href="/admin">
            商家后台 <Icon name="external" size={14} />
          </a>
        </nav>
      </div>
    </footer>
  )
}
export default function Store() {
  const address = useAddress()
  const code = storeCode(address.pathname)
  return <StoreView key={code} code={code} address={address} />
}

// Reset private state before rendering a different shop, even on history traversal.
function StoreView({ code, address }: { code: string; address: URL }) {
  const api = useMemo(() => client(code), [code])
  const {
    hash,
    auth,
    next,
    home: homeHref,
    canonical,
    title,
    page,
    id,
    gated,
    query,
  } = readStoreRoute(address)
  const [loginReason, setLoginReason] = useState('')
  const [guideOpen, setGuideOpen] = useState(false)
  const [orderQuestion, setOrderQuestion] = useState<string>()
  // The return path and private order context stay in this mounted storefront.
  const guideOrigin = useRef<string>()
  const restoreGuide = useRef(false)
  const [guideLoaded, setGuideLoaded] = useState(false)
  const args = new URLSearchParams(query)
  const home = !page
  const variant: LoadingVariant =
    auth || page === 'checkout'
      ? 'form'
      : page === 'guide'
        ? 'chat'
        : home || page === 'browse'
          ? 'catalog'
          : id
            ? 'detail'
            : 'table'
  const shop = useData<Shop>(api, '')
  const [user, setUser] = useState<User | null>(null),
    [checking, setChecking] = useState(!!api.token()),
    [sessionError, setSessionError] = useState('')
  const [cart, setCart] = useState<CartLine[]>([]),
    [cartError, setCartError] = useState(''),
    [loadingCart, setLoadingCart] = useState(false)
  const [busy, setBusy] = useState(false)
  const [commerceRevision, setCommerceRevision] = useState(0)
  const [toast, setToast] = useState<{ message: string; bag?: boolean }>()
  const sequence = useRef(0)
  const notify = useCallback((message: string, bag?: boolean) => setToast({ message, bag }), [])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(undefined), 4200)
    return () => clearTimeout(t)
  }, [toast])
  useLayoutEffect(() => {
    if (canonical) navigate(canonical, true)
  }, [canonical, address])
  useLayoutEffect(() => {
    if (page !== 'guide') {
      const resume = restoreGuide.current || guideOrigin.current === address.href
      setGuideOpen(resume && !auth)
      if (!resume || auth) setOrderQuestion(undefined)
      guideOrigin.current = undefined
      restoreGuide.current = false
    }
    if (auth || page === 'guide') setToast(undefined)
    if (!auth) setLoginReason('')
  }, [address, auth, page])
  const guideReady = useCallback(() => setGuideLoaded(true), [])
  useEffect(() => {
    document.title = (title ? title + ' · ' : '') + '星禾户外'
    document.documentElement.scrollTop = 0
  }, [page, id, title])
  const cartRequest = useRef<AbortController>()
  const userRequest = useRef<AbortController>()
  useEffect(
    () => () => {
      cartRequest.current?.abort()
      userRequest.current?.abort()
    },
    [],
  )
  const refresh = useCallback(() => {
    const seq = ++sequence.current
    cartRequest.current?.abort()
    if (!api.token()) {
      setCart([])
      setLoadingCart(false)
      return
    }
    setLoadingCart(true)
    setCartError('')
    cartRequest.current = new AbortController()
    api
      .request<CartLine[]>('/cart', 'GET', undefined, cartRequest.current.signal)
      .then(
        (rows) => {
          if (seq === sequence.current) setCart(rows)
        },
        (e) => {
          if (seq === sequence.current) setCartError(errorText(e))
        },
      )
      .finally(() => {
        if (seq === sequence.current) setLoadingCart(false)
      })
  }, [api])
  const check = useCallback(() => {
    const token = api.token()
    if (!token) return
    setChecking(true)
    setSessionError('')
    userRequest.current?.abort()
    const controller = new AbortController()
    userRequest.current = controller
    api
      .request<User>('/me', 'GET', undefined, controller.signal)
      .then(
        (u) => {
          if (!controller.signal.aborted && api.token() === token) setUser(u)
        },
        (e) => {
          if (!controller.signal.aborted && api.token() === token) setSessionError(errorText(e))
        },
      )
      .finally(() => {
        if (!controller.signal.aborted && api.token() === token) setChecking(false)
      })
  }, [api])
  const reset = useCallback(() => {
    setUser(null)
    setChecking(false)
    setSessionError('')
    setCartError('')
    refresh()
  }, [refresh])
  useEffect(() => {
    const expired = (event: Event) => {
      if (event instanceof CustomEvent && event.detail !== code) return
      reset()
      const current = readStoreRoute()
      setLoginReason('登录已过期，请重新登录')
      navigate(authAddress(current.home, 'login', current.auth ? current.next : current.hash), true)
    }
    window.addEventListener('xinghe-expired', expired)
    check()
    return () => window.removeEventListener('xinghe-expired', expired)
  }, [check, code, reset])
  useEffect(() => {
    if (user && !auth) refresh()
  }, [user, auth, refresh, page])
  useLayoutEffect(() => {
    // Wait for the saved session before redirecting. Replace the restricted entry
    // so Back returns to the last public page, not another login prompt.
    if (checking || sessionError) return
    if (gated && !user) navigate(authAddress(homeHref, 'login', hash), true)
    else if (auth && user) navigate(homeHref + (next === '#/' ? '' : next), true)
  }, [auth, gated, user, checking, sessionError, homeHref, hash, next])
  function signIn(u: User, t: string) {
    if (api.draft()?.owner !== u.id) api.setDraft(null)
    api.save(t)
    setUser(u)
    setChecking(false)
    setSessionError('')
  }
  function signOut() {
    api.save()
    reset()
    navigate(homeHref, true)
    notify('已退出顾客账号')
  }
  function openLogin(destination = hash) {
    const product = destination.match(/^#\/p\/([\w-]+)/)?.[1]
    if (product) rememberCatalog(product)
    navigate(authAddress(homeHref, 'login', destination))
  }
  async function change(variant: string, quantity: number) {
    if (busy) return
    if (!user) {
      openLogin()
      return
    }
    if (cartError) {
      refresh()
      throw new Error('正在重新同步购物车，请稍后再试。')
    }
    const seq = ++sequence.current
    setBusy(true)
    setLoadingCart(false)
    setCartError('')
    try {
      const result = await api.request<CartLine[]>('/cart/' + encodeURIComponent(variant), 'PUT', {
        quantity,
      })
      if (seq === sequence.current) setCart(result)
      else refresh()
    } finally {
      setBusy(false)
    }
  }
  function checkout(items: Selection[], fromCart: boolean) {
    if (!user) {
      openLogin()
      return
    }
    api.setDraft({ owner: user.id, items, from_cart: fromCart, request_key: crypto.randomUUID() })
    location.hash = '#/checkout'
  }
  function content() {
    if (!shop.data) return <State variant={variant} error={shop.error} retry={shop.reload} />
    if (checking || sessionError)
      return (
        <State variant={variant} label="正在确认登录状态…" error={sessionError} retry={check} />
      )
    if (page === 'guide') return null
    if (gated && !user) return null
    if (auth) {
      if (user) return null
      return (
        <Auth
          key={auth + next}
          register={auth === 'register'}
          next={next}
          reason={auth === 'login' ? loginReason : undefined}
          homeHref={homeHref}
          shopName={shop.data.name}
          switchMode={() =>
            navigate(authAddress(homeHref, auth === 'register' ? 'login' : 'register', next), true)
          }
        />
      )
    }
    if (home || page === 'browse')
      return <Catalog home={home} args={args} key={page + commerceRevision} />
    if (page === 'p' && id) return <Detail id={id} args={args} key={hash + commerceRevision} />
    if (page === 'account') return <Account />
    if (page === 'tickets') return <Tickets id={id} key={(user?.id || 'guest') + ':' + hash} />
    if (page === 'bag')
      return loadingCart || cartError ? (
        <State variant="table" error={cartError} retry={refresh} />
      ) : (
        <Bag />
      )
    if (page === 'checkout')
      return <Checkout shopName={shop.data.name} commerceRevision={commerceRevision} />
    if (page === 'orders')
      return id ? (
        <OrderDetail shopName={shop.data.name} id={id} key={id + commerceRevision} />
      ) : (
        <Orders shopName={shop.data.name} key={commerceRevision} />
      )
    return (
      <Empty title="没有找到这个页面">
        <a className="btn dark" href={homeHref}>
          返回商城首页
        </a>
      </Empty>
    )
  }
  const standalone = !!auth || (gated && !user)
  const showShop = page !== 'guide' && !standalone
  return (
    <Context.Provider
      value={{
        api,
        shop: shop.data,
        user,
        cart,
        busy: busy || loadingCart,
        refresh,
        refreshCommerce: () => {
          refresh()
          setCommerceRevision((x) => x + 1)
        },
        change,
        checkout,
        openLogin,
        signIn,
        signOut,
        notify,
        openGuide: () => {
          setOrderQuestion(undefined)
          setGuideOpen(true)
        },
        openOrderGuide: (order) => {
          setOrderQuestion('请帮我查询尾号 ' + order.id.slice(-8) + ' 的订单物流进度。')
          setGuideOpen(true)
        },
      }}
    >
      <div className={standalone ? 'xh customer-auth' : 'xh'}>
        {showShop && <SkipToContent />}
        {showShop && <Header page={page} name={shop.data?.name || ''} />}
        <main data-content tabIndex={-1}>
          <PageBoundary route={hash || page} home={homeHref}>
            <Suspense fallback={<Loading variant={variant} />}>{content()}</Suspense>
          </PageBoundary>
        </main>
        {showShop && <Footer />}
        {shop.data && !checking && !sessionError && !standalone && (
          <PageBoundary route={hash} home={homeHref}>
            {/* The launcher stays mounted so closing a native dialog can restore its focus. */}
            {page !== 'guide' && <GuideLauncher loading={guideOpen && !guideLoaded} />}
            <Suspense fallback={page === 'guide' ? <Loading variant="chat" /> : null}>
              {(guideLoaded || guideOpen || page === 'guide') && (
                <Guide
                  key={api.code + ':' + (user?.id || 'guest')}
                  onReady={guideReady}
                  full={page === 'guide'}
                  open={guideOpen}
                  orderQuestion={orderQuestion}
                  clearOrder={() => setOrderQuestion(undefined)}
                  expand={(target) => {
                    guideOrigin.current = location.href
                    navigate(target)
                  }}
                  minimize={(target) => {
                    restoreGuide.current = true
                    navigate(guideOrigin.current || homeHref + target, true)
                  }}
                  close={() => setGuideOpen(false)}
                  productId={
                    page === 'p'
                      ? id
                      : page === 'guide'
                        ? args.get('product') || undefined
                        : undefined
                  }
                  shopName={shop.data.name}
                />
              )}
            </Suspense>
          </PageBoundary>
        )}
        {toast && !standalone && (
          <div className="toast" role="status">
            {toast.message}
            {toast.bag && (
              <a href="#/bag" onClick={() => setToast(undefined)}>
                查看购物车 <Icon name="right" size={16} />
              </a>
            )}
            <button className="icon" aria-label="关闭提示" onClick={() => setToast(undefined)}>
              <Icon name="close" size={18} />
            </button>
          </div>
        )}
      </div>
    </Context.Provider>
  )
}
