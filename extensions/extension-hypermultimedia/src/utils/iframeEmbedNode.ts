import {
  type Editor,
  mergeAttributes,
  type NodeViewRenderer,
  type NodeViewRendererProps
} from '@tiptap/core'
import type { DOMOutputSpec, TagParseRule } from '@tiptap/pm/model'
import type { NodeView } from '@tiptap/pm/view'

import { ignoreFigcaptionParseRule, readCaption, wrapRenderWithCaption } from '../caption'
import {
  layoutAttrsChanged,
  parseLayoutDimensions,
  syncIframeNodeLayout,
  wrapMediaWithLoadingShell
} from '../loading'
import {
  EMBED_LAYOUT_ATTR_KEYS,
  embedAttrsEqual,
  type FullscreenIframeKitOptions,
  resolveFullscreenIframeAttributes
} from './embedKit'
import { captionLayoutCss, mediaLayoutStyleProps } from './layoutStyle'
import {
  createMediaWrapper,
  mountMediaNodeView,
  sanitizeHostHtmlAttributes,
  writeMediaElementAttrs
} from './mediaNodeDom'
import { omitNullishAndFalse, type StyleLayoutOptions } from './utils'

export type IframeAttrs = Record<string, unknown>

export interface IframeEmbedNodeOptions extends StyleLayoutOptions {
  inline?: boolean
  HTMLAttributes: Record<string, unknown>
}

export interface IframeEmbedConfig<TOptions extends IframeEmbedNodeOptions> {
  wrapperClass: string
  dataVideoAttr: string
  renderWrapperClass: string
  embedAttrKeys: readonly string[]
  contentEditableFalse?: boolean
  buildEmbedUrl: (src: string, attrs: IframeAttrs, options: TOptions) => string | null
  /** Label in the default loading shell, e.g. "YouTube". */
  loadingProvider?: string
  syncLoadingHost?: (
    el: HTMLElement,
    width: number,
    height: number,
    attrs: IframeAttrs,
    options: TOptions
  ) => void
  resolveIframeAttributes: (
    attrs: IframeAttrs,
    options: TOptions,
    width: number,
    height: number
  ) => Record<string, string | number | boolean>
}

type FullscreenIframeEmbedConfigInput<TOptions extends IframeEmbedNodeOptions> = Pick<
  IframeEmbedConfig<TOptions>,
  | 'wrapperClass'
  | 'dataVideoAttr'
  | 'renderWrapperClass'
  | 'embedAttrKeys'
  | 'buildEmbedUrl'
  | 'contentEditableFalse'
  | 'loadingProvider'
>

export function defineFullscreenIframeEmbedConfig<
  TOptions extends IframeEmbedNodeOptions & FullscreenIframeKitOptions
>(config: FullscreenIframeEmbedConfigInput<TOptions>): IframeEmbedConfig<TOptions> {
  return {
    ...config,
    resolveIframeAttributes: (attrs, options, width, height) =>
      resolveFullscreenIframeAttributes(attrs, options, width, height)
  }
}

/** Shared TipTap hooks (`inline`, `group`, `addNodeView`, `parseHTML`, `renderHTML`) for iframe embeds. */
export function createIframeEmbedNodeHooks<TOptions extends IframeEmbedNodeOptions>(
  config: IframeEmbedConfig<TOptions>
): {
  inline(this: { options: TOptions }): boolean | undefined
  group(this: { options: TOptions }): 'inline' | 'block'
  addNodeView(this: { name: string; options: TOptions; editor: Editor }): NodeViewRenderer
  parseHTML(): TagParseRule[]
  renderHTML(
    this: { options: TOptions },
    args: { node: { attrs: IframeAttrs }; HTMLAttributes: Record<string, unknown> }
  ): DOMOutputSpec
} {
  return {
    inline(this: { options: TOptions }) {
      return this.options.inline
    },
    group(this: { options: TOptions }) {
      return this.options.inline ? 'inline' : 'block'
    },
    addNodeView(this: { name: string; options: TOptions; editor: Editor }) {
      return createIframeEmbedNodeView(config, () => ({
        name: this.name,
        options: this.options,
        editor: this.editor
      }))
    },
    parseHTML() {
      return [{ tag: `div[${config.dataVideoAttr}] iframe` }, ignoreFigcaptionParseRule]
    },
    renderHTML(
      this: { options: TOptions },
      args: { node: { attrs: IframeAttrs }; HTMLAttributes: Record<string, unknown> }
    ) {
      return renderIframeEmbedHTML(config, this.options, args)
    }
  }
}

