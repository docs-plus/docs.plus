import {
  type Editor,
  type InputRule,
  mergeAttributes,
  nodeInputRule,
  type NodeViewRenderer,
  type NodeViewRendererProps
} from '@tiptap/core'
import type { DOMOutputSpec, NodeType, TagParseRule } from '@tiptap/pm/model'
import type { NodeView } from '@tiptap/pm/view'

import {
  captionAttribute,
  ignoreFigcaptionParseRule,
  readCaption,
  wrapRenderWithCaption
} from '../caption'
import {
  layoutAttrsChanged,
  parseLayoutDimensions,
  syncMediaNodeLayout,
  wrapMediaWithLoadingShell
} from '../loading'
import { EMBED_LAYOUT_ATTR_KEYS, embedAttrsEqual, layoutAttrDefaults } from './embedKit'
import { captionLayoutCss, mediaLayoutStyleProps } from './layoutStyle'
import { keyIdAttribute } from './media-node-attrs'
import {
  createMediaWrapper,
  mountMediaNodeView,
  sanitizeHostHtmlAttributes,
  writeMediaElementAttrs
} from './mediaNodeDom'
import { isSafeMediaSrc } from './mediaUrl'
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

export interface HtmlMediaNodeOptions extends StyleLayoutOptions, HtmlMediaBooleanOptions {
  inline?: boolean
  HTMLAttributes?: Record<string, unknown>
  preload?: MediaPreload
}

/** Shared default options for `<video>` and `<audio>` nodes. */
export const HTML_MEDIA_BASE_DEFAULTS = {
  src: null as string | null,
  controls: true,
  autoplay: false,
  loop: false,
  muted: false,
  preload: 'metadata' as MediaPreload,
  margin: 'auto',
  clear: 'none',
  float: null as string | null,
  display: 'block',
  justifyContent: 'start',
  HTMLAttributes: {} as Record<string, unknown>,
  inline: false
}

/** Shared `parseHTML` scheme gate for HTML media `src` and `poster` attributes. */
export function safeMediaAttrSpec(
  attr: 'src' | 'poster',
  defaultValue: string | null = null
): { default: string | null; parseHTML: (element: HTMLElement) => string | null } {
  return {
    default: defaultValue,
    parseHTML: (element: HTMLElement) => {
      const value = element.getAttribute(attr)
      return isSafeMediaSrc(value) ? value : null
    }
  }
}

/** Shared attribute schema for `<video>` and `<audio>` nodes. */
export function htmlMediaSharedAttributes(options: HtmlMediaNodeOptions): Record<string, unknown> {
  return {
    keyId: keyIdAttribute(),
    src: safeMediaAttrSpec('src'),
    ...htmlMediaBooleanAttributes(options),
    preload: { default: options.preload },
    ...layoutAttrDefaults(options),
    caption: captionAttribute()
  }
}

/** Shared TipTap node hooks for `<video>` and `<audio>` nodes. */
export function createHtmlMediaNodeHooks<TOptions extends HtmlMediaNodeOptions>(
  config: HtmlMediaNodeConfig,
  inputRegex: RegExp
): {
  inline(this: { options: TOptions }): boolean | undefined
  group(this: { options: TOptions }): 'inline' | 'block'
  addNodeView(this: { name: string; options: TOptions; editor: Editor }): NodeViewRenderer
  parseHTML(): TagParseRule[]
  renderHTML(
    this: { options: TOptions },
    args: { node: { attrs: Record<string, unknown> }; HTMLAttributes: Record<string, unknown> }
  ): DOMOutputSpec
  addInputRules(this: { type: NodeType }): InputRule[]
} {
  return {
    inline(this: { options: TOptions }) {
      return this.options.inline
    },
    group(this: { options: TOptions }) {
      return this.options.inline ? 'inline' : 'block'
    },
    addNodeView(this: { name: string; options: TOptions; editor: Editor }) {
      return createHtmlMediaNodeView(config, () => ({
        name: this.name,
        options: this.options,
        editor: this.editor
      }))
    },
    parseHTML() {
      return [{ tag: `div[data-${config.tag}] ${config.tag}[src]` }, ignoreFigcaptionParseRule]
    },
    renderHTML(
      this: { options: TOptions },
      args: { node: { attrs: Record<string, unknown> }; HTMLAttributes: Record<string, unknown> }
    ) {
      return renderHtmlMediaHTML(config, this.options, args)
    },
    addInputRules(this: { type: NodeType }) {
      return [
        nodeInputRule({
          find: inputRegex,
          type: this.type,
          getAttributes: ([, , src, width, height]) => ({ src, width, height })
        })
      ]
    }
  }
}

/** `src` falls back to the rendered attr so parsed nodes keep their source. */
function pickMediaElementAttrs(
  node: { attrs: Record<string, unknown> },
  HTMLAttributes: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  const picked: Record<string, unknown> = {}
  for (const key of keys) {
    const raw = key === 'src' ? (node.attrs.src ?? HTMLAttributes.src) : node.attrs[key]
    const value =
      key === 'src' || key === 'poster'
        ? typeof raw === 'string' && isSafeMediaSrc(raw)
          ? raw
          : null
        : raw
    picked[key] = value === true ? '' : value
  }
  return omitNullishAndFalse(picked)
}

export function createHtmlMediaNodeView(
  config: HtmlMediaNodeConfig,
  getExtension: () => { name: string; options: HtmlMediaNodeOptions; editor: Editor }
) {
  return function htmlMediaNodeView({
    node,
    HTMLAttributes,
    getPos
  }: NodeViewRendererProps): NodeView {
    const { name, options, editor } = getExtension()
    const dom = createMediaWrapper(`hypermultimedia--${config.tag}__content`, node.attrs.keyId)
    const content = document.createElement('div')
    const media = document.createElement(config.tag)

    const dims = parseLayoutDimensions(node.attrs, config.layoutFallback)
    const mediaAttrs = pickMediaElementAttrs(node, HTMLAttributes, config.elementAttrKeys)
    const src = mediaAttrs.src
    delete mediaAttrs.src

    // Write host HTMLAttributes and media options before `src` so CORS/preload rules apply on fetch.
    writeMediaElementAttrs(
      media,
      mergeAttributes(sanitizeHostHtmlAttributes(options.HTMLAttributes), mediaAttrs, {
        'data-node-name': name
      })
    )
    if (typeof src === 'string') {
      media.setAttribute('src', src)
    }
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

    syncMediaNodeLayout({
      wrapper: dom,
      attrs: node.attrs,
      loadingHost,
      surface: media,
      dims,
      fallback: config.layoutFallback
    })

    return mountMediaNodeView(
      editor,
      name,
      node,
      getPos,
      dom,
      loadingHost,
      controller,
      (updatedNode, prevAttrs) => {
        if (layoutAttrsChanged(updatedNode.attrs, prevAttrs)) {
          syncMediaNodeLayout({
            wrapper: dom,
            attrs: updatedNode.attrs,
            loadingHost,
            surface: media,
            fallback: config.layoutFallback
          })
        }
        return embedAttrsEqual(updatedNode.attrs, prevAttrs, config.elementAttrKeys)
      }
    )
  }
}

export function renderHtmlMediaHTML(
  config: HtmlMediaNodeConfig,
  options: HtmlMediaNodeOptions,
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
    [
      config.tag,
      omitNullishAndFalse(
        mergeAttributes(
          sanitizeHostHtmlAttributes(options.HTMLAttributes),
          htmlAttributes,
          layout,
          { class: mediaClass, style }
        )
      )
    ]
  ]
  return wrapRenderWithCaption(rendered, caption, figure)
}
