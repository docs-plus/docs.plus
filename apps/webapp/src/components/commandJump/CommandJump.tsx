import { useHistoryHash } from '@components/pages/history/historyShareUrl'
import { DocumentRowAccessIcon } from '@components/settings/components/DocumentRowLabel'
import {
  readCachedDocumentFavorite,
  readCachedDocumentFollow
} from '@components/settings/documentsQueryKey'
import { useOwnerDocuments } from '@components/settings/hooks/useOwnerDocuments'
import type {
  DocumentRowAccessBadge,
  DocumentSortKey,
  OwnedDocument
} from '@components/settings/types'
import { projectDocumentRow } from '@components/settings/utils/documentRowState'
import {
  buildDocumentActions,
  type DocumentActionItem,
  flattenDocumentActions
} from '@components/TipTap/pad-title-section/documentActions'
import { ContextMenuRow, type ContextMenuRowVariant } from '@components/ui/ContextMenu'
import { Modal, ModalContent, ModalHeading } from '@components/ui/Dialog'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import TextInput from '@components/ui/TextInput'
import UnreadBadge from '@components/ui/UnreadBadge'
import { Icons } from '@icons'
import { padOverlays } from '@services/padOverlays'
import { padUrl } from '@services/padUrl'
import { useAuthStore, useStore } from '@stores'
import { QueryClientContext } from '@tanstack/react-query'
import { selectCallerUserId } from '@utils/documentAccessPolicy'
import { matchesShortcut, SHORTCUTS } from '@utils/shortcuts'
import debounce from 'lodash/debounce'
import { useRouter } from 'next/router'
import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { IconType } from 'react-icons'

import {
  buildHeadingRows,
  buildPlaceRows,
  type CommandJumpSurface,
  type HeadingJumpGroup,
  type PlaceRow
} from './buildPlaceRows'

// #247's Owner live list key: empty search under Last opened. Do not fork it.
const PAD_SORT: DocumentSortKey = 'lastOpenedAt_desc'
// Shared rows omit `lastOpenedAt`, so they query their own scope sorted by Last modified.
const SHARED_PAD_SORT: DocumentSortKey = 'updatedAt_desc'
const SEARCH_DEBOUNCE_MS = 350
const EMPTY_QUERY_DOC_ACTION_LIMIT = 4

type JumpItem = {
  key: string
  label: string
  icon: IconType
  variant?: ContextMenuRowVariant
  favorite?: boolean
  roleLabel?: string | null
  accessBadge?: DocumentRowAccessBadge
  unreadCount?: number
  run: () => void
}

const matches = (text: string, term: string) => text.toLowerCase().includes(term)

interface PanelProps {
  surface: CommandJumpSurface
  places: PlaceRow[]
  headingGroup: HeadingJumpGroup
  docActions: DocumentActionItem[]
  userId: string
  onPick: (run: () => void) => void
  navigate: (path: string) => void
}

