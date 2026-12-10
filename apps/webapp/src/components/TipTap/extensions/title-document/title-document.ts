import type { Editor, JSONContent, MarkdownRendererHelpers } from '@tiptap/core'
import { Node } from '@tiptap/core'
import { Fragment, type ResolvedPos, Slice } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'

export interface TitleDocumentOptions {
  /** When false (read-only History snapshots), leave legacy H2-first docs untouched. */
  editable: boolean
}

/**
 * Title-first document. `enforceH1Title` resets any level change on the first
 * node back to H1. `titlePasteHandler` promotes a non-heading first block on
 * select-all paste, so a full-document paste can never drop the title.
 */
export const TitleDocument = Node.create<TitleDocumentOptions>({
  name: 'doc',
  topNode: true,
  content: 'heading block*',

  addOptions() {
    return {
      editable: true
    }
  },

  renderMarkdown: (node: JSONContent, helpers: MarkdownRendererHelpers) => {
    if (!node.content?.length) return ''
    return helpers.renderChildren(node.content, '\n\n')
  },

  addProseMirrorPlugins() {
    if (!this.options.editable) return []

    return [
      new Plugin({
        key: new PluginKey('enforceH1Title'),
        appendTransaction: (_transactions, _oldState, newState) => {
          const { firstChild } = newState.doc
          if (firstChild?.type.name === 'heading' && firstChild.attrs.level !== 1) {
            return newState.tr.setNodeMarkup(0, undefined, {
              ...firstChild.attrs,
              level: 1
            })
          }
          return null
        }
      }),

      new Plugin({
        key: new PluginKey('titlePasteHandler'),
        props: {
          handlePaste: (view, _event, slice) => {
            const { state } = view

            if (state.selection.from !== 0 || slice.openStart > 0) {
              return false
            }

            const firstNode = slice.content.firstChild
            if (!firstNode || firstNode.type.name === 'heading') {
              return false
            }

            const headingType = state.schema.nodes.heading

            const content = firstNode.isTextblock
              ? firstNode.content
              : firstNode.textContent
                ? Fragment.from(state.schema.text(firstNode.textContent))
                : Fragment.empty

            const heading = headingType.create({ level: 1 }, content)

            const newSlice = new Slice(
              Fragment.from(heading).append(slice.content.cut(firstNode.nodeSize)),
              slice.openStart,
              slice.openEnd
            )

            view.dispatch(
              state.tr
                .replaceSelection(newSlice)
                .scrollIntoView()
                .setMeta('paste', true)
                .setMeta('uiEvent', 'paste')
            )
            return true
          }
        }
      })
    ]
  }
})

/** Title is the first top-level node (`TitleDocument` is heading then blocks). */
export const isTitlePos = ($pos: ResolvedPos): boolean => $pos.before(1) === 0

export const isTitleSelected = (editor: Editor): boolean => isTitlePos(editor.state.selection.$from)
