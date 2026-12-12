import './loading.css'

const labels = {
  page: '正在加载页面…',
  catalog: '正在加载商品…',
  table: '正在加载列表…',
  detail: '正在加载详情…',
  form: '正在加载表单…',
  chat: '正在加载会话…',
}

export type LoadingVariant = keyof typeof labels

function Skeleton({ variant }: { variant: LoadingVariant }) {
  switch (variant) {
    case 'catalog':
      return (
        <div className="grid">
          {Array.from({ length: 6 }, (_, i) => (
            <div className="sk-card" key={i}>
              <i className="sk-photo" />
              <div className="sk-copy">
                <i />
                <i />
                <i />
              </div>
            </div>
          ))}
        </div>
      )
    case 'table':
      return Array.from({ length: 5 }, (_, i) => (
        <div className="sk-row" key={i}>
          <i className="sk-thumb" />
          <div className="sk-copy">
            <i />
            <i />
          </div>
          <i />
          <i />
          <i className="sk-action" />
        </div>
      ))
    case 'detail':
      return (
        <div className="selection">
          <i className="sk-photo" />
          <div className="sk-copy">
            <i />
            <i className="sk-title" />
            <i />
            <i />
            <i className="sk-action" />
          </div>
        </div>
      )
    case 'form':
      return (
        <div className="sk-copy">
          <i className="sk-title" />
          <i />
          <i className="sk-field" />
          <i />
          <i className="sk-field" />
          <i className="sk-action" />
        </div>
      )
    case 'chat':
      return (
        <div className="sk-copy">
          <i className="sk-title" />
          <i />
          <i />
          <i className="sk-field" />
        </div>
      )
    case 'page':
      return (
        <div className="sk-copy">
          <i className="sk-title" />
          <i />
          <i />
        </div>
      )
  }
}

export function Loading({ variant = 'page', label }: { variant?: LoadingVariant; label?: string }) {
  return (
    <div className={'ui-loading ui-loading-' + variant}>
      <span className="sk-label" role="status" aria-atomic="true">
        {label || labels[variant]}
      </span>
      <div className="sk-layout" aria-busy="true" aria-hidden="true">
        <Skeleton variant={variant} />
      </div>
    </div>
  )
}
