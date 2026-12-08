import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import { composerEditorRegistry } from '@components/chatroom/services/composerEditorRegistry'
import {
  composerAttachmentKey,
  selectComposerAttachmentsByKey,
  useComposerAttachmentsStore
} from '@components/chatroom/stores/composerAttachmentsStore'
import { ClearFormatting } from '@components/TipTap/clearFormatting'
import { getHyperlinkPopoverConfigAtInvoke } from '@components/TipTap/hyperlinkPopovers/getHyperlinkPopoverConfig'
import { padNavigate } from '@components/TipTap/hyperlinkPopovers/hrefEventHandler'
import { ListGapJoin } from '@components/TipTap/listGapJoin'
import { ListKeymapWithoutTab } from '@components/TipTap/listKeymapWithoutTab'
import {
  type ComposerState,
  flushPendingWrites,
  getComposerState,
  syncComposerDraft
} from '@db/messageComposerDB'
import { HyperlinkBase, linkAtSelection } from '@docs.plus/extension-hyperlink'
import { Indent } from '@docs.plus/extension-indent'
import { InlineCode } from '@docs.plus/extension-inline-code'
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight'
import { Mention } from '@tiptap/extension-mention'
import { Placeholder } from '@tiptap/extensions'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { Editor, useEditor } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import { TIPTAP_NODES } from '@types'
import bash from 'highlight.js/lib/languages/bash'
import css from 'highlight.js/lib/languages/css'
import js from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import md from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import ts from 'highlight.js/lib/languages/typescript'
import html from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import { createLowlight } from 'lowlight'
import { useCallback, useEffect, useRef, useState } from 'react'

import { isMentionSuggestionPopupVisible } from '../helpers/mentionTypes'
import suggestion from '../helpers/suggestion'
import { isComposerLinkDialogOpen } from '../stores/composerLinkDialogStore'
import { snapshotComposerLinkSelection } from '../stores/composerLinkSelectionRef'
import { readyAttachmentsToDraft } from './useComposerAttachmentDraft'
const lowlight = createLowlight()
lowlight.register('html', html)
lowlight.register('css', css)
lowlight.register('js', js)
lowlight.register('ts', ts)
lowlight.register('markdown', md)
// highlight.js language modules ship loose types; same cast as TipTap.tsx
type LowlightLanguage = Parameters<typeof lowlight.register>[1]
lowlight.register('python', python as unknown as LowlightLanguage)
lowlight.register('yaml', yaml)
lowlight.register('json', json)
lowlight.register('bash', bash as unknown as LowlightLanguage)

import { presenceRoom } from '@services/presenceRoom'
import { useChatStore, useFloatingWindowsStore } from '@stores'
import { isOnlyEmoji } from '@utils/emojis'

const UPDATE_DEBOUNCE_MS = 150

function insertComposerNewline(view: EditorView, editor: Editor | null): boolean {
  const { $from } = view.state.selection
  const inList = $from.node(2)?.type.name === TIPTAP_NODES.LISTITEM_TYPE
  if (inList) {
    editor?.commands.splitListItem(TIPTAP_NODES.LISTITEM_TYPE)
    return true
  }

  const isEmptyParagraph =
    $from.parent.type.name === TIPTAP_NODES.PARAGRAPH_TYPE && $from.parent.content.size === 0

  let tr
  let newPos

  if (isEmptyParagraph) {
    const pos = $from.after()
    const newNode = view.state.schema.nodes.paragraph.create()
    tr = view.state.tr.insert(pos, newNode)
    newPos = pos + 1
  } else {
    const newNode = view.state.schema.nodes.paragraph.create()
    tr = view.state.tr.replaceSelectionWith(newNode)
    newPos = $from.pos + 1
  }

  tr = tr.scrollIntoView()
  tr = tr.setSelection(TextSelection.create(tr.doc, newPos))
  view.dispatch(tr)

  setTimeout(() => {
    if (editor && !editor.isDestroyed) editor.commands.focus('end')
  }, 0)

  return true
}

