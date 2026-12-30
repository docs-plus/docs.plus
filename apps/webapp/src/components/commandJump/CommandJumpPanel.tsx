import { useHistoryHash } from '@components/pages/history/historyShareUrl'
import { MERGED_DOCUMENTS_SORT } from '@components/settings/documentsQueryKey'
import { useOwnerDocuments } from '@components/settings/hooks/useOwnerDocuments'
import type { OwnedDocument } from '@components/settings/types'
import { flattenDocumentActions } from '@components/TipTap/pad-title-section/documentActions'
import { useDocumentActions } from '@components/TipTap/pad-title-section/hooks/useDocumentActions'
import TextInput from '@components/ui/TextInput'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { Icons } from '@icons'
import { selectDocumentId, useAuthStore, useStore } from '@stores'
import { selectCallerUserId } from '@utils/documentAccessPolicy'
import { twMerge } from '@utils/twMerge'
import debounce from 'lodash/debounce'
import { useRouter } from 'next/router'
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'

import { buildCommandJumpSections, DOCS_LOAD_ERROR } from './buildCommandJumpSections'
import { buildHeadingRows } from './buildHeadingRows'
import { buildPlaceRows, canFindInPad } from './buildPlaceRows'
import { CommandJumpResults } from './CommandJumpResults'
import { parseCommandJumpQuery, recordCommandJumpRecent } from './commandJumpSearch'
import type {
  CommandJumpPanelProps,
  CommandJumpScopePrefix,
  JumpItem,
  JumpSectionId,
  ParsedCommandJumpQuery
} from './types'

const SEARCH_DEBOUNCE_MS = 350
const EMPTY_DOCS: readonly OwnedDocument[] = []
const NOTHING_EXPANDED: ReadonlySet<JumpSectionId> = new Set()

/** `all` is no chip; the others are what `#`, `@`, `>` and `?` turn into. */
const SCOPE_CHIPS: readonly { id: CommandJumpScopePrefix; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'headings', label: 'Headings' },
  { id: 'channels', label: 'Channels' },
  { id: 'commands', label: 'Commands' },
  { id: 'filter', label: 'Filter' }
]

