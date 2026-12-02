import { PanelFeedSkeleton } from '@components/PanelFeedSkeleton'
import { PanelSurfaceSkeleton } from '@components/PanelSurfaceSkeleton'
import { PanelTabBarSkeleton } from '@components/ui/PanelTabBarSkeleton'
import { TextLine } from '@components/ui/TextLine'
import type { PanelSurfaceVariant } from '@types'
import { sheetBodyPadClassName } from '@utils/sheetBodyPadding'

interface NotificationPanelSkeletonProps {
  variant?: PanelSurfaceVariant
}

/** Chunk-loader skeleton for `NotificationPanel` (both desktop popover and mobile sheet). */
export const NotificationPanelSkeleton = ({
  variant = 'popover'
}: NotificationPanelSkeletonProps) => {
  if (variant === 'sheet') {
    return (
      <div className="bg-base-100 flex h-full min-h-0 w-full flex-col" aria-hidden>
        <div className="border-base-300 flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2">
          <TextLine box="h-7" bone="h-5 w-32" />
          <div className="flex items-center gap-1">
            <div className="skeleton rounded-field size-11" />
            <div className="skeleton rounded-field size-11" />
          </div>
        </div>
        <div className="border-base-300 flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2">
          <div className="skeleton rounded-field h-8 w-40" />
          <div className="skeleton h-3.5 w-20" />
        </div>
        <PanelTabBarSkeleton tabCount={3} />
        <div className={`min-h-0 flex-1 overflow-hidden py-3 ${sheetBodyPadClassName}`}>
          <PanelFeedSkeleton count={5} typeIcon />
        </div>
      </div>
    )
  }

  return (
    <PanelSurfaceSkeleton
      tabCount={3}
      titleWidthClassName="w-28"
      headerActions={<div className="skeleton rounded-field size-8" />}>
      <div className="max-h-96 min-h-48 overflow-hidden p-3">
        <PanelFeedSkeleton count={4} typeIcon />
      </div>
    </PanelSurfaceSkeleton>
  )
}
