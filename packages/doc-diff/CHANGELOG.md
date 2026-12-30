<!-- markdownlint-disable MD024 -->

# Changelog

All notable changes to `@docs.plus/doc-diff` are documented here.

This package is private and ships inside docs.plus, so each heading names the docs.plus release that carried the change. The `version` in its `package.json` is not a release line. Section headings follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) plus the house order in [`RELEASE_POLICY.md`](../../RELEASE_POLICY.md).

---

## [Unreleased]

## [2.5.0] — 2026-12-30

### Added

- Adds zero-dependency `./semanticColors` (`src/semanticColors.ts`): the 8-hue palette (`SEMANTIC_DOC_COLORS`, `SemanticDocColor`, `isSemanticDocColor`), DOCX/ODT export hex maps (`SEMANTIC_TEXT_COLOR_HEX`, `SEMANTIC_HIGHLIGHT_HEX`), and hex-to-hue converters (`hexToSemanticTextColor`, `hexToSemanticHighlight`).
- Adds zero-dependency `./inlineMarkdownTags` (`src/inlineMarkdownTags.ts`): shared inline Markdown codec (`INLINE_MARKDOWN_PRIORITIES`, `createSemanticMarkdownHooks`, strictly O(N) backtick-indexed `matchInlineTag`, 32-level `withInlineTagDepth`, CommonMark `0–3`-space `isAllowlistedInlineTagLine`, `SEMANTIC_COLOR_OPEN_TAG_RE`, and `applySafeMarked`). Both `@docs.plus/webapp` and `@docs.plus/hocuspocus` share it.

### Fixed

- Keeps a code fence that is indented by 1 to 3 spaces. Parses a quote after a lettered or far indented list without an error (`inlineMarkdownTags.ts`).
- Keeps emoji whole in Change digest excerpts and History diffs. `diffDocRanges` widens spans that split a UTF-16 surrogate pair, on the simplified and raw paths, and merges spans that touch. `sanitizePlainText` removes lone surrogates at the edges ([#453](https://github.com/docs-plus/docs.plus/issues/453)).

## [2.4.0] — 2026-12-11

### Added

- First version of `@docs.plus/doc-diff`, a private zero-build TypeScript package. It holds pure ProseMirror canonicalization (`canonicalSection`, `canonicalizeNode`, `computeSectionPrints`), token encoding (`buildDiffTokenEncoder`), block-sharded diffing (`buildBlockRanges`, `diffDocRanges`, `matchBlocks`), SHA-256 helpers, and Yjs block authorship (`collectBlockClientIds`) ([#864](https://github.com/docs-plus/docs.plus/issues/864), [#865](https://github.com/docs-plus/docs.plus/issues/865)).
- Both `@docs.plus/webapp` and `@docs.plus/hocuspocus` import it directly. The shared module removes five lockstep diff copies and avoids `MAX_DIFF_SIZE = 5000` stalls by sharding diffs per matched block ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Adds bounded SHA-256 section prints (`SECTION_PRINT_VERSION`, `DEFAULT_MAX_PRINT_SECTIONS`). Worker saves and WebSocket reads detect section changes without decoding snapshots ([#865](https://github.com/docs-plus/docs.plus/issues/865)).
- Adds `nodeSummary.ts` (`humanizeNodeType`, `isTrackedNonTextLeaf`, `isMermaidCodeBlock`, `readNodeDetail`, `isMediaSourceReplaced`, `LEGACY_MEDIA_NODE_RENAMES`, `collectTrackedLeaves`, `collectCompleteMermaidBlocks`, `collectTouchedMermaidBlocks`) so email digests and History Compare share one label, media-replacement, and non-text node collector contract ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Tracks built-in `buildDiffTokenEncoder()` instances via `WeakSet` so passing the default encoder keeps fast block-key hashing active in `diffDocRanges` ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Adds `sections.ts` (`segmentSections` with optional `includeText`, `sanitizePlainText`, iterative `blockText`), `parseSectionPrints`, `diffSectionPrints`, `isRekeyedSectionPrint`, zero-clone `isEmptySection`, `matchDocBlocks` (fixing adjacent equal-mark volatile-attribute coalescing in `appendFastFingerprint`), copy-on-write `normalizeLegacyMediaJson`, `isPMNode`, and lazy `TextEncoder` plus a browser-safe `globalThis.Bun?.CryptoHasher` fast path.
- Adds `@docs.plus/doc-diff/headingIds` (`pickHeadingIds`, `carryHeadingIds`, `headingIdPlan`, `HeadingDocLike`) shared by webapp and server replace paths, optional `SectionPrints.o` heading-order hash, Unicode code-point slicing (`countCodePoints`, `sliceCodePoints`), `readMediaSource`, and `isMediaLayoutOnlyChange` (`MEDIA_LAYOUT_ATTRS`) ([#901](https://github.com/docs-plus/docs.plus/issues/901), [#902](https://github.com/docs-plus/docs.plus/issues/902)).

### Internal

- Adds `test` (`bun test`) and `typecheck` (`bun check --no-script`) scripts. Wires the package into `scripts/check-ci.ts`, `.github/scripts/detect-change-scopes.sh`, and workspace Dockerfiles ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
