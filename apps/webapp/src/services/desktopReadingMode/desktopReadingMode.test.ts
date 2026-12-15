import {
  createHeadingFoldPlugin,
  getFoldedIds,
  hasFoldOverride
} from '@components/TipTap/extensions/heading-fold'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import {
  canDesktopEditorBeEditable,
  createBrowserFullscreenController,
  enterFullReadMode,
  exitFullReadMode,
  type FullscreenDocument,
  handleFullReadFullscreenChange,
  persistPadMode,
  readPersistedPadMode,
  resolveFullReadSectionState,
  resolveFullReadStepTarget,
  selectDesktopEditorEditable,
  selectIsDesktopViewingMode
} from '@services/desktopReadingMode'
import { padOverlays } from '@services/padOverlays'
import { authStore, useChatWindowsStore, useStore, type Workspace } from '@stores'
import { getSchema } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Heading from '@tiptap/extension-heading'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { EditorState } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import type { TocOutlineNode } from '@types'
import {
  canCommentInDocument,
  selectCanComment,
  selectDocumentEditingLocked
} from '@utils/documentAccessPolicy'

import { PAD_MODE_STORAGE_PREFIX } from './editability'

const ME = 'user-me'
type AuthState = ReturnType<typeof authStore.getState>
const fakeProfile = (id: string) => ({ id }) as NonNullable<AuthState['profile']>

const TocHeading = Heading.extend({
  addAttributes() {
    return { ...this.parent?.(), 'toc-id': { default: null } }
  }
})
const schema = getSchema([Document, Paragraph, Text, TocHeading])

function makeTocSections(ids: string[]): TocOutlineNode[] {
  return ids.map((id, i) => ({
    id,
    level: i === 0 ? 1 : 2,
    text: `Heading ${id}`,
    pos: i * 10,
    sectionTo: (i + 1) * 10,
    parentId: i === 0 ? null : ids[0],
    index: i,
    isTitle: i === 0
  }))
}

function makeFakeEditorWithFold(initialFoldedIds: string[]) {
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
        content: [{ type: 'text', text: 'Alpha' }]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'Alpha body' }] },
      {
        type: 'heading',
        attrs: { level: 2, 'toc-id': 'b' },
        content: [{ type: 'text', text: 'Beta' }]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'Beta body' }] }
    ]
  })
  const view = new EditorView(document.createElement('div'), {
    state: EditorState.create({
      doc,
      plugins: [
        createHeadingFoldPlugin({
          documentId: 'full-read-test',
          initialFoldedIds: new Set(initialFoldedIds)
        })
      ]
    })
  })
  let destroyed = false
  const editor = {
    get isDestroyed() {
      return destroyed
    },
    view,
    get state() {
      return view.state
    }
  }
  return {
    editor,
    destroy: () => {
      destroyed = true
      view.destroy()
    }
  }
}

function makeFakeFullscreenDoc(options: { hasDomModal?: boolean } = {}) {
  let fsEl: Element | null = null
  const rootEl = document.createElement('div')
  const stageEl = document.createElement('div')
  const requestRoot = jest.fn(async () => {
    fsEl = rootEl
  })
  const requestStage = jest.fn(async () => {
    fsEl = stageEl
  })
  const exitFullscreen = jest.fn(async () => {
    fsEl = null
  })

  const doc: FullscreenDocument = {
    get fullscreenElement() {
      return fsEl
    },
    documentElement: { requestFullscreen: requestRoot },
    exitFullscreen,
    querySelector: () => (options.hasDomModal ? document.createElement('dialog') : null)
  }

  return {
    doc,
    stageTarget: { requestFullscreen: requestStage },
    requestRoot,
    requestStage,
    exitFullscreen,
    setFullscreenElement: (el: Element | null) => {
      fsEl = el
    }
  }
}

