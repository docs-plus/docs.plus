import { popoverPanelClassName } from '@components/ui/Popover'
import { flip, shift, size } from '@floating-ui/dom'
import { useSheetStore } from '@stores'
import { type Editor, Extension } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'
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
  isSlashPhone,
  moveSlashSelection,
  pickSlashSelection,
  SLASH_LISTBOX_ID,
  type SlashItem,
  syncSlashSession
} from '../../slash/slashMenuCore'
import SlashMenuList from '../../slash/SlashMenuList'

const slashMenuPluginKey = new PluginKey('slashMenu')

const VIEWPORT_PAD = 8
const MAX_LIST_HEIGHT = 320

type SlashSuggestionProps = SuggestionProps<SlashItem, SlashItem>

// Floating UI 1.8 reads the 'viewport' root boundary from window.visualViewport,
// so pinch zoom and the Safari keyboard size the list, not the layout viewport.
const visualViewportMiddleware = [
  flip({ rootBoundary: 'viewport', padding: VIEWPORT_PAD }),
  shift({ rootBoundary: 'viewport', padding: VIEWPORT_PAD }),
  size({
    rootBoundary: 'viewport',
    padding: VIEWPORT_PAD,
    apply({ availableHeight, elements }) {
      elements.floating.style.maxHeight = `${Math.max(120, Math.min(MAX_LIST_HEIGHT, availableHeight))}px`
    }
  })
]

function createSlashMenuRenderer(pluginKey: PluginKey) {
  let component: ReactRenderer | null = null
  let unmount: (() => void) | null = null
  let stopSheetSync: (() => void) | null = null
  let editor: Editor | null = null

  const sync = (props: SlashSuggestionProps) => {
    syncSlashSession({
      query: props.query,
      items: props.items,
      pick: (item) => props.command(item),
      loading: props.loading
    })
  }

  return {
    onStart: (props: SlashSuggestionProps) => {
      editor = props.editor
      editor.view.dom.setAttribute('aria-controls', SLASH_LISTBOX_ID)
      sync(props)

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
          'w-auto min-w-[11rem] overflow-y-auto overscroll-contain'
        )
      })
      component.element.setAttribute('data-testid', 'slash-menu-popup')
      unmount = props.mount(component.element as HTMLElement)
    },

    onUpdate: (props: SlashSuggestionProps) => sync(props),

    onKeyDown: ({ event }: SuggestionKeyDownProps) => {
      if (event.key === 'ArrowDown') return moveSlashSelection(1)
      if (event.key === 'ArrowUp') return moveSlashSelection(-1)
      if (event.key === 'Enter') return pickSlashSelection()
      return false
    },

    onExit: () => {
      stopSheetSync?.()
      stopSheetSync = null
      const sheets = useSheetStore.getState()
      if (sheets.activeSheet === 'slashMenu') sheets.closeSheet()
      unmount?.()
      unmount = null
      component?.destroy()
      component = null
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
 * Pad-only `/` insert list (issue #251). It opens only when the whole textblock is the
 * `/query`, so a `/` in a URL, a path or after text stays text. Title, code blocks,
 * the Editing lock, desktop Viewing / Read full screen, and a read-only editor never open it.
 */
export const SlashMenu = Extension.create({
  name: 'slashMenu',
  // Above list, heading and Enter keymaps, so arrows and Enter drive the open list.
  priority: 200,

  addProseMirrorPlugins() {
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey: slashMenuPluginKey,
        char: '/',
        // No spaces: a line like `/usr/bin is…` must close the list at the first space.
        allowedPrefixes: null,
        startOfLine: true,
        decorationClass: 'slash-menu-query',
        // Not the default `is-empty`: the pad placeholder paints `.is-empty::before`.
        decorationEmptyClass: 'slash-menu-query--empty',
        flip: false,
        floatingUi: { strategy: 'fixed', middleware: visualViewportMiddleware },
        allow: ({ editor, state, range }) => canOpenSlashMenu(editor, range, state),
        items: ({ editor, query }) => filterSlashItems(editor, query),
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
