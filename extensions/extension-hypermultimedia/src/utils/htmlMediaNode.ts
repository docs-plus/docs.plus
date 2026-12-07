import { type Editor, mergeAttributes, type NodeViewRendererProps } from '@tiptap/core'
import type { DOMOutputSpec } from '@tiptap/pm/model'
import type { NodeView, ViewMutationRecord } from '@tiptap/pm/view'

import {
  type CaptionHandle,
  createCaptionElement,
  readCaption,
  wrapRenderWithCaption
} from '../caption'
import {
  layoutAttrsChanged,
  parseLayoutDimensions,
  syncMediaNodeLayout,
  wrapMediaWithLoadingShell
} from '../loading'
import { EMBED_LAYOUT_ATTR_KEYS, embedAttrsEqual } from './embedKit'
import { ignoreNodeViewSubtreeMutation } from './ignoreNodeViewMutation'
import { captionLayoutCss, mediaLayoutStyleProps } from './layoutStyle'
import { omitNullishAndFalse, type StyleLayoutOptions } from './utils'

export const MEDIA_PRELOAD_VALUES = ['none', 'metadata', 'auto'] as const
export type MediaPreload = (typeof MEDIA_PRELOAD_VALUES)[number]

const HTML_MEDIA_BOOLEAN_ATTR_KEYS = ['controls', 'autoplay', 'loop', 'muted'] as const
type HtmlMediaBooleanAttr = (typeof HTML_MEDIA_BOOLEAN_ATTR_KEYS)[number]
export type HtmlMediaBooleanOptions = Partial<Record<HtmlMediaBooleanAttr, boolean>>

function parseHtmlMediaBoolean(
  element: HTMLElement,
  key: HtmlMediaBooleanAttr,
  fallback: boolean
): boolean {
  if (element.hasAttribute(key)) {
    return element.getAttribute(key)?.trim().toLowerCase() !== 'false'
  }
  const dataValue = element.getAttribute(`data-${key}`)?.trim().toLowerCase()
  return dataValue === 'false' ? false : dataValue === 'true' ? true : fallback
}

/** Shared `controls`/`autoplay`/`loop`/`muted` attribute specs with boolean HTML parsing. */
export function htmlMediaBooleanAttributes(
  options: HtmlMediaBooleanOptions
): Record<
  HtmlMediaBooleanAttr,
  { default: boolean; parseHTML: (element: HTMLElement) => boolean }
> {
  return Object.fromEntries(
    HTML_MEDIA_BOOLEAN_ATTR_KEYS.map((key) => {
      const fallback = Boolean(options[key])
      return [
        key,
        {
          default: fallback,
          parseHTML: (element: HTMLElement) => parseHtmlMediaBoolean(element, key, fallback)
        }
      ]
    })
  ) as Record<
    HtmlMediaBooleanAttr,
    { default: boolean; parseHTML: (element: HTMLElement) => boolean }
  >
}

export interface HtmlMediaNodeConfig {
  tag: 'video' | 'audio'
  /** Written onto the media element; doubles as the update() remount-key list. */
  elementAttrKeys: readonly string[]
  /** Pixel box when attrs carry no dimensions (audio has no intrinsic size). */
  layoutFallback?: { width: number; height: number }
}

/** `src` falls back to the rendered attr so parsed nodes keep their source. */
function pickMediaElementAttrs(
  node: { attrs: Record<string, unknown> },
  HTMLAttributes: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  const picked: Record<string, unknown> = {}
  for (const key of keys) {
    const value = key === 'src' ? (node.attrs.src ?? HTMLAttributes.src) : node.attrs[key]
    picked[key] = value === true ? '' : value
  }
  return omitNullishAndFalse(picked)
}

