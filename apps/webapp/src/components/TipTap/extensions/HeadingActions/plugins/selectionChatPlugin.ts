import { AddCommentSVG } from '@icons'
import { overlayRegistry } from '@services/overlayRegistry'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { type Editor, type EditorView, type Selection, TIPTAP_NODES } from '@types'
import { commentOnEditorSelection } from '@utils/commentOnEditorSelection'
import { canCommentInDocument, subscribeCanCommentChange } from '@utils/documentAccessPolicy'

import { HEADING_ACTIONS_CLASSES } from '../types'

/**
 * Editable pads verify ProseMirror focus; read-only pads (`contenteditable="false"`)
 * cannot take focus, so `view.hasFocus()` is always false and we check that the
 * active DOM selection range sits inside `view.dom`.
 */
export const hasActiveSelectionInView = (
  view: Pick<EditorView, 'dom' | 'editable' | 'hasFocus'>
): boolean => {
  if (view.editable) return view.hasFocus()

  const selection = view.dom.ownerDocument.defaultView?.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false

  const range = selection.getRangeAt(0)
  return view.dom.contains(range.startContainer) && view.dom.contains(range.endContainer)
}

const shouldShow = (view: EditorView): boolean => {
  if (!canCommentInDocument()) return false

  const { state } = view
  const { from, to, empty } = state.selection
  if (empty) return false

  const hasText = state.doc.textBetween(from, to).length > 0
  // Don't show if selection is in a heading (hoverChatPlugin handles that)
  const isInHeading = state.selection.$anchor.parent.type.name === TIPTAP_NODES.HEADING_TYPE

  return hasActiveSelectionInView(view) && hasText && !isInHeading
}

const createButton = (
  onClick: () => void,
  onBlur: (event: FocusEvent) => void
): HTMLButtonElement => {
  const button = document.createElement('button')
  button.setAttribute('type', 'button')
  button.innerHTML = AddCommentSVG({ size: 22, fill: 'currentColor' })
  button.classList.add(
    HEADING_ACTIONS_CLASSES.commentBtn,
    HEADING_ACTIONS_CLASSES.selectionCommentDock,
    'inline-flex',
    'size-11',
    'min-h-11',
    'shrink-0',
    'items-center',
    'justify-center'
  )
  button.setAttribute('title', 'Add comment')
  button.setAttribute('aria-label', 'Add comment')
  button.addEventListener('click', onClick)
  button.addEventListener('blur', onBlur)
  return button
}

const updateButtonPosition = (
  button: HTMLButtonElement,
  editorElement: HTMLElement,
  view: EditorView,
  selection: Selection
): void => {
  const { from, to } = selection
  const startCoords = view.coordsAtPos(from)
  const endCoords = view.coordsAtPos(to)
  const { top: editorTop } = editorElement.getBoundingClientRect()
  const selectionCenterY = (startCoords.top + endCoords.bottom) / 2
  const adjustedTop = selectionCenterY - editorTop - button.offsetHeight / 2

  button.style.top = `${Math.round(adjustedTop)}px`
}

