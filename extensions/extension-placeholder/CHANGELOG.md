# Changelog

All notable changes to `@docs.plus/extension-placeholder` are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/); the project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [2.5.0] — 2026-12-30

Aligned to docs.plus 2.5.0 family release. No behavioral changes since 2.4.0.

### Documentation

- The README links to the [Extension Lab](https://lab.docs.plus/#placeholder), where you can try the package live.

## [2.4.0] — 2026-12-11

### Changed

- Raised `@tiptap/core` and `@tiptap/pm` peer dependency floors from `^3.32.2` to `^3.33.1` ([#701](https://github.com/docs-plus/docs.plus/issues/701)). `@tiptap/core` declares `^3.33.1` directly instead of pinning through the workspace catalog ([#723](https://github.com/docs-plus/docs.plus/issues/723)).

### Internal

- `typecheck` runs `bun check --no-script`, not `tsc --noEmit`
  ([#794](https://github.com/docs-plus/docs.plus/issues/794)).

## [2.3.0] — 2026-11-09

No behaviour change. The Tiptap peer floor rises to `^3.32.2`, aligned to the family. To upgrade, move `@tiptap/core` and `@tiptap/pm` to 3.32.2 or later. Nothing else changes for a host.

### Changed

- The `@tiptap/core` and `@tiptap/pm` peer floor is now `^3.32.2`. It was `^3.31.3`.

### Documentation

- The README and docs comparisons with Tiptap's built-in Placeholder now match Tiptap 3.32.2. The built-in no longer scans with `doc.descendants`. With default options, it checks only the top-level block at the cursor. With `includeChildren`, it scans the whole document at start, then each top-level block a change touches.
- The migration guide and the API caveats say that `emptyNodeClass` takes a string only. Tiptap's built-in also takes a callback.
- The README now says that one hint shows at a time, at the cursor. It names the four options that keep the built-in's names, and lists every callback field.
- The README says what changed since 2.2.0, and why the hint shows before the first click. It names the peer floor and says to keep every `@tiptap/*` package on one version.
- The README and API caveats say that removed options log no warning. They also say that the i18n rebuild dispatch adds no undo step.
- The README says that Tiptap 3.31.x gets a peer conflict at install, and why 2.3.0 is a minor. It asks for the exact `@tiptap/core` version on every other `@tiptap/*` package, the Quickstart `@tiptap/starter-kit` install included.
- The README and the Styling guide say why the hint rule needs `float: left`, `height: 0` and `pointer-events: none`. The README links Tiptap's built-in Placeholder, and explains `pos`, `doc` and `hasAnchor`.
- The README and API caveats say when to run the rebuild dispatch, and why the three removed options need no replacement.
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
- The Quickstart includes the CSS rule, so the hint shows on first run.

## [2.0.0] — 2026-08-11

### Highlights

- **First npm publish** — versioned `2.0.0` to align with the docs.plus extension-family shared major.
- **O(depth) cursor-based decoration** — decorates only the empty node at the cursor plus empty ancestor wrappers; no full-document `doc.descendants` scan on every keystroke.
- **Runtime editable toggle** — `editor.setEditable()` refreshes the placeholder immediately when `showOnlyWhenEditable` is on.
- **Clean-room Cypress suite** — twelve specs against built `dist/` on port 5177 (empty doc, cursor tracking, undo, full-doc paste, gap cursor).

### Changed

- `apply()` skips recomputation for meta-only transactions (neither doc nor selection changed).

### Fixed

- A non-text selection no longer puts `data-placeholder` on a wrapper node. `$anchor.parent` is a textblock only for a text selection. So a `NodeSelection` on an empty paragraph inside a blockquote or list item resolved to the wrapper and painted the placeholder on it. The guard now tests `node.type.isTextblock`.
- `editor.setEditable()` refreshes the placeholder at runtime. With `showOnlyWhenEditable: true`, toggling read-only left a stale placeholder (or failed to restore it on re-enable): the editability gate lived in the plugin's `apply`, which `setEditable` does not re-run. The gate moved to `props.decorations`, which `view.updateState` re-runs.

### Documentation

- Documented the differences from the built-in Placeholder, pointed the CSS example at `.ProseMirror [data-placeholder]::before`, and added a screen-reader labeling note.

### Internal

- The published manifest no longer declares `engines` — the monorepo's Node floor gated engine-strict consumer installs even though the shipped bundle is plain browser-targeted ESM/CJS.
- Added a clean-room Cypress E2E suite (`@docs.plus/playground`, port 5177) against the built `dist/`: empty-document lifecycle, cursor tracking, ancestor propagation, the editable toggle, option resolution, `isNodeEmpty` semantics, external edits, undo/redo, full-document paste, horizontal rule and gap cursor, per-node-type `placeholder` functions, and real-keystroke Backspace.
- Replaced a cast with `?? null` in `props.decorations`.
- Added a `typecheck` script; corrected "TipTap" to "Tiptap" in the package description.

## [0.1.0]

Pre-changelog baseline, never published to npm. O(depth) cursor-based placeholder decoration — decorates only the empty node at the cursor and its empty ancestor wrappers instead of scanning with Tiptap's built-in `doc.descendants`.
