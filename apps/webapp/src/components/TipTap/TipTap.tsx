import { HyperlinkBase } from '@docs.plus/extension-hyperlink'
import { HyperMultimediaKit, isMediaUrl } from '@docs.plus/extension-hypermultimedia'
import { Indent } from '@docs.plus/extension-indent'
import { InlineCode } from '@docs.plus/extension-inline-code'
import { Mermaid, type MermaidStateEvent } from '@docs.plus/extension-mermaid'
import { Placeholder } from '@docs.plus/extension-placeholder'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import { useStore } from '@stores'
import { authStore } from '@stores'
import { Collaboration, isChangeOrigin } from '@tiptap/extension-collaboration'
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { Typography } from '@tiptap/extension-typography'
import { UndoRedo } from '@tiptap/extensions'
import { Markdown } from '@tiptap/markdown'
import { UseEditorOptions } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { TIPTAP_NODES, type Transaction } from '@types'
import { type CaretUser, getCursorUser } from '@utils/getCursorUser'
import { captureMessageOnce } from '@utils/observability'
import { sanitizeDiagramSvg } from '@utils/sanitizeContent'
import { buildAvatarBucketUrl, trustedAvatarUrl } from '@utils/trustedAvatarUrl'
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
import ShortUniqueId from 'short-unique-id'
import * as Y from 'yjs'

import { ClearFormatting } from './clearFormatting'
import { CaretFind } from './extensions/caret-find'
import { CodeBlockLowlight } from './extensions/code-block-lowlight'
import { HeadingFilter } from './extensions/heading-filter'
import { HeadingFold } from './extensions/heading-fold'
import { HeadingIdRepair } from './extensions/heading-id-repair'
import { HeadingScale } from './extensions/heading-scale'
import { HeadingActionsExtension } from './extensions/HeadingActions'
import { Highlight } from './extensions/highlight'
import { InlineMarkExit } from './extensions/inline-mark-exit'
import { MarkdownPaste } from './extensions/markdown-paste'
import { createSafeMarked } from './extensions/markdown-paste/createSafeMarked'
import { PadUniqueID } from './extensions/pad-unique-id'
import { ParagraphStyle } from './extensions/paragraph-style'
import { PasteLists } from './extensions/paste-lists/paste-lists'
import { SlashMenu } from './extensions/slash-menu'
import { Subscript } from './extensions/subscript'
import { Superscript } from './extensions/superscript'
import { TextColor } from './extensions/text-color'
import { TitleDocument } from './extensions/title-document'
import { HeadingJoinGuard } from './headingJoinGuard'
import { getHyperlinkPopoverConfig } from './hyperlinkPopovers/getHyperlinkPopoverConfig'
import { padNavigate } from './hyperlinkPopovers/hrefEventHandler'
import { padHovercard } from './hyperlinkPopovers/padHovercard'
import { PadLinkShortcut } from './hyperlinkPopovers/padLinkShortcut'
import { padPasteTitle } from './hyperlinkPopovers/padPasteTitle'
import { LegacyLink } from './legacyLink'
import { ListGapJoin } from './listGapJoin'
import { ListItemRetype } from './listItemRetype'
import { ListKeymapWithoutTab } from './listKeymapWithoutTab'
import { ListNodeSelectionGuard } from './listNodeSelectionGuard'
import { ListToggleGuard } from './listToggleGuard'
import { getMediaToolbarFactory } from './mediaPopovers/getMediaToolbarFactory'
import { getMediaActionsResolver } from './mediaPopovers/mediaComment'
import { createLucideToolbarIcons } from './mediaPopovers/mediaToolbarLucide'
import MediaUploadPlaceholder from './nodes/MediaUploadPlaceholder'
import { padLinkIcon } from './padLinkIcon'
import { buildBreadcrumbPlaceholder } from './placeholders'
import { IOSCaretFix } from './plugins/iosCaretFixPlugin'

const headingTableUid = new ShortUniqueId()

