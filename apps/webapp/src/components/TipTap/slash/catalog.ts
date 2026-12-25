import { applyBlockStyle } from '@components/TipTap/block-style/blockStyle'
import { SEMANTIC_DOC_COLORS, type SemanticDocColor } from '@docs.plus/doc-diff/semanticColors'
import { Icons } from '@icons'
import { resolveHeadingIdForDocPos } from '@services/commentAnchor'
import { headingChat } from '@services/headingChat'
import { canOpenPadSurface, openPadSurface } from '@services/padSurfaceOpener'
import type { Editor } from '@tiptap/core'
import { Selection } from '@tiptap/pm/state'
import type { IconType } from 'react-icons'
import { LuSubscript, LuSuperscript } from 'react-icons/lu'

import {
  type BoundedInlineMarkKind,
  clearActiveBoundedMarks,
  isBoundedMarkKindActive
} from '../extensions/boundedInlineMarks'
import { isInsideCodeBlock } from '../extensions/shared/is-inside-code-block'
import { isTitlePos } from '../extensions/title-document/title-document'
import { readSlashContext } from './context'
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

// Table, code block and diagram take the caret's line only when it is empty and not a heading.
const takesOwnLine = (context: SlashContext): boolean => !context.isEmptyBlock || context.inHeading

const dividerGoesBelow = (context: SlashContext): boolean =>
  takesOwnLine(context) || context.inList || context.inBlockquote || context.inTable

const notInTableCell = (context: SlashContext): string | null =>
  context.inTable ? 'Not in a table cell' : null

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

const TABLE_ACTION_SPECS = [
  [
    'tableAddRowAfter',
    'Add row below',
    Icons.addRowBelow,
    'addRowAfter',
    'row addrow rowbelow insertrow',
    'table below under append'
  ],
  [
    'tableAddRowBefore',
    'Add row above',
    Icons.addRowAbove,
    'addRowBefore',
    'rowabove addrowabove',
    'table row before insert'
  ],
  [
    'tableAddColAfter',
    'Add column right',
    Icons.addColumnRight,
    'addColumnAfter',
    'col column addcol addcolumn colright',
    'table insert after'
  ],
  [
    'tableAddColBefore',
    'Add column left',
    Icons.addColumnLeft,
    'addColumnBefore',
    'colleft addcolleft columnleft',
    'table column before insert'
  ],
  [
    'tableToggleHeaderRow',
    'Toggle header row',
    Icons.headerRow,
    'toggleHeaderRow',
    'header headerrow th toggleheader',
    'table head column'
  ],
  [
    'tableDeleteRow',
    'Delete row',
    Icons.deleteRow,
    'deleteRow',
    'deleterow removerow delrow',
    'table row remove'
  ],
  [
    'tableDeleteCol',
    'Delete column',
    Icons.deleteColumn,
    'deleteColumn',
    'deletecol deletecolumn removecol delcol',
    'table column remove'
  ],
  [
    'tableDelete',
    'Delete table',
    Icons.trash,
    'deleteTable',
    'deletetable removetable deltable',
    'table remove trash'
  ]
] as const satisfies readonly [string, string, IconType, TableCmd, string, string][]

/** The toolbar Table menu draws these too, so both show one label and icon. */
export const TABLE_ACTIONS = Object.fromEntries(
  TABLE_ACTION_SPECS.map(([, label, icon, command]) => [
    command,
    { label, icon, danger: command === 'deleteTable' }
  ])
) as Record<TableCmd, { label: string; icon: IconType; danger: boolean }>

const TABLE_ACTION_ITEMS: SlashCatalogItem[] = TABLE_ACTION_SPECS.map(
  ([id, , , command, aliases, keywords]) => ({
    ...TABLE_ACTIONS[command],
    id,
    group: 'table',
    blockedReason: (context) => (context.inTable ? null : 'Not in a table'),
    aliases: words(aliases),
    keywords: words(keywords),
    can: (editor) => Boolean(editor.can()[command]?.()),
    run: (editor) => {
      editor.chain().focus()[command]().run()
    }
  })
)

