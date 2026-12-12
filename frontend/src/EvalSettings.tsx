import { useState } from 'react'
import { Alert, App, Button, Checkbox, Empty, Input, Select, Switch, Tag } from 'antd'
import { PlusOutlined, SearchOutlined } from '@ant-design/icons'
import { date, esc, label, options, promptName, type Controls, type Prompt } from './evalTypes'

export function Cases({ data, save, busy }: Controls) {
  const [kind, setKind] = useState('product'),
    [question, setQuestion] = useState(''),
    [expected, expect] = useState<string[]>([])
  const [query, search] = useState(''),
    [source, setSource] = useState('all')
  const custom = data.cases.filter((c) => !c.builtin).length
  const rows = data.cases.filter(
    (c) =>
      (source === 'all' ||
        (source === 'custom' ? !c.builtin : source === 'builtin' ? c.builtin : !c.enabled)) &&
      [c.question, label(c.kind), ...c.expected]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  return (
    <div className="ev-grid">
      <section className="panel ev-form">
        <h2>添加自定义题</h2>
        <p>
          评测使用固定演示商品和政策。请填写可公开的模拟问题，不要输入真实订单、个人信息或密钥。
        </p>
        <label>
          题目类型
          <Select
            aria-label="题目类型"
            value={kind}
            onChange={(v) => {
              setKind(v)
              expect([])
            }}
            options={['product', 'policy', 'reject'].map((value) => ({
              value,
              label: label(value),
            }))}
          />
        </label>
        <label>
          模拟提问
          <Input.TextArea
            aria-label="模拟提问"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={300}
            rows={4}
            placeholder="例如，A1001 和 B2001 哪款适合通勤？"
          />
        </label>
        {kind === 'reject' ? (
          <p>预期客服拒绝回答，或因缺少依据而停止作答。</p>
        ) : (
          <label>
            预期{kind === 'product' ? '商品货号' : '政策编号'}（最多 5 项）
            <Select
              aria-label="预期依据"
              mode="multiple"
              maxCount={5}
              value={expected}
              onChange={expect}
              placeholder="选择期望命中的依据"
              options={options(
                kind === 'product' ? data.capabilities.products : data.capabilities.policies,
              )}
            />
          </label>
        )}
        <Button
          type="primary"
          icon={<PlusOutlined />}
          disabled={
            busy || custom >= 60 || !question.trim() || (kind !== 'reject' && !expected.length)
          }
          onClick={() =>
            save(
              '/cases',
              'POST',
              { kind, question: question.trim(), expected },
              '已添加题目',
              () => {
                setQuestion('')
                expect([])
                search('')
                setSource('custom')
              },
            )
          }
        >
          加入题集
        </Button>
        <small>自定义题已用 {custom} / 60。停用只影响下一次选题，历史报告保留原样。</small>
      </section>
      <section className="panel">
        <div className="ev-between">
          <h2>题集管理</h2>
          <Tag color="cyan">
            已启用 {data.cases.filter((c) => c.enabled).length} / {data.cases.length}
          </Tag>
        </div>
        <div className="ev-actions ev-search">
          <Input
            prefix={<SearchOutlined />}
            aria-label="搜索题目"
            placeholder="搜索问题、类型或预期依据"
            value={query}
            onChange={(e) => search(e.target.value)}
            allowClear
          />
          <Select
            aria-label="题目范围"
            value={source}
            onChange={setSource}
            options={[
              { value: 'all', label: '全部题目' },
              { value: 'builtin', label: '内置题' },
              { value: 'custom', label: '自定义题' },
              { value: 'disabled', label: '已停用' },
            ]}
          />
        </div>
        {!rows.length && <Empty description="暂无匹配题目" />}
        {rows.map((c) => (
          <article className="ev-row" key={c.id}>
            <div>
              <strong>{c.question}</strong>
              <small>
                {c.builtin ? '内置' : '自定义'} · {label(c.kind)} · 预期{' '}
                {c.expected.join('、') || '拒答'}
              </small>
            </div>
            <Switch
              aria-label={'启用 ' + c.question}
              checked={c.enabled}
              disabled={busy}
              checkedChildren="启用"
              unCheckedChildren="停用"
              onChange={(enabled) =>
                save('/cases/' + esc(c.id), 'PUT', { enabled }, enabled ? '已启用' : '已停用')
              }
            />
          </article>
        ))}
      </section>
    </div>
  )
}

export function Prompts({ data, save, busy }: Controls) {
  const { modal } = App.useApp()
  const [selected, select] = useState(data.active_id)
  const [body, setBody] = useState(''),
    [stable, setStable] = useState(
      data.prompts.find((p) => p.id === data.active_id)?.stable_prefix ?? true,
    )
  const current = data.prompts.find((p) => p.id === selected) || data.prompts[0]
  const active = data.prompts.find((p) => p.id === data.active_id)
  function activate(p: Prompt) {
    modal.confirm({
      title: '切换线上导购提示词？',
      content:
        '本店后续公开导购生成将使用' + promptName(p) + '。历史对话保留原记录，之后可切回旧版。',
      okText: '确认切换',
      cancelText: '取消',
      onOk: () =>
        save(
          '/prompts/' + esc(p.id) + '/activate',
          'POST',
          { expected_id: data.active_id },
          '已切换线上版本',
        ),
    })
  }
  return (
    <div className="ev-grid ev-settings">
      <section className="panel ev-form">
        <h2>保存新版本</h2>
        <p>
          补充公开导购的表达风格。保存后可先做云端评测，再决定是否上线。系统保留事实校验和权限规则。
        </p>
        <label>
          补充说明
          <Input.TextArea
            aria-label="补充说明"
            rows={7}
            maxLength={1000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="例如，先给结论，再列出适用场景。留空沿用基础提示词。"
          />
        </label>
        <small>{body.length} / 1000 字。说明可能发往云端模型，禁止填写隐私、密钥或内部材料。</small>
        <Checkbox checked={stable} onChange={(e) => setStable(e.target.checked)}>
          使用稳定前缀
        </Checkbox>
        <small>
          把固定指令放在可变输入前，便于支持前缀缓存的供应商复用。命中情况以实际上报为准。
        </small>
        <Button
          type="primary"
          disabled={busy}
          onClick={() =>
            save<Prompt>(
              '/prompts',
              'POST',
              { body: body.trim(), stable_prefix: stable },
              '已保存，线上版本未变',
              (p) => {
                if (p?.id) select(p.id)
              },
            )
          }
        >
          保存新版本
        </Button>
      </section>
      <section className="panel">
        <div className="ev-between">
          <h2>历史版本</h2>
          <Tag color="green">线上 · {active && promptName(active)}</Tag>
        </div>
        <p className="ev-hint">
          选中某版可查看内容、复制到编辑区或切换线上版本。旧版可随时重新启用。
        </p>
        <div className="ev-actions">
          {data.prompts.map((p) => (
            <Button
              key={p.id}
              aria-pressed={p.id === current?.id}
              type={p.id === current?.id ? 'primary' : 'default'}
              onClick={() => select(p.id)}
            >
              {promptName(p)}
              {p.id === data.active_id ? ' · 线上' : ''}
            </Button>
          ))}
        </div>
        {current && (
          <>
            <h3>{promptName(current)}</h3>
            <small>
              {current.created_at ? date(current.created_at) : '系统预设'} · 稳定前缀
              {current.stable_prefix ? '开启' : '关闭'}
            </small>
            <div className="ev-copy">{current.body || '使用系统基础指令，无额外说明。'}</div>
            <div className="ev-actions">
              <Button
                onClick={() => {
                  const copy = () => {
                    setBody(current.body)
                    setStable(current.stable_prefix)
                  }
                  if (body.trim() && body !== current.body)
                    modal.confirm({
                      title: '替换编辑区的未保存内容？',
                      okText: '替换',
                      cancelText: '取消',
                      onOk: copy,
                    })
                  else copy()
                }}
              >
                复制到编辑区
              </Button>
              <Button
                type="primary"
                disabled={busy || current.id === data.active_id}
                onClick={() => activate(current)}
              >
                {current.id === data.active_id
                  ? '正在使用'
                  : active && current.version < active.version
                    ? '回滚到此版'
                    : '设为线上版本'}
              </Button>
            </div>
          </>
        )}
        <Alert
          className="ev-gap"
          type="info"
          showIcon
          message="提示词只用于公开导购生成。精确问答、交易工具和内部知识库问答沿用各自的处理规则。"
        />
      </section>
    </div>
  )
}
