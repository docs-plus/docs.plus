import { create } from 'zustand'

interface FocusedHeadingStore {
  focusedHeadingId: string | null
  isScrollLocked: boolean
  setFocusedHeadingId: (id: string | null) => void
  /** Locks scroll spy while a programmatic scroll lands. Released by `padHeadingNavigation`. */
  setFocusedHeadingWithLock: (id: string | null) => void
  releaseScrollLock: () => void
}

export const useFocusedHeadingStore = create<FocusedHeadingStore>((set) => ({
  focusedHeadingId: null,
  isScrollLocked: false,
  setFocusedHeadingId: (id) => set({ focusedHeadingId: id }),
  setFocusedHeadingWithLock: (id) => set({ focusedHeadingId: id, isScrollLocked: true }),
  releaseScrollLock: () => set({ isScrollLocked: false })
}))
