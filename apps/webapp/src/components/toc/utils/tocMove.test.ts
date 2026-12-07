import { authStore, NO_DOCUMENT, useStore } from '@stores'
import { type Editor, getSchema } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Heading from '@tiptap/extension-heading'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import type { ProviderStatus, TocDropTarget } from '@types'

import { isTocMoveLocked, isTocMoveOffline, planTocMove } from './tocMove'

const HeadingWithTocId = Heading.extend({
  addAttributes() {
    return { ...this.parent?.(), 'toc-id': { default: null } }
  }
})
const schema = getSchema([Document, Paragraph, Text, HeadingWithTocId])

const makeEditor = (isEditable = true): Editor => {
  const doc = schema.nodeFromJSON({
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1, 'toc-id': 'title' },
        content: [{ type: 'text', text: 'Title' }]
      },
      {
        type: 'heading',
        attrs: { level: 2, 'toc-id': 'a' },
        content: [{ type: 'text', text: 'A' }]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'a0' }] },
      {
        type: 'heading',
        attrs: { level: 2, 'toc-id': 'b' },
        content: [{ type: 'text', text: 'B' }]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'b0' }] }
    ]
  })
  return { isDestroyed: false, isEditable, state: { doc } } as unknown as Editor
}

const TARGET_BEFORE_A: TocDropTarget = { kind: 'gap', upperId: 'title', lowerId: 'a' }

describe('tocMove offline guard', () => {
  const resetWorkspace = () => {
    authStore.setState({ profile: null })
    useStore.getState().setWorkspaceSettings({
      metadata: NO_DOCUMENT,
      providerStatus: 'saved',
      authorizedScope: null
    })
  }

  beforeEach(resetWorkspace)
  afterEach(resetWorkspace)

  it.each<ProviderStatus>(['offline', 'unauthenticated'])(
    'keeps isTocMoveLocked false and refuses planTocMove when providerStatus is %s',
    (status) => {
      const editor = makeEditor(true)
      useStore.getState().setWorkspaceSetting('providerStatus', status)

      // HeadingIdRepair and canDeleteSection rely on isTocMoveLocked staying false when disconnected.
      expect(isTocMoveLocked(editor)).toBe(false)
      expect(isTocMoveOffline()).toBe(true)
      expect(isTocMoveOffline(status)).toBe(true)
      expect(planTocMove(editor, 'b', TARGET_BEFORE_A)).toEqual({ ok: false, reason: 'offline' })
    }
  )

  it.each<ProviderStatus>(['saved', 'synced', 'saving'])(
    'allows planTocMove when providerStatus is %s',
    (status) => {
      const editor = makeEditor(true)
      useStore.getState().setWorkspaceSetting('providerStatus', status)

      expect(isTocMoveLocked(editor)).toBe(false)
      expect(isTocMoveOffline()).toBe(false)
      expect(isTocMoveOffline(status)).toBe(false)
      expect(planTocMove(editor, 'b', TARGET_BEFORE_A)?.ok).toBe(true)
    }
  )

  it('keeps durable locks blocked in both isTocMoveLocked and planTocMove', () => {
    const editableEditor = makeEditor(true)
    useStore.getState().setWorkspaceSetting('providerStatus', 'error')
    expect(isTocMoveLocked(editableEditor)).toBe(true)
    expect(planTocMove(editableEditor, 'b', TARGET_BEFORE_A)).toEqual({
      ok: false,
      reason: 'locked'
    })

    useStore.getState().setWorkspaceSetting('providerStatus', 'saved')
    const readOnlyEditor = makeEditor(false)
    expect(isTocMoveLocked(readOnlyEditor)).toBe(true)
    expect(planTocMove(readOnlyEditor, 'b', TARGET_BEFORE_A)).toEqual({
      ok: false,
      reason: 'locked'
    })
  })
})
