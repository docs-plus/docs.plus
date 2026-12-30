import { normalizeHref, toStoredLink } from '@docs.plus/extension-hyperlink'
import { padUrl } from '@services/padUrl'
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react'

import type {
  HyperlinkEditorForm,
  HyperlinkEditorProps,
  LinkApplyError,
  LinkRow,
  Suggestion
} from '../types'
import { isUrlShaped } from './filterSuggestions'
import { rowKey } from './linkGroups'
import {
  initialLinkSuggestionState,
  linkSuggestionStateReducer,
  resolveHighlightIndex
} from './linkSuggestionStateReducer'
import { useHyperlinkSuggestions } from './useHyperlinkSuggestions'

// About one second at 60 Hz, longer than the sheet's open tween.
const MOBILE_AUTOFOCUS_MAX_FRAMES = 60
// The words become a `?title=` search, so a long passage must not reach a URL or access logs.
const MAX_SEARCH_WORDS_LENGTH = 80

/** What a new link starts with: a selected address fills URL, selected words fill Link text. */
function readSelection(editor: HyperlinkEditorProps['editor']) {
  const { from, to, empty } = editor.state.selection
  const selected = empty ? '' : editor.state.doc.textBetween(from, to, ' ').trim()
  const isAddress = isUrlShaped(selected)
  const searchable = !isAddress && selected.length <= MAX_SEARCH_WORDS_LENGTH
  return { text: selected, href: isAddress ? selected : '', words: searchable ? selected : '' }
}

