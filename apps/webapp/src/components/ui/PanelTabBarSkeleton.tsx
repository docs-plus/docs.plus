import { twMerge } from '@utils/twMerge'

const UNDERLINE_TAB_WIDTHS = ['w-16', 'w-14', 'w-16'] as const

/**
 * Skeleton parity for `PanelTabBar` (`'segmented'` and `'underline'` variants).
 * On `'segmented'`, a `skeleton` bone does not show on the `base-300` track, so the first pill
 * is a static `base-100` fill. `className` goes to the wrapper, as on the real `PanelTabBar`.
 */
export function PanelTabBarSkeleton({
  tabCount,
  variant = 'segmented',
  className
}: {
  tabCount: number
  variant?: 'segmented' | 'underline'
  className?: string
}) {
  if (variant === 'underline') {
    return (
      <div className={twMerge('border-base-300/60 shrink-0 border-b px-4 py-0', className)}>
        <div className="relative flex w-full items-stretch gap-4">
          {Array.from({ length: tabCount }, (_, index) => (
            <div
              key={index}
              className="relative flex min-h-9 items-center px-0.5 py-2.5 pointer-coarse:min-h-11">
              <div className="flex h-5 items-center">
                <div
                  className={`skeleton h-3.5 ${UNDERLINE_TAB_WIDTHS[index % UNDERLINE_TAB_WIDTHS.length]}`}
                />
              </div>
              {index === 0 && (
                <span className="bg-primary absolute right-0 bottom-0 left-0 h-0.5 rounded-full" />
              )}
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className={twMerge('shrink-0 px-4 py-2.5', className)}>
      <div className="bg-base-300 rounded-box flex p-1">
        {Array.from({ length: tabCount }, (_, index) => (
          <div
            key={index}
            className={
              index === 0 ? 'bg-base-100 rounded-field min-h-9 flex-1 shadow-sm' : 'min-h-9 flex-1'
            }
          />
        ))}
      </div>
    </div>
  )
}
