import * as toast from '@components/toast'
import { openConfirmDialog } from '@components/ui/dialogs/ConfirmDialog'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import { useStore } from '@stores'
import type { Editor } from '@tiptap/core'
import type { TocOutlineNode } from '@types'
import { copyLinkToClipboard } from '@utils/clipboard'
import { arriveAtHeading, scrollToHeading } from '@utils/padHeadingNavigation'

import { findHeadingText } from '../utils/findHeadingText'
import { outlineOf } from '../utils/outline'
import { isTocMoveLocked } from '../utils/tocMove'

function editorOrNull() {
  return useStore.getState().settings.editor.instance
}

/**
 * The one delete rule, for the menu row and the confirm step.
 * The Title's section runs to the next H1 or the doc end, so deleting it could empty the pad.
 */
function deletableSection(
  editor: Editor | null | undefined,
  headingId: string
): TocOutlineNode | null {
  if (!editor || editor.isDestroyed || isTocMoveLocked(editor)) return null
  const node = outlineOf(editor.state.doc).find((n) => n.id === headingId)
  return node && !node.isTitle ? node : null
}

export const canDeleteSection = (editor: Editor | null | undefined, headingId: string): boolean =>
  deletableSection(editor, headingId) !== null

/**
 * Reads the editor at confirm time, not at open, so it acts on the live instance.
 * tr.delete mutates even a non-editable editor, so the lock check must happen here.
 */
function removeSectionNow(headingId: string): void {
  const editor = editorOrNull()
  const node = deletableSection(editor, headingId)
  if (!editor || !node) return
  editor.view.dispatch(editor.state.tr.delete(node.pos, node.sectionTo))
}

/** Call-time getState — one stable object, no per-row subscriptions. */
export const tocActions = {
  /** TOC navigate: URL h/id + unfold/scroll with spy lock. Optional headingChat.open — never focusComposer. */
  navigateToHeading(headingId: string, options?: { openChat?: boolean }): void {
    const editor = editorOrNull()
    if (!editor || editor.isDestroyed) return
    void padUrl.go({ kind: 'heading', headingId })
    arriveAtHeading(headingId)
    if (options?.openChat) {
      headingChat.open({ kind: 'heading', headingId, toggle: false })
    }
  },

  /** Doc-title row: scroll to first H1 toc-id (or top of pad) + URL/chat for workspace channel. */
  navigateToDocTitle(options: { openChat?: boolean } = {}): void {
    const editor = editorOrNull()
    const titleId =
      (editor && !editor.isDestroyed
        ? outlineOf(editor.state.doc).find((n) => n.isTitle)?.id
        : undefined) ??
      document.querySelector('.ProseMirror h1[data-toc-id]')?.getAttribute('data-toc-id') ??
      null

    if (titleId) {
      scrollToHeading(titleId, { behavior: 'smooth', block: 'start', lockSpy: true })
    } else {
      const wrapper = document.querySelector<HTMLElement>('.editorWrapper')
      if (wrapper) wrapper.scrollTop = 0
    }

    const workspaceId = useStore.getState().settings.metadata.documentId
    if (!workspaceId) return

    void padUrl.go({ kind: 'heading', headingId: workspaceId })
    if (options.openChat) {
      headingChat.open({ kind: 'heading', headingId: workspaceId, toggle: false })
    }
  },

  async copyLink(headingId: string, kind: 'heading' | 'chat' = 'heading'): Promise<void> {
    if (!headingId) return

    const url =
      kind === 'chat'
        ? padUrl.link({ kind: 'chat', linkId: headingId })
        : padUrl.link({ kind: 'heading', headingId })
    const success = await copyLinkToClipboard(url)
    if (success) {
      toast.Success(kind === 'chat' ? 'Chat link copied' : 'Section link copied')
    } else {
      toast.Error('Failed to copy link')
    }
  },

  focusSection(headingId: string): void {
    const editor = editorOrNull()
    if (!headingId || !editor || editor.isDestroyed) return

    const headingText = findHeadingText(editor, headingId)
    if (!headingText) return

    void padUrl.go({ kind: 'focus', headingId, term: headingText })
  },

  deleteSection(headingId: string): void {
    if (!headingId) return
    openConfirmDialog({
      title: 'Delete this section?',
      body: 'This removes the heading and everything under it.',
      confirmLabel: 'Delete section',
      onConfirm: () => removeSectionNow(headingId)
    })
  }
}
