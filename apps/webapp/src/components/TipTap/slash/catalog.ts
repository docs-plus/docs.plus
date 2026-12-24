import { applyBlockStyle } from '@components/TipTap/block-style/blockStyle'
import { SEMANTIC_DOC_COLORS, type SemanticDocColor } from '@docs.plus/doc-diff/semanticColors'
import { Icons } from '@icons'
import { resolveHeadingIdForDocPos } from '@services/commentAnchor'
import { headingChat } from '@services/headingChat'
import { canOpenPadSurface, openPadSurface } from '@services/padSurfaceOpener'
import type { Editor } from '@tiptap/core'
import type { IconType } from 'react-icons'
import {
  LuBetweenHorizontalEnd,
  LuBetweenHorizontalStart,
  LuBetweenVerticalEnd,
  LuBetweenVerticalStart,
  LuColumns2,
  LuPanelTop,
  LuRows2,
  LuSubscript,
  LuSuperscript,
  LuTable
} from 'react-icons/lu'

import {
  type BoundedInlineMarkKind,
  clearActiveBoundedMarks,
  isBoundedMarkKindActive
} from '../extensions/boundedInlineMarks'
import type { ListNodeName, SlashCatalogItem, SlashContext, SlashGroup, SlashSwatch } from './types'

type TableCmd =
  | 'addRowAfter'
  | 'addRowBefore'
  | 'addColumnAfter'
  | 'addColumnBefore'
  | 'toggleHeaderRow'
  | 'deleteRow'
  | 'deleteColumn'
  | 'deleteTable'

type ListCmd = 'toggleBulletList' | 'toggleOrderedList' | 'toggleTaskList'

const words = (text: string): string[] => text.split(' ')
const capitalize = (word: string): string => word[0].toUpperCase() + word.slice(1)

const COLOR_SYNONYMS: Record<SemanticDocColor, readonly string[]> = {
  gray: words('grey muted neutral slate'),
  red: words('crimson danger error'),
  orange: words('amber warning'),
  yellow: words('gold warm'),
  green: words('emerald success'),
  blue: words('cobalt info azure'),
  purple: words('violet indigo lavender'),
  pink: words('rose magenta')
}

/** Yellow ranks first for highlights so `/highlight`, `/hl`, and `/bg` match user muscle memory. */
const HIGHLIGHT_COLOR_ORDER: readonly SemanticDocColor[] = [
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red',
  'orange',
  'gray'
]

const COMMON_EXIT_ALIASES = words('exit stop off out end plain')

const TOGGLE_LIST_COMMAND: Record<ListNodeName, ListCmd> = {
  bulletList: 'toggleBulletList',
  orderedList: 'toggleOrderedList',
  taskList: 'toggleTaskList'
}

const HEADING_SUBTITLES: Record<1 | 2 | 3 | 4 | 5 | 6, string> = {
  1: 'Large section heading',
  2: 'Medium section heading',
  3: 'Small subsection heading',
  4: 'Compact heading level 4',
  5: 'Compact heading level 5',
  6: 'Compact heading level 6'
}

const formatTodayDate = (now: Date = new Date()): string =>
  new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(
    now
  )

const exitBoundedMark = (editor: Editor, kind: BoundedInlineMarkKind): void => {
  clearActiveBoundedMarks(editor, { kind })
  editor.commands.focus()
}

const getAfterEnclosingBlockPos = (editor: Editor): number => {
  const { $from } = editor.state.selection
  return $from.depth >= 1 ? $from.after(1) : editor.state.doc.content.size
}

const insertParagraphBelow = (editor: Editor) => {
  const afterPos = getAfterEnclosingBlockPos(editor)
  return editor
    .chain()
    .focus()
    .insertContentAt(afterPos, { type: 'paragraph' })
    .setTextSelection(afterPos + 1)
}

