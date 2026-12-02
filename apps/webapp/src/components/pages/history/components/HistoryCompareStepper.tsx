import { announcePolite } from '@components/ui/AppLiveAnnouncer'
import Button from '@components/ui/Button'
import { Icons } from '@icons'
import { useStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import { useCallback } from 'react'

type HistoryCompareStepperProps = {
  variant: 'desktop' | 'mobile'
  className?: string
}

/**
 * O(1) change stepper for desktop and mobile History Compare bars.
 * Announces stepped positions and empty diffs outside `.ProseMirror` via `AppLiveAnnouncer`.
 */
export function HistoryCompareStepper({ variant, className }: HistoryCompareStepperProps) {
  const compareSteps = useStore((state) => state.compareSteps)
  const compareActiveStepIndex = useStore((state) => state.compareActiveStepIndex)
  const setCompareActiveStepIndex = useStore((state) => state.setCompareActiveStepIndex)
  const pendingCompareVersion = useStore((state) => state.pendingCompareVersion)
  const compareBaseItem = useStore((state) => state.compareBaseItem)
  const compareSectionTocId = useStore((state) => state.compareSectionTocId)
  const compareSectionStatus = useStore((state) => state.compareSectionStatus)

  const total = compareSteps.length
  const activeIndex = total > 0 ? Math.max(0, Math.min(compareActiveStepIndex, total - 1)) : -1

  const step = useCallback(
    (delta: 1 | -1) => {
      if (total <= 1) return
      const next = (activeIndex + delta + total) % total
      setCompareActiveStepIndex(next)
      announcePolite(`Change ${next + 1} of ${total}`)
    },
    [activeIndex, setCompareActiveStepIndex, total]
  )

  if (pendingCompareVersion != null) {
    return (
      <span
        role="status"
        className={twMerge(
          'text-base-content/60 inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap',
          className
        )}>
        <span className="loading loading-spinner loading-xs" aria-hidden />
        <span>Loading comparison…</span>
      </span>
    )
  }

  if (!compareBaseItem) return null

  if (total === 0) {
    const emptyLabel =
      compareSectionTocId && compareSectionStatus !== 'not-in-baseline'
        ? 'No changes in this section'
        : 'No changes between these versions'
    return (
      <span
        role="status"
        className={twMerge('text-base-content/60 shrink-0 text-xs whitespace-nowrap', className)}>
        {emptyLabel}
      </span>
    )
  }

  const isMobile = variant === 'mobile'
  const countLabel = isMobile
    ? `${activeIndex + 1} of ${total}`
    : `${activeIndex + 1} of ${total} ${total === 1 ? 'change' : 'changes'}`

  return (
    <div
      className={twMerge(
        'border-base-300 bg-base-200 rounded-field inline-flex shrink-0 items-center gap-0.5 border ps-2.5 pe-0.5',
        isMobile ? 'min-h-11 py-0' : 'py-0.5',
        className
      )}
      role="group"
      aria-label="Step through changes">
      <span
        className="text-base-content me-1 text-xs font-semibold whitespace-nowrap tabular-nums"
        aria-live="off">
        {countLabel}
      </span>
      <Button
        type="button"
        variant="ghost"
        shape="square"
        size={isMobile ? 'sm' : 'xs'}
        disabled={total <= 1}
        className={isMobile ? 'min-h-11 min-w-11' : undefined}
        onClick={() => step(-1)}
        aria-label="Previous change"
        tooltip="Previous change">
        <Icons.chevronUp size={isMobile ? 18 : 14} aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        shape="square"
        size={isMobile ? 'sm' : 'xs'}
        disabled={total <= 1}
        className={isMobile ? 'min-h-11 min-w-11' : undefined}
        onClick={() => step(1)}
        aria-label="Next change"
        tooltip="Next change">
        <Icons.chevronDown size={isMobile ? 18 : 14} aria-hidden />
      </Button>
    </div>
  )
}