describe('desktopReadingMode — Axis 1 vs Axis 2 precedence & per-doc persistence', () => {
  const initialAuth = authStore.getState()
  const initialWorkspace = useStore.getState().settings

  afterEach(() => {
    authStore.setState(initialAuth)
    useStore.setState({ settings: initialWorkspace })
    window.localStorage.removeItem(`${PAD_MODE_STORAGE_PREFIX}doc-a`)
    window.localStorage.removeItem(`${PAD_MODE_STORAGE_PREFIX}doc-b`)
  })

  it('keeps Axis 1 lock and commenting independent of padMode while gating desktop editability', () => {
    authStore.setState({ profile: fakeProfile(ME), session: null })
    useStore.getState().setWorkspaceSettings({
      metadata: {
        documentId: 'doc-a',
        ownerId: ME,
        effectiveRole: 'owner'
      } as Workspace['metadata'],
      providerStatus: 'saved',
      authorizedScope: null,
      accessRemoved: false,
      padMode: 'viewing',
      editor: { ...initialWorkspace.editor, isMobile: false }
    })

    const settings = useStore.getState().settings
    expect(selectDocumentEditingLocked(settings, ME)).toBe(false)
    expect(selectIsDesktopViewingMode(settings, ME)).toBe(true)
    expect(selectDesktopEditorEditable(settings, ME)).toBe(false)
    expect(canDesktopEditorBeEditable()).toBe(false)
    expect(selectCanComment(settings, ME)).toBe(true)
    expect(canCommentInDocument()).toBe(true)

    // Transient Axis 1 lock flip never clears padMode; recovering restores Viewing mode.
    useStore.getState().setWorkspaceSetting('providerStatus', 'error')
    expect(useStore.getState().settings.padMode).toBe('viewing')
    expect(selectDocumentEditingLocked(useStore.getState().settings, ME)).toBe(true)
    expect(selectIsDesktopViewingMode(useStore.getState().settings, ME)).toBe(false)
    expect(canDesktopEditorBeEditable()).toBe(false)

    useStore.getState().setWorkspaceSetting('providerStatus', 'saved')
    expect(useStore.getState().settings.padMode).toBe('viewing')
    expect(selectIsDesktopViewingMode(useStore.getState().settings, ME)).toBe(true)
    expect(canDesktopEditorBeEditable()).toBe(false)

    // Mobile ignores desktop padMode so EditFAB/keyboard flow stays untouched.
    useStore.getState().setWorkspaceEditorSetting('isMobile', true)
    expect(selectIsDesktopViewingMode(useStore.getState().settings, ME)).toBe(false)
    expect(canDesktopEditorBeEditable()).toBe(true)
  })

  it('persists Viewing mode per document id and clears storage back to editing', () => {
    expect(readPersistedPadMode('doc-a')).toBe('editing')
    persistPadMode('doc-a', 'viewing')
    expect(readPersistedPadMode('doc-a')).toBe('viewing')
    expect(readPersistedPadMode('doc-b')).toBe('editing')

    persistPadMode('doc-a', 'editing')
    expect(readPersistedPadMode('doc-a')).toBe('editing')
    expect(window.localStorage.getItem(`${PAD_MODE_STORAGE_PREFIX}doc-a`)).toBeNull()
  })

  it('locks desktop editability during session-only fullRead without mutating Axis 1 lock or padMode', () => {
    authStore.setState({ profile: fakeProfile(ME), session: null })
    useStore.getState().setWorkspaceSettings({
      metadata: {
        documentId: 'doc-a',
        ownerId: ME,
        effectiveRole: 'owner'
      } as Workspace['metadata'],
      providerStatus: 'saved',
      authorizedScope: null,
      accessRemoved: false,
      padMode: 'editing',
      fullRead: true,
      editor: { ...initialWorkspace.editor, isMobile: false }
    })

    const active = useStore.getState().settings
    expect(selectDocumentEditingLocked(active, ME)).toBe(false)
    expect(selectDesktopEditorEditable(active, ME)).toBe(false)
    expect(canDesktopEditorBeEditable()).toBe(false)
    expect(active.padMode).toBe('editing')

    // Exiting fullRead restores prior Editing mode intact.
    useStore.getState().setWorkspaceSetting('fullRead', false)
    expect(useStore.getState().settings.padMode).toBe('editing')
    expect(canDesktopEditorBeEditable()).toBe(true)

    // Entering and exiting fullRead while in Viewing mode preserves Viewing mode intact.
    useStore.getState().setWorkspaceSetting('padMode', 'viewing')
    useStore.getState().setWorkspaceSetting('fullRead', true)
    expect(canDesktopEditorBeEditable()).toBe(false)
    useStore.getState().setWorkspaceSetting('fullRead', false)
    expect(useStore.getState().settings.padMode).toBe('viewing')
    expect(canDesktopEditorBeEditable()).toBe(false)
  })
})

