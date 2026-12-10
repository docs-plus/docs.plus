import { segmentClassName } from '@components/ui/Button'
import { twMerge } from '@utils/twMerge'

const SCOPE_OPTIONS: readonly { value: 'section' | 'all'; label: string }[] = [
  { value: 'section', label: 'This section' },
  { value: 'all', label: 'All versions' }
]

export function HistorySectionScopeBar({
  value,
  onChange,
  variant = 'desktop'
}: {
  value: 'section' | 'all'
  onChange: (next: 'section' | 'all') => void
  variant?: 'desktop' | 'mobile'
}) {
  return (
    <div
      className="border-base-300 shrink-0 border-b px-3 py-2"
      data-testid="history-section-scope-bar">
      <div role="group" aria-label="Version list scope" className="join flex w-full">
        {SCOPE_OPTIONS.map((option) => {
          const active = value === option.value
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.value)}
              className={twMerge(
                'btn btn-sm btn-ghost join-item focus-visible:ring-primary flex-1 font-medium focus-visible:ring-2 focus-visible:outline-none',
                variant === 'mobile' ? 'min-h-11' : 'min-h-8',
                segmentClassName(active)
              )}>
              {option.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
