import { getShortcutPlatform, type ShortcutPlatform } from './platform'

export type { ShortcutPlatform }

export interface ModShortcutOptions {
  shift?: boolean
  alt?: boolean
  /** Allow held-key auto-repeat events. Defaults to `false`. */
  repeat?: boolean
  /** Override detected platform (primarily for deterministic tests). */
  platform?: ShortcutPlatform
}

export interface MatchShortcutOptions {
  /** Allow held-key auto-repeat events. Defaults to `false`. */
  repeat?: boolean
  /** Override detected platform (primarily for deterministic tests). */
  platform?: ShortcutPlatform
}

export type ShortcutChord = string
export type ShortcutChordsResolver = (platform: ShortcutPlatform) => readonly ShortcutChord[]
export type ShortcutBinding = ShortcutChord | readonly ShortcutChord[] | ShortcutChordsResolver

interface ParsedChord {
  mod: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
  key: string
}

interface SpecialKeySpec {
  display: string
  appleDisplay?: string
  aria: string
  eventKey?: string
}

const SPECIAL_KEY_ENTRIES: readonly (readonly [readonly string[], SpecialKeySpec])[] = [
  [['enter', 'return', '↵'], { display: 'Enter', appleDisplay: '↵', aria: 'Enter' }],
  [['esc', 'escape'], { display: 'Esc', aria: 'Escape' }],
  [['space', ' '], { display: 'Space', aria: 'Space' }],
  [['up', 'arrowup', '↑'], { display: '↑', aria: 'ArrowUp', eventKey: 'ArrowUp' }],
  [['down', 'arrowdown', '↓'], { display: '↓', aria: 'ArrowDown', eventKey: 'ArrowDown' }],
  [['left', 'arrowleft', '←'], { display: '←', aria: 'ArrowLeft', eventKey: 'ArrowLeft' }],
  [['right', 'arrowright', '→'], { display: '→', aria: 'ArrowRight', eventKey: 'ArrowRight' }],
  [['+'], { display: '+', aria: 'Plus' }],
  [['backspace', '⌫'], { display: 'Backspace', appleDisplay: '⌫', aria: 'Backspace' }],
  [['delete', '⌦'], { display: 'Delete', appleDisplay: '⌦', aria: 'Delete' }],
  [['tab', '⇥'], { display: 'Tab', appleDisplay: '⇥', aria: 'Tab' }]
]

const SPECIAL_KEYS = new Map<string, SpecialKeySpec>(
  SPECIAL_KEY_ENTRIES.flatMap(([aliases, spec]) => aliases.map((alias) => [alias, spec] as const))
)

export interface EditableShortcutTargetOptions {
  /**
   * Optional allowlist predicate for `contenteditable` hosts (e.g. permitting channel stepping
   * inside an empty chatroom composer while still blocking native form controls and other editors).
   */
  allowContentEditable?: (editableHost: Element) => boolean
  /**
   * Also treat ARIA text/selection widgets (`[role="textbox"]`, `[role="combobox"]`, `[role="listbox"]`)
   * as editable shortcut targets. Defaults to `false`.
   */
  includeAriaWidgets?: boolean
}

/**
 * Single canonical shortcut chord catalog shared by keydown handlers, tooltips,
 * WAI-ARIA `aria-keyshortcuts`, and `ShortcutsHelpDialog`.
 */
