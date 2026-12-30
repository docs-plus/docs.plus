import { Node, nodePasteRule } from '@tiptap/core'

import { captionAttribute } from '../../caption'
import { createTypedMediaMarkdownHooks } from '../../markdown/typedMediaMarkdown'
import {
  EMBED_BLOCK_LAYOUT_DEFAULTS,
  type EmbedNodeOptions,
  kitAttrDefaults,
  layoutAttrDefaults,
  resolveEmbedLayoutDimensions
} from '../../utils/embedKit'
import {
  createIframeEmbedNodeHooks,
  defineFullscreenIframeEmbedConfig
} from '../../utils/iframeEmbedNode'
import { keyIdAttribute } from '../../utils/media-node-attrs'
import { isSafeMediaSrc } from '../../utils/mediaUrl'
import { generateShortId, type StyleLayoutOptions } from '../../utils/utils'
import {
  buildVimeoEmbedUrl,
  parseVimeoVideoRef,
  VIMEO_EMBED_ATTR_KEYS,
  VIMEO_PLAYER_KIT_DEFAULTS,
  type VimeoBylinePortrait,
  type VimeoPlayerKitOptions,
  type VimeoQuality
} from './embedOptions'
import { isValidVimeoUrl, VIMEO_REGEX_GLOBAL } from './helper'

export interface VimeoOptions extends StyleLayoutOptions, EmbedNodeOptions, VimeoPlayerKitOptions {}

export type SetVimeoOptions = {
  src: string
  start?: number
} & StyleLayoutOptions &
  Partial<VimeoPlayerKitOptions>

const VIMEO_IFRAME_CONFIG = defineFullscreenIframeEmbedConfig<VimeoOptions>({
  wrapperClass: 'hypermultimedia--vimeo__content',
  dataVideoAttr: 'data-vimeo-video',
  renderWrapperClass: 'vimeo-video',
  embedAttrKeys: VIMEO_EMBED_ATTR_KEYS,
  loadingProvider: 'Vimeo',
  buildEmbedUrl: buildVimeoEmbedUrl
})

export const Vimeo = Node.create<VimeoOptions>({
  name: 'vimeo',
  draggable: true,

  ...createTypedMediaMarkdownHooks('vimeo'),
  ...createIframeEmbedNodeHooks(VIMEO_IFRAME_CONFIG),

  addOptions() {
    return {
      ...VIMEO_PLAYER_KIT_DEFAULTS,
      ...EMBED_BLOCK_LAYOUT_DEFAULTS
    }
  },

  addAttributes() {
    return {
      keyId: keyIdAttribute(),
      src: {
        default: null,
        parseHTML: (element) => {
          const src = element.getAttribute('src')
          if (!isSafeMediaSrc(src)) return null
          // renderHTML emits the player.vimeo.com widget URL; unwrap it back to the
          // page URL. `h` must survive — it is the unlisted-video access token.
          const ref = parseVimeoVideoRef(src)
          if (!ref) return src
          return `https://vimeo.com/${ref.id}${ref.h ? `?h=${ref.h}` : ''}`
        }
      },
      start: { default: 0 },
      caption: captionAttribute(),
      ...layoutAttrDefaults(this.options),
      ...kitAttrDefaults(this.options, VIMEO_PLAYER_KIT_DEFAULTS),
      // The iframe's accessible `title` is independent from Vimeo's player option.
      // Read the latter back from the widget URL so HTML round-trips keep false too.
      title: {
        default: this.options.title,
        parseHTML: (element) => {
          const src = element.getAttribute('src')
          if (!src) return this.options.title
          try {
            const value = new URL(src).searchParams.get('title')
            if (value === '0') return false
            if (value === '1') return true
          } catch {
            // Keep the schema default for malformed or non-widget URLs.
          }
          return this.options.title
        }
      }
    }
  },

  addCommands() {
    return {
      setVimeo:
        (options: SetVimeoOptions) =>
        ({ commands }) => {
          if (!isValidVimeoUrl(options.src)) return false

          const { width, height, ...rest } = options
          const layout = resolveEmbedLayoutDimensions(this.editor, { width, height }, this.options)

          return commands.insertContent({
            type: this.name,
            attrs: { ...rest, ...layout, keyId: generateShortId() }
          })
        }
    }
  },

  addPasteRules() {
    if (!this.options.addPasteHandler) return []

    return [
      nodePasteRule({
        find: VIMEO_REGEX_GLOBAL,
        type: this.type,
        getAttributes: (match) => {
          const src = match[0]?.trim()
          if (!src || !isValidVimeoUrl(src)) return false
          return { src }
        }
      })
    ]
  }
})

export type { VimeoBylinePortrait, VimeoQuality }
