import {
  foldedSectionsAt,
  getFoldedIds,
  revealFoldIds
} from '@components/TipTap/extensions/heading-fold'
import { escapeAttrValue } from '@components/toc/tocDom'
import { outlineOf } from '@components/toc/utils/outline'
import { useFocusedHeadingStore, useStore } from '@stores'

import { scrollElementInMobilePadEditor } from './scrollMobilePadEditor'

const HEADING_TAGS_SELECTOR = ':is(h1,h2,h3,h4,h5,h6)'

/** UniqueID also stamps `data-toc-id` on hyperlinks and tables — keep heading lookups and spy on headings only. */
export const HEADING_WITH_TOC_ID_SELECTOR = `${HEADING_TAGS_SELECTOR}[data-toc-id]`

export type ScrollToHeadingOptions = {
  behavior?: ScrollBehavior
  /** Mobile pad helper implements `start | nearest`. Desktop `start` scrolls `.editorWrapper` manually (#309). */
  block?: 'start' | 'nearest'
  /** Lock scroll spy on `headingId` until the landing settles or the reader takes over. */
  lockSpy?: boolean
  /** Runs once, when the heading has landed or the reader took over the scroll. */
  onSettled?: () => void
}

export type ArriveAtHeadingOptions = {
  unfoldSelf?: boolean
  behavior?: ScrollBehavior
}

const SETTLE_IDLE_MS = 150
/** Above the mobile helper's 12px top pad. */
const LAND_TOLERANCE_PX = 16
const MAX_CORRECTIONS = 3
const LANDING_MAX_MS = 3000
const READER_INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

let activeLanding: { cancel: (preserveLock?: boolean) => void; finish: () => void } | null = null

function revealHeadingInPad(headingId: string, includeSelf: boolean): boolean {
  const editor = useStore.getState().settings.editor.instance
  if (!editor || editor.isDestroyed || !headingId) return false

  const { doc } = editor.state
  const headingPos = outlineOf(doc).find((n) => n.id === headingId)?.pos
  if (headingPos === undefined) return false

  const foldedIds = getFoldedIds(editor.state)
  if (foldedIds.size === 0) return false

  const ids = new Set(foldedSectionsAt(doc, headingPos, foldedIds).map((section) => section.id))
  if (includeSelf && foldedIds.has(headingId)) ids.add(headingId)
  if (ids.size === 0) return false

  editor.view.dispatch(revealFoldIds(editor.state.tr, ids))
  return true
}

/** Session-only unfold of every folded ancestor hiding `headingId` (never mutates saved folds). */
export const revealHeadingAncestors = (headingId: string): boolean =>
  revealHeadingInPad(headingId, false)

/** Session-only unfold of `headingId` itself plus every folded ancestor hiding it (never mutates saved folds). */
export const revealHeadingSection = (headingId: string): boolean =>
  revealHeadingInPad(headingId, true)

function scrollHeading(
  heading: Element,
  behavior: ScrollBehavior,
  block: 'start' | 'nearest',
  scroller: HTMLElement | null
): void {
  if (scrollElementInMobilePadEditor(heading, { behavior, block })) return
  if (block === 'start' && scroller) {
    // Not scrollIntoView: Chrome moves the Tab start point with it, past the skip link (#309).
    const viewTop = scroller.getBoundingClientRect().top + scroller.clientTop
    const top = scroller.scrollTop + heading.getBoundingClientRect().top - viewTop
    scroller.scrollTo({ top, behavior })
    return
  }
  heading.scrollIntoView({ behavior, block, inline: 'nearest' })
}

/**
 * Re-check once smooth scroll stops and jump any shortfall caused by lazy media/diagrams.
 * Uses `instant` because `.editorWrapper` is `scroll-smooth`.
 */
