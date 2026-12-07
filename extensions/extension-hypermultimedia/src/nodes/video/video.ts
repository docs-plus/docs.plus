import { Node } from '@tiptap/core'

import { createTypedMediaMarkdownHooks } from '../../markdown/typedMediaMarkdown'
import { EMBED_LAYOUT_ATTR_KEYS, resolveEmbedLayoutDimensions } from '../../utils/embedKit'
import {
  createHtmlMediaNodeHooks,
  HTML_MEDIA_BASE_DEFAULTS,
  type HtmlMediaNodeConfig,
  htmlMediaSharedAttributes,
  type MediaPreload,
  safeMediaAttrSpec
} from '../../utils/htmlMediaNode'
import { isSafeMediaSrc } from '../../utils/mediaUrl'
import { generateShortId, type StyleLayoutOptions } from '../../utils/utils'
import { inputRegex } from './helper'

interface NodeOptions {
  HTMLAttributes: Record<string, unknown>
}

export interface VideoOptions extends StyleLayoutOptions, NodeOptions {
  inline?: boolean

  controls?: boolean
  autoplay?: boolean
  loop?: boolean
  muted?: boolean
  poster?: string | null
  preload?: MediaPreload
  src: string | null
}

export type SetVideoOptions = {
  src: string
  controls?: boolean
  autoplay?: boolean
  loop?: boolean
  muted?: boolean
  poster?: string | null
  preload?: MediaPreload
} & StyleLayoutOptions

/** `<video>` element attrs; remount the node view when any change. */
const VIDEO_REMOUNT_ATTR_KEYS = [
  'src',
  'controls',
  'autoplay',
  'loop',
  'muted',
  'preload',
  'poster'
] as const

const VIDEO_MEDIA_CONFIG: HtmlMediaNodeConfig = {
  tag: 'video',
  elementAttrKeys: VIDEO_REMOUNT_ATTR_KEYS
}

export const Video = Node.create<VideoOptions>({
  name: 'video',
  draggable: true,

  ...createTypedMediaMarkdownHooks('video', {
    keys: [...EMBED_LAYOUT_ATTR_KEYS, ...VIDEO_REMOUNT_ATTR_KEYS.filter((key) => key !== 'src')]
  }),

  ...createHtmlMediaNodeHooks<VideoOptions>(VIDEO_MEDIA_CONFIG, inputRegex),

  addOptions() {
    return {
      ...HTML_MEDIA_BASE_DEFAULTS,
      poster: null,
      height: 480,
      width: 640
    }
  },

  addAttributes() {
    return {
      ...htmlMediaSharedAttributes(this.options),
      poster: safeMediaAttrSpec('poster', this.options.poster ?? null)
    }
  },

  addCommands() {
    return {
      setVideo:
        (options) =>
        ({ commands }) => {
          if (!isSafeMediaSrc(options.src)) return false

          const { width, height, ...rest } = options
          if (rest.poster != null && !isSafeMediaSrc(rest.poster)) rest.poster = null
          const layout = resolveEmbedLayoutDimensions(this.editor, { width, height }, this.options)

          return commands.insertContent({
            type: this.name,
            attrs: { ...rest, ...layout, keyId: generateShortId() }
          })
        }
    }
  }
})
