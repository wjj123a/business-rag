import './agentTrace.css'

export type Trace = {
  id: string
  status: string
  total_ms: number
  usage: Record<string, number>
  steps: { name: string; status: string; ms: number; detail: string; round: number }[]
}

const states: Record<string, string> = {
  running: '处理中',
  done: '完成',
  off: '未启用',
  cancelled: '已停止',
  unreported: '未记录',
  partial: '部分可用',
  budget: '已达预算上限',
  ok: '完成',
  success: '完成',
  error: '未完成',
  blocked: '已拦截',
  pending: '处理中',
  fallback: '已用备用方案',
  timeout: '超时',
  confirm: '待确认',
  login: '需登录',
  clarify: '待补充',
  dismissed: '已放弃',
  confirmed: '已执行',
  stale: '条件已变化',
  expired: '已过期',
  skipped: '已跳过',
  limit: '达到上限',
  refused: '无法处理',
  unknown: '未命中',
  model: '模型回答',
  invalid: '参数有误',
  invalid_args: '参数有误',
  preview: '操作预览',
  unknown_tool: '未知工具',
  not_found: '未找到',
  repeat: '已阻止重复调用',
  withdrawn: '资料已撤回',
  duplicate: '已去重',
  failed: '失败',
  denied: '无权限',
  retry: '重试',
}
export function statusText(s: string) {
  return Object.hasOwn(states, s) ? states[s] : s
}
const duration = (ms: number) => (ms >= 1000 ? (ms / 1000).toFixed(2) + ' 秒' : ms + ' 毫秒')
const tokens: Record<string, string> = {
  prompt_tokens: '输入',
  completion_tokens: '输出',
  total_tokens: '总计',
  input_tokens: '输入',
  output_tokens: '输出',
  cached_tokens: '缓存命中',
}

export function AgentTrace({ trace, merchant = false }: { trace: Trace; merchant?: boolean }) {
  const usage = Object.entries(trace.usage || {}).filter(([, v]) => typeof v === 'number')
  return (
    <details className="agent-trace">
      <summary>
        <span>{merchant ? '执行明细' : '查看处理过程'}</span>
        <span>
          {trace.steps.length} 步 · {duration(trace.total_ms)}
        </span>
        <em data-state={trace.status}>{statusText(trace.status)}</em>
      </summary>
      <ol>
        {trace.steps.map((s, i) => (
          <li key={i}>
            <div>
              {s.round > 0 && <span>第 {s.round} 轮</span>}
              <b>{s.name}</b>
              <em data-state={s.status}>{statusText(s.status)}</em>
              <span className="trace-duration">{duration(s.ms)}</span>
            </div>
            {s.detail && <p>{s.detail}</p>}
          </li>
        ))}
      </ol>
      {merchant && (
        <p className="trace-usage">
          {usage.length
            ? 'Token 用量 · ' +
              usage.map(([k, v]) => (tokens[k] || k) + ' ' + v.toLocaleString()).join(' · ')
            : '本次没有可用的 Token 统计'}
        </p>
      )}
      <p className="trace-id">记录编号 {trace.id}</p>
      {merchant && (
        <a className="trace-link" href={'#/eval?tab=traces&trace=' + encodeURIComponent(trace.id)}>
          查看请求时间线
        </a>
      )}
    </details>
  )
}
