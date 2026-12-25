import { clearHistoryHash } from '@components/pages/history/historyShareUrl'
import { DARK_THEMES, LIGHT_THEMES } from '@components/settings/constants'
import type { TabType } from '@components/settings/types'
import { NEW_PAD_LINK } from '@components/TipTap/hyperlinkPopovers/internalDocumentLink'
import { openShortcutsHelpDialog } from '@components/ui/dialogs/ShortcutsHelpDialog'
import { openOverlayHash } from '@hooks/useHashOverlay'
import { Icons } from '@icons'
import { exitFullReadMode } from '@services/desktopReadingMode'
import { headingChat } from '@services/headingChat'
import { canOpenPadSurface, openPadSurface } from '@services/padSurfaceOpener'
import {
  flipThemeFamily,
  isLightTheme,
  selectDocumentId,
  selectInProgressBookmarkCount,
  selectPadOwnsKeyboard,
  THEME_TO_PREFERENCE,
  type ThemePreference,
  useChatStore,
  useChatWindowsStore,
  useStore,
  useThemeStore
} from '@stores'
import { SHORTCUTS } from '@utils/shortcuts'
import type { IconType } from 'react-icons'

import { buildDesktopPadRows, makePlaceRow } from './buildDesktopPadRows'
import type { PlaceContext, PlaceRow } from './types'

export type { CommandJumpSurface } from './types'

const THEME_KEYWORDS: Partial<Record<ThemePreference, readonly string[]>> = {
  light: ['bright', 'day'],
  dark: ['night'],
  'dark-hc': ['high contrast', 'hc', 'accessibility', 'projector'],
  'graphite-light': ['neutral', 'gray'],
  'graphite-dark': ['neutral', 'gray'],
  'paper-light': ['warm', 'sepia', 'reading'],
  'paper-dark': ['warm']
}

const SETTINGS_ROWS: readonly PlaceRow[] = (
  [
    [
      'documents',
      'Documents',
      Icons.documents,
      'documents',
      ['files', 'my docs', 'pads', 'library']
    ],
    ['profile', 'Profile', Icons.user, 'profile', ['account', 'avatar']],
    ['appearance', 'Appearance', Icons.sun, 'appearance', ['theme', 'colors']],
    ['security', 'Security', Icons.lock, 'security', ['password', 'sessions', 'auth']],
    ['settings', 'Settings', Icons.settings, undefined, ['preferences']]
  ] as readonly [string, string, IconType, TabType | undefined, readonly string[]][]
).map(([id, label, icon, tab, keywords]) =>
  makePlaceRow('place', id, label, icon, keywords, () => openOverlayHash('settings', tab))
)

const THEME_PRESET_ROWS: readonly PlaceRow[] = [
  ...LIGHT_THEMES.map((t) =>
    makePlaceRow(
      'command',
      `theme-${t.value.replace(/-light$/, '')}`,
      `Theme: ${t.label}`,
      Icons.sun,
      ['theme', 'light', 'appearance', t.label.toLowerCase(), ...(THEME_KEYWORDS[t.value] ?? [])],
      () => useThemeStore.getState().setPreference(t.value),
      { searchOnly: true }
    )
  ),
  ...DARK_THEMES.map((t) =>
    makePlaceRow(
      'command',
      `theme-${t.value}`,
      t.value === 'dark'
        ? 'Theme: Dark'
        : t.value === 'dark-hc'
          ? 'Theme: Dark High Contrast'
          : `Theme: ${t.label} Dark`,
      Icons.moon,
      ['theme', 'dark', 'appearance', t.label.toLowerCase(), ...(THEME_KEYWORDS[t.value] ?? [])],
      () => useThemeStore.getState().setPreference(t.value),
      { searchOnly: true }
    )
  ),
  makePlaceRow(
    'command',
    'theme-system',
    'Theme: System',
    Icons.monitor,
    ['theme', 'system', 'auto', 'os', 'default'],
    () => useThemeStore.getState().setPreference('system'),
    { searchOnly: true }
  )
]

const NAV_PLACES: readonly [string, string, IconType, readonly string[], string][] = [
  ['new', NEW_PAD_LINK.label, NEW_PAD_LINK.icon, ['create', 'new pad', 'new doc', 'blank'], '/new'],
  ['demo', 'Demo', Icons.fileOpen, ['sandbox', 'example', 'playground'], '/demo'],
  [
    'mcp',
    'Connect AI app (MCP)',
    Icons.plug,
    ['claude', 'chatgpt', 'cursor', 'codex', 'agent', 'llm'],
    '/mcp'
  ]
]

