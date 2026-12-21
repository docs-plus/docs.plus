import type { SemanticDocColor } from '@docs.plus/doc-diff/semanticColors'
import type { Editor } from '@tiptap/core'
import type { IconType } from 'react-icons'

import type {
  ActiveBoundedMarkSummary,
  BoundedInlineMarkKind
} from '../extensions/boundedInlineMarks'

export const SLASH_LISTBOX_ID = 'slash-menu-listbox'
export const slashOptionId = (id: string): string => `slash-menu-option-${id}`

export type SlashGroup =
  'active' | 'recent' | 'table' | 'blocks' | 'media' | 'inline' | 'textColor' | 'highlight'

export type SlashCategoryFilter = 'all' | 'table' | 'blocks' | 'color' | 'highlight' | 'inline'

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
  headingLevel: number | null
  isSubtitle: boolean
  activeMarks: ActiveBoundedMarkSummary
  canComment: boolean
  canClearFormatting: boolean
}

export type SlashItem = {
  id: string
  label: string
  subtitle?: string
  group?: SlashGroup
  icon: IconType
  /** Short text glyph rendered in place of `icon` (e.g. `H1`, `Aa`, `T`). */
  glyph?: string
  swatch?: SlashSwatch
  /** Markdown input-rule trigger shown on desktop top-level paragraphs, e.g. `##` or `-`. */
  markdownHint?: string
  shortcut?: string
  /** Short aliases a query may start with, such as `h3` or `ul`. */
  aliases: string[]
  keywords?: string[]
  /** Hidden in empty-query browse, surfaced immediately when the user types a query. */
  searchOnly?: boolean
  /** True for inline commands that preserve the trigger space and active caret marks across `/query` removal. */
  inline?: boolean
  can: (editor: Editor, context: SlashContext) => boolean
  run: (editor: Editor, context: SlashContext) => void
}

export type SlashCatalogItem = SlashItem & {
  subtitle: string
  group: SlashGroup
  /** Set on bounded-mark exit items so ranking, active-group pinning, and Recent exclusion stay data-driven. */
  exitKind?: BoundedInlineMarkKind
}

export type SlashSession = {
  query: string
  /** Visible items after applying `categoryFilter` (when `query` is empty). */
  items: SlashItem[]
  /** Unfiltered items before `categoryFilter`, so mobile sheets know which category chips exist. */
  unfilteredItems: SlashItem[]
  categoryFilter: SlashCategoryFilter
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
