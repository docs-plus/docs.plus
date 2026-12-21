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
  PlaceRow
} from './types'

const EMPTY_QUERY_DOC_ACTION_LIMIT = 4
const PROMOTED_DOC_ACTION_IDS = new Set(['exit-full-read', 'pad-mode-editing'])

const toPlaceItem = (p: PlaceRow): JumpItem => ({
  key: `place:${p.id}`,
  label: p.label,
  subtitle: p.subtitle,
  icon: p.icon,
  shortcut: p.shortcut,
  unreadCount: p.unreadCount,
  category: p.category,
  run: p.run
})

const toDocActionItem = (a: DocumentActionItem, ranges?: readonly MatchRange[]): JumpItem => ({
  key: `doc-action:${a.id}`,
  label: a.commandLabel ?? a.label,
  icon: a.icon,
  variant: a.variant,
  shortcut: a.shortcut,
  ranges,
  run: () => a.run?.()
})

const toHeadingItem = (
  row: HeadingJumpRow,
  forceChannels: boolean,
  documentId: string,
  ranges?: readonly MatchRange[]
): JumpItem => ({
  key: `heading:${row.id}`,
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

/**
 * Projects, ranks, and groups Command Jump items across Places, Headings/Channels,
 * This document, Documents, Recent, and dynamic query actions with zero duplicate mappers.
 */
export function buildCommandJumpSections(input: BuildCommandJumpSectionsInput): {
  sections: JumpSection[]
  items: JumpItem[]
  docItemCount: number
} {
  const { parsed, places, headingGroup, docActions, docsSource, documentId, navigate } = input
  const { scope, query } = parsed
  const isEmpty = query === ''
  const hidesPlaces = scope === 'headings' || scope === 'channels' || scope === 'filter'

  // Promote context-critical doc mode actions (`exit-full-read`, `pad-mode-editing`) from
  // `documentActions` into the top Places/Commands group so they keep a single definition.
  const promoted = docActions.filter((a) => PROMOTED_DOC_ACTION_IDS.has(a.id))
  const regularDocActions = docActions.filter((a) => !PROMOTED_DOC_ACTION_IDS.has(a.id))

  const placeEntries = [
    ...promoted.map((a) => ({
      item: { ...toDocActionItem(a), category: 'command' as const },
      target: { label: a.commandLabel ?? a.label, keywords: a.keywords },
      searchOnly: false
    })),
    ...places.map((p) => ({
      item: toPlaceItem(p),
      target: { label: p.label, keywords: p.keywords, subtitle: p.subtitle },
      searchOnly: Boolean(p.searchOnly)
    }))
  ]

  const placeItems = hidesPlaces
    ? []
    : rankCommandJumpEntries(
        placeEntries.filter((e) =>
          scope === 'commands' ? e.item.category === 'command' : !(isEmpty && e.searchOnly)
        ),
        query,
        (e) => e.target,
        (e, ranges) => (ranges ? { ...e.item, ranges } : e.item)
      )

  const forceChannels = scope === 'channels'
  const headingItems =
    scope === 'commands'
      ? []
      : rankCommandJumpEntries(
          headingGroup.rows,
          query,
          (r) => ({ label: r.label, keywords: r.keywords, subtitle: r.subtitle }),
          (r, ranges) => toHeadingItem(r, forceChannels, documentId, ranges),
          (a, b) =>
            forceChannels && b.item.unreadCount !== a.item.unreadCount
              ? b.item.unreadCount - a.item.unreadCount
              : b.score - a.score || a.index - b.index
        )

  const docActionSource =
    isEmpty && scope === 'all'
      ? regularDocActions
          .filter((a) => a.featuredInCommandJump)
          .slice(0, EMPTY_QUERY_DOC_ACTION_LIMIT)
      : regularDocActions
  const docActionItems = hidesPlaces
    ? []
    : rankCommandJumpEntries(
        docActionSource,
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

  const quickActionItems = buildQuickActions(input, docItems.length, placeItems)
  const recentItems =
    scope === 'all' && isEmpty
      ? resolveCommandJumpRecents([
          ...placeEntries.map((e) => e.item),
          ...headingItems,
          ...regularDocActions.map((a) => toDocActionItem(a)),
          ...docItems
        ])
      : []

  const rawSections: JumpSection[] =
    scope === 'filter'
      ? [
          { label: 'Filter sections', items: quickActionItems },
          { label: headingGroup.label, items: headingItems }
        ]
      : [
          { label: 'Recent', items: recentItems },
          { label: scope === 'commands' ? 'Commands' : 'Places', items: placeItems },
          { label: forceChannels ? 'Channels' : headingGroup.label, items: headingItems },
          { label: 'This document', items: docActionItems },
          { label: 'Documents', items: docItems },
          { label: 'Actions', items: quickActionItems }
        ]

  const sections = rawSections.filter((s) => s.items.length > 0)
  return { sections, items: sections.flatMap((s) => s.items), docItemCount: docItems.length }
}
