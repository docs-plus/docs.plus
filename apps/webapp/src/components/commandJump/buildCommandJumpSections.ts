import type { OwnedDocument } from '@components/settings/types'
import { projectDocumentRow } from '@components/settings/utils/documentRowState'
import { NEW_PAD_LINK } from '@components/TipTap/hyperlinkPopovers/internalDocumentLink'
import type { DocumentActionItem } from '@components/TipTap/pad-title-section/documentActions'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import type { MatchRange } from '@utils/fuzzySearch'
import { SHORTCUTS } from '@utils/shortcuts'

import { openCaretFind } from './buildPlaceRows'
import { rankCommandJumpEntries, resolveCommandJumpRecents } from './commandJumpSearch'
import type {
  BuildCommandJumpSectionsInput,
  CommandJumpSearchTarget,
  HeadingJumpRow,
  JumpItem,
  JumpSection,
  JumpSectionId,
  PlaceRow
} from './types'

const EMPTY_QUERY_DOC_ACTION_LIMIT = 4
const GROUP_LIMIT = 5
const SHORT_GROUP_LIMIT = 3
const PROMOTED_DOC_ACTION_IDS = new Set(['exit-full-read', 'pad-mode-editing'])
const EXIT_KEYS = new Set([
  ...[...PROMOTED_DOC_ACTION_IDS].map((id) => `doc-action:${id}`),
  'place:history-back-to-live',
  'place:chat-back-to-doc'
])
const FIRST_PLACE_KEYS = ['place:new', 'place:notifications', 'place:settings']
const FIRST_COMMAND_KEYS = ['place:find', 'place:filter', 'place:chat-toggle']

const toPlaceItem = (p: PlaceRow): JumpItem => ({
  key: `place:${p.id}`,
  label: p.label,
  subtitle: p.subtitle,
  icon: p.icon,
  shortcut: p.shortcut,
  unreadCount: p.unreadCount,
  category: p.category,
  searchOnly: p.searchOnly,
  needsTap: p.needsTap,
  run: p.run
})

const toDocActionItem = (a: DocumentActionItem, ranges?: readonly MatchRange[]): JumpItem => ({
  key: `doc-action:${a.id}`,
  label: a.commandLabel ?? a.label,
  icon: a.icon,
  variant: a.variant,
  shortcut: a.shortcut,
  ranges,
  needsTap: a.needsTap,
  run: () => a.run?.()
})

const toHeadingItem = (
  row: HeadingJumpRow,
  forceChannels: boolean,
  documentId: string,
  kind: 'Heading' | 'Channel',
  ranges?: readonly MatchRange[]
): JumpItem => ({
  key: `heading:${row.id}`,
  kind,
  label: row.label,
  subtitle: row.subtitle,
  icon: forceChannels ? (row.id === documentId ? Icons.messagesSquare : Icons.chatroom) : row.icon,
  unreadCount: row.unreadCount,
  ranges,
  run: forceChannels ? row.openChannel : row.run
})

function projectDocItem(doc: OwnedDocument, navigate: (path: string) => void) {
  const row = projectDocumentRow(doc, { scope: 'all' })
  const subtitle = row.isShared
    ? row.roleLabel
      ? `Shared · ${row.roleLabel}`
      : 'Shared'
    : !row.isOwner
      ? 'Joined'
      : undefined
  return {
    item: {
      key: `pad:${doc.documentId}`,
      kind: 'Document',
      label: row.displayName,
      subtitle,
      icon: Icons.fileText,
      favorite: row.isFavorite,
      accessBadge: row.accessBadge,
      run: () => navigate(padUrl.link({ kind: 'document', slug: doc.slug }, 'path'))
    } satisfies JumpItem,
    target: {
      label: row.displayName,
      slug: doc.slug,
      subtitle,
      keywords: [subtitle, row.roleLabel, row.accessBadge?.label].filter((v): v is string =>
        Boolean(v)
      )
    } satisfies CommandJumpSearchTarget
  }
}

