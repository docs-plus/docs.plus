import { Node } from '@tiptap/core'

import { AUDIO_LAYOUT_FALLBACK } from '../../loading'
import { createTypedMediaMarkdownHooks } from '../../markdown/typedMediaMarkdown'
import { EMBED_LAYOUT_ATTR_KEYS } from '../../utils/embedKit'
import {
  createHtmlMediaNodeHooks,
  HTML_MEDIA_BASE_DEFAULTS,
  type HtmlMediaNodeConfig,
  htmlMediaSharedAttributes,
  type MediaPreload
} from '../../utils/htmlMediaNode'
import { isSafeMediaSrc } from '../../utils/mediaUrl'
import { generateShortId, type StyleLayoutOptions } from '../../utils/utils'
import { inputRegex } from './helper'

interface NodeOptions {
  HTMLAttributes: Record<string, unknown>
}

export interface AudioOptions extends StyleLayoutOptions, NodeOptions {
  inline?: boolean

  controls?: boolean
  autoplay?: boolean
  loop?: boolean
  muted?: boolean
  preload?: MediaPreload
  src: string | null
}

export type SetAudioOptions = {
  src: string
  controls?: boolean
  autoplay?: boolean
  loop?: boolean
  muted?: boolean
  preload?: MediaPreload
} & StyleLayoutOptions

/** `<audio>` element attrs; remount the node view when any change. */
const AUDIO_REMOUNT_ATTR_KEYS = ['src', 'controls', 'autoplay', 'loop', 'muted', 'preload'] as const

const AUDIO_MEDIA_CONFIG: HtmlMediaNodeConfig = {
  tag: 'audio',
  elementAttrKeys: AUDIO_REMOUNT_ATTR_KEYS,
  layoutFallback: AUDIO_LAYOUT_FALLBACK
}

export const Audio = Node.create<AudioOptions>({
  name: 'audio',
  draggable: true,

  ...createTypedMediaMarkdownHooks('audio', {
    keys: [...EMBED_LAYOUT_ATTR_KEYS, ...AUDIO_REMOUNT_ATTR_KEYS.filter((key) => key !== 'src')]
  }),

  ...createHtmlMediaNodeHooks<AudioOptions>(AUDIO_MEDIA_CONFIG, inputRegex),

  addOptions() {
    return { ...HTML_MEDIA_BASE_DEFAULTS }
  },

  addAttributes() {
    return {
      ...htmlMediaSharedAttributes(this.options),
      // Audio options omit dims; persist explicit nulls, not `undefined` defaults.
      width: { default: null },
      height: { default: null }
    }
  },

  addCommands() {
    return {
      setAudio:
        (options) =>
        ({ commands }) => {
          if (!isSafeMediaSrc(options.src)) return false

          return commands.insertContent({
            type: this.name,
            attrs: { ...options, keyId: generateShortId() }
          })
        }
    }
  }
})
