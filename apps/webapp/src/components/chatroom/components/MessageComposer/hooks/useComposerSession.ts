import { sendCommentMessage, updateMessage } from '@api'
import { composerEditorRegistry } from '@components/chatroom/services/composerEditorRegistry'
import {
  type ComposerAttachment,
  composerAttachmentKey,
  selectComposerAttachmentsByKey,
  useComposerAttachmentsStore
} from '@components/chatroom/stores/composerAttachmentsStore'
import { probeChatMediaObjectMissing } from '@components/chatroom/utils/chatMediaStorageReadiness'
import { composerSendGate } from '@components/chatroom/utils/composerSendGate'
import { parseMessageMedias } from '@components/chatroom/utils/messageMediaPaths'
import { openComposerSignIn } from '@components/chatroom/utils/openComposerSignIn'
import {
  dispatchOutboundChunk,
  ensureOutboundStorageReady,
  isAlreadyCapturedError,
  isFailedRowError,
  prepareOutboundContent
} from '@components/chatroom/utils/outboundMessagePipeline'
import * as toast from '@components/toast'
import {
  type ComposerState,
  discardComposerDraft,
  flushPendingWrites,
  getComposerState,
  setComposerState,
  syncComposerDraft
} from '@db/messageComposerDB'
import { pushDevice } from '@services/pushDevice'
import { useChatStore, useStore } from '@stores'
import type { Editor } from '@tiptap/react'
import { canCommentInDocument } from '@utils/documentAccessPolicy'
import { isOnlyEmoji } from '@utils/emojis'
import { captureUnknown } from '@utils/observability'
import { sanitizeChunk } from '@utils/sanitizeContent'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { ComposerAttachmentActions } from '../context/ComposerAttachmentActionsContext'
import { useComposerEmojiPanelStore } from '../stores/composerEmojiPanelStore'
import { isComposerLinkDialogOpen } from '../stores/composerLinkDialogStore'
import type {
  ComposerAttachmentDraft,
  ComposerSessionResult,
  UseComposerSessionArgs
} from '../types'
import { useComposerAttachments } from './useComposerAttachments'
import { useComposerModeEdge } from './useComposerModeEdge'
import { useTiptapEditor } from './useTiptapEditor'

const UPDATE_DEBOUNCE_MS = 150

const unwrapPostgrest = async <T extends { error: unknown }>(promise: Promise<T>): Promise<T> => {
  const response = await promise
  if (response.error) throw response.error
  return response
}

const readyAttachmentsToDraft = (attachments: ComposerAttachment[]): ComposerAttachmentDraft[] =>
  attachments
    .filter((entry) => entry.status === 'ready' && entry.item?.path && !entry.persisted)
    .map((entry) => ({
      id: entry.id,
      path: entry.item!.path!,
      name: entry.item!.name,
      size: entry.item!.size,
      type: entry.item!.type
    }))

const hydrateComposerAttachmentsFromDraft = (
  workspaceId: string,
  channelId: string,
  drafts: ComposerAttachmentDraft[]
) => {
  const key = composerAttachmentKey(workspaceId, channelId)
  const { setAttachments } = useComposerAttachmentsStore.getState()
  let added: ComposerAttachmentDraft[] = []
  // Merge by id, so a same-tab reopen keeps its entries and any upload that restarted.
  setAttachments(key, (prev) => {
    const known = new Set(prev.map((entry) => entry.id))
    added = drafts.filter((draft) => !known.has(draft.id))
    if (added.length === 0) return prev
    return [
      ...prev,
      ...added.map((draft) => ({
        id: draft.id,
        status: 'ready' as const,
        persisted: false,
        item: {
          path: draft.path,
          url: draft.path,
          type: draft.type,
          name: draft.name,
          size: draft.size
        }
      }))
    ]
  })
  // The daily orphan cleanup deletes draft uploads, so a saved row can outlive its upload.
  for (const draft of added) {
    void probeChatMediaObjectMissing(draft.path).then((missing) => {
      if (!missing) return
      setAttachments(key, (prev) =>
        prev.map((entry) =>
          entry.id === draft.id && entry.status === 'ready'
            ? { ...entry, status: 'expired' }
            : entry
        )
      )
    })
  }
}

