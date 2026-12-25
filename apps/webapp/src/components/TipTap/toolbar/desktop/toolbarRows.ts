import {
  canInsertBlock,
  INSERT_BLOCKS,
  insertBlock,
  TABLE_ACTIONS
} from '@components/TipTap/slash/slashMenuCore'
import { Icons } from '@icons'
import { canDesktopEditorBeEditable, setDesktopPadMode } from '@services/desktopReadingMode'
import { openPadSurface } from '@services/padSurfaceOpener'
import type { PadMode } from '@stores'
import type { Editor } from '@tiptap/core'
import { type ShortcutChord, SHORTCUTS } from '@utils/shortcuts'
import type { IconType } from 'react-icons'

import { isCodeBlockActive, MARK_BUTTONS, toggleCodeBlock } from '../formatCommands'
import type { ToolbarMenuRow } from '../ToolbarMenuRows'
import type { ToolbarStage } from './toolbarStages'

export const runEditCommand = (command: () => void) => {
  if (!canDesktopEditorBeEditable()) return
  command()
}

const PAD_MODES = [
  { mode: 'editing', label: 'Editing', shortcut: SHORTCUTS.editingMode, icon: Icons.pencil },
  { mode: 'viewing', label: 'Viewing', shortcut: SHORTCUTS.viewingMode, icon: Icons.bookOpen }
] as const

export const padModeRows = (padMode: PadMode): ToolbarMenuRow[] =>
  PAD_MODES.map(({ mode, ...row }) => ({
    ...row,
    testId: `pad-mode-${mode}`,
    role: 'menuitemradio',
    checked: padMode === mode,
    action: () => setDesktopPadMode(mode)
  }))

export const historyRows = (
  editor: Editor,
  state: { editingLocked: boolean; canUndo: boolean; canRedo: boolean }
): ToolbarMenuRow[] => {
  const runHistory = (command: () => void) =>
    runEditCommand(() => {
      editor.commands.focus(null, { scrollIntoView: false })
      command()
    })

  return [
    {
      testId: 'toolbar-undo',
      label: 'Undo',
      shortcut: SHORTCUTS.undo,
      icon: Icons.undo,
      role: 'menuitem',
      disabled: state.editingLocked || !state.canUndo,
      action: () => runHistory(() => editor.commands.undo())
    },
    {
      testId: 'toolbar-redo',
      label: 'Redo',
      shortcut: SHORTCUTS.redo,
      icon: Icons.redo,
      role: 'menuitem',
      disabled: state.editingLocked || !state.canRedo,
      action: () => runHistory(() => editor.commands.redo())
    }
  ]
}

const MARK_FOLD_STAGE: Record<(typeof MARK_BUTTONS)[number]['type'], ToolbarStage> = {
  bold: 4,
  italic: 4,
  underline: 4,
  strike: 2,
  highlight: 2
}

/** The marks still in the bar at this stage, and the marks that More holds. */
export const markRows = (editor: Editor, stage: ToolbarStage) => {
  const rows = (folded: boolean) =>
    MARK_BUTTONS.filter((mark) => stage >= MARK_FOLD_STAGE[mark.type] === folded).map(
      ({ type, label, shortcut, icon, run }): ToolbarMenuRow => ({
        testId: `toolbar-${type}`,
        label,
        shortcut,
        icon,
        role: 'menuitemcheckbox',
        checked: editor.isActive(type),
        action: () => runEditCommand(() => run(editor))
      })
    )
  return { inBar: rows(false), folded: rows(true) }
}

