import { useShortcutPlatform } from '@hooks/useShortcutHint'
import type { Editor } from '@tiptap/core'
import { formatShortcut } from '@utils/shortcuts'
import { twMerge } from '@utils/twMerge'
import { type CSSProperties, type ReactNode, useEffect, useMemo } from 'react'

import {
  getSlashGroupLabel,
  pickSlashIndex,
  selectSlashIndex,
  SLASH_LISTBOX_ID,
  type SlashGroup,
  type SlashItem,
  slashOptionId,
  type SlashSwatch,
  useSlashSession
} from './slashMenuCore'

type IndexedSlashItem = {
  item: SlashItem
  sessionIndex: number
}

type SlashGroupBucket = {
  group: SlashGroup
  entries: IndexedSlashItem[]
}

function groupConsecutiveEntries(entries: IndexedSlashItem[]): SlashGroupBucket[] {
  const buckets: SlashGroupBucket[] = []
  for (const entry of entries) {
    const group: SlashGroup = entry.item.group ?? 'blocks'
    const last = buckets[buckets.length - 1]
    if (last && last.group === group) {
      last.entries.push(entry)
    } else {
      buckets.push({ group, entries: [entry] })
    }
  }
  return buckets
}

function swatchPresentation(swatch: SlashSwatch): {
  style: CSSProperties | undefined
  glyph: string
  isHighlightFill: boolean
  isDefaultHighlight: boolean
  isDefaultText: boolean
} {
  const isHighlight = swatch.kind === 'highlight'
  const style: CSSProperties | undefined = swatch.color
    ? isHighlight
      ? { backgroundColor: `var(--prose-bg-${swatch.color})` }
      : { color: `var(--prose-fg-${swatch.color})` }
    : undefined
  return {
    style,
    glyph: isHighlight && !swatch.color ? '⊘' : 'A',
    isHighlightFill: isHighlight && Boolean(swatch.color),
    isDefaultHighlight: isHighlight && !swatch.color,
    isDefaultText: !isHighlight && !swatch.color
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
      aria-label={ariaLabel}
      title={title}
      tabIndex={-1}
      data-testid="slash-menu-option"
      data-slash-item={item.id}
      onMouseEnter={() => selectSlashIndex(sessionIndex)}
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
      className={twMerge(
        'rounded-selector border-base-content/12 inline-flex size-6 shrink-0 items-center justify-center border text-xs font-semibold',
        view.isHighlightFill
          ? 'text-base-content'
          : view.isDefaultHighlight
            ? 'bg-base-100 text-base-content/55'
            : 'bg-base-100',
        view.isDefaultText && 'text-base-content'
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
        'rounded-selector border-base-content/12 inline-flex cursor-pointer items-center justify-center border text-xs font-semibold transition-colors duration-100',
        isSheet ? 'min-h-10 w-full text-sm' : 'h-[1.625rem] w-full',
        view.isHighlightFill
          ? 'text-base-content'
          : view.isDefaultHighlight
            ? 'bg-base-100 text-base-content/55 hover:bg-base-200'
            : 'bg-base-100 hover:bg-base-200',
        view.isDefaultText && 'text-base-content',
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
  showMarkdownHints,
  platform
}: {
  item: SlashItem
  sessionIndex: number
  selected: boolean
  isSheet: boolean
  showMarkdownHints: boolean
  platform: ReturnType<typeof useShortcutPlatform>
}) {
  const Icon = item.icon

  if (item.swatch) {
    return (
      <SlashOptionButton
        item={item}
        sessionIndex={sessionIndex}
        selected={selected}
        className={twMerge(
          'rounded-selector text-base-content flex w-full cursor-pointer items-center gap-2.5 px-2 text-left transition-colors duration-100',
          isSheet ? 'min-h-11 py-2' : 'min-h-[2.125rem] py-1',
          selected ? 'bg-base-200' : 'hover:bg-base-200'
        )}>
        <SwatchGlyph swatch={item.swatch} />
        <span
          data-testid="slash-menu-option-label"
          className="shrink-0 text-[0.8125rem] leading-[1.125rem] font-medium">
          {item.label}
        </span>
        {item.subtitle && (
          <span className="text-base-content/50 min-w-0 flex-1 truncate text-right text-xs">
            {item.subtitle}
          </span>
        )}
      </SlashOptionButton>
    )
  }

  return (
    <SlashOptionButton
      item={item}
      sessionIndex={sessionIndex}
      selected={selected}
      className={twMerge(
        'rounded-selector text-base-content flex w-full cursor-pointer items-center gap-2.5 px-2 py-1.5 text-left transition-colors duration-100',
        isSheet && 'min-h-11 py-2',
        selected ? 'bg-base-200' : 'hover:bg-base-200'
      )}>
      <span
        aria-hidden="true"
        className="rounded-field border-base-content/10 bg-base-100 text-base-content/70 inline-flex size-[1.875rem] shrink-0 items-center justify-center border">
        {item.glyph ? (
          <span className="text-xs font-semibold tracking-tight">{item.glyph}</span>
        ) : (
          <Icon size={15} aria-hidden="true" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span
          data-testid="slash-menu-option-label"
          className="block truncate text-[0.8125rem] leading-[1.125rem] font-medium">
          {item.label}
        </span>
        {item.subtitle && (
          <span className="text-base-content/55 block truncate text-xs leading-4">
            {item.subtitle}
          </span>
        )}
      </span>
      {!isSheet && item.shortcut ? (
        <kbd
          aria-hidden="true"
          className="rounded-field border-base-300/90 text-base-content/55 shrink-0 border px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none">
          {formatShortcut(item.shortcut, platform)}
        </kbd>
      ) : !isSheet && showMarkdownHints && item.markdownHint ? (
        <span aria-hidden="true" className="text-base-content/45 shrink-0 font-mono text-xs">
          {item.markdownHint}
        </span>
      ) : null}
    </SlashOptionButton>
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
  const categoryFilter = session?.categoryFilter ?? 'all'

  const visibleEntries = useMemo<IndexedSlashItem[]>(
    () => (session ? session.items.map((item, sessionIndex) => ({ item, sessionIndex })) : []),
    [session]
  )

  const groupedBuckets = useMemo(
    () => (hasQuery ? [] : groupConsecutiveEntries(visibleEntries)),
    [hasQuery, visibleEntries]
  )

  const activeItem = session?.items[session.selectedIndex]
  const activeId = activeItem ? slashOptionId(activeItem.id) : undefined
  const isEmpty = session !== null && visibleEntries.length === 0
  const showMarkdownHints = !isSheet && Boolean(session?.context?.isTopLevelParagraph)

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

  return (
    <div
      data-testid={session ? 'slash-menu' : undefined}
      className={
        session
          ? twMerge('flex flex-col', !isSheet && 'w-[19.5rem] max-w-[calc(100vw-1rem)]', className)
          : undefined
      }>
      {session && (
        <div
          id={SLASH_LISTBOX_ID}
          role="listbox"
          aria-label="Slash commands"
          hidden={isEmpty}
          className="p-1.5">
          {hasQuery
            ? visibleEntries.map(({ item, sessionIndex }) => (
                <SlashCommandRow
                  key={item.id}
                  item={item}
                  sessionIndex={sessionIndex}
                  selected={sessionIndex === session.selectedIndex}
                  isSheet={isSheet}
                  showMarkdownHints={showMarkdownHints}
                  platform={platform}
                />
              ))
            : groupedBuckets.map((bucket, bucketIndex) => {
                const isCompactSwatchGroup =
                  (bucket.group === 'textColor' || bucket.group === 'highlight') &&
                  !(isSheet && (categoryFilter === 'color' || categoryFilter === 'highlight'))
                const activeInBucket = isCompactSwatchGroup
                  ? bucket.entries.find((entry) => entry.sessionIndex === session.selectedIndex)
                  : undefined

                return (
                  <div key={`${bucket.group}-${bucketIndex}`}>
                    {bucketIndex > 0 && (
                      <div
                        role="presentation"
                        className="border-base-300/60 mx-1.5 my-1 border-t"
                      />
                    )}
                    <div
                      role="presentation"
                      className="text-base-content/50 flex items-center justify-between gap-2 px-2 pt-1.5 pb-1 text-xs font-medium">
                      <span>{getSlashGroupLabel(bucket.group, session.context)}</span>
                      {activeInBucket && (
                        <span className="text-base-content/60 truncate font-normal">
                          {activeInBucket.item.label}
                        </span>
                      )}
                    </div>
                    {isCompactSwatchGroup ? (
                      <div
                        className={twMerge(
                          'grid px-1.5 pb-1',
                          isSheet ? 'grid-cols-5 gap-1.5 pb-1.5' : 'grid-cols-9 gap-1'
                        )}>
                        {bucket.entries.map(({ item, sessionIndex }) => (
                          <SlashSwatchTile
                            key={item.id}
                            item={item}
                            sessionIndex={sessionIndex}
                            selected={sessionIndex === session.selectedIndex}
                            isSheet={isSheet}
                          />
                        ))}
                      </div>
                    ) : (
                      bucket.entries.map(({ item, sessionIndex }) => (
                        <SlashCommandRow
                          key={item.id}
                          item={item}
                          sessionIndex={sessionIndex}
                          selected={sessionIndex === session.selectedIndex}
                          isSheet={isSheet}
                          showMarkdownHints={showMarkdownHints}
                          platform={platform}
                        />
                      ))
                    )}
                  </div>
                )
              })}
        </div>
      )}
      <div
        role="status"
        aria-live="polite"
        className={isEmpty ? 'text-base-content/55 px-3 py-2.5 text-sm' : 'sr-only'}>
        {isEmpty ? 'No results' : ''}
      </div>
      {session && !isSheet && !isEmpty && (
        <div
          aria-hidden="true"
          className="border-base-300/60 bg-base-100 text-base-content/50 sticky bottom-0 z-10 flex items-center justify-between border-t px-2.5 py-1.5 text-xs">
          <span>↑↓ Navigate · ↵ Select</span>
          <span>Esc Close</span>
        </div>
      )}
    </div>
  )
}