export const SHORTCUTS = {
  // App
  help: 'Mod+/',
  flipTheme: 'Mod+Shift+L',

  // Navigation
  commandJump: 'Mod+Shift+K',
  find: 'Mod+F',
  print: 'Mod+P',
  contextMenu: 'Shift+F10',
  renameDoc: 'F2',

  // Find bar (context-local)
  findPrev: 'Shift+Enter',
  findNext: 'Enter',
  escape: 'Escape',

  // Reading
  viewingMode: 'Mod+Alt+Shift+C',
  editingMode: 'Mod+Alt+Shift+Z',
  fullReadStep: ['Left', 'Right'] as readonly ShortcutChord[],

  // Formatting
  undo: 'Mod+Z',
  redo: 'Mod+Shift+Z',
  bold: 'Mod+B',
  italic: 'Mod+I',
  underline: 'Mod+U',
  strike: 'Mod+Shift+S',
  highlight: 'Mod+Shift+H',
  inlineCode: 'Mod+E',
  codeBlock: 'Mod+Alt+C',
  clearFormatting: ((platform: ShortcutPlatform): readonly ShortcutChord[] =>
    platform === 'apple' ? ['Mod+\\'] : ['Mod+\\', 'Mod+Space']) as ShortcutChordsResolver,
  pastePlainText: 'Mod+Shift+V',

  // Blocks & Links
  normalText: 'Mod+Alt+0',
  heading1: 'Mod+Alt+1',
  heading2: 'Mod+Alt+2',
  heading3: 'Mod+Alt+3',
  heading4: 'Mod+Alt+4',
  heading5: 'Mod+Alt+5',
  heading6: 'Mod+Alt+6',
  headingsRange: 'Mod+Alt+1–6',
  stylesRange: 'Mod+Alt+0–6',
  bulletList: 'Mod+Shift+8',
  orderedList: 'Mod+Shift+7',
  taskList: 'Mod+Shift+9',
  blockquote: 'Mod+Shift+B',
  link: 'Mod+K',
  comment: 'Mod+Alt+M',

  // Desktop Chat
  chatToggle: 'Mod+Shift+.',
  chatFull: 'Mod+Shift+Enter',
  chatDetails: 'Mod+Shift+,',
  channelStep: ['Alt+Up', 'Alt+Down'] as readonly ShortcutChord[],
  channelStepUnread: ['Alt+Shift+Up', 'Alt+Shift+Down'] as readonly ShortcutChord[],
  composerSend: 'Enter',
  composerNewline: ['Shift+Enter', 'Mod+Enter'] as readonly ShortcutChord[]
} as const satisfies Record<string, ShortcutBinding>

export type ShortcutId = keyof typeof SHORTCUTS

export interface ShortcutHelpItem {
  /** Canonical ID in `SHORTCUTS` so help dialog rows cannot drift from live bindings. */
  id: ShortcutId
  label: string
  /** Separator shown between multiple chords (`/` for pairs like up/down, `or` for alternatives). */
  separator?: '/' | 'or'
}

export interface ShortcutHelpGroup {
  id: 'app' | 'navigation' | 'reading' | 'formatting' | 'blocks' | 'chat'
  title: string
  items: readonly ShortcutHelpItem[]
}

/**
 * Single collision-free help guide built exclusively from canonical `SHORTCUTS` IDs.
 * Formatted for the active platform via `resolveShortcutLabels` + `useShortcutPlatform()`.
 */
export const SHORTCUT_HELP_GROUPS: readonly ShortcutHelpGroup[] = [
  {
    id: 'app',
    title: 'App',
    items: [
      { id: 'help', label: 'Keyboard shortcuts help' },
      { id: 'flipTheme', label: 'Flip light / dark theme' }
    ]
  },
  {
    id: 'navigation',
    title: 'Navigation',
    items: [
      { id: 'commandJump', label: 'Command jump' },
      { id: 'find', label: 'Find in document' },
      { id: 'print', label: 'Print document' },
      { id: 'contextMenu', label: 'Open context menu' },
      { id: 'renameDoc', label: 'Rename document (Settings)' }
    ]
  },
  {
    id: 'reading',
    title: 'Reading',
    items: [
      { id: 'viewingMode', label: 'Switch to Viewing mode' },
      { id: 'editingMode', label: 'Switch to Editing mode' },
      { id: 'fullReadStep', label: 'Previous / next section (Full screen)', separator: '/' }
    ]
  },
  {
    id: 'formatting',
    title: 'Formatting',
    items: [
      { id: 'undo', label: 'Undo' },
      { id: 'redo', label: 'Redo' },
      { id: 'bold', label: 'Bold' },
      { id: 'italic', label: 'Italic' },
      { id: 'underline', label: 'Underline' },
      { id: 'strike', label: 'Strikethrough' },
      { id: 'highlight', label: 'Highlight' },
      { id: 'inlineCode', label: 'Inline code' },
      { id: 'codeBlock', label: 'Code block' },
      { id: 'clearFormatting', label: 'Clear formatting', separator: 'or' }
    ]
  },
  {
    id: 'blocks',
    title: 'Blocks & Links',
    items: [
      { id: 'normalText', label: 'Normal text' },
      { id: 'headingsRange', label: 'Heading 1–6' },
      { id: 'bulletList', label: 'Bullet list' },
      { id: 'orderedList', label: 'Numbered list' },
      { id: 'taskList', label: 'Task list' },
      { id: 'blockquote', label: 'Quote' },
      { id: 'link', label: 'Insert or edit link' },
      { id: 'comment', label: 'Comment on selection' }
    ]
  },
  {
    id: 'chat',
    title: 'Desktop Chat',
    items: [
      { id: 'chatToggle', label: 'Toggle or focus chat' },
      { id: 'chatFull', label: 'Toggle Full Chat Mode' },
      { id: 'chatDetails', label: 'Toggle Channel details' },
      { id: 'channelStep', label: 'Previous / next channel' },
      { id: 'channelStepUnread', label: 'Previous / next unread channel' },
      { id: 'composerSend', label: 'Send message' },
      { id: 'composerNewline', label: 'New line in composer', separator: 'or' }
    ]
  }
]

