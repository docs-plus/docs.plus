import type { GalleryMenuProps } from '@components/chatroom/components/ChatMediaGallery/GalleryOverflowMenu'
import type { DocumentRowMenuProps } from '@components/settings/components/DocumentRowMenu'
import type { Editor } from '@tiptap/core'
import { create } from 'zustand'
import { subscribeWithSelector } from 'zustand/middleware'

/**
 * Animation breather between `closeSheet` and the run queued by
 * `closeSheetThen` (and so by `switchSheet`). Matches react-modal-sheet's default exit
 * transition; bumping it would let the user briefly see no sheet.
 */
const SHEET_TRANSITION_DELAY_MS = 250

export interface SheetDataMap {
  notifications: Record<string, never>
  filters: Record<string, never>
  bookmarks: Record<string, never>
  /** Phone list of document actions, opened from the pad title. */
  documentActions: Record<string, never>
  documentSettings: Record<string, never>
  /** Mobile Share sheet with in-sheet drill-ins (zero nested floating dropdowns). */
  share: Record<string, never>
  /**
   * Mobile hyperlink preview sheet payload. `editor` and `nodePos` let the sheet
   * actions edit or unset the link, and let Back reopen the preview. A link outside
   * the pad (a chat message) has no `nodePos`, so the sheet offers no Edit or Remove.
   */
  linkPreview: { href: string; isAllowedUri?: (uri: string) => boolean } & (
    | { editor: Editor; nodePos: number; link?: HTMLAnchorElement }
    | { editor: Editor | null; nodePos?: undefined; link?: undefined }
  )
  linkEditor: {
    mode: 'create' | 'edit'
    /** Threaded from the extension adapter; mirrors the `linkPreview` payload. No global editor reads. */
    editor: Editor
    initialHref: string
    /** Edit mode: seed the link-text input with the anchor's current text. */
    initialText?: string
    /** `text` is set when a suggestion was picked or text was manually edited; undefined = URL-only. */
    onSubmit: (result: { href: string; text?: string }) => boolean | void
    validate?: (url: string) => boolean
    onBack?: () => void
    /** Edit mode only; `false` means the link could not be removed. */
    onRemove?: () => boolean
  }
  /**
   * Mobile media-controls sheet. `mediaToolbar` returns null on mobile and
   * opens this with a stable `keyId` so collab edits cannot stale the node.
   * Position resolves at apply via `findMediaNodePosByKeyId`. No global reads.
   */
  mediaControls: {
    editor: Editor
    keyId: string
    nodeType: string
  }
  /** Mobile media-insert sheet, opened from the Insert sheet or the slash menu. */
  mediaInsert: {
    editor: Editor
  }
  /** Phone slash menu. Items and the highlight live in the slash session, not here. */
  slashMenu: {
    editor: Editor
  }
  /** Phone Block style list, opened from the keyboard bar. */
  blockStyle: {
    editor: Editor
  }
  /** Phone Insert list: Media, Table, Divider, Diagram. */
  insert: {
    editor: Editor
  }
  /** Phone Command jump, opened from the TOC drawer. */
  commandJump: Record<string, never>
  /** Mobile history compare picker. A is chosen here; B stays the viewed version. */
  historyCompare: Record<string, never>
  /** Mobile reaction picker. Selection reads `emojiPicker` in the chat store. */
  messageReaction: Record<string, never>
  /** Phone sign-in. Desktop still uses GlobalDialog. */
  signIn: {
    returnTo?: string
  }
  /**
   * Phone ⋮ of a Settings → Documents row. `mountPoint` is the Settings panel, so the
   * modal's outside-press dismiss and focus trap treat the sheet as inside.
   */
  documentRowMenu: DocumentRowMenuProps & { mountPoint?: HTMLElement }
  /** Phone ⋯ of the chat media gallery. `mountPoint` is the gallery panel, for the same reason. */
  galleryMenu: GalleryMenuProps & { mountPoint?: HTMLElement }
}

export type SheetData = SheetDataMap[keyof SheetDataMap]
export type SheetType = keyof SheetDataMap | null

interface SheetStore {
  activeSheet: SheetType
  sheetData: SheetData

  openSheet: <K extends keyof SheetDataMap>(sheet: K, data?: SheetDataMap[K]) => void
  closeSheet: () => void
  /** Closes the sheet, then runs `run` once its exit has ended. */
  closeSheetThen: (run: () => void) => void
  switchSheet: <K extends keyof SheetDataMap>(sheet: K, data?: SheetDataMap[K]) => void
}

// Visibility and the queued follow-up are mechanism for closeSheetThen alone.
// They live here, not in the store, so no caller can read or write them.
let isSheetVisible = false
let queuedRun: (() => void) | null = null

export const useSheetStore = create<SheetStore>()(
  subscribeWithSelector((set, get) => ({
    activeSheet: null,
    sheetData: {} as SheetData,

    openSheet: (sheet, data) =>
      set({
        activeSheet: sheet,
        sheetData: (data ?? {}) as SheetData
      }),

    closeSheet: () =>
      set({
        activeSheet: null,
        sheetData: {} as SheetData
      }),

    closeSheetThen: (run) => {
      get().closeSheet()
      if (isSheetVisible) queuedRun = run
      else run()
    },

    switchSheet: (sheet, data) => get().closeSheetThen(() => get().openSheet(sheet, data))
  }))
)

/** react-modal-sheet lifecycle seam: spread onto the Sheet. No other caller. */
export const sheetTransitionHandlers = {
  onOpenStart: () => {
    isSheetVisible = true
  },
  onCloseEnd: () => {
    isSheetVisible = false
    const run = queuedRun
    if (!run) return
    queuedRun = null
    // Let the DOM clean up before re-mounting a new sheet.
    setTimeout(run, SHEET_TRANSITION_DELAY_MS)
  }
}
