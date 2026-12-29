import { canDesktopEditorBeEditable, exitFullReadMode } from '@services/desktopReadingMode'
import { headingChat } from '@services/headingChat'
import { useSheetStore, useStore } from '@stores'
import type { Editor } from '@tiptap/core'
import { getCallerUserId, resolveGeneralAccess } from '@utils/documentAccessPolicy'
import { dismissSoftKeyboard } from '@utils/releasePadEditMode'
import { PAD_MAIN_ID } from '@utils/resolveDesktopPadGeometry'
import { useEffect, useRef } from 'react'

export type PadSurfaceId =
  | 'commandJump'
  | 'insertMedia'
  | 'filter'
  | 'bookmarks'
  | 'documentSettings'
  | 'share'
  | 'presentQr'

export interface PadSurfacePayloadMap {
  commandJump: undefined
  insertMedia: { editor?: Editor | null } | undefined
  filter: undefined
  bookmarks: undefined
  documentSettings: undefined
  share: undefined
  presentQr: { returnEl?: HTMLElement | null } | undefined
}

export type PadSurfacePayload<K extends PadSurfaceId> = PadSurfacePayloadMap[K]
export type PadSurfaceHostHandler<K extends PadSurfaceId> = (payload?: PadSurfacePayload<K>) => void

export interface PadSurfaceOpenerDeps {
  dismissKeyboard?: (editor: Editor) => void
  exitFullRead?: (options?: { announce?: boolean }) => boolean
  revealDocument?: (afterReveal: () => void) => void
}

export interface PadSurfaceOpener {
  canOpen: (surface: PadSurfaceId) => boolean
  open: <K extends PadSurfaceId>(surface: K, payload?: PadSurfacePayload<K>) => boolean
  registerHost: <K extends PadSurfaceId>(
    surface: K,
    handler: PadSurfaceHostHandler<K>
  ) => () => void
  resetHosts: () => void
}

const PAD_SURFACE_IDS: readonly PadSurfaceId[] = [
  'commandJump',
  'insertMedia',
  'filter',
  'bookmarks',
  'documentSettings',
  'share',
  'presentQr'
]

const isPublicDocument = (): boolean =>
  resolveGeneralAccess(useStore.getState().settings.metadata) !== 'invite'

const isMobileViewport = (): boolean => Boolean(useStore.getState().settings.editor.isMobile)

/**
 * Deep module owning pad surface availability, mobile/desktop dispatch, prerequisite
 * transitions (exiting Read full screen, stepping down Full Chat Mode), and host
 * registration for pad popovers, sheets, and Present QR.
 *
 * Zero JSX and zero Floating UI so `CommandJump`, `documentActions`, and slash items
 * never pull toolbar or header bundles.
 */
