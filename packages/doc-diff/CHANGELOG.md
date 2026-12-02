<!-- markdownlint-disable MD024 -->

# Changelog

All notable changes to `@docs.plus/doc-diff` are documented here.

This package is private and ships inside docs.plus, so each heading names the docs.plus release that carried the change. The `version` in its `package.json` is not a release line. Section headings follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) plus the house order in [`RELEASE_POLICY.md`](../../RELEASE_POLICY.md).

---

## [Unreleased]

### Added

- First version of `@docs.plus/doc-diff`, a private zero-build TypeScript package. It holds pure ProseMirror canonicalization (`canonicalSection`, `canonicalizeNode`, `computeSectionPrints`), token encoding (`buildDiffTokenEncoder`), block-sharded diffing (`buildBlockRanges`, `diffDocRanges`, `matchBlocks`), SHA-256 helpers, and Yjs block authorship (`collectBlockClientIds`) ([#864](https://github.com/docs-plus/docs.plus/issues/864), [#865](https://github.com/docs-plus/docs.plus/issues/865)).
- Both `@docs.plus/webapp` and `@docs.plus/hocuspocus` import it directly. The shared module removes five lockstep diff copies and avoids `MAX_DIFF_SIZE = 5000` stalls by sharding diffs per matched block ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Adds bounded SHA-256 section prints (`SECTION_PRINT_VERSION`, `DEFAULT_MAX_PRINT_SECTIONS`). Worker saves and WebSocket reads detect section changes without decoding snapshots ([#865](https://github.com/docs-plus/docs.plus/issues/865)).
- Adds `nodeSummary.ts` (`humanizeNodeType`, `isTrackedNonTextLeaf`, `isMermaidCodeBlock`, `readNodeDetail`, `isMediaSourceReplaced`, `LEGACY_MEDIA_NODE_RENAMES`) so email digests and History Compare share one label and media-replacement contract ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Adds `nodeSummary.ts` helpers (`humanizeNodeType`, `isMermaidCodeBlock`, `isTrackedNonTextLeaf`, `isMediaSourceReplaced`, `readNodeDetail`, `LEGACY_MEDIA_NODE_RENAMES`) for non-text media, diagram, and custom extension diffs ([#864](https://github.com/docs-plus/docs.plus/issues/864)).

### Internal

- Adds `test` (`bun test`) and `typecheck` (`bun check --no-script`) scripts. Wires the package into `scripts/check-ci.ts`, `.github/scripts/detect-change-scopes.sh`, and workspace Dockerfiles ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