export function createHtmlMediaNodeView(
  config: HtmlMediaNodeConfig,
  getExtension: () => { name: string; editor: Editor }
) {
  return function htmlMediaNodeView({
    node,
    HTMLAttributes,
    getPos
  }: NodeViewRendererProps): NodeView {
    const { name, editor } = getExtension()
    let attrsSnapshot = node.attrs
    const dom = document.createElement('div')
    const content = document.createElement('div')
    const media = document.createElement(config.tag)

    dom.classList.add(`hypermultimedia--${config.tag}__content`)
    if (node.attrs.keyId) {
      dom.setAttribute('data-key-id', String(node.attrs.keyId))
    }

    const dims = parseLayoutDimensions(node.attrs, config.layoutFallback)
    const htmlAttributes = pickMediaElementAttrs(node, HTMLAttributes, config.elementAttrKeys)

    Object.entries(mergeAttributes(htmlAttributes, { 'data-node-name': name })).forEach(
      ([key, value]) => {
        if (value !== undefined && value !== null && value !== false) {
          media.setAttribute(key, String(value))
        }
      }
    )
    // `setAttribute('muted', '')` only sets `defaultMuted` on scripted elements, not live `muted`.
    if (node.attrs.muted === true) {
      media.muted = true
    }

    content.append(media)

    const { dom: loadingHost, controller } = wrapMediaWithLoadingShell(
      editor,
      { kind: config.tag, width: dims.width, height: dims.height },
      content,
      {
        bindLoad: {
          element: media,
          // `preload: 'none'` fetches nothing and fires no ready event, so the
          // controls are all there is to paint — settle now or the shell never does.
          isAlreadyReady: () =>
            media.preload === 'none' || media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
        }
      }
    )

    dom.append(loadingHost)
    syncMediaNodeLayout({
      wrapper: dom,
      attrs: node.attrs,
      loadingHost,
      surface: media,
      dims,
      fallback: config.layoutFallback
    })

    const caption: CaptionHandle = createCaptionElement({
      editor,
      getPos,
      initial: readCaption(node)
    })
    dom.append(caption.el)

    return {
      dom,
      // Caption is a nested contenteditable the node view owns; keep PM out of its events.
      stopEvent: (event: Event) => caption.el.contains(event.target as Node | null),
      destroy: () => {
        controller.destroy()
        caption.destroy()
      },
      ignoreMutation: (mutation: ViewMutationRecord) =>
        ignoreNodeViewSubtreeMutation(mutation, dom),
      update: (updatedNode: typeof node) => {
        if (updatedNode.type.name !== name) return false

        if (layoutAttrsChanged(updatedNode.attrs, attrsSnapshot)) {
          syncMediaNodeLayout({
            wrapper: dom,
            attrs: updatedNode.attrs,
            loadingHost,
            surface: media,
            fallback: config.layoutFallback
          })
        }

        if (!embedAttrsEqual(updatedNode.attrs, attrsSnapshot, config.elementAttrKeys)) {
          return false
        }

        caption.sync(readCaption(updatedNode))
        attrsSnapshot = updatedNode.attrs
        return true
      }
    }
  }
}

export function renderHtmlMediaHTML(
  config: HtmlMediaNodeConfig,
  options: StyleLayoutOptions & HtmlMediaBooleanOptions,
  {
    node,
    HTMLAttributes
  }: {
    node: { attrs: Record<string, unknown> }
    HTMLAttributes: Record<string, unknown>
  }
): DOMOutputSpec {
  const mediaClass = `hypermultimedia--${config.tag}__content`
  const layoutProps = mediaLayoutStyleProps(
    {
      height: parseInt(String(HTMLAttributes.height)),
      width: parseInt(String(HTMLAttributes.width)),
      float: HTMLAttributes.float as string | null | undefined,
      clear: HTMLAttributes.clear as string | undefined,
      margin: HTMLAttributes.margin as string | undefined
    },
    'export-html',
    options
  )
  const caption = readCaption(node)
  const { media: style, figure } = captionLayoutCss(layoutProps, caption != null)

  const htmlAttributes = pickMediaElementAttrs(node, HTMLAttributes, config.elementAttrKeys)
  // Keep native boolean attrs absent when false so static HTML hides controls, while
  // recording explicit `data-*="false"` markers for true-by-default flags across round trips.
  for (const key of HTML_MEDIA_BOOLEAN_ATTR_KEYS) {
    if (node.attrs[key] === false && (key === 'controls' || options[key] === true)) {
      htmlAttributes[`data-${key}`] = 'false'
    }
  }

  // The parse rule targets the inner element and the wrapper's inline style is
  // never read back, so size and placement must ride the element itself. Kept out
  // of `elementAttrKeys`, which drives node-view remounts — resizing must not
  // reload the media.
  const layout = omitNullishAndFalse(
    Object.fromEntries(EMBED_LAYOUT_ATTR_KEYS.map((key) => [key, node.attrs[key]]))
  )

  // Leaf node: no content hole — a trailing `0` makes DOMSerializer throw on getHTML/copy.
  const rendered: DOMOutputSpec = [
    'div',
    { [`data-${config.tag}`]: '', class: mediaClass, style },
    [config.tag, mergeAttributes(htmlAttributes, layout, { class: mediaClass, style })]
  ]
  return wrapRenderWithCaption(rendered, caption, figure)
}
