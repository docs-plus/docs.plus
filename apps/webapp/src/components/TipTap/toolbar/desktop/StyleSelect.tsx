import {
  applyBlockStyle,
  BLOCK_STYLES,
  blockStyleLabel,
  readBlockStyle
} from '@components/TipTap/block-style/blockStyle'
import { menuArrowClassName } from '@components/ui/MenuArrow'
import Select, { type SelectOption } from '@components/ui/Select'
import { Tooltip } from '@components/ui/Tooltip'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { canDesktopEditorBeEditable } from '@services/desktopReadingMode'
import { Editor } from '@tiptap/core'
import { formatShortcut, type ShortcutPlatform, SHORTCUTS } from '@utils/shortcuts'
import { twMerge } from '@utils/twMerge'
import { useCallback, useMemo } from 'react'

interface StyleSelectProps {
  editor: Editor
  disabled?: boolean
  /** The narrow slot of a folded toolbar. */
  compact?: boolean
}

const buildStyleOptions = (platform: ShortcutPlatform): SelectOption[] =>
  BLOCK_STYLES.map(({ style, icon }) => {
    const label = blockStyleLabel(style)
    const chord =
      style.kind === 'heading'
        ? SHORTCUTS[`heading${style.level}`]
        : style.kind === 'normal'
          ? SHORTCUTS.normalText
          : undefined
    return {
      value: label,
      label,
      icon,
      disabled: style.kind === 'title',
      dividerBefore: style.kind === 'normal',
      hint: chord && formatShortcut(chord, platform)
    }
  })

const StyleSelect = ({ editor, disabled = false, compact = false }: StyleSelectProps) => {
  const style = readBlockStyle(editor)
  const platform = useShortcutPlatform()
  const styleOptions = useMemo(() => buildStyleOptions(platform), [platform])

  const handleChange = useCallback(
    (value: string) => {
      if (disabled || !canDesktopEditorBeEditable()) return
      const next = BLOCK_STYLES.find(({ style }) => blockStyleLabel(style) === value)?.style
      if (next && next.kind !== 'title') applyBlockStyle(editor, next)
    },
    [disabled, editor]
  )

  const isTitle = style.kind === 'title'
  const isDisabled = isTitle || disabled

  // Fixed width, so the slot does not grow with the label (Normal text vs Heading 1).
  // The first line is always the Title: a disabled Select shows the lock.
  // Select takes no ref, so the span is the Tooltip anchor. On the Title line or when
  // editing is locked the disabled trigger drops pointer events, so hover reaches the span.
  return (
    <div className={twMerge('w-40 max-w-40 min-w-0 shrink-0', compact && 'w-32 max-w-32')}>
      <Tooltip
        title={
          isTitle
            ? 'Document name — always the first line'
            : `Styles (${formatShortcut(SHORTCUTS.stylesRange, platform)})`
        }
        placement="top">
        <span className="block w-full min-w-0">
          <Select
            value={blockStyleLabel(style)}
            onChange={handleChange}
            options={styleOptions}
            disabled={isDisabled}
            ghost
            size="sm"
            maxHeight={360}
            // `size-3.5` is the 14px menu arrow; the Select draws 16px.
            arrowClassName={twMerge(menuArrowClassName, 'size-3.5')}
            // Grows past 200px when a Windows hint would cut the label.
            dropdownClassName="line-icons !min-w-50"
            aria-label="Block style"
            wrapperClassName={twMerge(
              'w-full min-w-0 max-w-full',
              isDisabled && 'pointer-events-none'
            )}
            // The narrow slot cuts "Document title" at the default padding.
            className={twMerge(
              'min-w-0 gap-1',
              compact && 'px-2',
              style.kind !== 'normal' && 'is-active'
            )}
          />
        </span>
      </Tooltip>
    </div>
  )
}

export default StyleSelect
