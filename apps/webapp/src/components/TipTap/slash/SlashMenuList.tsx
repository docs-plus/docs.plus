import { ContextMenuRow } from '@components/ui/ContextMenu'
import { HighlightedText } from '@components/ui/HighlightedText'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { Icons } from '@icons'
import type { Editor } from '@tiptap/core'
import { formatShortcut } from '@utils/shortcuts'
import { twMerge } from '@utils/twMerge'
import { type CSSProperties, Fragment, type ReactNode, useEffect } from 'react'

import {
  closeSlashSwatches,
  pickSlashIndex,
  selectSlashIndex,
  SLASH_LISTBOX_ID,
  SLASH_SWATCH_COLUMNS,
  type SlashContext,
  type SlashGroup,
  type SlashItem,
  slashOptionId,
  type SlashSwatch,
  useSlashSession
} from './slashMenuCore'

const GROUP_LABELS: Record<SlashGroup, string> = {
  active: 'Active formatting',
  recent: 'Recent',
  table: 'Table actions',
  blocks: 'Blocks',
  turnInto: 'Turn into',
  insert: 'Insert',
  atCursor: 'At cursor',
  textColor: 'Text color',
  highlight: 'Highlight'
}

type IndexedSlashItem = {
  item: SlashItem
  sessionIndex: number
}

function groupConsecutiveItems(items: SlashItem[]) {
  const buckets: { group: SlashGroup; entries: IndexedSlashItem[] }[] = []
  items.forEach((item, sessionIndex) => {
    const { group } = item
    const last = buckets[buckets.length - 1]
    if (last?.group === group) last.entries.push({ item, sessionIndex })
    else buckets.push({ group, entries: [{ item, sessionIndex }] })
  })
  return buckets
}

/** Where the block lands, when that is not the caret's own line. */
function placementLabel(context: SlashContext): string {
  if (context.topBlockName === 'table') return 'below table'
  if (context.topBlockName === 'blockquote') return 'below quote'
  if (context.topBlockName.endsWith('List')) return 'below list'
  return 'below'
}

function swatchPresentation(swatch: SlashSwatch): {
  style: CSSProperties | undefined
  glyph: string
  inkClassName: string
} {
  const isHighlight = swatch.kind === 'highlight'
  if (!swatch.color) {
    return {
      style: undefined,
      glyph: isHighlight ? '⊘' : 'A',
      inkClassName: isHighlight ? 'bg-base-100 text-base-content/55' : 'bg-base-100'
    }
  }
  return {
    style: isHighlight
      ? { backgroundColor: `var(--prose-bg-${swatch.color})` }
      : { color: `var(--prose-fg-${swatch.color})` },
    glyph: 'A',
    inkClassName: isHighlight ? 'text-base-content' : 'bg-base-100'
  }
}

function SlashOptionButton({
  item,
  sessionIndex,
  selected,
  ariaLabel,
  title,
  style,
  className,
  children
}: {
  item: SlashItem
  sessionIndex: number
  selected: boolean
  ariaLabel?: string
  title?: string
  style?: CSSProperties
  className: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      id={slashOptionId(item.id)}
      role="option"
      aria-selected={selected}
      aria-disabled={item.disabledReason ? true : undefined}
      aria-label={ariaLabel}
      title={title}
      tabIndex={-1}
      data-testid="slash-menu-option"
      data-slash-item={item.id}
      // Not mouseenter: a row that appears or scrolls under a resting pointer must not win.
      onMouseMove={() => selectSlashIndex(sessionIndex)}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => pickSlashIndex(sessionIndex)}
      style={style}
      className={className}>
      {children}
    </button>
  )
}

function SwatchGlyph({ swatch }: { swatch: SlashSwatch }) {
  const view = swatchPresentation(swatch)
  return (
    <span
      aria-hidden="true"
      style={view.style}
      // The negative margins keep the 24px chip inside the 16px icon column of a 36px row.
      className={twMerge(
        'rounded-selector border-base-content/12 -mx-1 -my-0.5 inline-flex size-6 shrink-0 items-center justify-center border text-xs font-semibold',
        view.inkClassName
      )}>
      {view.glyph}
    </span>
  )
}