const FORM_CONTROL_SELECTOR = 'input, textarea, select'
const EDITABLE_HOST_SELECTOR =
  '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'
const ARIA_WIDGET_SELECTOR = '[role="textbox"], [role="combobox"], [role="listbox"]'

function parseShortcutChord(chord: ShortcutChord): ParsedChord {
  let mod = false
  let ctrl = false
  let alt = false
  let shift = false

  // Preserve a literal `+` key (e.g. `Mod++` or `+`).
  let raw = chord
  let literalPlusKey = false
  if (raw === '+') return { mod, ctrl, alt, shift, key: '+' }
  if (raw.endsWith('++')) {
    raw = raw.slice(0, -2)
    literalPlusKey = true
  }

  const tokens = raw.split('+').filter((part) => part.length > 0)
  const key = literalPlusKey ? '+' : (tokens.pop() ?? '')

  for (const token of tokens) {
    switch (token.toLowerCase()) {
      case 'mod':
      case 'meta':
      case 'cmd':
      case 'command':
        mod = true
        break
      case 'ctrl':
      case 'control':
        ctrl = true
        break
      case 'alt':
      case 'opt':
      case 'option':
        alt = true
        break
      case 'shift':
        shift = true
        break
      default:
        break
    }
  }

  return { mod, ctrl, alt, shift, key }
}

/** Resolves a `ShortcutBinding` (single chord, list, or platform resolver) into a chord array. */
export function resolveShortcutChords(
  binding: ShortcutBinding,
  platform?: ShortcutPlatform
): readonly ShortcutChord[] {
  if (typeof binding === 'function') {
    return binding(platform ?? getShortcutPlatform())
  }
  return typeof binding === 'string' ? [binding] : binding
}

function matchesChordModifiers(
  event: KeyboardEvent,
  parsed: ParsedChord,
  { repeat = false, platform }: MatchShortcutOptions
): boolean {
  if (event.isComposing) return false
  if (!repeat && event.repeat) return false
  if (event.shiftKey !== parsed.shift || event.altKey !== parsed.alt) return false

  const resolvedPlatform = platform ?? getShortcutPlatform()
  const expectedMeta = resolvedPlatform === 'apple' ? parsed.mod : false
  const expectedCtrl = resolvedPlatform === 'apple' ? parsed.ctrl : parsed.mod || parsed.ctrl
  if (event.metaKey !== expectedMeta || event.ctrlKey !== expectedCtrl) return false

  // On European Windows layouts, AltGr synthesizes Ctrl+Alt. Reject AltGr so
  // Mod+Alt+* shortcuts never hijack normal character entry (@, €, µ, ~, [, {).
  if (
    parsed.alt &&
    (parsed.mod || parsed.ctrl) &&
    resolvedPlatform === 'windows' &&
    event.getModifierState?.('AltGraph')
  ) {
    return false
  }

  return true
}