function insertBlockBelow(
  editor: Editor,
  kind: 'divider' | 'table' | 'codeBlock' | 'diagram'
): void {
  const afterPos = getAfterEnclosingBlockPos(editor)
  if (kind === 'divider') {
    editor
      .chain()
      .focus()
      .insertContentAt(afterPos, [{ type: 'horizontalRule' }, { type: 'paragraph' }])
      .setTextSelection(afterPos + 2)
      .run()
    return
  }
  if (kind === 'codeBlock') {
    editor
      .chain()
      .focus()
      .insertContentAt(afterPos, { type: 'codeBlock' })
      .setTextSelection(afterPos + 1)
      .run()
    return
  }
  const chain = insertParagraphBelow(editor)
  if (kind === 'table') {
    chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
  } else {
    chain.insertMermaid().run()
  }
}

const TABLE_ACTION_ITEMS: SlashCatalogItem[] = (
  [
    [
      'tableAddRowAfter',
      'Add row below',
      'Insert a row underneath',
      LuBetweenHorizontalEnd,
      'addRowAfter',
      'row addrow rowbelow insertrow',
      'table below under append'
    ],
    [
      'tableAddRowBefore',
      'Add row above',
      'Insert a row above',
      LuBetweenHorizontalStart,
      'addRowBefore',
      'rowabove addrowabove',
      'table row before insert'
    ],
    [
      'tableAddColAfter',
      'Add column right',
      'Insert a column to the right',
      LuBetweenVerticalEnd,
      'addColumnAfter',
      'col column addcol addcolumn colright',
      'table insert after'
    ],
    [
      'tableAddColBefore',
      'Add column left',
      'Insert a column to the left',
      LuBetweenVerticalStart,
      'addColumnBefore',
      'colleft addcolleft columnleft',
      'table column before insert'
    ],
    [
      'tableToggleHeaderRow',
      'Toggle header row',
      'Switch first row header style',
      LuPanelTop,
      'toggleHeaderRow',
      'header headerrow th toggleheader',
      'table head column'
    ],
    [
      'tableDeleteRow',
      'Delete row',
      'Remove the current row',
      LuRows2,
      'deleteRow',
      'deleterow removerow delrow',
      'table row remove'
    ],
    [
      'tableDeleteCol',
      'Delete column',
      'Remove the current column',
      LuColumns2,
      'deleteColumn',
      'deletecol deletecolumn removecol delcol',
      'table column remove'
    ],
    [
      'tableDelete',
      'Delete table',
      'Remove this entire table',
      Icons.trash,
      'deleteTable',
      'deletetable removetable deltable',
      'table remove trash'
    ]
  ] as const satisfies readonly [string, string, string, IconType, TableCmd, string, string][]
).map(([id, label, subtitle, icon, command, aliases, keywords]) => ({
  id,
  label,
  subtitle,
  group: 'table',
  icon,
  aliases: words(aliases),
  keywords: words(keywords),
  can: (editor, context) => context.inTable && Boolean(editor.can()[command]?.()),
  run: (editor) => {
    editor.chain().focus()[command]().run()
  }
}))

const HEADING_ITEMS: SlashCatalogItem[] = ([1, 2, 3, 4, 5, 6] as const).map((level) => ({
  id: `heading${level}`,
  label: `Heading ${level}`,
  subtitle: HEADING_SUBTITLES[level],
  group: 'blocks',
  icon: Icons.heading,
  glyph: `H${level}`,
  markdownHint: '#'.repeat(level),
  aliases: [`h${level}`, `heading${level}`, ...(level >= 4 ? [String(level)] : [])],
  keywords: ['heading', 'section', 'title', ...(level >= 4 ? ['h'] : [])],
  searchOnly: level >= 4,
  can: (editor, context) =>
    !context.inList &&
    !context.inTable &&
    !(context.inHeading && context.headingLevel === level) &&
    Boolean(editor.can().setHeading({ level })),
  run: (editor) => applyBlockStyle(editor, { kind: 'heading', level })
}))

