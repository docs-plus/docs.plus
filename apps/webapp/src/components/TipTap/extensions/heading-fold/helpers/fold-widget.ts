import type { PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import type {
  FoldAnimationMode,
  FoldCrinklePhase,
  FoldWidgetEntry,
  HeadingFoldMeta,
  HeadingFoldState,
  PaperHoverSnapshot
} from '../types'
import { buildRestingPleats } from './fold-content-snapshot'
import {
  COMPOSITOR_ONLY_TRAILING_BLOCKS,
  findDirectChild,
  isFoldReducedMotion,
  pleatCountForHeight,
  restingHeightForPleats
} from './fold-metrics'
import { createPaperHoverController } from './paper-fold-animator'

// Lucide `unfold-vertical` (14px stroke-1.75) — matches TocContextMenu's "Unfold section" icon.
const UNFOLD_CUE_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 22v-6"/><path d="M12 8V2"/><path d="M4 12H2"/><path d="M10 12H8"/>' +
  '<path d="M16 12h-2"/><path d="M22 12h-2"/><path d="m15 19-3 3-3-3"/><path d="m15 5-3-3-3 3"/>' +
  '</svg>'

const STOPPED_WIDGET_EVENTS = new Set([
  'click',
  'dblclick',
  'mousedown',
  'pointerdown',
  'touchend',
  'keydown',
  'keyup',
  'keypress'
])

export const stopFoldWidgetEvent = (e: Event): boolean => STOPPED_WIDGET_EVENTS.has(e.type)

// Per-view widget registries & focus queue isolated by EditorView identity at module scope.
// Module-scoping survives Tiptap's `createView()` plugin reconfiguration (which constructs a second
// plugin instance on the same EditorView while ProseMirror reuses mounted `key: 'fold-...'` widgets)
// and dynamic `editor.registerPlugin()` calls; WeakMaps auto-GC when EditorViews/widgets unmount.
const viewRegistries = new WeakMap<EditorView, Map<string, FoldWidgetEntry>>()
const widgetOwnerRegistry = new WeakMap<Node, Map<string, FoldWidgetEntry>>()
const widgetElToEntry = new WeakMap<HTMLElement, FoldWidgetEntry>()
const viewFocusRestore = new WeakMap<EditorView, Set<string>>()

export function getFoldWidgetRegistry(view: EditorView): Map<string, FoldWidgetEntry> {
  let reg = viewRegistries.get(view)
  if (!reg) {
    reg = new Map()
    viewRegistries.set(view, reg)
  }
  return reg
}

export function getFoldFocusRestoreSet(view: EditorView): Set<string> {
  let set = viewFocusRestore.get(view)
  if (!set) {
    set = new Set()
    viewFocusRestore.set(view, set)
  }
  return set
}

/**
 * Resolves the live mounted FoldWidgetEntry for `id`, recovering it from `view.dom` if a
 * plugin-view teardown/reconfiguration left a keyed crinkle widget mounted in the DOM.
 */
export function resolveFoldWidgetEntry(
  view: EditorView,
  registry: Map<string, FoldWidgetEntry>,
  id: string
): FoldWidgetEntry | undefined {
  const cached = registry.get(id)
  if (cached && view.dom.contains(cached.el)) return cached

  const widgets = view.dom.getElementsByClassName('heading-fold-crinkle')
  for (let i = 0; i < widgets.length; i++) {
    const node = widgets[i]
    if (node instanceof HTMLElement && node.dataset.foldId === id) {
      const recovered = widgetElToEntry.get(node)
      if (recovered) {
        registry.set(id, recovered)
        return recovered
      }
    }
  }
  return undefined
}

export function destroyFoldWidgetDom(dom: Node, tocId: string): void {
  if (dom instanceof HTMLElement) {
    widgetElToEntry.get(dom)?.hover.reset()
  }
  const owner = widgetOwnerRegistry.get(dom)
  const existing = owner?.get(tocId)
  if (existing?.el === dom) {
    owner?.delete(tocId)
  }
}

export function updateFoldWidgetAttrs(
  entry: FoldWidgetEntry,
  contentHeight: number,
  foldPhase: FoldCrinklePhase,
  animMode: FoldAnimationMode,
  label: string
): void {
  const { el, stackEl } = entry
  const pleats = pleatCountForHeight(contentHeight)
  const roundedHeight = Math.round(contentHeight)

  if (entry.pleatCount !== pleats) {
    buildRestingPleats(stackEl, pleats)
    entry.pleatCount = pleats
  }

  el.dataset.foldPhase = foldPhase
  el.dataset.foldAnim = animMode
  el.dataset.pleats = String(pleats)
  el.style.setProperty('--fold-content-height', `${roundedHeight}px`)
  el.setAttribute('aria-expanded', foldPhase === 'unfolding' ? 'true' : 'false')
  el.setAttribute('aria-label', label)
  // Clear native hover title during active fold/unfold so browser tooltips never linger mid-animation.
  if (foldPhase === 'folded') {
    el.title = label
  } else {
    el.removeAttribute('title')
  }
}

export function readHoverLaunchSnapshot(entry: FoldWidgetEntry): PaperHoverSnapshot {
  const hoverSnap = entry.hover.stopAndRead()
  const height = hoverSnap.height ?? entry.stackEl.getBoundingClientRect().height
  let backShade = hoverSnap.backShade
  let frontShade = hoverSnap.frontShade
  if (backShade === undefined || frontShade === undefined) {
    const firstPleat = entry.stackEl.firstElementChild
    if (firstPleat instanceof HTMLElement) {
      for (let i = 0; i < firstPleat.children.length; i++) {
        const facet = firstPleat.children[i]
        if (!(facet instanceof HTMLElement)) continue
        const shadeEl = findDirectChild(facet, 'heading-fold-facet__shade')
        if (!shadeEl) continue
        const op = parseFloat(getComputedStyle(shadeEl).opacity)
        if (!Number.isFinite(op)) continue
        if (backShade === undefined && facet.classList.contains('heading-fold-facet--back')) {
          backShade = op
        }
        if (frontShade === undefined && facet.classList.contains('heading-fold-facet--front')) {
          frontShade = op
        }
      }
    }
  }
  return { height, backShade, frontShade }
}

export function createFoldWidget(
  pluginKey: PluginKey<HeadingFoldState>,
  headingId: string,
  contentHeight: number,
  trailingBlocks: number,
  foldPhase: FoldCrinklePhase,
  animMode: FoldAnimationMode,
  label: string,
  view: EditorView
): HTMLElement {
  const wrapper = document.createElement('div')
  wrapper.className = 'heading-fold-crinkle'
  wrapper.dataset.foldId = headingId
  wrapper.contentEditable = 'false'
  wrapper.setAttribute('role', 'button')
  wrapper.tabIndex = 0

  const stackEl = document.createElement('div')
  stackEl.className = 'heading-fold-stack'
  stackEl.setAttribute('aria-hidden', 'true')
  wrapper.appendChild(stackEl)

  const cueEl = document.createElement('span')
  cueEl.className = 'heading-fold-crinkle__cue'
  cueEl.setAttribute('aria-hidden', 'true')
  cueEl.innerHTML = UNFOLD_CUE_SVG
  wrapper.appendChild(cueEl)

  let pleatCount = 0
  const hover = createPaperHoverController(wrapper, stackEl, () => {
    const state = pluginKey.getState(view.state)
    const trailing = state?.foldMetrics.get(headingId)?.trailingBlocks ?? trailingBlocks
    return {
      restHeight: restingHeightForPleats(pleatCount),
      pleatCount,
      allowLayoutPeek:
        !isFoldReducedMotion() &&
        trailing <= COMPOSITOR_ONLY_TRAILING_BLOCKS &&
        wrapper.dataset.foldAnim !== 'compositor'
    }
  })

  const entry: FoldWidgetEntry = {
    el: wrapper,
    stackEl,
    get pleatCount() {
      return pleatCount
    },
    set pleatCount(v: number) {
      pleatCount = v
    },
    hover
  }
  updateFoldWidgetAttrs(entry, contentHeight, foldPhase, animMode, label)

  const registry = getFoldWidgetRegistry(view)
  registry.set(headingId, entry)
  widgetOwnerRegistry.set(wrapper, registry)
  widgetElToEntry.set(wrapper, entry)

  let pointerInside = false
  let focusVisibleInside = false
  let hoverIntentTimer: ReturnType<typeof setTimeout> | null = null
  const clearHoverIntent = () => {
    if (hoverIntentTimer !== null) {
      clearTimeout(hoverIntentTimer)
      hoverIntentTimer = null
    }
  }
  const syncHoverTarget = () => {
    clearHoverIntent()
    hover.setTarget(pointerInside || focusVisibleInside ? 'hover' : 'rest')
  }

  wrapper.addEventListener('pointerenter', (e) => {
    if (e.pointerType === 'touch') return
    pointerInside = true
    clearHoverIntent()
    // Brief 40ms intent gate keeps rapid vertical sweeps across stacked crinkles calm without
    // making deliberate hover feel sluggish.
    hoverIntentTimer = setTimeout(() => {
      hoverIntentTimer = null
      if (pointerInside && wrapper.isConnected) hover.setTarget('hover')
    }, 40)
  })
  wrapper.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'touch') return
    pointerInside = false
    syncHoverTarget()
  })
  wrapper.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.button !== 0) return
    pointerInside = true
    clearHoverIntent()
    hover.setTarget('press')
  })
  wrapper.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') return
    syncHoverTarget()
  })
  wrapper.addEventListener('pointercancel', () => {
    pointerInside = false
    syncHoverTarget()
  })
  wrapper.addEventListener('focus', () => {
    if (wrapper.matches(':focus-visible')) {
      focusVisibleInside = true
      clearHoverIntent()
      hover.setTarget('hover')
    }
  })
  wrapper.addEventListener('blur', () => {
    focusVisibleInside = false
    syncHoverTarget()
  })

  const triggerUnfold = (restoreFocus: boolean) => {
    const state = pluginKey.getState(view.state)
    // Crinkle is unfold-only: ignore double-clicks while already unfolding.
    if (state?.animating.get(headingId) === 'unfolding') return
    if (restoreFocus) getFoldFocusRestoreSet(view).add(headingId)
    const { tr } = view.state
    tr.setMeta(pluginKey, {
      type: 'toggle',
      id: headingId,
      unfoldOnly: true,
      restoreFocus,
      announce: true
    } satisfies HeadingFoldMeta)
    view.dispatch(tr)
  }

  // Prevent mouse clicks from stealing focus from `.ProseMirror` (or dropping mobile virtual keyboard)
  // while preserving `:active` visual press, `click`, and keyboard `Tab` focusability.
  wrapper.addEventListener('mousedown', (e) => {
    if (e.button === 0) e.preventDefault()
  })
  // Passive touchstart ensures iOS Safari triggers `:active` tactile pleat compression reliably on tap.
  wrapper.addEventListener('touchstart', () => {}, { passive: true })
  wrapper.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    triggerUnfold(false)
  })
  // Stops mobile double-tap-to-edit on EditorContent from popping up the virtual keyboard.
  wrapper.addEventListener('touchend', (e) => {
    e.stopPropagation()
  })
  wrapper.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      triggerUnfold(true)
    }
  })

  return wrapper
}