const lowlight = createLowlight()
type LowlightLanguage = Parameters<typeof lowlight.register>[1]
lowlight.register('html', html)
lowlight.register('css', css)
lowlight.register('js', js)
lowlight.register('ts', ts)
lowlight.register('markdown', md)
lowlight.register('python', python as unknown as LowlightLanguage)
lowlight.register('yaml', yaml)
lowlight.register('json', json)
lowlight.register('bash', bash as unknown as LowlightLanguage)

// Slow renders, a failed renderer load and a renderer crash only. Bad diagram text is the writer's own.
const reportDiagramState = (event: MermaidStateEvent): void => {
  if (event.error?.code === 'render') {
    captureMessageOnce('mermaid:render-error', 'mermaid:render-error', {
      level: 'error',
      tags: { surface: 'mermaid' },
      extra: { diagramType: event.diagramType, message: event.error.message.slice(0, 200) }
    })
  }
  if (event.durationMs !== null && event.durationMs > 50) {
    captureMessageOnce('mermaid:slow-render', 'mermaid:slow-render', {
      level: 'warning',
      tags: { surface: 'mermaid' },
      extra: { durationMs: event.durationMs, diagramType: event.diagramType }
    })
  }
  if (event.state === 'load-error') {
    // The message tells a deploy-boundary chunk from an offline one. No reload (ruling 2026-10-19).
    captureMessageOnce('mermaid:load-error', 'mermaid:load-error', {
      level: 'warning',
      tags: { surface: 'mermaid' },
      extra: { message: event.error?.message.slice(0, 200), online: navigator.onLine }
    })
  }
}

