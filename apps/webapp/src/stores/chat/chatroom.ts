import type { HeadingBreadcrumbItem } from '@components/chatroom/utils/buildHeadingPath'
import type { Editor } from '@tiptap/core'
import type { ChatPaneMode, CommentMessageMemory } from '@types'
import { immer } from 'zustand/middleware/immer'

export type ChatJumpRequest = {
  messageId: string
  nonce: number
}

export type TChatRoom = {
  headingPath: HeadingBreadcrumbItem[]
  headingId?: string
  /**
   * The channel row of `headingId` in this document. Undefined while it resolves,
   * null when the heading has no row yet. Database reads and writes use this, never `headingId`.
   */
  channelId?: string | null
  documentId?: string
  /** Read only on mobile. Desktop layout & sizing live in `useDesktopPadGeometry`. */
  paneMode: ChatPaneMode
  fetchMsgsFromId?: string
  /** In-place same-room message jump request consumed by `ChatroomContext` without remounting. */
  jumpRequest?: ChatJumpRequest
  editorInstance?: Editor
  /** Only the composer of `headingId` takes it, and only if focus stayed on `focusOrigin`. */
  composerFocusRequest?: { headingId: string; focusOrigin: Element | null }
}

export type CommitChatRoomOpenPatch = {
  headingId: string
  documentId: string
  fetchMsgsFromId?: string
  jumpRequest?: ChatJumpRequest
  composerFocusRequest?: { headingId: string; focusOrigin: Element | null }
  commentMemory?: Omit<CommentMessageMemory, 'channel_id'>
}

export type CommitChatRoomCloseOptions = {
  clearMemories?: boolean
}

export function createEmptyChatRoom(): TChatRoom {
  return {
    headingId: undefined,
    documentId: undefined,
    headingPath: [],
    paneMode: 'closed',
    fetchMsgsFromId: undefined,
    jumpRequest: undefined,
    editorInstance: undefined,
    composerFocusRequest: undefined
  }
}

interface IChatroomStore {
  chatRoom: TChatRoom
  setChatRoom: (headingId: string, documentId: string, fetchMsgsFromId?: string) => void
  destroyChatRoom: () => void
  setPaneMode: (mode: ChatPaneMode) => void
  setOrUpdateChatRoom: <K extends keyof TChatRoom>(key: K, value: TChatRoom[K]) => void
}

const chatRoom = immer<IChatroomStore>((set, get) => ({
  chatRoom: createEmptyChatRoom(),

  setChatRoom: (headingId, documentId, fetchMsgsFromId) => {
    set((state) => {
      if (state.chatRoom.headingId !== headingId) {
        state.chatRoom.channelId = undefined
        state.chatRoom.jumpRequest = undefined
      }
      state.chatRoom.headingId = headingId
      state.chatRoom.documentId = documentId
      state.chatRoom.headingPath = []
      state.chatRoom.fetchMsgsFromId = fetchMsgsFromId
    })
  },

  // A plain object, not a recipe: immer's Draft type rejects a TipTap Editor.
  setOrUpdateChatRoom: (key, value) => {
    set({ chatRoom: { ...get().chatRoom, [key]: value } })
  },

  setPaneMode: (mode) => {
    set((state) => {
      state.chatRoom.paneMode = mode
    })
  },

  destroyChatRoom: () => {
    set({ chatRoom: createEmptyChatRoom() })
  }
}))

export default chatRoom
