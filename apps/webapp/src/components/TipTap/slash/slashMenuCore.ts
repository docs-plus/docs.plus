import { applyBlockStyle, type BlockStyleApply } from '@components/TipTap/block-style/blockStyle'
import { Icons } from '@icons'
import { canDesktopEditorBeEditable } from '@services/desktopReadingMode'
import { canOpenPadSurface, openPadSurface } from '@services/padSurfaceOpener'
import { useStore } from '@stores'
import type { Editor, Range } from '@tiptap/core'
import type { EditorState } from '@tiptap/pm/state'
import { yUndoPluginKey } from '@tiptap/y-tiptap'
import { useSyncExternalStore } from 'react'
import type { IconType } from 'react-icons'

import { isTitlePos } from '../extensions/title-document/title-document'

export const SLASH_LISTBOX_ID = 'slash-menu-listbox'
export const slashOptionId = (id: string): string => `slash-menu-option-${id}`

export type SlashItem = {
  id: string
  label: string
  icon: IconType
  /** Short aliases a query may start with, such as `h3` or `ul`. */
  aliases: string[]
  /** Markdown input-rule trigger shown on desktop top-level paragraphs, e.g. `##` or `-`. */
  hint?: string
  can: (editor: Editor) => boolean
  run: (editor: Editor) => void
}

export type SlashSession = {
  items: SlashItem[]
  selectedIndex: number
  pick: (item: SlashItem) => void
}

export type SlashSessionSyncInput = {
  query: string
  items: SlashItem[]
  pick: (item: SlashItem) => void
  loading?: boolean
}

/** True when the pad is on the mobile layout (drives the sheet host and desktop-only hints). */
export const isSlashPhone = (): boolean => Boolean(useStore.getState().settings.editor.isMobile)

type ListNodeName = 'bulletList' | 'orderedList' | 'taskList'

const isListNodeName = (name: string): name is ListNodeName =>
  name === 'bulletList' || name === 'orderedList' || name === 'taskList'

/** Innermost list ancestor at the caret, so nested lists hide only the one that would lift. */
export function nearestListType(editor: Pick<Editor, 'state'>): ListNodeName | null {
  const { $from } = editor.state.selection
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const { name } = $from.node(depth).type
    if (isListNodeName(name)) return name
  }
  return null
}

/** True only on a top-level paragraph, where Markdown input rules match. */
export function isTopLevelParagraph(editor: Pick<Editor, 'state'>): boolean {
  const { $from } = editor.state.selection
  return $from.depth === 1 && $from.parent.type.name === 'paragraph'
}

/**
 * Eligibility gate for opening the Slash menu (`/` on an empty non-Title, non-code textblock).
 * Uses `canDesktopEditorBeEditable()` so Axis 1 Editing lock blocks both desktop and mobile,
 * while Axis 2 desktop Viewing / Read full screen blocks desktop without blocking mobile.
 */
export function canOpenSlashMenu(
  editor: Pick<Editor, 'isEditable' | 'isDestroyed' | 'state'>,
  range: Range,
  state: EditorState = editor.state
): boolean {
  if (editor.isDestroyed || !editor.isEditable || !canDesktopEditorBeEditable()) return false
  const $from = state.doc.resolve(range.from)
  if ($from.depth === 0 || isTitlePos($from)) return false
  if ($from.parent.type.spec.code) return false
  return range.from === $from.start() && range.to === $from.end()
}

// Dry-run chains cannot see their own earlier steps, so `can()` on a chained command
// under-reports. Only a heading has a real limit: a list item must start with a paragraph.
const canApplyBlockStyle = (editor: Editor, style: BlockStyleApply): boolean =>
  style.kind === 'heading'
    ? editor.can().setHeading({ level: style.level }) ||
      editor.isActive('heading', { level: style.level })
    : editor.isActive('paragraph') || editor.can().setParagraph()

const always = (): boolean => true

const blockStyleItem = (
  id: string,
  label: string,
  icon: IconType,
  aliases: string[],
  style: BlockStyleApply,
  hint?: string
): SlashItem => ({
  id,
  label,
  icon,
  aliases,
  ...(hint ? { hint } : {}),
  can: (editor) => canApplyBlockStyle(editor, style),
  run: (editor) => {
    applyBlockStyle(editor, style)
  }
})

const HEADING_ITEMS = ([1, 2, 3, 4, 5, 6] as const).map((level) =>
  blockStyleItem(
    `heading${level}`,
    `Heading ${level}`,
    Icons.heading,
    [`h${level}`],
    {
      kind: 'heading',
      level
    },
    '#'.repeat(level)
  )
)

