import { popoverPanelClassName } from '@components/ui/Popover'
import { flip, shift, size } from '@floating-ui/dom'
import { overlayRegistry } from '@services/overlayRegistry'
import { useSheetStore } from '@stores'
import { type Editor, Extension, type Range } from '@tiptap/core'
import { isChangeOrigin } from '@tiptap/extension-collaboration'
import { PluginKey, type Transaction } from '@tiptap/pm/state'
import { ReactRenderer } from '@tiptap/react'
import {
  exitSuggestion,
  Suggestion,
  type SuggestionKeyDownProps,
  type SuggestionProps
} from '@tiptap/suggestion'
import { twMerge } from '@utils/twMerge'

import {
  canOpenSlashMenu,
  clearSlashSession,
  executeSlashItem,
  filterSlashItems,
  handleSlashKey,
  isSlashPhone,
  readSlashContext,
  shouldAutoDismissSlashQuery,
  SLASH_LISTBOX_ID,
  type SlashItem,
  syncSlashSession
} from '../../slash/slashMenuCore'
import SlashMenuList from '../../slash/SlashMenuList'

type SlashPluginState = {
  active?: boolean
  range?: Range
}

const slashMenuPluginKey = new PluginKey<SlashPluginState>('slashMenu')

const VIEWPORT_PAD = 8
const MAX_LIST_HEIGHT = 360

type SlashSuggestionProps = SuggestionProps<SlashItem, SlashItem>

/** True when this local change wrote the `/` at `pos`. Peer edits and Yjs undo never count. */
function typedTriggerAt(transaction: Transaction, pos: number): boolean {
  if (!transaction.docChanged || isChangeOrigin(transaction)) return false
  return transaction.mapping.maps.some((map, index) => {
    const later = transaction.mapping.slice(index + 1)
    let typed = false
    map.forEach((_oldFrom, _oldTo, from, to) => {
      if (pos >= later.map(from) && pos < later.map(to, -1)) typed = true
    })
    return typed
  })
}

// Floating UI 1.8 reads the 'viewport' root boundary from window.visualViewport,
// so pinch zoom and the Safari keyboard size the list, not the layout viewport.
const visualViewportMiddleware = [
  flip({ rootBoundary: 'viewport', padding: VIEWPORT_PAD }),
  shift({ rootBoundary: 'viewport', padding: VIEWPORT_PAD }),
  size({
    rootBoundary: 'viewport',
    padding: VIEWPORT_PAD,
    apply({ availableHeight, elements }) {
      elements.floating.style.maxHeight = `${Math.max(140, Math.min(MAX_LIST_HEIGHT, availableHeight))}px`
    }
  })
]

