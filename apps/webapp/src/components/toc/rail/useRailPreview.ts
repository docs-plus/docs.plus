import { headingChat } from '@services/headingChat'
import { tabbablesIn } from '@utils/tabbables'
import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useEffect,
  useRef,
  useState
} from 'react'

import {
  isFocusVisible,
  useDwellTimer,
  usePassiveHoverOverlay
} from '../hooks/usePassiveHoverOverlay'
import { escapeAttrValue } from '../tocDom'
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
  next?.focus()
  return Boolean(next)
}

/**
 * Who owns the section preview: pointer (dwell, corridor, grace) or keyboard focus.
 * Shares `overlayRegistry` passive registration, Escape dismissal, and dwell timing via
 * `usePassiveHoverOverlay`; keeps corridor geometry, grace, and outside-press locally.
 */
export function useRailPreview(navRef: RefObject<HTMLElement | null>) {
  const [openId, setOpenIdState] = useState<string | null>(null)
  const cardRef = useRef<HTMLElement | null>(null)
  const dwell = useDwellTimer<string>(PREVIEW_OPEN_MS)

  const [controller] = useState(() => {
    let open: string | null = null
    let keyboard: string | null = null
    let from: Point | null = null
    let lastPoint: Point | null = null
    let tickUnderPointer: string | null = null
    let holds = false
    let grace: ReturnType<typeof setTimeout> | null = null
    let gen = 0
    let suppressedPointer: string | null = null
    let suppressedFocus: string | null = null

    const cancelGrace = () => {
      if (grace !== null) clearTimeout(grace)
      grace = null
    }
    const setOpen = (id: string | null) => {
      if (id === open) return
      open = id
      gen += 1
      holds = false
      cancelGrace()
      if (!id) {
        from = null
        keyboard = null
      }
      setOpenIdState(id)
    }
    const trigger = (id: string) =>
      navRef.current?.querySelector<HTMLElement>(`[data-toc-id="${escapeAttrValue(id)}"]`) ?? null

    // Once per exit: continuous movement outside must not push the close back.
    const startGrace = () => {
      if (grace !== null || !open) return
      const owner = gen
      grace = setTimeout(() => {
        grace = null
        if (owner !== gen || keyboard || holds) return
        setOpen(null)
      }, PREVIEW_CLOSE_MS)
    }
    const drop = () => {
      dwell.cancel()
      setOpen(null)
    }
    const dismiss = (suppressFocus: boolean) => {
      if (!open) return
      suppressedPointer = tickUnderPointer === open ? open : null
      suppressedFocus = suppressFocus ? open : null
      drop()
    }
    const claimKeyboard = (id: string) => {
      dwell.cancel()
      setOpen(id)
      keyboard = id
      cancelGrace()
    }
    const releaseKeyboard = () => {
      keyboard = null
      if (open && !holds) setOpen(null)
    }

    const pointer = (sample: RailPointerSample) => {
      const point = sample.kind === 'gone' ? null : { x: sample.x, y: sample.y }
      lastPoint = point
      tickUnderPointer = sample.kind === 'rail' ? sample.tickId : null
      if (suppressedPointer && tickUnderPointer !== suppressedPointer) suppressedPointer = null

      const card = sample.kind === 'rail' ? null : cardRef.current?.getBoundingClientRect()
      const inCard = Boolean(
        point && card?.width && (from ? inPreviewCorridor(point, from, card) : inBox(point, card))
      )
      holds = open !== null && (sample.kind === 'rail' ? sample.tickId === open : inCard)

      // Keyboard focus owns the heading: scrubbing cannot replace its card.
      if (keyboard) {
        dwell.cancel()
        return
      }
      if (sample.kind === 'rail' && sample.tickId) {
        const id = sample.tickId
        if (id === open) {
          from = point
          dwell.cancel()
          cancelGrace()
          return
        }
        if (open) setOpen(null)
        if (suppressedPointer === id) {
          dwell.cancel()
          return
        }
        if (dwell.key() !== id) {
          dwell.schedule(id, () => {
            if (keyboard || tickUnderPointer !== id) return
            setOpen(id)
            from = lastPoint
            holds = true
          })
        }
        return
      }

      dwell.cancel()
      if (!open) return
      if (holds) cancelGrace()
      else startGrace()
    }

    return {
      dismiss,
      destroy: cancelGrace,
      api: {
        pointer,
        /** True while pointer work must run: a dwell, a card, or keyboard ownership. */
        isBusy: () => open !== null || dwell.isPending() || keyboard !== null,
        /** Drops a card whose heading or anchor is gone, with no suppression. */
        drop,
        /** Dismisses an open card after a user action, suppressing pointer re-open on the same tick. */
        dismiss: () => dismiss(false),
        tickFocus: (event: FocusEvent<HTMLElement>, id: string) => {
          if (!isFocusVisible(event.currentTarget) || suppressedFocus === id) return
          claimKeyboard(id)
          from = null
        },
        tickBlur: (event: FocusEvent<HTMLElement>, id: string) => {
          if (suppressedFocus === id) suppressedFocus = null
          if (event.relatedTarget instanceof Node && cardRef.current?.contains(event.relatedTarget))
            return
          if (keyboard === id) releaseKeyboard()
        },
        tickKeyDown: (event: KeyboardEvent<HTMLElement>, id: string) => {
          if (open !== id) return
          if (event.key === 'Escape') {
            event.stopPropagation()
            dismiss(true)
          } else if (
            event.key === 'Tab' &&
            !event.shiftKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey
          ) {
            const first = cardRef.current ? tabbablesIn(cardRef.current)[0] : null
            if (!first) return
            event.preventDefault()
            first.focus()
          }
        },
        cardFocus: () => {
          if (open) claimKeyboard(open)
        },
        cardBlur: (event: FocusEvent<HTMLElement>) => {
          const next = event.relatedTarget
          if (
            (next instanceof Node && cardRef.current?.contains(next)) ||
            (open && next === trigger(open))
          ) {
            return
          }
          releaseKeyboard()
        },
        cardKeyDown: (event: KeyboardEvent<HTMLElement>) => {
          if (!open) return
          if (event.key === 'Escape') {
            event.stopPropagation()
            event.preventDefault()
            const back =
              trigger(open) ?? document.querySelector<HTMLElement>('[data-toc-rail-reopen]')
            dismiss(true)
            back?.focus({ preventScroll: true })
            return
          }
          if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return
          const items = cardRef.current ? tabbablesIn(cardRef.current) : []
          const active = document.activeElement
          const index = active instanceof HTMLElement ? items.indexOf(active) : -1
          if (event.shiftKey) {
            if (index > 0) {
              event.preventDefault()
              items[index - 1].focus({ preventScroll: true })
              return
            }
            const tick = trigger(open)
            if (tick) {
              event.preventDefault()
              tick.focus({ preventScroll: true })
            }
            return
          }
          if (index >= 0 && index < items.length - 1) {
            event.preventDefault()
            items[index + 1].focus({ preventScroll: true })
            return
          }
          if (index < 0 && active === cardRef.current && items.length > 0) {
            event.preventDefault()
            items[0].focus({ preventScroll: true })
            return
          }
          const tick = trigger(open)
          if (tick && focusNextAfter(tick, cardRef.current)) {
            event.preventDefault()
          }
        },
        openChat: (event: MouseEvent<HTMLElement>) => {
          event.preventDefault()
          event.stopPropagation()
          if (!open) return
          const id = open
          dismiss(false)
          headingChat.open({ kind: 'heading', headingId: id, toggle: true, focusComposer: true })
        }
      }
    }
  })

  usePassiveHoverOverlay(openId !== null, () => controller.dismiss(false), controller.api.drop)

  useEffect(() => controller.destroy, [controller])

  // A press outside the rail and card closes the preview at once.
  useEffect(() => {
    if (!openId) return
    const onDown = (event: PointerEvent) => {
      const { target } = event
      if (
        target instanceof Node &&
        (cardRef.current?.contains(target) || navRef.current?.contains(target))
      ) {
        return
      }
      controller.dismiss(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [controller, navRef, openId])

  return { openId, api: controller.api, cardRef }
}

export type RailPreviewApi = ReturnType<typeof useRailPreview>['api']