describe('desktopReadingMode — browser fullscreen coordinator (2-owner seam)', () => {
  it('enforces owner-scoped exit so Present QR closing never exits Read full screen fullscreen', async () => {
    const fake = makeFakeFullscreenDoc()
    const fs = createBrowserFullscreenController(fake.doc)

    // Read full screen acquires browser fullscreen.
    expect(await fs.acquire('full-read')).toBe(true)
    expect(fs.owns('full-read')).toBe(true)
    expect(fs.owns('present-qr')).toBe(false)
    expect(fs.isActive()).toBe(true)

    // Present QR opens atop Read full screen: must NOT hijack ownership.
    expect(await fs.acquire('present-qr', fake.stageTarget)).toBe(false)
    expect(fake.requestStage).not.toHaveBeenCalled()
    expect(fs.owns('full-read')).toBe(true)
    expect(fs.owns('present-qr')).toBe(false)

    // Closing Present QR releases 'present-qr' only — Read full screen stays fullscreen!
    await fs.release('present-qr')
    expect(fake.exitFullscreen).not.toHaveBeenCalled()
    expect(fs.owns('full-read')).toBe(true)
    expect(fs.isActive()).toBe(true)

    // Exiting Read full screen exits fullscreen cleanly.
    await fs.release('full-read')
    expect(fake.exitFullscreen).toHaveBeenCalledTimes(1)
    expect(fs.owns('full-read')).toBe(false)
    expect(fs.isActive()).toBe(false)

    // Outside Read full screen, Present QR acquires and releases its own fullscreen.
    expect(await fs.acquire('present-qr', fake.stageTarget)).toBe(true)
    expect(fs.owns('present-qr')).toBe(true)
    await fs.release('present-qr')
    expect(fake.exitFullscreen).toHaveBeenCalledTimes(2)
    expect(fs.owns('present-qr')).toBe(false)
  })

  it('unwinds fullscreen cleanly if the owner releases while requestFullscreen() is still in flight', async () => {
    let fsEl: Element | null = null
    let resolveRequest!: () => void
    const exitFullscreen = jest.fn(async () => {
      fsEl = null
    })
    const doc: FullscreenDocument = {
      get fullscreenElement() {
        return fsEl
      },
      documentElement: {
        requestFullscreen: () =>
          new Promise<void>((resolve) => {
            resolveRequest = () => {
              fsEl = document.createElement('div')
              resolve()
            }
          })
      },
      exitFullscreen
    }

    const fs = createBrowserFullscreenController(doc)
    const acquirePromise = fs.acquire('full-read')
    expect(fs.owns('full-read')).toBe(true)

    // Owner releases BEFORE requestFullscreen() settles.
    await fs.release('full-read')
    expect(fs.owns('full-read')).toBe(false)
    expect(exitFullscreen).not.toHaveBeenCalled()

    // Now the stale requestFullscreen() resolves: controller immediately exits fullscreen.
    resolveRequest()
    expect(await acquirePromise).toBe(false)
    expect(exitFullscreen).toHaveBeenCalledTimes(1)
    expect(fs.owns('full-read')).toBe(false)
  })
})