function CommandJumpPanel({
  surface,
  places,
  headingGroup,
  docActions,
  userId,
  onPick,
  navigate
}: PanelProps) {
  const baseId = useId()
  const listId = `${baseId}-list`
  const [query, setQuery] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [active, setActive] = useState(0)

  const debouncedSetSearch = useMemo(
    () => debounce((value: string) => setSearchTerm(value), SEARCH_DEBOUNCE_MS),
    []
  )
  useEffect(() => () => debouncedSetSearch.cancel(), [debouncedSetSearch])

  // With an empty term both calls share one key. While a typed search loads, the
  // live list filtered on the client fills in, so rows do not blink.
  const live = useOwnerDocuments({ userId, scope: 'owned', searchQuery: '', sortKey: PAD_SORT })
  const searched = useOwnerDocuments({
    userId,
    scope: 'owned',
    searchQuery: searchTerm,
    sortKey: PAD_SORT
  })
  const sharedLive = useOwnerDocuments({
    userId,
    scope: 'shared',
    searchQuery: '',
    sortKey: SHARED_PAD_SORT
  })
  const sharedSearched = useOwnerDocuments({
    userId,
    scope: 'shared',
    searchQuery: searchTerm,
    sortKey: SHARED_PAD_SORT
  })

  const term = query.trim().toLowerCase()
  const placeItems: JumpItem[] = places
    .filter(
      (place) =>
        matches(place.label, term) || Boolean(place.keywords?.some((kw) => matches(kw, term)))
    )
    .map((place) => ({
      key: `place:${place.id}`,
      label: place.label,
      icon: place.icon,
      run: place.run
    }))

  const headingItems: JumpItem[] = headingGroup.rows
    .filter(
      (row) => matches(row.label, term) || Boolean(row.keywords?.some((kw) => matches(kw, term)))
    )
    .map((row) => ({
      key: `heading:${row.id}`,
      label: row.label,
      icon: row.icon,
      unreadCount: row.unreadCount,
      run: row.run
    }))

  // Keep empty-query view compact (top 3–4 frequent document actions) and reveal the full
  // unified action list as soon as the user starts typing.
  const docActionItems: JumpItem[] = (
    term === ''
      ? docActions
          .filter((action) => action.featuredInCommandJump)
          .slice(0, EMPTY_QUERY_DOC_ACTION_LIMIT)
      : docActions.filter((action) => {
          const displayLabel = action.commandLabel ?? action.label
          return (
            matches(displayLabel, term) ||
            matches(action.label, term) ||
            Boolean(action.keywords?.some((kw) => matches(kw, term)))
          )
        })
  ).map((action) => ({
    key: `doc-action:${action.id}`,
    label: action.commandLabel ?? action.label,
    icon: action.icon,
    variant: action.variant,
    run: () => action.run?.()
  }))

  const pads: OwnedDocument[] = searched.data?.pages[0]?.docs ?? live.data?.pages[0]?.docs ?? []
  const padItems: JumpItem[] = pads
    .filter((doc) => matches(doc.title || doc.slug, term))
    .map((doc) => {
      const row = projectDocumentRow(doc, { scope: 'owned', isOwnerOverride: true })
      return {
        key: `pad:${doc.documentId}`,
        label: doc.title || doc.slug,
        icon: Icons.fileText,
        favorite: row.isFavorite,
        accessBadge: row.accessBadge,
        run: () => navigate(padUrl.link({ kind: 'document', slug: doc.slug }, 'path'))
      }
    })

  const sharedPads: OwnedDocument[] =
    sharedSearched.data?.pages[0]?.docs ?? sharedLive.data?.pages[0]?.docs ?? []
  const sharedItems: JumpItem[] = sharedPads
    .filter((doc) => matches(doc.title || doc.slug, term))
    .map((doc) => {
      const row = projectDocumentRow(doc, { scope: 'shared', isOwnerOverride: false })
      return {
        key: `shared:${doc.documentId}`,
        label: doc.title || doc.slug,
        icon: Icons.fileText,
        favorite: row.isFavorite,
        roleLabel: row.roleLabel,
        accessBadge: row.accessBadge,
        run: () => navigate(padUrl.link({ kind: 'document', slug: doc.slug }, 'path'))
      }
    })

  const items = [...placeItems, ...headingItems, ...docActionItems, ...padItems, ...sharedItems]
  // The debounce window counts as loading, or a pad beyond the live page reads as missing.
  const docsQuery = searchTerm ? searched : live
  const sharedDocsQuery = searchTerm ? sharedSearched : sharedLive
  const isSearching =
    Boolean(userId) &&
    (query.trim() !== searchTerm || docsQuery.isLoading || sharedDocsQuery.isLoading)
  const ownedFailed = Boolean(userId) && docsQuery.isError
  const sharedFailed = Boolean(userId) && sharedDocsQuery.isError
  const loadErrorMessage =
    ownedFailed && sharedFailed
      ? 'Could not load documents.'
      : ownedFailed
        ? 'Could not load your documents.'
        : sharedFailed
          ? 'Could not load shared documents.'
          : null
  // One live region reads this line, so nothing speaks twice.
  const emptyStatus = isSearching ? 'Searching…' : (loadErrorMessage ?? 'No matches.')
  const activeIndex = items.length === 0 ? -1 : Math.min(active, items.length - 1)
  const optionId = useCallback((index: number) => `${baseId}-option-${index}`, [baseId])

  useEffect(() => {
    if (activeIndex < 0) return
    document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: 'nearest' })
  }, [optionId, activeIndex])

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (items.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((activeIndex + step + items.length) % items.length)
      return
    }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing && activeIndex >= 0) {
      event.preventDefault()
      onPick(items[activeIndex].run)
    }
  }

  const renderGroup = (label: string, group: JumpItem[], offset: number) => {
    if (group.length === 0) return null
    const headingId = `${baseId}-${label.toLowerCase().replace(/\s+/g, '-')}`
    return (
      <div role="group" aria-labelledby={headingId} className="py-1">
        <ListGroupLabel as="div" id={headingId} className="px-3 pt-1 pb-1">
          {label}
        </ListGroupLabel>
        {group.map((item, i) => {
          const index = offset + i
          const Icon = item.icon
          const isActive = index === activeIndex
          return (
            // A div, not a button: the combobox keeps focus in the input and adds no tab stops.
            <div
              key={item.key}
              id={optionId(index)}
              role="option"
              aria-selected={isActive}
              // Keep focus in the input, so the phone keyboard and the combobox stay put.
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => !isActive && setActive(index)}
              onClick={() => onPick(item.run)}
              className="mx-1.5">
              <ContextMenuRow
                active={isActive}
                variant={item.variant}
                icon={<Icon size={16} aria-hidden />}>
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="truncate">{item.label}</span>
                  {item.favorite && (
                    <Icons.star
                      size={13}
                      className="text-accent fill-accent shrink-0"
                      aria-label="Favorite"
                    />
                  )}
                  <DocumentRowAccessIcon badge={item.accessBadge ?? null} size={13} />
                  {item.roleLabel && (
                    <span className="badge badge-sm badge-soft ml-auto shrink-0">
                      {item.roleLabel}
                    </span>
                  )}
                  {item.unreadCount != null && item.unreadCount > 0 && (
                    <UnreadBadge
                      count={item.unreadCount}
                      size="sm"
                      variant="error"
                      className="ml-auto shrink-0"
                    />
                  )}
                </span>
              </ContextMenuRow>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <>
      <ModalHeading className="sr-only">Command jump</ModalHeading>
      <div className="border-base-300 shrink-0 border-b p-2">
        <TextInput
          ghost
          startIcon={Icons.search}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
            debouncedSetSearch(event.target.value.trim())
          }}
          onKeyDown={onKeyDown}
          placeholder={
            surface === 'pad'
              ? 'Jump to a channel, place, or document'
              : 'Jump to a place or a document'
          }
          aria-label="Jump to"
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      {/* One scroll box for the rows and the bones, so loaded Documents land where the bones sat. */}
      <div className="min-h-0 overflow-y-auto">
        <div id={listId} role="listbox" aria-label="Results">
          {renderGroup('Places', placeItems, 0)}
          {renderGroup(headingGroup.label, headingItems, placeItems.length)}
          {renderGroup('This document', docActionItems, placeItems.length + headingItems.length)}
          {renderGroup(
            'Documents',
            padItems,
            placeItems.length + headingItems.length + docActionItems.length
          )}
          {renderGroup(
            'Shared with me',
            sharedItems,
            placeItems.length + headingItems.length + docActionItems.length + padItems.length
          )}
        </div>
        {/* The bones hold the Documents slot, under any Places rows, while a search shows no documents. */}
        {isSearching && padItems.length === 0 && sharedItems.length === 0 ? (
          <DocumentRowsSkeleton />
        ) : items.length === 0 ? (
          <p aria-hidden className="text-base-content/60 px-3 py-6 text-center text-sm">
            {emptyStatus}
          </p>
        ) : (
          !isSearching &&
          loadErrorMessage && (
            <p
              aria-hidden
              className="text-meta text-base-content/60 border-base-300 border-t px-3 py-2 text-center">
              {loadErrorMessage}
            </p>
          )
        )}
      </div>
      <p className="sr-only" aria-live="polite">
        {items.length === 0
          ? emptyStatus
          : `${items.length === 1 ? '1 result' : `${items.length} results`}${!isSearching && loadErrorMessage ? `. ${loadErrorMessage}` : ''}`}
      </p>
    </>
  )
}

/**
 * The real Documents label and rows, with bones for the titles. No parent carries `group`,
 * so the rows show no hover fill. It sits after the listbox, which owns only options.
 */
function DocumentRowsSkeleton() {
  return (
    <div aria-hidden className="py-1">
      <ListGroupLabel as="div" className="px-3 pt-1 pb-1">
        Documents
      </ListGroupLabel>
      {['w-2/3', 'w-1/2'].map((width) => (
        <div key={width} className="mx-1.5">
          <ContextMenuRow className="cursor-default" icon={<Icons.fileText size={16} />}>
            <span className="flex h-5 items-center">
              <span className={`skeleton h-3.5 ${width}`} />
            </span>
          </ContextMenuRow>
        </div>
      ))}
    </div>
  )
}

// Runs a pick once the dialog has unmounted and the focus manager has handed focus back,
// so Find, Filter, and Settings keep the focus they take.
function RunPickOnUnmount({ pickRef }: { pickRef: React.RefObject<(() => void) | null> }) {
  useEffect(
    () => () => {
      const run = pickRef.current
      pickRef.current = null
      if (run) window.setTimeout(run, 0)
    },
    [pickRef]
  )
  return null
}

/**
 * Command jump (#254): Mod+Shift+K opens a named go-to list of places and owned pads.
 * Firefox on Windows and Linux uses Ctrl+Shift+K for the Web Console. A page may take it,
 * so this shadows that key while the page is open; F12 still opens DevTools.
 */
export function CommandJump({ surface }: { surface: CommandJumpSurface }) {
  const router = useRouter()
  const queryClient = useContext(QueryClientContext)
  const [open, setOpen] = useState(false)
  const [places, setPlaces] = useState<PlaceRow[]>([])
  const [headingGroup, setHeadingGroup] = useState<HeadingJumpGroup>({
    label: 'Headings',
    rows: []
  })
  const [docActions, setDocActions] = useState<DocumentActionItem[]>([])
  const pickRef = useRef<(() => void) | null>(null)

  const user = useAuthStore((state) => state.profile)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const isMobile = useStore((state) => state.settings.editor.isMobile) ?? false
  const { isHistory } = useHistoryHash()
  const signedIn = Boolean(user && isAuthServiceAvailable)

  // Never `_blank`: one pad window per person (#261).
  const navigate = useCallback((path: string) => void router.push(path), [router])

  const openJump = useCallback(() => {
    const settings = useStore.getState().settings
    const callerUserId = selectCallerUserId(useAuthStore.getState())
    const ctx = {
      surface,
      signedIn,
      isHistory,
      isMobile,
      // Read at open, not at render: a render-scope `editor` would stay alive in the
      // closure context that the stable `navigate` shares, and keep an old pad (#781).
      editor: settings.editor.instance ?? null,
      navigate
    }
    setPlaces(buildPlaceRows(ctx))
    setHeadingGroup(buildHeadingRows(ctx))
    if (surface === 'pad' && !isHistory) {
      const documentId = settings.metadata?.documentId
      setDocActions(
        flattenDocumentActions(
          buildDocumentActions({
            surface: 'commandJump',
            settings,
            callerUserId,
            isMobile,
            queryClient,
            isFavorite: readCachedDocumentFavorite(queryClient, callerUserId, documentId),
            isFollowing: readCachedDocumentFollow(queryClient, {
              documentId,
              userId: callerUserId
            })
          })
        )
      )
    } else {
      setDocActions([])
    }
    setOpen(true)
  }, [surface, signedIn, isHistory, isMobile, navigate, queryClient])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, SHORTCUTS.commandJump)) return
      if (open) {
        event.preventDefault()
        setOpen(false)
        return
      }
      if (!padOverlays.canRun('command-jump')) return
      event.preventDefault()
      if (!event.repeat) openJump()
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, openJump])

  const onPick = useCallback((run: () => void) => {
    pickRef.current = run
    setOpen(false)
  }, [])

  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalContent
        size="lg"
        align="top"
        className="max-h-[min(32rem,80vh)] sm:mt-[12vh]"
        data-testid="command-jump">
        <CommandJumpPanel
          surface={surface}
          places={places}
          headingGroup={headingGroup}
          docActions={docActions}
          userId={signedIn && user ? user.id : ''}
          onPick={onPick}
          navigate={navigate}
        />
        <RunPickOnUnmount pickRef={pickRef} />
      </ModalContent>
    </Modal>
  )
}

export default CommandJump