const LIST_ITEMS: SlashCatalogItem[] = (
  [
    [
      'bulletList',
      'Bullet list',
      'Simple bulleted list',
      Icons.bulletList,
      '-',
      'ul bullet bullets list',
      'dots items'
    ],
    [
      'orderedList',
      'Ordered list',
      'Numbered list of steps',
      Icons.orderedList,
      '1.',
      'ol numbered num ordered',
      'numbers list steps'
    ],
    [
      'taskList',
      'Task list',
      'Checkable to-do list',
      Icons.taskList,
      '[]',
      'todo task check checkbox',
      'checklist tasks done'
    ]
  ] as const satisfies readonly [ListNodeName, string, string, IconType, string, string, string][]
).map(([id, label, subtitle, icon, markdownHint, aliases, keywords]) => ({
  id,
  label,
  subtitle,
  group: 'blocks',
  icon,
  markdownHint,
  aliases: words(aliases),
  keywords: words(keywords),
  // `toggleList` refuses a heading, so a row there would only eat the typed query.
  can: (_editor, context) => !context.inHeading && context.nearestListType !== id,
  run: (editor) => {
    editor.chain().focus()[TOGGLE_LIST_COMMAND[id]]().run()
  }
}))

function createBoundedExitItem(spec: {
  id: string
  label: string
  exitHint: string
  group: SlashGroup
  icon: IconType
  exitKind: BoundedInlineMarkKind
  swatch?: SlashSwatch
  aliases: string
  keywords: string
  searchOnly?: boolean
  can?: (editor: Editor, context: SlashContext) => boolean
}): SlashCatalogItem {
  return {
    id: spec.id,
    label: spec.label,
    subtitle: `${spec.exitHint} · or press Esc / →`,
    group: spec.group,
    icon: spec.icon,
    swatch: spec.swatch,
    aliases: [...COMMON_EXIT_ALIASES, ...words(spec.aliases)],
    keywords: [...words(spec.keywords), 'exit', 'stop', 'plain'],
    searchOnly: spec.searchOnly,
    inline: true,
    exitKind: spec.exitKind,
    can:
      spec.can ??
      ((_editor, context) => isBoundedMarkKindActive(context.activeMarks, spec.exitKind)),
    run: (editor) => exitBoundedMark(editor, spec.exitKind)
  }
}

export const BOUNDED_EXIT_ITEMS_BY_KIND: Readonly<Record<BoundedInlineMarkKind, SlashCatalogItem>> =
  {
    highlight: createBoundedExitItem({
      id: 'highlight-none',
      label: 'Stop highlighting',
      exitHint: 'Exit highlight',
      group: 'highlight',
      icon: Icons.highlight,
      exitKind: 'highlight',
      swatch: { kind: 'highlight', color: null },
      aliases: 'none removehighlight nohighlight clearhighlight unhighlight',
      keywords: 'highlight bg background mark reset clear remove',
      can: (editor) => Boolean(editor.schema.marks.highlight)
    }),
    textColor: createBoundedExitItem({
      id: 'textColor-default',
      label: 'Default text',
      exitHint: 'Exit text color',
      group: 'textColor',
      icon: Icons.textColor,
      exitKind: 'textColor',
      swatch: { kind: 'text', color: null },
      aliases: 'default defaulttext reset resetcolor textcolor color font',
      keywords: 'reset paint ink',
      can: (editor) => Boolean(editor.schema.marks.textStyle)
    }),
    inlineCode: createBoundedExitItem({
      id: 'exit-inlineCode',
      label: 'Exit inline code',
      exitHint: 'Exit inline code',
      group: 'inline',
      icon: Icons.code,
      exitKind: 'inlineCode',
      aliases: 'inline inlinecode code exitcode exitinlinecode',
      keywords: 'code inline mono',
      searchOnly: true
    }),
    superscript: createBoundedExitItem({
      id: 'exit-superscript',
      label: 'Exit superscript',
      exitHint: 'Exit superscript',
      group: 'inline',
      icon: LuSuperscript,
      exitKind: 'superscript',
      aliases: 'sup superscript exitsup',
      keywords: 'superscript exponent',
      searchOnly: true
    }),
    subscript: createBoundedExitItem({
      id: 'exit-subscript',
      label: 'Exit subscript',
      exitHint: 'Exit subscript',
      group: 'inline',
      icon: LuSubscript,
      exitKind: 'subscript',
      aliases: 'sub subscript exitsub',
      keywords: 'subscript index',
      searchOnly: true
    })
  }

