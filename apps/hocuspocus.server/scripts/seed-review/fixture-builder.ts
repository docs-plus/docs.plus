/** Pure in-process fixture facade for `make seed-local` (zero DB, Redis, fs, or env access). */

export { buildChatFixture } from './chat-fixture'
export {
  allocateChannelIds,
  ANONYMOUS_USER_ID,
  ARCH_RENAMED_TITLE_V7,
  CLIENT_IDS,
  COMPANION_TITLE,
  FINAL_TITLE,
  HEADING_CHANNEL_SPECS,
  HEADING_IDS,
  INITIAL_TITLE,
  MEDIA_COMMENT_CAPTION_V8,
  SECTION_TITLES,
  TEXT_COMMENT_QUOTE
} from './constants'
export { buildDocumentFixture } from './doc-fixture'
export { buildWorkspaceSetup } from './workspace-fixture'
