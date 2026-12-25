import { attachTooltip } from '@docs.plus/floating-tooltip'

import { getDefaultController } from '../floating-popover'
import type { PreviewHyperlinkOptions } from '../hyperlink'
import { hasMod } from '../interactions/modKey'
import { getLinkContext, openLink } from '../interactions/openLink'
import { findLiveLinkRange } from '../openers/liveAnchor'
import { openEditHyperlink } from '../openers/openEditHyperlink'
import { Copy, copyToClipboard, createHTMLElement, isSafeHref, LinkOff, Pencil } from '../utils'

// Icon-only action button: explicit `type` (the popover lives outside any
// form, but defaults are surprising). The floating tooltip replaces the
// native `title` — keeping both would show two labels at once.
const iconButton = (className: string, label: string, icon: string): HTMLButtonElement => {
  const button = createHTMLElement('button', {
    type: 'button',
    className,
    innerHTML: icon
  })
  button.setAttribute('aria-label', label)
  attachTooltip(button, label)
  return button
}

export default function previewHyperlinkPopover(options: PreviewHyperlinkOptions): HTMLElement {
  const { link, editor } = options
  // `attrs.href` is the only gate-validated source — DOM `link.href`
  // resolves relative hrefs against `document.baseURI` (origin leak) and
  // `getAttribute` returns whatever raw value escaped validation.
  const href = options.attrs.href ?? ''
  // Blank unsafe schemes on render (mirrors `renderHTML`): a middle-click
  // on the rendered anchor would bypass the JS click guard otherwise.
  // `innerText` stays honest so the user sees what was stored.
  const safeHref = isSafeHref(href) ? href : ''
  // Composed `isAllowedUri` policy for JS-driven navigation; falls back to
  // `isSafeHref` when mounted outside the click-handler plugin (BYO factory).
  const isOpenable = options.isAllowedUri ?? isSafeHref

  const root = createHTMLElement('div', { className: 'hyperlink-preview-popover' })
  const removeButton = iconButton('remove', 'Remove link', LinkOff())
  const copyButton = iconButton('copy', 'Copy link', Copy())
  const editButton = iconButton('edit', 'Edit link', Pencil())

  // `noopener noreferrer` matches the Hyperlink default `HTMLAttributes` and is
  // the belt to the click-handler's braces. If JS ever fails to attach
  // (CSP, host strips listeners, factory throws), the browser's default
  // `target="_blank"` navigation still cannot reach `window.opener`.
  // The anchor carries only an href the composed gate allows, so a native open can skip nothing.
  const openable = safeHref && isOpenable(safeHref) ? safeHref : ''
  const hrefAnchor = createHTMLElement('a', {
    target: '_blank',
    rel: 'noopener noreferrer',
    href: openable,
    innerText: href
  })

  // `openLink` adds the editor's own gate and the host `navigate`.
  const open = (newTab: boolean): void => {
    const linkCtx = getLinkContext(editor)
    if (linkCtx && openable) openLink(linkCtx, openable, { newTab })
  }
  hrefAnchor.addEventListener('click', (event) => {
    event.preventDefault()
    open(hasMod(event))
  })
  hrefAnchor.addEventListener('auxclick', (event) => {
    if (event.button !== 1) return
    event.preventDefault()
    open(true)
  })

  removeButton.addEventListener('click', () => {
    // The caret can sit on another link by now, so select this one first.
    const range = findLiveLinkRange(editor, link, options.nodePos)
    getDefaultController().close()
    if (range) editor.chain().focus().setTextSelection(range).unsetHyperlink().run()
  })

  editButton.addEventListener('click', () => {
    // Route through the canonical opener so slot resolution stays in one
    // place. The prebuilt edit popover's Back closes over these options
    // and re-opens the preview itself, so no `onBack` override is needed.
    openEditHyperlink({
      editor,
      link,
      nodePos: options.nodePos,
      validate: options.validate,
      isAllowedUri: options.isAllowedUri
    })
  })

  copyButton.addEventListener('click', () => {
    copyToClipboard(href, (success) => {
      if (success) getDefaultController().close()
    })
  })

  root.append(hrefAnchor, copyButton, editButton, removeButton)
  return root
}
