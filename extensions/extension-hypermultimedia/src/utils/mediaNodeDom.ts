import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { NodeView, ViewMutationRecord } from '@tiptap/pm/view'

import { createCaptionElement, readCaption } from '../caption'
import { ignoreNodeViewSubtreeMutation } from './ignoreNodeViewMutation'

const BLOCKED_HOST_MEDIA_ATTR_RE = /^(?:(?:src(?:doc)?|poster|width|height)$|on)/i

/** Drops nullish/false entries and blocked host media attrs (`src`, `srcdoc`, `poster`, `width`, `height`, `on*`). */
export function sanitizeHostHtmlAttributes(
  attrs: Record<string, unknown> | undefined
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  if (!attrs) return result
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false || BLOCKED_HOST_MEDIA_ATTR_RE.test(key)) continue
    result[key] = value
  }
  return result
}

/** Writes filtered attributes onto a media/embed element before `src` is assigned. */
export function writeMediaElementAttrs(
  element: Element,
  attrs: Record<string, unknown>,
  stripBlocked = false
): void {
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue
    if (stripBlocked && BLOCKED_HOST_MEDIA_ATTR_RE.test(key)) continue
    element.setAttribute(key, String(value))
  }
}

/** Creates the outer media wrapper `<div>` with its class and optional `data-key-id`. */
export function createMediaWrapper(className: string, keyId: unknown): HTMLDivElement {
  const dom = document.createElement('div')
  dom.classList.add(className)
  if (keyId) dom.setAttribute('data-key-id', String(keyId))
  return dom
}

/** Shared wrapper + caption + mutation/event/destroy lifecycle for media and embed node views. */
export function mountMediaNodeView(
  editor: Editor,
  name: string,
  node: ProseMirrorNode,
  getPos: () => number | undefined,
  dom: HTMLElement,
  loadingHost: HTMLElement,
  controller: { destroy: () => void },
  onUpdate: (updatedNode: ProseMirrorNode, prevAttrs: Record<string, unknown>) => boolean
): NodeView {
  let attrsSnapshot = node.attrs
  const caption = createCaptionElement({ editor, getPos, initial: readCaption(node) })
  dom.append(loadingHost, caption.el)

  return {
    dom,
    stopEvent: (event: Event) => caption.el.contains(event.target as Node | null),
    destroy: () => {
      controller.destroy()
      caption.destroy()
    },
    ignoreMutation: (mutation: ViewMutationRecord) => ignoreNodeViewSubtreeMutation(mutation, dom),
    update: (updatedNode: ProseMirrorNode) => {
      if (updatedNode.type.name !== name) return false
      if (!onUpdate(updatedNode, attrsSnapshot)) return false
      caption.sync(readCaption(updatedNode))
      attrsSnapshot = updatedNode.attrs
      return true
    }
  }
}