export const TABLE_ACTION_IDS: readonly string[] = TABLE_ACTION_ITEMS.map((item) => item.id)

const HEADING_ITEMS: SlashCatalogItem[] = ([1, 2, 3, 4, 5, 6] as const).map((level) => ({
  id: `heading${level}`,
  label: `Heading ${level}`,
  group: 'blocks',
  icon: Icons[`heading${level}`],
  markdownHint: '#'.repeat(level),
  shortcut: `Mod+Alt+${level}`,
  aliases: [`h${level}`, `heading${level}`, ...(level >= 4 ? [String(level)] : [])],
  keywords: ['heading', 'section', 'title', ...(level >= 4 ? ['h'] : [])],
  searchOnly: level >= 4,
  // A heading in a quote may leave the TOC, so the menu never makes one there.
  blockedReason: (context) => {
    if (context.inList) return 'Not in a list'
    if (context.inBlockquote) return 'Not in a quote'
    return notInTableCell(context)
  },
  can: (editor, context) =>
    !(context.inHeading && context.headingLevel === level) &&
    Boolean(editor.can().setHeading({ level })),
  run: (editor) => applyBlockStyle(editor, { kind: 'heading', level })
}))

const LIST_ITEMS: SlashCatalogItem[] = (
  [
    [
      'bulletList',
      'Bullet list',
      Icons.bulletList,
      '-',
      'Mod+Shift+8',
      'ul bullet bullets list',
      'dots items'
    ],
    [
      'orderedList',
      'Numbered list',
      Icons.orderedList,
      '1.',
      'Mod+Shift+7',
      'ol numbered num ordered',
      'numbers list steps'
    ],
    [
      'taskList',
      'Task list',
      Icons.taskList,
      '[]',
      'Mod+Shift+9',
      'todo task check checkbox',
      'checklist tasks done'
    ]
  ] as const satisfies readonly [ListNodeName, string, IconType, string, string, string, string][]
).map(([id, label, icon, markdownHint, shortcut, aliases, keywords]) => ({
  id,
  label,
  group: 'blocks',
  icon,
  markdownHint,
  shortcut,
  aliases: words(aliases),
  keywords: words(keywords),
  // `toggleList` refuses a heading, so a row there would only eat the typed query.
  blockedReason: (context) => (context.inHeading ? 'Not in a heading' : null),
  can: (_editor, context) => context.nearestListType !== id,
  run: (editor) => {
    editor.chain().focus()[TOGGLE_LIST_COMMAND[id]]().run()
  }
}))

function createBoundedExitItem(spec: {
  id: string
  label: string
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
      group: 'atCursor',
      icon: Icons.code,
      exitKind: 'inlineCode',
      aliases: 'inline inlinecode code exitcode exitinlinecode',
      keywords: 'code inline mono',
      searchOnly: true
    }),
    superscript: createBoundedExitItem({
      id: 'exit-superscript',
      label: 'Exit superscript',
      group: 'atCursor',
      icon: LuSuperscript,
      exitKind: 'superscript',
      aliases: 'sup superscript exitsup',
      keywords: 'superscript exponent',
      searchOnly: true
    }),
    subscript: createBoundedExitItem({
      id: 'exit-subscript',
      label: 'Exit subscript',
      group: 'atCursor',
      icon: LuSubscript,
      exitKind: 'subscript',
      aliases: 'sub subscript exitsub',
      keywords: 'subscript index',
      searchOnly: true
    })
  }