function matchesLogicalKey(event: KeyboardEvent, key: string): boolean {
  const pressed = event.key ?? ''

  if (/^[a-z]$/i.test(key)) {
    const target = key.toLowerCase()
    if (/^[a-z]$/i.test(pressed)) return pressed.toLowerCase() === target
    return event.code === `Key${target.toUpperCase()}`
  }

  if (/^[0-9]$/.test(key)) {
    if (/^[0-9]$/.test(pressed)) return pressed === key
    return event.code === `Digit${key}`
  }

  return pressed.toLowerCase() === key.toLowerCase()
}

function matchesParsedKey(event: KeyboardEvent, key: string): boolean {
  const lower = key.toLowerCase()
  switch (lower) {
    case '.':
      return event.code === 'Period' || (event.code === '' && event.key === '.')
    case ',':
      return event.code === 'Comma' || (event.code === '' && event.key === ',')
    case '/':
      // Fallback to physical `Slash` for non-Latin layouts without hijacking `Mod+-` (zoom out) on QWERTZ/Nordic layouts.
      return event.key === '/' || (event.key !== '-' && event.code === 'Slash')
    case 'enter':
    case 'return':
      return (
        event.code === 'Enter' ||
        event.code === 'NumpadEnter' ||
        (event.code === '' && (event.key ?? '').toLowerCase() === 'enter')
      )
    default: {
      const eventKey = SPECIAL_KEYS.get(lower)?.eventKey
      return eventKey ? event.key === eventKey : matchesLogicalKey(event, key)
    }
  }
}

/**
 * Mod+`key` (ASCII letter, digit, or named key) with exact Shift/Alt state and Windows AltGr guard.
 * A Latin letter or ASCII digit in `event.key` wins (preserving Dvorak/AZERTY); `event.code`
 * (`Key*` / `Digit*`) covers macOS Option-composed characters (`Option+M` → `µ`) and non-Latin layouts.
 */
export function isModShortcut(
  event: KeyboardEvent,
  key: string,
  options: ModShortcutOptions = {}
): boolean {
  const { shift = false, alt = false, repeat = false, platform } = options
  if (
    !matchesChordModifiers(event, { mod: true, ctrl: false, alt, shift, key }, { repeat, platform })
  ) {
    return false
  }
  return matchesLogicalKey(event, key)
}

/**
 * Matches a `KeyboardEvent` against any canonical `ShortcutBinding` from `SHORTCUTS`,
 * enforcing platform modifiers, Windows AltGr protection, QWERTZ `Mod+-` zoom-out safety,
 * physical-code matching for shifted punctuation (`.`, `,`) and `NumpadEnter`, and IME/repeat guards.
 */
export function matchesShortcut(
  event: KeyboardEvent,
  binding: ShortcutBinding,
  options: MatchShortcutOptions = {}
): boolean {
  const resolvedPlatform = options.platform ?? getShortcutPlatform()
  const chords = resolveShortcutChords(binding, resolvedPlatform)
  return chords.some((chord) => {
    const parsed = parseShortcutChord(chord)
    return (
      matchesChordModifiers(event, parsed, { ...options, platform: resolvedPlatform }) &&
      matchesParsedKey(event, parsed.key)
    )
  })
}

/**
 * Returns `true` when `target` sits inside a native form control (`input`, `textarea`, `select`)
 * or an editable `contenteditable` surface (unless `allowContentEditable` explicitly permits that host).
 */
export function isEditableShortcutTarget(
  target: EventTarget | null,
  options: EditableShortcutTargetOptions = {}
): boolean {
  if (typeof Node === 'undefined' || !(target instanceof Node)) return false
  const element = target instanceof Element ? target : target.parentElement
  if (!element) return false

  if (element.closest(FORM_CONTROL_SELECTOR) !== null) return true

  const nearestContentEditable = element.closest('[contenteditable]')
  if (nearestContentEditable) {
    const attr = nearestContentEditable.getAttribute('contenteditable')?.toLowerCase()
    if (attr !== 'false') {
      const editableHost = element.closest(EDITABLE_HOST_SELECTOR) ?? nearestContentEditable
      return options.allowContentEditable ? !options.allowContentEditable(editableHost) : true
    }
  }

  if (options.includeAriaWidgets && element.closest(ARIA_WIDGET_SELECTOR) !== null) {
    return true
  }

  return false
}

