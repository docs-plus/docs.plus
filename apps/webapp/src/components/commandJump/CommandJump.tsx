import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import { Modal, ModalContent, ModalHeading } from '@components/ui/Dialog'
import { padOverlays } from '@services/padOverlays'
import { usePadSurfaceHost } from '@services/padSurfaceOpener'
import { isEditableShortcutTarget, matchesShortcut, SHORTCUTS } from '@utils/shortcuts'
import dynamic from 'next/dynamic'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { CommandJumpSurface } from './buildPlaceRows'

function CommandJumpLoadingSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-2 p-3">
      <div className="skeleton rounded-field h-9 w-full" />
      <div className="skeleton rounded-field h-7 w-4/5" />
      <div className="skeleton rounded-field h-7 w-3/5" />
    </div>
  )
}

// Loaded lazily on first open so Home `/` and initial `/[...slugs]` never pull
// panel search, document actions, TOC data, or lodash/debounce before needed.
const CommandJumpPanel = dynamic(
  () => import('./CommandJumpPanel').then((mod) => mod.CommandJumpPanel),
  {
    ssr: false,
    loading: (props) => <ChunkLoadFallback {...props} skeleton={<CommandJumpLoadingSkeleton />} />
  }
)

// Runs a pick once the dialog has unmounted and the focus manager has handed focus back,
// so Find, Filter, and Settings keep the focus they take.
function RunPickOnUnmount({ pickRef }: { pickRef: React.RefObject<(() => void) | null> }) {
  useEffect(
    () => () => {
      const run = pickRef.current
      pickRef.current = null
      if (run) window.setTimeout(run, 0)
    },
    [pickRef]
  )
  return null
}

/**
 * Command jump (#254):
 * - `Mod+Shift+K` opens or toggles everywhere (capture phase).
 * - Context-smart `Mod+K` (bubble phase) opens when focus is NOT in an editable surface
 *   and no ProseMirror editor (`extension-hyperlink`) already handled `Mod-k`.
 */
export function CommandJump({ surface }: { surface: CommandJumpSurface }) {
  const [open, setOpen] = useState(false)
  const pickRef = useRef<(() => void) | null>(null)

  usePadSurfaceHost('commandJump', () => {
    if (open) {
      setOpen(false)
      return
    }
    if (!padOverlays.canRun('command-jump')) return
    setOpen(true)
  })

  useEffect(() => {
    const onCaptureKeyDown = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, SHORTCUTS.commandJump)) return
      if (open) {
        event.preventDefault()
        setOpen(false)
        return
      }
      if (!padOverlays.canRun('command-jump')) return
      event.preventDefault()
      if (!event.repeat) setOpen(true)
    }

    // Bubble phase: ProseMirror's `Mod-k` hyperlink handler runs first and sets
    // `defaultPrevented`, and `isEditableShortcutTarget` blocks inputs/contenteditable.
    const onBubbleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      if (!matchesShortcut(event, SHORTCUTS.link)) return
      if (open) {
        event.preventDefault()
        setOpen(false)
        return
      }
      if (isEditableShortcutTarget(event.target, { includeAriaWidgets: true })) return
      if (!padOverlays.canRun('command-jump')) return
      event.preventDefault()
      setOpen(true)
    }

    window.addEventListener('keydown', onCaptureKeyDown, true)
    window.addEventListener('keydown', onBubbleKeyDown, false)
    return () => {
      window.removeEventListener('keydown', onCaptureKeyDown, true)
      window.removeEventListener('keydown', onBubbleKeyDown, false)
    }
  }, [open])

  const onPick = useCallback((run: () => void) => {
    pickRef.current = run
    setOpen(false)
  }, [])

  return (
    <Modal open={open} onOpenChange={setOpen}>
      <ModalContent
        size="lg"
        align="top"
        className="max-h-[min(32rem,80vh)] sm:mt-[12vh]"
        data-testid="command-jump">
        <ModalHeading className="sr-only">Command jump</ModalHeading>
        <CommandJumpPanel surface={surface} onPick={onPick} />
        <RunPickOnUnmount pickRef={pickRef} />
      </ModalContent>
    </Modal>
  )
}

export default CommandJump
