import { twMerge } from '@utils/twMerge'
import { forwardRef, type HTMLAttributes } from 'react'

export type ResizeHandleOrientation = 'horizontal' | 'vertical'
export type ResizeHandleEdge = 'right' | 'left'

export interface ResizeHandleProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'onMouseDown' | 'onPointerDown' | 'onKeyDown'
> {
  orientation: ResizeHandleOrientation
  /** For vertical sashes: `'right'` straddles a zero-width split (TOC); `'left'` sits flush on panel left edge (Right Dock). */
  edge?: ResizeHandleEdge
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void
  onMouseDown?: (e: React.MouseEvent<HTMLDivElement>) => void
  isResizing?: boolean
  /** Current pixel size; pair with `valueMin`, `valueMax`, and `onValueChange` to enable WAI-ARIA keyboard resizing. */
  valueNow?: number
  valueMin?: number
  valueMax?: number
  valueText?: string
  /** Keyboard step in pixels (default 16; Shift uses 3×). */
  keyboardStep?: number
  /** Inverts ArrowLeft/ArrowRight for panels anchored on the right edge (Right Dock). */
  invertArrows?: boolean
  onValueChange?: (nextValue: number) => void
  className?: string
}

const DEFAULT_KEYBOARD_STEP = 16

/**
 * VS Code-style sash: straddles the split; one divider (idle hairline → primary on hover/focus/drag).
 * Opts into WAI-ARIA Window Splitter keyboard resizing (`tabIndex={0}` + Arrow/Home/End keys)
 * whenever `valueNow`, `valueMin`, `valueMax`, and `onValueChange` are supplied.
 */
const ResizeHandle = forwardRef<HTMLDivElement, ResizeHandleProps>(
  (
    {
      orientation,
      edge = 'right',
      onPointerDown,
      onMouseDown,
      isResizing = false,
      valueNow,
      valueMin,
      valueMax,
      valueText,
      keyboardStep = DEFAULT_KEYBOARD_STEP,
      invertArrows = false,
      onValueChange,
      className,
      ...rest
    },
    ref
  ) => {
    const isVertical = orientation === 'vertical'
    const isLeftEdge = isVertical && edge === 'left'
    const active = isResizing
    const keyboardEnabled =
      onValueChange != null && valueNow != null && valueMin != null && valueMax != null

    const roundedNow = valueNow != null ? Math.round(valueNow) : undefined
    const roundedMin = valueMin != null ? Math.round(valueMin) : undefined
    const roundedMax = valueMax != null ? Math.round(valueMax) : undefined

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!keyboardEnabled || roundedNow == null || roundedMin == null || roundedMax == null) return
      if (event.metaKey || event.ctrlKey || event.altKey) return

      const step = keyboardStep * (event.shiftKey ? 3 : 1)
      let next: number | null = null

      if (event.key === 'Home') {
        next = roundedMin
      } else if (event.key === 'End') {
        next = roundedMax
      } else if (isVertical) {
        if (event.key === 'ArrowRight') {
          next = roundedNow + (invertArrows ? -step : step)
        } else if (event.key === 'ArrowLeft') {
          next = roundedNow + (invertArrows ? step : -step)
        }
      } else if (event.key === 'ArrowUp') {
        next = roundedNow + step
      } else if (event.key === 'ArrowDown') {
        next = roundedNow - step
      }

      if (next === null) return
      event.preventDefault()
      const clamped = Math.min(roundedMax, Math.max(roundedMin, next))
      onValueChange(clamped)
    }

    const sashLine = [
      "after:pointer-events-none after:absolute after:content-['']",
      'motion-safe:after:transition-[width,height,background-color,opacity] motion-safe:after:duration-150',
      active
        ? 'after:bg-[var(--resize-sash-hover)]'
        : 'after:bg-[var(--resize-sash-idle)] hover:after:bg-[var(--resize-sash-hover)] focus-visible:after:bg-[var(--resize-sash-hover)]'
    ]

    return (
      <div
        ref={ref}
        onPointerDown={onPointerDown}
        onMouseDown={onMouseDown}
        onKeyDown={keyboardEnabled ? handleKeyDown : undefined}
        tabIndex={keyboardEnabled ? 0 : undefined}
        className={twMerge(
          'absolute touch-none select-none focus-visible:outline-none [@media(pointer:coarse)]:[--resize-sash-hit:16px]',
          isVertical && [
            'top-0 h-full w-[var(--resize-sash-hit)] cursor-col-resize',
            isLeftEdge
              ? // Flush inside panel left edge so the hit area never steals `.editorWrapper`'s 6px scrollbar.
                'left-0 after:top-0 after:left-0 after:h-full after:w-[var(--border,1px)]'
              : // Anchor at the split and grow into the editor column. A centered hairline loses
                // half its width under the TOC rail (z-42 over z-41), and reads thinner than the chat sash.
                'right-[calc(var(--resize-sash-hit)/-2)] after:top-0 after:left-1/2 after:h-full after:w-[var(--border,1px)] after:translate-x-0',
            active
              ? 'after:w-[var(--resize-sash-size)]'
              : 'hover:after:w-[var(--resize-sash-size)] focus-visible:after:w-[var(--resize-sash-size)]',
            ...sashLine
          ],
          !isVertical && [
            'top-[calc(var(--resize-sash-hit)/-2)] left-0 h-[var(--resize-sash-hit)] w-full cursor-row-resize',
            'after:bottom-1/2 after:left-0 after:h-[var(--border,1px)] after:w-full',
            active
              ? 'after:h-[var(--resize-sash-size)]'
              : 'hover:after:h-[var(--resize-sash-size)] focus-visible:after:h-[var(--resize-sash-size)]',
            ...sashLine
          ],
          className
        )}
        role="separator"
        aria-orientation={isVertical ? 'vertical' : 'horizontal'}
        aria-valuenow={keyboardEnabled ? roundedNow : undefined}
        aria-valuemin={keyboardEnabled ? roundedMin : undefined}
        aria-valuemax={keyboardEnabled ? roundedMax : undefined}
        aria-valuetext={
          active ? 'Resizing' : keyboardEnabled ? (valueText ?? `${roundedNow} pixels`) : undefined
        }
        {...rest}
      />
    )
  }
)

ResizeHandle.displayName = 'ResizeHandle'

export default ResizeHandle