function SlashSwatchTile({
  item,
  sessionIndex,
  selected,
  isSheet
}: {
  item: SlashItem
  sessionIndex: number
  selected: boolean
  isSheet: boolean
}) {
  if (!item.swatch) return null
  const view = swatchPresentation(item.swatch)

  return (
    <SlashOptionButton
      item={item}
      sessionIndex={sessionIndex}
      selected={selected}
      ariaLabel={item.label}
      title={item.label}
      style={view.style}
      className={twMerge(
        'rounded-selector border-base-content/12 inline-flex w-full cursor-pointer items-center justify-center border text-xs font-semibold transition-colors duration-100',
        isSheet ? 'min-h-10 text-sm' : 'h-8',
        view.inkClassName,
        item.swatch.kind !== 'highlight' && 'hover:bg-base-200',
        selected && 'ring-primary/70 ring-2',
        selected && item.swatch.kind !== 'highlight' && 'bg-base-200'
      )}>
      <span aria-hidden="true">{view.glyph}</span>
      <span className="sr-only" data-testid="slash-menu-option-label">
        {item.label}
      </span>
    </SlashOptionButton>
  )
}

function SlashCommandRow({
  item,
  sessionIndex,
  selected,
  isSheet,
  context,
  platform
}: {
  item: SlashItem
  sessionIndex: number
  selected: boolean
  isSheet: boolean
  context: SlashContext | null
  platform: ReturnType<typeof useShortcutPlatform>
}) {
  const Icon = item.icon
  const textHint = (text: string) => <span className="text-base-content/55 text-xs">{text}</span>

  // The phone has no hardware keys to teach, so it keeps only what changes the result.
  const rightEdge = (): ReactNode => {
    if (item.disabledReason) return textHint(item.disabledReason)
    if (item.swatches) {
      return <Icons.chevronRight size={16} aria-hidden="true" className="text-base-content/50" />
    }
    if (context && item.placesBelow?.(context)) return textHint(placementLabel(context))
    if (item.note) return textHint(item.note)
    if (isSheet) return null
    if (context?.isTopLevelParagraph && item.markdownHint) {
      return (
        <span aria-hidden="true" className="text-base-content/45 font-mono text-xs">
          {item.markdownHint}
        </span>
      )
    }
    if (!item.shortcut) return null
    return (
      <kbd
        aria-hidden="true"
        className="rounded-field border-base-300/90 text-base-content/55 border px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none">
        {formatShortcut(item.shortcut, platform)}
      </kbd>
    )
  }

  const label = (
    <span data-testid="slash-menu-option-label" className="block truncate">
      <HighlightedText text={item.label} ranges={item.matchRanges} highlightClassName="font-bold" />
    </span>
  )

  return (
    <SlashOptionButton
      item={item}
      sessionIndex={sessionIndex}
      selected={selected}
      className="rounded-field block w-full text-left">
      <ContextMenuRow
        icon={item.swatch ? undefined : <Icon size={16} aria-hidden="true" />}
        variant={item.danger ? 'danger' : 'default'}
        active={selected}
        disabled={Boolean(item.disabledReason)}
        trailing={rightEdge()}
        className={isSheet ? 'min-h-12' : 'min-h-9 pointer-coarse:min-h-11'}>
        {item.swatch ? (
          <span className="flex items-center gap-2.5">
            <SwatchGlyph swatch={item.swatch} />
            {label}
          </span>
        ) : (
          label
        )}
      </ContextMenuRow>
    </SlashOptionButton>
  )
}

function SwatchHeader({ activeLabel }: { activeLabel?: string }) {
  return (
    <div className="flex items-center justify-between gap-2 px-1.5 pt-1.5">
      <button
        type="button"
        data-testid="slash-menu-back"
        tabIndex={-1}
        onMouseDown={(event) => event.preventDefault()}
        onClick={closeSlashSwatches}
        className="rounded-field hover:bg-base-200 flex min-h-8 cursor-pointer items-center gap-1 px-1.5 text-sm font-medium">
        <Icons.chevronLeft size={16} aria-hidden="true" />
        Back
      </button>
      <span className="text-base-content/60 truncate px-1 text-xs">{activeLabel}</span>
    </div>
  )
}

