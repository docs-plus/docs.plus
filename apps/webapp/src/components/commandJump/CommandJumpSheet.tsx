import { useSheetStore } from '@stores'

import { CommandJumpPanel } from './CommandJumpPanel'

/** Phone host, opened by the "Jump to" button in the TOC drawer. The pad is its only surface. */
export default function CommandJumpSheet() {
  const closeSheet = useSheetStore((s) => s.closeSheet)
  const closeSheetThen = useSheetStore((s) => s.closeSheetThen)

  const onPick = (run: () => void, needsTap?: boolean) => {
    if (!needsTap) return closeSheetThen(run)
    run()
    closeSheet()
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="command-jump-sheet">
      {/* Most picks run after the sheet is gone, so they can open a sheet or move the URL. */}
      <CommandJumpPanel surface="pad" variant="sheet" onPick={onPick} />
    </div>
  )
}
