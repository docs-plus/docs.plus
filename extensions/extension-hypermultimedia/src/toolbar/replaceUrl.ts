import type { Editor } from '@tiptap/core'

import { getKitStorage } from '../kitStorage'
import { isValidLoomUrl } from '../nodes/loom/helper'
import { isValidSoundCloudUrl } from '../nodes/soundcloud/helper'
import { isValidSpotifyUrl } from '../nodes/spotify/helper'
import { isValidVimeoUrl } from '../nodes/vimeo/helper'
import { normalizeXUrl } from '../nodes/x/helper'
import { isValidYoutubeUrl } from '../nodes/youtube/helper'
import { applyNodeAttributes } from '../utils/media-node-attrs'
import { isSafeMediaSrc } from '../utils/mediaUrl'
import { createFieldDialog, mountMediaDialog } from './fieldDialog'
import { closeToolbarPopover } from './menu'
import type { MediaActionContext } from './types'

const validatedUrl =
  (isValid: (url: string) => boolean) =>
  (url: string): string | null =>
    isValid(url) ? url : null

/** Same-type replacement only — assets (image/video/audio) accept any non-empty src. */
const REPLACE_URL_GUARDS: Record<
  string,
  { label: string; resolve: (url: string) => string | null }
> = {
  youtube: { label: 'YouTube', resolve: validatedUrl(isValidYoutubeUrl) },
  vimeo: { label: 'Vimeo', resolve: validatedUrl(isValidVimeoUrl) },
  soundcloud: { label: 'SoundCloud', resolve: validatedUrl(isValidSoundCloudUrl) },
  spotify: { label: 'Spotify', resolve: validatedUrl(isValidSpotifyUrl) },
  loom: { label: 'Loom', resolve: validatedUrl(isValidLoomUrl) },
  x: { label: 'X post', resolve: normalizeXUrl }
}

// Nodes without a provider guard (image/video/audio) still get the scheme gate,
// widened for inline images so a pasted base64 src stays replaceable.
const ANY_URL = {
  label: 'media',
  resolve: (url: string) => (isSafeMediaSrc(url, { allowInlineImage: true }) ? url : null)
}

export interface ReplaceUrlPopoverOptions {
  editor: Editor
  nodeType: string
  nodePos: number
  src: string
  validate: (url: string) => string | null
  apply: (url: string) => void
  close: () => void
}

export type ReplaceUrlPopoverFactory = (options: ReplaceUrlPopoverOptions) => HTMLElement | null

export const createReplaceUrlPopover: ReplaceUrlPopoverFactory = (options) =>
  createFieldDialog({
    editor: options.editor,
    nodeType: options.nodeType,
    inputType: 'url',
    value: options.src,
    ariaLabel: 'Media URL',
    submitLabel: 'Replace',
    iconKey: 'replace',
    onSubmit: (raw) => {
      const value = raw.trim()
      if (!value || value === options.src) {
        options.close()
        return
      }
      const message = options.validate(value)
      if (message) return message
      options.apply(value)
    }
  })

export function openReplaceUrlPopover(ctx: MediaActionContext): void {
  const factory = getKitStorage(ctx.editor).replaceUrlPopover ?? createReplaceUrlPopover
  const guard = REPLACE_URL_GUARDS[ctx.nodeType] ?? ANY_URL
  const resolve = (url: string): string | null => {
    const value = url.trim()
    return value ? guard.resolve(value) : null
  }
  const close = () => closeToolbarPopover()

  const content = factory({
    editor: ctx.editor,
    nodeType: ctx.nodeType,
    nodePos: ctx.nodePos,
    src: String(ctx.attrs.src ?? ''),
    validate: (url) => (resolve(url) === null ? `Enter a valid ${guard.label} URL` : null),
    apply: (url) => {
      const src = resolve(url)
      if (src === null) return
      applyNodeAttributes(ctx.editor, ctx.nodePos, { src })
      close()
    },
    close
  })

  mountMediaDialog({
    ctx,
    kind: 'media-replace',
    ariaLabel: 'Replace URL',
    content
  })
}
