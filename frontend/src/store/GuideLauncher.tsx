import { useStore } from './session'
import { Icon } from './ui'
import './guideLauncher.css'

export function Mark() {
  return (
    <span className="gd-mark">
      <Icon name="support" size={20} />
    </span>
  )
}

export function GuideLauncher({ loading = false }: { loading?: boolean }) {
  const { openGuide } = useStore()
  return (
    <button
      className="gd-launch craft-glass"
      aria-label={loading ? '正在加载智能客服' : '打开智能客服'}
      onClick={loading ? undefined : openGuide}
      aria-disabled={loading}
      aria-busy={loading}
    >
      <Mark />
      <span>{loading ? '正在连接…' : '智能客服'}</span>
    </button>
  )
}
