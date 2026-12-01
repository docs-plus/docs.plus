import type { Editor } from '@tiptap/core'

import { getKitStorage } from '../kitStorage'
import { applyNodeAttributes } from '../utils/media-node-attrs'
import { createFieldDialog, mountMediaDialog } from './fieldDialog'
import { closeToolbarPopover } from './menu'
import type { MediaActionContext } from './types'

export interface AltTextPopoverOptions {
  editor: Editor
  nodeType: string
  nodePos: number
  alt: string
  apply: (alt: string) => void
  close: () => void
}

export type AltTextPopoverFactory = (options: AltTextPopoverOptions) => HTMLElement | null

const normalizeAltText = (value: string): string => value.replace(/\s+/g, ' ').trim()

export const createAltTextPopover: AltTextPopoverFactory = (options) =>
  createFieldDialog({
    editor: options.editor,
    nodeType: options.nodeType,
    inputType: 'text',
    value: options.alt,
    ariaLabel: 'Alt text',
    placeholder: 'Describe this image',
    submitLabel: 'Save',
    iconKey: 'alt-text',
    onSubmit: (raw) => {
      const value = normalizeAltText(raw)
      if (value === options.alt) {
        options.close()
        return
      }
      options.apply(value)
    }
  })

export function openAltTextPopover(ctx: MediaActionContext): void {
  const factory = getKitStorage(ctx.editor).altTextPopover ?? createAltTextPopover
  const currentAlt = normalizeAltText(String(ctx.attrs.alt ?? ''))
  const close = () => closeToolbarPopover()

  const content = factory({
    editor: ctx.editor,
    nodeType: ctx.nodeType,
    nodePos: ctx.nodePos,
    alt: currentAlt,
    apply: (alt) => {
      applyNodeAttributes(ctx.editor, ctx.nodePos, { alt })
      close()
    },
    close
  })

  mountMediaDialog({
    ctx,
    kind: 'media-alt-text',
    ariaLabel: 'Alt text',
    content,
    selectOnFocus: true
  })
}