function buildQuickActions(
  input: BuildCommandJumpSectionsInput,
  docItemCount: number,
  placeItems: readonly JumpItem[]
): JumpItem[] {
  const trimmed = input.parsed.query.trim()
  const { scope } = input.parsed
  if (!trimmed || (scope !== 'all' && scope !== 'filter')) return []

  const dynamic: JumpItem[] = []
  if (scope === 'all' && input.canFindInPad) {
    dynamic.push({
      key: `query:find:${trimmed}`,
      label: `Find “${trimmed}” in document`,
      icon: Icons.search,
      shortcut: SHORTCUTS.find,
      ephemeral: true,
      needsTap: true,
      run: () => openCaretFind(input.isMobile, trimmed)
    })
  }
  if (input.hasLiveEditor && !input.fullRead) {
    dynamic.push({
      key: `query:filter:${trimmed}`,
      label: `Filter sections by “${trimmed}”`,
      icon: Icons.filter,
      ephemeral: true,
      run: () => {
        if (!input.isMobile && useDesktopPadGeometry.getState().effectiveLayout === 'full') {
          headingChat.setLayout('reveal-document')
        }
        void padUrl.go({ kind: 'filterAdd', term: trimmed })
      }
    })
  }
  if (scope === 'all' && docItemCount === 0 && !placeItems.some((it) => it.key === 'place:new')) {
    dynamic.push({
      key: 'query:new',
      label: NEW_PAD_LINK.label,
      icon: NEW_PAD_LINK.icon,
      ephemeral: true,
      run: () => input.navigate('/new')
    })
  }
  return dynamic
}

type GroupView = Pick<BuildCommandJumpSectionsInput, 'expanded' | 'pickedKey'>

/** The first `max` rows of a group, then one row that opens the rest in place. */
function limitRows(
  section: JumpSectionId,
  rows: JumpItem[],
  max: number,
  moreLabel: string,
  { expanded, pickedKey }: GroupView
): JumpItem[] {
  if (rows.length <= max || expanded.has(section)) return rows
  const hidden = rows.slice(max)
  return [
    ...rows.slice(0, max),
    // Late data can push the picked row past the cut. It stays in view, so the pick holds.
    ...hidden.filter((row) => row.key === pickedKey),
    {
      key: `more:${section}`,
      label: moreLabel,
      expands: { section, revealKey: hidden[0].key },
      run: () => {}
    }
  ]
}

/** Go to and Commands open on a few named rows; the other rows follow them. */
function shortGroup(
  section: JumpSectionId,
  rows: readonly JumpItem[],
  firstKeys: readonly string[],
  moreLabel: string,
  view: GroupView
): JumpItem[] {
  const named = firstKeys.flatMap((key) => rows.find((row) => row.key === key) ?? [])
  const first = named.length
    ? named
    : rows.filter((row) => !row.searchOnly).slice(0, SHORT_GROUP_LIMIT)
  const rest = rows.filter((row) => !first.includes(row))
  return limitRows(section, [...first, ...rest], first.length, moreLabel, view)
}

export const DOCS_LOAD_ERROR = 'Could not load documents. Try again'

/** The Documents group also carries its own states: bones, load error, signed out. */
function documentsSection(
  input: BuildCommandJumpSectionsInput,
  items: JumpItem[],
  docItemCount: number
): JumpSection {
  const section: JumpSection = { id: 'documents', label: 'Documents', items }
  if (input.parsed.scope !== 'all') return section
  if (input.signedOut) return { ...section, note: 'Sign in to search your documents' }
  if (input.docsPending && docItemCount === 0) return { ...section, pending: true }
  if (!input.docsError) return section
  const retry: JumpItem = {
    key: 'docs:retry',
    label: DOCS_LOAD_ERROR,
    icon: Icons.sync,
    keepOpen: true,
    run: input.retryDocs
  }
  return { ...section, items: [...items, retry] }
}

/** Each group's rows, ranked for the query, before a layout places them. */
interface RankedGroups {
  headingLabel: string
  headings: JumpItem[]
  documents: JumpItem[]
  thisDocument: JumpItem[]
  commands: JumpItem[]
  goTo: JumpItem[]
}

