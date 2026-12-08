import type { ChatroomVariant } from '@components/chatroom/types/chatroom.types'
import { twMerge } from '@utils/twMerge'

type Props = {
  variant?: keyof ChatroomVariant
  className?: string
}

/** One body line: a sleek 14px bone inside the real ~22px message text line box. */
function BodyLine({ width }: { width: string }) {
  return (
    <div className="flex h-[22px] items-center">
      <div className={twMerge('skeleton h-3.5', width)} />
    </div>
  )
}

function TextLinesSkeleton({
  widths,
  align = 'start'
}: {
  widths: readonly string[]
  align?: 'start' | 'end'
}) {
  return (
    <div className={twMerge('flex w-full flex-col', align === 'end' && 'items-end')}>
      {widths.map((width, index) => (
        <BodyLine key={index} width={width} />
      ))}
    </div>
  )
}

/** Mirrors DesktopMessageBody (`w-10` rail + `max-w-[42rem]` column) with varied row widths. */
function DesktopGroupStartSkeleton({
  authorWidth,
  lineWidths,
  spaced = false
}: {
  authorWidth: string
  lineWidths: readonly string[]
  spaced?: boolean
}) {
  return (
    <div
      className={twMerge(
        'flex w-full items-start gap-2 px-3 py-1 group-data-[chat-layout=full]/chat:px-6',
        spaced && 'mt-2'
      )}
      aria-hidden>
      <div className="flex w-10 shrink-0 flex-col items-center">
        <div className="skeleton size-10 rounded-full" />
      </div>
      <div className="flex max-w-[42rem] min-w-0 flex-1 flex-col pb-1">
        <div className="flex h-5 items-center">
          <div className={twMerge('skeleton h-3.5', authorWidth)} />
          <div className="skeleton ml-1.5 h-3 w-9" />
        </div>
        <TextLinesSkeleton widths={lineWidths} />
      </div>
    </div>
  )
}

function DesktopCompactSkeleton({ width }: { width: string }) {
  return (
    <div
      className="flex w-full items-start gap-2 px-3 py-0.5 group-data-[chat-layout=full]/chat:px-6"
      aria-hidden>
      <div className="w-10 shrink-0" />
      <div className="max-w-[42rem] min-w-0 flex-1 pb-1">
        <BodyLine width={width} />
      </div>
    </div>
  )
}

/** The mobile card has no inline padding, so the avatar sits on the list edge. */
function MobileIncomingSkeleton({
  groupStart = true,
  authorWidth = 'w-16',
  lineWidths
}: {
  groupStart?: boolean
  authorWidth?: string
  lineWidths: readonly string[]
}) {
  return (
    <div className={twMerge('flex w-full gap-3', groupStart ? 'mt-2' : 'mt-0.5')} aria-hidden>
      {groupStart ? (
        <div className="skeleton size-10 shrink-0 rounded-full" />
      ) : (
        <span className="size-10 shrink-0" />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {groupStart && (
          <div className="flex h-4 items-center">
            <div className={twMerge('skeleton h-3', authorWidth)} />
          </div>
        )}
        <TextLinesSkeleton widths={lineWidths} />
      </div>
    </div>
  )
}

function MobileOutgoingSkeleton({ lineWidths }: { lineWidths: readonly string[] }) {
  return (
    <div className="mt-2 flex w-full justify-end" aria-hidden>
      <div className="max-w-[78%] min-w-[55%]">
        <TextLinesSkeleton widths={lineWidths} align="end" />
      </div>
    </div>
  )
}

// 7 varied groups fill tall Full Chat / Right Dock viewports cleanly while shorter
// Bottom Docks and Floating Cards naturally show the bottom 2–4 anchored groups.
const DESKTOP_ROWS = (
  <>
    <DesktopGroupStartSkeleton authorWidth="w-24" lineWidths={['w-[74%]', 'w-[48%]']} />
    <DesktopGroupStartSkeleton authorWidth="w-20" lineWidths={['w-[62%]']} spaced />
    <DesktopCompactSkeleton width="w-[46%]" />
    <DesktopGroupStartSkeleton authorWidth="w-28" lineWidths={['w-[84%]', 'w-[58%]']} spaced />
    <DesktopGroupStartSkeleton authorWidth="w-20" lineWidths={['w-[66%]', 'w-[42%]']} spaced />
    <DesktopCompactSkeleton width="w-[52%]" />
    <DesktopGroupStartSkeleton authorWidth="w-28" lineWidths={['w-[80%]', 'w-[54%]']} spaced />
    <DesktopCompactSkeleton width="w-[44%]" />
    <DesktopGroupStartSkeleton authorWidth="w-24" lineWidths={['w-[60%]']} spaced />
  </>
)

const MOBILE_ROWS = (
  <>
    <MobileIncomingSkeleton groupStart authorWidth="w-16" lineWidths={['w-[74%]', 'w-[48%]']} />
    <MobileIncomingSkeleton groupStart={false} lineWidths={['w-[56%]']} />
    <MobileOutgoingSkeleton lineWidths={['w-36', 'w-24']} />
    <MobileIncomingSkeleton groupStart authorWidth="w-20" lineWidths={['w-[68%]']} />
    <MobileOutgoingSkeleton lineWidths={['w-28']} />
    <MobileIncomingSkeleton groupStart authorWidth="w-14" lineWidths={['w-[78%]', 'w-[42%]']} />
    <MobileIncomingSkeleton groupStart={false} lineWidths={['w-[50%]']} />
  </>
)

export const ChatroomFeedSkeleton = ({ variant = 'desktop', className }: Props) => {
  const isMobile = variant === 'mobile'

  return (
    <div
      className={twMerge(
        'flex min-h-0 flex-1 flex-col pb-3',
        isMobile
          ? 'scrollbar-custom scrollbar-thin justify-start overflow-y-auto pt-2'
          : 'justify-end overflow-hidden [mask-image:linear-gradient(to_bottom,transparent_0%,black_20%)] pt-1.5',
        className
      )}
      role="status"
      aria-busy="true"
      aria-label="Loading messages">
      {isMobile ? MOBILE_ROWS : <div className="flex w-full flex-col">{DESKTOP_ROWS}</div>}
    </div>
  )
}
