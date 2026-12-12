import { chromium, request } from 'playwright-core'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

const port = Number(process.argv[2])
const password = process.env.INITIAL_ADMIN_PASSWORD
assert(Number.isInteger(port) && port > 0 && port <= 65535 && password)
const baseURL = 'http://127.0.0.1:' + port
const browser = await chromium.launch({
  channel: process.env.E2E_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome'),
})
const problems = []
const exact = (p, name) => p.getByText(name, { exact: true }).first()
const press = (p, name) => p.getByRole('button', { name, exact: true }).click()
const label = (p, name) => p.getByLabel(name, { exact: true })
const go = async (p, path) => p.goto(path, { waitUntil: 'domcontentloaded' })

async function page(mobile = false) {
  const p = await browser.newPage({
    baseURL,
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  })
  p.setDefaultTimeout(10000)
  p.on('pageerror', (e) => problems.push(e.message))
  await p.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === baseURL) return route.continue()
    problems.push('Unexpected external request')
    return route.abort()
  })
  return p
}
async function fits(p) {
  await p.evaluate(() => document.fonts.ready)
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    0,
    p.url(),
  )
}
async function signIn(p, path) {
  await go(p, path)
  await p.getByPlaceholder('输入用户名').fill('admin')
  await p.getByPlaceholder('输入密码').fill(password)
  await p.getByPlaceholder('输入密码').press('Enter')
}
async function buy(p) {
  const secret = randomBytes(12).toString('hex')
  await go(p, '/#/bag')
  await exact(p, '登录成功后，自动返回购物车。').waitFor()
  await press(p, '立即注册')
  await label(p, '用户名').fill('traveller')
  await label(p, '密码').fill(secret)
  await label(p, '确认密码').fill(secret)
  await press(p, '注册并登录')
  await exact(p, '购物车还是空的').waitFor()
  await p.getByRole('link', { name: '星禾户外首页' }).first().click()
  const search = label(p, '搜索')
  await search.focus()
  await p.keyboard.press('Enter')
  await label(p, '搜索商品').waitFor()
  await p.keyboard.press('Escape')
  await p.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '搜索')
  await label(p, '查看轻行双肩包 18L').click()
  await exact(p, '加入购物车').waitFor()
  await fits(p)
  await press(p, '加入购物车')
  await exact(p, '查看购物车').click()
  await press(p, '去结算')
  await p.getByRole('heading', { name: '确认订单', exact: true }).waitFor()
  const created = p.waitForResponse(
    (r) => r.url().endsWith('/main/orders') && r.request().method() === 'POST',
  )
  await press(p, '提交订单')
  const order = await (await created).json()
  await press(p, '模拟支付')
  await press(p, '确认模拟支付')
  await exact(p, '待发货').waitFor()
  await press(p, '咨询订单')
  const q = await label(p, '咨询问题').inputValue()
  assert(q.includes(order.id.slice(-8)) && !q.includes(order.id))
  console.log('PASS protected route, sign-up, purchase, payment and order context')
}
const question = '夏季徒步打包有哪些收纳建议？'
const reply = '建议先把衣物放入防水收纳袋，再把常用物品放在背包外层。'
async function handoff(p) {
  await go(p, '/chat')
  await press(p, '人工留言')
  await label(p, '咨询问题').fill(question)
  await press(p, '预览留言')
  await press(p, '确认执行')
  await p
    .locator('.gd-receipt')
    .filter({ hasText: '已提交人工留言' })
    .first()
    .waitFor({ state: 'attached' })
  await go(p, '/#/tickets')
  await p.locator('.tk-card').filter({ hasText: question }).waitFor()
  await fits(p)
  console.log('PASS explicit human handoff and ticket')
}
async function review(p) {
  await signIn(p, '/admin')
  await p.locator('.ov-metrics').waitFor()
  await p.locator('.ov-queue a[data-task=open]').click()
  await p.getByRole('heading', { name: new RegExp(question) }).waitFor()
  await label(p, '回复顾客').fill(reply)
  await press(p, '回复并解决')
  await press(p, '标为已解决')
  await exact(p, '重新打开').waitFor()
  await exact(p, '整理候选答案').click()
  await label(p, '公开问题').fill(question)
  await label(p, '公开答案').fill(reply)
  await exact(p, '提交审核').click()
  await p.getByRole('checkbox', { name: /已核实内容/ }).check()
  await exact(p, '审核并发布').click()
  await exact(p, '撤回发布').waitFor()
  console.log('PASS merchant reply, candidate review and publication')
}
async function verify(p) {
  await p.reload()
  await p.locator('.tk-card').filter({ hasText: question }).click()
  await exact(p, reply).waitFor()
  await press(p, '确认已解决')
  await exact(p, '你已确认问题解决。').waitFor()
  await go(p, '/chat')
  await label(p, '咨询问题').fill(question)
  await press(p, '发送问题')
  await p.locator('.gd-turn .gd-answer:not(.gd-live)').filter({ hasText: reply }).last().waitFor()
  console.log('PASS customer resolution and answer recall')
}
async function inspectKnowledge(p) {
  await go(p, '/admin#/library')
  const filter = label(p, '按文档名搜索')
  await filter.fill('销售示例')
  for (const mode of ['卡片视图', '表格视图']) {
    await label(p, mode).click()
    await exact(p, '查看表格').waitFor()
    assert.equal(await filter.inputValue(), '销售示例')
    assert.equal(await p.getByText('查看解析', { exact: true }).count(), 0)
  }
  await exact(p, '查看表格').click()
  await label(p, '原表局部').waitFor()
  await fits(p)
  await p.keyboard.press('Escape')
  await go(p, '/admin#/search')
  await label(p, '检索问题').fill('七天无理由退货有哪些条件？')
  await exact(p, '开始检索').click()
  await p
    .locator('.sr-results')
    .getByText(/星禾生活售后手册/)
    .first()
    .waitFor()
  await label(p, '检索路径').waitFor()
  console.log('PASS document filter, original Excel coordinates and retrieval path')
}
async function trace(p) {
  await go(p, '/admin#/chat')
  const input = label(p, '输入问题')
  await input.fill('轻行双肩包有多大容量？')
  await input.press('Enter')
  await p.getByRole('link', { name: /查看检索路径/ }).click()
  await exact(p, '知识问答路径').waitFor()
  const url = new URL(p.url())
  const id = new URLSearchParams(url.hash.split('?')[1]).get('trace')
  assert(id && !decodeURIComponent(url.hash).includes('双肩包'))
  await p.reload()
  await exact(p, '知识问答路径').waitFor()
  await fits(p)
  console.log('PASS merchant WebSocket answer to persisted, scoped trace')
}
async function permissions() {
  const api = await request.newContext({ baseURL })
  try {
    const account = async (username, password) => {
      const result = await api.post('/api/login', { data: { username, password } })
      assert.equal(result.status(), 200)
      return { Authorization: 'Bearer ' + (await result.json()).token }
    }
    const headers = await account('admin', password)
    const [kb] = await (await api.get('/api/kbs', { headers })).json()
    const data = { username: 'visitor', password: randomBytes(16).toString('hex') }
    assert((await api.post('/api/users', { headers, data })).ok())
    const member = await account(data.username, data.password)
    const shop = '/api/merchant/' + kb.shop_id
    for (const uri of ['/overview', '/orders', '/guide/tickets', '/eval/traces']) {
      const url = shop + uri
      assert.equal((await api.get(url, { headers })).status(), 200, url)
      assert.equal((await api.get(url)).status(), 401, url)
      assert.equal((await api.get(url, { headers: member })).status(), 403, url)
    }
    const other = await api.post('/api/register', { data: { ...data, username: 'another_shop' } })
    assert.equal(other.status(), 201)
    const foreign = await account('another_shop', data.password)
    const denied = await api.get(shop + '/overview', { headers: foreign })
    assert([403, 404].includes(denied.status()))
    const docs = await api.post('/api/search/trace', {
      headers: foreign,
      data: { kb_id: kb.id, question: '发货' },
    })
    assert([403, 404].includes(docs.status()))
    console.log('PASS unauthenticated and unprivileged API requests denied')
  } finally {
    await api.dispose()
  }
}
try {
  const customer = await page(true)
  await buy(customer)
  await handoff(customer)
  const merchant = await page()
  await review(merchant)
  await verify(customer)
  await inspectKnowledge(merchant)
  await trace(merchant)
  await permissions()
  assert.deepEqual(problems, [])
} finally {
  await browser.close()
}
