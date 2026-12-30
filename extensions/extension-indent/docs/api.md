# API reference

Part of the [`@docs.plus/extension-indent` README](../README.md).

## Options

Pass any of the three options to `Indent.configure({ … })`. Every key you leave out keeps the default below.

| Option                  | Type                  | Default                                                                                         | Description                                                                                                                      |
| ----------------------- | --------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `indentChars`           | `string`              | `'  '`                                                                                          | The command inserts or removes this text per step. Two spaces by default, often `'\t'`. An empty string turns both commands off. |
| `enabled`               | `boolean`             | `true`                                                                                          | Set to `false` to turn both commands off and leave Tab unclaimed, without removing the extension.                                |
| `allowedIndentContexts` | `IndentContextRule[]` | `[{ textblock: 'paragraph', parent: 'doc' }, { textblock: 'paragraph', parent: 'blockquote' }]` | Full allowlist for literal indent and outdent. See [below](#allowedindentcontexts).                                              |

### `allowedIndentContexts`

The option sets where literal indent applies. `indent()` and `outdent()` run only when the innermost textblock at the caret and its **immediate parent** both match one rule. For a selection, the same check runs at every covered line.

Each rule is `{ textblock: string, parent: string }`. Both values are Tiptap / ProseMirror `NodeType.name` strings. So they are lowercase type names such as `paragraph` and `heading`, never HTML tags such as `H1`. `Object.keys(editor.schema.nodes)` prints every type name in the running schema.

The option is a full allowlist, not a merge. Passing `allowedIndentContexts` to `configure()` replaces the default allowlist, so list every rule you keep.

| You want                                                         | Rules                                                                                                     |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Body and blockquote paragraphs (package default)                 | `{ textblock: 'paragraph', parent: 'doc' }` and `{ textblock: 'paragraph', parent: 'blockquote' }`        |
| Body paragraphs only                                             | `{ textblock: 'paragraph', parent: 'doc' }`                                                               |
| Blockquote paragraphs only                                       | `{ textblock: 'paragraph', parent: 'blockquote' }`                                                        |
| Headings                                                         | `{ textblock: 'heading', parent: 'doc' }`                                                                 |
| List item paragraphs                                             | `{ textblock: 'paragraph', parent: 'listItem' }`                                                          |
| Table cell and header-cell paragraphs, through the commands only | `{ textblock: 'paragraph', parent: 'tableCell' }` and `{ textblock: 'paragraph', parent: 'tableHeader' }` |

**Headings.** A heading is its own textblock type, so the default allowlist skips it. Add one rule for each parent you need:

```ts
Indent.configure({
  allowedIndentContexts: [
    { textblock: 'paragraph', parent: 'doc' },
    { textblock: 'paragraph', parent: 'blockquote' },
    { textblock: 'heading', parent: 'doc' }
  ]
})
```

**List item paragraphs.** Tab in a list item sinks the list item, and Shift-Tab lifts it. A rule here takes effect only where sink does not apply. The first item of any list, nested or not, has nothing to sink into. So Tab inserts a literal indent there. Shift-Tab always lifts, even an item with a literal indent. The indent stays, so call `editor.commands.outdent()` from a toolbar button to remove it. Under the default `nested: false`, a task item cannot sink. So Tab in a task item always reaches literal indent. Both `listItem` and `taskItem` hold the paragraph directly, so each needs its own rule:

```ts
Indent.configure({
  allowedIndentContexts: [
    { textblock: 'paragraph', parent: 'doc' },
    { textblock: 'paragraph', parent: 'listItem' },
    { textblock: 'paragraph', parent: 'taskItem' }
  ]
})
```

**Table cell paragraphs.** Tab in a table cell never falls through to literal indent. `@tiptap/extension-table` binds Tab at priority `100`, and it adds a row when no next cell exists. This extension's own handler also runs `goToNextCell` before `indent()`. So a `tableCell` rule takes effect through the commands, not through Tab. A header cell is a different node type, and `insertTable` adds a header row by default. So the top row needs a `tableHeader` rule:

```ts
Indent.configure({
  allowedIndentContexts: [
    { textblock: 'paragraph', parent: 'doc' },
    { textblock: 'paragraph', parent: 'tableCell' },
    { textblock: 'paragraph', parent: 'tableHeader' }
  ]
})

// Wire this to a toolbar button, not to Tab.
editor.chain().focus().indent().run()
```

**Turn literal indent off.** Pass an empty array. Tab still sinks lists and moves table cells:

```ts
Indent.configure({ allowedIndentContexts: [] })
```

## Commands

The extension registers five commands on `editor.commands`. `indent()` and `outdent()` run the `enabled`, `indentChars`, and context gate. The three list commands handle list items directly. This extension's Tab handler runs the list sink and the table move before `indent()`, so a toolbar button covers contexts Tab does not.

```ts
editor.chain().focus().indent().run()
editor.chain().focus().outdent().run()
editor.chain().focus().indentListItems().run()
editor.chain().focus().outdentListItems().run()
editor.chain().focus().outdentEmptyListItem().run()
```

Any non-empty selection indents at each line start, and it never replaces the selected text. See [Multiline selections](./guide.md#multiline-selections).

`editor.can()` checks each command without dispatching a transaction. Use it for toolbar disabled states:

```ts
const canIndent = editor.can().indent()
const canOutdent = editor.can().outdent()
const canIndentList = editor.can().indentListItems()
const canOutdentList = editor.can().outdentListItems()
```

`indent()` and `outdent()` return `true` only when they change the document. They return `false` in these cases:

- `enabled` is `false`, or `indentChars` is an empty string.
- The caret sits in a context no rule allows.
- A selection covers at least one line in a context no rule allows. The command rejects the whole run and leaves the document unchanged. See [Multiline selections](./guide.md#multiline-selections).
- A selection covers no line at all. A `NodeSelection` on a leaf block, such as a horizontal rule, lands here.
- `outdent()` finds no `indentChars` to remove. See [Outdent at the caret](./guide.md#outdent-at-the-caret) for the caret rules.

The three list commands (added in `2.5.0`):

- `indentListItems()` sinks every selected list item by one level. It returns `false` when no selected item can sink. Selected neighbors in one list move together, so none of them moves when the first item of the list is one of them.
- `outdentListItems()` lifts every selected list item by one level across mixed item types (`listItem` and `taskItem`). Nested items lift first.
- `outdentEmptyListItem()` turns an empty line ending a nested item into an item of the parent list.

## Keyboard shortcuts

The extension binds these keys on the editor document.

| Shortcut    | Context       | Action                                                                                |
| ----------- | ------------- | ------------------------------------------------------------------------------------- |
| `Tab`       | List item     | Sinks every selected item by one level.                                               |
| `Shift-Tab` | List item     | Lifts every selected item by one level. Nested items lift first.                      |
| `Enter`     | Empty line    | Turns an empty line that ends a nested item into an item of the parent list.          |
| `Backspace` | Item start    | Lifts a nested item whose parent item has the other type (`listItem` and `taskItem`). |
| `Tab`       | Anywhere else | Moves to the next table cell, or runs `indent()`.                                     |
| `Shift-Tab` | Anywhere else | Moves to the previous table cell, or runs `outdent()`.                                |

An item is selected when the selection reaches its first line. An item moves with its sub-lists. A lift out of a parent of the other type gives the item that type, so a task loses its checkbox.

The `Backspace` action also runs for `Mod-Backspace` and `Shift-Backspace`, and on Apple devices for `Ctrl-h` and `Alt-Backspace`.

**The list keys** register at priority `101`, above the Tiptap default `100`. So they run before the keys of `@tiptap/extension-list` and `@tiptap/extension-table`. `Enter` and `Backspace` return `false` when they have nothing to do in a list, and the next keymap gets the key. In a list outside a table, `Tab` and `Shift-Tab` always take the key, even when no item moves.

**The other keys** register at priority `25`. Tiptap sorts extensions by descending priority, so other extensions claim Tab first. A handler that returns `false` lets the key fall through to the browser default. Tab focus navigation keeps working outside a list.

### Lists and tables

A list keeps Tab inside the editor. In a table cell, a first item moves to the next cell, and Shift-Tab on a top-level item moves to the previous cell. To leave the editor from any place, press Escape and then Tab or Shift-Tab. That one press skips every Tab binding, also those of other extensions. Another key or a click cancels it. If another extension handles the Escape, the exit does not start.

`@tiptap/extension-table` adds cell navigation. `@tiptap/extension-list` gives the `listItem` and `taskItem` nodes. `taskItem` can nest only when `TaskItem` runs `nested: true`. `@tiptap/starter-kit` already ships `listItem`.

See [Commands](#commands) for `indentListItems()`, `outdentListItems()`, and `outdentEmptyListItem()`.

## Caveats

Literal indent is text, not a node attribute, and Tab is a shared key. Both facts explain every caveat below.

- Two leading spaces can disappear on screen. The browser paints a whitespace run as one space, unless `white-space` on the editor element keeps the run. `@tiptap/core` injects that rule by default. So the indent collapses only when you pass `injectCSS: false` or override the rule. See [Styling](./guide.md#styling).
- Headings, code blocks and every textblock outside the allowlist ignore Tab. The extension leaves the key alone there, so the browser moves focus out of the editor. Shift-Tab with no indent to remove does the same. Add one rule for each textblock and parent you need.
- In a list item, Tab sinks the item and Shift-Tab lifts it. In a table cell, a first item moves to the next cell. Outside a table, Tab stays in the editor with no sink. Press Escape and then Tab to leave. A `{ textblock: 'paragraph', parent: 'listItem' }` rule makes Tab insert a literal indent there. Items that can sink still sink with the rule present. Shift-Tab still lifts the item and keeps the indent, so call `editor.commands.outdent()` from a toolbar button instead. Task items need their own rule, `{ textblock: 'paragraph', parent: 'taskItem' }`. See [List item paragraphs](#allowedindentcontexts).
- `configure({ allowedIndentContexts })` replaces the default allowlist instead of merging into it. Passing one rule drops both defaults, so list every rule you keep.
- Tab in a table cell never inserts an indent, whatever your allowlist holds. `@tiptap/extension-table` binds Tab at priority `100` and claims the key. It moves to the next cell, and in the last cell it adds a row. Call `editor.commands.indent()` from a toolbar button instead. The command needs a `{ textblock: 'paragraph', parent: 'tableCell' }` rule, and a `tableHeader` rule for header cells. Without them it returns `false`.
- `CodeBlock` with `enableTabIndentation: true` inserts its own spaces, not `indentChars`. It binds Tab at priority `100`, and it sizes the indent from its own `tabSize`. To use `indentChars` there, keep the option `false` and add a `codeBlock` rule. For a top-level code block, that rule is `{ textblock: 'codeBlock', parent: 'doc' }`.
- `indentChars: ''` is not a full off switch. Both commands return `false` on an empty string, but the Tab handler still runs the list sink and the table move. Use `enabled: false` to leave Tab unclaimed.
- `editor.getHTML()` writes the indent out, and `setContent(savedHtml)` drops it on load. HTML parsing collapses a whitespace run unless you pass `parseOptions`. See [Persistence](./guide.md#persistence).
- In Markdown, an indent does not survive reliably. This covers `@tiptap/markdown`. Markdown has no indent syntax, so export writes the literal leading characters. On import, a two-space indent on a paragraph survives. Four or more spaces, or one tab, start a code block. Two steps at the two-space default make four spaces, so they start a code block too. Right after a list, a line indented two or more spaces, or one tab, joins the last list item. The line loses some or all of its indent. To keep it, store `getJSON()` instead.

## TypeScript

Four named exports, and nothing else:

- **Extension** — `Indent`. Its registered name is `'indent'`. `editor.extensionManager` looks it up under that name, and a preset excludes it by that name.
- **Types** — `IndentOptions` (the resolved option object) and `IndentContextRule` (`{ textblock: string; parent: string }`).
- **Function** — `restoreLineSelection(before, tr)` (added in `2.5.0`). `before` holds the `doc` and `selection` from before a change. It keeps the selection on the same line and offset in `tr`.

`indent`, `outdent`, `indentListItems`, `outdentListItems`, and `outdentEmptyListItem` are declared on the Tiptap `Commands` interface. So `editor.commands.*` and `editor.chain().*` type-check after the import.

`IndentContext` is not exported from the package root.