export function createSelectionChatPlugin(editor: Editor): Plugin {
  return new Plugin({
    key: new PluginKey('selectionChat'),
    view(editorView) {
      let button: HTMLButtonElement | null = null
      let isPointerSelecting = false
      let isHiding = false
      let destroyed = false
      let unregisterOverlay: (() => void) | null = null
      const ownerDoc = editorView.dom.ownerDocument

      const onEscapeKeyDown = (event: KeyboardEvent): void => {
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          event.isComposing ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey
        ) {
          return
        }
        // Yield Escape to higher-priority overlays (modal, menu, popover) while read-only
        // selection keeps the passive dock mounted underneath.
        if (
          overlayRegistry.hasActiveModal(ownerDoc) ||
          overlayRegistry.hasLayer('menu', 'popover')
        ) {
          return
        }
        event.preventDefault()
        hideButton()
      }

      const hideButton = (): void => {
        if (isHiding) return
        isHiding = true
        try {
          ownerDoc.removeEventListener('keydown', onEscapeKeyDown)
          unregisterOverlay?.()
          unregisterOverlay = null

          if (!button) return
          const active = ownerDoc.activeElement
          if (active instanceof HTMLElement && button.contains(active)) {
            active.blur()
          }
          if (button.isConnected) {
            button.remove()
          }
        } finally {
          isHiding = false
        }
      }

      const onButtonClick = (): void => commentOnEditorSelection(editor)

      const onButtonBlur = (event: FocusEvent): void => {
        if (isHiding || destroyed || !button?.isConnected) return
        if (event.relatedTarget === editorView.dom || editorView.hasFocus()) return
        // Defer removal out of synchronous `blur`: Chromium dispatches `blur` inside
        // `Element.remove()` on a focused node, so detaching synchronously here throws
        // `NotFoundError` when an external caller removes the dock directly.
        queueMicrotask(() => {
          if (destroyed || !button?.isConnected) return
          if (ownerDoc.activeElement === button || editorView.hasFocus()) return
          hideButton()
        })
      }

      const showButton = (view: EditorView): void => {
        if (destroyed) return
        const editorElement = view.dom.closest('.tiptap__editor') as HTMLElement | null
        if (!editorElement) return

        if (!button) {
          button = createButton(onButtonClick, onButtonBlur)
        }
        if (button.parentNode !== editorElement) {
          editorElement.appendChild(button)
        }
        if (!unregisterOverlay) {
          unregisterOverlay = overlayRegistry.register({
            layer: 'passive',
            dismissOnLayoutSwitch: true,
            dismiss: hideButton
          })
          ownerDoc.addEventListener('keydown', onEscapeKeyDown)
        }
        updateButtonPosition(button, editorElement, view, view.state.selection)
      }

      const reconcile = (view: EditorView): void => {
        if (isPointerSelecting || !shouldShow(view)) {
          hideButton()
          return
        }
        showButton(view)
      }

      const onMouseDown = (): void => {
        isPointerSelecting = true
        hideButton()
      }

      const onEditorMouseUp = (): void => {
        isPointerSelecting = false
        reconcile(editorView)
      }

      const onDocumentMouseUp = (): void => {
        if (!isPointerSelecting) return
        isPointerSelecting = false
        reconcile(editorView)
      }

      const onEditorBlur = (event: FocusEvent): void => {
        if (event.relatedTarget === button) return
        hideButton()
      }

      const onSelectionChange = (): void => {
        if (!editorView.editable && !isPointerSelecting) {
          reconcile(editorView)
        }
      }

      // Live role shifts (e.g. 4410 downgrade to Can view) must immediately detach the selection chip.
      const unsubscribeCanComment = subscribeCanCommentChange(() => {
        reconcile(editorView)
      })

      editorView.dom.addEventListener('mousedown', onMouseDown)
      editorView.dom.addEventListener('mouseup', onEditorMouseUp)
      editorView.dom.addEventListener('blur', onEditorBlur)
      ownerDoc.addEventListener('mouseup', onDocumentMouseUp)
      ownerDoc.addEventListener('selectionchange', onSelectionChange)

      return {
        update(view: EditorView) {
          reconcile(view)
        },
        destroy() {
          destroyed = true
          unsubscribeCanComment()
          editorView.dom.removeEventListener('mousedown', onMouseDown)
          editorView.dom.removeEventListener('mouseup', onEditorMouseUp)
          editorView.dom.removeEventListener('blur', onEditorBlur)
          ownerDoc.removeEventListener('mouseup', onDocumentMouseUp)
          ownerDoc.removeEventListener('selectionchange', onSelectionChange)
          hideButton()
          if (button) {
            button.removeEventListener('click', onButtonClick)
            button.removeEventListener('blur', onButtonBlur)
            button = null
          }
        }
      }
    }
  })
}