describe('desktopReadingMode — fullRead section stepping, fold override & modal-first Esc', () => {
  const initialWorkspace = useStore.getState().settings

  beforeEach(() => {
    useStore.setState({ settings: initialWorkspace })
    useStore.getState().setWorkspaceSettings({
      padMode: 'viewing',
      fullRead: false,
      accessRemoved: false,
      editor: { ...initialWorkspace.editor, isMobile: false }
    })
    useChatWindowsStore.getState().resetAll()
    desktopPadGeometryActions.syncChatOpen(false)
  })

  afterEach(() => {
    exitFullReadMode({ announce: false, skipFullscreenExit: true })
    useStore.setState({ settings: initialWorkspace })
    useChatWindowsStore.getState().resetAll()
    desktopPadGeometryActions.syncChatOpen(false)
  })

  it('anchors section stepping on focusedHeadingId so live Yjs inserts and deletes never mis-index', () => {
    const initial = makeTocSections(['title', 'a', 'b'])
    expect(resolveFullReadSectionState(initial, 'a')).toMatchObject({
      index: 1,
      count: 3,
      hasPrev: true,
      hasNext: true
    })
    expect(resolveFullReadStepTarget(initial, 'a', 1)?.id).toBe('b')
    expect(resolveFullReadStepTarget(initial, 'a', -1)?.id).toBe('title')
    expect(resolveFullReadStepTarget(initial, 'b', 1)).toBeNull()
    expect(resolveFullReadStepTarget(initial, 'title', -1)).toBeNull()

    // Remote collaborator inserts two headings ahead of 'a': 'a' stays anchored at index 3 / 5.
    const afterRemoteInsert = makeTocSections(['title', 'x1', 'x2', 'a', 'b'])
    expect(resolveFullReadSectionState(afterRemoteInsert, 'a')).toMatchObject({
      index: 3,
      count: 5,
      hasPrev: true,
      hasNext: true
    })
    expect(resolveFullReadStepTarget(afterRemoteInsert, 'a', -1)?.id).toBe('x2')
    expect(resolveFullReadStepTarget(afterRemoteInsert, 'a', 1)?.id).toBe('b')

    // Remote collaborator deletes the focused heading 'a': safely falls back to index 0.
    const afterRemoteDelete = makeTocSections(['title', 'x1', 'b'])
    expect(resolveFullReadSectionState(afterRemoteDelete, 'a')).toMatchObject({
      index: 0,
      count: 3,
      hasPrev: false,
      hasNext: true
    })
    expect(resolveFullReadStepTarget(afterRemoteDelete, 'a', 1)?.id).toBe('x1')
    expect(resolveFullReadSectionState([], 'a')).toEqual({
      index: -1,
      count: 0,
      current: null,
      hasPrev: false,
      hasNext: false
    })
  })

  it('steps Full Chat down on entry, applies and clears the full-read fold override without mutating baseFolded, and preserves padMode', () => {
    const { editor, destroy } = makeFakeEditorWithFold(['a'])
    const fake = makeFakeFullscreenDoc()
    const fs = createBrowserFullscreenController(fake.doc)
    try {
      useStore.getState().setWorkspaceEditorSetting('instance', editor)
      useChatWindowsStore.getState().openDocked({ headingId: 'a', documentId: 'full-read-test' })
      desktopPadGeometryActions.syncChatOpen(true, 'full')
      expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('full')
      expect([...getFoldedIds(editor.state)]).toEqual(['a'])

      expect(enterFullReadMode({ fullscreen: fs })).toBe(true)
      expect(useStore.getState().settings.fullRead).toBe(true)
      expect(useStore.getState().settings.padMode).toBe('viewing')
      expect(useDesktopPadGeometry.getState().effectiveLayout).not.toBe('full')
      expect(hasFoldOverride(editor.state, 'full-read')).toBe(true)
      expect([...getFoldedIds(editor.state)]).toEqual([])

      expect(exitFullReadMode({ fullscreen: fs })).toBe(true)
      expect(useStore.getState().settings.fullRead).toBe(false)
      expect(useStore.getState().settings.padMode).toBe('viewing')
      expect(hasFoldOverride(editor.state, 'full-read')).toBe(false)
      expect([...getFoldedIds(editor.state)]).toEqual(['a'])
    } finally {
      destroy()
    }
  })

  it('keeps fullRead open when browser fullscreen exits while a modal (registry or native dialog) is open, and exits otherwise', async () => {
    const { editor, destroy } = makeFakeEditorWithFold([])
    try {
      useStore.getState().setWorkspaceEditorSetting('instance', editor)

      // 1) Registered modal overlay blocks fullscreen-exit from leaving fullRead.
      const fake1 = makeFakeFullscreenDoc()
      const fs1 = createBrowserFullscreenController(fake1.doc)
      expect(enterFullReadMode({ fullscreen: fs1 })).toBe(true)
      await Promise.resolve()

      const unregModal = padOverlays.register({ layer: 'modal' })
      fake1.setFullscreenElement(null)
      expect(handleFullReadFullscreenChange({ fullscreen: fs1, doc: fake1.doc })).toBe(false)
      expect(useStore.getState().settings.fullRead).toBe(true)
      unregModal()

      exitFullReadMode({ announce: false, skipFullscreenExit: true, fullscreen: fs1 })

      // 2) Native DOM modal (<dialog open> / [aria-modal="true"]) safety net also keeps fullRead open.
      const fake2 = makeFakeFullscreenDoc({ hasDomModal: true })
      const fs2 = createBrowserFullscreenController(fake2.doc)
      expect(enterFullReadMode({ fullscreen: fs2 })).toBe(true)
      await Promise.resolve()

      fake2.setFullscreenElement(null)
      expect(handleFullReadFullscreenChange({ fullscreen: fs2, doc: fake2.doc })).toBe(false)
      expect(useStore.getState().settings.fullRead).toBe(true)

      exitFullReadMode({ announce: false, skipFullscreenExit: true, fullscreen: fs2 })

      // 3) No modal active: browser fullscreen Esc exits fullRead cleanly.
      const fake3 = makeFakeFullscreenDoc()
      const fs3 = createBrowserFullscreenController(fake3.doc)
      expect(enterFullReadMode({ fullscreen: fs3 })).toBe(true)
      await Promise.resolve()

      fake3.setFullscreenElement(null)
      expect(handleFullReadFullscreenChange({ fullscreen: fs3, doc: fake3.doc })).toBe(true)
      expect(useStore.getState().settings.fullRead).toBe(false)
    } finally {
      destroy()
    }
  })
})