function bindIframeSyncLoadingHost<TOptions extends IframeEmbedNodeOptions>(
  config: IframeEmbedConfig<TOptions>,
  attrs: IframeAttrs,
  options: TOptions
): ((el: HTMLElement, width: number, height: number) => void) | undefined {
  if (!config.syncLoadingHost) return undefined
  return (el, width, height) => config.syncLoadingHost!(el, width, height, attrs, options)
}

function writeIframeAttributes(
  iframe: HTMLIFrameElement,
  embedUrl: string,
  iframeAttrs: Record<string, string | number | boolean>,
  htmlAttributes: Record<string, unknown> | undefined,
  nodeName: string,
  caption: string | null,
  provider: string | undefined
): void {
  // Apply host HTMLAttributes (such as `loading="lazy"`) and policy before `src`,
  // because browsers evaluate them when `src` is assigned.
  const hostAttributes = sanitizeHostHtmlAttributes(htmlAttributes)
  writeMediaElementAttrs(
    iframe,
    mergeAttributes(hostAttributes, {
      'data-node-name': nodeName,
      // Document Referrer-Policy is same-origin (no Referer cross-origin), which makes
      // YouTube/Vimeo reject the embed; element-level policy still sends the origin.
      referrerpolicy: 'strict-origin-when-cross-origin',
      ...iframeAttrs
    })
  )

  iframe.setAttribute('title', resolveIframeAccessibleTitle(hostAttributes, caption, provider))

  iframe.setAttribute('src', embedUrl)
}

/** The iframe title is separate from provider player options such as Vimeo's `title`. */
export function resolveIframeAccessibleTitle(
  hostAttributes: Record<string, unknown> | undefined,
  caption: string | null,
  provider: string | undefined
): string {
  const hostTitle = hostAttributes?.title
  if (typeof hostTitle === 'string' && hostTitle.trim()) return hostTitle.trim()
  if (caption?.trim()) return caption.trim()
  return provider ? `${provider} video` : 'Embedded media'
}

export function createIframeEmbedNodeView<TOptions extends IframeEmbedNodeOptions>(
  config: IframeEmbedConfig<TOptions>,
  getExtension: () => { name: string; options: TOptions; editor: Editor }
) {
  return function iframeEmbedNodeView({
    node,
    HTMLAttributes,
    getPos
  }: NodeViewRendererProps): NodeView {
    const { name, options, editor } = getExtension()
    const dom = createMediaWrapper(config.wrapperClass, node.attrs.keyId)
    const content = document.createElement('div')
    content.style.display = 'block'
    content.style.width = '100%'
    content.style.height = '100%'
    const iframe = document.createElement('iframe')

    if (config.contentEditableFalse) dom.contentEditable = 'false'

    const dims = parseLayoutDimensions(node.attrs)

    const src = String(HTMLAttributes.src ?? node.attrs.src ?? '')
    const embedUrl = config.buildEmbedUrl(src, node.attrs, options) ?? ''
    const resolvedAttrs = config.resolveIframeAttributes(
      node.attrs,
      options,
      dims.width,
      dims.height
    )

    writeIframeAttributes(
      iframe,
      embedUrl,
      resolvedAttrs,
      options.HTMLAttributes,
      name,
      typeof node.attrs.caption === 'string' ? node.attrs.caption : null,
      config.loadingProvider
    )

    content.append(iframe)
    const syncLoadingHost = bindIframeSyncLoadingHost(config, node.attrs, options)
    const { dom: loadingHost, controller } = wrapMediaWithLoadingShell(
      editor,
      {
        kind: 'embed',
        provider: config.loadingProvider,
        width: dims.width,
        height: dims.height
      },
      content,
      { bindLoad: { element: iframe }, syncLoadingHost }
    )

    syncIframeNodeLayout({
      wrapper: dom,
      attrs: node.attrs,
      loadingHost,
      iframe,
      dims,
      syncLoadingHost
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
        if (layoutAttrsChanged(updatedNode.attrs, prevAttrs, EMBED_LAYOUT_ATTR_KEYS)) {
          syncIframeNodeLayout({
            wrapper: dom,
            attrs: updatedNode.attrs,
            loadingHost,
            iframe,
            syncLoadingHost: bindIframeSyncLoadingHost(config, updatedNode.attrs, options)
          })
        }
        if (updatedNode.attrs.caption !== prevAttrs.caption) {
          iframe.setAttribute(
            'title',
            resolveIframeAccessibleTitle(
              sanitizeHostHtmlAttributes(options.HTMLAttributes),
              typeof updatedNode.attrs.caption === 'string' ? updatedNode.attrs.caption : null,
              config.loadingProvider
            )
          )
        }
        return embedAttrsEqual(updatedNode.attrs, prevAttrs, config.embedAttrKeys)
      }
    )
  }
}

