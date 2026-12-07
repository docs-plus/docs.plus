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
  syncIframeNodeLayout,
  wrapMediaWithLoadingShell
} from '../loading'
import {
  EMBED_LAYOUT_ATTR_KEYS,
  embedAttrsEqual,
  type FullscreenIframeKitOptions,
  resolveFullscreenIframeAttributes
} from './embedKit'
import { ignoreNodeViewSubtreeMutation } from './ignoreNodeViewMutation'
import { captionLayoutCss, mediaLayoutStyleProps } from './layoutStyle'
import type { StyleLayoutOptions } from './utils'

export type IframeAttrs = Record<string, unknown>

export interface IframeEmbedNodeOptions extends StyleLayoutOptions {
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

function bindIframeSyncLoadingHost<TOptions extends IframeEmbedNodeOptions>(
  config: IframeEmbedConfig<TOptions>,
  attrs: IframeAttrs,
  options: TOptions
): ((el: HTMLElement, width: number, height: number) => void) | undefined {
  if (!config.syncLoadingHost) return undefined
  return (el, width, height) => config.syncLoadingHost!(el, width, height, attrs, options)
}

function isBlockedIframeAttr(key: string): boolean {
  const lower = key.toLowerCase()
  return (
    lower === 'src' ||
    lower === 'srcdoc' ||
    lower === 'width' ||
    lower === 'height' ||
    lower.startsWith('on')
  )
}

function writeIframeAttributes(
  iframe: HTMLIFrameElement,
  embedUrl: string,
  iframeAttrs: Record<string, string | number | boolean>,
  htmlAttributes: Record<string, unknown>,
  nodeName: string
): void {
  // Apply host HTMLAttributes (such as `loading="lazy"`) and policy before `src`,
  // because browsers evaluate them when `src` is assigned.
  for (const [key, value] of Object.entries(
    mergeAttributes(htmlAttributes, {
      'data-node-name': nodeName,
      // Document Referrer-Policy is same-origin (no Referer cross-origin), which makes
      // YouTube/Vimeo reject the embed; element-level policy still sends the origin.
      referrerpolicy: 'strict-origin-when-cross-origin',
      ...iframeAttrs
    })
  )) {
    if (isBlockedIframeAttr(key) || value == null) continue
    iframe.setAttribute(key, String(value))
  }

  iframe.setAttribute('src', embedUrl)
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
    let attrsSnapshot = node.attrs
    const dom = document.createElement('div')
    const content = document.createElement('div')
    content.style.display = 'block'
    content.style.width = '100%'
    content.style.height = '100%'
    const iframe = document.createElement('iframe')

    if (config.contentEditableFalse) dom.contentEditable = 'false'
    dom.classList.add(config.wrapperClass)
    if (node.attrs.keyId) {
      dom.setAttribute('data-key-id', String(node.attrs.keyId))
    }

    const dims = parseLayoutDimensions(node.attrs)

    const src = String(HTMLAttributes.src ?? node.attrs.src ?? '')
    const embedUrl = config.buildEmbedUrl(src, node.attrs, options) ?? ''
    const resolvedAttrs = config.resolveIframeAttributes(
      node.attrs,
      options,
      dims.width,
      dims.height
    )

    writeIframeAttributes(iframe, embedUrl, resolvedAttrs, options.HTMLAttributes, name)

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

    dom.append(loadingHost)
    syncIframeNodeLayout({
      wrapper: dom,
      attrs: node.attrs,
      loadingHost,
      iframe,
      dims,
      syncLoadingHost
    })

    const caption: CaptionHandle = createCaptionElement({
      editor,
      getPos,
      initial: readCaption(node)
    })
    dom.append(caption.el)

    return {
      dom,
      // Leaf node: no contentDOM — PM would re-parse async iframe mutations and reload embeds.
      // Caption is nested contenteditable; PM must not handle its events or it deletes the node.
      stopEvent: (event: Event) => caption.el.contains(event.target as Node | null),
      destroy: () => {
        controller.destroy()
        caption.destroy()
      },
      ignoreMutation: (mutation: ViewMutationRecord) =>
        ignoreNodeViewSubtreeMutation(mutation, dom),
      update: (updatedNode: typeof node) => {
        if (updatedNode.type.name !== name) return false

        if (layoutAttrsChanged(updatedNode.attrs, attrsSnapshot, EMBED_LAYOUT_ATTR_KEYS)) {
          syncIframeNodeLayout({
            wrapper: dom,
            attrs: updatedNode.attrs,
            loadingHost,
            iframe,
            syncLoadingHost: bindIframeSyncLoadingHost(config, updatedNode.attrs, options)
          })
        }

        if (!embedAttrsEqual(updatedNode.attrs, attrsSnapshot, config.embedAttrKeys)) {
          return false
        }

        caption.sync(readCaption(updatedNode))
        attrsSnapshot = updatedNode.attrs
        return true
      }
    }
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
  const nodeHTMLAttributes = { ...HTMLAttributes }
  delete nodeHTMLAttributes.allowfullscreen

  const rendered: DOMOutputSpec = [
    'div',
    { [config.dataVideoAttr]: '', class: config.renderWrapperClass, style },
    [
      'iframe',
      mergeAttributes(
        Object.fromEntries(
          Object.entries(options.HTMLAttributes ?? {}).filter(([key]) => !isBlockedIframeAttr(key))
        ),
        nodeHTMLAttributes,
        {
          // Match the live node-view: element-level policy overrides the document's
          // same-origin Referrer-Policy so YouTube/Vimeo accept the serialized embed.
          referrerpolicy: 'strict-origin-when-cross-origin',
          src: embedUrl,
          ...iframeAttrs
        }
      )
    ]
  ]
  return wrapRenderWithCaption(rendered, caption, figure)
}
