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
  raw: string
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
  /** Hidden in empty browse; surfaced as soon as the user types or uses `>` scope. */
  searchOnly?: boolean
  category?: PlaceCategory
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

export interface JumpItem {
  key: string
  label: string
  subtitle?: string
  icon: IconType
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
  label: string
  items: JumpItem[]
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
}

export interface CommandJumpPanelProps {
  surface: CommandJumpSurface
  onPick: (run: () => void) => void
}

export interface CommandJumpResultsProps {
  baseId: string
  listId: string
  sections: readonly JumpSection[]
  totalItems: number
  docItemCount: number
  activeIndex: number
  isSearchingDocs: boolean
  emptyStatus: string
  loadErrorMessage: string | null
  platform: ShortcutPlatform
  optionId: (index: number) => string
  onHoverIndex: (index: number) => void
  onPickItem: (item: JumpItem) => void
}
