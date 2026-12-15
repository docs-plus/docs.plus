import { formatCappedCount } from '@utils/formatCappedCount'
import { twMerge } from '@utils/twMerge'
import { type KeyboardEvent, useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import type { IconType } from 'react-icons'

import type { UnreadBadgeVariant } from './UnreadBadge'

export type PanelTabOption<T extends string = string> = {
  label: T
  count?: number
  /** Tier 2 calm `'tint'` (default) or Tier 1 `'error'` for direct interrupts only. */
  countVariant?: UnreadBadgeVariant
  /** A leading glyph; `null` color follows the tab's text. */
  icon?: { component: IconType; color: string | null }
}

type PanelTabBarProps<T extends string> = {
  tabs: readonly PanelTabOption<T>[]
  activeTab: T
  onSelect: (tab: T) => void
  capitalize?: boolean
  /** Replaces the panel inset, e.g. `p-0` inside a card. */
  className?: string
  /** Shared prefix so a sibling `role="tabpanel"` can wire `aria-labelledby`. */
  idPrefix?: string
  /** Id of the controlled `role="tabpanel"` element. */
  panelId?: string
  /** Enforces 44px (`min-h-11`) touch targets (mobile sheets). */
  touchTarget?: boolean
  /** `'segmented'` (default, L1 popovers) or `'underline'` (flush inspector tabs). */
  variant?: 'segmented' | 'underline'
}

type IndicatorRect = { left: number; width: number }

function tabAriaLabel(label: string, count?: number): string {
  if (!count || count <= 0) return label
  return `${label}, ${formatCappedCount(count)}`
}

function TabCountBadge({
  count,
  isActive,
  variant = 'tint'
}: {
  count: number
  isActive: boolean
  variant?: UnreadBadgeVariant
}) {
  return (
    <span
      aria-hidden
      className={twMerge(
        'badge badge-xs animate-badge-entry absolute -top-2.5 left-full ml-0.5 min-h-4 min-w-4 -translate-y-px rounded-full border-0 px-1 text-[10px] leading-none font-semibold tabular-nums ring-2',
        variant === 'error'
          ? 'badge-error text-error-content'
          : 'bg-[var(--unread-bg)] text-[var(--primary-ink)] shadow-[var(--unread-ring)]',
        isActive ? 'ring-base-100' : 'ring-base-300'
      )}>
      {formatCappedCount(count)}
    </span>
  )
}

export function PanelTabBar<T extends string>({
  tabs,
  activeTab,
  onSelect,
  capitalize = false,
  className,
  idPrefix,
  panelId,
  touchTarget = false,
  variant = 'segmented'
}: PanelTabBarProps<T>) {
  const generatedPrefix = useId()
  const prefix = idPrefix ?? generatedPrefix
  const trackRef = useRef<HTMLDivElement>(null)
  const tabRefs = useRef(new Map<T, HTMLButtonElement>())
  const [indicator, setIndicator] = useState<IndicatorRect | null>(null)

  const measureIndicator = useCallback(() => {
    const track = trackRef.current
    const activeEl = tabRefs.current.get(activeTab)
    if (!track || !activeEl) return

    const trackRect = track.getBoundingClientRect()
    const tabRect = activeEl.getBoundingClientRect()
    setIndicator({
      left: tabRect.left - trackRect.left,
      width: tabRect.width
    })
  }, [activeTab])

  useLayoutEffect(() => {
    measureIndicator()
    const track = trackRef.current
    if (!track) return

    const observer = new ResizeObserver(measureIndicator)
    observer.observe(track)
    for (const el of tabRefs.current.values()) observer.observe(el)

    return () => observer.disconnect()
  }, [measureIndicator, tabs])

  const setTabRef = (label: T) => (el: HTMLButtonElement | null) => {
    if (el) tabRefs.current.set(label, el)
    else tabRefs.current.delete(label)
  }

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
      if (tabs.length === 0) return
      let nextIndex: number | null = null
      switch (event.key) {
        case 'ArrowRight':
          nextIndex = (index + 1) % tabs.length
          break
        case 'ArrowLeft':
          nextIndex = (index - 1 + tabs.length) % tabs.length
          break
        case 'Home':
          nextIndex = 0
          break
        case 'End':
          nextIndex = tabs.length - 1
          break
        default:
          return
      }
      event.preventDefault()
      const nextTab = tabs[nextIndex]
      if (!nextTab) return
      onSelect(nextTab.label)
      tabRefs.current.get(nextTab.label)?.focus()
    },
    [tabs, onSelect]
  )

  // Sentence case ("In progress"); the label span is a flex item, so `::first-letter` applies.
  const labelClass = capitalize ? 'first-letter:uppercase' : undefined
  const isUnderline = variant === 'underline'

  return (
    <div
      className={twMerge(
        isUnderline
          ? 'border-base-300/60 shrink-0 overflow-visible border-b px-4 py-0'
          : 'shrink-0 overflow-visible px-4 py-2.5',
        className
      )}>
      <div
        ref={trackRef}
        role="tablist"
        className={
          isUnderline
            ? 'relative flex w-full items-stretch gap-4 overflow-visible'
            : 'bg-base-300 rounded-box relative flex w-full overflow-visible p-1'
        }>
        {indicator && (
          <span
            aria-hidden
            className={
              isUnderline
                ? 'bg-primary pointer-events-none absolute bottom-0 h-0.5 rounded-full motion-safe:transition-[left,width] motion-safe:duration-200 motion-safe:ease-out'
                : 'bg-base-100 rounded-field pointer-events-none absolute top-1 bottom-1 shadow-sm motion-safe:transition-[left,width] motion-safe:duration-200 motion-safe:ease-out'
            }
            style={{ left: indicator.left, width: indicator.width }}
          />
        )}
        {tabs.map((tab, index) => {
          const isActive = activeTab === tab.label
          const count = tab.count

          return (
            <button
              key={tab.label}
              id={`${prefix}-tab-${index}`}
              ref={setTabRef(tab.label)}
              type="button"
              role="tab"
              tabIndex={isActive ? 0 : -1}
              aria-selected={isActive}
              aria-controls={panelId}
              aria-label={tabAriaLabel(tab.label, count)}
              onClick={() => onSelect(tab.label)}
              onKeyDown={(e) => handleKeyDown(e, index)}
              className={twMerge(
                isUnderline
                  ? 'focus-visible:ring-primary relative z-10 flex items-center justify-center rounded-t-sm px-0.5 py-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-200 focus-visible:ring-2 focus-visible:outline-none'
                  : 'rounded-field focus-visible:ring-primary relative z-10 flex flex-1 items-center justify-center px-2 py-1.5 text-sm font-medium whitespace-nowrap transition-colors duration-200 focus-visible:ring-2 focus-visible:outline-none',
                touchTarget
                  ? 'min-h-11'
                  : isUnderline
                    ? 'min-h-9 pointer-coarse:min-h-11'
                    : 'min-h-9 max-md:min-h-11',
                isActive
                  ? 'text-base-content font-semibold'
                  : 'text-base-content/60 hover:text-base-content'
              )}>
              <span className="relative inline-flex items-center gap-1.5">
                {tab.icon && (
                  <tab.icon.component
                    size={14}
                    aria-hidden
                    className="shrink-0"
                    style={tab.icon.color ? { color: tab.icon.color } : undefined}
                  />
                )}
                <span className={labelClass}>{tab.label}</span>
                {count !== undefined &&
                  count > 0 &&
                  (isUnderline ? (
                    <span
                      aria-hidden
                      className="text-base-content/50 text-xs font-medium tabular-nums">
                      {formatCappedCount(count)}
                    </span>
                  ) : (
                    <TabCountBadge count={count} isActive={isActive} variant={tab.countVariant} />
                  ))}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