/** Empty query, no scope: exits, recents, then a few rows of each group. */
function shortStartSections(
  input: BuildCommandJumpSectionsInput,
  groups: RankedGroups,
  docActions: readonly DocumentActionItem[]
): JumpSection[] {
  const exitItems = groups.commands.filter((it) => EXIT_KEYS.has(it.key))
  const recentItems = resolveCommandJumpRecents([
    ...groups.commands,
    ...groups.goTo,
    ...groups.headings,
    ...groups.thisDocument,
    ...groups.documents
  ]).filter((it) => !EXIT_KEYS.has(it.sourceKey))
  const shown = new Set([
    ...exitItems.map((it) => it.key),
    ...recentItems.map((it) => it.sourceKey)
  ])
  const unseen = (rows: JumpItem[]) => rows.filter((it) => !shown.has(it.key))
  const featured = docActions
    .filter((a) => a.featuredInCommandJump)
    .slice(0, EMPTY_QUERY_DOC_ACTION_LIMIT)
    .map((a) => toDocActionItem(a))

  return [
    { id: 'exit', label: 'Exit', items: exitItems },
    { id: 'recent', label: 'Recent', items: recentItems },
    {
      id: 'headings',
      label: groups.headingLabel,
      hint: 'unread first',
      items: limitRows(
        'headings',
        unseen(groups.headings),
        GROUP_LIMIT,
        `All ${groups.headingLabel.toLowerCase()}`,
        input
      )
    },
    { id: 'thisDocument', label: 'This document', items: unseen(featured) },
    documentsSection(
      input,
      limitRows('documents', unseen(groups.documents), GROUP_LIMIT, 'All documents', input),
      groups.documents.length
    ),
    {
      id: 'goTo',
      label: 'Go to',
      items: shortGroup('goTo', unseen(groups.goTo), FIRST_PLACE_KEYS, 'All places', input)
    },
    {
      id: 'commands',
      label: 'Commands',
      items: shortGroup(
        'commands',
        unseen(groups.commands),
        FIRST_COMMAND_KEYS,
        'All commands',
        input
      )
    }
  ]
}

/** A typed query or a scope: a Top result, then each group. */
function querySections(
  input: BuildCommandJumpSectionsInput,
  groups: RankedGroups,
  quickActionItems: JumpItem[]
): JumpSection[] {
  const { scope, query } = input.parsed
  const needle = query.toLowerCase()
  const startsWith =
    scope === 'all' && needle
      ? [groups.headings, groups.documents, groups.thisDocument, groups.commands, groups.goTo]
          .flat()
          .filter((it) => it.label.toLowerCase().startsWith(needle))
      : []
  const top = startsWith.find((it) => it.label.toLowerCase() === needle) ?? startsWith[0]
  // A scope with no text is a browse of that group, so it shows every row.
  const group = (id: JumpSectionId, rows: JumpItem[]): JumpItem[] => {
    const rest = rows.filter((it) => it !== top)
    return needle ? limitRows(id, rest, GROUP_LIMIT, 'Show all', input) : rest
  }
  const headings: JumpSection = {
    id: 'headings',
    label: groups.headingLabel,
    items: group('headings', groups.headings)
  }
  if (scope === 'filter') {
    return [{ id: 'filter', label: 'Filter sections', items: quickActionItems }, headings]
  }
  const documents = documentsSection(
    input,
    group('documents', groups.documents),
    groups.documents.length
  )
  const thisDocument: JumpSection = {
    id: 'thisDocument',
    label: 'This document',
    items: group('thisDocument', groups.thisDocument)
  }
  const commands: JumpSection = {
    id: 'commands',
    label: 'Commands',
    items: group('commands', groups.commands)
  }
  return [
    { id: 'top', label: 'Top result', items: top ? [top] : [] },
    headings,
    documents,
    // The `>` browse keeps Commands first, so an exit row stays at the top.
    ...(scope === 'commands' ? [commands, thisDocument] : [thisDocument, commands]),
    { id: 'goTo', label: 'Go to', items: group('goTo', groups.goTo) },
    { id: 'actions', label: 'Actions', items: quickActionItems }
  ]
}

