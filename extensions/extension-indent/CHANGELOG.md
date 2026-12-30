# Changelog

All notable changes to `@docs.plus/extension-indent` are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/); the project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [2.5.0] — 2026-12-30

### Highlights

- List keys now stay in the list. `Tab` never leaves the editor from a list item, and list keys work inside table cells ([#940](https://github.com/docs-plus/docs.plus/issues/940)).
- **Upgrading from 2.4.0.** No export or option was removed, and the Tiptap range stays the same. Check these if your app depends on the old behaviour ([#940](https://github.com/docs-plus/docs.plus/issues/940)):
  - Outside a table, `Tab` on a first list item no longer moves focus out of the editor. Tell keyboard users to press Escape and then `Tab`.
  - `Tab` and `Shift-Tab` now run at priority `101` in every list item. In 2.4.0 they did so only where a task item and a list item were nested in each other. `Enter` on an empty line that ends a nested item also runs at `101`. So does `Backspace` at the start of a nested item of another kind. A binding of yours at the default priority `100` can lose the key in these places. Give your extension a priority above `101` to run first.

### Added

- `indentListItems()`, `outdentListItems()` and `outdentEmptyListItem()` commands ([#940](https://github.com/docs-plus/docs.plus/issues/940), [#942](https://github.com/docs-plus/docs.plus/issues/942)).
- `restoreLineSelection(before, tr)` export. It keeps a selection on the same line after a change that rebuilds nodes but keeps the line order ([#940](https://github.com/docs-plus/docs.plus/issues/940)).

### Changed

- `Tab` in a list item now stays in the editor, also on a first item. Press Escape and then `Tab` to move focus out ([#940](https://github.com/docs-plus/docs.plus/issues/940)). This works from every place in the editor. After Escape, the next `Tab` or `Shift-Tab` skips every `Tab` binding, also those of other extensions. With `enabled: false`, the extension takes no key at all ([#1008](https://github.com/docs-plus/docs.plus/issues/1008)).

### Fixed

- `Tab` and `Shift-Tab` inside a table cell now sink and lift list items. A first item and a top-level item still move between cells ([#940](https://github.com/docs-plus/docs.plus/issues/940)).
- `Enter` on an empty nested item now gives an item of the parent list, not a line with no marker ([#940](https://github.com/docs-plus/docs.plus/issues/940)).
- `Backspace` at the start of a nested item of another kind now lifts it into the parent list. It takes the type of the parent item, so a task loses its checkbox ([#940](https://github.com/docs-plus/docs.plus/issues/940)).
- `Shift-Tab` over a selection no longer lifts a parent item whose first line was not selected ([#940](https://github.com/docs-plus/docs.plus/issues/940), [#942](https://github.com/docs-plus/docs.plus/issues/942)).
- A range that reaches several items now keeps its selection after `Tab` and `Shift-Tab` ([#940](https://github.com/docs-plus/docs.plus/issues/940), [#942](https://github.com/docs-plus/docs.plus/issues/942)).
- `Tab` in a task list with `TaskItem` `nested: false` no longer throws `TransformError` ([#940](https://github.com/docs-plus/docs.plus/issues/940)).

### Documentation

- The README links to the [Extension Lab](https://lab.docs.plus/indent/), where you can try the package live.

## [2.4.0] — 2026-12-11

### Changed

- Raised `@tiptap/core` and `@tiptap/pm` peer dependency floors from `^3.32.2` to `^3.33.1` ([#701](https://github.com/docs-plus/docs.plus/issues/701)). `@tiptap/core` declares `^3.33.1` directly instead of pinning through the workspace catalog ([#723](https://github.com/docs-plus/docs.plus/issues/723)).

### Fixed

- `Tab` and `Shift-Tab` inside nested mixed lists (for example a `taskItem` inside a `listItem`,
  or a `listItem` inside a `taskItem`) now target the innermost ancestor list item first, and
  `Shift-Tab` lifts the inner item into a sibling of its immediately enclosing outer list item
  while keeping trailing siblings nested ([#679](https://github.com/docs-plus/docs.plus/issues/679)).

### Internal

- `typecheck` runs `bun check --no-script` on `tsconfig.json` and `tsconfig.test.json`, not
  `tsc` ([#794](https://github.com/docs-plus/docs.plus/issues/794)).

## [2.3.0] — 2026-11-09

No behaviour change. The Tiptap peer floor rises to `^3.32.2`, aligned to the family.

### Changed

- The `@tiptap/core` and `@tiptap/pm` peer floor is now `^3.32.2`. It was `^3.31.3`. If your app runs an older Tiptap 3, upgrade both packages first.

### Documentation

- The README and `docs/api.md` Caveats now say what Markdown does to an indent ([#606](https://github.com/docs-plus/docs.plus/issues/606)). Export writes the literal leading characters. On import, four or more spaces, or one tab, start a code block. Right after a list, a line indented two or more spaces, or one tab, joins the last list item. The line loses some or all of its indent.
- `docs/migration.md` is now one Migration page with two sections. The new [Upgrading within 2.x](docs/migration.md#upgrading-within-2x) section lists the Tiptap range each `2.x` release needs. It also says to keep every `@tiptap/*` package on one version.
- The table-cell caveat now names the `tableCell` and `tableHeader` rules that `indent()` needs. The table caveat also says Tab adds a row in the last cell. A new list caveat says Tab sinks and Shift-Tab lifts a list item. The first item at any level cannot sink. Shift-Tab lifts even an item with a literal indent, so call `outdent()` to remove that indent.
- The README defines a line: one non-empty textblock. A hard break does not start a new line.
- The Markdown caveat now names `@tiptap/markdown`, and the README says a two-space paragraph indent survives import. The `preserveWhitespace` note says the option keeps every whitespace run, not only the indent.
- The README now shows the `Editor` constructor form of `parseOptions` for saved HTML. It shows the `taskItem` rule, and it says items that can sink still sink under a `listItem` rule. It says a paragraph in a list item inside a blockquote needs the `listItem` rule.
- The Markdown caveat says two steps at the two-space default start a code block on import. The Upgrading within 2.x section now asks for one Tiptap version in one install command.
- On npm, the docs.plus badge now opens the docs.plus repository. Before, a click opened the badge image.

### Internal

- The package `author` field and the `LICENSE` copyright line now name Harvey Marzban.

## [2.2.0] — 2026-10-22

No behaviour change; aligned to the family.

### Documentation

- The README links to the new Discord invite ([#480](https://github.com/docs-plus/docs.plus/issues/480)).

## [2.1.0] — 2026-10-13

Aligned to docs.plus 2.1.0 family release. No behavioral changes since 2.0.0.

### Changed

- The `@tiptap/core` and `@tiptap/pm` peer floor rises from `^3.22.3` to `^3.31.3`.

### Documentation

- The README is a short start page. It covers why to use it, install,
  a Quickstart that shows a result, the caveats that fail with no error,
  and common tasks.
- The full reference moved to `docs/` on GitHub (`api.md`, `guide.md`, `migration.md`).
- The install line leads with `npm install`. `pnpm`, `yarn` and `bun`
  follow on the next line.
- An **Open in StackBlitz** button runs the Quickstart in the browser.
  The app lives in `examples/vanilla`, and preflight fails when it differs
  from the README.
- A "For AI coding agents" row points agents at this README as plain
  Markdown on jsDelivr.

## [2.0.0] — 2026-08-11

First npm release since `0.1.1`. The major aligns the package with the docs.plus extension-family `2.x` line; the `0.2.0` milestone below never shipped, so everything since `0.1.1` lands here.

### Highlights

- **Tab / Shift-Tab precedence** — list sink/lift and table-cell navigation run before literal indent; `0.1.1` always inserted `indentChars` on Tab.
- **`allowedIndentContexts` allowlist** — literal indent applies only in explicit `{ textblock, parent }` pairs (default: `paragraph` under `doc` or `blockquote`).
- **Multiline-safe position math** — select-all and mid-word selections clamp to textblock boundaries; outdent no longer deletes hard breaks.
- **Jest matrix + clean-room Cypress** — `allowedIndentContexts` behavior table in Jest; real keypresses against built `dist/` on port 5175.

### Breaking

- `allowedNodeTypes` is replaced by `allowedIndentContexts`, an explicit allowlist of `{ textblock, parent }` type-name pairs (default: `paragraph` under `doc` or `blockquote`). Map each old name to one pair per parent — `['paragraph']` → `[{ textblock: 'paragraph', parent: 'doc' }]` — and note that `[]` now disables literal indent instead of allowing it everywhere. Migration guide in the README.
- The `IndentContext` helper type (resolved textblock + parent at a position) is no longer exported from the package root; `IndentContextRule` and `IndentOptions` remain.
- `allowedIndentContexts` is required on the resolved `IndentOptions` type. `configure()` still accepts partials; the default allowlist is unchanged.

### Migrating from 0.1.x

Map each `allowedNodeTypes` name to one `{ textblock, parent }` pair per parent you need:

```ts
// 0.1.x
Indent.configure({ allowedNodeTypes: ['paragraph'] })
// 2.x
Indent.configure({
  allowedIndentContexts: [{ textblock: 'paragraph', parent: 'doc' }]
})
```

`[]` now disables literal indent instead of allowing it everywhere.

If you imported the `IndentContext` helper type, remove the import or define the shape locally — `IndentContextRule` and `IndentOptions` remain exported:

```ts
// 0.1.x
import type { IndentContext } from '@docs.plus/extension-indent'
// 2.x
type IndentContext = { textblockName: string; parentName: string }
```

No action is needed for `allowedIndentContexts` becoming required on the resolved `IndentOptions` type — `configure()` still accepts partials and the default allowlist is unchanged.

### Fixed

- Tab / Shift-Tab table-cell delegation never fired — `editor.can()` is now invoked, so `goToNextCell` / `goToPreviousCell` run when a table extension is present.
- Shift-Tab with the caret at the very start of an indented line now removes the line's leading indent. It was a no-op: the `removeLeading` branch checked the text _before_ the caret, which is always empty at line start.
- Outdent no longer deletes hard breaks (or other zero-width inline nodes) in place of indent characters. Delete windows are verified against document text in both caret and multiline paths.
- Multiline operations start every line at its textblock start — mid-word selection starts no longer inject indent mid-word, and select-all (`AllSelection`) indents eligible blocks.
- Multiline indent/outdent resolves line positions in one linear walk instead of a binary search per line, each probe of which re-measured the whole selection. Select-all + Tab over 4,000 paragraphs dropped from 3.3 s to 0.54 s. The extension's own scan is now 13 ms. What remains is ProseMirror's view update for that many changed blocks.
- `indent()` no longer reports success when the selection resolves no lines. A selection that only spans a block boundary, or a `NodeSelection` on a leaf block such as a horizontal rule, returned `true` without changing anything. Tab was claimed and dead, and `can().indent()` told host toolbars the command was available.
- `indentChars: ''` no longer claims Tab and Shift-Tab. Both commands dispatched an empty transaction and returned `true`, so the keypress never reached the browser's focus handling.
- Multiline indent/outdent reads every range of the selection instead of the first alone. A table `CellSelection` exposes only its head cell on `from`/`to`, so the rest of the selected rectangle was skipped.

### Documentation

- The README now states where indentation survives. `getJSON()` and collaborative state round-trip it, while `getHTML()` → `setContent()` needs `parseOptions: { preserveWhitespace: true }` or `'full'`, or the indent is parsed away.

### Internal

- The published manifest no longer declares `engines` — the monorepo's Node floor gated engine-strict consumer installs even though the shipped bundle is plain browser-targeted ESM/CJS.
- Added a clean-room Cypress E2E suite (`@docs.plus/playground`, port 5175) running real keypresses against the built `dist/` — paragraph indent/outdent, reversibility, multiline position math, and the disabled-context gate. The Jest suite keeps ownership of the full `allowedIndentContexts` matrix.

## [0.2.0]

Internal milestone — never published to npm. Baseline before this changelog: literal indent/outdent gated by `allowedIndentContexts` (a `(textblock, parent)` allowlist). That baseline also delegated Tab / Shift-Tab to list sink/lift and table-cell navigation before literal indent.