/** One listbox for the desktop caret popover and the phone sheet. Focus stays in the editor. */
export default function SlashMenuList({
  editor,
  variant = 'popover',
  className
}: {
  editor: Editor
  variant?: 'popover' | 'sheet'
  className?: string
}) {
  const session = useSlashSession()
  const platform = useShortcutPlatform()
  const isSheet = variant === 'sheet'
  const hasQuery = Boolean(session && session.query.trim().length > 0)
  const opened = session?.opened ?? null
  const items = session?.items ?? []

  const activeItem = session ? items[session.selectedIndex] : undefined
  const activeId = activeItem ? slashOptionId(activeItem.id) : undefined
  const isEmpty = session !== null && items.length === 0
  const hasEnabledRow = items.some((item) => !item.disabledReason)

  // Written on the element directly: editorProps.attributes would drop Tiptap's role="textbox".
  useEffect(() => {
    if (editor.isDestroyed) return
    const dom = editor.view.dom
    if (activeId) dom.setAttribute('aria-activedescendant', activeId)
    else dom.removeAttribute('aria-activedescendant')
    return () => {
      if (!editor.isDestroyed) {
        editor.view.dom.removeAttribute('aria-activedescendant')
      }
    }
  }, [editor, activeId])

  useEffect(() => {
    if (!activeId) return
    document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  const row = (item: SlashItem, sessionIndex: number) => (
    <SlashCommandRow
      key={item.id}
      item={item}
      sessionIndex={sessionIndex}
      selected={sessionIndex === session?.selectedIndex}
      isSheet={isSheet}
      context={session?.context ?? null}
      platform={platform}
    />
  )

  const renderGroups = () =>
    groupConsecutiveItems(items).map((bucket, bucketIndex) => (
      <div key={`${bucket.group}-${bucketIndex}`}>
        {bucketIndex > 0 && (
          <div role="presentation" className="border-base-300/60 mx-1.5 my-1 border-t" />
        )}
        <div
          role="presentation"
          className="text-base-content/50 px-2.5 pt-1.5 pb-1 text-xs font-medium">
          {GROUP_LABELS[bucket.group]}
        </div>
        {bucket.entries.map(({ item, sessionIndex }) => (
          <Fragment key={item.id}>
            {item.id === 'tableDeleteRow' && (
              <div role="presentation" className="border-base-300/60 mx-1.5 my-1 border-t" />
            )}
            {row(item, sessionIndex)}
          </Fragment>
        ))}
      </div>
    ))

  return (
    <div
      data-testid={session ? 'slash-menu' : undefined}
      className={
        session
          ? twMerge('flex flex-col', !isSheet && 'w-[19.5rem] max-w-[calc(100vw-1rem)]', className)
          : undefined
      }>
      {opened && <SwatchHeader activeLabel={activeItem?.label} />}
      {session && (
        <div
          id={SLASH_LISTBOX_ID}
          role="listbox"
          aria-label={opened ? opened.label : 'Slash commands'}
          hidden={isEmpty}
          className="p-1.5">
          {opened ? (
            <div
              role="presentation"
              className="grid gap-2 p-1"
              style={{ gridTemplateColumns: `repeat(${SLASH_SWATCH_COLUMNS}, minmax(0, 1fr))` }}>
              {items.map((item, sessionIndex) => (
                <SlashSwatchTile
                  key={item.id}
                  item={item}
                  sessionIndex={sessionIndex}
                  selected={sessionIndex === session.selectedIndex}
                  isSheet={isSheet}
                />
              ))}
            </div>
          ) : hasQuery ? (
            items.map(row)
          ) : (
            renderGroups()
          )}
        </div>
      )}
      <div
        role="status"
        aria-live="polite"
        className={isEmpty ? 'text-base-content/55 px-3 py-2.5 text-sm' : 'sr-only'}>
        {isEmpty ? `No results for "${session.query}"` : ''}
      </div>
      {session && !isSheet && hasEnabledRow && (
        <div
          aria-hidden="true"
          data-testid="slash-menu-footer"
          className="border-base-300/60 bg-base-100 text-base-content/50 sticky bottom-0 z-10 flex items-center justify-between border-t px-2.5 py-1.5 text-xs">
          <span>{opened ? '← → Move' : 'Type to filter'}</span>
          <span>{opened ? '↵ Apply · Esc Close' : '↵ Select · Esc Close'}</span>
        </div>
      )}
    </div>
  )
}
