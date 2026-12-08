import { AddCommentSVG, ChatLeftSVG, ChatOutlineSVG } from '@icons'
import { headingChat } from '@services/headingChat'
import { useChatStore } from '@stores'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { type Editor, type ProseMirrorNode, TIPTAP_NODES } from '@types'
import { collapseEditorSelection, commentOnEditorSelection } from '@utils/commentOnEditorSelection'
import { canCommentInDocument, subscribeCanCommentChange } from '@utils/documentAccessPolicy'
import { formatCappedCount } from '@utils/formatCappedCount'
import { formatHeadingChatAriaLabel, resolveHeadingUnreadCount } from '@utils/unreadDisplay'

import {
  createDecorationPluginProps,
  createDecorationPluginState
} from '../../plugins/decorationHelpers'
import { HEADING_ACTIONS_CLASSES, type HeadingNodeData } from '../types'
import {
  hasFineHoverEnvironment,
  isElementHovered,
  isMobileShellEnvironment,
  syncHeadingWrapperA11y
} from './headingWidgetA11y'
import { hasActiveSelectionInView } from './selectionChatPlugin'

type WidgetFactory = (view: EditorView, getPos: () => number | undefined) => HTMLElement

type HeadingWidgetEntry = {
  wrapper: HTMLElement
  buttons: readonly [HTMLButtonElement, HTMLButtonElement]
}

type HeadingWidgetRegistry = Map<string, Map<Node, HeadingWidgetEntry>>

const readHeadingTocId = (node: ProseMirrorNode): string | null => {
  const raw = node.attrs['toc-id']
  return typeof raw === 'string' && raw ? raw : null
}

const createChatButton = (headingId: string, editor: Editor): HTMLButtonElement => {
  const button = document.createElement('button')
  button.classList.add(
    HEADING_ACTIONS_CLASSES.chatBtn,
    'inline-flex',
    'size-11',
    'min-h-11',
    'shrink-0',
    'items-center',
    'justify-center',
    'select-none'
  )
  button.setAttribute('type', 'button')
  button.setAttribute('title', 'Open chat')
  button.setAttribute('aria-label', 'Open chat')
  button.dataset.headingId = headingId

  // Seed unread badge at decoration build time so ProseMirror rebuilds never drop it.
  const unreadCount = resolveHeadingUnreadCount(headingId, useChatStore.getState())
  if (unreadCount > 0) {
    button.dataset.unreadCount = formatCappedCount(unreadCount)
    button.setAttribute('aria-label', formatHeadingChatAriaLabel(unreadCount))
  }

  const isMobile = isMobileShellEnvironment()
  button.innerHTML = isMobile
    ? ChatOutlineSVG({ size: 20, className: 'chatLeft' })
    : ChatLeftSVG({
        size: 20,
        className: 'chatLeft',
        fill: 'currentColor'
      })

  button.addEventListener('click', (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    headingChat.openFromTrigger({ headingId, shiftKey: e.shiftKey, toggle: true })
    collapseEditorSelection(editor)
  })

  return button
}

const createCommentButton = (headingId: string, editor: Editor): HTMLButtonElement => {
  const button = document.createElement('button')
  button.classList.add(
    HEADING_ACTIONS_CLASSES.commentBtn,
    'inline-flex',
    'size-11',
    'min-h-11',
    'shrink-0',
    'items-center',
    'justify-center'
  )
  button.setAttribute('type', 'button')
  button.setAttribute('title', 'Add comment')
  button.setAttribute('aria-label', 'Add comment')

  button.innerHTML = AddCommentSVG({ size: 22, fill: 'currentColor' })

  button.addEventListener('click', (e: Event) => {
    e.preventDefault()
    e.stopPropagation()
    commentOnEditorSelection(editor, { headingId })
  })

  return button
}

type ViewWidgetState = {
  registry: HeadingWidgetRegistry
  destroyListeners: Set<(dom: Node) => void>
}

const createHoverChatWidget = (
  editor: Editor,
  headingId: string,
  getViewState: (view: EditorView) => ViewWidgetState,
  widgetOwner: WeakMap<Node, ViewWidgetState>
): WidgetFactory => {
  return (view: EditorView) => {
    const viewState = getViewState(view)
    const wrapper = document.createElement('div')
    wrapper.classList.add(HEADING_ACTIONS_CLASSES.wrap)
    wrapper.dataset.headingId = headingId

    const singleBtn = createChatButton(headingId, editor)
    singleBtn.classList.add(HEADING_ACTIONS_CLASSES.single)

    const groupChatBtn = createChatButton(headingId, editor)
    const group = document.createElement('div')
    group.classList.add(HEADING_ACTIONS_CLASSES.group)
    group.appendChild(groupChatBtn)
    group.appendChild(createCommentButton(headingId, editor))

    wrapper.appendChild(singleBtn)
    wrapper.appendChild(group)
    syncHeadingWrapperA11y(wrapper)

    let entries = viewState.registry.get(headingId)
    if (!entries) {
      entries = new Map()
      viewState.registry.set(headingId, entries)
    }
    entries.set(wrapper, { wrapper, buttons: [singleBtn, groupChatBtn] })
    widgetOwner.set(wrapper, viewState)

    return wrapper
  }
}