const Editor = ({
  provider,
  spellcheck = false,
  editable = true,
  localYdoc,
  docName = 'example-document'
}: {
  provider?: HocuspocusProvider | null
  spellcheck?: boolean
  editable?: boolean
  localYdoc?: Y.Doc
  docName?: string
}): Partial<UseEditorOptions> => {
  const {
    settings: {
      editor: { isMobile }
    }
  } = useStore.getState()

  const baseExtensions = [
    StarterKit.configure({
      document: false,
      undoRedo: false,
      paragraph: false,
      heading: {
        levels: [1, 2, 3, 4, 5, 6]
      },
      codeBlock: false,
      // Disable StarterKit's Link so HyperlinkBase owns Markdown `[text](url)` parsing.
      // LegacyLink below keeps stored `link` marks valid under enableContentCheck.
      link: false,
      // 3.30+ ListKeymap Tab sinks a following paragraph into the previous list.
      // Indent owns Tab. StarterKit's copy is replaced below.
      listKeymap: false,
      // Under `heading block*` the trailing node is an empty H1 that saves as an
      // untitled section. Gapcursor still allows typing below a final table.
      trailingNode: false
    }),
    ListKeymapWithoutTab,
    ListGapJoin,
    HeadingJoinGuard,
    ListNodeSelectionGuard,
    ListToggleGuard,
    ListItemRetype,
    PasteLists,
    ClearFormatting,
    LegacyLink,

    ParagraphStyle,

    // Task lists live in @tiptap/extension-list (not StarterKit). Required for toggleTaskList / taskList schema.
    TaskList,
    TaskItem.configure({
      nested: true
    }),

    // One Marked per editor (#781) with raw block/inline HTML suppressed so browser
    // Markdown paste matches server allowlist parity.
    Markdown.configure({ marked: createSafeMarked() }),

    TitleDocument.configure({ editable }),

    PadUniqueID.configure({
      attributeName: 'toc-id',
      types: [TIPTAP_NODES.HEADING_TYPE, TIPTAP_NODES.HYPERLINK_TYPE, TIPTAP_NODES.TABLE_TYPE],
      filterTransaction: (transaction: Transaction) => !isChangeOrigin(transaction),
      generateID: () => headingTableUid.stamp(16),
      padId: docName,
      updateDocument: editable
    }),

    HeadingScale,
    HeadingFold.configure({
      documentId: docName,
      pruneStale: editable
    }),
    HeadingFilter,
    CaretFind,

    Indent.configure({
      indentChars: '\t',
      allowedIndentContexts: [
        { textblock: 'paragraph', parent: 'doc' },
        { textblock: 'paragraph', parent: 'blockquote' },
        { textblock: 'heading', parent: 'doc' }
      ]
    }),
    CodeBlockLowlight.configure({
      lowlight
    }),
    // Fold is read once, when the node view is built. A phone pad flips to read mode
    // 500 ms after mount (useEditableDocControl), so its diagrams can start folded.
    // On desktop, start open and remember user choice so entering Viewing mode never collapses diagrams.
    Mermaid.configure({
      sanitize: sanitizeDiagramSvg,
      onStateChange: reportDiagramState,
      ...(!isMobile ? { fold: { initial: 'open', remember: true } } : {})
    }),
    // InlineCode (priority 101) wins backtick input + Mod-e over StarterKit's
    // `code` mark; `code` stays enabled so existing collab docs keep their marks.
    // Excluding `code` keeps toggle and Mod-e converting an old `code` span (#721).
    InlineCode.extend({ excludes: 'inlineCode code' }),
    Superscript,
    Subscript,
    HeadingActionsExtension.configure({
      // Read-only (e.g. version history): no heading chat/comment affordances
      hoverChat: editable,
      selectionChat: editable && !isMobile
    }),
    HyperlinkBase.configure({
      protocols: ['ftp', 'mailto'],
      linkOnPaste: false,
      autolink: true,
      exitable: true,
      // Yield media-provider URLs to hypermultimedia's paste-rules so a pasted
      // YouTube/Vimeo/SoundCloud/X/image link becomes an embed node, not a link.
      shouldAutoLink: (url: string) => !isMediaUrl(url),
      popovers: getHyperlinkPopoverConfig(isMobile),
      linkIcon: padLinkIcon,
      navigate: padNavigate,
      // Live pad on desktop only: history and the /editor playground have no provider (A10).
      hovercard: provider && !isMobile ? padHovercard : undefined,
      // Live pad only, so /editor and history never fetch.
      pasteTitle: provider ? padPasteTitle : undefined
    }),
    PadLinkShortcut,
    HyperMultimediaKit.configure({
      Image: {
        inline: true,
        allowBase64: true,
        HTMLAttributes: { loading: 'lazy', decoding: 'async' }
      },
      Youtube: { HTMLAttributes: { loading: 'lazy' } },
      Vimeo: { HTMLAttributes: { loading: 'lazy' } },
      Loom: { HTMLAttributes: { loading: 'lazy' } },
      SoundCloud: { HTMLAttributes: { loading: 'lazy' } },
      Spotify: { HTMLAttributes: { loading: 'lazy' } },
      // Host-agnostic toolbar: desktop floating toolbar, mobile bottom-sheet.
      mediaToolbar: getMediaToolbarFactory(!!isMobile),
      mediaToolbarIcons: createLucideToolbarIcons(),
      mediaActions: getMediaActionsResolver()
    }),
    MediaUploadPlaceholder,
    MarkdownPaste,
    // Pad only. The chat composer builds its own extension list and must never gain `/`.
    SlashMenu,
    // Keep TextColor before Highlight (matching server conversionSchema) so nested
    // text color + highlight serializes `<span><mark>...</mark></span>` in lockstep.
    TextColor,
    Highlight,
    // Priority 105: below SlashMenu (200), above TextColor (104), Highlight (103),
    // Superscript/Subscript (102), InlineCode (101), and StarterKit (100).
    InlineMarkExit,
    Typography,
    Table.configure({
      resizable: true
    }),
    TableRow,
    TableHeader,
    TableCell,
    // Not @tiptap/extensions Placeholder: the built-in walks doc.descendants()
    // on every transaction (O(N)); @docs.plus/extension-placeholder does
    // cursor-only checks in state.apply (O(1)). Matters on large collab docs.
    Placeholder.configure({
      placeholder: (props) => buildBreadcrumbPlaceholder(props, { scope: 'top-level' })
    }),
    IOSCaretFix
  ]

  const sharedEditorOptions: Partial<UseEditorOptions> = {
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-label': 'Document editor',
        'aria-multiline': 'true',
        spellcheck: spellcheck.toString()
      },
      // The phone keeps a line between the caret and the keyboard bar, so a wrapped hint shows.
      ...(isMobile && {
        scrollThreshold: { top: 0, right: 0, bottom: 40, left: 0 },
        scrollMargin: { top: 5, right: 5, bottom: 40, left: 5 }
      })
    },
    immediatelyRender: false,
    // Keep false: true re-renders the whole `useEditor` host (e.g. document layout) every keystroke.
    // Toolbars use `useReRenderOnEditorTransaction` for `isActive` / marks.
    shouldRerenderOnTransaction: false,
    editable
  }

  if (!provider) {
    const extensions = [...baseExtensions]

    if (localYdoc) {
      extensions.push(
        Collaboration.configure({
          document: localYdoc
        })
      )
    } else {
      // Never alongside Collaboration: prosemirror-history records y-sync
      // transactions, so Mod-z could undo the IndexedDB hydration.
      extensions.push(UndoRedo)
    }

    return {
      ...sharedEditorOptions,
      extensions
    }
  }

  const collaborationCaretConfig = getCollaborationCaretConfig(provider)

  return {
    ...sharedEditorOptions,
    enableContentCheck: true,
    onContentError({ editor, error, disableCollaboration }) {
      console.error('onContentError', error)
      // The #701 24 h stop rule reads GlitchTip; console.error alone never reaches it.
      captureMessageOnce('onContentError', 'onContentError', {
        level: 'error',
        extra: { message: error instanceof Error ? error.message : String(error) }
      })
      // Invalid content blocks further remote transactions while local edits
      // keep syncing — freeze this client instead of diverging silently. The
      // freeze is terminal in-session; contentForkError drives the reload copy.
      disableCollaboration()
      editor.setEditable(false, false)
      useStore.getState().setWorkspaceSettings({ contentForkError: true, providerStatus: 'error' })
    },
    extensions: [
      ...baseExtensions,

      Collaboration.configure({
        document: provider.document
      }),
      CollaborationCaret.configure(collaborationCaretConfig),
      HeadingIdRepair.configure({ documentId: docName })
    ]
  }
}

