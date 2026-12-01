import { LuCircleAlert, LuRefreshCw, LuTriangleAlert } from 'react-icons/lu'

interface ErrorBannerProps {
  message: string
  tone?: 'error' | 'warning'
  onRetry?: () => void
  className?: string
}

export function ErrorBanner({
  message,
  tone = 'error',
  onRetry,
  className = ''
}: ErrorBannerProps) {
  const Icon = tone === 'warning' ? LuTriangleAlert : LuCircleAlert
  return (
    <div
      role="alert"
      className={`alert alert-soft ${tone === 'warning' ? 'alert-warning' : 'alert-error'} flex items-center justify-between gap-3 ${className}`}>
      <div className="flex min-w-0 items-center gap-2.5 text-sm">
        <Icon className="h-4 w-4 shrink-0" aria-hidden />
        <span className="break-words">{message}</span>
      </div>
      {onRetry && (
        <button type="button" onClick={onRetry} className="btn btn-ghost btn-xs shrink-0 gap-1">
          <LuRefreshCw className="h-3.5 w-3.5" aria-hidden />
          Retry
        </button>
      )}
    </div>
  )
}
