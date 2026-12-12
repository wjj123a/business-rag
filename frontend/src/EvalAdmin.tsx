import { useEffect, useRef, useState } from 'react'
import { Alert, App, Button, Spin, Tabs, Tag } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { api, messageOf } from './api'
import { promptName, running, type Overview, type Write } from './evalTypes'
import { Cases, Prompts } from './EvalSettings'
import { Experiments } from './EvalReport'
import { Live } from './EvalTrace'
import { useRead } from './evalRead'
import './eval.css'

const tabs = [
  { key: 'runs', label: '评测实验' },
  { key: 'cases', label: '题集管理' },
  { key: 'prompts', label: '提示词版本' },
  { key: 'traces', label: '线上追踪' },
]
const polling = (o: Overview) => o.runs.some(running)
export default function EvalAdmin({ shopId, query = '' }: { shopId: string; query?: string }) {
  const { message } = App.useApp()
  const root = 'merchant/' + encodeURIComponent(shopId) + '/eval'
  const [tab, setTab] = useState(
    tabs.find((t) => t.key === new URLSearchParams(query).get('tab'))?.key || 'runs',
  )
  const [revision, reload] = useState(0)
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const { value: data, error, loading } = useRead(root + '/overview', revision, polling)
  const save: Write = async <T,>(
    path: string,
    method: 'POST' | 'PUT',
    body: unknown,
    notice: string,
    after?: (value: T) => void,
  ) => {
    if (pending.current) return
    const ctrl = new AbortController()
    pending.current = ctrl
    setBusy(true)
    try {
      const next = await api<T>(root + path, method, body, ctrl.signal)
      if (ctrl.signal.aborted) return
      after?.(next)
      message.success(notice)
      reload((v) => v + 1)
    } catch (e) {
      if (!ctrl.signal.aborted) message.error(messageOf(e))
    } finally {
      pending.current = null
      setBusy(false)
    }
  }
  const active = data?.prompts.find((p) => p.id === data.active_id)
  const common = data && { data, save, busy }
  return (
    <section className="page ev">
      <div className="page-head">
        <div>
          <h1>评测与调试</h1>
          <p>用固定题集对比客服表现，复核失败样本，追踪线上耗时和用量。</p>
        </div>
        <div className="ev-actions">
          {active && <Tag color="cyan">线上提示词 · {promptName(active)}</Tag>}
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => reload((v) => v + 1)}>
            刷新
          </Button>
        </div>
      </div>
      {error && (
        <Alert type="error" showIcon message={error} description="请刷新后核对最新状态。" />
      )}
      {common ? (
        <>
          <Tabs items={tabs} activeKey={tab} onChange={setTab} />
          <div hidden={tab !== 'runs'}>
            <Experiments {...common} root={root} revision={revision} open={setTab} />
          </div>
          <div hidden={tab !== 'cases'}>
            <Cases {...common} />
          </div>
          <div hidden={tab !== 'prompts'}>
            <Prompts {...common} />
          </div>
          {tab === 'traces' && (
            <Live
              {...common}
              root={root}
              revision={revision}
              trace={new URLSearchParams(query).get('trace') || ''}
            />
          )}
        </>
      ) : (
        !error && <Spin />
      )}
    </section>
  )
}
