import type { SemanticDocColor } from '@docs.plus/doc-diff/semanticColors'
import type { Editor } from '@tiptap/core'
import type { MatchRange } from '@utils/fuzzySearch'
import type { IconType } from 'react-icons'

import type {
  ActiveBoundedMarkSummary,
  BoundedInlineMarkKind
} from '../extensions/boundedInlineMarks'

export const SLASH_LISTBOX_ID = 'slash-menu-listbox'
export const slashOptionId = (id: string): string => `slash-menu-option-${id}`

export type SlashGroup =
  | 'active'
  | 'recent'
  | 'table'
  | 'blocks'
  | 'turnInto'
  | 'insert'
  | 'atCursor'
  | 'textColor'
  | 'highlight'

export type SlashCaretPosition = 'start' | 'middle' | 'end'

export type SlashBlockKind =
  'paragraph' | 'heading' | 'listItem' | 'taskItem' | 'blockquote' | 'tableCell' | 'other'

export type ListNodeName = 'bulletList' | 'orderedList' | 'taskList'

export type SlashSwatch = {
  kind: 'text' | 'highlight'
  color: SemanticDocColor | null
}

export type SlashContext = {
  blockKind: SlashBlockKind
  isEmptyBlock: boolean
  isTopLevelParagraph: boolean
  caretPosition: SlashCaretPosition
  inTable: boolean
  inList: boolean
  nearestListType: ListNodeName | null
  inBlockquote: boolean
  inHeading: boolean
  /** Node name of the top-level block that holds the caret. */
  topBlockName: string
  headingLevel: number | null
  isSubtitle: boolean
  activeMarks: ActiveBoundedMarkSummary
  canComment: boolean
  canClearFormatting: boolean
}

export type SlashItem = {
  id: string
  label: string
  group: SlashGroup
  icon: IconType
  swatch?: SlashSwatch
  /** Markdown input-rule trigger shown on desktop top-level paragraphs, e.g. `##` or `-`. */
  markdownHint?: string
  shortcut?: string
  /** Fixed right-edge text, such as `3×3`. */
  note?: string
  /** True when the block lands after the caret's top-level block. The row and `run` share it. */
  placesBelow?: (context: SlashContext) => boolean
  danger?: boolean
  /** Short aliases a query may start with, such as `h3` or `ul`. */
  aliases: string[]
  keywords?: string[]
  /** Hidden in empty-query browse, surfaced immediately when the user types a query. */
  searchOnly?: boolean
  /** True for inline commands that preserve the trigger space and active caret marks across `/query` removal. */
  inline?: boolean
  /** A row that opens a swatch grid and never runs itself. */
  swatches?: SlashItem[]
  /** Set when the row is blocked here. The row is disabled and shows this text. */
  disabledReason?: string
  /** Query matches inside `label`, for the bold letters. */
  matchRanges?: MatchRange[]
  can: (editor: Editor, context: SlashContext) => boolean
  run: (editor: Editor, context: SlashContext) => void
}

export type SlashCatalogItem = SlashItem & {
  /** A reason rules the row out here, and a typed query can show it disabled. */
  blockedReason?: (context: SlashContext) => string | null
  /** Marks the two browse rows that open a swatch grid. */
  opensSwatches?: SlashSwatch['kind']
  /** Set on bounded-mark exit items so ranking, active-group pinning, and Recent exclusion stay data-driven. */
  exitKind?: BoundedInlineMarkKind
}

export type SlashSession = {
  query: string
  /** Rows that the keyboard moves through: the list, or the open swatch grid. */
  items: SlashItem[]
  listItems: SlashItem[]
  /** The row whose swatch grid is open, else `null`. */
  opened: SlashItem | null
  /** `-1` when every row is disabled. */
  selectedIndex: number
  context: SlashContext | null
  pick: (item: SlashItem) => void
}

export type SlashSessionSyncInput = {
  query: string
  items: SlashItem[]
  pick: (item: SlashItem) => void
  loading?: boolean
  context?: SlashContext | null
}

export type SlashQueryResult = {
  items: SlashItem[]
  context: SlashContext
}
