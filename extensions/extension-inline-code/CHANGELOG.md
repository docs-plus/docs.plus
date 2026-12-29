# Changelog

All notable changes to `@docs.plus/extension-inline-code` are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/); the project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [2.5.0] — 2026-12-30

Aligned to docs.plus 2.5.0 family release. No behavioral changes since 2.4.0.

### Documentation

- The README links to the [Extension Lab](https://lab.docs.plus/#inline-code), where you can try the package live.

## [2.4.0] — 2026-12-11

### Highlights

- Other marks may now sit on inline code text, as in Notion. Bold, italic, strike, highlight and links stay when you apply inline code ([#721](https://github.com/docs-plus/docs.plus/issues/721)).

### Changed

- Raised `@tiptap/core` and `@tiptap/pm` peer dependency floors from `^3.32.2` to `^3.33.1` ([#701](https://github.com/docs-plus/docs.plus/issues/701)). `@tiptap/core` declares `^3.33.1` directly instead of pinning through the workspace catalog ([#723](https://github.com/docs-plus/docs.plus/issues/723)).
- The mark no longer sets `excludes: '_'`. Before, applying inline code removed every other mark from the selection. A Markdown import dropped the bold from ``**`x`**``, and a schema check refused that text.
- Over a span that carries StarterKit's `code` mark, `setInlineCode()` and `toggleInlineCode()` now change nothing. Before, they replaced `code` with `inlineCode`. `Mod-e` over that span now removes `code`, so the text ends plain. Before, the span stayed `code`. Hosts with `StarterKit.configure({ code: false })` see no change. To keep the old conversion, extend the mark with `excludes: 'inlineCode code'`, as docs.plus does in its pad.

### Documentation

- The Caveats no longer say that inline code removes other marks.
- A new caveat: with `@tiptap/markdown`, bold, italic, strike or highlight on code exports with the delimiters inside the backticks, such as `` `**x**` ``. No error is raised. The caveat gives the fix for a Markdown export.
- The StarterKit `code` caveats describe the new `Mod-e` and command results.

### Internal

- `typecheck` runs `bun check --no-script`, not `tsc --noEmit`
  ([#794](https://github.com/docs-plus/docs.plus/issues/794)).

## [2.3.0] — 2026-11-09

No behaviour change. The Tiptap peer floor rises to `^3.32.2`, aligned to the family.

### Changed

- The `@tiptap/core` and `@tiptap/pm` peer floor is now `^3.32.2`. It was `^3.31.3`. If your app runs an older Tiptap 3, upgrade both packages first.

### Documentation

- On npm, the docs.plus badge now opens the docs.plus repository. Before, a click opened the badge image.
- The README says what changes from 2.2.0, and that `@tiptap/core` and `@tiptap/pm` are peer dependencies.
- The README says the Safari before 16.4 fallback covers both rules and every iOS browser before 16.4.
- The README names the `inlineCode` mark, the three commands, and the stored JSON rename. Its opening lines say what `Mod` means.
- The README Markdown task shows the `@tiptap/markdown` install and import.
- The sample CSS keeps a plain `background` line for browsers without `light-dark()`, such as Safari before 17.5.
- The sample CSS sets the text `color` too, so the span stays readable in dark mode on Safari before 17.5. The docs say the page needs `color-scheme: light dark`.
- The docs say which pastes convert. A paste from a Tiptap or ProseMirror editor keeps its backticks. An empty pair or double backticks stay literal.
- The stored JSON caveat says Tiptap logs the `RangeError` as a console warning by default, and does not throw it to your code.
- The README says `@tiptap/extension-code` must go too, and that every `@tiptap/*` package should share one version.
- The StarterKit and `@tiptap/markdown` install lines now pin `^3.32.2`, the same version as the peers.
- The 2.2.0 upgrade note says why the floor rose, why Tiptap moves first, and that 2.3.0 adds no exports or types.
- The Safari before 16.4 note gives a paste example, and says that `Mod-e`, `ArrowRight` and Markdown work the same there.
- The docs say that after the closing backtick the next character is plain in any paragraph. Backticks in a code block stay literal.
- A new caveat: a code span that holds a backtick breaks on Markdown export, with no error. A Markdown import of a double-backtick span creates such a span.

### Internal

- The package `author` field and the `LICENSE` copyright line now name Harvey Marzban.

## [2.2.0] — 2026-10-22

No behaviour change; aligned to the family.

### Documentation

- The README and the guide describe the Safari before 16.4 fallback correctly ([#485](https://github.com/docs-plus/docs.plus/issues/485)).
- The README links to the new Discord invite ([#480](https://github.com/docs-plus/docs.plus/issues/480)).

## [2.1.0] — 2026-10-13

### Highlights

- The package now loads on Safari and iOS Safari before 16.4, which have no RegExp lookbehind.
- The README is a short start page. An **Open in StackBlitz** button runs its Quickstart in the browser.
- The full reference moved to `docs/api.md`, `docs/guide.md` and `docs/migration.md` on GitHub.

### Changed

- Require `@tiptap/core` and `@tiptap/pm` `^3.31.3`. Version 2.0.0 required `^3.22.3`.

### Fixed

- The package loads on Safari and iOS Safari before 16.4. In 2.0.0, `inputRegex` and `pasteRegex` were lookbehind regex literals. Those engines cannot parse them, so the script that held the package failed to load. The package now builds both regexes at runtime.
- On those engines, `inputRegex` and `pasteRegex` fall back to the upstream `@tiptap/extension-code` pattern. There, a non-space character before the opening backtick is deleted. Engines with lookbehind keep that character plain, as before.

### Documentation

- The README is a short start page. It covers why to use the package, install, a Quickstart that shows a result, the caveats that fail with no error, and common tasks.
- The full reference moved to `docs/` on GitHub: `api.md`, `guide.md` and `migration.md`.
- The install line leads with `npm install`. `pnpm`, `yarn` and `bun` follow on the next line.
- The README names the hosts that can load the package, and says to load the editor in a web view on React Native.
- An **Open in StackBlitz** button runs the Quickstart in the browser. The app lives in `examples/vanilla`. The extension preflight fails when the app drifts from the README.
- A "For AI coding agents" row points agents at this README as plain Markdown on jsDelivr.
- The Quickstart mounts the editor, loads a sample line, and adds a CSS rule that stays readable in dark mode.
- The Caveats in the README and in `docs/api.md` list the `RangeError` that stored JSON with a `code` mark throws.
- The Discord badge uses a working invite link.

### Internal

- The npm keywords `tiptap extension` and `inline code` are now `tiptap-extension` and `inline-code`.

## [2.0.0] — 2026-08-11

### Highlights

- First npm release of this package; the 0.x line below was internal to the docs.plus monorepo and never published.

### Breaking

- Removed the `Mod-Shift-c` shortcut — it collided with Chromium DevTools' inspect-element. Use `Mod-e`.
- The mark now sets `excludes: '_'`: applying inline code removes other marks from the selection, matching `@tiptap/extension-code`.

### Migrating from `@tiptap/extension-code` and unpublished 0.x

The `0.x` line below was internal to the docs.plus monorepo and never shipped to npm. If you use Tiptap's built-in `Code` mark today:

1. `bun remove @tiptap/extension-code` (or drop it from StarterKit — see step 3).
2. `bun add @docs.plus/extension-inline-code`
3. `StarterKit.configure({ code: false })` — InlineCode owns the `<code>` tag and `Mod-e` at priority 101.
4. Replace `editor.commands.toggleCode()` with `toggleInlineCode()` (or keep `Mod-e` — same binding).
5. Drop `Mod-Shift-c` if you documented it; only `Mod-e` remains.

```ts
// @tiptap/extension-code
new Editor({ extensions: [StarterKit] })
editor.commands.toggleCode()

// @docs.plus/extension-inline-code
new Editor({ extensions: [StarterKit.configure({ code: false }), InlineCode] })
editor.commands.toggleInlineCode()
```

Visually identical `<code>` output; `isActive('code')` becomes `isActive('inlineCode')`.

`excludes: '_'` needs no action if you are coming from `@tiptap/extension-code` — that mark already sets it.

### Changed

- Entering inline code from a collapsed caret now uses a ProseMirror stored mark instead of inserting a zero-width space. No placeholder character enters the document.
- `ArrowRight` at the end of the document clears the stored code mark instead of inserting a space — a navigation key no longer mutates the document. The keypress still reaches the browser, so the caret keeps its native motion in right-to-left text, where `ArrowRight` moves backward. The custom `ArrowLeft` exit was removed.
- `setInlineCode` / `toggleInlineCode` / `unsetInlineCode` now delegate to Tiptap's standard `setMark` / `toggleMark` / `unsetMark`. Command names are unchanged.
- Raised the mark `priority` to 101. InlineCode now wins backtick input, paste, and `Mod-e` over StarterKit's `code` mark when a host leaves it enabled (instead of being shadowed by it).

### Fixed

- Toggling inline code off from a collapsed caret now clears code mode for the next character. It was a no-op — `removeMark` over an empty range did nothing, so the next typed character stayed code.
- Typing backtick code no longer throws `RangeError: Position out of range`. The input regex is end-anchored and non-global (``/(?<=^|[^`])`([^`]+)`(?!`)$/``); the global flag drifted the input-rule plugin's `lastIndex`. Paste keeps the global regex.
- Typing or pasting a code span directly after another character no longer deletes that character. It also no longer code-marks that character instead of the content when both were the same single character. The no-backtick-before guard is now a lookbehind, so the preceding character stays out of the match.
- Set `code: true` on the mark spec — other extensions' input rules (typography, bold) no longer rewrite code-span content.
- `ArrowRight` exit works when the last textblock is nested (blockquote/list) and clears a just-toggled pending stored mark.
- A code span no longer forms across a hard break. Tiptap builds the input-rule match text from the block's inline content, and `HardBreak.renderText()` contributes a newline, which ``[^`]+`` matches like any other character. So `` `foo `` + Shift-Enter + `` bar` `` marked one code span spanning the break. The rule now declines any match containing an inline node that is not text. That also covers inline leaves which define no `renderText`. Those fall back to the literal six-character `%leaf%` for a single document position. The resulting offset skew can push the replaced range outside the block. Inherited from upstream `@tiptap/extension-code`, which still has it.
- Code spans survive Markdown export and import. The mark carries upstream `@tiptap/extension-code`'s three markdown hooks (`markdownTokenName: 'codespan'`, `parseMarkdown`, `renderMarkdown`). Without them a host loading `@tiptap/markdown` exported `` `render()` `` as plain `render()`. The text survived, the code mark did not. Importing a file that already contained a code span produced no mark either.

### Documentation

- Corrected the package name in the README, removed the obsolete `ArrowLeft` shortcut, and documented the StarterKit `code` collision. Both claim `<code>` and `Mod-e`, so disable it with `StarterKit.configure({ code: false })`.
- The README now states the engine floor: Chrome 62+, Firefox 78+, Safari and iOS Safari 16.4+. The backtick rules are module-scope RegExp lookbehind literals, so an engine without lookbehind throws at parse time instead of degrading the mark.
- Corrected the Commands table note: on a collapsed caret, `unsetInlineCode()` and toggling off clear the stored mark instead of seeding one. Also narrowed the Caveats line that called `Mod-e` the only shortcut, which contradicted the `ArrowRight` row two sections above.

### Internal

- The published manifest no longer declares `engines` — the monorepo's Node floor gated engine-strict consumer installs even though the shipped bundle is plain browser-targeted ESM/CJS.
- Added a clean-room Cypress E2E suite (`@docs.plus/playground`, port 5176) against the built `dist/`: toggle, input rule, stored-mark caret entry, arrow exit, paste, and StarterKit-`code` coexistence (priority precedence).

## [0.1.1]

Baseline before this changelog. Inline code via backticks, the `Mod-Shift-c` / `Mod-e` shortcuts, and input/paste rules.