const TEXT_COLOR_ITEMS: SlashCatalogItem[] = [
  BOUNDED_EXIT_ITEMS_BY_KIND.textColor,
  ...SEMANTIC_DOC_COLORS.map((hue): SlashCatalogItem => ({
    id: `textColor-${hue}`,
    label: `${capitalize(hue)} text`,
    subtitle: `Start ${hue} text`,
    group: 'textColor',
    icon: Icons.textColor,
    swatch: { kind: 'text', color: hue },
    aliases: [hue, `${hue}text`, `${hue}color`, ...COLOR_SYNONYMS[hue]],
    keywords: words('color text font paint ink'),
    inline: true,
    can: (editor) => Boolean(editor.schema.marks.textStyle),
    run: (editor) => {
      editor.chain().focus().setTextColor(hue).run()
    }
  }))
]

const HIGHLIGHT_ITEMS: SlashCatalogItem[] = [
  BOUNDED_EXIT_ITEMS_BY_KIND.highlight,
  ...HIGHLIGHT_COLOR_ORDER.map((hue): SlashCatalogItem => {
    const synonyms = COLOR_SYNONYMS[hue]
    return {
      id: `highlight-${hue}`,
      label: `${capitalize(hue)} highlight`,
      subtitle: `Start ${hue} highlight`,
      group: 'highlight',
      icon: Icons.highlight,
      swatch: { kind: 'highlight', color: hue },
      aliases: [
        `${hue}bg`,
        `${hue}highlight`,
        `${hue}hl`,
        `${hue}background`,
        hue,
        ...synonyms.map((s) => `${s}bg`),
        ...synonyms.map((s) => `${s}highlight`),
        ...(hue === 'yellow' ? words('highlight hl bg background mark') : [])
      ],
      keywords: [...words('highlight hl bg background mark paint'), ...synonyms],
      inline: true,
      can: (editor) => Boolean(editor.schema.marks.highlight),
      run: (editor) => {
        editor.chain().focus().setHighlight({ color: hue }).run()
      }
    }
  })
]

const INLINE_AND_ACTION_ITEMS: SlashCatalogItem[] = [
  BOUNDED_EXIT_ITEMS_BY_KIND.inlineCode,
  BOUNDED_EXIT_ITEMS_BY_KIND.superscript,
  BOUNDED_EXIT_ITEMS_BY_KIND.subscript,
  {
    id: 'inlineCode',
    label: 'Inline code',
    subtitle: 'Monospace code span',
    group: 'inline',
    icon: Icons.code,
    markdownHint: '`',
    shortcut: 'Mod+E',
    aliases: words('inlinecode inline mono backtick code'),
    keywords: words('monospace span command'),
    inline: true,
    can: (editor, context) =>
      !context.activeMarks.inlineCode &&
      Boolean(editor.schema.marks.inlineCode || editor.schema.marks.code),
    run: (editor) => {
      if (typeof editor.commands.setInlineCode === 'function') {
        editor.chain().focus().setInlineCode().run()
      } else {
        editor.chain().focus().setCode().run()
      }
    }
  },
  {
    id: 'superscript',
    label: 'Superscript',
    subtitle: 'Raised text like x²',
    group: 'inline',
    icon: LuSuperscript,
    shortcut: 'Mod+.',
    aliases: words('sup superscript exponent'),
    keywords: words('power footnote'),
    inline: true,
    can: (editor, context) =>
      !context.activeMarks.superscript && Boolean(editor.schema.marks.superscript),
    run: (editor) => {
      editor.chain().focus().unsetSubscript().setSuperscript().run()
    }
  },
  {
    id: 'subscript',
    label: 'Subscript',
    subtitle: 'Lowered text like H₂O',
    group: 'inline',
    icon: LuSubscript,
    shortcut: 'Mod+,',
    aliases: words('sub subscript index'),
    keywords: words('formula chemical'),
    inline: true,
    can: (editor, context) =>
      !context.activeMarks.subscript && Boolean(editor.schema.marks.subscript),
    run: (editor) => {
      editor.chain().focus().unsetSuperscript().setSubscript().run()
    }
  },
  {
    id: 'today',
    label: "Today's date",
    subtitle: 'Insert current date',
    group: 'inline',
    icon: Icons.calendar,
    aliases: words('today date now'),
    keywords: words('calendar day timestamp'),
    inline: true,
    can: () => true,
    run: (editor) => {
      editor.chain().focus().insertContent(formatTodayDate()).run()
    }
  },
  {
    id: 'comment',
    label: 'Comment on section',
    subtitle: 'Open chat for this section',
    group: 'inline',
    icon: Icons.comment,
    aliases: words('comment chat discuss'),
    keywords: words('thread message note'),
    inline: true,
    can: (_editor, context) => context.canComment,
    run: (editor) => {
      const headingId = resolveHeadingIdForDocPos(editor.state.doc, editor.state.selection.from)
      headingChat.open({
        kind: 'heading',
        ...(headingId ? { headingId } : {}),
        focusComposer: true
      })
    }
  },
  {
    id: 'clearFormatting',
    label: 'Clear formatting',
    subtitle: 'Remove text marks, keep links',
    group: 'inline',
    icon: Icons.clearFormatting,
    shortcut: 'Mod+\\',
    aliases: words('clear plain reset unformat'),
    keywords: words('strip clean formatting'),
    inline: true,
    can: (_editor, context) => context.canClearFormatting,
    run: (editor) => {
      editor.chain().focus().clearFormatting().run()
    }
  }
]

