<!-- markdownlint-disable MD024 -->

# Changelog

All notable changes to `@docs.plus/admin-dashboard` are documented here.

This app is private and ships inside docs.plus, so each heading names the docs.plus release that carried the change. The `version` in its `package.json` is not a release line. Section headings follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) plus the house order in [`RELEASE_POLICY.md`](../../RELEASE_POLICY.md).

---

## [Unreleased]

## [2.5.0] — 2026-12-30

### Added

- Adds the **Connected apps** column to `UserDirectoryTab` and section to `UserDrawer`, backed by `GET /api/admin/users/connected-apps` ([#573](https://github.com/docs-plus/docs.plus/issues/573)). Reuses `lib/adminConnectedApps.ts`, `ConnectedAppsBadges` (`badges` and `list` variants), and `afterUserErased` cache invalidation.

### Changed

- Switches `API_URL` in `constants/config.ts` to default to `''` outside development and trims trailing slashes so same-origin `/api/admin` paths work without CORS preflights. Moves `NEXT_PUBLIC_API_URL` below dependency install in `docker/Dockerfile.bun` to preserve build cache ([#889](https://github.com/docs-plus/docs.plus/issues/889)).
- Statically imports `AuthGuard` in `pages/_app.tsx` to remove the cold-boot chunk waterfall. Tunes `QueryClient` defaults (`staleTime: 60s`, `gcTime: 15m`, at most 1 retry on `502`/`503`/`504` or network errors) ([#891](https://github.com/docs-plus/docs.plus/issues/891)).
- Parallelizes initial `getUser()` and `is_admin` checks in `AdminAuthContext`, adds single-flight token refresh, and shows a retryable banner on transient auth errors. Adds typed `ApiError`, single-refresh `401` retry, and auth-code-scoped `403` redirects in `services/api.ts` ([#891](https://github.com/docs-plus/docs.plus/issues/891)).
- Updates `DeliveryHealthCard` and `DeliveryOptOutCounts` to show `"Opt-outs (7d)"` for Redis fleet counters while keeping `"Opt-outs (since restart)"` as fallback ([#892](https://github.com/docs-plus/docs.plus/issues/892)).
- Disables Recharts area mount animations and replaces chart spinners with height-matched skeletons and fetch dimming (`TrendAreaChart`, `LazyTrendAreaChart`). Hoists static chart and column constants (`pages/index.tsx`, `pages/mcp.tsx`) and sets `2m`/`5m` per-query `staleTime` overrides ([#893](https://github.com/docs-plus/docs.plus/issues/893)).
- Normalizes drawer and impact query keys to plural tuples and narrows mutation invalidations across Documents, Users, and Delivery. Adds empty-page recovery (`Previous page` / `Go to page N`) in `DataTable` ([#893](https://github.com/docs-plus/docs.plus/issues/893)).

### Fixed

- Preserves pre-hydration dark mode and avoids `ThemeToggle` SSR hydration mismatches via cached SSR/client `hydrated` snapshots in `lib/adminTheme.ts` ([#891](https://github.com/docs-plus/docs.plus/issues/891)).
- Fixes drawer cross-route `<Link>` close races and trailing 404 fetches after document purge (`DocumentDrawer`, `DocumentActionDialogs`, `UserDrawer`). Disables `DigestSettingsCard` controls while loading or saving without dropping newer edits. Shows summary errors in `AnonymousSessionsTab` ([#893](https://github.com/docs-plus/docs.plus/issues/893)).
- Passes `ghostType: 'all_anonymous'` in `AnonymousSessionsTab` across all age filters so 30-day and 60-day previews include stale anonymous sessions ([#894](https://github.com/docs-plus/docs.plus/issues/894)).

### Internal

- Extracts zero-React session and authenticated fetch orchestration into `services/adminSession.ts` (`createAdminSession`, `adminSession`, `ApiError`, `isRetryableAdminError`). Removes the `AdminAuthContext` and `services/api.ts` cycle, closes burst-`401` and sign-out races with epoch guards, and routes sign-outs through `adminSession.signOut()`.
- Centralizes cross-domain React Query invalidation in `services/adminCache.ts`, closing stale-cache gaps across Documents, Users, Delivery, and Overview mutations.
- Replaces `stores/uiStore.ts` with zero-Zustand `lib/adminTheme.ts` (`THEME_BOOT_SCRIPT`, `useAdminTheme` via `useSyncExternalStore`, cross-tab storage sync) and removes theme logic from `AuthGuard`.
- Consolidates document lock rules, refusal copy, and `isPrivate` dialog notices into pure `lib/adminDocumentAccess.ts` (`projectAdminPadAccess`, `projectAdminFlagDialog`), and adds `"bun-types"` to `tsconfig.json` for `bun test src/`.
- Parameterizes `lib/supabase.ts` with `Database` from `@docs.plus/supabase_back/types` and copies `packages/supabase/types` in `docker/Dockerfile.bun`.
- Updates developer tools: `@types/react` `19.3.4` and `postcss` `8.5.35`.

## [2.4.0] — 2026-12-11

### Added

- Consolidated the dashboard into five flat domains: Overview (`/`), Users (`/users`: Directory,
  Ghost Accounts, Anonymous Sessions + `UserDrawer`), Documents (`/documents`: Catalog, Stale
  Audit, Media Quota + `DocumentDrawer` + `DocumentActionDialogs`), Delivery (`/delivery`: Config
  and Failures/DLQ), and MCP (`/mcp`).
- Added shared UI primitives (`PageHeader`, `MetricTile`, `ConfirmDialog`, `Drawer`, `Tooltip`,
  `ErrorBanner`, `CopyButton`, `LazyTrendAreaChart` wrapped in `ChartErrorBoundary`),
  `AdminAuthContext`, and optional external telemetry links in the sidebar footer
  (`NEXT_PUBLIC_GRAFANA_URL`, `NEXT_PUBLIC_LOKI_URL`, `NEXT_PUBLIC_GLITCHTIP_URL`).
- Adds `DeliveryHealthCard` on Delivery Configuration. It shows the 7-day spam complaint rate (`< 0.10%` target), hard and soft bounce rates, bell read rate, and process-lifetime opt-out split ([#866](https://github.com/docs-plus/docs.plus/issues/866)).
- Adds Push and Email failure-summary cards (`OPERATOR`, `TRANSIENT`, bounce, and push categories) to `DeliveryFailuresTab`. Adds Email DLQ **Replay** and **Discard** dialogs (with a 24-hour replay-window guard) and bounce **Unsuppress** ([#859](https://github.com/docs-plus/docs.plus/issues/859)).
- Adds a live failure badge on the Delivery **Failures & DLQ** tab counting failed push subscriptions, failed emails, and Email DLQ jobs ([#859](https://github.com/docs-plus/docs.plus/issues/859)).

### Changed

- Mounted persistent `AdminLayout` inside `AuthGuard` so navigation stays mounted across route
  transitions, added `optimizePackageImports`, and removed `getServerSideProps` so all seven
  routes statically prerender.
- Aligned `globals.scss` with webapp design tokens (`--primary-ink`, `--pad-well`,
  `--focus-ring-soft`, `--shadow-overlay`, `--shadow-tooltip`, `[data-floating-ui-portal]`),
  added a dark-mode boot script in `_document.tsx` to eliminate theme flash, and added
  `utils/twMerge.ts`.
- Switched email setup probes on Delivery to cached reads (60 s) with an explicit **Test
  connection** action (`?probe=1`), and updated admin role grants/revokes to idempotent
  `PUT /api/admin/users/:id/admin`.
- Adds adaptive `'auto'` digest grouping (`1–2` docs per-document, `3+` combined) and narrows digest HTML size bounds to `10–102 KB` in `DeliveryConfigTab`. Shows tri-state VAPID status (`Ready` / `Off` / `Invalid`) ([#857](https://github.com/docs-plus/docs.plus/issues/857), [#859](https://github.com/docs-plus/docs.plus/issues/859), [#860](https://github.com/docs-plus/docs.plus/issues/860)).
- Switches avatar URL validation and storage URL construction to shared `@docs.plus/pad-url` (`trustedAvatarUrl`, `buildAvatarBucketUrl`), removing local `utils/trustedAvatarUrl.ts` ([#640](https://github.com/docs-plus/docs.plus/issues/640)).
- Refreshed minor and patch dependencies including `next@16.5.1` and `recharts@3.11.3`.

### Fixed

- Uses category-specific badges (`pushCategoryBadge`) in failed push tables, aligns `DeliveryHealthCard` complaint-rate tone with rounded percentages, and splits `DeliveryFailuresTab` (`PushFailuresSection`, `EmailBouncesSection`, `EmailDlqSection`) and `DeliveryConfigTab` (`EmailSetupCard`, `DigestSettingsCard`) into focused components ([#859](https://github.com/docs-plus/docs.plus/issues/859), [#866](https://github.com/docs-plus/docs.plus/issues/866)).

### Removed

- Removed all direct browser Supabase data reads (`services/supabase.ts`), partial client-only
  `Export CSV` buttons (`utils/export.ts`), toast-based confirmation hacks
  (`utils/confirmToast.tsx`), background polling loops, realtime hooks
  (`hooks/useRealtimeSubscription.ts`), and 34 obsolete pages and components from the old
  12-route layout.
- Removes the retired Push BullMQ DLQ table from `DeliveryFailuresTab` now that Web Push sends directly from `pgmq` ([#859](https://github.com/docs-plus/docs.plus/issues/859)).

### Documentation

- Updated `README.md` and `CLAUDE.md` to document the five-domain architecture, shared primitives,
  and optional telemetry links.

### Internal

- `docker/Dockerfile.bun` copies `apps/github-relay/package.json` so `bun install --frozen-lockfile` resolves the workspace member.
- `docker/Dockerfile.bun` copies `packages/doc-diff/package.json` so `bun install --frozen-lockfile` resolves `@docs.plus/doc-diff` ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Copies `packages/pad-url` into `docker/Dockerfile.bun`, transpiles `@docs.plus/pad-url` in `next.config.js`, and triggers admin CI on `packages/pad-url/*` changes ([#640](https://github.com/docs-plus/docs.plus/issues/640)).

## [2.3.8] — 2026-12-05

### Fixed

- `ActionsDropdown` now renders through `@floating-ui/react` (`FloatingPortal`, `strategy: 'fixed'`,
  `flip`, `shift`, `useClick`, `useDismiss`, `useRole`) so the Documents table's `overflow-x-auto`
  wrapper no longer clips the row-actions menu on the last row or single-row searches, while
  adding `Escape` dismissal and removing per-row document `mousedown` listeners
  ([#849](https://github.com/docs-plus/docs.plus/issues/849)).

## [2.3.7] — 2026-11-30

### Documentation

- `README.md` names `bun check --no-script` as the type check
  ([#794](https://github.com/docs-plus/docs.plus/issues/794)).

### Internal

- `tsconfig.json` drops `baseUrl` and gives its 8 `paths` a leading `./`, so TS 7 and `bun check`
  accept it. `bun check` now checks 74 files here, not 0. `typecheck` runs `bun check --no-script`,
  not `tsc --noEmit` ([#794](https://github.com/docs-plus/docs.plus/issues/794)).
- `@sentry/nextjs` is pinned at 11.10.0, as in the web app. From 11.13.0 its `bun` export
  loads a file that Next standalone does not trace, and the web app image failed to start on Bun
  ([#807](https://github.com/docs-plus/docs.plus/issues/807)).

## [2.3.0] — 2026-11-09

### Security

- The dashboard runs Next.js 16.4.4, for the October Next.js advisories. Redeploy the dashboard.
- **Error reports stay on the narrow collection baseline.** `@sentry/nextjs` is `11.10.0`, and
  `withSentryConfig` loads from `@sentry/nextjs/config`. Sentry 11 sends cookies and request
  bodies by default. `sentryDataCollection.ts` keeps the version 10 limits, and MCP tool text
  stays off.

### Internal

- The Docker image copies `patches/` and the `packages/pad-url` manifest before the install, so
  `bun install --frozen-lockfile` resolves. `patches/` holds the `@tiptap/y-tiptap` fix for
  [ueberdosis/tiptap#8584](https://github.com/ueberdosis/tiptap/issues/8584). The `pad-url`
  package comes from [#648](https://github.com/docs-plus/docs.plus/issues/648).

## [2.2.0] — 2026-10-22

### Documentation

- The README says that sign-in is Google only and that your user needs an `admin_users` row. It
  links to the local sign-in steps in `CONTRIBUTING.md`.

### Internal

- The Docker image copies the `extensions/extension-mermaid` manifest, so the install resolves
  the sixth extension package.

## [2.1.0] — 2026-10-13

### Added

- **Email setup page ([#423](https://github.com/docs-plus/docs.plus/issues/423)).** It reads
  `GET /api/admin/email/setup`. It names each problem and shows each secret only as set or
  missing. It shows a live connection check, the newest bounce with a masked address, and the
  email DLQ depth. It lists the `.env` lines to add. Send test email sends one mail to your own
  address, at most once a minute. A screen reader announces the test-send result.
- **MCP Usage page.** It reads `GET /api/admin/mcp/usage` and counts tool calls from connected AI
  apps for today, 7 days or 30 days. It shows calls per day, per tool and per app, failed calls,
  and the registered apps. It shows counts only. The server sends `<5` for 1 to 4 people.
- **Digest mail settings on Notifications.** The card sets one mail per document or one combined
  mail, and the HTML size limit from 10 to 102 KB. The default is 90 KB. A failed save shows an
  error and puts the old value back in the field.

### Changed

- The dashboard uses the same `docsplus` and `docsplus-dark` themes as the webapp. The phone menu
  lists the audit pages. The two delete dialogs share one frame and one typed-slug confirm, and
  open with Cancel focused.
- Loading follows the webapp rules ([#463](https://github.com/docs-plus/docs.plus/issues/463),
  [#464](https://github.com/docs-plus/docs.plus/issues/464)). One `Loading` view replaces three
  spinners. Spinners announce a status to screen readers, and refresh icons spin only when the
  user allows motion. Push analytics keeps its real header and frames while the data loads. A
  failed load now shows an error alert, and Refresh is the one retry control.
- The Notifications email gateway card reads the Email setup route and no longer polls, because
  each read runs a live provider check. It gives up after 15 s.
- The push gateway status comes from `GET /api/admin/push/gateway`, with the admin token
  ([#433](https://github.com/docs-plus/docs.plus/issues/433)). The public `/health/push` route is
  gone.

### Fixed

- The dashboard works on your own hosts. Its Content Security Policy allowed only docs.plus and
  supabase.co hosts, so a self-hosted dashboard could not reach its API. It now also allows the
  hosts in `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_GLITCHTIP_DSN`, read
  at build time.
- A delete dialog shows the error when the deletion impact read fails. Before, it showed "No
  owner" and no channels.

### Removed

- The Users page no longer subscribes to the `users` table, and its Live badge is gone
  ([#434](https://github.com/docs-plus/docs.plus/issues/434)). Supabase no longer sends realtime
  events for that table. The page refreshes on demand.

### Internal

- The notifications DLQ type names the summary fields that the route returns
  ([#421](https://github.com/docs-plus/docs.plus/issues/421)). Nothing changes at runtime.
- Dependency updates: Next.js 16.4.0 (from 16.2.12), React 19.3.0 and `@sentry/nextjs` 10.76.2.

## [2.0.1] — 2026-08-31

### Internal

- The Docker image declares `NEXT_PUBLIC_GIT_HASH` below the install, so a new git hash no longer
  invalidates the dependency install on every build.

## [2.0.0] — 2026-08-26

The dashboard dates from 2026-01. This entry lists what it offers at 2.0.0. It runs on Next.js 16
(Pages Router), React 19, Tailwind CSS 4 and daisyUI. It reads admin data from the hocuspocus
REST API on `NEXT_PUBLIC_API_URL`.

### Added

- **Sign-in.** Supabase Auth signs you in, and the `is_admin` RPC decides access. A user who is
  not an admin lands on the unauthorized page.
- **Overview.** Stat cards, daily active users, signups per day, document views, top viewed
  documents, retention, the user lifecycle, the device breakdown and message engagement. A top
  viewed document links to its real slug. A row with no document record is plain text.
- **Users, Documents and Channels.** Users can grant or revoke the admin role. Documents lists
  every document. The Stale Documents audit previews and deletes documents in bulk. When the
  server refuses a document that is no longer stale, the page shows the reason.
- **Notifications, Media Storage and System.** Notifications shows notification and push
  subscription stats. Media Storage audits stored media per workspace. System shows service
  health and database stats.
- **Notification Audit and Ghost Accounts.** Ghost Accounts lists six auth-only ghost types. A
  delete is soft when the account has messages or owned documents, and permanent otherwise. Bulk
  select and export act only on the visible rows.
- **Error reports.** GlitchTip capture through `@sentry/nextjs` runs only when
  `NEXT_PUBLIC_GLITCHTIP_DSN` is set.