export const canFindInPad = (hasLiveEditor: boolean, isMobile: boolean): boolean =>
  hasLiveEditor && (!isMobile || selectPadOwnsKeyboard(useChatWindowsStore.getState()))

export function openCaretFind(isMobile: boolean, query?: string): void {
  const run = () => {
    const liveEditor = useStore.getState().settings.editor.instance
    if (!liveEditor || liveEditor.isDestroyed) return
    liveEditor.commands.openCaretFind()
    if (query !== undefined) liveEditor.commands.setCaretFindQuery(query)
  }
  if (isMobile) run()
  else headingChat.setLayout('reveal-document', { afterReveal: run })
}

/**
 * Place and command rows for the active surface (`home`, `pad`, `viewing`, `fullRead`,
 * `full-chat`, `history`, signed-in or signed-out). Never captures a `TipTap` `Editor`
 * instance inside any `run()` closure (#781).
 */
export function buildPlaceRows(ctx: PlaceContext): PlaceRow[] {
  const { surface, signedIn, isHistory, isMobile, editor, navigate } = ctx
  const rows: PlaceRow[] = []
  const livePad = surface === 'pad' && !isHistory
  const hasLiveEditor = Boolean(livePad && editor && !editor.isDestroyed)
  const storeState = useStore.getState()
  const isFullRead = !isMobile && Boolean(storeState.settings.fullRead)

  if (surface === 'pad' && isHistory) {
    rows.push(
      makePlaceRow(
        'command',
        'history-back-to-live',
        'Back to live document',
        Icons.back,
        ['exit', 'history', 'live', 'return', 'back', 'close'],
        () => clearHistoryHash()
      )
    )
  }
  if (livePad && !isMobile && !isFullRead) {
    rows.push(...buildDesktopPadRows(selectDocumentId(storeState)))
  }
  if (signedIn && (surface === 'home' || livePad)) rows.push(...SETTINGS_ROWS)

  if (hasLiveEditor && canOpenPadSurface('filter')) {
    rows.push(
      makePlaceRow(
        'command',
        'filter',
        'Filter',
        Icons.filter,
        ['filter', 'fold', 'sections', 'toc', 'headings'],
        () => {
          openPadSurface('filter')
        }
      )
    )
  }
  if (canFindInPad(hasLiveEditor, isMobile)) {
    rows.push(
      makePlaceRow(
        'command',
        'find',
        'Find in document',
        Icons.search,
        ['find', 'search', 'text', 'match'],
        () => openCaretFind(isMobile),
        // iOS raises the keyboard only when the Find field takes focus in the tap.
        { shortcut: SHORTCUTS.find, needsTap: true }
      )
    )
  }
  if (livePad && signedIn) {
    if (canOpenPadSurface('bookmarks')) {
      const inProgress = selectInProgressBookmarkCount(useChatStore.getState())
      rows.push(
        makePlaceRow(
          'place',
          'bookmarks',
          'Message bookmarks',
          Icons.bookmark,
          ['bookmarks', 'saved', 'messages', 'chat'],
          () => {
            openPadSurface('bookmarks')
          },
          { unreadCount: inProgress > 0 ? inProgress : undefined }
        )
      )
    }
    rows.push(
      makePlaceRow(
        'place',
        'notifications',
        'Notifications',
        Icons.notifications,
        ['notifications', 'inbox', 'bell', 'mentions', 'unread'],
        () => {
          if (useStore.getState().settings.fullRead) exitFullReadMode({ announce: false })
          openOverlayHash('notifications')
        }
      )
    )
  }

  const resolvedTheme = useThemeStore.getState().resolvedTheme
  rows.push(
    makePlaceRow(
      'command',
      'theme-flip',
      'Flip light / dark theme',
      isLightTheme(resolvedTheme) ? Icons.moon : Icons.sun,
      ['theme', 'dark', 'light', 'appearance', 'toggle', 'mode'],
      () => {
        const next = flipThemeFamily(useThemeStore.getState().resolvedTheme)
        useThemeStore.getState().setPreference(THEME_TO_PREFERENCE[next])
      },
      { shortcut: SHORTCUTS.flipTheme }
    ),
    ...THEME_PRESET_ROWS,
    makePlaceRow(
      'command',
      'keyboard-shortcuts',
      'Keyboard shortcuts',
      Icons.keyboard,
      ['shortcuts', 'hotkeys', 'keys', 'help', 'guide'],
      () => openShortcutsHelpDialog(),
      { shortcut: SHORTCUTS.help }
    ),
    ...NAV_PLACES.map(([id, label, icon, keywords, path]) =>
      makePlaceRow('place', id, label, icon, keywords, () => navigate(path))
    )
  )

  return rows
}
