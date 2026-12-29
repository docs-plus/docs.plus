import { getMarkRange } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { getDefaultController } from '../floating-popover'
import { buildPreviewOptionsFromAnchor } from '../openers/buildPreviewOptionsFromAnchor'
import { focusPreviewFromKeyboard } from '../openers/focusPreviewFromKeyboard'
import { rememberAnchor } from '../openers/liveAnchor'
import { openPreviewHyperlink } from '../openers/openPreviewHyperlink'
import { attachModCursor } from './modCursor'
import { hasMod } from './modKey'
import { openLink } from './openLink'
import type { LinkContext } from './types'

function findLinkFromEvent(
  event: MouseEvent | TouchEvent,
  root: HTMLElement
): HTMLAnchorElement | null {
  const target = event.target as HTMLElement | null
  if (!target) return null

  const link = target.closest<HTMLAnchorElement>('a')
  if (!link || !root.contains(link)) return null

  return link
}

// The icon has pointer-events: none, so a real click targets the <a>. Test the point as well.
function isOnLinkIcon(
  link: HTMLAnchorElement,
  target: EventTarget | null,
  x: number,
  y: number
): boolean {
  if (target instanceof Element && target.closest('.hyperlink-icon')) return true
  const icon = link.querySelector(':scope > .hyperlink-icon')
  if (!icon) return false
  const r = icon.getBoundingClientRect()
  return r.width > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
}

// `null` from the popover slot is the host opt-out signal (mobile bottom
// sheet). With no slot configured at all, a read-only editor falls back to
// the gated `openLink`.
function openPreviewPopoverFromClick(
  view: EditorView,
  link: HTMLAnchorElement,
  ctx: LinkContext,
  clickPos: number | undefined,
  fromKeyboard = false
): boolean {
  rememberAnchor(ctx.editor, link)
  const opts = buildPreviewOptionsFromAnchor({
    editor: ctx.editor,
    link,
    validate: ctx.validate,
    // Synthesize from `forRead` so the popover's "Open" honours the same composed gate as click/aux.
    isAllowedUri: (uri: string) => ctx.urls.forRead(uri).navigable
  })
  // Use the stored attr; `link.href` resolves against `document.baseURI` and would leak the host origin.
  const href = opts.attrs.href ?? link.getAttribute('href')

  if (!ctx.previewPopover) {
    // A plain open: the host decides the tab.
    if (!view.editable && href) openLink(ctx, href, { newTab: false })
    return !view.editable
  }

  if (!href) {
    getDefaultController().close()
    return true
  }

  // Caret placement waits for a successful mount: focusing on host opt-out
  // scrolls the contenteditable into view on iOS Safari.
  const mounted = openPreviewHyperlink(opts)

  if (!mounted) return true

  // Enter on a focused link in read-only mode: focus goes into the preview, and back to the link.
  if (fromKeyboard) {
    focusPreviewFromKeyboard(() => {
      if (link.isConnected) link.focus({ preventScroll: true })
    })
    return true
  }

  if (clickPos !== undefined) {
    const { from, to } = view.state.selection
    // `enableClickSelection` expands caret-into-link to the full mark range; read-only
    // editors bypass this (mutating selection there would surprise selection-driven UIs).
    if (ctx.options.enableClickSelection && view.editable && from === to) {
      const range = getMarkRange(view.state.doc.resolve(clickPos), ctx.type)
      if (range) {
        ctx.editor.chain().focus(clickPos).setTextSelection(range).run()
      } else {
        ctx.editor
          .chain()
          .focus(clickPos === 0 ? 'start' : clickPos)
          .run()
      }
    } else {
      // A non-empty selection survives the click (capture-phase mousedown is swallowed),
      // so restore the selection only when it overlaps the clicked link. Otherwise
      // edit/remove would target a stale range somewhere else in the document.
      const clickedRange = getMarkRange(view.state.doc.resolve(clickPos), ctx.type)
      const overlaps = !!clickedRange && from < clickedRange.to && to > clickedRange.from
      const pos = from === to || !overlaps ? clickPos : { from, to }
      ctx.editor
        .chain()
        .focus(clickPos === 0 ? 'start' : clickPos)
        .setTextSelection(pos)
        .run()
    }
  }

  return true
}

