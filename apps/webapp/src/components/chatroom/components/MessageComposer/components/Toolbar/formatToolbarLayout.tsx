import type { Placement } from '@floating-ui/react'
import { Icons } from '@icons'
import type { ChainedCommands } from '@tiptap/core'
import { type ShortcutBinding, SHORTCUTS } from '@utils/shortcuts'
import type { ComponentType } from 'react'
import type { IconType } from 'react-icons'

import { useMessageComposer } from '../../hooks/useMessageComposer'
import { MentionButton } from '../Actions/ActionButtons/MentionButton'
import Button from '../ui/Button'
import { HyperlinkButton } from './HyperlinkButton'

export type FormatButtonProps = {
  size: number
  className?: string
  tooltipPosition?: Placement
}

type FormatToggle = {
  name: string
  Icon: IconType
  label: string
  shortcut?: ShortcutBinding
  /** The mark or node name passed to `editor.isActive`. */
  type: string
  run: (chain: ChainedCommands) => ChainedCommands
}

function makeFormatToggle({ name, Icon, label, shortcut, type, run }: FormatToggle) {
  const FormatToggleButton = ({ size, ...props }: FormatButtonProps) => {
    const { editor } = useMessageComposer()
    const active = Boolean(editor?.isActive(type))

    return (
      <Button
        onPress={() => editor && run(editor.chain().focus()).run()}
        isActive={active}
        aria-label={label}
        aria-pressed={active}
        tooltip={label}
        shortcut={shortcut}
        {...props}>
        <Icon size={size} className="pointer-events-none shrink-0 stroke-[1.75]" />
      </Button>
    )
  }
  FormatToggleButton.displayName = name
  return FormatToggleButton
}

const ClearFormattingButton = ({ size, ...props }: FormatButtonProps) => {
  const { editor } = useMessageComposer()

  return (
    <Button
      onPress={() => editor?.chain().focus().clearFormatting().run()}
      disabled={!editor?.can().clearFormatting()}
      aria-label="Clear formatting"
      tooltip="Clear formatting"
      shortcut={SHORTCUTS.clearFormatting}
      {...props}>
      <Icons.clearFormatting size={size} className="pointer-events-none shrink-0 stroke-[1.75]" />
    </Button>
  )
}
ClearFormattingButton.displayName = 'ClearFormattingButton'

export const FORMAT_TOOLBAR_GROUPS: ComponentType<FormatButtonProps>[][] = [
  [
    makeFormatToggle({
      name: 'BoldButton',
      Icon: Icons.bold,
      label: 'Bold',
      shortcut: SHORTCUTS.bold,
      type: 'bold',
      run: (chain) => chain.toggleBold()
    }),
    makeFormatToggle({
      name: 'ItalicButton',
      Icon: Icons.italic,
      label: 'Italic',
      shortcut: SHORTCUTS.italic,
      type: 'italic',
      run: (chain) => chain.toggleItalic()
    }),
    makeFormatToggle({
      name: 'StrikethroughButton',
      Icon: Icons.strikethrough,
      label: 'Strikethrough',
      shortcut: SHORTCUTS.strike,
      type: 'strike',
      run: (chain) => chain.toggleStrike()
    }),
    makeFormatToggle({
      name: 'CodeButton',
      Icon: Icons.code,
      label: 'Inline code',
      shortcut: SHORTCUTS.inlineCode,
      type: 'inlineCode',
      run: (chain) => chain.toggleInlineCode()
    })
  ],
  [HyperlinkButton, MentionButton],
  [
    makeFormatToggle({
      name: 'BulletListButton',
      Icon: Icons.bulletList,
      label: 'Bullet list',
      shortcut: SHORTCUTS.bulletList,
      type: 'bulletList',
      run: (chain) => chain.toggleBulletList()
    }),
    makeFormatToggle({
      name: 'OrderedListButton',
      Icon: Icons.orderedList,
      label: 'Numbered list',
      shortcut: SHORTCUTS.orderedList,
      type: 'orderedList',
      run: (chain) => chain.toggleOrderedList()
    })
  ],
  [
    makeFormatToggle({
      name: 'BlockquoteButton',
      Icon: Icons.blockquote,
      label: 'Blockquote',
      shortcut: SHORTCUTS.blockquote,
      type: 'blockquote',
      run: (chain) => chain.toggleBlockquote()
    }),
    makeFormatToggle({
      name: 'CodeBlockButton',
      Icon: Icons.codeBlock,
      label: 'Code block',
      shortcut: SHORTCUTS.codeBlock,
      type: 'codeBlock',
      run: (chain) => chain.toggleCodeBlock()
    })
  ],
  [ClearFormattingButton]
]

export const FORMAT_TOOLBAR_FLAT = FORMAT_TOOLBAR_GROUPS.flat()

export function formatToolbarButtonKey(
  Button: ComponentType<FormatButtonProps>,
  index: number
): string {
  return Button.displayName ?? Button.name ?? `format-${index}`
}