function formatDisplayKey(key: string, apple: boolean): string {
  const spec = SPECIAL_KEYS.get(key.toLowerCase())
  if (spec) return apple ? (spec.appleDisplay ?? spec.display) : spec.display
  return /^[a-z]$/.test(key) ? key.toUpperCase() : key
}

function formatAriaKey(key: string): string {
  const spec = SPECIAL_KEYS.get(key.toLowerCase())
  if (spec) return spec.aria
  return /^[a-z]$/.test(key) ? key.toUpperCase() : key
}

/** Formats the primary modifier label for inline prose (`⌘` on Apple, `Ctrl` on Windows/Linux). */
export function formatModKey(platform?: ShortcutPlatform): string {
  return (platform ?? getShortcutPlatform()) === 'apple' ? '⌘' : 'Ctrl'
}

/**
 * Formats a keyboard shortcut for display using canonical platform conventions:
 * - Apple: `⌃⌥⇧⌘` order with no `+` separators (`⇧⌘K`, `⌥⌘M`, `⇧⌘↵`, `⇧⌘V`).
 * - Windows / Linux: `Ctrl+Alt+Shift+*` (`Ctrl+Shift+K`, `Ctrl+Alt+M`, `Ctrl+Shift+Enter`).
 */
export function formatShortcut(chord: ShortcutChord, platform?: ShortcutPlatform): string {
  const parsed = parseShortcutChord(chord)
  const apple = (platform ?? getShortcutPlatform()) === 'apple'

  if (apple) {
    const parts: string[] = []
    if (parsed.ctrl) parts.push('⌃')
    if (parsed.alt) parts.push('⌥')
    if (parsed.shift) parts.push('⇧')
    if (parsed.mod) parts.push('⌘')
    parts.push(formatDisplayKey(parsed.key, true))
    return parts.join('')
  }

  const parts: string[] = []
  if (parsed.mod || parsed.ctrl) parts.push('Ctrl')
  if (parsed.alt) parts.push('Alt')
  if (parsed.shift) parts.push('Shift')
  parts.push(formatDisplayKey(parsed.key, false))
  return parts.join('+')
}

/**
 * Formats one or more alternative shortcuts for a tooltip hint (joined with ` or `).
 */
export function formatShortcutHint(shortcut: ShortcutBinding, platform?: ShortcutPlatform): string {
  const resolvedPlatform = platform ?? getShortcutPlatform()
  return resolveShortcutChords(shortcut, resolvedPlatform)
    .map((chord) => formatShortcut(chord, resolvedPlatform))
    .join(' or ')
}

/**
 * Formats one or more shortcuts into WAI-ARIA `aria-keyshortcuts` token grammar
 * (`"Meta+Alt+M"` / `"Control+Alt+M"`, space-separated for alternatives, never Mac glyphs).
 */
export function ariaKeyShortcuts(shortcut: ShortcutBinding, platform?: ShortcutPlatform): string {
  const resolvedPlatform = platform ?? getShortcutPlatform()
  const apple = resolvedPlatform === 'apple'

  return resolveShortcutChords(shortcut, resolvedPlatform)
    .map((chord) => {
      const parsed = parseShortcutChord(chord)
      const parts: string[] = []
      if (apple) {
        if (parsed.mod) parts.push('Meta')
        if (parsed.ctrl) parts.push('Control')
      } else {
        if (parsed.mod || parsed.ctrl) parts.push('Control')
      }
      if (parsed.alt) parts.push('Alt')
      if (parsed.shift) parts.push('Shift')
      parts.push(formatAriaKey(parsed.key))
      return parts.join('+')
    })
    .join(' ')
}

/** Resolves and formats a help-dialog item's canonical chords for the active platform. */
export function resolveShortcutLabels(
  item: Pick<ShortcutHelpItem, 'id'>,
  platform: ShortcutPlatform
): readonly string[] {
  return resolveShortcutChords(SHORTCUTS[item.id], platform).map((chord) =>
    formatShortcut(chord, platform)
  )
}