export function CommandJumpPanel({ surface, onPick, variant = 'dialog' }: CommandJumpPanelProps) {
  const isSheet = variant === 'sheet'
  const router = useRouter()
  const platform = useShortcutPlatform()
  const baseId = useId()
  const listId = `${baseId}-list`
  const chipId = `${baseId}-scope`
  const [text, setText] = useState('')
  const [scope, setScope] = useState<CommandJumpScopePrefix>('all')
  const [expanded, setExpanded] = useState(NOTHING_EXPANDED)
  const [searchTerm, setSearchTerm] = useState('')
  // The picked row's item key, so late rows never move the pick. null follows the first row.
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // The phone sheet opens without the keyboard, so the rows and chips are in view.
  useEffect(() => {
    if (!isSheet) inputRef.current?.focus()
  }, [isSheet])

  const callerUserId = useAuthStore(selectCallerUserId)
  const isAuthServiceAvailable = useStore((s) => s.settings.isAuthServiceAvailable)
  const isMobile = useStore((s) => s.settings.editor.isMobile) ?? false
  const documentId = useStore(selectDocumentId) ?? ''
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

  // A removed chip can leave a typed prefix in the text, which then scopes the search again.
  const parsed: ParsedCommandJumpQuery =
    scope === 'all' ? parseCommandJumpQuery(text) : { scope, query: text.trim() }
  const docSearchTerm = parsed.scope === 'all' ? searchTerm : ''

  const { actions, membership } = useDocumentActions({
    surface: 'commandJump',
    isMobile,
    listDocs: signedIn,
    enabled: livePad
  })
  const docActions = flattenDocumentActions(actions)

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

  // The server search misses part words, slugs and other letter case, so it only adds rows.
  const { docsList } = membership
  const searchHits = (docSearchTerm && searchedDocs.data?.pages[0]?.docs) || EMPTY_DOCS
  const newHits = searchHits.filter((hit) => !docsList.some((d) => d.documentId === hit.documentId))
  const docsSource = signedIn ? [...docsList, ...newHits] : EMPTY_DOCS

  const docsQuery = docSearchTerm ? searchedDocs : membership.docsQuery
  const isSearchingDocs =
    signedIn && parsed.scope === 'all' && (parsed.query !== docSearchTerm || docsQuery.isLoading)
  const loadErrorMessage =
    signedIn && parsed.scope === 'all' && docsQuery.isError ? DOCS_LOAD_ERROR : null

  const { sections, items, noMatches } = buildCommandJumpSections({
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
    navigate,
    expanded,
    pickedKey: activeKey,
    docsPending: isSearchingDocs,
    docsError: Boolean(loadErrorMessage),
    signedOut: isAuthServiceAvailable === true && !signedIn,
    retryDocs: () => void docsQuery.refetch()
  })

  const noMatchesText = `No matches for “${parsed.query}”.`
  const message = noMatches ? noMatchesText : sections.length === 0 ? 'No matches.' : null
  const emptyStatus = isSearchingDocs
    ? 'Searching…'
    : (loadErrorMessage ?? (parsed.query ? noMatchesText : 'No matches.'))
  const resultCount = items.filter((item) => !item.expands && !item.keepOpen).length
  const activeIndex =
    items.length === 0
      ? -1
      : Math.max(
          0,
          items.findIndex((item) => item.key === activeKey)
        )
  const optionId = useCallback((index: number) => `${baseId}-option-${index}`, [baseId])

  useEffect(() => {
    if (activeIndex >= 0) {
      document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: 'nearest' })
    }
  }, [optionId, activeIndex])

  const pickItem = useCallback(
    (item: JumpItem) => {
      if (item.expands) {
        const { section, revealKey } = item.expands
        setExpanded((open) => new Set(open).add(section))
        setActiveKey(revealKey)
        return
      }
      if (item.keepOpen) {
        item.run()
        return
      }
      if (!item.ephemeral) {
        recordCommandJumpRecent(item.sourceKey ?? item.key)
      }
      onPick(item.run, item.needsTap)
    },
    [onPick]
  )

  const applyQuery = (nextText: string, nextScope: CommandJumpScopePrefix) => {
    setText(nextText)
    setScope(nextScope)
    setActiveKey(null)
    setExpanded(NOTHING_EXPANDED)
    const next = nextText.trim()
    if (!next || nextScope !== 'all' || parseCommandJumpQuery(next).scope !== 'all') {
      debouncedSetSearch.cancel()
      setSearchTerm('')
    } else {
      debouncedSetSearch(next)
    }
  }

  const handleQueryChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const { value } = event.target
    if (scope !== 'all') return applyQuery(value.trimStart(), scope)
    const prefix = parseCommandJumpQuery(value).scope
    if (prefix === 'all') return applyQuery(value, 'all')
    applyQuery(value.trimStart().slice(1).trimStart(), prefix)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      if (event.nativeEvent.isComposing || (!text && scope === 'all')) return
      // The first Escape clears; stop it here so the dialog or sheet stays open.
      event.preventDefault()
      event.stopPropagation()
      applyQuery('', 'all')
      return
    }
    if (event.key === 'Backspace' && !text && scope !== 'all') {
      event.preventDefault()
      applyQuery('', 'all')
      return
    }
    if (items.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActiveKey(items[(activeIndex + step + items.length) % items.length].key)
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      setActiveKey(items[event.key === 'Home' ? 0 : items.length - 1].key)
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing && activeIndex >= 0) {
      event.preventDefault()
      pickItem(items[activeIndex])
    }
  }

  const chip = isSheet ? undefined : SCOPE_CHIPS.find((c) => c.id === scope && c.id !== 'all')

  return (
    <>
      <div className="border-base-300 shrink-0 border-b p-2">
        <TextInput
          ref={inputRef}
          autoFocus={!isSheet}
          ghost
          startIcon={
            <>
              <Icons.search size={18} className="shrink-0" />
              {chip && (
                // A span, not a button: a button here would become the control of the input's label.
                // Keyboard users remove it with Backspace.
                <span
                  id={chipId}
                  data-testid="command-jump-scope"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.preventDefault()
                    applyQuery(text, 'all')
                  }}
                  className="rounded-field bg-primary/10 flex h-6 shrink-0 cursor-pointer items-center gap-1 px-2 text-xs font-semibold text-[var(--primary-ink)]">
                  {chip.label}
                  <Icons.close size={12} aria-hidden />
                </span>
              )}
            </>
          }
          value={text}
          onChange={handleQueryChange}
          onKeyDown={onKeyDown}
          placeholder={
            isSheet
              ? 'Jump to anything…'
              : surface === 'pad'
                ? 'Jump to a heading, command, or document…'
                : 'Jump to a place, command, or document…'
          }
          aria-label="Jump to"
          aria-describedby={chip ? chipId : undefined}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      {isSheet && (
        <div
          role="group"
          aria-label="Scope"
          className="border-base-300 hide-scrollbar flex shrink-0 gap-1.5 overflow-x-auto border-b px-2 py-2">
          {SCOPE_CHIPS.map(({ id, label }) => {
            const selected = parsed.scope === id
            return (
              <button
                key={id}
                type="button"
                aria-pressed={selected}
                // Keeps the input focused, so the phone keyboard stays up.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => applyQuery(scope === 'all' ? parsed.query : text, id)}
                className={twMerge(
                  'rounded-field text-meta focus-visible:ring-primary h-8 shrink-0 grow cursor-pointer border px-2 font-medium focus-visible:ring-2 focus-visible:outline-none',
                  selected
                    ? 'border-primary bg-primary/10 text-[var(--primary-ink)]'
                    : 'border-base-300 bg-base-100 text-base-content'
                )}>
                {label}
              </button>
            )
          })}
        </div>
      )}
      <CommandJumpResults
        baseId={baseId}
        listId={listId}
        variant={variant}
        sections={sections}
        resultCount={resultCount}
        activeIndex={activeIndex}
        message={message}
        emptyStatus={emptyStatus}
        loadErrorMessage={loadErrorMessage}
        hasText={Boolean(text)}
        hasScope={scope !== 'all'}
        platform={platform}
        optionId={optionId}
        onHoverIndex={(index) => setActiveKey(items[index].key)}
        onPickItem={pickItem}
      />
    </>
  )
}
