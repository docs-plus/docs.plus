import type { DocumentRowAccessBadge, OwnedDocument } from '@components/settings/types'
import type { DocumentActionItem } from '@components/TipTap/pad-title-section/documentActions'
import type { ContextMenuRowVariant } from '@components/ui/ContextMenu'
import type { Editor } from '@tiptap/core'
import type { FuzzyMatchResult, MatchRange } from '@utils/fuzzySearch'
import type { ShortcutChord, ShortcutPlatform } from '@utils/shortcuts'
import type { IconType } from 'react-icons'

export type CommandJumpSurface = 'home' | 'pad'
export type PlaceCategory = 'place' | 'command'
export type CommandJumpScopePrefix = 'all' | 'headings' | 'channels' | 'commands' | 'filter'

export interface ParsedCommandJumpQuery {
  scope: CommandJumpScopePrefix
  query: string
}

export interface CommandJumpSearchTarget {
  label: string
  keywords?: readonly string[]
  slug?: string
  subtitle?: string | null
}

export type CommandJumpMatchResult = FuzzyMatchResult

export interface PlaceRow {
  id: string
  label: string
  subtitle?: string
  icon: IconType
  shortcut?: ShortcutChord
  unreadCount?: number
  keywords?: readonly string[]
  /** A short list does not open on this row. "All …", typed text and `>` still show it. */
  searchOnly?: boolean
  category?: PlaceCategory
  /** See `DocumentActionItem.needsTap`. */
  needsTap?: boolean
  run: () => void
}

export interface HeadingJumpRow {
  id: string
  label: string
  subtitle?: string
  icon: IconType
  unreadCount: number
  keywords?: readonly string[]
  run: () => void
  /** Explicitly opens this heading/document's chat channel (used by `@` scope even when chat is closed). */
  openChannel: () => void
}

export interface HeadingJumpGroup {
  label: 'Channels' | 'Headings'
  rows: HeadingJumpRow[]
}

export interface PlaceContext {
  surface: CommandJumpSurface
  signedIn: boolean
  isHistory: boolean
  isMobile: boolean
  editor: Editor | null
  navigate: (path: string) => void
}

export type JumpSectionId =
  | 'exit'
  | 'recent'
  | 'top'
  | 'filter'
  | 'headings'
  | 'documents'
  | 'thisDocument'
  | 'commands'
  | 'goTo'
  | 'actions'

export interface JumpItem {
  key: string
  /** A Recent row's own key is prefixed; this is the key of the row it repeats. */
  sourceKey?: string
  label: string
  subtitle?: string
  icon?: IconType
  /** A short Go to or Commands list does not open on this row. */
  searchOnly?: boolean
  /** Shown as the context of a Recent or Top result row that has no subtitle. */
  kind?: 'Heading' | 'Channel' | 'Document'
  /** Picking runs `run` and leaves Command jump open. */
  keepOpen?: boolean
  /** See `DocumentActionItem.needsTap`. */
  needsTap?: boolean
  /** An "All …" row: the group it opens in place, and the row to pick after. */
  expands?: { section: JumpSectionId; revealKey: string }
  variant?: ContextMenuRowVariant
  shortcut?: ShortcutChord
  favorite?: boolean
  roleLabel?: string | null
  accessBadge?: DocumentRowAccessBadge
  unreadCount?: number
  ranges?: readonly MatchRange[]
  ephemeral?: boolean
  category?: PlaceCategory
  run: () => void
}

export interface JumpSection {
  id: JumpSectionId
  label: string
  items: JumpItem[]
  hint?: string
  /** Documents are loading: paint bones where the rows will land. */
  pending?: boolean
  /** A disabled row that says why the group has no rows. */
  note?: string
}

export interface BuildCommandJumpSectionsInput {
  parsed: ParsedCommandJumpQuery
  places: readonly PlaceRow[]
  headingGroup: HeadingJumpGroup
  docActions: readonly DocumentActionItem[]
  docsSource: readonly OwnedDocument[]
  documentId: string
  hasLiveEditor: boolean
  canFindInPad: boolean
  fullRead: boolean
  isMobile: boolean
  navigate: (path: string) => void
  expanded: ReadonlySet<JumpSectionId>
  pickedKey: string | null
  docsPending: boolean
  docsError: boolean
  signedOut: boolean
  retryDocs: () => void
}

export type CommandJumpVariant = 'dialog' | 'sheet'

export interface CommandJumpPanelProps {
  surface: CommandJumpSurface
  onPick: (run: () => void, needsTap?: boolean) => void
  /** `sheet` is the phone host: scope chips, 48px rows, no footer. */
  variant?: CommandJumpVariant
}

export interface CommandJumpResultsProps {
  baseId: string
  listId: string
  variant: CommandJumpVariant
  sections: readonly JumpSection[]
  resultCount: number
  activeIndex: number
  /** "No matches …" line, shown above Actions. */
  message: string | null
  /** What the live region says when there is no result. */
  emptyStatus: string
  loadErrorMessage: string | null
  hasText: boolean
  hasScope: boolean
  platform: ShortcutPlatform
  optionId: (index: number) => string
  onHoverIndex: (index: number) => void
  onPickItem: (item: JumpItem) => void
}