function landOnHeading(
  heading: Element,
  scroller: HTMLElement,
  settle: () => void,
  ownsLock: boolean
): void {
  let corrections = 0
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let settled = false

  const cleanup = () => {
    clearTimeout(idleTimer)
    clearTimeout(capTimer)
    scroller.removeEventListener('scroll', waitForIdle)
    for (const type of READER_INPUT) window.removeEventListener(type, finish, true)
    activeLanding = null
  }
  const cancel = (preserveLock = false) => {
    if (settled) return
    settled = true
    cleanup()
    if (ownsLock && !preserveLock) useFocusedHeadingStore.getState().releaseScrollLock()
  }
  const finish = () => {
    if (settled) return
    settled = true
    cleanup()
    settle()
  }
  const check = () => {
    if (!heading.isConnected) return finish()
    const viewTop = scroller.getBoundingClientRect().top + scroller.clientTop
    const offset = heading.getBoundingClientRect().top - viewTop
    const maxTop = scroller.scrollHeight - scroller.clientHeight
    const canMove =
      offset > LAND_TOLERANCE_PX
        ? scroller.scrollTop < maxTop - 1
        : offset < -LAND_TOLERANCE_PX && scroller.scrollTop > 0
    if (!canMove || corrections >= MAX_CORRECTIONS) return finish()
    corrections++
    const before = scroller.scrollTop
    scrollHeading(heading, 'instant', 'start', scroller)
    if (scroller.scrollTop === before) return finish()
    waitForIdle()
  }
  function waitForIdle() {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(check, SETTLE_IDLE_MS)
  }
  const capTimer = setTimeout(finish, LANDING_MAX_MS)

  scroller.addEventListener('scroll', waitForIdle, { passive: true })
  // The reader's own scroll wins. Our scroll fires `scroll`, so listen for input instead.
  for (const type of READER_INPUT) {
    window.addEventListener(type, finish, { capture: true, passive: true })
  }
  activeLanding = { cancel, finish }
  waitForIdle()
}

/** Pad DOM scroll only — never URL or CHAT_OPEN. Coordinates the single landing controller + spy lock. */
export function scrollToHeading(headingId: string, options: ScrollToHeadingOptions = {}): void {
  const { behavior = 'smooth', block = 'start', lockSpy = false, onSettled } = options
  if (lockSpy || onSettled) activeLanding?.cancel(lockSpy)
  else activeLanding?.finish()

  const settle = () => {
    if (lockSpy) useFocusedHeadingStore.getState().releaseScrollLock()
    onSettled?.()
  }

  const editor = useStore.getState().settings.editor.instance
  const queryRoot: ParentNode | null =
    editor && !editor.isDestroyed
      ? editor.view.dom
      : typeof document !== 'undefined'
        ? document
        : null
  const selector = `${HEADING_TAGS_SELECTOR}[data-toc-id="${escapeAttrValue(headingId)}"]`
  const headingSection =
    queryRoot && headingId
      ? queryRoot.querySelector(queryRoot === document ? `.ProseMirror ${selector}` : selector)
      : null
  if (!headingSection) {
    settle()
    return
  }

  if (lockSpy) useFocusedHeadingStore.getState().setFocusedHeadingWithLock(headingId)

  const scroller = headingSection.closest<HTMLElement>('.editorWrapper')
  scrollHeading(headingSection, behavior, block, scroller)
  if (block === 'start' && scroller) landOnHeading(headingSection, scroller, settle, lockSpy)
  else settle()
}

/** Session-unfolds folded ancestors (and self if `unfoldSelf`) then scrolls with spy lock held until settled. */
export function arriveAtHeading(headingId: string, options: ArriveAtHeadingOptions = {}): void {
  const { unfoldSelf = false, behavior = 'smooth' } = options
  const editor = useStore.getState().settings.editor.instance
  if (!editor || editor.isDestroyed) return

  revealHeadingInPad(headingId, unfoldSelf)
  scrollToHeading(headingId, { behavior, block: 'start', lockSpy: true })
}
