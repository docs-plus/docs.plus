import type { TMsgRow } from '@types'
import { immer } from 'zustand/middleware/immer'

export type EmojiPickerPosition = {
  top: number
  left: number
}

export type EmojiPickerEventType = 'reactToMessage' | 'insertEmojiToEditor'

type EmojiPickerState = {
  isOpen: boolean
  position: EmojiPickerPosition
  selectedMessage: TMsgRow | null
  eventType: EmojiPickerEventType | null
  /** Target chat window ID for `insertEmojiToEditor` so multi-window picks never cross-post. */
  targetWindowId: string | null
}

interface IEmojiPickerStore {
  emojiPicker: EmojiPickerState
  openEmojiPicker: (
    position: EmojiPickerPosition,
    eventType: EmojiPickerEventType,
    message?: TMsgRow,
    targetWindowId?: string | null
  ) => void
  closeEmojiPicker: () => void
}

const emojiPickerStore = immer<IEmojiPickerStore>((set, _get) => ({
  emojiPicker: {
    isOpen: false,
    position: { top: 0, left: 0 },
    selectedMessage: null,
    eventType: null,
    targetWindowId: null
  },

  openEmojiPicker: (position, eventType, message, targetWindowId = null) => {
    set((state) => {
      state.emojiPicker = {
        isOpen: true,
        position,
        eventType,
        selectedMessage: message ?? null,
        targetWindowId
      }
    })
  },

  closeEmojiPicker: () => {
    set((state) => {
      state.emojiPicker = {
        isOpen: false,
        position: { top: 0, left: 0 },
        selectedMessage: null,
        eventType: null,
        targetWindowId: null
      }
    })
  }
}))

export default emojiPickerStore