// Mod-click and the middle button ask for a new tab, so `newTab` is true.
function openAnchorInNewTab(ctx: LinkContext, link: HTMLAnchorElement): void {
  rememberAnchor(ctx.editor, link)
  const { attrs } = buildPreviewOptionsFromAnchor({ editor: ctx.editor, link })
  const href = attrs.href ?? link.getAttribute('href')
  if (href) openLink(ctx, href, { newTab: true })
}

export function createClickHandlerInteraction(ctx: LinkContext): Plugin {
  return new Plugin({
    key: new PluginKey('hyperlinkClickHandler'),

    // Capture phase: `mousedown` and `auxclick` must win over ProseMirror. Bubble phase: `click`
    // and `touchend` only stop the browser default, after the `handleDOMEvents` below have run.
    // prosemirror-view 1.45.0 and later drops a click that is already prevented (#980).
    view(editorView) {
      const preventMouseDown = (event: MouseEvent) => {
        if (event.button !== 0) return
        const link = findLinkFromEvent(event, editorView.dom)
        if (!link) return
        event.preventDefault()
        event.stopPropagation()
      }

      const preventClick = (event: MouseEvent) => {
        if (event.button !== 0) return
        const link = findLinkFromEvent(event, editorView.dom)
        if (link) event.preventDefault()
      }

      // Newer prosemirror-view listens to `touchend` passively, so its handlers cannot cancel it.
      // Without this listener the browser adds a click, and one tap opens the link twice.
      const preventTouchEnd = (event: TouchEvent) => {
        if (findLinkFromEvent(event, editorView.dom)) event.preventDefault()
      }

      const handleAuxClick = (event: MouseEvent) => {
        // Middle-button only (button === 2 = right; let the native context menu fire).
        if (event.button !== 1) return
        const link = findLinkFromEvent(event, editorView.dom)
        if (!link) return
        event.preventDefault()
        event.stopPropagation()
        openAnchorInNewTab(ctx, link)
      }

      editorView.dom.addEventListener('mousedown', preventMouseDown, true)
      editorView.dom.addEventListener('click', preventClick)
      editorView.dom.addEventListener('touchend', preventTouchEnd)
      editorView.dom.addEventListener('auxclick', handleAuxClick, true)
      const detachModCursor = attachModCursor(editorView.dom.ownerDocument)
      return {
        destroy() {
          editorView.dom.removeEventListener('mousedown', preventMouseDown, true)
          editorView.dom.removeEventListener('click', preventClick)
          editorView.dom.removeEventListener('touchend', preventTouchEnd)
          editorView.dom.removeEventListener('auxclick', handleAuxClick, true)
          detachModCursor()
        }
      }
    },

    props: {
      // Scopes the Mod-held hand cursor in `styles.css` to editors that handle link clicks.
      attributes: { class: 'hyperlink-click-scope' },
      handleDOMEvents: {
        touchend: (view: EditorView, event: TouchEvent) => {
          const link = findLinkFromEvent(event, view.dom)
          if (!link) return false

          const { clientX, clientY } = event.changedTouches[0]
          const pos = isOnLinkIcon(link, event.target, clientX, clientY)
            ? view.posAtDOM(link, 0)
            : view.posAtCoords({ left: clientX, top: clientY })?.pos
          return openPreviewPopoverFromClick(view, link, ctx, pos)
        },

        click: (view: EditorView, event: MouseEvent) => {
          if (event.button !== 0) return false

          const link = findLinkFromEvent(event, view.dom)
          if (!link) return false

          event.preventDefault()
          // Mod-click opens a new tab, as in a browser; Shift or Alt with Mod still counts.
          // A refused href swallows the click on purpose, like the silent auxclick no-op.
          if (hasMod(event)) {
            openAnchorInNewTab(ctx, link)
            return true
          }
          // A keyboard click has `detail` 0 and no real point. Edit mode keeps the mouse path,
          // because a scripted click there also has `detail` 0 and must still move the caret.
          if (!view.editable && event.detail === 0) {
            return openPreviewPopoverFromClick(view, link, ctx, undefined, true)
          }
          const { clientX, clientY } = event
          const pos = isOnLinkIcon(link, event.target, clientX, clientY)
            ? view.posAtDOM(link, 0)
            : view.posAtCoords({ left: clientX, top: clientY })?.pos
          return openPreviewPopoverFromClick(view, link, ctx, pos)
        }
      }
    }
  })
}