export function renderIframeEmbedHTML<TOptions extends IframeEmbedNodeOptions>(
  config: IframeEmbedConfig<TOptions>,
  options: TOptions,
  {
    node,
    HTMLAttributes
  }: {
    node: { attrs: IframeAttrs }
    HTMLAttributes: Record<string, unknown>
  }
): DOMOutputSpec {
  const src = String(HTMLAttributes.src ?? node.attrs.src ?? '')
  const embedUrl = config.buildEmbedUrl(src, node.attrs, options) ?? ''

  const { width, height } = parseLayoutDimensions({
    width: HTMLAttributes.width ?? node.attrs.width,
    height: HTMLAttributes.height ?? node.attrs.height
  })

  const layoutProps = mediaLayoutStyleProps(
    {
      display: String(HTMLAttributes.display ?? node.attrs.display ?? 'block'),
      height,
      width,
      float: (HTMLAttributes.float ?? node.attrs.float) as string | null,
      clear: String(HTMLAttributes.clear ?? node.attrs.clear ?? 'none'),
      margin: String(HTMLAttributes.margin ?? node.attrs.margin ?? 'auto'),
      justifyContent: String(HTMLAttributes.justifyContent ?? node.attrs.justifyContent ?? 'start')
    },
    'export-embed'
  )
  const caption = readCaption(node)
  const { media: style, figure } = captionLayoutCss(layoutProps, caption != null)

  const iframeAttrs = config.resolveIframeAttributes(node.attrs, options, width, height)
  // The node attr is folded into `allow`; emitting it too makes Chrome warn.
  // `title` is a Vimeo player option in node attrs, never the iframe's accessible name.
  // The latter is added below from host attributes, caption, or provider.
  const nodeHTMLAttributes = { ...HTMLAttributes }
  delete nodeHTMLAttributes.title
  delete nodeHTMLAttributes.allowfullscreen
  const hostAttributes = sanitizeHostHtmlAttributes(options.HTMLAttributes)
  const accessibleTitle = resolveIframeAccessibleTitle(
    hostAttributes,
    caption,
    config.loadingProvider
  )

  const rendered: DOMOutputSpec = [
    'div',
    { [config.dataVideoAttr]: '', class: config.renderWrapperClass, style },
    [
      'iframe',
      omitNullishAndFalse(
        mergeAttributes(sanitizeHostHtmlAttributes(options.HTMLAttributes), nodeHTMLAttributes, {
          // Match the live node-view: element-level policy overrides the document's
          // same-origin Referrer-Policy so YouTube/Vimeo accept the serialized embed.
          referrerpolicy: 'strict-origin-when-cross-origin',
          title: accessibleTitle,
          src: embedUrl,
          ...iframeAttrs
        })
      )
    ]
  ]
  return wrapRenderWithCaption(rendered, caption, figure)
}