const BLOCK_AND_MEDIA_ITEMS: SlashCatalogItem[] = [
  {
    id: 'subtitle',
    label: 'Subtitle',
    subtitle: 'Quiet lead-in paragraph',
    group: 'blocks',
    icon: Icons.textFormat,
    glyph: 'Aa',
    aliases: words('sub subtitle lead'),
    keywords: words('subheading deck intro'),
    can: (editor, context) =>
      !context.inList &&
      !context.inTable &&
      !context.isSubtitle &&
      (editor.isActive('paragraph') || Boolean(editor.can().setParagraph?.())),
    run: (editor) => applyBlockStyle(editor, { kind: 'subtitle' })
  },
  {
    id: 'normal',
    label: 'Normal text',
    subtitle: 'Plain body paragraph',
    group: 'blocks',
    icon: Icons.textFormat,
    glyph: 'T',
    aliases: words('p text paragraph normal'),
    keywords: words('body plain'),
    can: (editor, context) =>
      (context.inHeading || context.isSubtitle || context.inList || context.inBlockquote) &&
      (editor.isActive('paragraph') || Boolean(editor.can().setParagraph?.())),
    run: (editor, context) => {
      if (context.nearestListType) {
        editor.chain().focus()[TOGGLE_LIST_COMMAND[context.nearestListType]]().run()
      } else if (context.inBlockquote) {
        editor.chain().focus().toggleBlockquote().run()
      } else {
        applyBlockStyle(editor, { kind: 'normal' })
      }
    }
  },
  ...LIST_ITEMS,
  {
    id: 'blockquote',
    label: 'Blockquote',
    subtitle: 'Highlight a quote or callout',
    group: 'blocks',
    icon: Icons.blockquote,
    markdownHint: '>',
    aliases: words('quote blockquote callout'),
    keywords: words('citation excerpt'),
    can: (_editor, context) => !context.inBlockquote,
    run: (editor) => {
      editor.chain().focus().toggleBlockquote().run()
    }
  },
  {
    id: 'divider',
    label: 'Divider',
    subtitle: 'Thin horizontal line',
    group: 'blocks',
    icon: Icons.minus,
    markdownHint: '---',
    aliases: words('hr divider line rule sep separator'),
    keywords: words('horizontal break section'),
    can: (editor, context) =>
      !context.inTable &&
      Boolean(editor.schema.nodes.horizontalRule && editor.can().setHorizontalRule?.()),
    run: (editor, context) => {
      const { $from } = editor.state.selection
      if (!context.isEmptyBlock || context.inHeading || context.inList || $from.depth > 1) {
        insertBlockBelow(editor, 'divider')
        return
      }
      // Explicit `[horizontalRule, paragraph]` replace avoids StarterKit's `TitleDocument` ghost H1.
      if ($from.depth === 1) {
        const blockPos = $from.before(1)
        editor
          .chain()
          .focus()
          .insertContentAt({ from: blockPos, to: $from.after(1) }, [
            { type: 'horizontalRule' },
            { type: 'paragraph' }
          ])
          .setTextSelection(blockPos + 2)
          .run()
      } else {
        editor.chain().focus().setHorizontalRule().run()
      }
    }
  },
  {
    id: 'table',
    label: 'Table',
    subtitle: '3×3 table with header row',
    group: 'blocks',
    icon: LuTable,
    aliases: words('table tbl grid matrix'),
    keywords: words('columns rows spreadsheet'),
    can: (editor, context) =>
      !context.inTable &&
      Boolean(
        editor.schema.nodes.table &&
        editor.can().insertTable?.({ rows: 3, cols: 3, withHeaderRow: true })
      ),
    run: (editor, context) => {
      if (!context.isEmptyBlock || context.inHeading) insertBlockBelow(editor, 'table')
      else editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
    }
  },
  {
    id: 'picture',
    label: 'Media',
    subtitle: 'Image, video, audio, or embed',
    group: 'media',
    icon: Icons.image,
    aliases: words(
      'image img pic photo picture media video vid audio embed yt youtube vimeo soundcloud spotify loom'
    ),
    keywords: words('upload attachment gif'),
    can: () => canOpenPadSurface('insertMedia'),
    run: (editor, context) => {
      if (context.inHeading) insertParagraphBelow(editor).run()
      openPadSurface('insertMedia', { editor })
    }
  },
  {
    id: 'sectionLink',
    label: 'Link to a section',
    subtitle: 'Link to a heading or URL',
    group: 'media',
    icon: Icons.link,
    shortcut: 'Mod+K',
    aliases: words('link url section href'),
    keywords: words('anchor bookmark hyperlink'),
    inline: true,
    can: (editor) => Boolean(editor.can().openCreateHyperlinkPopover?.()),
    run: (editor) => {
      editor.chain().focus().openCreateHyperlinkPopover().run()
    }
  },
  {
    id: 'codeBlock',
    label: 'Code block',
    subtitle: 'Formatted code snippet',
    group: 'media',
    icon: Icons.codeBlock,
    markdownHint: '```',
    aliases: words('code codeblock pre snippet'),
    keywords: words('fence program source'),
    can: (editor) => Boolean(editor.schema.nodes.codeBlock),
    run: (editor, context) => {
      if (!context.isEmptyBlock || context.inHeading) insertBlockBelow(editor, 'codeBlock')
      else editor.chain().focus().toggleCodeBlock().run()
    }
  },
  {
    id: 'diagram',
    label: 'Diagram',
    subtitle: 'Flowchart or sequence diagram',
    group: 'media',
    icon: Icons.diagram,
    aliases: words('diagram mermaid chart flow flowchart sequence gantt mindmap'),
    keywords: words('graph architecture'),
    can: (editor) => Boolean(editor.can().insertMermaid?.()),
    run: (editor, context) => {
      if (!context.isEmptyBlock || context.inHeading) insertBlockBelow(editor, 'diagram')
      else editor.chain().focus().insertMermaid().run()
    }
  }
]

export const SLASH_ITEMS: readonly SlashCatalogItem[] = [
  ...TABLE_ACTION_ITEMS,
  ...HEADING_ITEMS,
  ...BLOCK_AND_MEDIA_ITEMS,
  ...INLINE_AND_ACTION_ITEMS,
  ...TEXT_COLOR_ITEMS,
  ...HIGHLIGHT_ITEMS
]

export const SLASH_ITEMS_BY_ID = new Map<string, SlashCatalogItem>(
  SLASH_ITEMS.map((item) => [item.id, item])
)
