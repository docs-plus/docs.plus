<!-- markdownlint-disable MD024 -->

# Changelog

All notable changes to `@docs.plus/pad-url` are documented here.

This package is private and ships inside docs.plus, so each heading names the docs.plus release that carried the change. The `version` in its `package.json` is not a release line. Section headings follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) plus the house order in [`RELEASE_POLICY.md`](../../RELEASE_POLICY.md).

---

## [Unreleased]

## [2.5.0] — 2026-12-30

### Added

- Adds the `{ kind: 'slugRenamed', slug }` navigation target in `padUrlCore` (`routerReplace`, preserving filter segments, query, and hash). Keeps server-only rename reservations (`admin`, `settings`, `notifications`) outside `RESERVED_SLUGS` ([#619](https://github.com/docs-plus/docs.plus/issues/619)).

## [2.4.0] — 2026-12-11

### Added

- Reserves `'invite'` in `RESERVED_SLUGS` so new pads cannot claim `/invite` ([#829](https://github.com/docs-plus/docs.plus/issues/829)).
- Adds `src/trustedAvatarUrl.ts` (`trustedAvatarUrl`, `buildAvatarBucketUrl`, `resolveUserAvatarUrl`, `UserAvatarInput`, `parseAllowedStorageOrigin`, `isLocalhostHost`) as the shared avatar resolver and storage-origin allowlist across `@docs.plus/webapp`, `@docs.plus/hocuspocus`, `@docs.plus/admin-dashboard`, and `@docs.plus/email-templates`, preferring uploaded `user_avatars/{id}/avatar.png?{avatar_updated_at}` before OAuth `avatar_url` ([#640](https://github.com/docs-plus/docs.plus/issues/640), [#903](https://github.com/docs-plus/docs.plus/issues/903)).

### Changed

- Deduplicates HTTP authority parsing (`parseHttpUrlWithAuthority`) and unifies raw and normalized path checks in `src/trustedAvatarUrl.ts`, kept in parity with `apps/webapp/public/service-worker.js`.

## [2.3.8] — 2026-12-05

### Added

- `'llms.txt'` is added to `RESERVED_SLUGS` so new pads cannot claim `/llms.txt`
  ([#821](https://github.com/docs-plus/docs.plus/issues/821)).

## [2.3.7] — 2026-11-30

### Internal

- `typecheck` runs `bun check --no-script`, not `tsc --noEmit`
  ([#794](https://github.com/docs-plus/docs.plus/issues/794)).

## [2.3.0] — 2026-11-09

### Added

- First version. The package holds the pure pad link rules in `padUrlCore` (`format`, `plan`,
  `parse`, `place`, `termPattern`), their types, and the one reserved-slug list
  (`isReservedSlug`). It is raw TypeScript, like `email-templates`, and its tests run under
  `bun test` ([#646](https://github.com/docs-plus/docs.plus/issues/646),
  [#648](https://github.com/docs-plus/docs.plus/issues/648)).
- The webapp and the hocuspocus server both build pad links from it, so they give the same
  answer. MCP `create_document` reads its reserved-slug list in place of a hand-kept copy
  ([#648](https://github.com/docs-plus/docs.plus/issues/648)).

### Internal

- The package has a `typecheck` script, so the root `bun run typecheck` gate checks it
  ([#658](https://github.com/docs-plus/docs.plus/issues/658)).
