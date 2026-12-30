<!-- markdownlint-disable MD024 -->

# Changelog

All notable changes to `@docs.plus/app-trust` are documented here.

This package is private and ships inside docs.plus, so each heading names the docs.plus release that carried the change. The `version` in its `package.json` is not a release line. Section headings follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) plus the house order in [`RELEASE_POLICY.md`](../../RELEASE_POLICY.md).

---

## [Unreleased]

## [2.5.0] — 2026-12-30

### Added

- First version of `@docs.plus/app-trust`, a private zero-React TypeScript package shared by `@docs.plus/webapp` and `@docs.plus/hocuspocus` ([#573](https://github.com/docs-plus/docs.plus/issues/573), [#899](https://github.com/docs-plus/docs.plus/issues/899)).
- Owns exact redirect-URI OAuth trust classification (`appTrust`, `clientTrust`, `groupApps`, `originOf`, `parseSafeRedirectUrl`, `parseRedirectOrigin`), self-declared client name sanitization (`displayClientName`), and brand-level AI provenance classifiers (`Claude`, `ChatGPT`, `AI`).

### Internal

- Wires `@docs.plus/app-trust` into workspace `package.json` manifests, `apps/webapp/next.config.js` (`transpilePackages`), backend and webapp Dockerfiles, and `.github/scripts/detect-change-scopes.sh`. Replaces the deleted `apps/webapp/src/utils/appTrust.ts` and `apps/webapp/src/utils/displayClientName.ts` shims.
