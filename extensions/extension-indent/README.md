# @docs.plus/extension-indent

[![docs.plus](https://raw.githubusercontent.com/docs-plus/docs.plus/main/apps/webapp/public/badges/badge-docsplus.svg)](https://github.com/docs-plus/docs.plus)
[![Version](https://img.shields.io/npm/v/@docs.plus/extension-indent.svg?label=version)](https://www.npmjs.com/package/@docs.plus/extension-indent)
[![Downloads](https://img.shields.io/npm/dm/@docs.plus/extension-indent.svg)](https://npmcharts.com/compare/@docs.plus/extension-indent)
[![License](https://img.shields.io/npm/l/@docs.plus/extension-indent.svg)](https://www.npmjs.com/package/@docs.plus/extension-indent)
[![Discord](https://img.shields.io/badge/discord-community-5865F2?logo=discord&logoColor=white)](https://discord.gg/25JPG38J59)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/docs-plus/docs.plus/main/extensions/extension-indent/assets/preview-dark.png">
    <img alt="Paragraph with two-space Tab indent at the start of the line" width="640" src="https://raw.githubusercontent.com/docs-plus/docs.plus/main/extensions/extension-indent/assets/preview-light.png">
  </picture>
</p>

Tiptap extension for literal indent: Tab inserts an indent string at the caret or at each selected line start, and Shift-Tab removes it. The indent is plain text in the document, not a node attribute or CSS.

Try it live in the [Extension Lab](https://lab.docs.plus/indent/). You can read the output and copy the code there.

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/docs-plus/docs.plus/tree/main/extensions/extension-indent/examples/vanilla?file=main.ts)

## Why use it

- **Lists and tables keep Tab.** In a list item, Tab sinks the item and Shift-Tab lifts it, for every mix of item types. In a table cell, a first item and a top-level item move between cells. Outside a list, `@tiptap/extension-table` moves between cells first. `@tiptap/starter-kit` includes the list extension, but not the table extension.
- **Keyboard users can still leave the editor.** Outside a list, when nothing claims Tab, the key falls through to the browser default. In a list, Tab stays in the editor, so press Escape and then Tab to move focus out.
- **You choose where indent applies.** Each rule names a textblock type and its direct parent type, never a further ancestor. So a paragraph in a list item inside a blockquote has parent `listItem`, and only a `listItem` rule covers it. The default allowlist holds two rules: paragraphs under `doc`, and paragraphs under `blockquote`. Headings, code blocks and every other textblock stay excluded until you add a rule.
- **Selections indent line by line.** Any non-empty selection indents at each line start, and it never replaces the selected text. A line is one non-empty textblock, such as a paragraph. A hard break does not start a new line.

## Install

```sh
npm install @docs.plus/extension-indent
```

Or use `pnpm add @docs.plus/extension-indent`, `yarn add @docs.plus/extension-indent`, or `bun add @docs.plus/extension-indent`.

Requires **`@tiptap/core` ^3.33.1** and **`@tiptap/pm` ^3.33.1** (Tiptap 3.x). Keep every other `@tiptap/*` package, `@tiptap/starter-kit` included, on the same version as `@tiptap/core`.

This package imports no React, Vue, or Next.js code. Use it from a plain page, Vite, React, Vue, Svelte, Next.js, Nuxt, or SvelteKit. Create the editor in the browser.

React Native has no DOM. Load the editor in a web view.

Installs with no runtime dependencies.

Coming from `0.1.x`? Read [Migrating from 0.1.x](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/docs/migration.md#migrating-from-01x) first. `2.0.0` needs Tiptap 3. It replaces `allowedNodeTypes`, a list of type names, with `allowedIndentContexts`, a list of `{ textblock, parent }` rules. It also drops `indentCSS`, the UMD file and deep imports.

On `2.x` already? [Upgrading within 2.x](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/docs/migration.md#upgrading-within-2x) lists the Tiptap range each release needs. `2.4.0` fixes `Tab` and `Shift-Tab` inside nested mixed lists. `2.5.0` adds list commands and `restoreLineSelection`, and it keeps `Tab` inside lists.

## Quickstart

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/docs-plus/docs.plus/tree/main/extensions/extension-indent/examples/vanilla?file=main.ts)

Run this Quickstart in your browser first, with nothing to install. The app lives in [`examples/vanilla`](https://github.com/docs-plus/docs.plus/tree/main/extensions/extension-indent/examples/vanilla).

The host page needs one mount point: `<div id="editor"></div>`. The snippet also imports `@tiptap/starter-kit`. Add it with `npm install @tiptap/starter-kit` when your app has none yet.

The editor below indents body paragraphs, blockquote paragraphs and headings.

```ts
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Indent } from '@docs.plus/extension-indent'

const editor = new Editor({
  // Your page must already hold this element, or the editor never mounts.
  element: document.querySelector('#editor'),
  content: '<p>Press Tab at the start of this line.</p>',
  extensions: [
    StarterKit,
    Indent.configure({
      // This array replaces the default allowlist, so list every rule you keep.
      allowedIndentContexts: [
        { textblock: 'paragraph', parent: 'doc' },
        { textblock: 'paragraph', parent: 'blockquote' },
        { textblock: 'heading', parent: 'doc' }
      ]
    })
  ]
})
```

The snippet keeps `indentChars` at the two-space default, and it needs no CSS. You need one CSS rule only when you pass the `Editor` option `injectCSS: false`, or when your stylesheet overrides `white-space` on `.ProseMirror`. See [Styling](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/docs/guide.md#styling). In React, pass the same `extensions` array to `useEditor` from `@tiptap/react`.

You should see one paragraph that asks you to press Tab. Click before its first word and press Tab: the text moves two spaces to the right. Press Shift-Tab to move it back.

## Caveats

- **Tab in a table cell never inserts an indent, whatever your allowlist holds.** `@tiptap/extension-table` moves to the next cell, and in the last cell it adds a row. Call `editor.commands.indent()` from a toolbar button instead. The command needs a `{ textblock: 'paragraph', parent: 'tableCell' }` rule, and a `tableHeader` rule for header cells. Without them it returns `false`.
- **`configure({ allowedIndentContexts })` replaces the default allowlist instead of merging into it.** Passing one rule drops both defaults, so list every rule you keep.
- **Headings, code blocks and every textblock outside the allowlist ignore Tab.** The extension leaves the key alone there, so the browser moves focus out of the editor. Shift-Tab with no indent to remove does the same. Add one rule for each textblock and parent you need.
- **In a list item, Tab sinks the item and Shift-Tab lifts it.** In a table cell, a first item moves to the next cell. Outside a table, Tab stays in the editor with no sink. Press Escape and then Tab to leave. A `{ textblock: 'paragraph', parent: 'listItem' }` rule makes Tab insert a literal indent there. Items that can sink still sink with the rule present. Shift-Tab still lifts the item and keeps the indent, so call `editor.commands.outdent()` from a toolbar button instead. Task items need their own rule, `{ textblock: 'paragraph', parent: 'taskItem' }`. See [List item paragraphs](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/docs/api.md#allowedindentcontexts).
- **`editor.getHTML()` writes the indent out, and `setContent(savedHtml)` drops it on load.** See [Keep the indent in saved HTML](#keep-the-indent-in-saved-html).
- **In Markdown, an indent does not survive reliably.** This covers `@tiptap/markdown`. Export writes the literal leading characters. On import, a two-space indent on a paragraph survives. Four or more spaces, or one tab, start a code block. Two steps at the two-space default make four spaces, so they start a code block too. Right after a list, a line indented two or more spaces, or one tab, joins the last list item. The line loses some or all of its indent. To keep it, store `getJSON()` instead.

The full list, with the reason for each, is in [Caveats](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/docs/api.md#caveats).

## Common tasks

### Add toolbar buttons

Both commands run the same `enabled`, `indentChars` and context gate as the Tab key. The context gate is the `allowedIndentContexts` check at the caret, or at each selected line.

```ts
editor.chain().focus().indent().run()
editor.chain().focus().outdent().run()
```

`editor.can()` runs the context gate without dispatching a transaction. Use it for the disabled state of a toolbar button:

```ts
const canIndent = editor.can().indent()
const canOutdent = editor.can().outdent()
```

See [Commands](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/docs/api.md#commands) for the cases where both return `false`.

### Keep the indent in saved HTML

HTML parsing collapses a whitespace run and strips the leading one. Pass `parseOptions` to keep it:

```ts
editor.commands.setContent(savedHtml, { parseOptions: { preserveWhitespace: true } })
```

The `Editor` constructor parses `content` the same way. There, `parseOptions` is a top-level option:

```ts
const editor = new Editor({
  extensions: [StarterKit, Indent],
  content: savedHtml,
  parseOptions: { preserveWhitespace: true }
})
```

This keeps every whitespace run in that HTML, not only the indent. Whitespace between block tags is still dropped. `editor.getJSON()` round-trips the indent with no extra option. See [Persistence](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/docs/guide.md#persistence).

### Indent with a tab character

`indentChars` sets the text each step inserts or removes. Two spaces is the default, and `'\t'` is a common choice:

```ts
Indent.configure({ indentChars: '\t' })
```

A tab indent becomes a code block on Markdown import. See [Caveats](#caveats).

## Documentation

| Guide                                                                                                       | What it covers                                                                                                          |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| [API reference](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/docs/api.md)   | Options, `allowedIndentContexts` recipes, commands, keyboard shortcuts and Tab order, the full caveats list, TypeScript |
| [Guide](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/docs/guide.md)         | Styling, multiline selections, outdent at the caret, persistence                                                        |
| [Migration](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/docs/migration.md) | `0.1.x` to `2.x` breaking changes, and the Tiptap range for each `2.x` release                                          |
| [Changelog](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/CHANGELOG.md)      | Every release and its breaking changes                                                                                  |
| [For AI coding agents](https://cdn.jsdelivr.net/npm/@docs.plus/extension-indent/README.md)                  | This README as plain Markdown for your agent. The docs are also on [Context7](https://context7.com/docs-plus/docs.plus) |

## Part of docs.plus

This extension is built for and maintained by [docs.plus](https://docs.plus). docs.plus is a free, real-time collaboration tool that lets communities organize knowledge hierarchically, with a chat thread on every heading. docs.plus runs these packages from source in production, so every release is exercised there before it reaches npm.

- Website: [docs.plus](https://docs.plus)
- Project README: [docs-plus/docs.plus](https://github.com/docs-plus/docs.plus#readme)
- Sibling extensions and recommended pairings: [extensions/README.md](https://github.com/docs-plus/docs.plus/blob/main/extensions/README.md)

## Contributing

Bug reports and PRs welcome. Setup, test commands, and the playground harness live in [CONTRIBUTING.md](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-indent/CONTRIBUTING.md).

## License

MIT — see [LICENSE](https://github.com/docs-plus/docs.plus/blob/main/LICENSE).