const hydrateValidAttachmentDrafts = (
  workspaceId: string,
  channelId: string,
  draft: ComposerState | undefined | null
): string => {
  if (draft?.attachments?.length) {
    const rows = draft.attachments.filter((row): row is ComposerAttachmentDraft =>
      Boolean(row.id && row.path && row.type && typeof row.type === 'string')
    )
    if (rows.length > 0) hydrateComposerAttachmentsFromDraft(workspaceId, channelId, rows)
  }
  const draftKey = composerAttachmentKey(workspaceId, channelId)
  const liveAttachments = selectComposerAttachmentsByKey(draftKey)(
    useComposerAttachmentsStore.getState()
  )
  return JSON.stringify(readyAttachmentsToDraft(liveAttachments))
}

// The submit closure holds the modes of the render that began the send, so read the store.
const isComposerUntouched = (editor: Editor, channelId: string): boolean => {
  const memory = useChatStore.getState().workspaceSettings.channels.get(channelId)
  return (
    !editor.isDestroyed &&
    editor.isEmpty &&
    !memory?.replyMessageMemory &&
    !memory?.editMessageMemory &&
    !memory?.commentMessageMemory
  )
}

export const useComposerSession = ({
  windowId,
  channelId,
  workspaceId,
  user,
  contextSend,
  isMobile,
  surface,
  editorRef
}: UseComposerSessionArgs): ComposerSessionResult => {
  const userId = user?.id
  const isFloating = surface === 'floating'
  const isMobileEditor = useStore((state) => state.settings.editor.isMobile)
  const suppressAutoFocus = isMobile || isMobileEditor

  // Leaf-selector: subscribe to just this channel's settings row so unrelated
  // workspaceSettings.channels mutations don't rerender the composer.
  const channelSettings = useChatStore(
    (state) => state.workspaceSettings.channels.get(channelId) ?? null
  )
  const setEditMsgMemory = useChatStore((state) => state.setEditMessageMemory)
  const setReplyMsgMemory = useChatStore((state) => state.setReplyMessageMemory)
  const setCommentMsgMemory = useChatStore((state) => state.setCommentMessageMemory)

  const { replyMessageMemory, editMessageMemory, commentMessageMemory } = channelSettings || {}
  const { modeEdge, draftEdge } = useComposerModeEdge(channelSettings)

  const [hasText, setHasText] = useState(false)
  const [isEmojiOnly, setIsEmojiOnly] = useState(false)
  const [draftHydrated, setDraftHydratedState] = useState(false)

  const draftHydratedRef = useRef(false)
  const hydratedAttachmentsRef = useRef(false)
  const lastAttachmentDraftRef = useRef('[]')
  const hidDraftRef = useRef(false)
  const wasEditingRef = useRef(false)
  const updateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const draftWriteGenRef = useRef(0)
  const probingRef = useRef(false)
  const submitRef = useRef<(e?: { preventDefault?: () => void }) => Promise<void>>(async () => {})

  const setDraftHydrated = useCallback((hydrated: boolean) => {
    draftHydratedRef.current = hydrated
    setDraftHydratedState(hydrated)
  }, [])

  const syncEditorTextFlags = useCallback((ed: Editor) => {
    const text = ed.getText()
    setHasText(text.trim().length > 0)
    setIsEmojiOnly(isOnlyEmoji(text))
  }, [])

  const cancelPendingEditorDraftCapture = useCallback(() => {
    if (updateTimerRef.current) {
      clearTimeout(updateTimerRef.current)
      updateTimerRef.current = null
    }
  }, [])

  const invalidateDraftWrites = useCallback(() => {
    cancelPendingEditorDraftCapture()
    draftWriteGenRef.current += 1
  }, [cancelPendingEditorDraftCapture])

  const persistCurrentDraft = useCallback(
    (mode: 'debounced' | 'flush', ed: Editor) => {
      if (mode === 'flush') {
        cancelPendingEditorDraftCapture()
      }
      if (ed.isDestroyed) return

      if (!draftHydratedRef.current || !workspaceId || !channelId) return

      const memory = useChatStore.getState().workspaceSettings.channels.get(channelId)
      // Edit and comment text is not the unsent draft.
      if (memory?.editMessageMemory || memory?.commentMessageMemory) return

      const text = ed.getText()
      const html = ed.getHTML()
      const gen = ++draftWriteGenRef.current

      const write = (attachments?: ComposerState['attachments']) => {
        syncComposerDraft(workspaceId, channelId, {
          text,
          html,
          attachments: attachments && attachments.length > 0 ? attachments : undefined
        })
        if (mode === 'flush') flushPendingWrites()
      }

      // If saved IDB attachments were not hydrated yet (e.g., mounted in reply mode),
      // preserve the stored attachment list instead of overwriting with [].
      if (!hydratedAttachmentsRef.current) {
        // Flush any queued attachment write first so the read sees the latest saved row.
        flushPendingWrites()
        void getComposerState(workspaceId, channelId)
          .then((row) => {
            if (draftWriteGenRef.current !== gen) return
            write(row?.attachments)
          })
          .catch(() => {})
        return
      }

      const draftKey = composerAttachmentKey(workspaceId, channelId)
      const attachmentsState = useComposerAttachmentsStore.getState()
      const allDraft = selectComposerAttachmentsByKey(draftKey)(attachmentsState)
      // Reply-mode attachments never belong to the saved draft.
      const draftAttachments = memory?.replyMessageMemory
        ? allDraft.filter((a) => !(attachmentsState.modeAddedByKey[draftKey] ?? []).includes(a.id))
        : allDraft
      write(readyAttachmentsToDraft(draftAttachments))
    },
    [workspaceId, channelId, cancelPendingEditorDraftCapture]
  )

  const handleTextUpdate = useCallback(
    (ed: Editor) => {
      if (updateTimerRef.current) clearTimeout(updateTimerRef.current)
      updateTimerRef.current = setTimeout(() => {
        updateTimerRef.current = null
        if (ed.isDestroyed) return
        syncEditorTextFlags(ed)
        persistCurrentDraft('debounced', ed)
      }, UPDATE_DEBOUNCE_MS)
    },
    [persistCurrentDraft, syncEditorTextFlags]
  )

  const editor = useTiptapEditor({
    onSubmit: () => {
      void submitRef.current()
    },
    onTextUpdate: handleTextUpdate,
    workspaceId,
    channelId,
    windowId,
    submitOnEnter: !isMobile,
    isComposerMobile: isMobile
  })

  const {
    attachments,
    addFiles,
    removeAttachment,
    retryAttachment,
    clearAttachments,
    releaseSentAttachments,
    discardModeAttachments,
    loadExistingAttachments,
    flushRemovedPersistedStorage,
    cancelEditAttachments,
    hasUploadErrors,
    isUploading,
    readyAttachmentCount,
    getReadyAttachments,
    toggleAttachmentSpoiler
  } = useComposerAttachments({
    workspaceId,
    channelId,
    userId
  })

  useEffect(() => {
    if (!editor) return
    composerEditorRegistry.register(windowId, editor, () => persistCurrentDraft('flush', editor))
    return () => {
      composerEditorRegistry.unregister(windowId, editor)
    }
  }, [editor, windowId, persistCurrentDraft])

  // Cancel any pending debounced capture on unmount without invalidating an in-flight flush.
  useEffect(
    () => () => {
      cancelPendingEditorDraftCapture()
    },
    [cancelPendingEditorDraftCapture]
  )

  useEffect(() => {
    hydratedAttachmentsRef.current = false
    lastAttachmentDraftRef.current = '[]'
  }, [channelId, workspaceId])

  // Hydrate both text and attachments from one IDB read before flipping `draftHydrated(true)`
  // so no keystroke or writer effect can overwrite saved draft attachments with [].
  useEffect(() => {
    if (!editor || !workspaceId || !channelId) {
      setDraftHydrated(false)
      return
    }
    if (draftEdge.draftLoad === 'keep') {
      setDraftHydrated(true)
      return
    }

    setDraftHydrated(false)
    let cancelled = false
    getComposerState(workspaceId, channelId)
      .then((draft) => {
        if (cancelled || editor.isDestroyed) return
        const liveMemory = useChatStore.getState().workspaceSettings.channels.get(channelId)
        if (!liveMemory?.editMessageMemory && !liveMemory?.commentMessageMemory) {
          const content = draft?.html || draft?.text || ''
          if (content || draftEdge.draftLoad !== 'fill') {
            if (suppressAutoFocus || isFloating) editor.commands.setContent(content)
            else editor.chain().setContent(content).focus('end').run()
            syncEditorTextFlags(editor)
          }
        }
        // A comment shows the saved draft tiles, but its files never enter the saved draft.
        if (
          !hydratedAttachmentsRef.current &&
          !liveMemory?.editMessageMemory &&
          !liveMemory?.replyMessageMemory
        ) {
          hydratedAttachmentsRef.current = true
          lastAttachmentDraftRef.current = hydrateValidAttachmentDrafts(
            workspaceId,
            channelId,
            draft
          )
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setDraftHydrated(true)
      })

    return () => {
      cancelled = true
    }
  }, [
    editor,
    workspaceId,
    channelId,
    draftEdge,
    isFloating,
    suppressAutoFocus,
    setDraftHydrated,
    syncEditorTextFlags
  ])

  useEffect(() => {
    if (!editor || !editMessageMemory || editMessageMemory.channel_id !== channelId) return
    const content = editMessageMemory.html || editMessageMemory.content || ''
    if (suppressAutoFocus) editor.commands.setContent(content)
    else editor.chain().setContent(content).focus('start').run()
    syncEditorTextFlags(editor)
  }, [editor, editMessageMemory, channelId, suppressAutoFocus, syncEditorTextFlags])

  const skipAttachmentHydrate = modeEdge.to === 'edit' || modeEdge.to === 'reply'
  const skipAttachmentWrite = modeEdge.to !== 'none'

  // One-shot fallback for the `reply -> none` edge: mounting directly in reply skips
  // hydrating draft attachments, and leaving reply does not re-run `draftEdge`.
  useEffect(() => {
    if (!workspaceId || !channelId || skipAttachmentHydrate || !draftHydrated) return
    if (hydratedAttachmentsRef.current) return

    let cancelled = false
    getComposerState(workspaceId, channelId)
      .then((draft) => {
        if (cancelled) return
        // One read per mount. A later read merges the rows this composer saved, so it would bring
        // back a tile that the user removed since.
        hydratedAttachmentsRef.current = true
        lastAttachmentDraftRef.current = hydrateValidAttachmentDrafts(workspaceId, channelId, draft)
      })
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [channelId, draftHydrated, skipAttachmentHydrate, workspaceId])

  // Reads the live editor: the 150 ms state can still hold a caption that was just sent.
  useEffect(() => {
    // An edit or a comment ends with a load of the saved draft. A write before that load stores the
    // mode's text, or deletes the saved draft if Escape emptied the editor. Read the modes from the
    // store: this effect can run late, after a failed comment has put its text back.
    const memory = useChatStore.getState().workspaceSettings.channels.get(channelId)
    const hidesDraft = Boolean(memory?.editMessageMemory || memory?.commentMessageMemory)
    const endsHiddenDraft = hidDraftRef.current && !hidesDraft
    hidDraftRef.current = hidesDraft
    if (
      !workspaceId ||
      !channelId ||
      skipAttachmentWrite ||
      !draftHydrated ||
      !hydratedAttachmentsRef.current
    )
      return
    if (hidesDraft || endsHiddenDraft || !editor || editor.isDestroyed) return

    const readyDraft = readyAttachmentsToDraft(attachments)
    const fingerprint = JSON.stringify(readyDraft)
    if (fingerprint === lastAttachmentDraftRef.current) return
    lastAttachmentDraftRef.current = fingerprint

    draftWriteGenRef.current += 1
    const state: ComposerState = {
      text: editor.getText(),
      html: editor.getHTML(),
      attachments: readyDraft.length > 0 ? readyDraft : undefined
    }
    syncComposerDraft(workspaceId, channelId, state)
  }, [attachments, channelId, draftHydrated, editor, skipAttachmentWrite, workspaceId])

  useEffect(() => {
    if (editMessageMemory && editMessageMemory.channel_id === channelId) {
      wasEditingRef.current = true
      loadExistingAttachments(parseMessageMedias(editMessageMemory.medias))
      return
    }
    if (wasEditingRef.current) {
      wasEditingRef.current = false
      cancelEditAttachments()
    }
  }, [editMessageMemory, channelId, loadExistingAttachments, cancelEditAttachments])

  useEffect(() => {
    if (modeEdge.discardModeAdded) discardModeAttachments()
  }, [modeEdge, discardModeAttachments])

  useEffect(() => {
    if (!editor) return
    const dom = editor.view.dom
    const onPaste = (event: ClipboardEvent) => {
      if (!userId) return
      const files = event.clipboardData?.files
      if (!files?.length) return
      event.preventDefault()
      addFiles(files)
    }
    dom.addEventListener('paste', onPaste)
    return () => dom.removeEventListener('paste', onPaste)
  }, [addFiles, editor, userId])

  const isComment = modeEdge.to === 'comment'

  // Set on the live host, not through `editorProps`: the editor is built once per mount.
  useEffect(() => {
    const host = editorRef.current?.querySelector('.ProseMirror')
    if (!(host instanceof HTMLElement)) return
    host.setAttribute('inputmode', 'text')
    host.setAttribute('enterkeyhint', isMobile ? 'enter' : 'send')
    host.setAttribute('aria-label', isComment ? 'Add a comment' : 'Write a message')
  }, [editor, editorRef, isMobile, isComment])

  const isSubmittable = useCallback(() => {
    if (!user || !editor || !canCommentInDocument()) return false
    return composerSendGate({
      text: editor.getText(),
      readyAttachmentCount: getReadyAttachments().length,
      isUploading,
      hasUploadErrors
    })
  }, [user, editor, isUploading, hasUploadErrors, getReadyAttachments])

  const cleanupAfterSubmit = useCallback(() => {
    if (replyMessageMemory) setReplyMsgMemory(channelId, null)
    if (editMessageMemory) setEditMsgMemory(channelId, null)
    if (commentMessageMemory) setCommentMsgMemory(channelId, null)

    invalidateDraftWrites()
    // An edit save keeps the saved draft, and the end of the edit loads it back.
    if (workspaceId && channelId && !editMessageMemory) {
      void discardComposerDraft(workspaceId, channelId)
    }

    setHasText(false)
    setIsEmojiOnly(false)

    const panelOpen = useComposerEmojiPanelStore.getState().isOpen
    const linkDialogOpen = isComposerLinkDialogOpen()
    const shouldRefocus =
      !panelOpen &&
      !linkDialogOpen &&
      (isMobile || (editor != null && editor.view.dom.contains(document.activeElement)))

    if (shouldRefocus) editor?.chain().clearContent(true).focus('start').run()
    else editor?.chain().clearContent(true).run()
  }, [
    editor,
    replyMessageMemory,
    editMessageMemory,
    commentMessageMemory,
    channelId,
    workspaceId,
    setReplyMsgMemory,
    setEditMsgMemory,
    setCommentMsgMemory,
    invalidateDraftWrites,
    isMobile
  ])

  const runSubmit = useCallback(
    async (e?: { preventDefault?: () => void }) => {
      e?.preventDefault?.()

      if (!canCommentInDocument()) return
      if (!user) {
        openComposerSignIn(windowId)
        return
      }
      if (!isSubmittable() || !editor || probingRef.current) return

      const readyMedias = getReadyAttachments()
      const replyToId = editMessageMemory?.id ?? replyMessageMemory?.id ?? null
      const prepared = prepareOutboundContent(
        editor,
        readyMedias,
        editMessageMemory,
        commentMessageMemory,
        replyToId
      )

      if (!prepared.ok) {
        toast.Error(prepared.error)
        return
      }

      const clearEarly = prepared.shouldClearComposerEarly
      // Capture comment HTML synchronously before the storage probe so mid-probe edits/mode
      // changes cannot corrupt failed-comment restore.
      const unsentHtml = clearEarly && prepared.mode.kind === 'comment' ? editor.getHTML() : ''
      // The early clear deletes the saved draft, so a failed comment writes it back for a cancel.
      let savedDraftRead: ReturnType<typeof getComposerState> | null = null
      if (clearEarly && prepared.mode.kind === 'comment' && workspaceId) {
        // A keystroke from just before the comment began may still sit in the debounce.
        flushPendingWrites()
        savedDraftRead = getComposerState(workspaceId, channelId)
      }

      // Claim the sent files before the first await. A mode that ends during the probe or the
      // send deletes the uploads it added, so a file this send names must leave its list first.
      const draftKey = composerAttachmentKey(workspaceId, channelId)
      const unsentModeAddedIds = [
        ...(useComposerAttachmentsStore.getState().modeAddedByKey[draftKey] ?? [])
      ]
      const restoreAttachments = prepared.hasAttachments
        ? releaseSentAttachments(readyMedias)
        : null

      // The composer clears only after the probe, so a second press here would send a second copy.
      probingRef.current = true
      const [storageReady, savedDraft] = await Promise.all([
        ensureOutboundStorageReady(prepared),
        savedDraftRead
      ]).finally(() => {
        probingRef.current = false
      })
      if (!storageReady) {
        restoreAttachments?.()
        toast.Error('Attachments are still uploading. Wait a moment and try again.')
        return
      }
      if (!canCommentInDocument()) {
        restoreAttachments?.()
        return
      }

      const dispatchChunk = async (content: string, html: string, chunkIndex: number) => {
        await dispatchOutboundChunk(prepared, content, html, chunkIndex, {
          channelId,
          userId: user.id!,
          contextSend,
          updateMsg: (msgContent, msgHtml, messageId, options) =>
            unwrapPostgrest(updateMessage(msgContent, msgHtml, messageId, options)),
          sendComment: (msgContent, cid, uid, msgHtml, anchor, options) =>
            unwrapPostgrest(sendCommentMessage(msgContent, cid, uid, msgHtml, anchor, options)),
          flushRemovedPersistedStorage
        })
      }

      // An edit or comment started during the probe owns the editor now, so leave it alone.
      if (clearEarly) {
        const live = useChatStore.getState().workspaceSettings.channels.get(channelId)
        const modeChanged =
          (live?.editMessageMemory ?? null) !== (editMessageMemory ?? null) ||
          (live?.commentMessageMemory ?? null) !== (commentMessageMemory ?? null)
        if (!modeChanged) cleanupAfterSubmit()
        else if (workspaceId && !editMessageMemory) {
          invalidateDraftWrites()
          void discardComposerDraft(workspaceId, channelId)
        }
      }

      try {
        if (prepared.htmlChunks.length === 0) {
          await dispatchChunk(prepared.sanitizedText, prepared.sanitizedHtml, 0)
        } else {
          for (const [index, htmlChunk] of prepared.htmlChunks.entries()) {
            const textChunk = prepared.textChunks[index] ?? ''
            const { sanitizedHtmlChunk, sanitizedTextChunk } = sanitizeChunk(htmlChunk, textChunk)
            await dispatchChunk(sanitizedTextChunk, sanitizedHtmlChunk, index)
          }
        }
      } catch (error: unknown) {
        // Edit/comment failures are only surfaced here; direct-send wrappers were
        // already captured inside persistChatMessage.
        if (!isAlreadyCapturedError(error)) {
          captureUnknown(error, { tags: { surface: 'chat-send' } })
        }
        // A composer that never cleared (an edit) always takes its files back. After an early
        // clear, a failed row keeps the media for Retry and Delete; with no row, an untouched
        // composer takes back the media, and a comment its text, mode and mode-added record.
        if (!clearEarly) restoreAttachments?.()
        else if (!isFailedRowError(error) && isComposerUntouched(editor, channelId)) {
          restoreAttachments?.()
          if (prepared.mode.kind === 'comment') {
            setCommentMsgMemory(channelId, prepared.mode.commentMemory)
            editor.commands.setContent(unsentHtml)
            syncEditorTextFlags(editor)
            const { pushModeAddedId } = useComposerAttachmentsStore.getState()
            for (const id of unsentModeAddedIds) pushModeAddedId(draftKey, id)
            if (savedDraft && workspaceId) void setComposerState(workspaceId, channelId, savedDraft)
          }
        }
        toast.Error(error instanceof Error ? error.message : 'Failed to send')
        return
      }

      if (prepared.hasAttachments && !clearEarly) clearAttachments()
      if (!clearEarly) cleanupAfterSubmit()
      pushDevice.prompt()
    },
    [
      user,
      windowId,
      channelId,
      workspaceId,
      editor,
      isSubmittable,
      getReadyAttachments,
      clearAttachments,
      releaseSentAttachments,
      flushRemovedPersistedStorage,
      cleanupAfterSubmit,
      invalidateDraftWrites,
      syncEditorTextFlags,
      editMessageMemory,
      commentMessageMemory,
      replyMessageMemory,
      contextSend,
      setCommentMsgMemory
    ]
  )

  submitRef.current = runSubmit

  // Stable context handle: delegates to the latest `runSubmit` so upload progress ticks and
  // mode transitions never invalidate `MessageComposerContext`.
  const submitMessage = useCallback(
    (e?: { preventDefault?: () => void }) => submitRef.current(e),
    []
  )

  // Transition-only `hasText` keeps the context value identity stable across keystrokes that
  // don't cross empty <-> non-empty, preventing typing-cadence rerender cascades.
  const canSend = composerSendGate({
    text: hasText ? '1' : '',
    readyAttachmentCount,
    isUploading,
    hasUploadErrors
  })

  const attachmentActions = useMemo<ComposerAttachmentActions>(
    () => ({
      addFiles,
      removeAttachment,
      retryAttachment,
      toggleAttachmentSpoiler
    }),
    [addFiles, removeAttachment, retryAttachment, toggleAttachmentSpoiler]
  )

  return {
    editor,
    replyMessageMemory,
    editMessageMemory,
    commentMessageMemory,
    setEditMsgMemory,
    setReplyMsgMemory,
    setCommentMsgMemory,
    submitMessage,
    canSend,
    isEmojiOnly,
    attachmentActions
  }
}
