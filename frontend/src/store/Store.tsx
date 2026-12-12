import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Catalog, Detail, SearchBox } from './Catalog'
import { Auth, Account } from './Customer'
import { Bag, Checkout } from './Purchase'
import { OrderDetail, Orders } from './Orders'
import { Tickets } from './Tickets'
import { Context, useStore } from './session'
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
import Guide from './Guide'

const signin = (next: string) => '#/signin?next=' + encodeURIComponent(next)
const routes = ['', 'browse', 'p', 'bag', 'checkout', 'orders', 'account', 'guide', 'tickets']
function storeRoute() {
  const { pathname, hash, search } = location
  if (/^\/chat\/?$/.test(pathname)) {
    if (!hash) return '#/guide' + search
    history.replaceState(null, '', '/' + hash)
  }
  if (location.pathname === '/' && /^#\/guide(?:\?|$)/.test(hash)) {
    history.replaceState(null, '', '/chat' + hash.slice('#/guide'.length))
  }
  return hash
}
function returnPath(value: string | null) {
  return value && value.startsWith('#/') && routes.includes(value.slice(2).split(/[/?]/)[0])
    ? value
    : '#/'
}
function Header({ home, category, name }: { home: boolean; category: string; name: string }) {
  const { user, cart, api, openGuide } = useStore()
  const [overlay, setOverlay] = useState<'menu' | 'search'>()
  const close = () => setOverlay(undefined)
  useEffect(() => {
    window.addEventListener('hashchange', close)
    return () => window.removeEventListener('hashchange', close)
  }, [])
  const count = cart.reduce((n, l) => n + l.quantity, 0)
  const nav = [['首页', '#/'], ['全部装备', '#/browse'], ...categories.map((c) => [c, browse(c)])]
  return (
    <>
      <div className="announcement">
        <span>
          新人首单满 ¥199 减 ¥20 <i /> 全场免运费
        </span>
      </div>
      <header className="header">
        <div className="wrap nav-inner">
          <button
            className="icon mobile-menu"
            aria-label="打开导航"
            onClick={() => setOverlay('menu')}
          >
            <Icon name="menu" />
          </button>
          <Brand />
          <nav className="desktop-nav" aria-label="商城导航">
            {nav.map(([label, url], i) => (
              <a
                href={url}
                key={url}
                aria-current={
                  (
                    i === 0
                      ? home
                      : i === 1
                        ? !home && category === ''
                        : !home && category === label
                  )
                    ? 'page'
                    : undefined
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
              href={user ? '#/account' : '#/signin'}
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
                ...nav,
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
          <a href="/admin">商家后台 ↗</a>
        </nav>
      </div>
    </footer>
  )
}
const labels: Record<string, string> = {
  browse: '全部装备',
  p: '商品详情',
  bag: '购物车',
  orders: '我的订单',
  account: '我的账户',
  checkout: '确认订单',
  signin: '顾客登录',
  signup: '注册顾客账号',
  guide: '智能客服',
  tickets: '我的工单',
}
export default function Store() {
  const api = useMemo(() => client(storeCode(location.pathname)), [])
  const [hash, setHash] = useState(storeRoute)
  const [guideOpen, setGuideOpen] = useState(false)
  const [path, search] = hash.replace(/^#\/?/, '').split('?')
  const [page, id] = path.split('/')
  const args = new URLSearchParams(search)
  const home = !page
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
  useEffect(() => {
    const fn = () => {
      setHash(storeRoute())
      setGuideOpen(false)
    }
    window.addEventListener('hashchange', fn)
    window.addEventListener('popstate', fn)
    return () => {
      window.removeEventListener('hashchange', fn)
      window.removeEventListener('popstate', fn)
    }
  }, [])
  useEffect(() => {
    document.title = (labels[page] ? labels[page] + ' · ' : '') + '星禾户外'
    document.documentElement.scrollTop = 0
  }, [path, page])
  const refresh = useCallback(() => {
    const seq = ++sequence.current
    if (!api.token()) {
      setCart([])
      setLoadingCart(false)
      return
    }
    setLoadingCart(true)
    setCartError('')
    api
      .request<CartLine[]>('/cart')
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
    api
      .request<User>('/me')
      .then(
        (u) => {
          if (api.token() === token) setUser(u)
        },
        (e) => {
          if (api.token() === token) setSessionError(errorText(e))
        },
      )
      .finally(() => {
        if (api.token() === token) setChecking(false)
      })
  }, [api])
  const reset = useCallback(() => {
    api.save()
    setUser(null)
    setChecking(false)
    setSessionError('')
    setCartError('')
    refresh()
  }, [api, refresh])
  useEffect(() => {
    const expired = () => {
      reset()
      notify('登录已过期，请重新登录')
      location.hash = signin(returnPath(storeRoute()))
    }
    window.addEventListener('xinghe-expired', expired)
    check()
    return () => window.removeEventListener('xinghe-expired', expired)
  }, [check, reset, notify])
  useEffect(() => {
    if (user) refresh()
  }, [user, refresh, page])
  const gated = ['bag', 'orders', 'checkout', 'account'].includes(page)
  const auth = page === 'signup' || page === 'signin'
  useEffect(() => {
    if (auth && user) location.replace(returnPath(new URLSearchParams(search).get('next')))
  }, [auth, user, search])
  function signIn(u: User, t: string) {
    api.save(t)
    setUser(u)
    setChecking(false)
    setSessionError('')
  }
  function signOut() {
    reset()
    location.replace('#/')
    notify('已退出顾客账号')
  }
  function openLogin(next = hash) {
    location.hash = signin(returnPath(next))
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
    if (!shop.data) return <State error={shop.error} retry={shop.reload} />
    if (checking || sessionError) return <State error={sessionError} retry={check} />
    if (page === 'guide') return null
    if ((gated && !user) || auth)
      return (
        <Auth
          key={hash}
          register={page === 'signup'}
          next={auth ? returnPath(args.get('next')) : returnPath(hash)}
        />
      )
    if (home || page === 'browse')
      return <Catalog home={home} args={args} key={page + commerceRevision} />
    if (page === 'p' && id) return <Detail id={id} args={args} key={hash + commerceRevision} />
    if (page === 'account') return <Account />
    if (page === 'tickets') return <Tickets id={id} key={(user?.id || 'guest') + ':' + path} />
    if (page === 'bag')
      return loadingCart || cartError ? <State error={cartError} retry={refresh} /> : <Bag />
    if (page === 'checkout') return <Checkout commerceRevision={commerceRevision} />
    if (page === 'orders')
      return id ? (
        <OrderDetail id={id} key={id + commerceRevision} />
      ) : (
        <Orders key={commerceRevision} />
      )
    return <Empty title="没有找到这个页面" />
  }
  return (
    <Context.Provider
      value={{
        api,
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
        openGuide: () => setGuideOpen(true),
      }}
    >
      <div className="xh">
        {page !== 'guide' && (
          <Header
            home={home}
            category={page === 'browse' ? args.get('category') || '' : '-'}
            name={shop.data?.name || ''}
          />
        )}
        <main>{content()}</main>
        {page !== 'guide' && <Footer />}
        {shop.data && !checking && !sessionError && !auth && (!gated || !!user) && (
          <Guide
            key={api.code + ':' + (user?.id || 'guest')}
            full={page === 'guide'}
            open={guideOpen}
            close={() => setGuideOpen(false)}
            productId={
              page === 'p' ? id : page === 'guide' ? args.get('product') || undefined : undefined
            }
            shopName={shop.data.name}
          />
        )}
        {toast && (
          <div className="toast" role="status">
            {toast.message}
            {toast.bag && (
              <a href="#/bag" onClick={() => setToast(undefined)}>
                查看购物车 →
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
