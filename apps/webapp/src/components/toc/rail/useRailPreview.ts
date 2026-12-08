import { headingChat } from '@services/headingChat'
import { tabbablesIn } from '@utils/tabbables'
import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useMemo,
  useRef
} from 'react'

import { isFocusVisible, usePassiveHoverOverlay } from '../hooks/usePassiveHoverOverlay'
import { inBox, inPreviewCorridor, type Point } from './previewCorridor'

/** Dwell on one tick before its card opens. Reduced motion keeps it: it is input, not motion. */
const PREVIEW_OPEN_MS = 80
/** Grace after the pointer leaves the tick, the corridor and the card. */
const PREVIEW_CLOSE_MS = 120

type RailPointerSample =
  | { kind: 'rail'; x: number; y: number; tickId: string | null }
  | { kind: 'off'; x: number; y: number }
  | { kind: 'gone' }

function focusNextAfter(from: HTMLElement, skip: HTMLElement | null): boolean {
  const next = tabbablesIn(document).find(
    (el) =>
      from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && !skip?.contains(el)
  )
  if (!next) return false
  next.focus()
  return true
}

/**
 * Who owns the section preview: pointer (dwell, corridor, grace) or keyboard focus.
 * Delegates dwell/grace timers, suppression, `overlayRegistry` passive registration, and
 * document Escape/outside dismissal to `usePassiveHoverOverlay`.
 */
export function useRailPreview(navRef: RefObject<HTMLElement | null>) {
  const cardRef = useRef<HTMLElement | null>(null)
  const actionRef = useRef<HTMLButtonElement | null>(null)
  const fromRef = useRef<Point | null>(null)
  const lastPointRef = useRef<Point | null>(null)

  const outsideExemptRefs = useMemo(() => [navRef, cardRef], [navRef])

  const { active, controller } = usePassiveHoverOverlay<string>({
    openDelayMs: PREVIEW_OPEN_MS,
    closeDelayMs: PREVIEW_CLOSE_MS,
    outsideExemptRefs,
    onClose: () => {
      fromRef.current = null
    }
  })

  const api = useMemo(() => {
    const trigger = (id: string) =>
      navRef.current?.querySelector<HTMLElement>(`[data-toc-id="${CSS.escape(id)}"]`) ?? null

    const pointer = (sample: RailPointerSample) => {
      const point = sample.kind === 'gone' ? null : { x: sample.x, y: sample.y }
      lastPointRef.current = point

      if (sample.kind === 'rail' && sample.tickId) {
        const id = sample.tickId
        controller.hoverTarget(id, () => id, {
          onOpen: () => {
            fromRef.current = lastPointRef.current
          },
          onRefresh: () => {
            fromRef.current = point
          }
        })
        return
      }

      // Empty rail is not a departure toward the card.
      if (sample.kind === 'rail') {
        fromRef.current = null
        controller.hoverAway({ held: false })
        return
      }

      const card = cardRef.current?.getBoundingClientRect()
      const from = fromRef.current
      const held =
        controller.getOpen() != null &&
        point != null &&
        card != null &&
        card.width > 0 &&
        (from ? inPreviewCorridor(point, from, card) : inBox(point, card))

      controller.hoverAway({ held })
    }

    return {
      pointer,

      /** True while pointer work must run: a dwell, a card, or keyboard ownership. */
      isBusy: controller.isBusy,

      /** Drops a card whose heading or anchor is gone, with no suppression. */
      drop: controller.drop,

      tickFocus: (event: FocusEvent<HTMLElement>, id: string) => {
        // Mouse-click focus does not bypass the dwell or pin the card.
        if (!isFocusVisible(event.currentTarget)) return
        if (controller.focusOpen(id, id)) {
          fromRef.current = null
        }
      },

      tickBlur: (event: FocusEvent<HTMLElement>, id: string) => {
        if (cardRef.current?.contains(event.relatedTarget as Node | null)) return
        controller.releaseFocus(id)
      },

      tickKeyDown: (event: KeyboardEvent<HTMLElement>, id: string) => {
        if (controller.getOpen()?.key !== id) return
        if (event.key === 'Escape') {
          event.stopPropagation()
          controller.dismiss({ suppressFocus: true })
          return
        }
        if (event.key === 'Tab' && !event.shiftKey && actionRef.current) {
          event.preventDefault()
          actionRef.current.focus()
        }
      },

      cardFocus: () => {
        controller.claimKeyboard()
      },

      cardBlur: (event: FocusEvent<HTMLElement>) => {
        const next = event.relatedTarget as HTMLElement | null
        if (cardRef.current?.contains(next)) return
        const openId = controller.getOpen()?.key
        if (openId && next && next === trigger(openId)) return
        controller.releaseFocus()
      },

      cardKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        const id = controller.getOpen()?.key
        if (!id) return
        if (event.key === 'Escape') {
          event.stopPropagation()
          event.preventDefault()
          controller.dismiss({ suppressFocus: true })
          const back = trigger(id) ?? document.querySelector<HTMLElement>('[data-toc-rail-reopen]')
          back?.focus({ preventScroll: true })
          return
        }
        if (event.key !== 'Tab') return
        const tick = trigger(id)
        if (!tick) return
        if (event.shiftKey) {
          event.preventDefault()
          tick.focus({ preventScroll: true })
          return
        }
        if (focusNextAfter(tick, cardRef.current)) event.preventDefault()
      },

      // The composer takes focus next, so focus must not go back to the tick.
      openChat: (event: MouseEvent<HTMLElement>) => {
        event.preventDefault()
        event.stopPropagation()
        const id = controller.getOpen()?.key
        if (!id) return
        controller.dismiss({ suppressFocus: false })
        headingChat.open({ kind: 'heading', headingId: id, toggle: true, focusComposer: true })
      }
    }
  }, [controller, navRef])

  return { openId: active?.key ?? null, api, cardRef, actionRef }
}

export type RailPreviewApi = ReturnType<typeof useRailPreview>['api']