const findHeadingNodes = (doc: ProseMirrorNode): HeadingNodeData[] => {
  const result: HeadingNodeData[] = []

  doc.descendants((node: ProseMirrorNode, pos: number) => {
    if (node.type.name === TIPTAP_NODES.HEADING_TYPE) {
      result.push({ to: pos + node.nodeSize, headingId: readHeadingTocId(node) })
      return false
    }
  })

  return result
}

const createHoverChatDecorations = (
  doc: ProseMirrorNode,
  editor: Editor,
  getViewState: (view: EditorView) => ViewWidgetState,
  widgetOwner: WeakMap<Node, ViewWidgetState>
): DecorationSet => {
  const decos: Decoration[] = []
  const headingNodes = findHeadingNodes(doc)

  headingNodes.forEach(({ to, headingId }: HeadingNodeData) => {
    if (!headingId) return

    const decorationWidget = Decoration.widget(
      to - 1,
      createHoverChatWidget(editor, headingId, getViewState, widgetOwner),
      {
        side: -1,
        key: `hover-chat-${headingId}`,
        ignoreSelection: true,
        destroy: (dom) => {
          const viewState = widgetOwner.get(dom)
          if (!viewState) return
          widgetOwner.delete(dom)
          const entries = viewState.registry.get(headingId)
          if (entries) {
            entries.delete(dom)
            if (entries.size === 0) viewState.registry.delete(headingId)
          }
          for (const listener of viewState.destroyListeners) listener(dom)
        }
      }
    )

    decos.push(decorationWidget)
  })

  return DecorationSet.create(doc, decos)
}

const findSelectionHeadingId = (view: EditorView): string | null => {
  if (!canCommentInDocument()) return null

  const { selection } = view.state
  if (selection.empty) return null
  if (!view.editable && !hasActiveSelectionInView(view)) return null

  const { $anchor } = selection
  if ($anchor.parent.type.name === TIPTAP_NODES.HEADING_TYPE) {
    return readHeadingTocId($anchor.parent)
  }

  return null
}

/**
 * `.ha-wrap` of the nearest heading at or before this top-level block, or null.
 * The schema is flat, so that heading owns the innermost section that holds the block.
 */
const findSectionWrapper = (view: EditorView, el: Element): HTMLElement | null => {
  try {
    const { doc } = view.state
    const pos = view.posAtDOM(el, 0)
    const $pos = doc.resolve(pos)
    let index = $pos.index(0)
    // A top-level widget, such as the fold crinkle, resolves to the node after it.
    // Step back to the node it follows.
    if ($pos.depth === 0 && view.nodeDOM(pos) !== el) index -= 1

    for (let i = index; i >= 0; i--) {
      if (doc.child(i).type.name !== TIPTAP_NODES.HEADING_TYPE) continue
      const headingDom = view.nodeDOM($pos.posAtIndex(i, 0))
      if (!(headingDom instanceof HTMLElement)) return null
      return headingDom.querySelector<HTMLElement>(`:scope > .${HEADING_ACTIONS_CLASSES.wrap}`)
    }
  } catch (error) {
    // posAtDOM throws a RangeError for DOM that ProseMirror does not own.
    if (!(error instanceof RangeError)) throw error
  }
  return null
}