export function createPadSurfaceOpener(deps: PadSurfaceOpenerDeps = {}): PadSurfaceOpener {
  const hosts: { [K in PadSurfaceId]?: PadSurfaceHostHandler<K> } = {}
  const dismissKeyboard = deps.dismissKeyboard ?? dismissSoftKeyboard
  const exitFullRead = deps.exitFullRead ?? exitFullReadMode
  const revealDocument =
    deps.revealDocument ??
    ((afterReveal: () => void) => {
      headingChat.setLayout('reveal-document', { afterReveal })
    })

  const registerHost: PadSurfaceOpener['registerHost'] = (surface, handler) => {
    Object.assign(hosts, { [surface]: handler })
    return () => {
      // Identity-checked cleanup so React StrictMode / HMR double-mount never wipes the live host.
      if (hosts[surface] === handler) {
        delete hosts[surface]
      }
    }
  }

  const canOpen: PadSurfaceOpener['canOpen'] = (surface) => {
    if (surface === 'presentQr') {
      return isPublicDocument() && Boolean(hosts.presentQr)
    }
    if (surface === 'insertMedia' && !canDesktopEditorBeEditable()) {
      return false
    }
    if (isMobileViewport()) {
      return surface === 'bookmarks' ? Boolean(getCallerUserId()) : true
    }
    if (surface === 'filter' && useStore.getState().settings.fullRead) {
      return false
    }
    return Boolean(hosts[surface])
  }

  const open: PadSurfaceOpener['open'] = (surface, payload) => {
    // Command jump opens over Read full screen and Full Chat Mode without stepping either down.
    if (surface === 'commandJump') {
      if (isMobileViewport()) {
        const sheetState = useSheetStore.getState()
        if (sheetState.activeSheet !== null) {
          sheetState.switchSheet('commandJump')
        } else {
          sheetState.openSheet('commandJump')
        }
        return true
      }
      const host = hosts.commandJump
      if (!host) return false
      host(undefined)
      return true
    }

    // Present QR stays atop Read full screen (never exits fullRead) and defaults
    // missing return-focus targets to `#pad-main` while `PadTitle` is hidden.
    if (surface === 'presentQr') {
      if (!canOpen('presentQr')) return false
      const returnEl =
        (payload && 'returnEl' in payload ? payload.returnEl : undefined) ??
        (useStore.getState().settings.fullRead && typeof document !== 'undefined'
          ? document.getElementById(PAD_MAIN_ID)
          : null)
      const host = hosts.presentQr
      if (!host) return false
      host({ returnEl })
      return true
    }

    const sheetState = useSheetStore.getState()
    if (
      isMobileViewport() ||
      (surface === 'share' && sheetState.activeSheet === 'documentSettings')
    ) {
      if (surface === 'insertMedia') {
        if (!canDesktopEditorBeEditable()) return false
        const editor =
          (payload && 'editor' in payload ? payload.editor : undefined) ??
          useStore.getState().settings.editor.instance
        if (!editor || editor.isDestroyed) return false
        dismissKeyboard(editor)
        sheetState.switchSheet('mediaInsert', { editor })
        return true
      }

      if (surface === 'bookmarks' && !getCallerUserId()) return false

      const sheetName =
        surface === 'filter'
          ? 'filters'
          : surface === 'bookmarks'
            ? 'bookmarks'
            : surface === 'documentSettings'
              ? 'documentSettings'
              : 'share'

      if (sheetState.activeSheet !== null) {
        sheetState.switchSheet(sheetName)
      } else {
        sheetState.openSheet(sheetName)
      }
      return true
    }

    if (!canOpen(surface)) return false

    if (useStore.getState().settings.fullRead) {
      exitFullRead({ announce: false })
    }

    revealDocument(() => {
      if (surface === 'insertMedia' && !canDesktopEditorBeEditable()) return
      hosts[surface]?.(payload)
    })
    return true
  }

  return {
    canOpen,
    open,
    registerHost,
    resetHosts: () => {
      for (const surface of PAD_SURFACE_IDS) {
        delete hosts[surface]
      }
    }
  }
}

export const padSurfaceOpener: PadSurfaceOpener = createPadSurfaceOpener()

export const canOpenPadSurface = (surface: PadSurfaceId): boolean =>
  padSurfaceOpener.canOpen(surface)

export const openPadSurface = <K extends PadSurfaceId>(
  surface: K,
  payload?: PadSurfacePayload<K>
): boolean => padSurfaceOpener.open(surface, payload)

export const registerPadSurfaceHost = <K extends PadSurfaceId>(
  surface: K,
  handler: PadSurfaceHostHandler<K>
): (() => void) => padSurfaceOpener.registerHost(surface, handler)

/**
 * Registers a controlled desktop surface host (e.g. `ShareSplitButton`, `DesktopPresentQrHost`)
 * for the lifetime of the component. Stores `handler` in a ref so inline callbacks never churn
 * registry membership across re-renders.
 */
export function usePadSurfaceHost<K extends PadSurfaceId>(
  surface: K,
  handler: PadSurfaceHostHandler<K>
): void {
  const handlerRef = useRef(handler)
  handlerRef.current = handler

  useEffect(() => {
    const wrapped: PadSurfaceHostHandler<K> = (payload) => handlerRef.current(payload)
    return registerPadSurfaceHost(surface, wrapped)
  }, [surface])
}
