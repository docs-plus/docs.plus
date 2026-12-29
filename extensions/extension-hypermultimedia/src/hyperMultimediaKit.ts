import { Extension } from '@tiptap/core'

import { MediaDeleteKeys } from './extensions/mediaDeleteKeys'
import { MediaResizeControls } from './extensions/mediaResizeControls'
import { MediaResizeGripper } from './extensions/mediaResizeGripper'
import { HYPER_MULTIMEDIA_KIT_EXTENSION_NAME } from './kitStorage'
import type { MediaLoadingShellOption } from './loading'
import { createMediaDocumentMarkdownExtension } from './markdown/mediaDocumentMarkdown'
import { createDisabledMediaMarkdownExtension } from './markdown/typedMediaMarkdown'
import { Audio, AudioOptions } from './nodes/audio/audio'
import { Image } from './nodes/image/image'
import type { ImageOptions } from './nodes/image/types'
import { Loom, LoomOptions } from './nodes/loom/loom'
import { SoundCloud, SoundCloudOptions } from './nodes/soundcloud/soundcloud'
import { Spotify, SpotifyOptions } from './nodes/spotify/spotify'
import { Video, VideoOptions } from './nodes/video/video'
import { Vimeo, VimeoOptions } from './nodes/vimeo/vimeo'
import { X, XOptions } from './nodes/x/x'
import { Youtube, YoutubeOptions } from './nodes/youtube/youtube'
import type { AltTextPopoverFactory } from './toolbar/altText'
import type { ReplaceUrlPopoverFactory } from './toolbar/replaceUrl'
import type { MediaToolbarIconsResolver } from './toolbar/resolveIcon'
import type { MediaActionContext, MediaActionsResolver, MediaToolbarFactory } from './toolbar/types'

export interface HyperMultimediaKitOptions {
  Image: Partial<ImageOptions & { resizeGripper?: boolean }> | true | false
  Audio: Partial<AudioOptions & { resizeGripper?: boolean }> | true | false
  Video: Partial<VideoOptions & { resizeGripper?: boolean }> | true | false
  Youtube: Partial<YoutubeOptions & { resizeGripper?: boolean }> | true | false
  Vimeo: Partial<VimeoOptions & { resizeGripper?: boolean }> | true | false
  SoundCloud: Partial<SoundCloudOptions & { resizeGripper?: boolean }> | true | false
  Spotify: Partial<SpotifyOptions & { resizeGripper?: boolean }> | true | false
  Loom: Partial<LoomOptions & { resizeGripper?: boolean }> | true | false
  X: Partial<XOptions> | true | false
  /**
   * Host-agnostic toolbar slot. Return an element for the desktop floating
   * toolbar or `null` to opt out so the host renders its own surface (mobile
   * sheet). Omit to use the built-in `createMediaToolbar`.
   */
  mediaToolbar?: MediaToolbarFactory
  /**
   * Loading overlay while remote media / embeds resolve. `true` = built-in
   * shimmer shell; `false` = off; pass a factory to replace the overlay UI only.
   */
  loadingShell?: MediaLoadingShellOption
  mediaActions?: MediaActionsResolver
  /**
   * Swap toolbar/menu SVG markup by icon key (`caption`, `more`, `align:center`,
   * custom action ids) without replacing toolbar factories or submenus.
   */
  mediaToolbarIcons?: MediaToolbarIconsResolver
  /**
   * Replace-URL popover slot. Return the popover content for the node-anchored
   * dialog, or `null` to opt out so the host renders its own surface (mobile
   * sheet). Omit to use the built-in URL editor.
   */
  replaceUrlPopover?: ReplaceUrlPopoverFactory
  /**
   * Alt-text popover slot for images. Return the popover content for the
   * node-anchored dialog, or `null` to opt out so the host renders its own
   * surface. Omit to use the built-in alt text editor.
   */
  altTextPopover?: AltTextPopoverFactory
  /** Return true for host-uploaded assets so "View original" is hidden (image/video/audio). */
  isUploadedMedia?: (ctx: MediaActionContext) => boolean
}

type MediaExtension =
  | typeof Image
  | typeof Video
  | typeof Audio
  | typeof Youtube
  | typeof Vimeo
  | typeof SoundCloud
  | typeof Spotify
  | typeof Loom
  | typeof X

export const HyperMultimediaKit = Extension.create<HyperMultimediaKitOptions>({
  name: HYPER_MULTIMEDIA_KIT_EXTENSION_NAME,

  // Expose the host-agnostic toolbar factory on per-editor storage so
  // `openMediaToolbar` (called from every node-view) can resolve it without
  // threading the option through each node. A host wires a mobile-sheet
  // factory here; absent, the built-in desktop toolbar is used.
  addStorage() {
    return {
      mediaToolbar: this.options.mediaToolbar,
      loadingShell: this.options.loadingShell ?? true,
      mediaActions: this.options.mediaActions,
      mediaToolbarIcons: this.options.mediaToolbarIcons,
      replaceUrlPopover: this.options.replaceUrlPopover,
      altTextPopover: this.options.altTextPopover,
      isUploadedMedia: this.options.isUploadedMedia
    }
  },

  addExtensions() {
    const extensions = []
    const resizableMedia: string[] = []
    const mediaNodeNames: string[] = []
    const blockMedia: string[] = []
    const inlineMedia: string[] = []
    const disabledMedia: string[] = []

    const addMediaExtension = (media: MediaExtension, mediaOptions: any) => {
      if (mediaOptions !== false) {
        mediaNodeNames.push(media.name)
        extensions.push(media.configure(mediaOptions))
        ;(mediaOptions?.inline ? inlineMedia : blockMedia).push(media.name)

        // X embeds use oEmbed maxwidth presets in the toolbar, not drag handles.
        if (mediaOptions?.resizeGripper !== false && media.name !== 'x') {
          resizableMedia.push(media.name)
        }
      } else {
        disabledMedia.push(media.name)
      }
    }

    addMediaExtension(Image, this.options.Image)
    addMediaExtension(Video, this.options.Video)
    addMediaExtension(Audio, this.options.Audio)
    addMediaExtension(Youtube, this.options.Youtube)
    addMediaExtension(Vimeo, this.options.Vimeo)
    addMediaExtension(SoundCloud, this.options.SoundCloud)
    addMediaExtension(Spotify, this.options.Spotify)
    addMediaExtension(Loom, this.options.Loom)
    addMediaExtension(X, this.options.X)

    if (mediaNodeNames.length > 0) {
      if (resizableMedia.length > 0) {
        extensions.push(
          MediaResizeGripper.configure({
            acceptedNodes: resizableMedia
          })
        )
      }
      extensions.push(
        MediaResizeControls.configure({
          trackedNodes: mediaNodeNames
        })
      )
      extensions.push(MediaDeleteKeys.configure({ mediaNodes: mediaNodeNames }))
      extensions.push(createMediaDocumentMarkdownExtension(blockMedia, inlineMedia))
    }

    if (disabledMedia.length > 0) {
      extensions.push(createDisabledMediaMarkdownExtension(disabledMedia))
    }

    return extensions
  }
})