function createSlashMenuRenderer(pluginKey: PluginKey<SlashPluginState>) {
  let component: ReactRenderer | null = null
  let unmount: (() => void) | null = null
  let stopSheetSync: (() => void) | null = null
  let unregisterOverlay: (() => void) | null = null
  let editor: Editor | null = null

  const teardownHost = () => {
    unregisterOverlay?.()
    unregisterOverlay = null
    stopSheetSync?.()
    stopSheetSync = null
    unmount?.()
    unmount = null
    component?.destroy()
    component = null
  }

  const syncSession = (props: SlashSuggestionProps) => {
    if (props.loading) return
    syncSlashSession({
      query: props.query,
      items: props.items,
      pick: (item) => props.command(item),
      loading: props.loading,
      context: readSlashContext(props.editor, props.range)
    })
  }

  return {
    onStart: (props: SlashSuggestionProps) => {
      teardownHost()
      editor = props.editor
      // Never auto-dismiss in onStart: @tiptap/suggestion fires onStart before items resolve.
      syncSession(props)
      editor.view.dom.setAttribute('aria-controls', SLASH_LISTBOX_ID)

      if (isSlashPhone()) {
        useSheetStore.getState().openSheet('slashMenu', { editor: props.editor })
        // Backdrop, drag or X closed the sheet: end the query and keep the typed text.
        stopSheetSync = useSheetStore.subscribe(
          (state) => state.activeSheet,
          (active) => {
            if (active !== 'slashMenu' && editor && !editor.isDestroyed) {
              exitSuggestion(editor.view, pluginKey)
            }
          }
        )
        return
      }

      // `mount` sets `width: max-content` inline, so the class sets only a floor.
      // `size` in the extension writes max-height, so the frame scrolls.
      component = new ReactRenderer(SlashMenuList, {
        editor: props.editor,
        props: { editor: props.editor },
        className: twMerge(
          popoverPanelClassName,
          'w-auto min-w-[16rem] scroll-pb-9 overflow-y-auto overscroll-contain'
        )
      })
      component.element.setAttribute('data-testid', 'slash-menu-popup')
      unmount = props.mount(component.element as HTMLElement)

      unregisterOverlay = overlayRegistry.register({
        layer: 'menu',
        dismissOnLayoutSwitch: true,
        dismiss: () => {
          if (editor && !editor.isDestroyed) {
            exitSuggestion(editor.view, pluginKey)
          }
        }
      })
    },

    onUpdate: (props: SlashSuggestionProps) => {
      if (props.loading) return
      if (shouldAutoDismissSlashQuery(props.query, props.items.length)) {
        if (!props.editor.isDestroyed) {
          exitSuggestion(props.editor.view, pluginKey)
        }
        return
      }
      syncSession(props)
    },

    onKeyDown: ({ event }: SuggestionKeyDownProps) => handleSlashKey(event),

    onExit: () => {
      teardownHost()
      const sheets = useSheetStore.getState()
      if (sheets.activeSheet === 'slashMenu') sheets.closeSheet()
      clearSlashSession()
      if (editor && !editor.isDestroyed) {
        editor.view.dom.removeAttribute('aria-controls')
        editor.view.dom.removeAttribute('aria-activedescendant')
      }
      editor = null
    }
  }
}

/**
 * Pad-only smart `/` command menu. Opens at block start or mid-line after whitespace while
 * rejecting URLs (`https://`), dates (`12/21`), fractions (`1/2`), formatted-span boundaries
 * (bold text directly followed by `/`), Title line 1, code blocks, active links, and non-editable states.
 */
export const SlashMenu = Extension.create({
  name: 'slashMenu',
  // Above list, heading and Enter keymaps, so arrows and Enter drive the open list.
  priority: 200,

  addProseMirrorPlugins() {
    // Passed from `allow` to `shouldShow` in one apply. `editor.state` is stale there when
    // another plugin appends a transaction to the keystroke that opened the menu.
    let wasActive = false

    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey: slashMenuPluginKey,
        char: '/',
        // Cross-mark boundary guard lives in `canOpenSlashMenu`.
        // `allowSpaces: false` + `allowToIncludeChar: false` dismisses cleanly on space or `/usr/bin`.
        allowedPrefixes: null,
        startOfLine: false,
        allowSpaces: false,
        allowToIncludeChar: false,
        decorationClass: 'slash-menu-query',
        // Not the default `is-empty`: the pad placeholder paints `.is-empty::before`.
        decorationEmptyClass: 'slash-menu-query--empty',
        flip: false,
        floatingUi: { strategy: 'fixed', middleware: visualViewportMiddleware },
        allow: ({ editor, state, range, isActive }) => {
          wasActive = Boolean(isActive)
          return canOpenSlashMenu(editor, range, state)
        },
        // An open menu stays open. A closed one opens only for a `/` typed here, else a
        // peer's edit or caret move brings a dismissed menu back.
        shouldShow: ({ range, transaction }) =>
          wasActive || typedTriggerAt(transaction, range.from),
        items: ({ editor, query }) => {
          const pluginState = slashMenuPluginKey.getState(editor.state)
          const range = pluginState?.active ? pluginState.range : undefined
          return filterSlashItems(editor, query, range)
        },
        command: ({ editor, range, props: item }) => {
          if (!executeSlashItem(editor, range, item)) {
            exitSuggestion(editor.view, slashMenuPluginKey)
          }
        },
        render: () => createSlashMenuRenderer(slashMenuPluginKey)
      })
    ]
  }
})