export function useHyperlinkEditorForm({
  mode,
  variant,
  editor,
  initialHref,
  initialText,
  validate,
  onApply,
  onRemove,
  onClose,
  suggestionTargets
}: HyperlinkEditorProps): HyperlinkEditorForm {
  const isCreate = mode === 'create'
  const [opening] = useState(() => {
    const selection = isCreate ? readSelection(editor) : null
    return {
      href: initialHref || (selection?.href ?? ''),
      text: selection?.text ?? initialText ?? '',
      words: selection?.words ?? ''
    }
  })
  const [href, setHref] = useState(opening.href)
  const [text, setText] = useState(opening.text)
  const [error, setError] = useState<LinkApplyError | null>(null)
  const [showAll, setShowAll] = useState(false)
  // An unchanged Text field sends nothing: a co-editor's new link text, or the selection's
  // own formatting, survives.
  const changedText = text !== opening.text ? text : undefined
  const createText = changedText?.trim() ? changedText : undefined

  const inputRef = useRef<HTMLTextAreaElement>(null)
  const textInputId = useId()
  const errorId = useId()
  const rowIdPrefix = useId().replace(/:/g, '_')

  const [suggestionState, dispatch] = useReducer(
    linkSuggestionStateReducer,
    { query: opening.href },
    initialLinkSuggestionState
  )
  const query = suggestionState.typed ? href : ''

  const suggestions = useHyperlinkSuggestions({
    editor,
    query,
    words: opening.words,
    showAll,
    targets: suggestionTargets
  })

  const rows = useMemo(() => suggestions.groups.flatMap((g) => g.rows), [suggestions.groups])
  const keys = useMemo(() => rows.map(rowKey), [rows])
  const highlightIndex = resolveHighlightIndex(suggestionState, keys)
  const pointerPickRef = useRef(false)
  const keysBeforeShowAllRef = useRef<Set<string> | null>(null)

  const setHighlight = useCallback(
    (index: number) => {
      pointerPickRef.current = true
      dispatch({ type: 'POINTER_HIGHLIGHT', key: keys[index] })
    },
    [keys]
  )

  // A keyboard "Show all" moves the pick to the first row it revealed.
  useEffect(() => {
    const before = keysBeforeShowAllRef.current
    if (!before) return
    keysBeforeShowAllRef.current = null
    const revealed = keys.find((key) => !before.has(key))
    if (revealed) dispatch({ type: 'HIGHLIGHT_KEY', key: revealed })
  }, [keys])

  const commitHref = useCallback((value: string) => {
    setHref(value)
    pointerPickRef.current = false
    dispatch({ type: 'QUERY_CHANGE', query: value })
    setError(null)
  }, [])

  // A prefilled address is selected, so typing replaces it.
  const selectOnOpen = isCreate ? opening.href !== initialHref : Boolean(initialHref)

  useEffect(() => {
    if (variant !== 'mobile') {
      inputRef.current?.focus()
      if (selectOnOpen) inputRef.current?.select()
      return
    }
    // The sheet root stays `visibility: hidden` until its open tween moves it, and focus() fails
    // silently there. Retry each frame until the field takes focus (as `FocusOnTween` does).
    let frames = 0
    let rafId = 0
    const focusField = () => {
      const input = inputRef.current
      if (!input) return
      // A reopened sheet reads visible while still below the screen, then hides for a moment,
      // and iOS drops the focus and the keyboard. So wait until the field is inside the sheet root.
      const root = input.closest('.react-modal-sheet-root')
      const onScreen =
        !root || input.getBoundingClientRect().bottom <= root.getBoundingClientRect().bottom
      if (onScreen || frames === MOBILE_AUTOFOCUS_MAX_FRAMES - 1) input.focus()
      if (document.activeElement === input) {
        if (selectOnOpen) input.select()
      } else if (++frames < MOBILE_AUTOFOCUS_MAX_FRAMES) {
        rafId = requestAnimationFrame(focusField)
      }
    }
    rafId = requestAnimationFrame(focusField)
    return () => cancelAnimationFrame(rafId)
  }, [variant, selectOnOpen])

  const applyTyped = useCallback(() => {
    const link = toStoredLink(href, { customValidator: validate })
    if (!link) {
      setError('not-a-link')
      return
    }
    const applied = onApply({
      href: normalizeHref(link),
      text: isCreate ? createText : changedText
    })
    if (applied === false) setError('refused')
  }, [href, validate, isCreate, createText, changedText, onApply])

  const applyPicked = useCallback(
    (s: Suggestion) => {
      const pickedHref = padUrl.link(
        s.kind === 'heading'
          ? { kind: 'heading', headingId: s.id }
          : s.kind === 'document'
            ? { kind: 'document', slug: s.slug }
            : { kind: 'chat', linkId: s.channelId, messageId: s.messageId }
      )
      // A new link with nothing selected takes the typed Link text, else the target's title.
      const hasSelection = !editor.state.selection.empty
      const nextText = !isCreate ? changedText : hasSelection ? createText : (createText ?? s.title)
      if (onApply({ href: pickedHref, text: nextText }) === false) setError('refused')
    },
    [editor, isCreate, onApply, createText, changedText]
  )

  const applyRow = useCallback(
    (row: LinkRow) => {
      if (row.kind === 'more') setShowAll(true)
      else if (row.kind === 'address') applyTyped()
      else applyPicked(row)
    },
    [applyTyped, applyPicked]
  )

  const highlighted = highlightIndex === null ? undefined : rows[highlightIndex]

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    // "Show all" is not a target, so Apply ignores it and links the address.
    if (highlighted && highlighted.kind !== 'more') applyRow(highlighted)
    else applyTyped()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    pointerPickRef.current = false
    // These keys belong to the IME. The popover shell also closes on Escape, so stop them here.
    if (event.nativeEvent.isComposing) {
      event.stopPropagation()
      return
    }
    // Home and End stay with the caret unless they have a picked row to move.
    const movesPick = highlightIndex !== null && !isUrlShaped(href)
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      dispatch({ type: 'HIGHLIGHT_NEXT', keys })
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      dispatch({ type: 'HIGHLIGHT_PREV', keys })
    } else if (event.key === 'Home' && movesPick) {
      event.preventDefault()
      dispatch({ type: 'HIGHLIGHT_FIRST', keys })
    } else if (event.key === 'End' && movesPick) {
      event.preventDefault()
      dispatch({ type: 'HIGHLIGHT_LAST', keys })
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (highlighted?.kind === 'more') {
        keysBeforeShowAllRef.current = new Set(keys)
        setShowAll(true)
      } else if (href.trim() || highlighted) {
        event.currentTarget.form?.requestSubmit()
      }
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      // Max 2 steps: 1st clears a typed search query and its pick; 2nd closes.
      // An untouched, empty or typed-address field closes on the 1st Escape.
      if (query.trim().length > 0 && !isUrlShaped(query)) {
        commitHref('')
      } else {
        onClose()
      }
    }
  }

  const remove = onRemove
    ? () => {
        if (onRemove() === false) setError('remove-refused')
      }
    : undefined

  const isDesktop = variant === 'desktop'
  const listboxId = `${rowIdPrefix}-listbox`
  const activeRowId = highlightIndex !== null ? `${rowIdPrefix}-row-${highlightIndex}` : undefined

  // Not for a pointer pick: scrolling under the pointer would pull the next row beneath it.
  useEffect(() => {
    if (!activeRowId || pointerPickRef.current) return
    document.getElementById(activeRowId)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeRowId])

  return {
    ...suggestions,
    isDesktop,
    isCreate,
    href,
    text,
    error,
    inputRef,
    textInputId,
    errorId,
    rowIdPrefix,
    highlightIndex,
    listboxId,
    activeRowId,
    commitHref,
    applyRow,
    remove,
    handleSubmit,
    handleKeyDown,
    setText,
    setHighlight,
    variant
  }
}
