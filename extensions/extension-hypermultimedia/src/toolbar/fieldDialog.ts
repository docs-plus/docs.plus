import type { Editor } from '@tiptap/core'

import { closeToolbarPopover, openMediaPopover } from './menu'
import { type MediaToolbarIconKey, resolveMediaToolbarIcon } from './resolveIcon'
import type { MediaActionContext } from './types'

export interface FieldDialogConfig {
  editor: Editor
  nodeType: string
  inputType: 'text' | 'url'
  value: string
  ariaLabel: string
  placeholder?: string
  submitLabel: string
  iconKey: MediaToolbarIconKey
  onSubmit: (value: string) => string | null | void
}

/** Shared single-input dialog body for media toolbar popovers (Replace URL, Alt text). */
export function createFieldDialog(config: FieldDialogConfig): HTMLElement {
  const body = document.createElement('div')
  body.className = 'media-toolbar__submenu'

  const input = document.createElement('input')
  input.type = config.inputType
  input.className = 'media-toolbar__input'
  input.value = config.value
  if (config.placeholder) input.placeholder = config.placeholder
  input.setAttribute('aria-label', config.ariaLabel)

  let errorEl: HTMLParagraphElement | null = null
  const showError = (message: string) => {
    if (!errorEl) {
      errorEl = document.createElement('p')
      errorEl.className = 'media-toolbar__error'
      body.append(errorEl)
    }
    errorEl.textContent = message
    errorEl.hidden = false
    input.setAttribute('aria-invalid', 'true')
  }

  const submit = () => {
    const message = config.onSubmit(input.value)
    if (message) showError(message)
  }

  input.onkeydown = (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    submit()
  }

  const confirm = document.createElement('button')
  confirm.type = 'button'
  confirm.className = 'media-toolbar__submenu-item'
  const icon = resolveMediaToolbarIcon(
    { editor: config.editor, nodeType: config.nodeType },
    config.iconKey
  )
  confirm.innerHTML = `${icon ?? ''}<span>${config.submitLabel}</span>`
  confirm.onclick = submit

  body.append(input, confirm)
  return body
}

export interface OpenFieldDialogOptions {
  ctx: MediaActionContext
  kind: string
  ariaLabel: string
  content: HTMLElement | null
  selectOnFocus?: boolean
}

export function mountMediaDialog({
  ctx,
  kind,
  ariaLabel,
  content,
  selectOnFocus = false
}: OpenFieldDialogOptions): void {
  // Null = host surface; still dismiss the overflow menu the action was invoked from.
  if (!content) {
    closeToolbarPopover()
    return
  }

  openMediaPopover({
    kind,
    content,
    trigger: ctx.wrapper,
    variant: 'dialog',
    role: 'dialog',
    ariaLabel,
    toggle: false
  })
  const input = content.querySelector('input')
  input?.focus()
  if (selectOnFocus) input?.select()
}
