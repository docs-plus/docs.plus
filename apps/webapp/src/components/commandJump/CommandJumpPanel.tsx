import { useHistoryHash } from '@components/pages/history/historyShareUrl'
import { MERGED_DOCUMENTS_SORT } from '@components/settings/documentsQueryKey'
import { useOwnerDocuments } from '@components/settings/hooks/useOwnerDocuments'
import type { OwnedDocument } from '@components/settings/types'
import {
  buildDocumentActions,
  flattenDocumentActions
} from '@components/TipTap/pad-title-section/documentActions'
import TextInput from '@components/ui/TextInput'
import { useOpenPadMembership } from '@hooks/useOpenPadMembership'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { Icons } from '@icons'
import { selectDocumentId, useAuthStore, useStore } from '@stores'
import { QueryClientContext } from '@tanstack/react-query'
import { selectCallerUserId } from '@utils/documentAccessPolicy'
import debounce from 'lodash/debounce'
import { useRouter } from 'next/router'
import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'

import { buildCommandJumpSections } from './buildCommandJumpSections'
import { buildHeadingRows } from './buildHeadingRows'
import { buildPlaceRows, canFindInPad } from './buildPlaceRows'
import { CommandJumpResults } from './CommandJumpResults'
import { parseCommandJumpQuery, recordCommandJumpRecent } from './commandJumpSearch'
import type { CommandJumpPanelProps, JumpItem } from './types'

const SEARCH_DEBOUNCE_MS = 350
const EMPTY_DOCS: readonly OwnedDocument[] = []