export const listRows = (editor: Editor): ToolbarMenuRow[] => {
  const row = (
    value: string,
    label: string,
    shortcut: ShortcutChord,
    icon: IconType,
    testId: string,
    toggle: () => void
  ): ToolbarMenuRow => ({
    testId,
    label,
    shortcut,
    icon,
    role: 'menuitemradio',
    checked: editor.isActive(value),
    action: () => runEditCommand(toggle)
  })

  return [
    row(
      'bulletList',
      'Bullet list',
      SHORTCUTS.bulletList,
      Icons.bulletList,
      'toolbar-bullet-list',
      () => editor.chain().focus().toggleBulletList().run()
    ),
    row(
      'orderedList',
      'Numbered list',
      SHORTCUTS.orderedList,
      Icons.orderedList,
      'toolbar-ordered-list',
      () => editor.chain().focus().toggleOrderedList().run()
    ),
    row('taskList', 'Task list', SHORTCUTS.taskList, Icons.taskList, 'toolbar-task-list', () =>
      editor.chain().focus().toggleTaskList().run()
    )
  ]
}

export const indentRows = (editor: Editor): ToolbarMenuRow[] => [
  {
    testId: 'toolbar-indent',
    label: 'Indent',
    icon: Icons.indent,
    role: 'menuitem',
    disabled: () => !editor.can().indentListItems(),
    action: () => runEditCommand(() => editor.chain().focus().indentListItems().run())
  },
  {
    testId: 'toolbar-outdent',
    label: 'Outdent',
    icon: Icons.outdent,
    role: 'menuitem',
    disabled: () => !editor.can().outdentListItems(),
    action: () => runEditCommand(() => editor.chain().focus().outdentListItems().run())
  }
]

export const quoteRow = (editor: Editor): ToolbarMenuRow => ({
  testId: 'toolbar-blockquote',
  label: 'Quote',
  shortcut: SHORTCUTS.blockquote,
  icon: Icons.blockquote,
  role: 'menuitemcheckbox',
  checked: editor.isActive('blockquote'),
  action: () => runEditCommand(() => editor.chain().focus().toggleBlockquote().run())
})

export const codeRows = (editor: Editor): ToolbarMenuRow[] => [
  {
    testId: 'toolbar-code-block',
    label: 'Code block',
    shortcut: SHORTCUTS.codeBlock,
    icon: Icons.codeBlock,
    role: 'menuitemradio',
    checked: isCodeBlockActive(editor),
    action: () => runEditCommand(() => toggleCodeBlock(editor))
  },
  {
    testId: 'toolbar-inline-code',
    label: 'Inline code',
    shortcut: SHORTCUTS.inlineCode,
    icon: Icons.code,
    role: 'menuitemradio',
    checked: editor.isActive('inlineCode'),
    action: () => runEditCommand(() => editor.chain().focus().toggleInlineCode().run())
  }
]

export const clearRow = (editor: Editor): ToolbarMenuRow => ({
  testId: 'toolbar-clear-formatting',
  label: 'Clear formatting',
  shortcut: SHORTCUTS.clearFormatting,
  icon: Icons.clearFormatting,
  role: 'menuitem',
  disabled: !editor.can().clearFormatting(),
  action: () => runEditCommand(() => editor.chain().focus().clearFormatting().run())
})

export const insertRows = (editor: Editor): ToolbarMenuRow[] => [
  {
    testId: 'toolbar-insert-media',
    label: 'Media',
    icon: Icons.image,
    role: 'menuitem',
    action: () => openPadSurface('insertMedia')
  },
  ...INSERT_BLOCKS.map(({ id, label, icon }): ToolbarMenuRow => ({
    testId: id === 'diagram' ? 'toolbar-diagram' : `toolbar-insert-${id}`,
    label,
    icon,
    role: 'menuitem',
    disabled: () => !canInsertBlock(editor, id),
    action: () => runEditCommand(() => insertBlock(editor, id))
  }))
]

const TABLE_ORDER = [
  ['addRowBefore', 'addRowAfter', 'addColumnBefore', 'addColumnAfter', 'toggleHeaderRow'],
  ['deleteRow', 'deleteColumn', 'deleteTable']
] as const

export const tableGroups = (editor: Editor): ToolbarMenuRow[][] =>
  TABLE_ORDER.map((commands) =>
    commands.map((command): ToolbarMenuRow => ({
      ...TABLE_ACTIONS[command],
      role: 'menuitem',
      disabled: () => !editor.can()[command](),
      action: () => runEditCommand(() => editor.chain().focus()[command]().run())
    }))
  )
