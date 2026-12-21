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

import type { HyperlinkEditorForm, HyperlinkEditorProps, Suggestion } from '../types'
import { isUrlShaped } from './filterSuggestions'
import {
  initialLinkSuggestionState,
  linkSuggestionStateReducer,
  resolveHighlightIndex
} from './linkSuggestionStateReducer'
import { useHyperlinkSuggestions } from './useHyperlinkSuggestions'

// About one second at 60 Hz, longer than the sheet's open tween.
const MOBILE_AUTOFOCUS_MAX_FRAMES = 60

export function useHyperlinkEditorForm({
  mode,
  variant,
  editor,
  initialHref,
  initialText,
  validate,
  onApply,
  onClose,
  defaultSuggestionsState,
  suggestionTargets
}: HyperlinkEditorProps): HyperlinkEditorForm {
  const [href, setHref] = useState(initialHref)
  const [text, setText] = useState(initialText ?? '')
  const [showError, setShowError] = useState(false)
  // An unchanged Text field sends nothing, so a co-editor's new link text survives.
  const editText = text !== (initialText ?? '') ? text : undefined

  const inputRef = useRef<HTMLTextAreaElement>(null)
  const textInputId = useId()
  const errorId = useId()
  const rowIdPrefix = useId().replace(/:/g, '_')

  const [suggestionState, dispatch] = useReducer(
    linkSuggestionStateReducer,
    { defaultPanel: defaultSuggestionsState },
    initialLinkSuggestionState
  )

  const suggestionsHidden = suggestionState.panel === 'collapsed'

  const { headings, documents, bookmarks, isLoading, isBookmarksLoading, isDocumentsLoading } =
    useHyperlinkSuggestions({
      editor,
      query: href,
      disabled: suggestionsHidden,
      targets: suggestionTargets
    })

  const totalRows = headings.length + documents.length + bookmarks.length
  const highlightIndex = resolveHighlightIndex(suggestionState, totalRows)

  const flat = useMemo<Suggestion[]>(
    () => [...headings, ...documents, ...bookmarks],
    [headings, documents, bookmarks]
  )

  const expand = useCallback(() => dispatch({ type: 'EXPAND' }), [])
  const back = useCallback(() => dispatch({ type: 'BACK' }), [])
  const setHighlight = useCallback(
    (index: number | null) => dispatch({ type: 'SET_HIGHLIGHT', index, totalRows }),
    [totalRows]
  )

  const commitHref = useCallback(
    (value: string) => {
      setHref(value)
      dispatch({ type: 'QUERY_CHANGE', query: value })
      if (showError) setShowError(false)
    },
    [showError]
  )

  useEffect(() => {
    if (variant !== 'mobile') {
      inputRef.current?.focus()
      if (mode === 'edit' && initialHref) inputRef.current?.select()
      return
    }
    // The sheet root stays `visibility: hidden` until its open tween moves it, and focus() fails
    // silently there. Retry each frame until the field takes focus (as `FocusOnTween` does).
    let frames = 0
    let rafId = 0
    const focusField = () => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      if (document.activeElement === input) {
        if (mode === 'edit' && initialHref) input.select()
      } else if (++frames < MOBILE_AUTOFOCUS_MAX_FRAMES) {
        rafId = requestAnimationFrame(focusField)
      }
    }
    rafId = requestAnimationFrame(focusField)
    return () => cancelAnimationFrame(rafId)
  }, [variant, mode, initialHref])

  const applyTyped = useCallback(() => {
    const link = toStoredLink(href, { customValidator: validate })
    if (!link) {
      setShowError(true)
      return
    }
    const normalized = normalizeHref(link)
    const applied =
      mode === 'edit'
        ? onApply({ href: normalized, text: editText })
        : onApply({ href: normalized })
    if (applied === false) setShowError(true)
  }, [href, validate, mode, editText, onApply])

  const applyPicked = useCallback(
    (s: Suggestion) => {
      const pickedHref = padUrl.link(
        s.kind === 'heading'
          ? { kind: 'heading', headingId: s.id }
          : s.kind === 'document'
            ? { kind: 'document', slug: s.slug }
            : { kind: 'chat', linkId: s.channelId, messageId: s.messageId }
      )
      if (mode === 'edit') {
        if (onApply({ href: pickedHref, text: editText }) === false) setShowError(true)
        return
      }
      const hasSelection = !editor.state.selection.empty
      if (onApply({ href: pickedHref, text: hasSelection ? undefined : s.title }) === false) {
        setShowError(true)
      }
    },
    [editor, mode, onApply, editText]
  )

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (highlightIndex !== null) {
      const picked = flat[highlightIndex]
      if (picked) {
        applyPicked(picked)
        return
      }
    }
    applyTyped()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (suggestionState.panel === 'collapsed') {
        expand()
      } else {
        dispatch({ type: 'HIGHLIGHT_NEXT', totalRows })
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (suggestionState.panel !== 'collapsed') {
        dispatch({ type: 'HIGHLIGHT_PREV', totalRows })
      }
    } else if (event.key === 'Home' && suggestionState.panel !== 'collapsed') {
      event.preventDefault()
      dispatch({ type: 'HIGHLIGHT_FIRST', totalRows })
    } else if (event.key === 'End' && suggestionState.panel !== 'collapsed') {
      event.preventDefault()
      dispatch({ type: 'HIGHLIGHT_LAST', totalRows })
    } else if (event.key === 'Enter') {
      if (event.nativeEvent.isComposing) return
      event.preventDefault()
      if (href.trim() || highlightIndex !== null) {
        event.currentTarget.form?.requestSubmit()
      }
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      // Max 2 steps: 1st clears an active non-URL search query & highlight; 2nd closes.
      // Browsing, collapsed, empty, or typed-URL input closes on the 1st Escape.
      if (suggestionState.panel === 'searching' && href.trim().length > 0 && !isUrlShaped(href)) {
        commitHref('')
      } else {
        onClose()
      }
    }
  }

  const isDesktop = variant === 'desktop'
  const isCreate = mode === 'create'
  const sheetTitle = isCreate ? 'Add link' : 'Edit link'

  const listboxMounted = suggestionState.panel !== 'collapsed'
  const listboxId = `${rowIdPrefix}-listbox`
  const activeRowId =
    listboxMounted && highlightIndex !== null ? `${rowIdPrefix}-row-${highlightIndex}` : undefined

  return {
    isDesktop,
    isCreate,
    sheetTitle,
    href,
    text,
    showError,
    inputRef,
    textInputId,
    errorId,
    rowIdPrefix,
    panel: suggestionState.panel,
    highlightIndex,
    headings,
    documents,
    bookmarks,
    isLoading,
    isBookmarksLoading,
    isDocumentsLoading,
    listboxMounted,
    listboxId,
    activeRowId,
    commitHref,
    applyPicked,
    handleSubmit,
    handleKeyDown,
    setText,
    expand,
    back,
    setHighlight,
    variant
  }
}
