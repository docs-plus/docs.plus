import type { PanelTabOption } from '@components/ui/PanelTabBar'
import { type MediaNodeType, parseYoutubeVideoId } from '@docs.plus/extension-hypermultimedia'
import type { Editor } from '@tiptap/core'
import { FaSoundcloud, FaSpotify, FaVimeo, FaXTwitter, FaYoutube } from 'react-icons/fa6'
import { FiFilm, FiVideo } from 'react-icons/fi'
import { MdAudiotrack, MdOutlineImage } from 'react-icons/md'

import type { MediaInsertEntry, MediaTab } from './types'

export const MEDIA_INSERT_TABS: readonly PanelTabOption<MediaTab>[] = [
  { label: 'Embed URL' },
  { label: 'Upload' }
]

// Media inserted at a heading would split or replace it, so it gets its own line below.
// Call it only at insert time: a closed dialog must leave the document as it was.
export function addLineBelowHeading(editor: Editor): void {
  const { $from } = editor.state.selection
  if ($from.parent.type.name !== 'heading') return
  const after = $from.after(1)
  editor
    .chain()
    .insertContentAt(after, { type: 'paragraph' })
    .setTextSelection(after + 1)
    .run()
}

export const MEDIA_INSERT_REGISTRY: Record<MediaNodeType, MediaInsertEntry> = {
  image: {
    label: 'Picture',
    Icon: MdOutlineImage,
    insert: (editor, payload) => editor.chain().focus().setImage(payload).run(),
    preview: (url) => ({ kind: 'img', src: url })
  },
  video: {
    label: 'Video',
    Icon: FiVideo,
    insert: (editor, payload) => editor.chain().focus().setVideo(payload).run(),
    // Direct file URL — the browser renders it natively; no backend/oEmbed.
    preview: (url) => ({ kind: 'video', src: url })
  },
  audio: {
    label: 'Audio',
    Icon: MdAudiotrack,
    insert: (editor, payload) => editor.chain().focus().setAudio(payload).run(),
    preview: (url) => ({ kind: 'audio', src: url })
  },
  youtube: {
    label: 'YouTube',
    Icon: FaYoutube,
    insert: (editor, payload) => editor.chain().focus().setYoutubeVideo(payload).run(),
    // Static thumbnail by video id — no oEmbed/API call; img-src already allows https.
    preview: (url) => {
      const id = parseYoutubeVideoId(url)
      return id
        ? { kind: 'img', src: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, badge: true }
        : null
    }
  },
  vimeo: {
    label: 'Vimeo',
    Icon: FaVimeo,
    insert: (editor, payload) => editor.chain().focus().setVimeo(payload).run(),
    unfurl: true
  },
  soundcloud: {
    label: 'SoundCloud',
    Icon: FaSoundcloud,
    insert: (editor, payload) => editor.chain().focus().setSoundCloud(payload).run(),
    unfurl: true
  },
  spotify: {
    label: 'Spotify',
    Icon: FaSpotify,
    insert: (editor, payload) => editor.chain().focus().setSpotify(payload).run(),
    unfurl: true
  },
  loom: {
    label: 'Loom',
    Icon: FiFilm,
    insert: (editor, payload) => editor.chain().focus().setLoom(payload).run(),
    unfurl: true
  },
  x: {
    label: 'X',
    Icon: FaXTwitter,
    insert: (editor, payload) => editor.chain().focus().setX(payload).run()
  }
}