const USER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const AVATAR_STAMP_PATTERN = /^[0-9TZ:.+-]{1,40}$/

// Same face inputs as Avatar: bucket when id + avatarUpdatedAt, else OAuth src.
const resolveCaretAvatarUrl = (caretUser: CaretUser): string | null => {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const stamp = caretUser.avatarUpdatedAt != null ? String(caretUser.avatarUpdatedAt) : ''
  if (USER_ID_PATTERN.test(caretUser.id) && AVATAR_STAMP_PATTERN.test(stamp)) {
    const bucketUrl = buildAvatarBucketUrl(supabaseUrl, caretUser.id, stamp)
    if (bucketUrl) return bucketUrl
  }
  return trustedAvatarUrl(caretUser.avatarUrl, supabaseUrl)
}

const getCollaborationCaretConfig = (provider: HocuspocusProvider) => {
  const profile = authStore.getState().profile
  // Shared builder keeps the caret color identical across every awareness
  // writer (useProviderAwareness's updateUser is the other one).
  const user = getCursorUser(profile)

  return {
    provider,
    user,
    // Peers write these fields. Set styles through CSSOM so each value stays one
    // property; the setter drops a value that does not parse.
    render: (caretUser: CaretUser): HTMLElement => {
      const color = String(caretUser.color)
      const cursor = document.createElement('span')
      cursor.classList.add('collaboration-cursor__caret')
      cursor.style.borderColor = color

      const label = document.createElement('div')
      label.classList.add('collaboration-cursor__label')
      label.style.backgroundColor = color
      label.insertBefore(document.createTextNode(caretUser.name), null)
      cursor.insertBefore(label, null)

      const avatarAddress = resolveCaretAvatarUrl(caretUser)
      if (avatarAddress) {
        const avatar = document.createElement('div')
        avatar.classList.add('collaboration-cursor__avatar')
        avatar.style.backgroundImage = `url(${JSON.stringify(avatarAddress)})`
        avatar.style.backgroundColor = 'var(--color-base-300)'
        avatar.style.borderColor = color
        cursor.insertBefore(avatar, null)
      }
      return cursor
    }
  }
}

export default Editor
