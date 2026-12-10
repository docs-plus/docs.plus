import { createContext, type ReactNode, useContext, useMemo } from 'react'

export type TocDensity = 'desktop' | 'mobile'

export interface TocSurfaceState {
  density: TocDensity
  isDesktop: boolean
  /** True only on desktop when Full Chat Mode transforms Wide TOC into the channel sidebar. */
  isFullChat: boolean
  /** True on mobile or when the pad is locked/offline, preventing section drag reordering. */
  dragLocked: boolean
  /** Currently dragged heading id, or null when idle. */
  activeDragId: string | null
  /** Descendant heading ids collapsed under the dragged heading (identity-stable during pointermove). */
  collapsedDragIds: ReadonlySet<string>
  /** Heading or workspace id whose desktop context menu is currently open. */
  activeContextMenuId: string | null
  onToggle: (id: string) => void
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set()
const NOOP_TOGGLE = () => {}

/**
 * Fallback for standalone mobile mounts outside `TocMobile` (specifically `TocHeader` in `TocModal`).
 */
const DEFAULT_TOC_SURFACE: TocSurfaceState = {
  density: 'mobile',
  isDesktop: false,
  isFullChat: false,
  dragLocked: true,
  activeDragId: null,
  collapsedDragIds: EMPTY_ID_SET,
  activeContextMenuId: null,
  onToggle: NOOP_TOGGLE
}

const TocSurfaceContext = createContext<TocSurfaceState>(DEFAULT_TOC_SURFACE)

interface TocSurfaceProviderProps {
  density: TocDensity
  isFullChat?: boolean
  dragLocked?: boolean
  activeDragId?: string | null
  collapsedDragIds?: ReadonlySet<string>
  activeContextMenuId?: string | null
  onToggle: (id: string) => void
  children: ReactNode
}

/**
 * Single mode, density, and drag-state seam for the TOC tree (`TocHeader`, `TocItemDesktop`,
 * `TocItemBody`, `TocRow`, `TocRowTrail`, `TocContextMenu`). Memoizes its value so pointermove
 * drag updates never re-render memoized TOC rows.
 */
export function TocSurfaceProvider({
  density,
  isFullChat = false,
  dragLocked = true,
  activeDragId = null,
  collapsedDragIds = EMPTY_ID_SET,
  activeContextMenuId = null,
  onToggle,
  children
}: TocSurfaceProviderProps) {
  const isDesktop = density === 'desktop'
  const normalizedFullChat = isDesktop && isFullChat
  const normalizedDragLocked = !isDesktop || dragLocked
  const normalizedActiveDragId = isDesktop ? activeDragId : null
  const normalizedCollapsedDragIds = isDesktop ? collapsedDragIds : EMPTY_ID_SET
  const normalizedContextMenuId = isDesktop ? activeContextMenuId : null

  const value = useMemo<TocSurfaceState>(
    () => ({
      density,
      isDesktop,
      isFullChat: normalizedFullChat,
      dragLocked: normalizedDragLocked,
      activeDragId: normalizedActiveDragId,
      collapsedDragIds: normalizedCollapsedDragIds,
      activeContextMenuId: normalizedContextMenuId,
      onToggle
    }),
    [
      density,
      isDesktop,
      normalizedFullChat,
      normalizedDragLocked,
      normalizedActiveDragId,
      normalizedCollapsedDragIds,
      normalizedContextMenuId,
      onToggle
    ]
  )

  return <TocSurfaceContext.Provider value={value}>{children}</TocSurfaceContext.Provider>
}

export function useTocSurface(): TocSurfaceState {
  return useContext(TocSurfaceContext)
}
