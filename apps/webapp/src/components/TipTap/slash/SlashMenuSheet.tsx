import { SheetLayout } from '@components/SheetLayout'
import { type SheetDataMap, useSheetStore } from '@stores'
import { twMerge } from '@utils/twMerge'

import {
  matchesSlashCategoryFilter,
  setSlashCategoryFilter,
  type SlashCategoryFilter,
  useSlashSession
} from './slashMenuCore'
import SlashMenuList from './SlashMenuList'

const CATEGORY_CHIPS: readonly { id: SlashCategoryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'table', label: 'Table' },
  { id: 'blocks', label: 'Blocks' },
  { id: 'color', label: 'Color' },
  { id: 'highlight', label: 'Highlight' },
  { id: 'inline', label: 'Inline' }
]

/** Phone host. The sheet opts out of the focus trap, so the editor keeps focus and the keyboard. */
export default function SlashMenuSheet({ data }: { data: SheetDataMap['slashMenu'] }) {
  const closeSheet = useSheetStore((s) => s.closeSheet)
  const session = useSlashSession()

  const activeFilter: SlashCategoryFilter = session?.categoryFilter ?? 'all'
  const unfilteredItems = session?.unfilteredItems ?? []
  const showChips = Boolean(session && session.query.trim().length === 0)
  const visibleChips = CATEGORY_CHIPS.filter(
    (chip) =>
      chip.id === 'all' || unfilteredItems.some((item) => matchesSlashCategoryFilter(item, chip.id))
  )

  return (
    // The keyboard stays up, so `dvh` is too tall: fit the visible viewport, less the grabber row.
    <SheetLayout
      title="Insert & format"
      onClose={closeSheet}
      className="max-h-[min(85dvh,calc(var(--visual-viewport-height,100dvh)-3rem))]">
      {showChips && (
        <div
          role="group"
          aria-label="Command categories"
          className="border-base-300/70 hide-scrollbar flex shrink-0 items-center gap-1.5 overflow-x-auto border-b px-3 py-2">
          {visibleChips.map((chip) => {
            const active = activeFilter === chip.id
            return (
              <button
                key={chip.id}
                type="button"
                aria-pressed={active}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setSlashCategoryFilter(chip.id)}
                className={twMerge(
                  'min-h-8 shrink-0 cursor-pointer rounded-full px-3 text-xs font-medium transition-colors duration-100',
                  active
                    ? 'bg-primary text-primary-content'
                    : 'border-base-300 bg-base-200/70 text-base-content/80 border'
                )}>
                {chip.label}
              </button>
            )
          })}
        </div>
      )}
      <SlashMenuList editor={data.editor} variant="sheet" className="px-2" />
    </SheetLayout>
  )
}
