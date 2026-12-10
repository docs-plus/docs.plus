import type { EffectiveDesktopChatLayout } from '@services/desktopPadGeometry'

import { maxOpenFloatsForViewport } from '../stores/chat/chatWindowsMachine'

export const FLOAT_CARD_DEFAULT_WIDTH = 328
export const FLOAT_CARD_WIDE_WIDTH = 360
export const SHADED_BAR_WIDTH_FINE = 200
export const SHADED_BAR_WIDTH_COARSE = 212
export const HUB_OVERFLOW_WIDTH_FINE = 60
export const HUB_OVERFLOW_WIDTH_COARSE = 68
export const HUB_LAUNCHER_WIDTH_FINE = 40
export const HUB_LAUNCHER_WIDTH_COARSE = 44
export const TRAY_GAP_PX = 8
export const TRAY_EDGE_PADDING_PX = 16

export type FloatingTrayPointer = 'fine' | 'coarse'

export type FloatingTraySlotInput = {
  editorW: number
  tocW: number
  tocIsRail: boolean
  dockedLayout: EffectiveDesktopChatLayout
  cardW?: number
  shadedCount: number
  openCount: number
  pointer?: FloatingTrayPointer
}

export type FloatingTraySlotSolution = {
  showFloating: boolean
  maxOpen: number
  maxInlineShaded: number
  overflowCount: number
  showOverflowHub: boolean
  showLauncherHub: boolean
  availW: number
}

/**
 * Monotonic, zero-bounce slot solver for the exclusive bottom-anchored Floating Tray.
 * Reserves `HUB_OVERFLOW_W` unconditionally whenever any room is shaded so opening or
 * shading across 872px–1600px never oscillates the visible bar count.
 */
export function solveFloatingTraySlots(input: FloatingTraySlotInput): FloatingTraySlotSolution {
  const {
    editorW,
    tocW,
    tocIsRail,
    dockedLayout,
    cardW = FLOAT_CARD_DEFAULT_WIDTH,
    shadedCount,
    openCount,
    pointer = 'fine'
  } = input

  // Exclusive mode: hide Floating Tray whenever Right, Bottom, or Full Chat is active.
  if (dockedLayout !== 'closed') {
    return {
      showFloating: false,
      maxOpen: 0,
      maxInlineShaded: 0,
      overflowCount: 0,
      showOverflowHub: false,
      showLauncherHub: false,
      availW: 0
    }
  }

  const stageW = tocIsRail ? editorW : Math.max(0, editorW - tocW)
  const availW = Math.max(0, stageW - TRAY_EDGE_PADDING_PX * 2)
  const maxOpen = maxOpenFloatsForViewport(editorW)

  const safeOpen = Math.min(Math.max(0, openCount), maxOpen)
  const safeShaded = Math.max(0, shadedCount)

  const shadedBarW = pointer === 'coarse' ? SHADED_BAR_WIDTH_COARSE : SHADED_BAR_WIDTH_FINE
  const overflowHubW = pointer === 'coarse' ? HUB_OVERFLOW_WIDTH_COARSE : HUB_OVERFLOW_WIDTH_FINE
  const launcherHubW = pointer === 'coarse' ? HUB_LAUNCHER_WIDTH_COARSE : HUB_LAUNCHER_WIDTH_FINE

  // Reserve hub space unconditionally so inline shaded count is strictly monotonic:
  // when any room is shaded, reserve overflow hub width; otherwise reserve launcher pill width.
  const reservedHubW = safeShaded > 0 ? overflowHubW : launcherHubW
  const openCardsW = safeOpen > 0 ? safeOpen * cardW + (safeOpen - 1) * TRAY_GAP_PX : 0
  const gapAfterOpen = safeOpen > 0 ? TRAY_GAP_PX : 0
  const remainingForShaded = Math.max(0, availW - openCardsW - gapAfterOpen - reservedHubW)

  // Each inline shaded bar consumes `shadedBarW + TRAY_GAP_PX` (gap between bar and hub/neighbor).
  const maxInlineShaded = Math.max(0, Math.floor(remainingForShaded / (shadedBarW + TRAY_GAP_PX)))
  const visibleShaded = Math.min(safeShaded, maxInlineShaded)
  const overflowCount = Math.max(0, safeShaded - visibleShaded)
  const showOverflowHub = overflowCount > 0
  const showLauncherHub = !showOverflowHub && (safeOpen > 0 || safeShaded > 0)

  return {
    showFloating: true,
    maxOpen,
    maxInlineShaded,
    overflowCount,
    showOverflowHub,
    showLauncherHub,
    availW
  }
}