export function CommandJumpPanel({ surface, onPick }: CommandJumpPanelProps) {
  const router = useRouter()
  const queryClient = useContext(QueryClientContext)
  const platform = useShortcutPlatform()
  const baseId = useId()
  const listId = `${baseId}-list`
  const [query, setQuery] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const callerUserId = useAuthStore(selectCallerUserId)
  const isAuthServiceAvailable = useStore((s) => s.settings.isAuthServiceAvailable)
  const isMobile = useStore((s) => s.settings.editor.isMobile) ?? false
  const documentId = useStore(selectDocumentId) ?? ''
  const workspaceJoin = useStore((s) => s.settings.workspaceJoin)
  const fullRead = useStore((s) => s.settings.fullRead)
  const { isHistory } = useHistoryHash()
  const userId = isAuthServiceAvailable ? (callerUserId ?? '') : ''
  const signedIn = Boolean(userId)
  const livePad = surface === 'pad' && !isHistory

  // Never `_blank`: one pad window per person (#261).
  const navigate = useCallback((path: string) => void router.push(path), [router])
  const debouncedSetSearch = useMemo(
    () => debounce((value: string) => setSearchTerm(value), SEARCH_DEBOUNCE_MS),
    []
  )
  useEffect(() => () => debouncedSetSearch.cancel(), [debouncedSetSearch])

  const parsed = parseCommandJumpQuery(query)
  const docSearchTerm = parsed.scope === 'all' ? searchTerm : ''

  const membership = useOpenPadMembership({
    documentId,
    userId,
    listEnabled: signedIn,
    followEnabled: livePad && signedIn && Boolean(documentId) && workspaceJoin === 'joined'
  })

  const searchedDocs = useOwnerDocuments(
    { userId, scope: 'all', searchQuery: docSearchTerm, sortKey: MERGED_DOCUMENTS_SORT },
    { enabled: signedIn && Boolean(docSearchTerm) }
  )

  const { places, headingGroup, hasLiveEditor } = useMemo(() => {
    const editor = useStore.getState().settings.editor.instance ?? null
    const ctx = { surface, signedIn, isHistory, isMobile, editor, navigate }
    return {
      places: buildPlaceRows(ctx),
      headingGroup: buildHeadingRows(ctx),
      hasLiveEditor: Boolean(livePad && editor && !editor.isDestroyed)
    }
  }, [surface, signedIn, isHistory, isMobile, livePad, navigate])

  const {
    isFavorite,
    favoritePending,
    toggleFavorite,
    isFollowing,
    canToggleFollow,
    toggleFollow
  } = membership
  const docActions = useMemo(() => {
    if (!livePad) return []
    return flattenDocumentActions(
      buildDocumentActions({
        surface: 'commandJump',
        settings: useStore.getState().settings,
        callerUserId: userId || undefined,
        isMobile,
        queryClient: queryClient ?? undefined,
        isFavorite,
        favoriteDisabled: favoritePending,
        onToggleFavorite: () => void toggleFavorite(),
        isFollowing,
        canToggleFollow: workspaceJoin === 'joined' && canToggleFollow,
        onToggleFollow: () => void toggleFollow()
      })
    )
  }, [
    livePad,
    userId,
    isMobile,
    queryClient,
    workspaceJoin,
    isFavorite,
    favoritePending,
    toggleFavorite,
    isFollowing,
    canToggleFollow,
    toggleFollow
  ])

  const docsSource = signedIn
    ? ((docSearchTerm ? searchedDocs.data?.pages[0]?.docs : undefined) ?? membership.docsList)
    : EMPTY_DOCS

  const { sections, items, docItemCount } = buildCommandJumpSections({
    parsed,
    places,
    headingGroup,
    docActions,
    docsSource,
    documentId,
    hasLiveEditor,
    canFindInPad: canFindInPad(hasLiveEditor, isMobile),
    fullRead: Boolean(fullRead),
    isMobile,
    navigate
  })

  const docsQuery = docSearchTerm ? searchedDocs : membership.docsQuery
  const isSearchingDocs =
    signedIn && parsed.scope === 'all' && (parsed.query !== docSearchTerm || docsQuery.isLoading)
  const loadErrorMessage =
    signedIn && parsed.scope === 'all' && docsQuery.isError ? 'Could not load documents.' : null
  const emptyStatus = isSearchingDocs ? 'Searching…' : (loadErrorMessage ?? 'No matches.')
  const activeIndex = items.length === 0 ? -1 : Math.min(active, items.length - 1)
  const optionId = useCallback((index: number) => `${baseId}-option-${index}`, [baseId])

  useEffect(() => {
    if (activeIndex >= 0) {
      document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: 'nearest' })
    }
  }, [optionId, activeIndex])

  const pickItem = useCallback(
    (item: JumpItem) => {
      if (!item.ephemeral) {
        recordCommandJumpRecent(item.key.startsWith('recent:') ? item.key.slice(7) : item.key)
      }
      onPick(item.run)
    },
    [onPick]
  )

  const handleQueryChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const nextValue = event.target.value
    setQuery(nextValue)
    setActive(0)
    const nextParsed = parseCommandJumpQuery(nextValue)
    if (!nextParsed.query || nextParsed.scope !== 'all') {
      debouncedSetSearch.cancel()
      setSearchTerm('')
    } else {
      debouncedSetSearch(nextParsed.query)
    }
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (items.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      setActive(event.key === 'Home' ? 0 : items.length - 1)
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing && activeIndex >= 0) {
      event.preventDefault()
      pickItem(items[activeIndex])
    }
  }

  return (
    <>
      <div className="border-base-300 shrink-0 border-b p-2">
        <TextInput
          ref={inputRef}
          autoFocus
          ghost
          startIcon={Icons.search}
          value={query}
          onChange={handleQueryChange}
          onKeyDown={onKeyDown}
          placeholder={
            surface === 'pad'
              ? 'Jump to a heading, command, or document…'
              : 'Jump to a place, command, or document…'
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
      <CommandJumpResults
        baseId={baseId}
        listId={listId}
        sections={sections}
        totalItems={items.length}
        docItemCount={docItemCount}
        activeIndex={activeIndex}
        isSearchingDocs={isSearchingDocs}
        emptyStatus={emptyStatus}
        loadErrorMessage={loadErrorMessage}
        platform={platform}
        optionId={optionId}
        onHoverIndex={setActive}
        onPickItem={pickItem}
      />
    </>
  )
}

export default CommandJumpPanel
