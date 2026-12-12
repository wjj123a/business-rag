import { Component, type ReactNode } from 'react'

export function SkipToContent() {
  return (
    <button
      className="jump-content"
      type="button"
      onClick={() => {
        document.querySelector<HTMLElement>('main[data-content]')?.focus({ preventScroll: true })
      }}
    >
      跳到主要内容
    </button>
  )
}

// Keep navigation available even when a lazy chunk is missing after a release.
type Props = { route: string; home: string; children: ReactNode }
export class PageBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidUpdate(previous: Props) {
    if (this.state.failed && this.props.route !== previous.route) this.setState({ failed: false })
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <section className="route-failure" role="alert">
        <strong>暂时无法打开此页面</strong>
        <p>请检查网络连接。重新加载前，请先保存未提交的内容。</p>
        <button type="button" onClick={() => location.reload()}>
          重新加载
        </button>
        <a href={this.props.home}>返回首页</a>
      </section>
    )
  }
}