export const useTiptapEditor = ({
  onSubmit,
  workspaceId,
  channelId,
  submitOnEnter = true,
  isComposerMobile = false
}: {
  onSubmit: () => void
  workspaceId?: string
  channelId: string
  submitOnEnter?: boolean
  /** Chatroom surface — not `settings.editor.isMobile`, which is set in an effect after first paint. */
  isComposerMobile?: boolean
}) => {
  const [text, setText] = useState('')
  const [isEmojiOnly, setIsEmojiOnly] = useState(false)
  const updateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const draftHydratedRef = useRef(false)
  const [draftHydrated, setDraftHydratedState] = useState(false)
  const setDraftHydrated = useCallback((hydrated: boolean) => {
    draftHydratedRef.current = hydrated
    setDraftHydratedState(hydrated)
  }, [])

  const submitOnEnterRef = useRef(submitOnEnter)
  submitOnEnterRef.current = submitOnEnter
  const isComposerMobileRef = useRef(isComposerMobile)
  isComposerMobileRef.current = isComposerMobile
  const editorInstanceRef = useRef<Editor | null>(null)

  const chatroomCtx = useOptionalChatroomContext()
  const windowIdRef = useRef(chatroomCtx?.windowId ?? 'docked')
  windowIdRef.current = chatroomCtx?.windowId ?? 'docked'
  const surfaceRef = useRef(chatroomCtx?.surface ?? 'docked')
  surfaceRef.current = chatroomCtx?.surface ?? 'docked'

  const draftCtxRef = useRef({ workspaceId, channelId })
  useEffect(() => {
    draftCtxRef.current = { workspaceId, channelId }
  }, [workspaceId, channelId])

  const editor: Editor | null = useEditor(
    {
      extensions: [
        StarterKit.configure({
          link: false, // Hyperlink extension owns <a> marks; StarterKit Link duplicates autolink/schema.
          code: false, // Disable default code to use our custom InlineCode extension
          codeBlock: false,
          listKeymap: false,
          heading: false, // The message allowlist has no h1-h6, so send would strip the heading.
          horizontalRule: false, // The message allowlist has no hr, so send would drop the rule.
          bulletList: {
            keepMarks: true,
            keepAttributes: false // TODO: keepAttributes:true loses marks; investigating upstream.
          },
          orderedList: {
            keepMarks: true,
            keepAttributes: false // TODO: keepAttributes:true loses marks; investigating upstream.
          }
        }),
        ListKeymapWithoutTab,
        ListGapJoin,
        ClearFormatting,
        InlineCode,
        Indent.configure({
          indentChars: '\t'
        }),
        CodeBlockLowlight.configure({
          lowlight
        }),
        Mention.configure({
          HTMLAttributes: {
            class: 'mention'
          },
          suggestion
        }),
        Placeholder.configure({
          placeholder: () => {
            const { channelId, workspaceId: wsId } = draftCtxRef.current
            const chat = useChatStore.getState()
            const memory = chat.workspaceSettings.channels.get(channelId)?.commentMessageMemory
            if (memory) return 'Add a comment…'
            if (isComposerMobileRef.current) return 'Write a message...'

            const floatingWin =
              surfaceRef.current === 'floating'
                ? useFloatingWindowsStore
                    .getState()
                    .floating.find((w) => w.id === windowIdRef.current)
                : null
            const headingId = floatingWin?.headingId ?? chat.chatRoom.headingId
            const headingPath = floatingWin?.headingPath ?? chat.chatRoom.headingPath
            if (headingId && wsId && headingId === wsId) {
              return 'Message Document chat…'
            }
            const leafTitle =
              headingPath.length > 0 ? headingPath[headingPath.length - 1]?.text?.trim() : ''
            return leafTitle ? `Message ${leafTitle}…` : 'Write a message…'
          },
          showOnlyWhenEditable: false
        }),
        HyperlinkBase.configure({
          protocols: ['ftp', 'mailto'],
          linkOnPaste: true,
          openOnClick: true,
          autolink: true,
          navigate: padNavigate,
          popovers: getHyperlinkPopoverConfigAtInvoke(
            () => isComposerMobileRef.current,
            () => 'composer'
          )
        })
      ],
      onUpdate: ({ editor }) => {
        if (editor?.getText().length) {
          presenceRoom.typing('start')
        }

        if (updateTimerRef.current) clearTimeout(updateTimerRef.current)
        updateTimerRef.current = setTimeout(() => {
          updateTimerRef.current = null
          const text = editor?.getText() ?? ''
          const html = editor?.getHTML() ?? ''
          setText(text)
          setIsEmojiOnly(isOnlyEmoji(text))

          const ctx = draftCtxRef.current
          if (draftHydratedRef.current && ctx.workspaceId && ctx.channelId) {
            const memory = useChatStore.getState().workspaceSettings.channels.get(ctx.channelId)
            // Edit and comment text is not the unsent draft.
            if (memory?.editMessageMemory || memory?.commentMessageMemory) return
            const save = (attachments?: ComposerState['attachments']) =>
              syncComposerDraft(ctx.workspaceId!, ctx.channelId!, { text, html, attachments })
            if (memory?.replyMessageMemory) {
              // A queued attachment write lands first, so this write keeps its attachments.
              flushPendingWrites()
              void getComposerState(ctx.workspaceId, ctx.channelId).then((row) =>
                save(row?.attachments)
              )
            } else {
              const draftKey = composerAttachmentKey(ctx.workspaceId, ctx.channelId)
              const draft = selectComposerAttachmentsByKey(draftKey)(
                useComposerAttachmentsStore.getState()
              )
              save(readyAttachmentsToDraft(draft))
            }
          }
        }, UPDATE_DEBOUNCE_MS)
      },
      onBlur: ({ editor }) => {
        if (editor.getText().length) presenceRoom.typing('stop')
      },
      editable: true,
      immediatelyRender: false,
      shouldRerenderOnTransaction: false,
      editorProps: {
        handleKeyDown: (view, event) => {
          if (event.key === 'Enter' && event.metaKey) return false
          if (event.key !== 'Enter') return false

          // C4: Alt+Enter inside a link falls through to the extension's keymap, which opens it.
          // Only a bare Alt matches that `Alt-Enter` binding; other chords would reach the browser.
          const linkMark = view.state.schema.marks.hyperlink
          const bareAlt = event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey
          if (bareAlt && linkMark && linkAtSelection(view.state, linkMark)) return false

          if (isMentionSuggestionPopupVisible()) {
            event.preventDefault()
            return false
          }

          if (isComposerMobileRef.current && isComposerLinkDialogOpen()) {
            event.preventDefault()
            return false
          }

          if (event.shiftKey || !submitOnEnterRef.current) {
            event.preventDefault()
            return insertComposerNewline(view, editorInstanceRef.current)
          }

          if (view.state.doc.textContent.length) {
            presenceRoom.typing('sent')
          }
          event.preventDefault()
          onSubmit()
          setIsEmojiOnly(false)
          return true
        }
      }
    },
    // Stable editor per mount; popover factories read isComposerMobileRef at invoke time.
    []
  )

  editorInstanceRef.current = editor

  // Re-evaluate desktop placeholder decoration when the active heading title resolves or renames.
  const desktopPlaceholderKey = useChatStore((state) => {
    if (isComposerMobile) return ''
    const { headingId, headingPath } = state.chatRoom
    const leaf = headingPath.length > 0 ? (headingPath[headingPath.length - 1]?.text ?? '') : ''
    return `${headingId ?? ''}:${leaf}`
  })

  useEffect(() => {
    if (isComposerMobile || !editor || editor.isDestroyed || !editor.isEmpty) return
    editor.view.dispatch(editor.state.tr.setMeta('placeholderSync', true))
  }, [desktopPlaceholderKey, editor, isComposerMobile])

  useEffect(() => {
    if (!editor) return
    const windowId = windowIdRef.current
    const flushDraft = () => {
      if (editor.isDestroyed) return
      const ctx = draftCtxRef.current
      if (!draftHydratedRef.current || !ctx.workspaceId || !ctx.channelId) return
      const memory = useChatStore.getState().workspaceSettings.channels.get(ctx.channelId)
      if (memory?.editMessageMemory) return
      const currentText = editor.getText()
      const currentHtml = editor.getHTML()
      const draftKey = composerAttachmentKey(ctx.workspaceId, ctx.channelId)
      const ready = readyAttachmentsToDraft(
        selectComposerAttachmentsByKey(draftKey)(useComposerAttachmentsStore.getState())
      )
      syncComposerDraft(ctx.workspaceId, ctx.channelId, {
        text: currentText,
        html: currentHtml,
        ...(ready.length > 0 ? { attachments: ready } : {})
      })
      flushPendingWrites()
    }
    composerEditorRegistry.register(windowId, editor, flushDraft)

    const handleFocus = (event: Event) => {
      const detail = (event as CustomEvent<{ windowId?: string }>).detail
      if (detail?.windowId && detail.windowId !== windowId) return
      if (!detail?.windowId && surfaceRef.current === 'floating') return
      editor.commands.focus()
    }
    document.addEventListener('editor:focus', handleFocus)
    return () => {
      document.removeEventListener('editor:focus', handleFocus)
      composerEditorRegistry.unregister(windowId, editor)
    }
  }, [editor])

  useEffect(() => {
    if (!editor || !isComposerMobile) return
    const onSelectionUpdate = ({ editor: ed }: { editor: Editor }) => {
      snapshotComposerLinkSelection(ed)
    }
    editor.on('selectionUpdate', onSelectionUpdate)
    return () => {
      editor.off('selectionUpdate', onSelectionUpdate)
    }
  }, [editor, isComposerMobile])

  const cancelPendingEditorDraftCapture = () => {
    if (updateTimerRef.current) {
      clearTimeout(updateTimerRef.current)
      updateTimerRef.current = null
    }
  }

  // Flush debounced onUpdate on unmount so IDB doesn't write to a stale key.
  useEffect(
    () => () => {
      cancelPendingEditorDraftCapture()
    },
    []
  )

  return {
    editor,
    text,
    isEmojiOnly,
    setIsEmojiOnly,
    cancelPendingEditorDraftCapture,
    setDraftHydrated,
    draftHydrated
  }
}