/**
 * Projects, ranks, and groups Command Jump items. An empty query gives a short start; a typed
 * query gives a Top result and then each group. Every row stays reachable by "All …" or text.
 */
export function buildCommandJumpSections(input: BuildCommandJumpSectionsInput): {
  sections: JumpSection[]
  items: JumpItem[]
  noMatches: boolean
} {
  const { parsed, places, headingGroup, docActions, docsSource, documentId, navigate } = input
  const { scope, query } = parsed
  const isEmpty = query === ''
  const hidesPlaces = scope === 'headings' || scope === 'channels' || scope === 'filter'

  // Promote context-critical doc mode actions (`exit-full-read`, `pad-mode-editing`) from
  // `documentActions` into the Commands rows so they keep a single definition.
  const promoted = docActions.filter((a) => PROMOTED_DOC_ACTION_IDS.has(a.id))
  const regularDocActions = docActions.filter((a) => !PROMOTED_DOC_ACTION_IDS.has(a.id))

  const placeEntries = [
    ...promoted.map((a) => ({
      item: { ...toDocActionItem(a), category: 'command' as const },
      target: { label: a.commandLabel ?? a.label, keywords: a.keywords }
    })),
    ...places.map((p) => ({
      item: toPlaceItem(p),
      target: { label: p.label, keywords: p.keywords, subtitle: p.subtitle }
    }))
  ]

  const placeItems = hidesPlaces
    ? []
    : rankCommandJumpEntries(
        placeEntries.filter((e) => scope !== 'commands' || e.item.category === 'command'),
        query,
        (e) => e.target,
        (e, ranges) => (ranges ? { ...e.item, ranges } : e.item)
      )
  const commandItems = placeItems.filter((it) => it.category === 'command')
  const goToItems = placeItems.filter((it) => it.category !== 'command')

  const forceChannels = scope === 'channels'
  const headingLabelText = forceChannels ? 'Channels' : headingGroup.label
  const headingKind = headingLabelText === 'Channels' ? 'Channel' : 'Heading'
  const headingItems =
    scope === 'commands'
      ? []
      : rankCommandJumpEntries(
          headingGroup.rows,
          query,
          (r) => ({ label: r.label, keywords: r.keywords, subtitle: r.subtitle }),
          (r, ranges) => toHeadingItem(r, forceChannels, documentId, headingKind, ranges),
          (a, b) =>
            forceChannels && b.item.unreadCount !== a.item.unreadCount
              ? b.item.unreadCount - a.item.unreadCount
              : b.score - a.score || a.index - b.index
        )

  const docActionItems = hidesPlaces
    ? []
    : rankCommandJumpEntries(
        regularDocActions,
        query,
        (a) => ({
          label: a.commandLabel ?? a.label,
          keywords: a.commandLabel ? [a.label, ...(a.keywords ?? [])] : a.keywords
        }),
        toDocActionItem
      )

  const projectedDocs = scope === 'all' ? docsSource.map((d) => projectDocItem(d, navigate)) : []
  const docItems = rankCommandJumpEntries(
    projectedDocs,
    query,
    (e) => e.target,
    (e, ranges) => (ranges ? { ...e.item, ranges } : e.item)
  )

  const groups: RankedGroups = {
    headingLabel: headingLabelText,
    headings: headingItems,
    documents: docItems,
    thisDocument: docActionItems,
    commands: commandItems,
    goTo: goToItems
  }
  const sections =
    scope === 'all' && isEmpty
      ? shortStartSections(input, groups, regularDocActions)
      : querySections(input, groups, buildQuickActions(input, docItems.length, placeItems))

  const visible = sections.filter((s) => s.items.length > 0 || s.pending || s.note)
  const noMatches =
    !isEmpty &&
    scope !== 'filter' &&
    !input.docsPending &&
    !input.docsError &&
    visible.every((s) => s.id === 'actions' || s.items.length === 0)
  return { sections: visible, items: visible.flatMap((s) => s.items), noMatches }
}
