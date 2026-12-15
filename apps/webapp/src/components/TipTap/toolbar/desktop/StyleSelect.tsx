import {
  applyBlockStyle,
  type BlockStyle,
  isHeadingLevel,
  readBlockStyle
} from '@components/TipTap/block-style/blockStyle'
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
}

const buildBodyStyleOptions = (platform: ShortcutPlatform): SelectOption[] => [
  { value: 'p', label: 'Normal text', hint: formatShortcut(SHORTCUTS.normalText, platform) },
  { value: 'subtitle', label: 'Subtitle' },
  { value: '1', label: 'Heading 1', hint: formatShortcut(SHORTCUTS.heading1, platform) },
  { value: '2', label: 'Heading 2', hint: formatShortcut(SHORTCUTS.heading2, platform) },
  { value: '3', label: 'Heading 3', hint: formatShortcut(SHORTCUTS.heading3, platform) },
  { value: '4', label: 'Heading 4', hint: formatShortcut(SHORTCUTS.heading4, platform) },
  { value: '5', label: 'Heading 5', hint: formatShortcut(SHORTCUTS.heading5, platform) },
  { value: '6', label: 'Heading 6', hint: formatShortcut(SHORTCUTS.heading6, platform) }
]

const TITLE_OPTIONS = [{ value: 'title', label: 'Document title' }]

const selectValue = (style: Exclude<BlockStyle, { kind: 'title' }>): string => {
  switch (style.kind) {
    case 'subtitle':
      return 'subtitle'
    case 'heading':
      return String(style.level)
    case 'normal':
      return 'p'
    default: {
      const _exhaustive: never = style
      return _exhaustive
    }
  }
}

const StyleSelect = ({ editor, disabled = false }: StyleSelectProps) => {
  const style = readBlockStyle(editor)
  const platform = useShortcutPlatform()
  const bodyStyleOptions = useMemo(() => buildBodyStyleOptions(platform), [platform])

  const handleChange = useCallback(
    (value: string) => {
      if (disabled || !canDesktopEditorBeEditable()) return
      if (value === 'p') {
        applyBlockStyle(editor, { kind: 'normal' })
        return
      }
      if (value === 'subtitle') {
        applyBlockStyle(editor, { kind: 'subtitle' })
        return
      }
      const level = Number(value)
      if (isHeadingLevel(level)) applyBlockStyle(editor, { kind: 'heading', level })
    },
    [disabled, editor]
  )

  const isTitle = style.kind === 'title'
  const isDisabled = isTitle || disabled

  // Fixed width, so the slot does not grow with the label (Normal text vs Heading 1).
  // The first line is always the Title: a disabled one-option Select shows the lock.
  // Select takes no ref, so the span is the Tooltip anchor. On the Title line or when
  // editing is locked the disabled trigger drops pointer events, so hover reaches the span.
  return (
    <div className="w-40 max-w-40 min-w-0 shrink-0">
      <Tooltip
        title={
          isTitle
            ? 'Document name — always the first line'
            : `Styles (${formatShortcut(SHORTCUTS.stylesRange, platform)})`
        }
        placement="top">
        <span className="block w-full min-w-0">
          <Select
            value={isTitle ? 'title' : selectValue(style)}
            onChange={handleChange}
            options={isTitle ? TITLE_OPTIONS : bodyStyleOptions}
            disabled={isDisabled}
            ghost
            size="sm"
            aria-label="Block style"
            wrapperClassName={twMerge(
              'w-full min-w-0 max-w-full',
              isDisabled && 'pointer-events-none'
            )}
            className={twMerge('min-w-0', style.kind !== 'normal' && 'is-active')}
          />
        </span>
      </Tooltip>
    </div>
  )
}

export default StyleSelect
