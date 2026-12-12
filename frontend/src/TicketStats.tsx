import { useEffect, useState } from 'react'
import { Alert, Empty, Radio, Spin } from 'antd'
import { RightOutlined } from '@ant-design/icons'
import { api, messageOf } from './api'
import { reasons, type Cluster, type Stats } from './ticketTypes'

const rate = (n: number, d: number) =>
  d
    ? new Intl.NumberFormat('zh-CN', {
        style: 'percent',
        maximumFractionDigits: 1,
      }).format(n / d)
    : '—'

export default function TicketStats({
  root,
  revision,
  days,
  setDays,
  open,
}: {
  root: string
  revision: number
  days: number
  setDays: (days: number) => void
  open: (cluster: Cluster) => void
}) {
  const [data, setData] = useState<Stats>()
  const [error, setError] = useState('')
  useEffect(() => {
    const ctrl = new AbortController()
    setData(undefined)
    setError('')
    api<Stats>(root + '/ticket-stats?days=' + days, 'GET', undefined, ctrl.signal).then(
      (s) => {
        if (!ctrl.signal.aborted) setData(s)
      },
      (err) => {
        if (!ctrl.signal.aborted) setError(messageOf(err))
      },
    )
    return () => ctrl.abort()
  }, [root, revision, days])
  return (
    <div className="tk-stats">
      <div className="tk-between">
        <small>
          工单按创建时间统计。首次解决率为商家恰好回复一次、顾客确认解决且未重开的工单占比。
        </small>
        <Radio.Group
          value={days}
          onChange={(e) => setDays(e.target.value)}
          optionType="button"
          options={[
            { value: 7, label: '近 7 天' },
            { value: 30, label: '近 30 天' },
            { value: 0, label: '全部' },
          ]}
        />
      </div>
      {error ? (
        <Alert type="error" message={error} />
      ) : !data ? (
        <Spin />
      ) : (
        <>
          <div className="tk-metrics">
            <div>
              <small>工单解决率</small>
              <strong>{rate(data.resolved, data.total)}</strong>
              <small>
                已解决 {data.resolved} / 共 {data.total} 单
              </small>
            </div>
            <div>
              <small>首次解决率</small>
              <strong>{rate(data.first_contact_resolved, data.total)}</strong>
              <small>
                首次解决 {data.first_contact_resolved} · 顾客确认 {data.confirmed}
              </small>
            </div>
            <div>
              <small>回答好评率</small>
              <strong>{rate(data.positive, data.positive + data.negative)}</strong>
              <small>
                好评 {data.positive} · 负反馈 {data.negative}
              </small>
            </div>
            <div>
              <small>已审核知识引用</small>
              <strong>{data.repeat_hits}</strong>
              <small>期间客服引用次数</small>
            </div>
          </div>
          <div className="tk-analysis">
            <section className="panel">
              <h2>工单来源</h2>
              <small>其中顾客主动转人工 {data.handoffs} 次</small>
              {!data.total ? (
                <Empty description="所选时间内暂无工单" />
              ) : (
                Object.entries(data.by_reason)
                  .sort((a, b) => b[1] - a[1])
                  .map(([key, count]) => (
                    <div key={key} className="tk-bar">
                      <div className="tk-between">
                        <span>{reasons[key as keyof typeof reasons] || key}</span>
                        <strong>{count} 单</strong>
                      </div>
                      <div>
                        <span
                          style={{
                            width: Math.min(100, (count * 100) / data.total) + '%',
                          }}
                        />
                      </div>
                    </div>
                  ))
              )}
            </section>
            <section className="panel">
              <h2>相似问题</h2>
              <small>打开一组工单，核对适用条件后整理为可复用的答案。</small>
              {data.clusters.length ? (
                data.clusters.map((group, i) => (
                  <button key={i} className="tk-cluster" onClick={() => open(group)}>
                    <span>{group.question}</span>
                    <b>{group.count} 单</b>
                    <RightOutlined />
                  </button>
                ))
              ) : (
                <Empty description="暂无可归组的问题" />
              )}
            </section>
          </div>
        </>
      )}
    </div>
  )
}
