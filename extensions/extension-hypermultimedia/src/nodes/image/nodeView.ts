import type { Editor } from '@tiptap/core'
import { mergeAttributes } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { NodeView } from '@tiptap/pm/view'

import {
  IMAGE_LAYOUT_FALLBACK,
  layoutAttrsChanged,
  parseLayoutDimensions,
  syncImageNodeLayout,
  wrapMediaWithLoadingShell
} from '../../loading'
import {
  createMediaWrapper,
  mountMediaNodeView,
  sanitizeHostHtmlAttributes,
  writeMediaElementAttrs
} from '../../utils/mediaNodeDom'
import { imageSourceHost } from './helper'
import type { ImageOptions } from './types'

export function createImageNodeView(options: ImageOptions, editor: Editor) {
  return ({
    node,
    HTMLAttributes,
    getPos
  }: {
    node: ProseMirrorNode
    HTMLAttributes: Record<string, unknown>
    getPos: () => number | undefined
  }): NodeView => {
    const layoutRoot = createMediaWrapper('hypermultimedia--image__content', node.attrs.keyId)

    const dims = parseLayoutDimensions(node.attrs, IMAGE_LAYOUT_FALLBACK)

    const img = document.createElement('img')
    const { src: _ignoredSrc, ...restHTMLAttributes } = HTMLAttributes
    writeMediaElementAttrs(
      img,
      mergeAttributes(sanitizeHostHtmlAttributes(options.HTMLAttributes), restHTMLAttributes, {
        alt: node.attrs.alt,
        title: node.attrs.title
      })
    )
    if (node.attrs.src != null && node.attrs.src !== false) {
      img.setAttribute('src', String(node.attrs.src))
    }

    const { dom: loadingHost, controller } = wrapMediaWithLoadingShell(
      editor,
      {
        kind: 'image',
        width: dims.width,
        height: dims.height,
        // Say where the image comes from, so the reader can tell a dead link from a bug.
        sourceHost: imageSourceHost(node.attrs.src)
      },
      img,
      {
        bindLoad: {
          element: img,
          isAlreadyReady: () => img.complete && img.naturalWidth > 0
        }
      }
    )

    syncImageNodeLayout({ wrapper: layoutRoot, attrs: node.attrs, loadingHost, img, dims })

    return mountMediaNodeView(
      editor,
      'image',
      node,
      getPos,
      layoutRoot,
      loadingHost,
      controller,
      (updatedNode, prevAttrs) => {
        if (updatedNode.attrs.src !== prevAttrs.src) return false

        if (layoutAttrsChanged(updatedNode.attrs, prevAttrs)) {
          syncImageNodeLayout({
            wrapper: layoutRoot,
            attrs: updatedNode.attrs,
            loadingHost,
            img
          })
        }

        if (updatedNode.attrs.alt !== prevAttrs.alt) {
          const nextAlt = updatedNode.attrs.alt
          if (nextAlt !== undefined && nextAlt !== null) img.setAttribute('alt', String(nextAlt))
          else img.removeAttribute('alt')
        }

        return true
      }
    )
  }
}