export const TEXT_COLOR_ITEMS: SlashCatalogItem[] = [
  BOUNDED_EXIT_ITEMS_BY_KIND.textColor,
  ...SEMANTIC_DOC_COLORS.map((hue): SlashCatalogItem => ({
    id: `textColor-${hue}`,
    label: `${capitalize(hue)} text`,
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

export const HIGHLIGHT_ITEMS: SlashCatalogItem[] = [
  BOUNDED_EXIT_ITEMS_BY_KIND.highlight,
  ...HIGHLIGHT_COLOR_ORDER.map((hue): SlashCatalogItem => {
    const synonyms = COLOR_SYNONYMS[hue]
    return {
      id: `highlight-${hue}`,
      label: `${capitalize(hue)} highlight`,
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
    group: 'atCursor',
    icon: Icons.code,
    searchOnly: true,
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
    group: 'atCursor',
    icon: LuSuperscript,
    searchOnly: true,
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
    group: 'atCursor',
    icon: LuSubscript,
    searchOnly: true,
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
    group: 'atCursor',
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
    label: 'Comment',
    group: 'atCursor',
    icon: Icons.comment,
    aliases: words('comment chat discuss'),
    keywords: words('thread message note section'),
    inline: true,
    note: 'on section',
    blockedReason: (context) => (context.canComment ? null : 'Comments are off'),
    can: () => true,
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
    group: 'atCursor',
    icon: Icons.clearFormatting,
    searchOnly: true,
    shortcut: 'Mod+\\',
    aliases: words('clear plain reset unformat'),
    keywords: words('strip clean formatting'),
    inline: true,
    blockedReason: (context) => (context.canClearFormatting ? null : 'Nothing to clear'),
    can: () => true,
    run: (editor) => {
      editor.chain().focus().clearFormatting().run()
    }
  }
]

const BLOCK_AND_MEDIA_ITEMS: SlashCatalogItem[] = [
  {
    id: 'subtitle',
    label: 'Subtitle',
    group: 'blocks',
    icon: Icons.subtitle,
    aliases: words('sub subtitle lead'),
    keywords: words('subheading deck intro'),
    blockedReason: (context) => (context.inList ? 'Not in a list' : notInTableCell(context)),
    can: (editor, context) =>
      !context.isSubtitle &&
      (editor.isActive('paragraph') || Boolean(editor.can().setParagraph?.())),
    run: (editor) => applyBlockStyle(editor, { kind: 'subtitle' })
  },
  {
    id: 'normal',
    label: 'Normal text',
    group: 'blocks',
    icon: Icons.normalText,
    shortcut: 'Mod+Alt+0',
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
    label: 'Quote',
    group: 'blocks',
    icon: Icons.blockquote,
    markdownHint: '>',
    shortcut: 'Mod+Shift+B',
    aliases: words('quote blockquote callout'),
    keywords: words('citation excerpt'),
    blockedReason: (context) => (context.inHeading ? 'Not in a heading' : null),
    can: (_editor, context) => !context.inBlockquote,
    run: (editor) => {
      editor.chain().focus().toggleBlockquote().run()
    }
  },
  {
    id: 'divider',
    label: 'Divider',
    group: 'insert',
    icon: Icons.divider,
    markdownHint: '---',
    aliases: words('hr divider line rule sep separator'),
    keywords: words('horizontal break section'),
    placesBelow: dividerGoesBelow,
    blockedReason: notInTableCell,
    can: (editor) =>
      Boolean(editor.schema.nodes.horizontalRule && editor.can().setHorizontalRule?.()),
    run: (editor, context) => {
      const { $from } = editor.state.selection
      if (dividerGoesBelow(context) || $from.depth > 1) {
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
    group: 'insert',
    icon: Icons.table,
    aliases: words('table tbl grid matrix'),
    keywords: words('columns rows spreadsheet'),
    note: '3×3',
    placesBelow: takesOwnLine,
    blockedReason: notInTableCell,
    can: (editor) =>
      Boolean(
        editor.schema.nodes.table &&
        editor.can().insertTable?.({ rows: 3, cols: 3, withHeaderRow: true })
      ),
    run: (editor, context) => {
      if (takesOwnLine(context)) insertBlockBelow(editor, 'table')
      else editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
    }
  },
  {
    id: 'picture',
    label: 'Media',
    group: 'insert',
    icon: Icons.image,
    aliases: words(
      'image img pic photo picture media video vid audio embed yt youtube vimeo soundcloud spotify loom'
    ),
    keywords: words('upload attachment gif'),
    placesBelow: (context) => context.inHeading,
    can: () => canOpenPadSurface('insertMedia'),
    run: (editor) => {
      openPadSurface('insertMedia', { editor })
    }
  },
  {
    id: 'sectionLink',
    label: 'Link',
    group: 'atCursor',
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
    group: 'insert',
    icon: Icons.codeBlock,
    markdownHint: '```',
    aliases: words('code codeblock pre snippet'),
    keywords: words('fence program source'),
    placesBelow: takesOwnLine,
    can: (editor) => Boolean(editor.schema.nodes.codeBlock),
    run: (editor, context) => {
      if (takesOwnLine(context)) insertBlockBelow(editor, 'codeBlock')
      else editor.chain().focus().toggleCodeBlock().run()
    }
  },
  {
    id: 'diagram',
    label: 'Diagram',
    group: 'insert',
    icon: Icons.diagram,
    aliases: words('diagram mermaid chart flow flowchart sequence gantt mindmap'),
    keywords: words('graph architecture'),
    placesBelow: takesOwnLine,
    can: (editor) => Boolean(editor.can().insertMermaid?.()),
    run: (editor, context) => {
      if (takesOwnLine(context)) insertBlockBelow(editor, 'diagram')
      else editor.chain().focus().insertMermaid().run()
    }
  }
]

/** The place rules live in `blockedReason`; `can` holds only the rest. */
export const isSlashItemAvailable = (
  item: SlashCatalogItem,
  editor: Editor,
  context: SlashContext
): boolean => !item.blockedReason?.(context) && item.can(editor, context)

export type InsertBlockId = 'table' | 'divider' | 'diagram'

/** A range would be replaced, so an inserted block goes to the end of the selection. */
const insertCaretPos = ({ state: { selection, doc } }: Editor): number =>
  selection.empty ? selection.from : Selection.near(doc.resolve(selection.to), -1).from

/** The slash menu never opens on the Title or in code, so the Insert menus refuse there. */
export function canInsertBlock(editor: Editor, id: InsertBlockId): boolean {
  const pos = insertCaretPos(editor)
  const $pos = editor.state.doc.resolve(pos)
  if ($pos.depth === 0 || isTitlePos($pos) || isInsideCodeBlock($pos)) return false
  const item = SLASH_ITEMS_BY_ID.get(id)
  const context = readSlashContext(editor, { from: pos, to: pos })
  return Boolean(item && isSlashItemAvailable(item, editor, context))
}

/** Runs the slash row, so placement has one home. */
export function insertBlock(editor: Editor, id: InsertBlockId): void {
  if (!canInsertBlock(editor, id)) return
  // The slash menu runs at a caret.
  if (!editor.state.selection.empty) editor.commands.setTextSelection(insertCaretPos(editor))
  SLASH_ITEMS_BY_ID.get(id)?.run(editor, readSlashContext(editor))
}

/** Browse-only rows. A typed query returns the named colors instead. */
export const SWATCH_MENU_ITEMS: readonly SlashCatalogItem[] = (
  [
    ['textColorMenu', 'Text color', Icons.textColor, 'text', 'textStyle'],
    ['highlightMenu', 'Highlight', Icons.highlight, 'highlight', 'highlight']
  ] as const
).map(([id, label, icon, kind, mark]) => ({
  id,
  label,
  group: 'atCursor',
  icon,
  aliases: [],
  opensSwatches: kind,
  can: (editor) => Boolean(editor.schema.marks[mark]),
  run: () => {}
}))

export const SLASH_ITEMS: readonly SlashCatalogItem[] = [
  ...TABLE_ACTION_ITEMS,
  ...HEADING_ITEMS,
  ...BLOCK_AND_MEDIA_ITEMS,
  ...INLINE_AND_ACTION_ITEMS,
  ...TEXT_COLOR_ITEMS,
  ...HIGHLIGHT_ITEMS
]

export const SLASH_ITEMS_BY_ID = new Map<string, SlashCatalogItem>(
  [...SLASH_ITEMS, ...SWATCH_MENU_ITEMS].map((item) => [item.id, item])
)

/** The rows of the Insert menus, named and drawn like the slash rows. */
export const INSERT_BLOCKS = (['table', 'divider', 'diagram'] as const).map((id) => {
  const { label, icon } = SLASH_ITEMS_BY_ID.get(id) as SlashCatalogItem
  return { id, label, icon }
})
