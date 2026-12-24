import { ClearFormatting } from '@components/TipTap/clearFormatting'
import { getHyperlinkPopoverConfigAtInvoke } from '@components/TipTap/hyperlinkPopovers/getHyperlinkPopoverConfig'
import { padNavigate } from '@components/TipTap/hyperlinkPopovers/hrefEventHandler'
import { ListGapJoin } from '@components/TipTap/listGapJoin'
import { ListKeymapWithoutTab } from '@components/TipTap/listKeymapWithoutTab'
import { ListNodeSelectionGuard } from '@components/TipTap/listNodeSelectionGuard'
import { HyperlinkBase, linkAtSelection } from '@docs.plus/extension-hyperlink'
import { Indent } from '@docs.plus/extension-indent'
import { InlineCode } from '@docs.plus/extension-inline-code'
import { presenceRoom } from '@services/presenceRoom'
import { DOCKED_WINDOW_ID, selectWindowById, useChatStore, useChatWindowsStore } from '@stores'
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight'
import { Mention } from '@tiptap/extension-mention'
import { Placeholder } from '@tiptap/extensions'
import { Editor, useEditor } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import { TIPTAP_NODES } from '@types'
import { isModShortcut } from '@utils/shortcuts'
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
import { useEffect, useRef } from 'react'

import { isMentionSuggestionPopupVisible } from '../helpers/mentionTypes'
import suggestion from '../helpers/suggestion'
import { isComposerLinkDialogOpen } from '../stores/composerLinkDialogStore'
import { snapshotComposerLinkSelection } from '../stores/composerLinkSelectionRef'
import type { UseTiptapEditorArgs } from '../types'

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

export const useTiptapEditor = ({
  onSubmit,
  onTextUpdate,
  workspaceId,
  channelId,
  windowId = DOCKED_WINDOW_ID,
  submitOnEnter = true,
  isComposerMobile = false
}: UseTiptapEditorArgs): Editor | null => {
  const onSubmitRef = useRef(onSubmit)
  onSubmitRef.current = onSubmit
  const onTextUpdateRef = useRef(onTextUpdate)
  onTextUpdateRef.current = onTextUpdate
  const submitOnEnterRef = useRef(submitOnEnter)
  submitOnEnterRef.current = submitOnEnter
  const isComposerMobileRef = useRef(isComposerMobile)
  isComposerMobileRef.current = isComposerMobile
  const windowIdRef = useRef(windowId)
  windowIdRef.current = windowId
  const draftCtxRef = useRef({ workspaceId, channelId })
  draftCtxRef.current = { workspaceId, channelId }
  const editorInstanceRef = useRef<Editor | null>(null)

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
        ListNodeSelectionGuard,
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
            const { channelId: cid, workspaceId: wsId } = draftCtxRef.current
            const chat = useChatStore.getState()
            const memory = chat.workspaceSettings.channels.get(cid)?.commentMessageMemory
            if (memory) return 'Add a comment…'
            if (isComposerMobileRef.current) return 'Write a message...'

            const win = selectWindowById(useChatWindowsStore.getState(), windowIdRef.current)
            const headingId = win?.headingId
            const headingPath = win?.headingPath ?? []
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
      onUpdate: ({ editor: ed }) => {
        if (ed?.getText().length) {
          presenceRoom.typing('start')
        }
        onTextUpdateRef.current(ed)
      },
      onBlur: ({ editor: ed }) => {
        if (ed.getText().length) presenceRoom.typing('stop')
      },
      editable: true,
      immediatelyRender: false,
      shouldRerenderOnTransaction: false,
      editorProps: {
        handleKeyDown: (view, event) => {
          // Mod+Enter (Cmd+Enter on Apple, Ctrl+Enter on Win/Linux) falls through symmetrically to TipTap.
          if (isModShortcut(event, 'Enter', { repeat: true })) return false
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

          if (!submitOnEnterRef.current && !event.altKey) {
            return false
          }

          if (event.shiftKey || !submitOnEnterRef.current) {
            event.preventDefault()
            const ed = editorInstanceRef.current
            if (!ed || ed.isDestroyed) return true
            ed.chain()
              .first(({ commands }) => [
                () => commands.newlineInCode(),
                () => commands.outdentEmptyListItem(),
                () => commands.splitListItem(TIPTAP_NODES.LISTITEM_TYPE),
                () => commands.createParagraphNear(),
                () => commands.liftEmptyBlock(),
                () => commands.splitBlock()
              ])
              .scrollIntoView()
              .run()
            return true
          }

          if (view.state.doc.textContent.length) {
            presenceRoom.typing('sent')
          }
          event.preventDefault()
          onSubmitRef.current()
          return true
        }
      }
    },
    // Stable editor per mount; popover factories and callbacks read refs at invoke time.
    []
  )

  editorInstanceRef.current = editor

  // Re-evaluate placeholder decoration when this window's heading title or comment mode changes.
  const desktopPlaceholderKey = useChatWindowsStore((state) => {
    if (isComposerMobile) return ''
    const win = selectWindowById(state, windowId)
    const leaf =
      win && win.headingPath.length > 0
        ? (win.headingPath[win.headingPath.length - 1]?.text ?? '')
        : ''
    return `${win?.headingId ?? ''}:${leaf}`
  })
  const isCommentMode = useChatStore((state) =>
    Boolean(state.workspaceSettings.channels.get(channelId)?.commentMessageMemory)
  )

  useEffect(() => {
    if (!editor || editor.isDestroyed || !editor.isEmpty) return
    editor.view.dispatch(editor.state.tr.setMeta('placeholderSync', true))
  }, [desktopPlaceholderKey, editor, isCommentMode])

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

  return editor
}
