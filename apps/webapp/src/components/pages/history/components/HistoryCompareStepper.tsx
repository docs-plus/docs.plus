import Button from '@components/ui/Button'
import { Icons } from '@icons'
import { useHistoryStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import { useCallback } from 'react'
import { useShallow } from 'zustand/react/shallow'

import { historySession } from '../historySession'

type HistoryCompareStepperProps = {
  variant: 'desktop' | 'mobile'
  className?: string
}

export function HistoryCompareStepper({ variant, className }: HistoryCompareStepperProps) {
  const {
    compareSteps,
    compareActiveStepIndex,
    pendingCompareVersion,
    compareBaseItem,
    sectionTocId,
    sectionStatus
  } = useHistoryStore(
    useShallow((s) => ({
      compareSteps: s.compare.steps,
      compareActiveStepIndex: s.compare.activeStepIndex,
      pendingCompareVersion: s.compare.pendingBaseVersion,
      compareBaseItem: s.compare.baseItem,
      sectionTocId: s.sectionScope.tocId,
      sectionStatus: s.sectionScope.sectionStatus
    }))
  )

  const total = compareSteps.length
  const activeIndex = total > 0 ? Math.max(0, Math.min(compareActiveStepIndex, total - 1)) : -1

  const step = useCallback((delta: 1 | -1) => {
    historySession.compare({ kind: 'step', delta })
  }, [])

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
  if (sectionStatus === 'not-in-active' || sectionStatus === 'duplicate') return null

  if (total === 0) {
    const emptyLabel = sectionTocId ? '0 changes' : 'No changes between these versions'
    return (
      <span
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