export function createHoverChatPlugin(editor: Editor): Plugin {
  const targetNodeTypes = [TIPTAP_NODES.HEADING_TYPE]
  // Scope mutable registries per EditorView so unmount/mount never shares or clears another view.
  const viewStates = new WeakMap<EditorView, ViewWidgetState>()
  const widgetOwner = new WeakMap<Node, ViewWidgetState>()

  const getViewState = (view: EditorView): ViewWidgetState => {
    let state = viewStates.get(view)
    if (!state) {
      state = { registry: new Map(), destroyListeners: new Set() }
      viewStates.set(view, state)
    }
    return state
  }

  const buildDecorations = (doc: ProseMirrorNode): DecorationSet =>
    createHoverChatDecorations(doc, editor, getViewState, widgetOwner)

  return new Plugin({
    key: new PluginKey('hoverChat'),
    state: createDecorationPluginState(buildDecorations, targetNodeTypes),
    props: createDecorationPluginProps(),
    view(editorView) {
      const { registry: widgetRegistry, destroyListeners } = getViewState(editorView)
      let frame = 0
      let target: EventTarget | null = null
      let wrapper: HTMLElement | null = null
      let sheet: HTMLElement | null = null
      let activeWrapper: HTMLElement | null = null
      let lastSelectionHeadingId: string | null = null
      let lastActiveWrapperHovered = false

      const handleWidgetDestroyed = (dom: Node): void => {
        if (wrapper === dom) wrapper = null
        if (activeWrapper === dom) {
          activeWrapper = null
          lastActiveWrapperHovered = false
        }
      }
      destroyListeners.add(handleWidgetDestroyed)

      const syncHeadingWidgets = (
        state: ReturnType<typeof useChatStore.getState>,
        forceAll = false
      ): void => {
        if (widgetRegistry.size === 0) return

        const targets =
          forceAll || state.dirtyHeadingIds === 'all'
            ? Array.from(widgetRegistry.keys())
            : state.dirtyHeadingIds
        if (targets.length === 0) return

        let a11yEnv: { isMobileShell: boolean; hasFineHover: boolean } | null = null

        for (const headingId of targets) {
          const entries = widgetRegistry.get(headingId)
          if (!entries) continue

          const count = resolveHeadingUnreadCount(headingId, state)
          const nextDisplay = count > 0 ? formatCappedCount(count) : ''
          const ariaLabel = formatHeadingChatAriaLabel(count)

          for (const entry of entries.values()) {
            let presenceChanged = false
            for (const btn of entry.buttons) {
              const prevDisplay = btn.dataset.unreadCount ?? ''
              if (prevDisplay !== nextDisplay) {
                if ((prevDisplay !== '') !== (nextDisplay !== '')) {
                  presenceChanged = true
                }
                btn.setAttribute('aria-label', ariaLabel)
                if (nextDisplay !== '') {
                  btn.dataset.unreadCount = nextDisplay
                } else {
                  delete btn.dataset.unreadCount
                }
              }
            }

            if (presenceChanged) {
              if (!a11yEnv) {
                a11yEnv = {
                  isMobileShell: isMobileShellEnvironment(entry.wrapper),
                  hasFineHover: hasFineHoverEnvironment()
                }
              }
              syncHeadingWrapperA11y(entry.wrapper, a11yEnv)
            }
          }
        }
      }

      let lastUnreadRevision = useChatStore.getState().unreadRevision
      const unsubscribeUnread = useChatStore.subscribe((state) => {
        if (state.unreadRevision === lastUnreadRevision) return
        lastUnreadRevision = state.unreadRevision
        syncHeadingWidgets(state)
      })
      if (widgetRegistry.size > 0) {
        syncHeadingWidgets(useChatStore.getState(), true)
      }

      const findRegisteredWrapper = (headingId: string | null): HTMLElement | null => {
        if (!headingId) return null
        const entries = widgetRegistry.get(headingId)
        if (!entries) return null
        return entries.values().next().value?.wrapper ?? null
      }

      const isWrapperOrHeadingHovered = (haWrap: HTMLElement): boolean => {
        if (!haWrap.isConnected) return false
        const headingEl = haWrap.closest<HTMLElement>('h1, h2, h3, h4, h5, h6')
        return isElementHovered(haWrap) || isElementHovered(headingEl)
      }

      const syncActiveWrapperOnHoverChange = (alreadySynced: boolean): void => {
        if (!activeWrapper) return

        const isHovered = isWrapperOrHeadingHovered(activeWrapper)
        if (!alreadySynced && isHovered !== lastActiveWrapperHovered) {
          syncHeadingWrapperA11y(activeWrapper)
        }
        lastActiveWrapperHovered = isHovered
      }

      const updateSelectionState = (view: EditorView): void => {
        const headingId = findSelectionHeadingId(view)
        const nextWrapper = findRegisteredWrapper(headingId)

        if (headingId === lastSelectionHeadingId && nextWrapper === activeWrapper) return
        lastSelectionHeadingId = headingId

        if (activeWrapper) {
          const prev = activeWrapper
          prev.classList.remove(HEADING_ACTIONS_CLASSES.hasSelection)
          activeWrapper = null
          lastActiveWrapperHovered = false
          if (prev.isConnected) syncHeadingWrapperA11y(prev)
        }

        if (nextWrapper) {
          nextWrapper.classList.add(HEADING_ACTIONS_CLASSES.hasSelection)
          activeWrapper = nextWrapper
          lastActiveWrapperHovered = isWrapperOrHeadingHovered(nextWrapper)
          syncHeadingWrapperA11y(nextWrapper)
        }
      }

      // The class sits on widget DOM, which DOMObserver ignores, so it costs no re-render.
      const setWrapper = (next: HTMLElement | null): boolean => {
        if (next === wrapper) return false
        const prev = wrapper
        prev?.classList.remove(HEADING_ACTIONS_CLASSES.sectionHover)
        next?.classList.add(HEADING_ACTIONS_CLASSES.sectionHover)
        wrapper = next
        if (prev?.isConnected) syncHeadingWrapperA11y(prev)
        if (next?.isConnected) syncHeadingWrapperA11y(next)
        return activeWrapper !== null && (prev === activeWrapper || next === activeWrapper)
      }

      const syncSectionHover = (): void => {
        const { dom } = editorView
        // A block gap targets view.dom itself. Keep the current class there:
        // no layout read, and no flicker between blocks.
        if (!(target instanceof Element) || target === dom || !dom.contains(target)) return

        let el: Element = target
        while (el.parentElement && el.parentElement !== dom) el = el.parentElement
        const syncedActive = setWrapper(findSectionWrapper(editorView, el))
        syncActiveWrapperOnHoverChange(syncedActive)
      }

      const clearSectionHover = (): void => {
        cancelAnimationFrame(frame)
        frame = 0
        target = null
        const syncedActive = setWrapper(null)
        syncActiveWrapperOnHoverChange(syncedActive)
      }

      const onFocusChange = (event: FocusEvent): void => {
        if (!(event.target instanceof Element)) return
        const haWrap = event.target.closest<HTMLElement>(`.${HEADING_ACTIONS_CLASSES.wrap}`)
        if (!haWrap) return
        if (event.type === 'focusout') {
          queueMicrotask(() => {
            if (haWrap.isConnected) syncHeadingWrapperA11y(haWrap)
          })
        } else {
          syncHeadingWrapperA11y(haWrap)
        }
      }

      // The class clears when the pointer leaves the sheet, not view.dom, so it holds
      // across the sheet padding on the way to the button. Tiptap mounts view.dom
      // into the sheet after view() runs, so the sheet is found on a move.
      const watchSheet = (): void => {
        if (sheet?.contains(editorView.dom)) return
        sheet?.removeEventListener('pointerleave', clearSectionHover)
        sheet = editorView.dom.closest<HTMLElement>('.tiptap__editor') ?? editorView.dom
        sheet.addEventListener('pointerleave', clearSectionHover)
      }

      // A native listener, not handleDOMEvents: ProseMirror skips those for events
      // that a node view's stopEvent claims, such as a media caption.
      const onPointerMove = (event: PointerEvent): void => {
        if (event.pointerType === 'touch') return
        watchSheet()
        target = event.target
        if (frame) return
        frame = requestAnimationFrame(() => {
          frame = 0
          syncSectionHover()
        })
      }

      const ownerDoc = editorView.dom.ownerDocument
      const onSelectionChange = (): void => {
        if (!editorView.editable) updateSelectionState(editorView)
      }

      // Live role shifts (e.g. 4410 downgrade to Can view) must hide an active heading selection tray.
      const unsubscribeCanComment = subscribeCanCommentChange(() => {
        updateSelectionState(editorView)
      })

      editorView.dom.addEventListener('pointermove', onPointerMove)
      editorView.dom.addEventListener('focusin', onFocusChange)
      editorView.dom.addEventListener('focusout', onFocusChange)
      ownerDoc.addEventListener('selectionchange', onSelectionChange)

      return {
        update: (view: EditorView) => {
          updateSelectionState(view)
        },
        destroy: () => {
          unsubscribeUnread()
          unsubscribeCanComment()
          destroyListeners.delete(handleWidgetDestroyed)
          widgetRegistry.clear()
          viewStates.delete(editorView)
          editorView.dom.removeEventListener('pointermove', onPointerMove)
          editorView.dom.removeEventListener('focusin', onFocusChange)
          editorView.dom.removeEventListener('focusout', onFocusChange)
          ownerDoc.removeEventListener('selectionchange', onSelectionChange)
          sheet?.removeEventListener('pointerleave', clearSectionHover)
          activeWrapper = null
          lastActiveWrapperHovered = false
          clearSectionHover()
        }
      }
    }
  })
}