/** Names match the issue #251 list. Title, marks, Indent and tables stay out. */
const SLASH_ITEMS: SlashItem[] = [
  ...HEADING_ITEMS,
  blockStyleItem('subtitle', 'Subtitle', Icons.textFormat, [], { kind: 'subtitle' }),
  blockStyleItem('normal', 'Normal', Icons.textFormat, ['p', 'text', 'paragraph'], {
    kind: 'normal'
  }),
  {
    id: 'bulletList',
    label: 'Bullet list',
    icon: Icons.bulletList,
    aliases: ['ul'],
    hint: '-',
    can: (editor) => nearestListType(editor) !== 'bulletList',
    run: (editor) => editor.chain().focus().toggleBulletList().run()
  },
  {
    id: 'orderedList',
    label: 'Ordered list',
    icon: Icons.orderedList,
    aliases: ['ol', 'numbered'],
    hint: '1.',
    can: (editor) => nearestListType(editor) !== 'orderedList',
    run: (editor) => editor.chain().focus().toggleOrderedList().run()
  },
  {
    id: 'taskList',
    label: 'Task list',
    icon: Icons.taskList,
    aliases: ['todo', 'checkbox'],
    hint: '[]',
    can: (editor) => nearestListType(editor) !== 'taskList',
    run: (editor) => editor.chain().focus().toggleTaskList().run()
  },
  {
    id: 'blockquote',
    label: 'Blockquote',
    icon: Icons.blockquote,
    aliases: ['quote'],
    hint: '>',
    can: (editor) => !editor.isActive('blockquote'),
    run: (editor) => editor.chain().focus().toggleBlockquote().run()
  },
  {
    id: 'codeBlock',
    label: 'Code block',
    icon: Icons.codeBlock,
    aliases: ['code', 'pre'],
    hint: '```',
    can: always,
    run: (editor) => editor.chain().focus().toggleCodeBlock().run()
  },
  {
    id: 'diagram',
    label: 'Diagram',
    icon: Icons.diagram,
    aliases: ['mermaid', 'flowchart', 'chart', 'sequence', 'gantt', 'mindmap'],
    can: (editor) => editor.can().insertMermaid(),
    run: (editor) => editor.chain().focus().insertMermaid().run()
  },
  {
    id: 'picture',
    label: 'Media',
    icon: Icons.image,
    aliases: [
      'image',
      'img',
      'media',
      'photo',
      'picture',
      'video',
      'audio',
      'embed',
      'youtube',
      'vimeo',
      'soundcloud',
      'spotify',
      'loom'
    ],
    can: () => canOpenPadSurface('insertMedia'),
    run: (editor) => {
      openPadSurface('insertMedia', { editor })
    }
  },
  {
    id: 'sectionLink',
    label: 'Link to a section',
    icon: Icons.link,
    aliases: ['link', 'url', 'section'],
    can: (editor) => editor.can().openCreateHyperlinkPopover(),
    run: (editor) => editor.chain().focus().openCreateHyperlinkPopover().run()
  }
]

const squash = (value: string): string => value.toLowerCase().replace(/\s+/g, '')

export function filterSlashItems(editor: Editor, query: string): SlashItem[] {
  const q = squash(query)
  return SLASH_ITEMS.filter(
    (item) =>
      (!q || squash(item.label).includes(q) || item.aliases.some((alias) => alias.startsWith(q))) &&
      item.can(editor)
  )
}

function stopUndoCapture(editor: Pick<Editor, 'state' | 'isDestroyed'>): void {
  if (editor.isDestroyed) return
  yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing()
}

/**
 * Deletes the `/query` range and runs `item.run(editor)` inside one Yjs undo step:
 * closes capture before `deleteRange` and in `finally` after `item.run` — never between —
 * so a single `Mod-z` restores the `/query` text. Safe no-op on non-Yjs or destroyed editors.
 * Re-checks editability before mutating and returns `false` if blocked.
 */
export function executeSlashItem(editor: Editor, range: Range, item: SlashItem): boolean {
  if (editor.isDestroyed || !editor.isEditable || !canDesktopEditorBeEditable()) {
    return false
  }
  stopUndoCapture(editor)
  try {
    editor.chain().focus().deleteRange(range).run()
    item.run(editor)
  } finally {
    stopUndoCapture(editor)
  }
  return true
}

// One active session at a time. The desktop listbox and the phone sheet read the same state,
// so the plugin key handler and a pointer/touch tap both move and pick through here.
let session: SlashSession | null = null
let lastQuery: string | null = null
const listeners = new Set<() => void>()

const emit = () => listeners.forEach((listener) => listener())

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getSlashSession(): SlashSession | null {
  return session
}

/**
 * Syncs the active slash session from a Suggestion update.
 * Preserves the current highlight when `query` is unchanged (e.g. a remote edit shifts the
 * range) and ignores the empty `loading` pass before `items()` resolves.
 */
export function syncSlashSession({ query, items, pick, loading }: SlashSessionSyncInput): void {
  if (loading) return
  const currentIndex = session?.selectedIndex ?? 0
  const selectedIndex = query === lastQuery ? Math.min(currentIndex, items.length - 1) : 0
  lastQuery = query
  session = {
    items,
    selectedIndex: Math.max(0, selectedIndex),
    pick
  }
  emit()
}

export function clearSlashSession(): void {
  lastQuery = null
  if (session === null) return
  session = null
  emit()
}

export function moveSlashSelection(delta: number): boolean {
  if (!session || session.items.length === 0) return false
  const count = session.items.length
  session = { ...session, selectedIndex: (session.selectedIndex + delta + count) % count }
  emit()
  return true
}

export function selectSlashIndex(index: number): void {
  if (!session || index < 0 || index >= session.items.length || index === session.selectedIndex) {
    return
  }
  session = { ...session, selectedIndex: index }
  emit()
}

export function pickSlashIndex(index: number): boolean {
  const item = session?.items[index]
  if (!session || !item) return false
  session.pick(item)
  return true
}

/** False when nothing matches, so Enter keeps its normal meaning. */
export function pickSlashSelection(): boolean {
  return session ? pickSlashIndex(session.selectedIndex) : false
}

export const useSlashSession = (): SlashSession | null =>
  useSyncExternalStore(
    subscribe,
    () => session,
    () => null
  )
