<!-- markdownlint-disable MD024 -->

# Changelog

All notable changes to `@docs.plus/hocuspocus` are documented here.

This file is the operator and API changelog. The pad product lives in the [root CHANGELOG](../../CHANGELOG.md). The pad UI lives in [`apps/webapp/CHANGELOG.md`](../webapp/CHANGELOG.md). Route contracts live in [API.md](./API.md) and [docs/api](../../docs/api). Versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Section headings follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) plus the house order in [`RELEASE_POLICY.md`](../../RELEASE_POLICY.md).

---

## [Unreleased]

### Fixed

- Keeps vowel signs, combining marks and joiners in the pad search, so a Hindi, Thai or Persian title finds its pad ([#993](https://github.com/docs-plus/docs.plus/issues/993)).

## [2.5.0] — 2026-12-30

The webapp and hocuspocus share `2.5.0`. Admin stays `1.0.0`. This package is private and is not published to npm.

This minor release is a SemVer exception. Its Breaking items touch only self-hosters and API callers, while the `2.x` pad product line is unchanged ([RELEASE_POLICY.md Status](../../RELEASE_POLICY.md#status)).

### Highlights

- **Sharing backend.** Adds routes for custom link names, access requests, accept-required ownership transfer, export and copy limits, and chat host moderation. A worker removes expired grants every 5 minutes ([#619](https://github.com/docs-plus/docs.plus/issues/619), [#830](https://github.com/docs-plus/docs.plus/issues/830), [#832](https://github.com/docs-plus/docs.plus/issues/832), [#834](https://github.com/docs-plus/docs.plus/issues/834)).
- **Hocuspocus `4.11.0` on `Bun.serve`, with draining deploys.** A replica reports `503` and waits `6 s` before it closes its rooms ([#702](https://github.com/docs-plus/docs.plus/issues/702), [#709](https://github.com/docs-plus/docs.plus/issues/709)).
- **Exports and imports.** An export reads the live room first, so it holds the newest typing ([#967](https://github.com/docs-plus/docs.plus/issues/967)). Lists keep their structure in both directions ([#941](https://github.com/docs-plus/docs.plus/issues/941)). Markdown is parsed in a separate process with a 10 s limit ([#957](https://github.com/docs-plus/docs.plus/issues/957)).
- **Less waiting, in lab tests on one laptop.** The worker now does the Trash purge. The `trash/purge` request for 100 documents takes 99 % less time (median `457.23 ms` to `3.55 ms`, n = 5) ([#216](https://github.com/docs-plus/docs.plus/issues/216)). Four admin requests at once take 45 % less time (median `9.21 ms` to `5.06 ms`, n = 11). A malformed admin token is refused in 78 % less time (median `0.51 ms` to `0.11 ms`, n = 15) ([#888](https://github.com/docs-plus/docs.plus/issues/888)).
- **Lighter `DocumentMetadata` writes, in a lab test on one laptop.** Of 14,000 updates, 7,190 were Postgres HOT updates, up from 0. The indexes use 38 % fewer bytes (`1,220,608 B` to `745,472 B`), and the whole relation uses 30 % fewer (`3,080,192 B` to `2,154,496 B`) ([#887](https://github.com/docs-plus/docs.plus/issues/887)).

### Breaking

- **Hocuspocus `3.4.4` and `4.11.0` replicas cannot run together ([#702](https://github.com/docs-plus/docs.plus/issues/702)).** Stop every old `hocuspocus-server` replica first. See Migration.
- **`POST /api/documents/trash/purge` answers `202 { queued: true }` ([#216](https://github.com/docs-plus/docs.plus/issues/216)).** In `2.4.0` it answered `{ purged: <count> }` after the purge. Now the worker purges the documents later. A caller that expects them gone at once must read the Trash again.
- **15 routes without a caller are gone ([#472](https://github.com/docs-plus/docs.plus/issues/472), [#895](https://github.com/docs-plus/docs.plus/issues/895)).** They are `POST /api/email/send-generic` and 14 `/api/admin/*` routes. See Removed.
- **`POST /api/documents` refuses more link names ([#619](https://github.com/docs-plus/docs.plus/issues/619)).** A reserved name, such as `settings`, `admin` or `api`, now answers `409 CONFLICT`. So does an old link name of another document.
- **`PUT /api/documents/:docId` no longer answers `409` for a taken name ([#619](https://github.com/docs-plus/docs.plus/issues/619)).** When it creates a document with a taken or reserved name, it saves a changed name. Read `slug` in the answer.
- **Some `400` answers changed shape.** An upload without a file, or a document or media request without an id, answered `{ error: "…" }`. It now answers `{ success: false, error: { code: 'VALIDATION_ERROR', message } }`.

### Migration

[Back up your data](../../docs/self-hosting/README.md#back-up-your-data) first, because the migrations only go forward. Complete these steps in order when you upgrade a self-hosted stack from `v2.4.0` to `v2.5.0`. This release has no backfill script.

1. **Environment and Traefik (before the deploy):**
   - No new variable is required. Check that `INVITE_LINK_SECRET` has 32 characters or more on `rest-api` and `hocuspocus-worker`. It now also signs ownership-transfer links ([#834](https://github.com/docs-plus/docs.plus/issues/834)). With an empty value the server still starts, but invite links fail with `503`. Only the GitHub deploy workflow checks this value for you ([`b308a2b2f`](https://github.com/docs-plus/docs.plus/commit/b308a2b2f)).
   - Access requests and ownership transfers send email only when app email is on (`EMAIL_PROVIDER`). Without it, an ownership transfer to a person without an account reaches nobody ([#830](https://github.com/docs-plus/docs.plus/issues/830), [#834](https://github.com/docs-plus/docs.plus/issues/834)).
   - Optional: `WS_SYNC_BUDGET_BYTES` limits the sync bytes that one connection may send in 60 seconds. The default `0` only measures. Any other value must be at least `17825792` ([#836](https://github.com/docs-plus/docs.plus/issues/836)).
   - Set the new `rest-api-admin-sameorigin` `Host` rule in `docker-compose.prod.yml` to your admin host. With your own proxy, route `/api/admin` on the admin host to `rest-api` ([#889](https://github.com/docs-plus/docs.plus/issues/889)).
   - Set the new `LEGAL_POSTAL_ADDRESS` in `apps/webapp/src/components/pages/legal/legalMetadata.ts` to your own address before you build. The Terms page now prints it after the operator name ([#241](https://github.com/docs-plus/docs.plus/issues/241)).
2. **Supabase migrations:**
   - If you installed from `packages/supabase/scripts/`, there is no migration history. Do not run `supabase db push`. Apply each file by hand in the Supabase SQL editor.
   - If your project has migration history, set `enabled = true` under `[db.migrations]` in `packages/supabase/config.toml`. Run `bunx supabase db push --linked`, and then set it back to `false`. With `false`, the push skips every migration without an error.
   - On hosted Supabase, first confirm that `has_table_privilege('postgres', 'auth.oauth_consents', 'select')` returns `true`. Check `auth.oauth_clients` in the same way. If your self-hosted Supabase has no `auth.oauth_*` tables, skip this check. The migration then returns no connected apps ([#573](https://github.com/docs-plus/docs.plus/issues/573)).
   - Apply all eight migrations in timestamp order: `20261218075000` ([#451](https://github.com/docs-plus/docs.plus/issues/451)), `20261218100000` ([#894](https://github.com/docs-plus/docs.plus/issues/894)), and `20261219100000` through `20261219150000` ([#573](https://github.com/docs-plus/docs.plus/issues/573), [#830](https://github.com/docs-plus/docs.plus/issues/830), [#832](https://github.com/docs-plus/docs.plus/issues/832), [#899](https://github.com/docs-plus/docs.plus/issues/899)). `20261219130000` must commit before `20261219130100`.
   - Run `packages/supabase/scripts/check-grants.sql` read-only and confirm `0` rows.
3. **Prisma migrations (`bunx prisma migrate deploy`):**
   - Apply all six: `20261218093000_drop_document_metadata_size_sort_indexes` ([#887](https://github.com/docs-plus/docs.plus/issues/887)), `20261219100000_add_documents_via_app` ([#899](https://github.com/docs-plus/docs.plus/issues/899)), `20261219110000_add_export_and_copy_policy_flags` ([#832](https://github.com/docs-plus/docs.plus/issues/832)), `20261219120000_add_document_access_requests` ([#830](https://github.com/docs-plus/docs.plus/issues/830)), `20261219130000_add_document_ownership_transfer` ([#834](https://github.com/docs-plus/docs.plus/issues/834)) and `20261219140000_add_document_slug_alias` ([#619](https://github.com/docs-plus/docs.plus/issues/619)).
4. **WebSocket cutover from Hocuspocus `3.4.4` to `4.11.0`:**
   - Stop all `3.4.4` `hocuspocus-server` replicas before you start `4.11.0`. The new Redis extension sends sync replies only to `hocuspocus#reply:<id>`, so mixed replicas cannot sync live edits ([#702](https://github.com/docs-plus/docs.plus/issues/702)).
   - `.github/workflows/prod.docs.plus.yml` does this for you when the major version of `@hocuspocus/server` changes. With any other deploy script, stop them by hand. A rollback needs the same stop.
   - After a rollback to `v2.4.0`, a document with a stored text color opens read-only until you upgrade again. The old editor does not know the `textStyle` mark.
5. **Service roll order:**
   - Roll `hocuspocus-worker` -> `hocuspocus-server` -> `rest-api` -> `webapp` -> `admin-dashboard`. The backend must know stored `textStyle` marks and colored highlights before the webapp writes them.
6. **Grafana, and same-origin admin (after the deploy):**
   - Reload the alerting rules: `rules-workers.yml`, `rules-app-slo.yml`, `rules-realtime.yml`, `rules-edge.yml` and `rules-supabase-jobs.yml` ([#154](https://github.com/docs-plus/docs.plus/issues/154), [#243](https://github.com/docs-plus/docs.plus/issues/243), [#709](https://github.com/docs-plus/docs.plus/issues/709), [#938](https://github.com/docs-plus/docs.plus/issues/938)).
   - Watch the memory of `rest-api` if you set a low container limit. After the first Markdown import or connected-app write, each replica keeps one more process open ([#957](https://github.com/docs-plus/docs.plus/issues/957)).
   - Optional: set `NEXT_PUBLIC_API_URL=https://<ADMIN_HOST>` and rebuild `admin-dashboard`, so its API calls need no CORS preflight. Do not set it to an empty string, because Compose then uses `prodback.docs.plus` ([#889](https://github.com/docs-plus/docs.plus/issues/889)).

### Added

- Adds Redis UTC-day opt-out tracking (`lib/email/optOutStore.ts`, `email:optouts:{YYYY-MM-DD}`, 35-day TTL, zero PII) with a `150 ms` timeout and fail-open fallback to process counters. Records opt-outs in `api/email.ts` (`processUnsubscribe`) and reads rolling 7-day totals concurrently in `getDeliverySummary` ([#892](https://github.com/docs-plus/docs.plus/issues/892)).
- Zero-seeds Prometheus alert series in `lib/metrics/{rest,ws,worker}.ts` for `store-documents` completions, `retention_lease_total{outcome="ran"}`, `revert_cooldown_total` degraded outcomes, and all HTTP `rate_limit_fail_open_total` buckets. Moves `seedWorkerAlertSeries()` ahead of the startup retention sweep in `hocuspocus.worker.ts` ([#154](https://github.com/docs-plus/docs.plus/issues/154), [#243](https://github.com/docs-plus/docs.plus/issues/243), [#888](https://github.com/docs-plus/docs.plus/issues/888)).
- Adds an opt-in per-connection WebSocket sync byte budget for each 60 seconds (`WS_SYNC_BUDGET_BYTES`, default `0`, floor `17,825,792 B`) in `extensions/syncBytes.extension.ts`. Exempts each connection's first `SyncStep2` and first `Update`, enforces in `beforeSync`, closes breaches with `1008`, and seeds `ws_sync_budget_exceeded_total` and `ws_backpressure_drops_total` ([#836](https://github.com/docs-plus/docs.plus/issues/836)).
- Adds `GET /api/admin/users/connected-apps` (`adminUsers.service.ts` using `@docs.plus/app-trust` `parseRedirectOrigin` and `displayClientName`) backed by `public.admin_get_user_connected_apps()` ([#573](https://github.com/docs-plus/docs.plus/issues/573)).
- Adds brand-level AI provenance (`Documents.viaApp`, `modules/mcp/infra/appLabelResolver.ts`, and `message_agent_provenance` writes on MCP chat posts). Adds fail-closed Version History masking (`lib/aiProvenanceMask.ts`) across WS `history.list` and REST `/versions` ([#899](https://github.com/docs-plus/docs.plus/issues/899)).
- Adds custom link names (`DocumentSlugAlias`, `GET /api/documents/:documentId/slug/check`, `PUT /api/documents/:documentId/slug`, `documentSlugRename.service.ts`, and `isReservedRenameSlug` in `lib/slug.ts`). Guards all seven slug writers with `lockDocumentSlugs` and `isSlugHeld`, and resolves aliases across all five slug readers (`resolveDocumentBySlug`, `matchedAlias: true`). Bumps `DocumentSlugEpoch` across aliases on purge. Names have 3 to 60 characters. A document keeps at most 20 old names (`409 ALIAS_LIMIT`), and an Invite only document answers `409 DOCUMENT_PRIVATE`. Each user gets 60 checks per minute and 10 renames per hour ([#619](https://github.com/docs-plus/docs.plus/issues/619)).
- Adds `disableViewerExport` (default `false`) and `allowVisitorCopy` (default `true`) flags on `PUT /api/documents/:documentId/settings` with non-disconnecting WS `settings` broadcasts, gating `export`, `markdown`, and `duplicate` routes. `duplicate` now answers `403 FORBIDDEN` to `view` and `comment` callers on Invite only documents. In `2.4.0`, read access was enough. Adds chat host moderation routes (`GET`/`POST`/`DELETE /api/documents/:documentId/chat-bans`, where `POST` answers `400` on an Invite only document) and `chatBans` in `GET /people` ([#832](https://github.com/docs-plus/docs.plus/issues/832)).
- Adds access-request routes (`POST /api/documents/access-requests` 10/hr fail-closed, `GET`, `approve`, `decline` with 7-day cooldown) and manager bell/email alerts. The requester gets an email for each outcome, and a bell alert on approval. Attaches `{ hasPendingRequest, cooldownUntil }` on `403` document reads and `myAccessRequest` on `200` read-only reads ([#830](https://github.com/docs-plus/docs.plus/issues/830)).
- Adds accept-required ownership transfer (`DocumentOwnershipTransfer`, `POST`/`DELETE /ownership-transfer`, exact-email `dpt_` HMAC preview/redeem/decline, `4410 ownership-transferred` WS broadcast, 7-day offer limit, one pending offer for each document, auto-cancel on delete/revoke) and `pruneSettledSharingRecords()` retention. The worker now deletes invite links, email invites, access requests and ownership transfers 90 days after they expire or settle. In `2.4.0`, invite rows stayed ([#834](https://github.com/docs-plus/docs.plus/issues/834)).
- Threads `expiresAt` through collaborator grant updates (`PATCH /grants/:userId`) and adds the 5-minute `expiringGrantReaper.ts` worker sweep (`grant_expiry_reaper_lease_total`, `expired_grants_reaped_total`). Adds `POST /internal/documents/:documentId/snapshot/live` and `lib/liveSnapshotClient.ts` so copying an open document uses live Yjs bytes ([#834](https://github.com/docs-plus/docs.plus/issues/834)).
- Adds attribute-only `TextStyle` and multi-color `Highlight` stubs to `src/lib/migration-extensions.ts` without `toDOM`. Stored semantic text colors and highlights persist cleanly through Yjs snapshots and migrations.
- Adds 8-hue semantic text colors, multi-color highlights (`==text==`, `<mark data-color="<hue>">`), and `<sup>`/`<sub>` across Markdown (`markdownExport.ts`), HTML/DOCX (`conversionSchema.ts`), and ODT (`odtExport.ts` `TextColor_<hue>`/`Highlight_<hue>`). A DOCX import still drops text and highlight colors. Registers `ConversionTextStyle` before `ConversionHighlight` without `color: inherit` so Word preserves `<w:color>` and `<w:shd>`. Before, a DOCX export dropped every highlight, and a Markdown export dropped superscript and subscript.
- Exposes semantic inline formatting hints (`FORMATTING_HINT` from `SEMANTIC_DOC_COLORS` and `INSTRUCTIONS`) across MCP Markdown write tools (`create_document`, `append_to_document`, `edit_blocks`, `rewrite_section`). Updates `replace_text` `old_text` hints to match plain text inside formatted runs.

### Changed

- Moves `POST /api/documents/trash/purge` onto the background `trash-purge` BullMQ queue (`lib/trashPurgeQueue.ts`, `lib/trashPurgeWorker.ts`, concurrency `1`). It answers `202 { queued: true }`, or `503 SERVICE_UNAVAILABLE` when the job cannot be queued. Empty-all jobs are deduplicated for each owner and drain in batches of 50 rows. `reapSoftDeletedDocuments` (`lib/retention.ts`) now stops when a batch purges nothing ([#216](https://github.com/docs-plus/docs.plus/issues/216)).
- Drains a WebSocket replica before it stops (`hocuspocus.server.ts`, `hocuspocus.config.ts`). `/health` and `/health/ready` answer `503 {"status":"draining"}` at once, without a Postgres read, and rooms leave `roomRegistry`. A clean shutdown waits `6 s`, then allows `20 s` for `server.destroy()` and `2 s` for internal HTTP. All of this fits inside the `30 s` `stop_grace_period` ([#709](https://github.com/docs-plus/docs.plus/issues/709)).
- Checks `/` and `/demo` on each new webapp container in `.github/workflows/prod.docs.plus.yml`, and adds the `edge-webapp-5xx-accesslog` Grafana Loki alert rule ([#709](https://github.com/docs-plus/docs.plus/issues/709)).
- Adds Prisma migration `20261218093000_drop_document_metadata_size_sort_indexes` dropping `"DocumentMetadata_live_versionCount_idx"` and `"DocumentMetadata_live_headBytes_idx"` and setting `fillfactor = 85` on `DocumentMetadata` for Postgres HOT updates ([#887](https://github.com/docs-plus/docs.plus/issues/887)).
- Adds `'all_anonymous'` to `ghostAccountsQuerySchema.ghostType` in `schemas/admin.schema.ts` to filter both active and stale anonymous sessions ([#894](https://github.com/docs-plus/docs.plus/issues/894)).
- Removes the hardcoded port-4000 `HEALTHCHECK` from `docker/Dockerfile.bun`; `docker-compose.prod.yml` defines per-service healthchecks for REST (4000), WebSocket (4001), and worker (4002) ([#158](https://github.com/docs-plus/docs.plus/issues/158)).
- Ports the collaboration server to bare `@hocuspocus/server@4.11.0` on `Bun.serve` (`lib/bunHocuspocusServer.ts`, `Hocuspocus.destroy()`, zero `crossws` in bundle). Handles `ws.send() === 0` `1001` backpressure drops, `1006 -> 1009` oversize close normalization, `Database.store` `lastContext`, and native `storeDelay: 0`. Ports the `#595` patch (`patches/@hocuspocus%2Fextension-redis@4.11.0.patch`), updates `liveWrite.ts` for v4 `DirectConnection`, and keeps `@hocuspocus/provider` at `^3.4.4` ([#702](https://github.com/docs-plus/docs.plus/issues/702)).
- Word and Markdown exports handle unusual whitespace and very large tables faster. A very large table in Markdown has no alignment spaces.

### Fixed

- Markdown import and the MCP write tools refuse more than 32 quote markers chained on one line, also inside a code block (`413 TOO_DEEP` on import) ([#946](https://github.com/docs-plus/docs.plus/issues/946)).
- Reads live WebSocket room bytes via `readLiveSnapshot` first in `GET /api/documents/:documentId/export` (`modules/document-conversion/`, wired from `src/index.ts`), falling back to Postgres `findHeadRow` when cold or unreachable. Preserves `largeDecodeGate` sizing on live bytes, viewer-export locks, and zero version-row writes. Updates the export staleness note in `API.md` ([#967](https://github.com/docs-plus/docs.plus/issues/967)).
- Bounds DOCX list import work in `modules/document-conversion/domain/docxListImport.ts` so crafted files cannot stall the server. Walks each `w:abstractNum` definition once, skips `w:numStyleLink` definitions, and accepts only Word levels matching `^[0-8]$` (`WORD_LEVEL`). Truncates crafted levels to `0`–`32` before `buildLists` caps depth at `MAX_LIST_LEVEL = 31` and filler items at `MAX_FILLER_ITEMS = 500` ([`bfc12ace3`](https://github.com/docs-plus/docs.plus/commit/bfc12ace3)).
- Escapes list and heading markers at the start of a line of text, plain or marked (such as bold or links), during Markdown export in `modules/document-conversion/domain/markdownExport.ts`. Leaves code-marked spans unescaped ([`5e4cde2e9`](https://github.com/docs-plus/docs.plus/commit/5e4cde2e9)).
- Restores a version that a merge left with an empty list, quote or table (`document-versions/domain/fillMergeLeftoversJson.ts`). Export drops a table with no row (`portableJson.ts`) ([#939](https://github.com/docs-plus/docs.plus/issues/939)).
- Keeps list order, level, kind, start number and check state through Markdown and DOCX import and export. ODT export keeps the start number, number format and checkbox (`modules/document-conversion/`, `patches/@tiptap%2Fextension-list@3.33.1.patch`). DOCX import warns with `unsupported-element` when it cannot keep a part of a list. Rules: `API.md` ([#941](https://github.com/docs-plus/docs.plus/issues/941)).
- Accepts Markdown with typed media in a sentence or a list item, such as `before ![youtube](…) after`. Import refused it with `invalid-content`. The fix is in `@docs.plus/extension-hypermultimedia` ([#981](https://github.com/docs-plus/docs.plus/issues/981)).
- Treats `\=` as an escaped character in the MCP document tools (`modules/mcp/domain/documentOperations.ts`).
- Keeps reparented body blocks out of false deletion and addition excerpts when a heading is inserted or deleted. Section status and magnitude stay complete. The rule is `reparentedBlocks` in `modules/document-changes/domain/pairSections.ts`, used by `compareDocs.ts` and `diffSections.ts` ([#450](https://github.com/docs-plus/docs.plus/issues/450)).
- Re-arms `content_change` digest fan-out in `notify_document_content_change` once an unread carrier's `email_queue` row leaves `pending`. Adds a 2-hour floor for each document in `queue_email_notification` (Supabase migration `20261218075000_content_change_carrier_rearm.sql`) ([#451](https://github.com/docs-plus/docs.plus/issues/451)).
- Anchors a Change digest with no last visit on the carrier's save time (`carrierSince - 60_000` in `lib/email/digestModel.ts` and `lib/email/digest.ts`). Owners who never joined, and early-morning edits, no longer collapse to `same-anchor`. The recipient no longer counts in the digest `contributorCount` ([#452](https://github.com/docs-plus/docs.plus/issues/452)).
- Keeps emoji whole in Change digests and excerpts. `widenSurrogateBoundaries` in `@docs.plus/doc-diff` (`prosemirrorDiff.ts`) widens diff spans that split a surrogate pair. `sanitizePlainText` (`sections.ts`) removes lone surrogates at the edges ([#453](https://github.com/docs-plus/docs.plus/issues/453)).
- Keeps `getDocumentCreationTrend` (`adminStats.service.ts`) day buckets and `generate_series` bounds in naive UTC so dates do not shift under non-UTC Postgres sessions ([#890](https://github.com/docs-plus/docs.plus/issues/890)).
- Computes exact `liveCount` and `trashedCount` in `getUserDetail` (`adminUsers.service.ts`) beyond the 25-row preview cap, and switches `email_bounces` lookup from `.ilike()` to exact lowercase `.eq()` ([#890](https://github.com/docs-plus/docs.plus/issues/890)).
- Bounds stale-document view-stats chunks (`4`) and `bulkDeleteStale` `dryRun` chat-impact RPCs (`5`) in `adminStaleDocuments.service.ts` behind a fail-closed `mapFailClosed` helper with early abort ([#890](https://github.com/docs-plus/docs.plus/issues/890)).
- Skips `authTokenCacheLookupsTotal` miss increments in `lib/auth.ts` when callers pass `bypassCache: true` ([#888](https://github.com/docs-plus/docs.plus/issues/888)).
- Drops queued and fallback document saves when `head` is null and `DocumentPurgeTombstone` exists (`lib/persistSnapshot.ts`, `lib/storeDocumentWorker.ts`, `config/hocuspocus.config.ts`). Records `document_store_outcome_total{outcome="purged"}` (`lib/metrics/registry.ts`) so a purged document cannot resurrect metadata or send new-document mail ([#362](https://github.com/docs-plus/docs.plus/issues/362)).
- Hardens persistence, multi-replica routing, and retention. Checks `isDocumentPurged` in `appendBackupRow` and `persistMigratedSnapshot`, and wires first-save slug uniqueness and access mirroring into queue-down fallback. Preserves `versionForceKey` on DLQ replay, routes `document-versions` checkpoints and restores via `createCollabPeerTransport` (`x-require-loaded: 1`, `412`), and counts retention SQL errors in `retention_pass_errors_total{pass}`.
- Clears a stale `expiresAt` when an expired or revoked grant is given again. Keeps active timed grants when a document narrows to Invite only. Emails a `'cancelled'` notice when a delete or a grant revoke ends an ownership transfer.
- Writes `upsertGrant(oldOwner, 'full')` before `writeDocumentAccess(newOwner)` when a transfer is accepted. `redeemInvite` returns `acceptedTransfer` directly, with no unlocked read before it.
- Guards reserved slugs in all seven slug writers. Evicts the link cards of `DocumentSlugAlias` rows when a document becomes private. Applies the AI app name mask for each viewer to `section-timeline` after cache reads.
- Hardens email delivery gates (`lib/email/sendGate.ts`). Fails closed when access-request or ownership-transfer readers are absent, and skips ownership-transfer emails to erased accounts (`deleted_at`). Runs `processEmailJob` inline via `createWorkerEmailEnqueuer` when Redis is unconfigured.
- Word files keep repeated spaces.

### Security

- Markdown import and the MCP write tools parse in a separate process, so a slow file no longer blocks the server. A parse past 10 s is stopped (`413 TOO_COMPLEX` on import). Each server process parses one Markdown text at a time, and the next one waits up to 15 s. After that, import answers `503 IMPORT_BUSY`, and an MCP write fails with a message to retry in a few seconds ([#957](https://github.com/docs-plus/docs.plus/issues/957)).
- Refactors `api/middleware/adminAuth.ts` into `createAdminAuthMiddleware` with a strict 11-step gate order. Adds per-IP failed-auth pre-checks (`rl-admin-auth-fail`, `60 / 900s`) and pre-upstream JWT `sub`/`exp` and connected-app (`403 CONNECTED_APP_FORBIDDEN`) gates. Runs token verification and `admin_users` lookups in parallel with `GET`/`HEAD` single-flight coalescing (`0 ms` TTL) and outcome-first error evaluation. Recovers from cold Redis and fails closed (`503`) on production mutations when rate limiters are unavailable ([#888](https://github.com/docs-plus/docs.plus/issues/888)).
- Skips `sendNewDocumentNotification` in `createOwnedDocument` (`modules/mcp/infra/documentStore.ts`) when `isPrivate` is true so Invite only titles and slugs stay out of operator emails.
- Hardens server Markdown parsing in `markdownExport.ts` through `applySafeMarked` (`blockHtmlMode: 'allowlisted-prefixes-only'`) and O(N) backtick-span indexing in `@docs.plus/doc-diff/inlineMarkdownTags`. Closes quadratic unclosed-tag and distinct-backtick-length DoS vectors and fails closed on unknown HTML tags or invalid stored mark colors.
- **Known gaps that ship open in 2.5.0.** Each one keeps a later milestone.
  - `v2.5.1`, production access: the production database cluster still serves staging and other projects ([#570](https://github.com/docs-plus/docs.plus/issues/570)). The production self-hosted runner has no check of its own that limits it to the expected jobs ([#552](https://github.com/docs-plus/docs.plus/issues/552)).
  - `v2.5.1`, Supabase: production Postgres `15.8.1.073` misses later security patches, and the upgrade to 17 needs a planned outage ([#322](https://github.com/docs-plus/docs.plus/issues/322)). [#327](https://github.com/docs-plus/docs.plus/issues/327) tracks the rest of that review.
  - `v2.5.1`, two people in one document: a list change can move another person's caret into the next heading ([#961](https://github.com/docs-plus/docs.plus/issues/961)). Undo can remove another person's words after a merge that emptied a list or table ([#962](https://github.com/docs-plus/docs.plus/issues/962)). A merge can remove the Title heading, and the editor then turns read-only ([#966](https://github.com/docs-plus/docs.plus/issues/966)).
  - `v2.6.0`, two people in one list: a list line can be lost or appear twice when both change its structure while apart ([#959](https://github.com/docs-plus/docs.plus/issues/959)). Typing can be lost when another person changes the same list while apart ([#960](https://github.com/docs-plus/docs.plus/issues/960)).
  - `v2.6.0`, saves: a room on 3 replicas may save a truncated document during a rolling deploy ([#705](https://github.com/docs-plus/docs.plus/issues/705)). A replica that loses the Redis store lock does not retry its save ([#707](https://github.com/docs-plus/docs.plus/issues/707)).
  - `v2.6.0`, backups: the production stores have no encrypted copy in a second region, and no restore was tested ([#748](https://github.com/docs-plus/docs.plus/issues/748)).

### Removed

- Removed unused `POST /api/email/send-generic` route, `sendGenericEmailSchema`, and `sendGenericEmail` queue wrapper ([#472](https://github.com/docs-plus/docs.plus/issues/472)).
- Removed the retired `ws-frame-repeat` WebSocket probe script ([#602](https://github.com/docs-plus/docs.plus/issues/602)).
- Removes the uncalled worker `GET /health/ready` route from `hocuspocus.worker.ts` and its obsolete integration test (`tests/integration/worker.test.ts`) ([#157](https://github.com/docs-plus/docs.plus/issues/157)).
- Removes 14 uncalled legacy `/api/admin/*` routes (`stats`, `stats/platform`, `stats/notifications`, `stats/push/pipeline`, `users/admins`, `stats/views*`, `stats/user-lifecycle`, `stats/active-users`, `stats/signups-trend`, `audit/notifications/health`, `push-failures`, `email-failures`). Deletes `admin-analytics.controller.ts` and prunes unused schemas, handlers, OpenAPI paths, and `API.md` entries. Keeps `GET /api/admin/push/gateway` and all underlying Supabase RPCs ([#895](https://github.com/docs-plus/docs.plus/issues/895)).

### Documentation

- Aligns **Heading subtree** terminology and active admin delivery routes in `API.md`. Updates `CLAUDE.md` with `document-versions` `initWsOps`, `DocumentMetadata` HOT rules, same-origin admin routing, and `#895` route cleanup notes ([#209](https://github.com/docs-plus/docs.plus/issues/209), [#234](https://github.com/docs-plus/docs.plus/issues/234), [#887](https://github.com/docs-plus/docs.plus/issues/887), [#889](https://github.com/docs-plus/docs.plus/issues/889), [#895](https://github.com/docs-plus/docs.plus/issues/895)).
- Records `#168` and `#166` rulings in `API.md`: `/openapi.json` and `/docs` stay internal only, and service-role callers share the per-IP REST limiter. Updates `CLAUDE.md` with the `#362` tombstone drop, `#702` `v4.11.0` port and cutover rule, `#836` `WS_SYNC_BUDGET_BYTES`, `#834` `expiringGrantReaper`, and runner paths ([#166](https://github.com/docs-plus/docs.plus/issues/166), [#168](https://github.com/docs-plus/docs.plus/issues/168), [#362](https://github.com/docs-plus/docs.plus/issues/362), [#702](https://github.com/docs-plus/docs.plus/issues/702), [#834](https://github.com/docs-plus/docs.plus/issues/834), [#836](https://github.com/docs-plus/docs.plus/issues/836)).
- Documents semantic inline formatting and fail-closed HTML rules in `API.md`, `CLAUDE.md`, `docs/mcp/reference.md`, and `docs/mcp/README.md`.

### Internal

- Updated `document-changes` consumers to import from the module root instead of internal paths ([#238](https://github.com/docs-plus/docs.plus/issues/238)).
- Adds one BullMQ lifecycle seam: `lib/bullmqProducer.ts` (`createLazyQueue`, `getMonitoredQueues`) and the worker-only `lib/bullmqWorker.ts` (`createManagedWorker`, `isTerminalJobFailure`). `lib/queue.ts` is now lazy, so a dev setup without Redis still starts. `changeSummaryWorker.ts` and `trashPurgeWorker.ts` leave their producer modules.
- Counts retried and terminal job failures in one place, and monitors the depth of every queue, `trash-purge` included. `processIsolation.test.ts` enforces worker isolation. `HocuspocusConfig` takes its queue as a dependency, so `hocuspocusConfig.test.ts` needs no module mock.
- Gives `documentPurge.service.ts` an explicit 3-arm `PurgeScope` (`{ retention: Date } | { trashedByOwner: string } | { livePermanent: true }`). Its atomic `deleteMany` predicates close races between a restore and a purge. `lib/retention.ts` and `lib/trashPurgeWorker.ts` share the new `lib/drainTombstonedDocuments.ts`.
- Moves process shutdown into `lib/processLifecycle.ts` (`createProcessLifecycle`) for `index.ts`, `hocuspocus.server.ts` and `hocuspocus.worker.ts`. It owns signal handling, the `isDraining()` flip, exit codes, teardown order and observability flushing. An optional `uncaughtPolicy` ends a process that keeps failing.
- Moves the hypermultimedia handlers (`getMedia`, `createMediaSession`, `clearMediaSession`, `uploadMedia`) into `api/controllers/hypermultimedia.controller.ts`. Both controllers share `api/controllers/httpResponses.ts`, which logs 4xx `AppError` at `warn` and `>= 500` at `error`.
- Unifies all remaining Redis rate limiters (`adminAuth.ts`, `revertCooldown.ts`, `testSendBudget.ts`) behind `lib/rateLimitPolicy.ts` with lazy Redis resolution, non-consuming `check()`, and outage `fallbackReason`. Inlines timeout helpers and deletes `lib/consumeWithin.ts`.
- Splits `lib/metrics.ts` into process-scoped `lib/metrics/{registry,rest,ws,worker}.ts` with no barrel `index.ts`, preserving all 68 Prometheus metrics while zero-seeding `rl-admin-read`. Decouples `lib/redis.ts` (`onReconnect`) and `hocuspocusApply.ts` (`onApplyMetric`), moves process opt-out counting into `lib/email/optOutStore.ts`, and enforces process isolation in `processIsolation.test.ts`.
- Adds bounded daily-UTC Redis telemetry windowing in `lib/dailyRedisWindow.ts` (readiness gate, `150 ms` timeout, 35-day TTL). Both `lib/email/optOutStore.ts` and `modules/mcp/infra/usageStore.ts` share it so a stalled Redis socket cannot block admin overview or MCP usage reads.
- Splits admin document operations into `api/services/adminDocuments.service.ts` with injected Supabase clients and parameterized owner queries, keeping aggregate stats in `adminStats.service.ts`. Deletes `api/controllers/admin-stats.controller.ts`, moves ghost confirmation resend and anonymous cleanup into `adminGhostAccounts.service.ts`, uses `createSingleFlight` in `adminMcp.service.ts`, and exposes `createAdminRouter(deps)`.
- Parameterizes `lib/supabase.ts` (`AppSupabaseClient = SupabaseClient<Database>`) with `@docs.plus/supabase_back/types`, deletes `api/utils/supabase.ts` and `api/utils/supabaseFetchByIds.ts`, and ports `adminStaleDocuments.service.ts` onto typed RPC and table queries.
- Consolidates backend seams: deletes `modules/document-sharing/infra/prismaSharingStore.ts`, `pickFreeSlugInTx`, and pass-through `queue*Email` wrappers. Adds `lib/versionAttribution.ts`, `lib/firstSaveMetadata.ts`, `lib/email/sendGate.ts`, `http/internalApp.ts`, `createCollabPeerTransport` (`lib/internalHop.ts`), `claimUniqueSlugInTx` / `readDocumentSlugs` / `resolveDocumentBySlug` (`lib/slug.ts`), and pure sharing state machines (`lib/documentAccess.ts`). Splits `document-sharing` types (`types/{models,outcomes,ports,index}.ts`), domain operations (`domain/*Operations.ts`), `prismaOwnershipTransferStore.ts`, and OpenAPI sharing paths (`paths/documentSharing{Schemas,Access,Invites}.ts`). Resets `auth_token_cache_size` before registration in `lib/auth.ts` and varies `importBusy.test.ts` fixture text so the full test suite runs cleanly.
- Adopts `@docs.plus/doc-diff/semanticColors` and `@docs.plus/doc-diff/inlineMarkdownTags` across `conversionSchema.ts` (single `createConversionColorMark` factory), `odtExport.ts` (`resolveMarkStyle`), `markdownExport.ts` (extending `migrationExtensions` directly in `MARKDOWN_SWAPS`), `documentTools.ts`, and `serverFactory.ts`.
- Hardens `.github/workflows/prod.docs.plus.yml` and `scripts/ci/prepare-deploy-env.sh` ([`b308a2b2f`](https://github.com/docs-plus/docs.plus/commit/b308a2b2f)). Services roll callees before callers (`hocuspocus-worker -> hocuspocus-server -> rest-api -> webapp -> admin-dashboard`), and a rollback runs in the exact reverse order. Old `hocuspocus-server` replicas stop first when `@hocuspocus/server` changes major version (`3 <-> 4`). The deploy fails closed when `INVITE_LINK_SECRET` is missing or shorter than 32 characters.
- Fixes PostgreSQL `40P01` teardown deadlocks in the real-infra E2E scripts (`scripts/lib/e2eHarness.ts` and five worker-backed `scripts/e2e-*.ts` scripts). They now stop spawned servers with `SIGKILL`, and close the BullMQ worker and queues, before `cleanup()` deletes `DocumentMetadata` rows ([`d8fc670bd`](https://github.com/docs-plus/docs.plus/commit/d8fc670bd)).

## [2.4.0] — 2026-12-11

### Highlights

- **Four-tier sharing, invites, and AI policy enforcement.** Adds 15 sharing/invite/AI routes, domain-separated `INVITE_LINK_SECRET` HMAC tokens, server-only `via_agent` provenance, MCP `get_changes` / `move_block` / `rewrite_section`, and outside-media plain-link downgrade ([#620](https://github.com/docs-plus/docs.plus/issues/620), [#695](https://github.com/docs-plus/docs.plus/issues/695), [#719](https://github.com/docs-plus/docs.plus/issues/719), [#720](https://github.com/docs-plus/docs.plus/issues/720), [#824](https://github.com/docs-plus/docs.plus/issues/824)–[#833](https://github.com/docs-plus/docs.plus/issues/833)).
- **99 % less time on adversarial Markdown parsing & safe import caps.** Patching `@tiptap/core` `3.33.1` cut 256 KiB heading-flood parsing from `16.5 s` to `74 ms` (local lab test on one laptop), alongside 40 MiB owner / 10 MiB non-owner Word caps and 50,000-node / 100-depth / 12 MiB import limits ([#722](https://github.com/docs-plus/docs.plus/issues/722), [#723](https://github.com/docs-plus/docs.plus/issues/723)).
- **Direct `pgmq` push, modular email digests, and zero-decode `section-timeline`.** Retires the Push BullMQ hop, adds adaptive `'auto'` digest grouping with real user avatars and 6-pass section pairing, and adds zero-`Y.Doc`-decode `history.section` timelines over `Documents.sectionPrints` ([#856](https://github.com/docs-plus/docs.plus/issues/856)–[#866](https://github.com/docs-plus/docs.plus/issues/866), [#901](https://github.com/docs-plus/docs.plus/issues/901)–[#903](https://github.com/docs-plus/docs.plus/issues/903), [#929](https://github.com/docs-plus/docs.plus/issues/929), [#933](https://github.com/docs-plus/docs.plus/issues/933)).

### Migration

Complete these steps in order when upgrading a self-hosted stack from `v2.3.8` (or `v2.3.7`) to `v2.4.0`.

> **Upgrading from `v2.3.8`?** `v2.3.8` shipped with zero announced database migrations, while `10` Supabase migrations (`20261201*`–`20261204*`) and `4` Prisma migrations (`20261201*`–`20261202*`) already sat on `main`. Diff Supabase migrations from **`v2.3.7`** (`git diff --name-only --diff-filter=A v2.3.7 v2.4.0 -- packages/supabase/migrations`) so all `18` SQL files are applied.

1. **Environment variables (set before deploy):**
   - `INVITE_LINK_SECRET` (`openssl rand -hex 32`) — set the exact same value on both `rest-api` and `hocuspocus-worker` in `.env.production` (never reuse `MEDIA_COOKIE_SECRET` or `EMAIL_UNSUBSCRIBE_SECRET`). Required for fail-closed `/invite#` and email-invite HMAC tokens ([#829](https://github.com/docs-plus/docs.plus/issues/829)).
   - `ADMIN_ALLOWED_ORIGINS` (`https://<ADMIN_HOST>`, defaults to `https://admin.docs.plus`) — required when running the admin dashboard.
   - `EMAIL_UNSUBSCRIBE_SECRET` — required in production whenever email is active (unset marks email `invalid` and halts delivery). Optional: `EMAIL_UNSUBSCRIBE_SECRET_PREVIOUS` (zero-downtime key rotation), `EMAIL_REPLY_TO`, and `DOC_SECTION_CHANGE_LINE` (default `true`) ([#857](https://github.com/docs-plus/docs.plus/issues/857), [#865](https://github.com/docs-plus/docs.plus/issues/865)).
   - Removed env keys (safe to drop from `.env.production`): `PUSH_WORKER_CONCURRENCY`, `PUSH_RATE_LIMIT_MAX`, `PUSH_RATE_LIMIT_DURATION` ([#859](https://github.com/docs-plus/docs.plus/issues/859)).
2. **Pre-cutover drain & webapp legal/event parity:**
   - Drain any queued jobs in Redis `push-notifications` before deploying the `hocuspocus-worker` and `rest-api` builds that remove Push BullMQ ([#859](https://github.com/docs-plus/docs.plus/issues/859)).
   - Deploy `@docs.plus/webapp` with the `BULK_READ` listener (`#858`) and updated `privacy.tsx`, `terms.tsx`, and sign-in notice (`#863`) together with or ahead of `20261202140000` and `20261202190000`.
3. **Supabase migrations, Auth templates & grants check (`bunx supabase db push --linked`):**
   - Apply all `18` Supabase migrations in timestamp order (`20261201120000_admin_dashboard_integrity_and_scale.sql`, `20261202120000`–`20261202190000`, `20261204120000`, `20261207120000`–`20261207220000`, `20261208120000_digest_baseline_at.sql`, `20261208130000_email_user_avatars.sql`) if not already applied.
   - Sync `packages/supabase/templates/{confirm-signup,magic-link,change-email-address}.html` in hosted Supabase Auth settings.
   - Run `packages/supabase/scripts/check-grants.sql` read-only and verify `0` unexpected rows.
4. **Prisma migrations (`bunx prisma migrate deploy`):**
   - Apply all `7` Prisma migrations (`20261201120000_admin_document_size_and_indexes`, `20261202150000`, `20261202180000` [single-statement `CREATE INDEX CONCURRENTLY`], `20261202180100`, `20261207083000_add_document_editors`, `20261207140000_add_four_tier_roles_and_grants`, `20261207160000_add_invites_and_agent_policy`) if not already applied.
5. **Idempotent backfills (dry run first, then `--apply`):**
   - `bun apps/hocuspocus.server/scripts/backfill-document-access.ts --apply` (`#856`, `#824`)
   - `bun apps/hocuspocus.server/scripts/backfill-follow-state.ts --apply` (`#863` — promotes existing owners/editors to `'following'`, leaves passive visitors `'none'`)
   - `bun apps/hocuspocus.server/src/scripts/backfill-document-editors.ts --apply` (`#620` — populates `DocumentEditor` rows from historical saves)
6. **Service roll order & alerts:**
   - Roll backend before frontend: `hocuspocus-worker` -> `hocuspocus-server` -> `rest-api` -> `webapp` -> `admin-dashboard` (so `apps/webapp/public/email/bell.png`, email templates, and new API routes land in step).
   - Reload Grafana alerting rules (`rules-workers.yml` and `rules-app-slo.yml`).

### Added

- Denormalized document size and version counters (`versionCount`, `headBytes`,
  `totalVersionBytes`) on `DocumentMetadata`, maintained atomically by the Postgres trigger
  `sync_document_metadata_stats` on `"Documents"` (Prisma migration
  `20261201120000_admin_document_size_and_indexes`), so admin document list, detail, and stale
  audits avoid counting `"Documents"` rows or decoding Yjs blobs.
- Added domain-aligned admin routes in `src/api/routers/admin.router.ts` and OpenAPI:
  `GET /api/admin/overview`, `GET /api/admin/delivery/summary`, `GET /api/admin/users`,
  `GET /api/admin/users/:id`, `PUT /api/admin/users/:id/admin`,
  `GET /api/admin/documents/:slug/detail`, `GET /api/admin/push/recent-activity`,
  `GET /api/admin/stats/active-users`, `GET /api/admin/stats/signups-trend`,
  `POST /api/admin/audit/notifications/delete-inactive`, and
  `POST /api/admin/audit/ghost-accounts/:id/resend-confirmation`.
- Added `ADMIN_ALLOWED_ORIGINS` env validation (`src/config/env.schema.ts`, default
  `https://admin.docs.plus`), structured `event: 'admin.audit'` Loki logging on every mutating
  admin route, and `createFailClosedAdminLimiter` (`src/api/middleware/adminAuth.ts`).
- MCP `move_block` and `rewrite_section`, with their own hop modes `move` and `rewrite`. Both check
  ownership and the section `rev`. `rewrite_section` clones every kept media node into place and
  never re-creates media from Markdown ([#719](https://github.com/docs-plus/docs.plus/issues/719)), ([#720](https://github.com/docs-plus/docs.plus/issues/720)).
- Adds three Prisma migrations: `20261202150000_v239_sent_log_indexes_and_statement_size_trigger` (`sentAt` indexes on `EmailSentLog` and `PushSentLog` plus `FOR EACH STATEMENT` size-counter triggers), `20261202180000_v239_documents_anchor_index` (single-statement `CREATE INDEX CONCURRENTLY` on `Documents (documentId, createdAt DESC, version DESC)`), and `20261202180100_v239_documents_section_prints` (lz4-compressed `Documents.sectionPrints` JSONB column, `fillfactor = 85`) ([#859](https://github.com/docs-plus/docs.plus/issues/859), [#865](https://github.com/docs-plus/docs.plus/issues/865)).
- Adds `GET /api/documents/titles` (1–50 batched `documentId` lookup) and `POST /api/metrics/push-outcome` (count-only prompt telemetry). Adds admin remediation routes `POST /api/admin/audit/notifications/dlq/email/:jobId/replay`, `/discard`, and `POST /api/admin/audit/notifications/users/:id/unsuppress-email` ([#859](https://github.com/docs-plus/docs.plus/issues/859), [#862](https://github.com/docs-plus/docs.plus/issues/862), [#866](https://github.com/docs-plus/docs.plus/issues/866)).
- Adds `adminDeliveryHealth.service.ts` (60 s cached 7-day deliverability and bell read-rate aggregates) and Prometheus counters `email_bounces_total`, `email_unsubscribe_actions_total`, and `push_prompt_outcomes_total` ([#866](https://github.com/docs-plus/docs.plus/issues/866)).
- Adds stateless WebSocket `history.section` reads (`changed-toc` and `heading-status`) gated by `DOC_SECTION_CHANGE_LINE` (default `true`). Worker saves write bounded `sectionPrints`, backed by a 500-entry `sectionChangeCache` and zero-decode phantom-notice suppression ([#865](https://github.com/docs-plus/docs.plus/issues/865)).
- Adds `lib/documentAnchor.ts` (shared Anchor resolution with opt-in `fallbackToOldest`), `lib/ydoc.ts` (`withYdoc` cleanup wrapper), `EMAIL_REPLY_TO`, `EMAIL_UNSUBSCRIBE_SECRET_PREVIOUS`, and `scripts/backfill-follow-state.ts` ([#857](https://github.com/docs-plus/docs.plus/issues/857), [#859](https://github.com/docs-plus/docs.plus/issues/859), [#863](https://github.com/docs-plus/docs.plus/issues/863), [#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Adds idempotent `make seed-local` (`scripts/seed-review-document.ts` and `scripts/seed-review/*`) behind seven fail-closed local-only safety gates. Seeds a rich local review pad (`local-review`) and companion pad (`local-review-notes`) via `deriveDocumentId` epochs: 20 nested headings (`H1`–`H6` plus a second body `H1`), 8 multi-peer Yjs versions (`v1`–`v8` covering `checkpoint`, `revert-backup` + `revert`, `mcp`, and a 75 s session pair) with 7 uploaded own-house pad media assets, 15 chat channels (80 messages, 48-message 3-day paginated thread, 8 uploaded chat media files, 3 pinned messages, 3-state bookmarks, custom avatars), 7 `This doc` plus 1 `All docs` chronologically ordered unread notifications with zero queued emails, and hash-fragment local magic links ([#877](https://github.com/docs-plus/docs.plus/issues/877)).
- Deepens persistence, diff, delivery, and seeder seams: consolidates post-commit `cardData`, `DocumentGridPreview`, and `Section print` writes in zero-infra `lib/snapshotProjection.ts` (single head-guarded `DocumentMetadata` update, gating both `enqueueChangeSummary` and `fanOutContentChange` on changed prints), replaces raw `acquireLargeDecode` with `largeDecodeGate` (`runSync`/`runAsync`, pre-tx high-priority `documentWorker` admission, zero-copy views, narrow decode lock inside `computeDocumentChanges`), moves `history.section` onto 1-RTT MVCC reads (`lib/historySection.ts`), closes three `rest-api` worker-import leaks (`email/worker.ts`, `push/health.ts`, `processIsolation.test.ts`), moves Change digest fitting to send time, adds 50-message `pgmq` batch prefetch and worker-only 30 s positive push DNS caching (`createPublicAddressResolver`), removes dead `config.push.gateway` env keys, and splits `scripts/seed-review/` into pure zero-Docker `fixture-builder.ts` plus batched `applier.ts` reusing production seams (`8` Yjs decodes, `~440 ms` fresh seed) ([#877](https://github.com/docs-plus/docs.plus/issues/877)).
- Adds three Prisma migrations (`20261207083000_add_document_editors`, `20261207140000_add_four_tier_roles_and_grants`, `20261207160000_add_invites_and_agent_policy`) and 15 sharing, people, invite-link, email-invite, and AI settings routes (`GET /people`, `PUT /general-access`, `POST /invite-only`, `PATCH /grants/:userId`, `DELETE /grants/me`, `DELETE /grants/:userId`, `PUT /settings`, invite-link CRUD, `/invites/preview`, `/invites/redeem`, and email-invite CRUD) plus `src/scripts/backfill-document-editors.ts` ([#620](https://github.com/docs-plus/docs.plus/issues/620), [#824](https://github.com/docs-plus/docs.plus/issues/824), [#826](https://github.com/docs-plus/docs.plus/issues/826), [#828](https://github.com/docs-plus/docs.plus/issues/828), [#829](https://github.com/docs-plus/docs.plus/issues/829), [#831](https://github.com/docs-plus/docs.plus/issues/831), [#833](https://github.com/docs-plus/docs.plus/issues/833)).
- Adds MCP `get_changes`, per-document `agentAccessPolicy` enforcement (`owner_only`, `collaborators_edit`, `read_only`, `disabled`), shared active-grant discovery in `find_documents`, server-stamped `metadata.via_agent = true` on `post_chat_message`, and shared `modules/mcp/domain/formatText.ts` plus `lib/changeWindow.ts` ([#343](https://github.com/docs-plus/docs.plus/issues/343), [#345](https://github.com/docs-plus/docs.plus/issues/345), [#380](https://github.com/docs-plus/docs.plus/issues/380), [#826](https://github.com/docs-plus/docs.plus/issues/826), [#831](https://github.com/docs-plus/docs.plus/issues/831)).
- Adds `POST /api/web-vitals` (`modules/web-vitals/`), `lib/inFlightRoutes.ts` graceful-drain diagnostics, cross-replica Redis write leases with hop `requestId` tracing (`wsVersionsClient.ts`), and redacted MCP transport error logs (`serverFactory.ts`). MCP connector faults now count as `Failed` (`error`) in Admin MCP usage starting on deploy day, and MCP Markdown writes downgrade outside image, video, and audio URLs to plain links while keeping docs.plus uploads and known embeds ([#381](https://github.com/docs-plus/docs.plus/issues/381), [#455](https://github.com/docs-plus/docs.plus/issues/455), [#695](https://github.com/docs-plus/docs.plus/issues/695), [#731](https://github.com/docs-plus/docs.plus/issues/731), [#838](https://github.com/docs-plus/docs.plus/issues/838)).
- Adds `history.section` `mode: 'section-timeline'` (`historySectionWalk.ts`, `historySection.ts`, `modules/ws-protocol/historyStateless.ts`) over `Documents."sectionPrints"` with zero migrations and zero `Y.Doc` decodes. Scans 101 rows (`SECTION_TIMELINE_PAGE_SIZE = 100`) with guarded single-detoast `LEFT JOIN LATERAL jsonb_to_record` and `WITH head AS MATERIALIZED` on page 2+. Defers boundary-101 `NULL` rows to page 2 (`upperPrinted.version + 1`) instead of truncating pagination. Decouples `section-timeline` from `DOC_SECTION_CHANGE_LINE`, opens it to signed-out visitors, and enforces `isRoomSealed` and `isConnectionEvicted` before DB reads and sends. Isolates per-connection cooldowns (`500 ms` signed-in, `1,500 ms` anonymous) and concurrency (`1 / conn`, `2 / process`). Adds a 250-entry 60 s `SectionTimelineCache` guarded by `TimelineReadToken`, bounded `latestHeadByDoc`, and `sectionCaches.evictDocument` across Redis `doc:*:saved`, direct-DB fallback saves, and `persistMigratedSnapshot` ([#929](https://github.com/docs-plus/docs.plus/issues/929), [#933](https://github.com/docs-plus/docs.plus/issues/933)).

### Changed

- Rebuilt admin services and controllers (`admin-helpers.ts`, `adminUsers.service.ts`,
  `adminMcp.service.ts`, `adminStats.service.ts`, `adminDocuments.service.ts`,
  `adminNotifications.service.ts`, `adminStaleDocuments.service.ts`, `adminGhostAccounts.service.ts`):
  replaced `fetchAllRows` full-table scans and PostgREST `.in()` lists with SQL RPCs
  (`list_admin_users`, `list_workspace_media_storage`, `get_active_users_summary`, single-pass
  stats RPCs), cached MCP OAuth client lookups (5 min) and usage snapshots (60 s) via
  `createSingleFlight`, reused shared BullMQ DLQ queue singletons instead of opening per-request
  Redis connections, and cached `GET /api/admin/email/setup` live provider checks for 60 s
  (`?probe=1` forces a live probe).
- `POST /api/documents/:docId/import` caps a Word upload by caller: 40 MiB for the owner and
  10 MiB for everyone else. The unpacked text stays capped at 40 MiB for both. The route's body
  limit follows the owner cap. `MAX_MARKDOWN_CHARS` stays 64 KiB
  ([#722](https://github.com/docs-plus/docs.plus/issues/722)).
- Markdown export keeps bold, italic, strike and highlight outside the backticks of inline code, so
  a round trip keeps them ([#721](https://github.com/docs-plus/docs.plus/issues/721)).
- Removes the Push BullMQ queue hop (`lib/push/queue.ts`, `lib/push/service.ts`) and shallow wrappers (`lib/gateway.ts`, `lib/email/service.ts`). `lib/push/pgmqConsumer.ts` sends Web Push directly using bounded `fetch` (`AbortController` plus 4 KiB cap), `PushSentLog` dedupe, and `read_ct <= 3` ([#856](https://github.com/docs-plus/docs.plus/issues/856), [#859](https://github.com/docs-plus/docs.plus/issues/859)).
- Consolidates 19 legacy `src/lib/email/` files into focused modules (`delivery.ts`, `digest.ts`, `dlq.ts`, `newDocumentEmail.ts`, `pgmqConsumer.ts`, `queue.ts`, `settings.ts`), folding `pgmqBatch.ts` into the worker `pgmqConsumer.ts` adapter and removing `./pgmqConsumer` from barrel exports so `rest-api` never bundles worker consumers. Lazy-initializes `EmailQueue`, caps SMTP timeouts at 15 s, resolves digest heading labels from `cardData.outline` without decoding Yjs, and adds silent adaptive `'auto'` digest grouping (`1–2` per-doc, `3+` combined) plus `unfollow_doc`, `weekly`, and 15-minute `undo` tokens ([#857](https://github.com/docs-plus/docs.plus/issues/857), [#859](https://github.com/docs-plus/docs.plus/issues/859), [#860](https://github.com/docs-plus/docs.plus/issues/860), [#901](https://github.com/docs-plus/docs.plus/issues/901), [#902](https://github.com/docs-plus/docs.plus/issues/902)).
- Deepens cross-database access writes behind `lib/documentAccessMirror.ts` (`transitionDocumentAccess`, `transitionDocumentDeletion`, `grantDocumentAccess`, `revokeDocumentAccessGrant`, `withDocumentAccessLock`) enforcing `doc-access` before `doc-grant` lock order and strictly post-commit live seals, and extracts MCP document tool logic into zero-SDK `modules/mcp/domain/documentOperations.ts` while inlining `checkFragment.ts` and `toChatPost.ts` ([#695](https://github.com/docs-plus/docs.plus/issues/695), [#824](https://github.com/docs-plus/docs.plus/issues/824), [#826](https://github.com/docs-plus/docs.plus/issues/826)).
- Updates `contentChangeFanout.ts` to pass split `p_editor_ids` (promotes `'none' -> 'following'`) and `p_occupant_ids` (suppresses only) to the 6-arg `notify_document_content_change` RPC. Switches `document-changes` to shared `@docs.plus/doc-diff` ([#863](https://github.com/docs-plus/docs.plus/issues/863), [#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Adds `maxReadCount`, 180 s visibility timeout, batched `.in()` settles, and `acquireLargeDecode` around digest snapshot reads in `pgmqConsumer.ts`. Sequences SIGTERM drains (including `Last left` flushes) and tracks every Redis socket ([#859](https://github.com/docs-plus/docs.plus/issues/859), [#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Makes `configureVapid()` tri-state (`ready` / `off` / `invalid`), passes runtime `appUrl` into `@docs.plus/email-templates`, bounds `POST /api/email/validate` MX lookups to 2 s with rate limiting, and collapses WebSocket `onAuthenticate` into one metadata query ([#857](https://github.com/docs-plus/docs.plus/issues/857), [#865](https://github.com/docs-plus/docs.plus/issues/865)).
- Deepens access, rate-limit, sharing, and MCP seams: unifies all cross-DB access transitions and Live seals in `lib/documentAccessMirror.ts` and `lib/accessRealtime.ts`; consolidates access and ownership gates in `lib/documentAccess.ts` (deleting `lib/ownerAccess.ts`, `resolveWsAccess`, and `decideDocumentAccess`); introduces explicit `lib/rateLimitPolicy.ts` (`fail-open`, `fail-closed`, `memory-fallback`) and `EDGE_ROUTE_POLICIES` in `middleware/index.ts`; folds `documentPeople.service.ts` into `sharingStore.ts` with one deduplicated profile batch; switches avatar checks to `@docs.plus/pad-url` (deleting `lib/trustedAvatarUrl.ts`); and merges `lastVisitStore` into `modules/mcp/infra/chatStore.ts`.
- Derives direct email invite HMAC tokens at send time in `lib/email/worker.ts` (zero raw tokens in BullMQ), verifies live direct-grant state with `{ includeCardData: false }` before sending, and credits `triggeredBy` in `lib/persistSnapshot.ts` `DocumentEditor` rows.
- Splits `modules/document-sharing/infra/inviteStore.ts` into `inviteLinkStore.ts`, `inviteRedeemStore.ts`, and `emailInviteStore.ts`, centralizes sharing outcome types in `modules/document-sharing/types.ts`, replaces `(c.req as any).valid('json')` and repeated route `try/catch` shells with typed Zod handoffs and `runOutcome`, drops the read-only `resendEmailInvite` transaction while parallelizing email profile lookups, and extracts `prepareOwnerAccessTransition` and `assertMutableDocumentMetadata`.
- Carries over matching `toc-id`s on `PATCH /content` `mode: 'replace'` via `@docs.plus/doc-diff/headingIds` (`carryReplaceHeadingIds`), surfaces `previousText` (`Old -> New`) in `document-changes` and MCP `get_changes` output, classifies pure media layout tweaks (`isMediaLayoutOnlyChange`) as `modified` with `magnitude: null` and no `runs`, and resolves real user avatar URLs via `@docs.plus/pad-url` `resolveUserAvatarUrl` across digests, immediate notifications, document invites, and new-document emails ([#901](https://github.com/docs-plus/docs.plus/issues/901), [#902](https://github.com/docs-plus/docs.plus/issues/902), [#903](https://github.com/docs-plus/docs.plus/issues/903)).
- Refreshed minor and patch backend dependencies (`hono`, `bullmq`, `ioredis`, `nodemailer`, `@sentry/bun`, `@takumi-rs/*`, `@turbodocx/html-to-docx`, `mammoth`, `rate-limiter-flexible`).

### Fixed

- `updateDocumentFlags` (`src/api/services/documents.service.ts`) now clears `readOnly: false`
  atomically when turning `isPrivate: true` without bumping `updatedAt`.
- `bulkDeleteStale` (`src/api/services/adminStaleDocuments.service.ts`) enforces a 7-day floor on
  `minAgeDays` and re-verifies live view stats in chunks via `get_document_view_stats_batch`
  before purging ([#578](https://github.com/docs-plus/docs.plus/issues/578)).
- Hardened server shutdown, search, conversion, MCP, and link-metadata boundaries:
  - Moved `mcpModule.close()` after `server.stop()` drain and made `shutdown()` idempotent in both
    `src/index.ts` and `src/hocuspocus.server.ts`.
  - Removed double `decodeURIComponent` in `documentSearch.service.ts` (avoiding `500` on `%`) and
    returned empty results on punctuation-only queries.
  - Returned `422` for corrupt DEFLATE streams in `zipInflateSize.ts`, blocked anonymous ownership
    on `PUT /api/documents/:docId`, gated `GET /:documentId/export` behind `acquireLargeDecode`,
    and reused `withinTimeout` with DNS failure backoff in `roomRegistry.ts`.
  - Added `requireNonAnonymousUser` and per-user rate limiting to
    `GET /api/connected-apps/redirects`, aborted unconsumed oEmbed streams in `finally`, and
    capped `readHead.ts` `readTail` buffers to `limit`.
- `createServerFactory` now passes `capabilities: { tools: { listChanged: false } }` to `McpServer`,
  matching the fixed tool set and stopping clients from opening unused `subscriptions/listen`
  streams ([#460](https://github.com/docs-plus/docs.plus/issues/460)).
- Syncs `document_access.is_deleted` fail-closed across delete, restore, and `scripts/backfill-document-access.ts`. Scrubs `EmailSentLog` in `eraseAccounts` via `{ id, email }` and passes `document_id` on `NotificationEmailRequest` ([#856](https://github.com/docs-plus/docs.plus/issues/856)).
- Closes six `Y.Doc` leaks across worker and REST paths via `withYdoc` and drops the redundant hourly drift pass in `retention.ts` ([#859](https://github.com/docs-plus/docs.plus/issues/859)).
- Fixes empty Change digest diffs when editing media, embeds, Mermaid diagrams, dividers, task checkboxes, code languages, legacy PascalCase media, or unknown extension nodes (`compareDocs.ts` and decomposed `diffSections.ts` / `diffSchema.ts` / `extractReadableText.ts` / `classifyChanges.ts` / `buildChangeRuns.ts`). Unknown nodes fall back to diff-only nodes instead of throwing, and in-place replacements render readable HTML and plain-text diff runs ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Fixes SMTP bounce counter increments (`emailBouncesTotal` inside `recordEmailBounce`, seeded at startup), logs failed PostgREST writes and guards malformed `push_credentials` in `lib/push/sender.ts`, settles stripped aggregate-digest rows as `'skipped'` via `queue_ids_by_doc`, drains in-flight DLQ moves during `closeEmailQueue`, makes new-document rate limiting atomic in Redis Lua (`lib/email/newDocumentEmail.ts`), and eliminates per-message PGMQ batch N+1 lookups via `cachedInBatch` ([#857](https://github.com/docs-plus/docs.plus/issues/857), [#859](https://github.com/docs-plus/docs.plus/issues/859), [#866](https://github.com/docs-plus/docs.plus/issues/866)).
- Fixes cross-DB access transition bugs: `edit -> comment` mirror skips, lockless general-access races, `revokeDocumentGrant` missing `doc-access` lock (preventing grant resurrection on concurrent `Invite only` transitions) and missing `4410` close on public/self-leave revocations, idempotent admin `isPrivate: true` retry errors, `adminGhostAccounts` mirror-first soft-delete and `channel_members.left_at`, `resendEmailInvite` bounce re-enable and `503` on mail enqueue failure, and `contentStore` public-owner mirror error logging.
- Logs upstream HTTP status on Wayback misses ([#691](https://github.com/docs-plus/docs.plus/issues/691)), fixes `pinoLogger` client IP precedence via `clientAddress(c) ?? 'unknown'`, logs and surfaces `'unavailable'` MCP grant errors in `toolContext.ts`, and eliminates redundant digest clone passes in `lib/email/delivery.ts`.
- Replaces rigid `toc-id` pairing in `modules/document-changes` with 6-pass `pairSections` plus `sectionSimilarity.ts` (boilerplate and cross-parent guards), adds opt-in `fallbackOnPrunedBaseline`, and hardens `buildChangeRuns.ts` and `extractReadableText.ts` (Unicode code-point slicing, punctuation-safe long URL suffixes, surrogate-safe tails, and table-row separator resets) ([#901](https://github.com/docs-plus/docs.plus/issues/901)).
- Anchors digest diffs to frozen `baseline_at` with `readLastVisits` throw rescue, defers transient `'busy'` and `'anchor-missing'` refusals only before the final attempt (`allowDefer: ctx.readCt < maxReadCount`), preserves surviving chats and sibling documents on final-attempt partial failures without shipping unverified stub cards, and settles failed pure-change rows as `'failed'` instead of `'skipped'` ([#901](https://github.com/docs-plus/docs.plus/issues/901)).

### Security

- Hardened `/api/admin/*` (`src/api/middleware/adminAuth.ts`, `src/lib/jwtClaims.ts`,
  `src/lib/auth.ts`, `docker-compose.prod.yml`): reject expired JWTs immediately with
  `isJwtExpired`, verify tokens live (`bypassCache: true`) so revoked admins lose access at once,
  enforce `ADMIN_ALLOWED_ORIGINS` in production, isolate admin routes onto per-admin Redis rate
  limiters (`300 / 15 min` reads, `60 / 15 min` fail-closed mutations in production, `5 / 15 min`
  fail-closed ghost confirmation resend), log structured `event: 'admin.audit'` lines for Loki,
  and mount a dedicated Traefik `rest-api-admin` router without `retry@file` (plus
  `ADMIN_TRAEFIK_MIDDLEWARES` for optional IP/VPN allowlists on the dashboard).
- The import route refuses a result over `MAX_CONTENT_NODES` (`TOO_MANY_NODES`), deeper than
  `MAX_CONTENT_DEPTH` (`TOO_DEEP`), or whose Yjs state would pass `MAX_WS_MESSAGE_BYTES` less 4 MiB
  (`TOO_LARGE_TO_OPEN`). A larger document could not open in a browser.
  `scripts/bench-import.ts` holds the adversarial bench
  ([#722](https://github.com/docs-plus/docs.plus/issues/722)).
- Requires `EMAIL_UNSUBSCRIBE_SECRET` in production when email is active and adds constant-time `EMAIL_UNSUBSCRIBE_SECRET_PREVIOUS` rotation. Treats spam complaints identically to hard bounces for auto-suppression ([#857](https://github.com/docs-plus/docs.plus/issues/857)).
- Adds domain-separated `INVITE_LINK_SECRET` HMAC signing (`dpi:` / `dpe:`), fail-closed invite rate limiters (`preview`, `redeem`, `reset`, `email`, `resend`), below-floor invite-link revocation on widen plus preview/redeem floor checks, confirmed-account checks on direct email invites, and `Full access` mismatch refusal (`403 EMAIL_MISMATCH_FORBIDDEN`) ([#829](https://github.com/docs-plus/docs.plus/issues/829)).
- Overrides `css-what` to `^8.1.0` in root `package.json`, resolving three moderate `css-what` ReDoS advisories under `linkedom > css-select` with zero runtime `bun audit` findings remaining.
- **Known operational gap deferred to `v2.4.1` (`#570` Row 3):** Production DigitalOcean Spaces credentials (bucket-scoped key, old key revoked), Spaces CORS removal, and Supabase `pg_default_acl` grants (`#570` Rows 1, 2, 4, 5) are complete; the encrypted dump and drop of the legacy `stage_docsplus` database plus `REVOKE CONNECT ON DATABASE prod_docsplus FROM PUBLIC` stay paired with off-host `age` backups (`#748`) in `v2.4.1`.

### Removed

- Removed dead admin analytics endpoints (`/stats/retention`, `/stats/dau-trend`,
  `/stats/activity-heatmap`, `/stats/top-active-documents`, `/stats/communication`,
  `/stats/notification-reach`, `/stats/views/batch-trends`), replaced `POST /users/:id/toggle-admin`
  with idempotent `PUT /users/:id/admin`, replaced `POST /audit/ghost-accounts/resend-confirmation`
  with `POST /audit/ghost-accounts/:id/resend-confirmation`, and removed `/documents/stats`,
  `/documents/:slug/views`, `/documents/:slug/preview`, `/users/document-counts`, and
  `/audit/media-storage/summary` in favor of the domain endpoints.

### Internal

- `docker/Dockerfile.bun` copies `apps/github-relay/package.json` so `bun install --frozen-lockfile` resolves the workspace member.
- `docker/Dockerfile.bun` copies `packages/doc-diff` so backend images resolve `@docs.plus/doc-diff` ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Adds an idempotent local review seeder (`make seed-local`, workspace script `seed`, `scripts/seed-review-document.ts`, and `scripts/seed-review/*`) gated by seven local-only environment checks (`PERSIST_TO_LOCAL_STORAGE=true`, loopback Postgres/Supabase/Redis/Web URLs, Supabase CLI local secret/JWT issuer check, and `local|review|seed` slug prefix). Purges prior seed data through `purgeDocumentFootprint` before minting a fresh `documentId` with six schema-validated multi-client Yjs versions (`sectionPrints`, `changeSummary`, `DocumentClientAuthor` including an anonymous contributor, `DocumentFavorite`, `cardData`, grid `preview`), 15 chat channels, uploaded local media (3-photo mosaic, playable 40-bar WAV voice note, `.md` checklist), text and media comment anchors, pins, three-state bookmarks, all six notification bell categories, and `#token_hash=` local magic links ([#877](https://github.com/docs-plus/docs.plus/issues/877)).
- `scripts/probe-ws-frame-repeat.ts` checks whether the WebSocket server repeats large frames, with
  permessage-deflate off and on. On Bun 1.4.4 arm64, wire bytes matched sent bytes in all 30 runs.
  Bun 1.4.3, the control, repeated frames at 4 MiB in 5 of 5 runs. The amd64 run is still owed
  ([#602](https://github.com/docs-plus/docs.plus/issues/602)).

## [2.3.8] — 2026-12-05

### Highlights

- **In-place migration-map stripping cut pad sizes, load times, and server stalls.** Clearing legacy `y-tiptap` position-migration maps shrank all stored production heads by `56 %` (`41,337,505 B` to `17,904,331 B`, `73 %` across `125` cleared heads), cut `/demo` collab socket bytes by `88 %` (`2,645,182 B` to `298,505 B`), cut server room load `p50` by `83 %` (`0.0714 s` to `0.0119 s`) and `p95` by `95 %` (`1.9614 s` to `0.0856 s`), and cut WebSocket stall-hours by `91 %` (`57` to `5`, `0` in the last 6 days) ([#738](https://github.com/docs-plus/docs.plus/issues/738)).
- **Link previews hold up under load.** On the `1 CPU / 512 MiB` lab bench: `500` concurrent requests for one link now make `1` upstream fetch instead of `64` (`98 %` fewer), frozen-cache latency dropped `96 %` (`10,044.88–10,076.01 ms` to `315.75–316.58 ms`), good-link loss beside `20` hanging hosts/s dropped from `1,208–1,210 of 2,000` to `none`, and streamed image memory dropped `28–36 %` at `100/s` with `0/3` OOMs at `200/s` ([#786](https://github.com/docs-plus/docs.plus/issues/786)–[#791](https://github.com/docs-plus/docs.plus/issues/791)).
- **Public Markdown, Duplicate, Invite-only AI create, and hardened MCP.** Added `GET /api/documents/:slug/markdown` ([#822](https://github.com/docs-plus/docs.plus/issues/822)), public/Open document duplication ([#820](https://github.com/docs-plus/docs.plus/issues/820)), `create_document({ private: true })` ([#815](https://github.com/docs-plus/docs.plus/issues/815)), Redis room-owner MCP routing ([#816](https://github.com/docs-plus/docs.plus/issues/816)), large-decode serialization ([#754](https://github.com/docs-plus/docs.plus/issues/754)), and MCP batch/SSE/nesting defenses ([#811](https://github.com/docs-plus/docs.plus/issues/811), [#812](https://github.com/docs-plus/docs.plus/issues/812)).

### Migration

There are **no Supabase database migrations** and **no Prisma schema migrations** in 2.3.8.

1. **Deploy backend before webapp (`#822`):** Deploy `apps/hocuspocus.server` before `apps/webapp` so `GET /api/documents/:slug/markdown` is live before Next.js content negotiation forwards `Accept: text/markdown` requests ([#822](https://github.com/docs-plus/docs.plus/issues/822)).
2. **Raise `rest-api` memory limit (`#754`):** Raise `rest-api` from `512M` to `768M` in `docker-compose.prod.yml` and update the `incident-rss-peak` `rest-api` threshold to `644245094 B` (`80 %` of `768 MiB`) ([#754](https://github.com/docs-plus/docs.plus/issues/754)).
3. **Optional multi-replica room routing (`#816`):** Optional `HOCUSPOCUS_INTERNAL_ADVERTISE_URL` and `HOCUSPOCUS_INTERNAL_PEERS` (with validated `HOCUSPOCUS_INTERNAL_URL`) configure multi-replica Redis room-owner routing; single-replica and Compose multi-A setups work with defaults ([#816](https://github.com/docs-plus/docs.plus/issues/816)).
4. **Optional observability updates (`#841`, `#842`):** Share the `glitchtip-uploads` volume between GlitchTip web and worker, recreate both `glitchtip-web` and `glitchtip-worker` after pulling `docker-compose.observability.yml`, and set `SENTRY_AUTH_TOKEN` and `SENTRY_URL` (plus `SENTRY_ORG` / `SENTRY_PROJECT` if non-default) for sourcemap symbolication ([#841](https://github.com/docs-plus/docs.plus/issues/841)). Raise `realtime-ws-loaded-bytes` in `rules-realtime.yml` from `30e6 B` to `50e6 B` ([#842](https://github.com/docs-plus/docs.plus/issues/842)).
5. **Optional pre-`y-tiptap 3.3.0` DB backfill (`#738`):** If upgrading an existing database with legacy `__tiptap_position_migrations:*` entries, run `bun apps/hocuspocus.server/scripts/backfill-clear-migration-maps.ts` from the repository root (dry run first, then `--apply`), verify for 7 days, and drop `"_backfill_738_backup"` ([#738](https://github.com/docs-plus/docs.plus/issues/738)).

### Added

- `large_decode_total{route, outcome}` counts large snapshot decodes (`>= 4 MiB`) in `rest-api`
  across `export`, `import`, `duplicate`, `content-read`, `version-read`, `version-diff`, and
  `mcp-cold-read` with outcomes `run`, `waited`, and `refused`
  ([#754](https://github.com/docs-plus/docs.plus/issues/754)).
- `GET /api/documents/:slug/markdown` serves raw `text/markdown; charset=utf-8` for readable
  public documents (`Vary: Accept`, `X-Robots-Tag: noindex, nofollow`, `Cache-Control: no-store`).
  It never creates drafts, fails closed with `404` on missing, trashed, Private, or unpersisted
  documents, rejects heads over `1 MiB` (`413`) before decode, coalesces hot reads with
  `createSingleFlight`, and applies a dedicated per-IP `doc-markdown` limit (`60 / 60 s`)
  ([#822](https://github.com/docs-plus/docs.plus/issues/822)).
- `create_document` accepts `private: true` to create an **Invite only** document atomically
  through `createDocumentWithContent` (`writeDocumentAccessMirror` fail-closed before commit)
  ([#815](https://github.com/docs-plus/docs.plus/issues/815)).
- Redis room-owner registry (`modules/document-content/infra/roomRegistry.ts`,
  `ws:room-owners:<documentId>`) tracks live Hocuspocus room owners with periodic TTL heartbeat,
  SSRF-validated bare `http(s)` internal origins, and read-only `zrevrangebyscore` lookup so
  `contentClient.read()` and `contentClient.apply()` route directly to the replica holding the
  open room without a `SyncStep2` sleep barrier or changes to `liveWrite`'s per-process lock
  ([#816](https://github.com/docs-plus/docs.plus/issues/816)).
- Link-metadata metrics ([#792](https://github.com/docs-plus/docs.plus/issues/792)):
  `link_metadata_shed_total`, `link_metadata_cache_timeouts_total{op}`,
  `link_metadata_joins_total`, `link_metadata_image_busy_total`,
  `link_metadata_stage_seconds{stage, outcome}` and `link_metadata_parse_seconds{pass}`. A shed
  answer looks like a real miss on the wire, so only these counters tell them apart. A new row on
  the App Performance dashboard shows them. On a CPU-bound bench at 16 in flight, answers per second
  read 4282.67-4998.47 with the metrics and 4288.2-4974.07 without (3 sessions each), so their cost
  is below what the bench can see.

### Changed

- `rest-api` now gates every snapshot decode at or above `4 MiB` through `acquireLargeDecode`
  (one slot at a time, `10 s` FIFO wait, `503 SERVICE_UNAVAILABLE` with `Retry-After: 10` on
  timeout) across `export`, `duplicate`, `content-read`, `version-read`, `version-diff` (using
  `Math.max` of both snapshot sizes), and `mcp-cold-read`. `docker-compose.prod.yml` raises
  `rest-api` from `512M` to `768M`, and `incident-rss-peak` updates its `rest-api` arm to `80 %`
  of `768 MiB` (`644245094 B`). In local `n = 5` benchmarks on a `12.55 MB` snapshot, two
  concurrent `docx` exports serialized (`run: 1, waited: 1` on `5 of 5` runs) and dropped peak
  RSS from `821.8 MiB` to `769.4 MiB` (`-52.4 MiB`; `md` dropped `700.2 -> 672.4 MiB`,
  `-27.8 MiB`). Over 7 days in production (`2026-11-28` to `2026-12-05`), `large_decode_total`
  recorded `0` fires (guard check: `rest-api` 7-day peak RSS stayed below its `356,745,216 B`
  baseline at `318,136,320 B`, and restarts stayed at `0`)
  ([#754](https://github.com/docs-plus/docs.plus/issues/754)).
- `GET /api/metadata/image` streams an image that declares its `Content-Length` (2 MiB at most)
  after the sniff, instead of reading it whole first. An image with no declared length is still
  read whole, at most 32 at once. Past that the route answers `204` with `Cache-Control: no-store`.
  A lab bench ran one REST container at 1 CPU and 512M on one laptop, with 2 MiB images from a
  2.5 s origin and a client that reads at full speed. Each arm had 3 valid sessions. For images
  that declare their length, at 100/s the highest `memory.current` was 323.2-359.7 MiB, down from
  503-511.4 MiB. At 200/s the old code was OOM-killed in 3 of 3 sessions, the new code in none.
  There, 819-832 of 3000 streams were cut by the 5 s timer. Chrome 156 did not cache a cut stream.
  Images with no declared length are served at about 13 per second, and the rest get the `204`
  ([#786](https://github.com/docs-plus/docs.plus/issues/786)).
- The link-metadata routes run at most 64 cold requests at once per process: a metadata cache
  miss, an image fetch, an icon fetch and an archive lookup share that count. Past it, the
  metadata route answers the fallback card with `miss: "unreachable"`, the image and icon routes
  answer `204`, and the archive route answers `miss: "unreachable"`. Each of those answers sends
  `Cache-Control: no-store` and writes nothing to Redis. A streamed image frees its slot when the
  stream starts. On the lab bench (3 sessions each), a miss flood at 6400/s OOM-killed REST in 3 of
  3 sessions before and in none after. At 20 hanging hosts per second, 1208-1211 of 2000 good links
  got a fallback card, against 0 before ([#787](https://github.com/docs-plus/docs.plus/issues/787)).
- Link-metadata requests for one URL and language that arrive together share one cache read and
  one fetch per process. A joined request takes no cold-work slot and answers `cached: true`. In
  a burst of 500 requests for one new link, the origin got 1 fetch, against 64 before, and 0
  requests got a fallback card, against 2180 (3 sessions each)
  ([#791](https://github.com/docs-plus/docs.plus/issues/791)).
- A link-metadata Redis read or write, and the pad generation read, give up after 150 ms. A slow
  read counts as a miss and a slow write is dropped, so a stalled Redis no longer holds a request
  for the shared 60 s `commandTimeout`. With Redis frozen for 10 s at 50 requests per second, the
  slowest request took 315.75-316.58 ms, against 10044.88-10076.01 ms before (2 and 3 sessions).
  While Redis is frozen, the cache cannot answer, so one URL reached the origin up to 6 times
  ([#789](https://github.com/docs-plus/docs.plus/issues/789)).
- The html stage cuts a page head before its 10,001st `<`, before any decode. The largest real head
  in the 95-page corpus held 345, and all 190 saved results stayed byte-identical. A crafted head
  of 87,381 tags made one parser callback and one object per tag. On the lab bench, a flood of
  hostile pages at 64 in flight got 3180-3534 answers in 15 s, against 962-1050, with p95
  317.3-345.83 ms against 969.59-1182.4 ms. `memory.peak` stayed at 470.1-493.9 MiB; before, it
  reached 503.1-512 MiB. The memory floor of a 1 MiB head did not move. Normal pages lost about
  2 % of throughput (3 sessions each)
  ([#787](https://github.com/docs-plus/docs.plus/issues/787),
  [#793](https://github.com/docs-plus/docs.plus/issues/793)).
- The html stage finds the head end by searching the raw bytes, not a lower-case string copy of
  each chunk. That copy cost 2 to 3 MiB per 1 MiB head. All 190 saved corpus results stayed
  byte-identical. On the lab bench at 16 in flight, a 1 MiB head with few tags got 12219-13391
  answers in 15 s, against 6760-7418, and its `memory.peak` stayed at 400.7-417.3 MiB; before, it
  reached 433.6-512 MiB. The full hostile mix at 64 in flight got 4637-4752 answers, against
  3486-3556, with p95 247.6-261.93 ms against 319.26-326.91 ms (3 sessions each)
  ([#787](https://github.com/docs-plus/docs.plus/issues/787),
  [#793](https://github.com/docs-plus/docs.plus/issues/793)).
- The html stage gives up when a page has sent no response headers after 3 s, redirects
  included. It waited for the 8 s stage timer before, so a hanging host held a cold-work slot
  for 8 s. On the lab bench, beside 20 hanging links per second, 0 of 2000 good links got a
  fallback card, against 1208-1210; beside 40 per second, 941-942 against 1616-1617. Hostile
  pages, the miss flood and images did not change. In production, 7 of 2043 `/api/metadata`
  requests took longer than 2.5 s from start to end, so at most 0.34 % can lose a real preview
  ([#790](https://github.com/docs-plus/docs.plus/issues/790)).
- `POST /api/documents/:documentId/duplicate` (`documentDuplicate.service.ts`) now lets any
  signed-in, non-anonymous user duplicate any readable public, public Read-only, or Open document
  (`ownerId: null`), while keeping `404` fail-closed access on unreadable Private or trashed
  sources and `403` via `requireNonAnonymousUser` for anonymous sessions
  ([#820](https://github.com/docs-plus/docs.plus/issues/820)).
- `GET /api/connected-apps/redirects` caps lookups at 100 unique clients (concurrency 8),
  `GET /api/connected-apps/clients/:clientId/redirects` uses `userRateLimiter` (`mcp-client-redirects`,
  `30 / 60 s`), and `create_document` returns `private` in `structuredContent`
  ([#810](https://github.com/docs-plus/docs.plus/issues/810),
  [#815](https://github.com/docs-plus/docs.plus/issues/815)).
- `documentSearch.service.ts` and `documentDuplicate.service.ts` are extracted out of
  `documents.service.ts` (`1,098 -> 557` lines)
  ([#820](https://github.com/docs-plus/docs.plus/issues/820)).
- `stripSnapshotMetadata` now calls `clearPositionMigrations` to clear all
  `__tiptap_position_migrations:*` roots in place in one transaction. State vectors stay
  byte-equal, and the `Y.Doc` is never rebuilt. On the deterministic `12,551,504 B` seed
  (`scripts/lib/seed12mb.ts`), stripped head size drops to `297,365 B` (`97 %` less) with
  identical ProseMirror JSON. Added `scripts/backfill-clear-migration-maps.ts`, which runs in
  dry-run mode by default. With `--apply`, it skips live rooms via Redis `PUBSUB NUMSUB`, takes
  the `lockDocumentStore` advisory lock, and checks ProseMirror JSON. It saves per-row
  `_backfill_738_backup` undo rows for `--restore <rowId>`. Production pass 1 cleared `125` heads
  (`15,568,003 B` to `4,183,427 B`, `73 %` less, `5` active rooms skipped, `0` refused). After
  7 days in production (`2026-11-27` to `2026-12-04`, Read 1 = Read 2), total stored heads fell
  from `41,337,505 B` (`1,085` heads) to `17,904,331 B` (`1,118` heads, `56 %` less; `0` marked
  heads left), room load `p50` fell from `0.0714 s` to `0.0119 s` (`83 %` less time), `p95` fell
  from `1.9614 s` to `0.0856 s` (`95 %` less time), and WS stall-hours `> 1 s` fell from `57`
  (`3` SLO alerts) to `5` (`91 %` fewer; `0` in the last 6 days, `0` alerts)
  ([#738](https://github.com/docs-plus/docs.plus/issues/738)).
- Raised the `realtime-ws-loaded-bytes` Grafana warning threshold from `30e6 B` to `50e6 B` in
  `rules-realtime.yml`. Production Prometheus reads over 7 and 14 days showed steady resident RSS
  growing at `5.05x` median (`10.75x` p95, `14.25x` load-spike tail). That stays below the `23.1x`
  cold load peak, and the 14-day backtest recorded `0` fires
  ([#842](https://github.com/docs-plus/docs.plus/issues/842)).

- Upgraded workspace catalog `@tiptap/*` server dependencies (`@tiptap/core`, `@tiptap/pm`,
  `@tiptap/markdown`, `@tiptap/starter-kit`, etc.) from `3.32.2` to `3.33.1`
  ([#701](https://github.com/docs-plus/docs.plus/issues/701)).

### Fixed

- Fixed MCP read media markers (`[image: <alt>]`, `[upload in progress]`, `[file]`), closed the
  Private-document existence oracle on access errors, added clearer Open-document refusals, updated
  `move_block` (`destructiveHint: false`), registered `outputSchema` on all 7 write tools, made
  `Bearer` parsing case-insensitive, exposed MCP CORS headers, added startup validation for
  `MCP_AUTH_ISSUER` / `PUBLIC_RESTAPI_URL`, and fixed `replace_text`, `append_to_document`,
  `rewrite_section`, and heading-guard bugs in `applyContentToDoc.ts` and `sections.ts`
  ([#813](https://github.com/docs-plus/docs.plus/issues/813),
  [#814](https://github.com/docs-plus/docs.plus/issues/814)).
- `createDocumentWithContent` now selects `PUBLIC_METADATA_SELECT` (`lib/documentMetadataSelect.ts`),
  fixing `BigInt` JSON serialization on `POST /api/documents` and preventing internal columns from
  leaking into API responses ([#855](https://github.com/docs-plus/docs.plus/issues/855)).

### Security

- The oEmbed stage reads its answer through `readApiJson`, capped at 64 KiB. It read a body of any
  size before ([#786](https://github.com/docs-plus/docs.plus/issues/786)).
- Hardened `/api/mcp` HTTP transport: rejects JSON-RPC batch arrays (`400 -32600`), disables
  `subscriptions/listen` (`maxSubscriptions: 0`, `404 -32601`), rejects non-JSON `POST` (`415`) and
  invalid JSON (`400 -32700`), and enforces `mcpRateLimit` + per-caller budgets (`mcp-req` 300/min,
  `mcp-sub` 60/min)
  ([#811](https://github.com/docs-plus/docs.plus/issues/811)).
- Added O(n) single-pass fence-aware Markdown nesting scanner (`MAX_MARKDOWN_NESTING = 32` +
  `RangeError` fallback -> `MarkdownTooDeepError` / `413 TOO_DEEP`), iterative AST walks in
  `wrapStrayInlineNodes`, `promoteImportedMedia`, and `hasMedia`, and pre-hop `exceedsTreeCaps`
  checks in `parseFragment` ([#812](https://github.com/docs-plus/docs.plus/issues/812)).
- `roomRegistry.ts` (`httpOrigin.ts`) validates peer origins against `HOCUSPOCUS_INTERNAL_URL` DNS
  multi-A or `HOCUSPOCUS_INTERNAL_PEERS`, decoding WHATWG IPv4-mapped IPv6 addresses to block
  loopback, link-local (`169.254.169.254`), and multicast peer SSRF
  ([#816](https://github.com/docs-plus/docs.plus/issues/816)).

### Internal

- `scripts/bench-link-tolerance/` measures how much load the link-metadata routes take, against a
  fake origin on loopback, with no traffic off the machine. At the production limits (one replica,
  1 CPU, 512M), on one laptop, before #786 the image relay ran out of memory first. REST held
  50/s of 2 MiB images from a 2.5 s origin, and was OOM-killed at 100/s or 200/s. The module
  `BENCHMARK.md` holds the numbers ([#793](https://github.com/docs-plus/docs.plus/issues/793),
  [#788](https://github.com/docs-plus/docs.plus/issues/788)).

## [2.3.7] — 2026-11-30

### Highlights

- **Faster MCP edits and zero duplicate version rows.** Dropping the 1 s `storeDelay` after direct
  stores cut MCP edits on a 3.6 MB pad from 2,273.5 ms to 274.5 ms held (87 % less time) and
  3,470.9 ms to 1,554.4 ms cold (55 % less time, one laptop, n = 5, `804fc4aa0` confound)
  ([#726](https://github.com/docs-plus/docs.plus/issues/726)). Unchanged saves now keep the head
  row and merge contributors: duplicate byte-equal adjacent versions in production fell from 5 of
  414 (1.20 %) to 0 of 624 (0 % over 7 days, 7 live skips), and local orphan claim-check data fell
  from 298 MB to none ([#704](https://github.com/docs-plus/docs.plus/issues/704)).
- **Bounded Word import and export memory.** Word export clamps `colspan`/`rowspan` at 64, cutting
  a crafted table cell from 577.6 MB to 10.6 MB (98 % less memory, one laptop, n = 5), and Word
  import warns on accepted tracked changes ([#677](https://github.com/docs-plus/docs.plus/issues/677)).
  Word import caps unpacked XML parts at 2.5 MiB / 14,500 tags and 128 images, cutting worst
  admitted import memory from 841.9 MiB to 219.0 MiB (73 % less, one laptop, n = 5)
  ([#577](https://github.com/docs-plus/docs.plus/issues/577)).

### Migration

1. **Traefik `v3.7.18`:** Pull `traefik:v3.7.18` before deploying, remove `dynamic/redirects.yml`
   beside `dynamic/tiny.yml`, and roll back the image tag and `scripts/traefik/traefik.yml`
   together because `v3.6` refuses `aliasHeadersStrategy`
   ([#746](https://github.com/docs-plus/docs.plus/issues/746)).
2. **MCP router host:** `docker-compose.prod.yml` adds a seventh `Host(` rule (`rest-api-mcp` for
   `/api/mcp`). Update its `Host` when using the bundled Traefik
   ([#726](https://github.com/docs-plus/docs.plus/issues/726)).
3. **Observability deploy order:** Deploy `back` before `observability` so `worker-job-failures`
   (`> 0`, `for: 0s`) does not page on retries counted as `failed` by older workers
   ([#726](https://github.com/docs-plus/docs.plus/issues/726)).

### Added

- New metrics ([#750](https://github.com/docs-plus/docs.plus/issues/750)):
  - `document_head_bytes` observes each stored version row, after merge and strip.
  - `store_job_phase_seconds{phase, size_class}` times the store-job phases `state_fetch`,
    `head_read`, `merge_strip`, `insert`, `commit` and `card`.
  - `ws_loaded_state_bytes` and `ws_loaded_state_max_bytes` gauge the loaded room bytes on each
    WebSocket replica. The new alert rule `realtime-ws-loaded-bytes` fires above 30e6 B for 5 min.
- The worker logs one `warn` line, "Document head size warning", for a head above 4 MiB (`large`).
  It also logs one for a head of 1 MiB or more that grew by 25 % or more (`growth`).
- `store_job_wait_seconds` times how long a store job waits before its first start. Retries and
  stall reruns are left out ([#737](https://github.com/docs-plus/docs.plus/issues/737)).
- Two alert rules ([#737](https://github.com/docs-plus/docs.plus/issues/737)): `incident-oom-kill`
  fires on any kernel OOM kill in 10 min, and `incident-rss-peak` warns when a process passes 80 %
  of its memory limit in 5 min.
- `ws_sync_message_bytes` observes each inbound sync payload. `ws_sync_window_bytes` observes the
  peak 60 s sliding sum of one connection, once a minute and once at the close. Both are seeded
  at 0. On one laptop, a sync message took 4,439.5 ns against 4,319.5 ns without the extension
  (median, n = 8, 2 % more time; overlapping ranges)
  ([#659](https://github.com/docs-plus/docs.plus/issues/659)).
- `document_store_outcome_total{outcome}` counts `inserted`, `unchanged`, `coalesced`, and
  `head-moved` ([#703](https://github.com/docs-plus/docs.plus/issues/703)).
- `ws_redis_subscriber_reconnects_total` counts each Redis subscriber reconnect after the first
  connect ([#758](https://github.com/docs-plus/docs.plus/issues/758)).
- `push_subscriptions_deactivated_total{reason}` counts expired push subscriptions turned off by
  the worker ([#607](https://github.com/docs-plus/docs.plus/issues/607)).
- When the 10 s drain bound fires, rest-api logs one `warn` line, "REST server did not drain in
  time — continuing shutdown", with `pendingRequests` and `pendingWebSockets`. The WebSocket bound
  line gains `documentsLoaded` ([#760](https://github.com/docs-plus/docs.plus/issues/760)).

### Changed

- A content write on a direct connection, such as an MCP edit, no longer sleeps 1 s after each
  of its two saves. The `@hocuspocus/extension-redis` 3.4.4 patch gains a `storeDelay` option
  set to `0` in `hocuspocus.config.ts` while keeping the 1 s `beforeUnloadDocument` grace. On one
  laptop (n = 5, 3.6 MB pad, `804fc4aa0` confound), MCP edits fell from 2,273.5 ms to 274.5 ms
  held (87 % less time) and 3,470.9 ms to 1,554.4 ms cold (55 % less time)
  ([#726](https://github.com/docs-plus/docs.plus/issues/726)).
- `jobs_total{queue="store-documents"}` counts `status="failed"` only for a job's last attempt,
  the one that dead-letters. Earlier attempts count `status="retried"`, seeded at 0.
  `worker-job-failures` now fires on one failed job (`> 0`, `for: 0s`)
  ([#726](https://github.com/docs-plus/docs.plus/issues/726)).
- `/api/mcp` has its own Traefik router and service, `rest-api-mcp`, with its own `rate-limit-api`
  bucket and App Performance "MCP Edge Latency p50 / p95 / p99 (Traefik)" panel
  ([#726](https://github.com/docs-plus/docs.plus/issues/726)).
- A save that adds nothing no longer mints a version row
  ([#704](https://github.com/docs-plus/docs.plus/issues/704)). An unnamed `websocket` save whose
  merged bytes equal the head's bytes keeps the head row, merges `contributors`, skips summaries,
  previews and fan-out, and counts `document_store_outcome_total{outcome="unchanged"}`. Every
  head + 1 writer takes a per-document advisory lock (`lock_wait` phase). Duplicate job IDs no
  longer leave orphan Redis claim-check keys. Roll back the skip with `DOC_STORE_SKIP_UNCHANGED=0`.
- The MCP diagram check keeps Pele's line number in its error message (`pele` `1.8.0` to `1.13.0`)
  ([#805](https://github.com/docs-plus/docs.plus/issues/805)).
- Each worker replica runs one store job at a time (`WORKER_STORE_CONCURRENCY`, default `1`), and
  worker memory rises from 1G to 2G. Locally (n = 5, 4 large saves), peak worker RSS fell from
  1,255.6 MiB to 882.8 MiB (29 % less) ([#737](https://github.com/docs-plus/docs.plus/issues/737)).
- `document_load_duration_seconds` and `document_persist_duration_seconds` carry `size_class`
  (`lt1m`, `1to4m`, `4to16m`, `ge16m`), and `job_duration_seconds` adds 20, 30, 60 and 120 s
  buckets ([#750](https://github.com/docs-plus/docs.plus/issues/750)).
- `metricsExtension` runs at priority 1001 above the Redis extension
  ([#726](https://github.com/docs-plus/docs.plus/issues/726)).
- `document:saved`, `readOnly`, `private` and `deleted` frames go only to each replica's own
  connections (`sendToLocalConnections` in `src/lib/accessRealtime.ts`), cutting client save
  confirmations from 2 to 1 per save at 2 replicas (50 % fewer)
  ([#758](https://github.com/docs-plus/docs.plus/issues/758)).

### Fixed

- When a client disconnects while streaming a media upload (`POST /api/plugins/hypermultimedia/:documentId`),
  the route now logs at `info` and returns `499 CLIENT_CLOSED_REQUEST` instead of `500` with a
  GlitchTip error event. Both multipart `formData()` reads and chunked `bodyLimit` reads handle the
  abort, while upstream storage aborts still return `500` and capture
  ([#803](https://github.com/docs-plus/docs.plus/issues/803)).
- Word import reports `tracked-changes-accepted` first when a `.docx` has tracked changes (17 of
  17 corpus files warned, 0 of 130 clean false warnings), and Word export clamps extreme table
  `colspan`/`rowspan` values (`MAX_TABLE_SPAN = 64`), cutting crafted cell export RSS from
  577.6 MB to 10.6 MB (98 % less, one laptop, n = 5)
  ([#677](https://github.com/docs-plus/docs.plus/issues/677)).

### Security

- The import route parses one import at a time per process (`src/lib/largeDecodeGate.ts`; `503
IMPORT_BUSY` with `Retry-After: 10`), caps unpacked Word XML parts at 2.5 MiB sum and 14,500
  tags (`WORD_PART_TOO_LARGE`, `WORD_TOO_MANY_TAGS`), caps pictures at 128 (`413 TOO_MANY_IMAGES`),
  and rejects zip files whose EOCD counts disagree (`422`). Worst admitted file memory fell from
  841.9 MiB to 219.0 MiB (73 % less, one laptop, n = 5), and 3 concurrent imports held `/health`
  for at most 978 ms vs 1,678 ms (41 % less time)
  ([#577](https://github.com/docs-plus/docs.plus/issues/577)).

### Removed

- The `docker/config-templates/env.staging` template is removed, with the stage notes in ENV.md
  and CLAUDE.md ([#725](https://github.com/docs-plus/docs.plus/issues/725)).

### Documentation

- `README.md` names `bun check --no-script` as the type check
  ([#794](https://github.com/docs-plus/docs.plus/issues/794)).

### Internal

- `scripts/bench-content-write.ts`, `scripts/bench-mcp-session.ts`, and `scripts/e2e-store-pipeline.ts`
  support mixed mode, 5-attempt failure checks, and public `/api/mcp` benchmarking
  ([#726](https://github.com/docs-plus/docs.plus/issues/726)).
- `seedRestAlertSeries` seeds the `GET /health/database` 503 series at 0
  ([#710](https://github.com/docs-plus/docs.plus/issues/710)).
- `bunfig.toml` drops keys that never applied and default test coverage (`bun test` 16.93 s to
  16.21 s, 4 % less time; no stray `~` folder)
  ([#657](https://github.com/docs-plus/docs.plus/issues/657)).
- `scripts/bench-import.ts docx` benches import RSS and image caps
  ([#577](https://github.com/docs-plus/docs.plus/issues/577)).
- `scripts/redis-sync-probe.ts` gains `--mode saved`, `--mode rows`, and `--fixture-seed 726`
  ([#703](https://github.com/docs-plus/docs.plus/issues/703),
  [#758](https://github.com/docs-plus/docs.plus/issues/758)).
- The e2e harness picks ports from 20000-31999 to prevent `EADDRINUSE` flakes
  ([#730](https://github.com/docs-plus/docs.plus/issues/730)).
- `typecheck` runs `bun check --no-script`, not `tsc --noEmit`
  ([#794](https://github.com/docs-plus/docs.plus/issues/794)).

## [2.3.6] — 2026-11-16

### Migration

Push one Supabase migration with this deploy. The full record is in
[`packages/supabase/CHANGELOG.md`](../../packages/supabase/CHANGELOG.md).

1. `20261112120000` revokes EXECUTE on `get_channel_notif_state`,
   `get_unread_notifications_paginated` and `get_workspace_notifications` from `public` and
   `anon`, and grants it to `authenticated`. It fails unless `anon` has lost it and
   `authenticated` holds it. A `service_role` that held them only through `PUBLIC` may lose them
   too ([#755](https://github.com/docs-plus/docs.plus/issues/755)).

## [2.3.0] — 2026-11-09

### Highlights

- **Prisma 7 reads big documents faster and with less memory ([#198](https://github.com/docs-plus/docs.plus/issues/198)).**
  On one Apple M5 Max laptop with Bun 1.4.4, a read of a 5.36 MB document fell from 165 ms to
  2.9 ms. A `history.watch` read of it fell from 163 ms to 2.5 ms. Under a 1 GiB limit,
  reading two 5 MB versions peaked at 206 MiB, down from 994 MiB. Each is the median of 7 runs.
  We also ran three or ten digests of a 5 MB document at once, in a 1 GiB container. Before,
  all 5 runs ran out of memory, and now none do
  ([#597](https://github.com/docs-plus/docs.plus/issues/597)).
- **One crafted web page can no longer stall link previews ([#242](https://github.com/docs-plus/docs.plus/issues/242)).**
  The old parser took 28 s on one crafted page. On the same laptop, the shipped parser takes
  about 30 ms on the worst crafted input we tried, up to 1 MiB.
- **Fast typing costs less Redis traffic ([#595](https://github.com/docs-plus/docs.plus/issues/595)).**
  With two collaboration replicas, one keystroke in a heavily edited 5.36 MB document cost
  281 KB. On the same laptop, at one key per 50 ms, it now costs about 70 KB.
- **A slow Supabase read no longer sends a pad render to `/500` ([#596](https://github.com/docs-plus/docs.plus/issues/596)).**
  The owner-profile read and the Auth read each get a 2 s deadline, not the shared 10 s
  Supabase bound. A late profile read renders the pad without the owner's profile.

### Breaking

- Pull `traefik:v3.6` at 3.6.18 or later before the deploy, or Traefik does not start. See
  Migration.
- Set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`. Without them, the production worker `/health`
  reports `unhealthy` ([#608](https://github.com/docs-plus/docs.plus/issues/608)).
- `get_document_member_previews`, `get_document_members` and
  `admin_get_document_member_counts` take new parameter names
  ([#574](https://github.com/docs-plus/docs.plus/issues/574)). See Migration item 1.
- `POST /api/email/send-digest` is removed, so it answers `404`
  ([#661](https://github.com/docs-plus/docs.plus/issues/661)). See Removed.

### Migration

Push six Supabase migrations with this deploy, in this order. The full record of each migration
is in [`packages/supabase/CHANGELOG.md`](../../packages/supabase/CHANGELOG.md).

1. `20261023120000` drops and re-creates `get_document_member_previews`,
   `get_document_members` and `admin_get_document_member_counts` with new parameter names
   (`p_document_ids`, `p_document_id`) and a `document_id` result column. An old client
   gets an error until both sides land ([#574](https://github.com/docs-plus/docs.plus/issues/574)).
2. `20261024120000` blocks profile, preference and push writes after an account erase
   ([#579](https://github.com/docs-plus/docs.plus/issues/579)).
3. `20261025120000` drops `get_bookmark_count` and `admin_get_user_notification_subs`
   ([#605](https://github.com/docs-plus/docs.plus/issues/605)).
4. `20261025150000` replaces `update_view_duration` and `process_document_views_queue`, so a
   visit that closes before the view queue drains keeps its duration
   ([#603](https://github.com/docs-plus/docs.plus/issues/603)).
5. `20261031120000` replaces `process_email_queue`, so the immediate email payload carries
   `workspace_id` (the document id) and `message_id`
   ([#647](https://github.com/docs-plus/docs.plus/issues/647)). The server still sends a correct
   link for a row queued before it.
6. `20261031130000` replaces `compile_digest_emails`, so each digest notification carries its
   `queue_id`. A message queued before it keeps the shared list until it drains
   ([#648](https://github.com/docs-plus/docs.plus/issues/648)).

Run `packages/supabase/scripts/check-grants.sql` once, after all six.

Push `20261103120000` ([#661](https://github.com/docs-plus/docs.plus/issues/661)) only after this
backend is live. It drops `document_slug` from the immediate email payload, which an older server
still reads.

Push `20261026120000` ([#570](https://github.com/docs-plus/docs.plus/issues/570)) with the
other migrations. It closes default privileges in `pgmq` and `storage`, and existing grants do
not change. Then run `check-grants.sql` again and expect 0 rows.

The Supabase Auth mail templates moved to `packages/supabase/templates/`. After the frontend
deploy, paste `magic-link.html` into **Magic Link** and `confirm-signup.html` into **Confirm
signup**. Paste them after the deploy, not before: the new links need the new frontend.

The bundled `scripts/traefik/traefik.yml` now drops query strings from the access log. That key
needs Traefik v3.6.18 or later, and older builds refuse it and do not start. Before you deploy
this release, run `docker pull traefik:v3.6` on the production host. Check that
`docker run --rm traefik:v3.6 version` prints 3.6.18 or later. The repository deploy copies
`traefik.yml` into the live config folder, so any Traefik restart after it reads the new key. A
3.6.17 or older image then does not start. A self-hosted install copies the file in
[upgrade item 5](../../docs/self-hosting/install.md#upgrade-to-a-new-release).

Before you deploy this release, check that `.env.production` holds both `VAPID_PUBLIC_KEY` and
`VAPID_PRIVATE_KEY`. Without them, the worker healthcheck fails. The repository deploy workflow
then rolls back. That workflow also stops when `VAPID_PUBLIC_KEY` and
`NEXT_PUBLIC_VAPID_PUBLIC_KEY` differ ([#609](https://github.com/docs-plus/docs.plus/issues/609)).

This release adds five environment values. All five are optional, and an empty value keeps the
default. [ENV.md](./ENV.md) gives the full rules.

| Variable                                        | Default                                                  | What it does                                                                                                                              |
| ----------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [`APP_HOSTS`](./ENV.md#core-application)        | The `APP_URL` host and its `www.` form                   | The hosts that serve pads. Each entry must be a bare host name, such as `docs.plus`. A scheme, a port or a path stops the server at boot. |
| [`SOCIAL_CARD_KINDS`](./ENV.md#social-card)     | Empty, so every card kind is off                         | The social card kinds to turn on. Set the same value on `rest-api` and `hocuspocus-worker`. An unknown name stops the server at boot.     |
| [`LINK_ICON_MAX_BYTES`](./ENV.md#link-metadata) | `32768`                                                  | Byte cap for one favicon. Write a plain byte count.                                                                                       |
| [`GITHUB_TOKEN`](./ENV.md#link-metadata)        | Unset: 60 GitHub calls an hour per server address        | GitHub repository facts in link previews. Use public-repository read access only, with an expiry of 366 days or less.                     |
| [`STACKEXCHANGE_KEY`](./ENV.md#link-metadata)   | Unset: 300 Stack Exchange calls a day per server address | Stack Overflow facts in link previews. It is a key, not a secret.                                                                         |

The deploy's `migrate` step applies two Prisma migrations for the social card. `20261101120000`
adds `DocumentMetadata.cardData`, and `20261101130000` adds `Documents.changeSummary`. Each adds
one nullable `jsonb` column. Every card kind ships off, so readers see no change until
`SOCIAL_CARD_KINDS` is set. Before you turn the `document` kind on, run
`scripts/backfill-card-data.ts` once: a dry run first, then `--apply`. Run it in a one-off
container, never in `rest-api` or the worker. Without it, a pad that nobody saved since the
upgrade shows only its title on its card.

### Added

- DOCX import has a new warning code, `tracked-changes-accepted`. A file with tracked
  changes imports with every change accepted, and the import says so
  ([#662](https://github.com/docs-plus/docs.plus/issues/662)).
- `GET /api/metadata/archive?url=` asks the Wayback Machine for the closest copy of a page. It
  answers only `https://web.archive.org/web/` snapshots, never saves a page, and never sends a
  docs.plus pad link. A hit is cached 1 h and no copy 10 min; an archive that does not answer is
  never cached. It shares the link-metadata rate budget
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- **A social preview card for every pad link ([#663](https://github.com/docs-plus/docs.plus/issues/663)).**
  - `GET /api/documents/:documentId/card.png` draws a 1200 × 630 PNG from stored values only,
    never from URL text. The kinds are `document`, `heading`, `chat`, `message`, `version` and
    `filter`.
  - Each kind ships off. `SOCIAL_CARD_KINDS` turns kinds on; set the same value on both REST
    replicas and on the worker. An unknown name fails the boot.
  - The slug read takes `card=1` and then returns `card: { query, title, description, alt, path }`.
    Next sends it only on a full page load. `description` is the card's `og:description`
    sentence. It leaves out every number the card hides, and null keeps the page's own.
  - A Private, deleted, ownerless or missing pad gets one identical `404`. A kind that is off, a
    full render queue, a failed chat read or a render error answers `302` to the Fallback card.
    A Heading card reads its room's chat count through the same anon chat read. When that read
    fails, the Heading card still draws, without its chat chip.
  - The route has its own rate-limit bucket, at four times `RATE_LIMIT_MAX` per 15 minutes.
    `GET /api/metadata/image` reads a docs.plus pad's card in process, so a hovercard never
    spends that bucket.
  - The card draws no people: no message text, no author, no name and no face. Message,
    reaction and reply counts are bucketed 1 to 9, then 10+.
  - The Document card draws the pad's first paragraph and its section names, as
    "A · B · C · +N more". A truncated TOC says "+ more", and "200+ sections" in
    `og:description`.
  - The Document card shows "N people joined" from 3 people. The count is exact to 999. Above
    that it rounds down to one decimal ("1.9k", "12.4k"), so it never overstates.
  - The member read is the card's one service-role read, through
    `admin_get_document_member_counts`. It runs only after eligibility and only while the
    `document` kind is on, and it returns a number only. It waits at most 300 ms, and four
    run at a time. A failed read draws no people row, and that card is cached like any card.
  - The drawn name is the pad name a card draws: the Pad title, with each link shown as
    "[link]". When the Pad title is only links, such as `docs.plus/house-london`, or equals the
    slug, the drawn name and `og:title` take the Title heading instead. The heading must be
    drawable. For a link-only Pad title it must also hold a letter or digit. For a slug-equal
    one it must not be only links or punctuation.
  - The Document card's `og:title` keeps any other Pad title as written, links included, and
    the card draws its cleaned form. Other kinds put the drawn name in their `og:title`, so a
    link there reads "[link]".
  - A Chat card counts every live message, notices included. The count comes from the room's
    message counter, so it is the number the app shows.
  - Inter 4.1 draws the card. Arimo stays registered after it for the glyphs Inter lacks, so
    no title that drew before is refused. `assets/social-card/ATTRIBUTION.md` credits the
    Twemoji pictures (CC BY 4.0) and both fonts (SIL OFL 1.1).
  - Every kind draws on one frame: a background with a soft glow and a faded logo, and no
    text under 30 px. A text title steps from 104 to 88 to 72 px, then is cut at a word, with
    "…". The Filter card's title is its chip row.
  - A Chat link whose `m` is not a message id draws the Chat card, as the hovercard does.
  - The card template id is `social-card-3`. A change that moves drawn pixels bumps it, so every
    card URL changes and crawlers fetch the new image.
  - The Fallback card is the homepage card, `og-card-1280x640.png?v=8164407d`, at 1280 × 640.
    `og-card-pad-1200x630.png` is served too, for crawlers that cached it from a pre-release
    deploy.
- **The worker stores what the card draws.** Each save writes `DocumentMetadata.cardData`: the
  first blocks and the TOC. While `SOCIAL_CARD_KINDS` holds `version`, each stored version
  enqueues a job on the new `version-change-summary` queue. That job writes
  `Documents.changeSummary` and costs 99 to 148 ms on a 3.7 MB pair.
- **Card numbers for later tuning.** The App Performance dashboard has a "Social preview card"
  row.
  - `social_card_requests_total{outcome}` splits served cards into `hit`, `render` and
    `not-modified`, and sheds into `chat-shed` and `slot-shed`. `chat-unavailable` is a Chat
    or Message card whose chat read timed out or failed.
  - `social_card_render_seconds{kind}` times each render.
  - `social_card_chat_read_seconds` times each chat round trip.
  - `social_card_member_reads_total{outcome}` counts member reads as `ok`, `memo`, `joined`,
    `timeout`, `error` or `shed`, and `social_card_member_read_seconds` times them. Both are
    seeded at zero. `social-card-errors` also counts a member read `timeout` or `error`.
  - `social_card_chat_reads_total{outcome}`, `social_card_data_writes_total{outcome}` and
    `change_summary_writes_total{outcome}` count reads and writes.
  - `social-card-errors` reads `social_card_chat_reads_total{outcome=~"timeout|error"}`, not
    `chat-unavailable`, so every chat read failure (Chat, Message and Heading) counts once.
  - Three Grafana rules warn: `social-card-errors` (more than 3 failures in 15 minutes),
    `social-card-shed` (any shed in 1 hour) and `worker-summary-queue-backlog` (jobs waiting for
    15 minutes).

- **The link hovercard gets its own server support
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).**
  - `GET /api/metadata/image?url=<page>` takes a page URL and relays its page image
    (`image.url`), through the SSRF guard. It passes PNG, ICO, GIF, JPEG or WebP, up to 2 MiB.
    SVG never passes, and a miss is an empty `204`.
  - `GET /api/metadata` and the image route share their own rate-limit bucket, at ten times
    `RATE_LIMIT_MAX` per 15 minutes. So hovercards do not spend the global budget.
  - The `metadata request completed` log records why the html stage missed.
  - Link previews carry up to three facts. A job page shows place, work type and posting date,
    from its JobPosting JSON-LD. A GitHub repository shows stars, language and last push, read
    from api.github.com. A Stack Overflow question shows its answer count and whether an answer is
    accepted, read from api.stackexchange.com.
  - The server reads body JSON-LD only on a job page whose head holds no JobPosting at all. That
    read stops at 256 KiB or 1 s.
  - The metadata response gains `kind`, `facts` and `fallback`. The change is additive.
    `fallback: true` marks the fallback card, also on a cache hit.
  - A fallback card says why it has no preview, in `miss`: `blocked` (the page answered 4xx),
    `no-preview` (the page has no title) or `unreachable` (a 5xx, a timeout, a network error or an
    API rate limit). A cache hit returns the same `miss`. Any other card has none.
  - A file link's title is its decoded file name with its extension, so `Q3%20Report.pdf` reads
    `Q3 Report.pdf`. A bad escape keeps the raw name. The `meta:v4` prefix in this release starts
    the cache cold, so no card keeps the raw name.
  - New optional settings: `GITHUB_TOKEN` (public-repository read access only) and
    `STACKEXCHANGE_KEY`. Without them the shared quotas are 60 GitHub calls an hour and 300 Stack
    Exchange calls a day per server address. Give the GitHub token an expiry of 366 days or less.
    The `docs-plus` organization refuses a longer-lived token, so links to its repos lose their
    repository facts.
  - `GET /api/documents/:docName/hovercard` answers the docs.plus link card for every pad link
    kind: pad, heading, heading chat, message, filter, version and History. The query keys are
    `id`, `chatroom`, `msg_id`, `terms`, `mode`, `version` and `history`, and every open reply carries
    `kind`. A Private pad answers `{ locked: true }` to anyone but its owner, and nothing else is
    read. Chat facts are counts and dates only, and a message count includes notices. An unknown
    sub-id answers the pad card, and an unknown or deleted pad answers 404. The reply depends on
    the reader and is never cached (`Cache-Control: private, no-store`).
- **`GET /api/metadata/icon?origin=<origin>` returns a favicon
  ([#515](https://github.com/docs-plus/docs.plus/issues/515)).** The route reduces the origin
  to its registrable domain, then fetches that site's `/favicon.ico` through the SSRF guard and
  checks the bytes. When that file misses,
  it reads the head of `<origin>/`, at most 64 KiB, and fetches one `rel=icon` or
  `apple-touch-icon` href through the same guard. It skips SVG and `data:` URLs. It answers
  with the image or an empty `204`, so Chrome logs no `404` for a link with no icon.
  `LINK_ICON_MAX_BYTES` caps the body, default `32768`. The route has its own rate limit at
  ten times `RATE_LIMIT_MAX`. One risk is accepted: a host that changes its DNS answer
  during the fetch can return private bytes. The leak is limited to sniffed image bytes, up
  to the cap, within 3 s.
- **`push_subscriptions_deactivated_total{reason}` counts the push subscriptions the server
  switches off ([#607](https://github.com/docs-plus/docs.plus/issues/607)).** `gone` is a
  `404` or `410` reply from the push service. `failed-count` is a row that reaches 5 failures,
  the value the cleanup job switches off on. The worker seeds both at 0 at start. The Grafana
  rule `worker-push-deactivations` warns at 3 or more in 1 hour. The FCM outage of 2026-08-09
  switched devices off, and nobody saw it for two months.

### Changed

- When several people edit one document on two collaboration replicas, fast typing costs less
  Redis traffic. On a 5.36 MB edited document, one keystroke cost 281 KB. Now it costs about 70
  KB at one key per 50 ms, and 120 to 127 KB at one key per 100 ms (two sessions). A bun patch on
  `@hocuspocus/extension-redis` 3.4.4 sends the sync request at once, then at most once per
  250 ms, and once more after the last change. Re-apply or drop the patch on any bump of that
  package ([#595](https://github.com/docs-plus/docs.plus/issues/595)).
- **Markdown export writes each media embed as media, not as a link**
  ([#244](https://github.com/docs-plus/docs.plus/issues/244)). `exportMarkdown` keeps the eight
  embeds, and the hypermultimedia kit writes each one as `![youtube](src "caption"){width=800}`.
  The caption and the layout ride along. DOCX and ODT still write a link to the source. Import
  reads the new form back. The image builds the kit from workspace source, so ship back and front
  in one `(build): back front` deploy.
- **Every pad link the server sends goes through `src/lib/padLink.ts`, over the shared
  package `@docs.plus/pad-url`
  ([#648](https://github.com/docs-plus/docs.plus/issues/648)).** Push, email, digest, the content-change notice, the
  new-document mail and MCP use it. MCP `create_document` renames reserved slugs through the
  package's list, the same list the webapp uses.
- **The html stage parses page heads with our own scraper, not metascraper
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).** `infra/headScraper.ts` reads the same head, JSON-LD and title rules in one
  `HTMLRewriter` pass. The benchmark used a snapshot of 95 page heads fetched on 2026-10-27,
  on one Apple M5 Max laptop with Bun 1.4.4. The median page parsed in about one seventh of
  metascraper's time, and pages ranged from 3 to 37 times faster. On 46 pages held out from tuning, no title, description or picture
  was lost. It also reads `name="og:*"` tags and meta names in any case, which metascraper missed.
  MDN, go.dev and Dropbox now get a picture, and 163.com and Ryanair a description. It keeps the page's own quote marks, and it no longer reads author or date from body
  text such as bylines. `src/modules/link-metadata/BENCHMARK.md` holds the numbers and the method.
  Card fields come from the head only, and the read stops at the first `</head` or `<body`. A
  page that leaves out `</head>` therefore sends no body tags to the scraper. A job page also
  reads body JSON-LD, for its facts only. A page whose only title is a body `h1` now gets the fallback card.
- **Link-metadata fetches name docs.plus and read less
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).**
  - Every outbound link-metadata request names docs.plus truthfully. The html stage no longer
    sends the `facebookexternalhit` token.
  - The html stage reads at most 1 MiB of the page head, not 5 MiB of the page.
  - Spotify and SoundCloud links skip oEmbed and use the html stage, so their previews gain a
    description. Reddit oEmbed runs only on comment paths.
  - The cache key drops the URL fragment.
  - The cache key prefix moved. This release ends on `meta:v4` (see Security). Old keys expire
    within 24 h, and no operator step is needed.
- **The worker `/health` reports `unhealthy` in production when push has no VAPID keys
  ([#608](https://github.com/docs-plus/docs.plus/issues/608)).** Before, the status ignored
  `workers.push.vapid_configured`, so a missing or bad key never paged. A dev stack with empty
  keys stays `healthy`. Set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` before you deploy.
- **Concurrent verifies of one Supabase access token share one Auth call
  ([#599](https://github.com/docs-plus/docs.plus/issues/599)).** A reconnect burst no longer
  calls Supabase Auth once per connection.

### Fixed

- A GitHub link to a reserved path, such as `/orgs/x` or `/topics/x`, no longer spends a call
  from the anonymous 60-an-hour budget on a 404.
- **One socket close counts once
  ([#601](https://github.com/docs-plus/docs.plus/issues/601)).** Hocuspocus 3.4.4 runs
  `onDisconnect` twice for one close. The first run now takes the connection's marker, so Last
  left and the view duration are written once for each close.
- **A new picture `keyId` is not a content change
  ([#474](https://github.com/docs-plus/docs.plus/issues/474)).** A Settings replace writes a new
  `keyId` on every picture. Before, the versions diff, the changes route and the digest read such a
  section as removed plus added. Now they ignore `keyId`, as they already ignored `toc-id`.
- A content write (`PATCH /content`, create with content, MCP) now gives a new id to a heading
  whose `toc-id` equals the pad's `documentId`. That id belongs to the pad-wide chat room.
- The admin MCP Usage page no longer fails with a 500 when no OAuth app is registered. With no clients,
  GoTrue answers `{}` instead of an empty list, and the server now reads that as no apps.

- **An immediate chat email opens the pad at the message
  ([#647](https://github.com/docs-plus/docs.plus/issues/647)).** Before, it linked
  `${appUrl}?chatroom=…`, which opens Home. The link is now `/<pad>?chatroom=…&msg_id=…`, with
  the pad slug read by document id when the mail is sent.
- **A digest never links a junk draft pad, and leaves out a pad its reader cannot open
  ([#648](https://github.com/docs-plus/docs.plus/issues/648)).** Digest
  links came from `workspaces.slug`, which holds `lower(documentId)` for documents made after
  2026-08-09, so a link could mint a new empty pad. A trashed pad, a Private pad of someone else,
  or a pad with no metadata row now drops out of the mail, and a failed metadata read defers it.
- **A digest row reads the status of its own mail
  ([#648](https://github.com/docs-plus/docs.plus/issues/648)).** Each mail settles only its own queue rows. A
  left-out document's rows read `skipped`, not `sent`, and a dead-lettered mail reads `failed`
  even when another mail in the same digest was delivered. The admin `sent` count drops to match.
  When a digest fails partway, only rows no queued mail carries read `failed`. A digest that
  defers or skips no longer reads the grouping and size settings from Redis.
- **Three link-metadata answers were wrong
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).**
  - An oEmbed reply with no title is a miss, so the next stage runs. Before, the host name
    became the title and was cached for 24 h.
  - The upstream `Accept-Language` is the primary language subtag only, the same value the cache
    key uses. Before, `en;q=0.1, fa` could cache a Farsi page under the English key.
  - A cached fallback keeps the short fallback `Cache-Control` on a cache hit. Before, a hit got
    the positive header.
- **The admin dashboard counts members on older documents
  ([#574](https://github.com/docs-plus/docs.plus/issues/574)).** `adminStats.service.ts`
  sends the exact `documentId` and maps rows by `document_id`. The old lowercased key
  matched no workspace made before 2026-08-09.
- **A failed view-stats read now fails the stale audit
  ([#578](https://github.com/docs-plus/docs.plus/issues/578)).**
  `GET /api/admin/documents/stale/summary` and `GET /api/admin/documents/stale` answer `500`
  when the read fails or Supabase is not set. `POST /api/admin/documents/stale/bulk-delete`
  answers `500` and purges nothing. Before, a failed read scored every document as never
  viewed.
- **Markdown links land on the hyperlink mark
  ([#335](https://github.com/docs-plus/docs.plus/issues/335)).**
  `POST /api/documents/:documentId/import` with Markdown, and MCP writes, store links on
  the `hyperlink` mark, not `link`.
- **A slow Supabase read no longer sends a pad render to `/500`
  ([#596](https://github.com/docs-plus/docs.plus/issues/596)).** `GET /api/documents/:docName`
  now gives the owner-profile read and the optional Auth read their own 2 s deadlines. A late
  profile read renders the pad with a `null` owner profile. A late Auth read counts as
  `unavailable` and writes no token cache entry. Before, both waited for the shared 10 s
  Supabase bound, which ends at the same time as the webapp abort.
- **A first-edit slug cede no longer logs an error
  ([#593](https://github.com/docs-plus/docs.plus/issues/593)).** The draft anchor now inserts
  with `createMany({ skipDuplicates: true })`. A cede writes no row and logs nothing at level
  50, so it no longer feeds the error-surge alert. The winner still creates the row and can
  still claim the owner.

### Security

- **A table `colspan` is clamped to `MAX_TABLE_SPAN` (64) on every export and on DOCX import
  ([#662](https://github.com/docs-plus/docs.plus/issues/662)).** Before, only ODT export clamped it. One stored huge value could make each later DOCX or
  Markdown export allocate gigabytes and stop the REST process.
- **The favicon route fetches only a link's registrable domain.** An AI agent can be tricked into
  writing a link such as `https://<data>.attacker.example` into a pad. Every reader's pad then
  asks `GET /api/metadata/icon` for that origin. The route reduces the origin to its registrable
  domain, by the ICANN suffix list only (`tldts`), before any DNS lookup. So the full host is never
  looked up or fetched, and the data in it never reaches the attacker. An IP origin stays as it
  is, and a host with no registrable domain is a clean miss. Subdomain sites show their parent
  site's icon: `docs.google.com` shows Google's, and `*.github.io` shows GitHub's.
- **Link card text carries no control or bidi characters.** `capCard` cleans every text field:
  the title, the description, fact text, names, image alt and the oEmbed provider. It turns each
  whitespace run into one space. Then it drops the C0, DEL and C1 controls and the bidi controls
  U+200E, U+200F, U+202A–U+202E and U+2066–U+2069, and collapses whitespace again. ZWNJ and ZWJ
  stay. Before, a page title could use a bidi override to flip how a hovercard read. The cache
  prefix moved to `meta:v4` in this release, so no card cached before the deploy is read again.
- **A pad that turns Private hides its cached link cards.** Before, `GET /api/metadata` kept a
  public pad's scraped title in Redis for up to 24 h after the pad turned Private. A pad URL's
  cache key now carries a per-pad generation, read before the page is fetched. Turning a pad
  Private, moving it to Trash or erasing it sets a new generation, so no old card of that pad is
  read again, and a scrape still in flight writes where nobody reads. The switch is best-effort
  and never fails the write. A page that redirects into a pad is not cached. The cache prefix
  moved to `meta:v4`, so link cards are fetched again once after the deploy.
  - New setting `APP_HOSTS`: the hosts that serve pads. Empty means the `APP_URL` host and its
    `www.` form. Production sets `docs.plus,new.docs.plus,www.new.docs.plus`.
  - Each `APP_HOSTS` entry must be a bare host name. An entry with a scheme, a port or a path,
    such as `https://docs.plus` or `docs.plus:443`, stops the server at boot. Such an entry
    could never match a pad URL, so that pad's cached cards would stay for their full 24 h.
- **One WebSocket message is capped at 16 MiB again ([#651](https://github.com/docs-plus/docs.plus/issues/651)).**
  Bun 1.4.4 obeys the `ws` `maxPayload` option, and its default is 100 MiB. Bun 1.4.3 and
  older refused anything over 16 MiB on their own. The collaboration server now passes
  `maxPayload` as 16 MiB, and a larger message closes the socket with `1009`. Each replica
  logs its cap and its Bun version at start. CI now runs Bun 1.4.4, the version production
  ships ([#650](https://github.com/docs-plus/docs.plus/issues/650)).
- **A crafted page can no longer block the REST server ([#242](https://github.com/docs-plus/docs.plus/issues/242)).** metascraper took 28 s
  on one crafted 262 KB page. On 2026-11-06, the new scraper's slowest crafted input at 1 MiB
  took 29.0 to 33.3 ms across five runs, on the same laptop with Bun 1.4.4.
- **Link-metadata values and logs are bounded
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).**
  - Every stored and returned string has a cap. Title, description and image alt keep 300
    characters, and names keep 128. A URL that is not http(s) or is over 2048 characters is
    dropped, and the page `url` then falls back to the canonical URL. A short field such as
    `lang` is dropped when it is over 64 characters.
  - `oembed.type` is one of `video`, `rich`, `photo` or `link`. Any other provider value becomes
    `rich`. A width or height that is not a positive whole number is dropped.
  - Both metadata log lines keep the link's host, never its path. Before, they also logged the
    path, which can carry a secret from a pasted link.
  - Error reports filter the `url` query value of a metadata request. `url` is on the Sentry
    `urlQueryParams` deny list. The deny is a substring match, so keys such as `redirect_url`
    are filtered too.
  - Outgoing-request breadcrumbs keep only the origin (`originOnlyBreadcrumb`), so an error
    report never holds the path of a page the server fetched.
- **The metadata fallback no longer returns a Google favicon URL
  ([#517](https://github.com/docs-plus/docs.plus/issues/517)).** When `PUBLIC_RESTAPI_URL` is set,
  the fallback's `favicon` is this server's `/api/metadata/icon` URL for the site's origin. When it
  is unset, `favicon` is absent. The field keeps its type; only its value changes.
- **`history.watch` has a per-connection byte budget
  ([#214](https://github.com/docs-plus/docs.plus/issues/214)).** Each connection may receive
  about 20 MB of watch replies per 10 s. A watch past the budget gets `history_failed` with
  reason `rate-limited`, the same reply as the count cap. The budget is provisional, and
  [#602](https://github.com/docs-plus/docs.plus/issues/602) may change it.

### Removed

- `templates/`, the three Supabase Auth mail templates. They moved to
  `packages/supabase/templates/`, because the Supabase CLI accepts no template path outside
  `packages/`. See the [supabase changelog](../../packages/supabase/CHANGELOG.md).
- `metascraper`, its nine plugins, `@metascraper/helpers` and the root `overrides` pin ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
  Their `jsdom`, `re2`, `chrono-node` and `mime@4` copies leave the server tree with them. The
  pin existed because those helpers crashed REST at boot on Bun. `entities` 7.0.1 now decodes
  HTML.
- `POST /api/email/send-digest` ([#661](https://github.com/docs-plus/docs.plus/issues/661)). It
  was a service-role route, and nothing called it. Digests send only through the pgmq queue.
  `DigestDocument.workspace_id` is now required.

### Internal

- A save no longer rewrites an unchanged grid preview, and the version insert returns only the
  version number ([#598](https://github.com/docs-plus/docs.plus/issues/598)). Before, each save
  rewrote the `DocumentMetadata` row and sent the whole snapshot back inside the row lock.

- `@sentry/bun` is `11.10.0`. The init uses the same `dataCollection` baseline as the webapp.
- Prisma is `7.10.1` ([#198](https://github.com/docs-plus/docs.plus/issues/198)). `prisma.config.ts` holds the schema path and the database URL. The client generates into `src/generated/prisma`, which is gitignored.
- The root overrides pin `prosemirror-model` `1.25.12`, `prosemirror-transform` `1.12.2`, and `prosemirror-view` `1.42.6`.
- `prosemirror-changeset` stays `2.4.1`. `@tiptap/pm` 3.32.2 asks for `^2.4.4`. Later versions halve `MAX_DIFF_SIZE`.
- Link metadata: `domain/routes.ts` holds the route paths, and `domain/relay.ts` holds the image fetch and the byte sniff. `domain/icon.ts` keeps the icon steps.
- Concurrent filter hovercards on one pad share one head read and one decode. Each hover used
  to read and decode up to 1 MiB on its own. Nothing is kept after the read settles.
- The OpenAPI `MetadataResponse.facts` limits come from link-metadata's own `FACTS_MAX` and
  `FACT_MAX`, not copied numbers.
- The link bench times headScraper only. `BENCHMARK.md` keeps the 2026-10-27 metascraper numbers as a frozen record.

## [2.2.0] — 2026-10-22

The webapp and hocuspocus share `2.2.0`. Admin stays `1.0.0`. This package is private and is not published to npm.

This minor release is a SemVer exception. Its Breaking items touch only self-hoster config and API callers, while the `2.x` pad product line is unchanged ([RELEASE_POLICY.md Status](../../RELEASE_POLICY.md#status)).

### Highlights

- **More AI apps sign in to the MCP connector ([#550](https://github.com/docs-plus/docs.plus/issues/550), [#551](https://github.com/docs-plus/docs.plus/issues/551)).**
  The protected-resource metadata also answers at the RFC 9728 root URLs, so
  `claude mcp login` can sign in. A verified `/api/mcp` call spends a
  per-person budget, not the per-address limit.
- **AI apps can write Mermaid diagrams ([#522](https://github.com/docs-plus/docs.plus/issues/522)).**
  The server parses each diagram with Pele before the write. It refuses a
  diagram that the pad cannot draw, and nothing is written.
- **Redis requires a password ([#438](https://github.com/docs-plus/docs.plus/issues/438)).**
  Set `REDIS_PASSWORD` before you deploy.
- **A Private document's media loads only for its owner ([#439](https://github.com/docs-plus/docs.plus/issues/439)).**
  Set `MEDIA_COOKIE_SECRET` before you deploy.
- **Supabase grants are closed in one pass.** Helper functions, self-gated
  RPCs, trigger functions, anon tables and new partitions lose their open
  grants. New tables, sequences and functions start closed
  ([#469](https://github.com/docs-plus/docs.plus/issues/469),
  [#470](https://github.com/docs-plus/docs.plus/issues/470),
  [#318](https://github.com/docs-plus/docs.plus/issues/318),
  [#315](https://github.com/docs-plus/docs.plus/issues/315),
  [#316](https://github.com/docs-plus/docs.plus/issues/316)).
- **An admin can soft-delete one account on the owner's request ([#471](https://github.com/docs-plus/docs.plus/issues/471)).**

### Breaking

- **Redis needs `REDIS_PASSWORD` ([#438](https://github.com/docs-plus/docs.plus/issues/438)).**
  `docker-compose.prod.yml` reads it with `:?`, so `docker compose up` stops
  when it is empty. The prod, stage and observability deploy workflows refuse
  to deploy without it.
- **Private media needs `MEDIA_COOKIE_SECRET` ([#439](https://github.com/docs-plus/docs.plus/issues/439)).**
  When it is unset, Private media answers `404`, even to the owner. The prod
  and stage deploy workflows refuse to deploy without it.
- **The bundled Traefik needs one more `Host` line ([#550](https://github.com/docs-plus/docs.plus/issues/550)).**
  The new `rest-api-wellknown` router in `docker-compose.prod.yml` names
  `prodback.docs.plus`. Set it to your API host. With your own proxy, route
  `/.well-known/oauth-protected-resource` to `rest-api`.
- **New objects start closed ([#316](https://github.com/docs-plus/docs.plus/issues/316)).**
  A new table, sequence or function in `public` gives `anon` nothing. A new
  function in any schema gets no `PUBLIC` execute. A custom migration must
  grant its own objects in the same file.
- **Open grants are revoked ([#469](https://github.com/docs-plus/docs.plus/issues/469), [#470](https://github.com/docs-plus/docs.plus/issues/470), [#318](https://github.com/docs-plus/docs.plus/issues/318)).**
  A caller that uses the anon key or PostgREST directly may lose access to an
  `internal` helper, a table or an RPC. See Security.
- **Five functions, a table and an extension are dropped ([#319](https://github.com/docs-plus/docs.plus/issues/319), [#320](https://github.com/docs-plus/docs.plus/issues/320), [#321](https://github.com/docs-plus/docs.plus/issues/321)).**
  `create_direct_message_channel`, four `public` functions, the `PushSentLog`
  table and the `pg_net` extension are gone. See Removed.
- **The MCP read tools return text only ([#456](https://github.com/docs-plus/docs.plus/issues/456), [#457](https://github.com/docs-plus/docs.plus/issues/457)).**
  `find_documents`, `get_outline`, `read_document`, `list_chat_rooms` and
  `read_chat_thread` return one framed text block and no `structuredContent`.
  A client that read their `structuredContent` must read the text block. The
  write tools and `create_document` keep theirs.
- **`/mcp` is a reserved slug ([#458](https://github.com/docs-plus/docs.plus/issues/458)).**
  The webapp serves a page at `/mcp`. Production had no document with that
  slug, checked on 2026-10-21.

### Migration

Follow these steps in order to upgrade from `2.1.0`. Each step names the
installs it is for. A **scripts install** was built from
`packages/supabase/scripts/`, as
[install step 2](../../docs/self-hosting/install.md#2-prepare-supabase) says.
It has no migration history. A **migration-history install** applies Supabase
migrations with `supabase db push`, as docs.plus production does.

1. **Back up** (every install). See
   [Back up your data](../../docs/self-hosting/README.md#back-up-your-data).
   Migrations only go forward.
2. **Set `REDIS_PASSWORD`** (every install). Use 32 characters or more, for
   example `openssl rand -hex 32`. Put it in `.env.production`. If you run the
   observability stack, put the same value in `.env.observability`. Compose
   reads it with `:?`, so the stack does not start without it. The prod, stage
   and observability workflows refuse to deploy without it.
3. **Set `MEDIA_COOKIE_SECRET`** (every install). Use 32 characters or more,
   in `.env.production`. The prod and stage workflows refuse to deploy without
   it. When it is unset, Private media answers `404`, even to the owner.
4. **Route the well-known path** (every install). With the bundled Traefik,
   edit the `Host` in the new `rest-api-wellknown` rule in
   `docker-compose.prod.yml`, as
   [install step 4](../../docs/self-hosting/install.md#4-point-your-domains-at-the-server)
   says. With your own proxy, route `/.well-known/oauth-protected-resource` to
   `rest-api`.
5. **Grant the exporter login `pg_read_all_stats`** (installs on DigitalOcean
   managed PostgreSQL that run `postgres-exporter`). `doadmin` cannot grant
   `pg_monitor` there
   ([#443](https://github.com/docs-plus/docs.plus/issues/443)). Use
   `sslmode=require` in `POSTGRES_EXPORTER_DSN`. See Security.
6. **Run `packages/supabase/scripts/check-grants.sql` as a baseline** (every
   install). Run it read-only: in the Supabase SQL editor, or with `psql` and
   `PGOPTIONS='-c default_transaction_read_only=on'`. Rows are expected
   before the migrations. Keep them to compare.
7. **Apply the 14 Supabase migrations** (every install). Apply them in
   timestamp order, before the new server starts. No migration is held.
   - Scripts install: apply each file by hand in the Supabase SQL editor, as
     [install](../../docs/self-hosting/install.md#upgrade-to-a-new-release)
     upgrade item 6 says. Do not run `supabase db push`.
   - Migration-history install: run one `supabase db push`.
8. **Run `check-grants.sql` again** (every install). Expect 0 rows. Any row
   blocks the next push until it is fixed or ruled.
9. **Deploy the new apps first** (every install). Build the images and run the
   database migration, as install upgrade items 8 and 9 say. This release adds
   no Prisma migration. Then restart the apps, as item 10 says. The new apps
   send `REDIS_PASSWORD`, and a Redis with no password still accepts it, so
   nothing breaks yet. This also recreates `rest-api`, which carries the new
   router.
10. **Then recreate Redis, so it requires the password** (every install). Item
    10 uses `--no-deps`, so it never recreates Redis on its own. At the
    repository root:

    ```bash
    docker compose -f docker-compose.prod.yml --env-file .env.production up -d redis
    ```

    Do this only after every app runs the new image. An old app sends no
    password, and gets `NOAUTH` once Redis requires one. If you run the
    observability stack, redeploy it next, so `redis-exporter` reads its copy
    of the password.

**The 14 new Supabase migrations**, in timestamp order:

| Migration                                                     | Issue                                                                |
| ------------------------------------------------------------- | -------------------------------------------------------------------- |
| `20261014120000_presence_stamp_online_only`                   | [#489](https://github.com/docs-plus/docs.plus/issues/489)            |
| `20261014120100_bell_reads_online_lease`                      | [#490](https://github.com/docs-plus/docs.plus/issues/490)            |
| `20261014120300_skip_email_when_channel_read`                 | [#497](https://github.com/docs-plus/docs.plus/issues/497)            |
| `20261014121000_revoke_internal_helper_execute`               | [#469](https://github.com/docs-plus/docs.plus/issues/469)            |
| `20261014121100_close_self_gated_and_trigger_function_grants` | [#318](https://github.com/docs-plus/docs.plus/issues/318)            |
| `20261014121200_revoke_anon_default_table_privileges`         | [#470](https://github.com/docs-plus/docs.plus/issues/470)            |
| `20261014121300_close_new_document_views_partitions`          | [#315](https://github.com/docs-plus/docs.plus/issues/315)            |
| `20261014121400_drop_create_direct_message_channel`           | [#319](https://github.com/docs-plus/docs.plus/issues/319)            |
| `20261014121500_drop_pg_net`                                  | [#321](https://github.com/docs-plus/docs.plus/issues/321)            |
| `20261019120000_skip_notification_for_deleted_receiver`       | [f21eb3810](https://github.com/docs-plus/docs.plus/commit/f21eb3810) |
| `20261019130000_message_counter_skip_deleted_channel`         | [7f0840b3e](https://github.com/docs-plus/docs.plus/commit/7f0840b3e) |
| `20261019140000_users_heartbeat_hot_index`                    | [#491](https://github.com/docs-plus/docs.plus/issues/491)            |
| `20261021120000_default_privileges_close_new_objects`         | [#316](https://github.com/docs-plus/docs.plus/issues/316)            |
| `20261021120100_drop_prod_only_drift`                         | [#320](https://github.com/docs-plus/docs.plus/issues/320)            |

### Added

- **An admin can soft-delete one account on the owner's request ([#471](https://github.com/docs-plus/docs.plus/issues/471)).**
  Use `DELETE /api/admin/users/:id`. It clears the profile, removes the avatar and bans the user. It turns off push and email and drops pending queued email. The email address is kept. It refuses an admin or an unknown id. A `500` may leave the profile cleared. Retry the call.
- **The MCP server info names an icon ([#459](https://github.com/docs-plus/docs.plus/issues/459)).** `icons` lists the 192 px docs.plus mark
  at `APP_URL/icons/icon-192x192.png`, so a host that shows server icons can
  draw it. `server.json` describes the server for the official MCP Registry.
  Publishing it is a separate maintainer step.
- **AI apps can write Mermaid diagrams through the MCP connector ([#522](https://github.com/docs-plus/docs.plus/issues/522)).**
  The server instructions and the `markdown` field descriptions tell an agent that a `mermaid` fence becomes a diagram. The field descriptions also name the types it can start with. Before `create_document`, `append_to_document`, `edit_blocks` or `replace_text` writes, the server parses each diagram with Pele. It refuses an empty diagram, an unsupported type, a parse error, or one over 10 000 characters or 250 edges. Then nothing is written. Those are the pad's own limits, measured on real phones. A parse refusal carries Pele's message, so the agent can fix it. So does a refusal for one of Pele's other fixed limits, such as block-diagram space blocks. The backend now depends on `pele` 1.8.0.

### Changed

- **A verified `/api/mcp` call no longer spends the per-address rate limit
  ([#551](https://github.com/docs-plus/docs.plus/issues/551)).** Many people
  on one hosted AI app no longer share one bucket. A request without an
  accepted OAuth token, and the metadata routes, still spend it. Instead,
  every request with an accepted token spends a new per-person bucket of 300
  a minute, so `initialize` and `tools/list` stay bounded. The per-person
  budget of 60 tool calls a minute is unchanged. The token is
  checked only while the address has budget left. So a spent address gets a
  `429` even for a good token, and makes no Supabase Auth call. A token
  with no `client_id` or a past `exp` is refused before that call. One gap
  stays. Parallel requests that pass the budget check just before the address
  runs out each cost one Auth call, once per window.
- **`create_document` names a document titled "MCP" `mcp-document`.** The
  webapp now serves a page at `/mcp`, so `mcp` joins the route slugs
  ([#458](https://github.com/docs-plus/docs.plus/issues/458)).
- **Presence heartbeats no longer touch every `users` index.**
  `idx_users_online_status` now keys only `id`, so a heartbeat is a HOT
  update. The duplicate `idx_users_username` is dropped; `users_username_key`
  serves the same lookups. Apply the Supabase migration
  `20261019140000_users_heartbeat_hot_index`
  ([#491](https://github.com/docs-plus/docs.plus/issues/491)).

### Fixed

- **`claude mcp login` can sign in to the MCP connector
  ([#550](https://github.com/docs-plus/docs.plus/issues/550)).** It starts
  sign-in without a first request, so it never saw the `401` header. It probed
  the RFC 9728 root URLs, got `404`, and fell back to registering at
  `/register` on the API host. `/.well-known/oauth-protected-resource` and
  `/.well-known/oauth-protected-resource/api/mcp` now return the same metadata
  as `/api/mcp/.well-known/oauth-protected-resource`. The `401` header
  still names that last URL. A new Traefik router, `rest-api-wellknown`, routes only that
  prefix. Self-hosters edit one more host line (install guide, step 4).
- **Chat message counts no longer freeze after a channel is deleted ([7f0840b3e](https://github.com/docs-plus/docs.plus/commit/7f0840b3e)).** The
  message counter worker trusted the workspace id stored in each queued event.
  An event for a deleted channel then failed the `channel_id` foreign key. That
  one error rolled back every cron run, so no count updated again. The
  worker now reads the live channel row and drops events whose channel is gone.
  Apply the Supabase migration `20261019130000_message_counter_skip_deleted_channel`.
- **Claude Code now reads document and chat text through the MCP connector ([#456](https://github.com/docs-plus/docs.plus/issues/456)).**
  When a result has both a text block and `structuredContent`, Claude Code
  shows the model only `structuredContent`. `read_document` and
  `read_chat_thread` kept their text in the text block, so the model saw
  metadata and no text. The five read tools now return text only.
- **A person who left is no longer stuck `ONLINE` ([#489](https://github.com/docs-plus/docs.plus/issues/489)).** A one-time data fix sets
  `ONLINE` rows with a NULL `online_at` to `OFFLINE`. The `update-user-status`
  sweep never matched them, so those people got no bell, push or email.
  `update_user_online_at` now stamps `online_at` only on an `ONLINE` write, so
  a sweep or tab hide keeps the last heartbeat. This narrows the 2.1.0
  [#417](https://github.com/docs-plus/docs.plus/issues/417) entry. Apply the
  Supabase migration `20261014120000_presence_stamp_online_only`.
- **The chat bell now uses the online lease, as push does ([#490](https://github.com/docs-plus/docs.plus/issues/490)).** A member counts as
  online only when `status` is `ONLINE` and `online_at` is under 2 minutes old.
  Before, a member left `ONLINE` with a stale or NULL `online_at` got no bell,
  push or email. Apply the Supabase migration `20261014120100_bell_reads_online_lease`.
- **A queued email is skipped when the member already read the message in the
  channel ([#497](https://github.com/docs-plus/docs.plus/issues/497)).** The email check looked only at the bell read mark, so reading in
  the channel did not stop it. Apply the Supabase migration
  `20261014120300_skip_email_when_channel_read`.
- **A restore on a cold document waits for its own commit ([047cc0b34](https://github.com/docs-plus/docs.plus/commit/047cc0b34)).**
  It answers `503 DOCUMENT_BUSY` when earlier writes are still saving at the 20 s deadline, and nothing is restored.
- **An erased account no longer gets bell rows ([f21eb3810](https://github.com/docs-plus/docs.plus/commit/f21eb3810)).** Push and email already stopped. Apply the Supabase migration `20261019120000_skip_notification_for_deleted_receiver`.

### Security

- **Redis now requires a password ([#438](https://github.com/docs-plus/docs.plus/issues/438)).**
  Before, any container on the Docker network could read and write the queues
  and the sync pub/sub. `docker-compose.prod.yml` runs Redis with
  `--requirepass`, and every client sends `REDIS_PASSWORD`. Set it (32
  characters or more) in `.env.production`, or `docker compose up` stops. The
  `redis-exporter` service in `docker-compose.observability.yml` reads its copy
  from `.env.observability`, so set the same value there. The deploy workflows
  refuse to deploy without it. Dev and local Redis still run with no password.
- **MCP titles now stay inside the data frame ([#457](https://github.com/docs-plus/docs.plus/issues/457)).**
  This closes the known gap that 2.1.0 shipped with. `find_documents` frames
  its title list. `get_outline` and `list_chat_rooms` no longer repeat heading
  titles unframed in `structuredContent`. Each `get_outline` line now shows
  the heading level, which only `structuredContent` gave before.
- **Supabase grants are closed in one pass.** The `internal` helper functions,
  the self-gated RPCs, the trigger functions and the anon table rights lose
  their open default grants. New document-view partitions close themselves.
  Apply these Supabase migrations in order: `20261014121000`, `20261014121100`,
  `20261014121200` and `20261014121300`
  ([#469](https://github.com/docs-plus/docs.plus/issues/469),
  [#318](https://github.com/docs-plus/docs.plus/issues/318),
  [#470](https://github.com/docs-plus/docs.plus/issues/470),
  [#315](https://github.com/docs-plus/docs.plus/issues/315)). Run
  `packages/supabase/scripts/check-grants.sql` read-only before and after the
  push ([#317](https://github.com/docs-plus/docs.plus/issues/317)). The run before the push is a baseline. After the push, any row
  blocks the next push until it is fixed or ruled.
- **A Private document's media loads only for its owner ([#439](https://github.com/docs-plus/docs.plus/issues/439)).**
  An image request carries no token. So the webapp trades the session for an
  `HttpOnly` cookie, `dp_media`, after sign-in and on each token refresh. The
  media route serves a Private document's files only with the owner's cookie,
  with `Cache-Control: private, no-cache`. Anyone else gets `404`, as for
  Trash. Sign-out expires the cookie, and the cookie lasts one hour. A duplicate
  skips media from a Private document the requester cannot read. A DOCX
  export of a Private document still includes its images. Set the new
  `MEDIA_COOKIE_SECRET` (32 characters or more) on `rest-api` before you deploy.
  Unset fails closed: no one can load Private media, and REST logs one warning.
  The prod and staging deploys now stop when the secret is missing or shorter
  than 32 characters, and both env templates carry the line.
- **On DigitalOcean managed PostgreSQL, the exporter login gets
  `pg_read_all_stats`** ([#443](https://github.com/docs-plus/docs.plus/issues/443)).
  `doadmin` cannot grant `pg_monitor` there. `pg_read_all_stats` covers the
  stats views `postgres-exporter` reads. The self-hosting guide gives both.
  The exporter now runs with `--no-collector.wal`, because that collector
  needs `pg_monitor`, and no panel reads it. Do not copy DigitalOcean's sample
  connection string as it is. Its `sslrootcert=/path/to/ca-certificate.crt` is
  a placeholder, and every scrape fails with it. Use `sslmode=require`.
- **`follow-redirects` is pinned to 1.16.1 ([1dd664802](https://github.com/docs-plus/docs.plus/commit/1dd664802)).** Version 1.16.0 kept credential
  headers across a cross-origin redirect (GHSA-q3jh-wrc6-jgq8,
  GHSA-8r9p-f939-6h3c). It reaches the server through `axios`, which DOCX
  export uses. The root `overrides` moves only this package.
- **New tables, sequences and functions start closed ([#316](https://github.com/docs-plus/docs.plus/issues/316)).**
  The default privileges of role `postgres` no longer give `anon` anything new
  in `public`, and no new function gets `PUBLIC` execute in any schema. Existing
  objects do not change. A migration that adds a browser-facing object must now
  grant it in the same file. Apply the Supabase migration `20261021120000`, then
  run `packages/supabase/scripts/check-grants.sql`: it should return no rows.
- **Known gap: production access is not fully tightened yet ([#570](https://github.com/docs-plus/docs.plus/issues/570)).**
  This release ships with five gaps open. The Spaces access key reaches
  every bucket on the account. The Spaces CORS rules are too wide. The
  production database cluster also hosts other projects. On Supabase, role
  `postgres` still gives `anon` default rights on new sequences in `pgmq`. It
  also gives `anon` and `authenticated` default rights on new tables,
  sequences and functions in `storage`. The fixes are tracked on the issue.

### Removed

- **`create_direct_message_channel` and the `pg_net` extension
  ([#319](https://github.com/docs-plus/docs.plus/issues/319),
  [#321](https://github.com/docs-plus/docs.plus/issues/321)).** Nothing in the
  repo called either one. Apply the Supabase migrations `20261014121400` and
  `20261014121500`.
- **Five objects that only production had.** Four `public` functions
  (`cleanup_push_subscriptions`, `get_push_notification_stats`,
  `get_push_subscriptions`, `reset_workspace_unread_counts`) and the empty
  `PushSentLog` table. No code calls them, and the push cleanup cron job keeps
  running `internal.cleanup_push_subscriptions()`. Apply the Supabase migration
  `20261021120100` ([#320](https://github.com/docs-plus/docs.plus/issues/320)).

## [2.1.0] — 2026-10-13

The webapp and hocuspocus share `2.1.0`. Admin stays `1.0.0`. This package is private and is not published to npm.

This minor release is a SemVer exception. Its Breaking items touch only self-hoster config and API routes, while the `2.x` pad product line is unchanged ([RELEASE_POLICY.md Status](../../RELEASE_POLICY.md#status)).

### Highlights

- **MCP connector at `/api/mcp` ([#388](https://github.com/docs-plus/docs.plus/issues/388), [#389](https://github.com/docs-plus/docs.plus/issues/389)).**
  A person connects Claude or ChatGPT and signs in through the Supabase OAuth
  server. Ten tools find, read, create and edit documents, and read and post
  chat.
- **Email names its provider ([#419](https://github.com/docs-plus/docs.plus/issues/419)).**
  `EMAIL_PROVIDER` picks `resend` or `smtp`. The admin Email setup page shows
  the status, each problem and a test send. A Resend webhook records bounces
  and complaints.
- **Content-change notifications.** A save notifies the document's
  followers. The change digest mail shows what changed under each heading.
  `GET /api/documents/:documentId/changes` serves the same comparison.
- **A Private document's chat opens only for its owner ([#396](https://github.com/docs-plus/docs.plus/issues/396)).**
  `public.document_access` copies the Private flag and the owner into
  Supabase. Chat reads and writes check it.
- **Last left.** The server records when each signed-in reader last read a
  document. A change notice skips a person who still has the document open
  in a visible tab.

### Breaking

- **Email needs an explicit provider ([#419](https://github.com/docs-plus/docs.plus/issues/419)).** To send mail, set
  `EMAIL_PROVIDER` (`resend` or `smtp`) and `EMAIL_FROM`. With every provider
  key unset, email is `off`: the server boots, and queued mail settles
  `skipped`. A provider key without `EMAIL_PROVIDER` no longer picks a sender.
  It now holds all mail and logs `email config invalid` at error level.
- **SendGrid is removed.** `EMAIL_PROVIDER=sendgrid` is `invalid`.
- **Both deploy workflows check four email keys.** The deploy stops when
  `EMAIL_PROVIDER`, `EMAIL_FROM`, `EMAIL_UNSUBSCRIBE_SECRET` or
  `PUBLIC_RESTAPI_URL` is empty in the host env file.
- **`GET /api/email/health` returns status only ([#423](https://github.com/docs-plus/docs.plus/issues/423)).**
  See Migration.
- **Owner and author profiles drop `status` ([#434](https://github.com/docs-plus/docs.plus/issues/434)).**
  See Security.
- **`GET /health/push` is removed ([#433](https://github.com/docs-plus/docs.plus/issues/433)).**
  It now answers `404`. See Security.

### Migration

Follow these steps in order to upgrade from `2.0.1`. Each step names the
installs it is for. A **scripts install** was built from
`packages/supabase/scripts/`, as
[install step 2](../../docs/self-hosting/install.md#2-prepare-supabase) says.
It has no migration history. A **migration-history install** applies Supabase
migrations with `supabase db push`, as docs.plus production does. The details
for each step follow the list.

1. **Back up** (every install). See
   [Back up your data](../../docs/self-hosting/README.md#back-up-your-data).
   Migrations only go forward.
2. **Read today's email provider** (every install). On the old server, read
   `provider` from `GET /api/email/health`. The new route no longer returns
   it, and step 3 needs it. See Email health.
3. **Edit the host env file** (every install). Set `EMAIL_PROVIDER`,
   `EMAIL_FROM` and `EMAIL_UNSUBSCRIBE_SECRET`, as Email provider shows. The
   new optional keys are `MCP_AUTH_ISSUER`, `RESEND_WEBHOOK_SECRET` and
   `POSTGRES_EXPORTER_DSN`. If `TRAEFIK_CONFIG_DIR` is not set yet, set it, as
   [install step 4](../../docs/self-hosting/install.md#4-point-your-domains-at-the-server)
   says. To see every key change, diff `.env.example` between the two tags.
4. **Apply the Supabase migrations, except the two held ones** (every
   install). Apply the 26 step 4 files in the table below, in timestamp
   order. Do this before the new server starts.
   - Scripts install: apply each file by hand in the Supabase SQL editor, as
     [install](../../docs/self-hosting/install.md#upgrade-to-a-new-release)
     upgrade items 6 and 7 say. Do not run `supabase db push`.
   - Migration-history install: `db push` sends every pending file. So move
     the two held files out of `migrations/` first. Run one `db push`, then
     put the two files back.
   - Before `20260928120000_refuse_connected_app_tokens`, check that the
     `authenticator` role has no other `pgrst.db_pre_request`, as
     [configuration](../../docs/self-hosting/configuration.md#turn-on-the-mcp-connector)
     says.
5. **Deploy** (every install). Build the images and run the database
   migration, as install upgrade items 8 and 9 say. That applies three new
   Prisma migrations: Favorites, the grid preview and Last opened. Then restart
   the apps, as item 10 says. In a rolling deploy, start `hocuspocus-worker`,
   then `hocuspocus-server`, then `rest-api`, and the webapp last.
6. **Run the `document_access` backfill** (every install). Run it right after
   the deploy. Until it runs, the chat of each existing Private document stays
   open. Run it as a dry run first, then with `--apply`. At the repository
   root:

   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.production exec -w /app/apps/hocuspocus.server hocuspocus-worker bun scripts/backfill-document-access.ts
   docker compose -f docker-compose.prod.yml --env-file .env.production exec -w /app/apps/hocuspocus.server hocuspocus-worker bun scripts/backfill-document-access.ts --apply
   ```

   The dry run lists each Private document and its owner. `--apply` writes
   the rows, and a second run is safe.

7. **Check the admin revoke grant** (every install). See Admin revoke.
8. **Set existing media objects private** (installs that store media in S3).
   See Media objects.
9. **Move push gateway probes** (installs that polled `GET /health/push`). See
   Push gateway status.
10. **Turn on the password sign-in hook** (every install). The migration
    `20260928130000_reject_password_sign_in_hook` adds the function. Turn the
    hook on in the Supabase dashboard, as
    [Turn off password sign-in](../../docs/self-hosting/configuration.md#turn-off-password-sign-in)
    says. Keep **Confirm email** on. With it off, a new person's first
    email-link sign-in fails.
11. **Apply the two held migrations** (every install). Wait until the new
    webapp is live and at least 24 hours have passed since the apps shipped.
    Then apply `20261009120500_hide_user_presence_columns` and
    `20261009130100_narrow_channel_insert_grant` together. A scripts install
    applies them by hand. A migration-history install runs one `db push`. Then
    run the checks in User status columns.

**The 28 new Supabase migrations**, in timestamp order:

| Migration                                                       | Step      |
| --------------------------------------------------------------- | --------- |
| `20260904100000_add_content_change_enum_value`                  | 4         |
| `20260904100100_add_document_content_change_carrier`            | 4         |
| `20260904160000_force_digest_for_content_change`                | 4         |
| `20260904180000_add_action_url_to_notifications_summary`        | 4         |
| `20260907153621_add_workspace_member_last_connection_closed_at` | 4         |
| `20260907175946_email_footer_preferences_hash_link`             | 4         |
| `20260908093000_notify_document_title_change`                   | 4         |
| `20260908132041_move_unsubscribe_signing_to_node`               | 4         |
| `20260921120000_chat_mention_token_rule`                        | 4         |
| `20260922120000_system_alert_settings_hash_link`                | 4         |
| `20260928120000_refuse_connected_app_tokens`                    | 4         |
| `20260928130000_reject_password_sign_in_hook`                   | 4         |
| `20260930120000_private_notification_preferences`               | 4         |
| `20260930120100_drop_push_subscriptions_from_realtime`          | 4         |
| `20261001120000_bell_account_wide_system_alerts`                | 4         |
| `20261006120000_push_online_at_and_preference_checks`           | 4         |
| `20261006130000_close_client_write_and_grant_gaps`              | 4         |
| `20261008120000_lock_message_write_columns`                     | 4         |
| `20261008130000_private_document_chat_gate`                     | 4         |
| `20261008140000_port_prod_grant_rls_fix`                        | 4         |
| `20261009115900_scope_heading_channels`                         | 4         |
| `20261009120000_clear_deleted_message_text`                     | 4         |
| `20261009120100_chat_media_read_live_reference`                 | 4         |
| `20261009120200_avatar_buckets_drop_svg`                        | 4         |
| `20261009120300_resolve_mentions_by_user_id`                    | 4         |
| `20261009120400_admin_revoke_admin`                             | 4         |
| `20261009120500_hide_user_presence_columns`                     | 11 (held) |
| `20261009130100_narrow_channel_insert_grant`                    | 11 (held) |

`20261009120500` waits at least 24 hours after the apps ship; see User status
columns. `20261009130100` waits until the new webapp is live
([#402](https://github.com/docs-plus/docs.plus/issues/402)), because an old
tab sends `id` and the narrowed grant refuses that insert.

**Email health ([#423](https://github.com/docs-plus/docs.plus/issues/423)).** Before:
`{ smtp_configured, provider, queue_connected, pending_jobs, failed_jobs, sent_last_hour }`.
After: `{ status, queue_connected }`. Read the provider and the pending count
on `GET /api/admin/email/setup` with an admin token. Read today's `provider`
from `GET /api/email/health` before you deploy, because the Email provider
step needs it.

**Admin revoke ([#412](https://github.com/docs-plus/docs.plus/issues/412)).** Without
`20261009120400_admin_revoke_admin`, every admin revoke answers `500`. After
step 4, check that only `service_role` can run
`public.admin_revoke_admin(uuid)`.

**User status columns ([#434](https://github.com/docs-plus/docs.plus/issues/434)).** Ship the
webapp, this server and the admin dashboard first. Wait at least 24 hours,
then apply the Supabase migration `20261009120500_hide_user_presence_columns`
in step 11. An older webapp tab still selects `status`, so an early migration
breaks its sign-in and its heartbeat. After step 11, check that
`has_column_privilege` is false for `anon` and `authenticated` on
`users.status` and `users.online_at`. Also check that `pg_publication_tables`
has no `users` row.

**Push gateway status ([#433](https://github.com/docs-plus/docs.plus/issues/433)).** If you
polled `GET /health/push`, call `GET /api/admin/push/gateway` with an admin
token. That route always answers `200`, so read the VAPID and queue flags in
the body, not the status code. Move or delete any uptime probe of the old
path, because it now answers `404`.

**Media objects ([#408](https://github.com/docs-plus/docs.plus/issues/408)).** New S3 uploads are
private. Objects written before this release stay `public-read` until you
change them. Deploy the server first, then set the existing objects private.
The key prefix is the server's `NODE_ENV`, for example `production/`:

```
s3cmd setacl --acl-private --recursive s3://<bucket>/production/
```

- First, check that no document names a raw bucket URL. Media behind such a
  URL stops loading after the change.
- A CDN or a bucket policy can still make objects public. The object ACL alone
  does not stop that.
- The route reads with credentials, so private objects keep serving through
  it at every step.

**Email provider.** Before:

```
EMAIL_FROM=notify@example.com
SMTP_HOST=smtp.example.com
SMTP_USER=...
SMTP_PASS=...
```

After:

```
EMAIL_PROVIDER=smtp
EMAIL_FROM=notify@example.com
SMTP_HOST=smtp.example.com
SMTP_USER=...
SMTP_PASS=...
EMAIL_UNSUBSCRIBE_SECRET=<at least 32 characters>
```

- `EMAIL_UNSUBSCRIBE_SECRET` signs the unsubscribe links. Generate it with
  `openssl rand -base64 48`, and never reuse it across environments. A value
  shorter than 32 characters stops the server at boot. When it is empty, mail
  still sends, but its unsubscribe link carries no token, and the route
  refuses that link.
- Set `EMAIL_PROVIDER` to the `provider` value that `GET /api/email/health`
  reports today. Set `EMAIL_FROM` to today's sender: the old `EMAIL_FROM`, or
  `noreply@docs.plus` when it was unset. Any other address changes the From
  line and can break SPF or DMARC alignment.
- A display name is optional, as `"Name <address>"`. A name changes the From
  line that readers see.
- `SMTP_FROM_NAME` was never read. Deleting it changes nothing.
- SendGrid users switch to the SendGrid SMTP relay with `EMAIL_PROVIDER=smtp`,
  `SMTP_HOST=smtp.sendgrid.net`, `SMTP_USER=apikey` and the API key as
  `SMTP_PASS`.
- An old `.env.local` with `SMTP_HOST` and no `EMAIL_PROVIDER` now resolves to
  `invalid`. Add `EMAIL_PROVIDER=smtp`, or clear the SMTP keys to turn email
  off.
- Under `off`, a queued row now settles `skipped` with `email not configured`.
  Before, it failed three times and went to the dead-letter queue.
- An unset `SMTP_SECURE` on port 465 now means a secure connection. Before, it
  meant `false`. `SMTP_SECURE` takes `true` or `false` in any letter case, or
  an empty value.
- `SMTP_USER` and `SMTP_PASS` are now optional. Set both, or neither.

### Added

- **A branded Confirm signup template ([#425](https://github.com/docs-plus/docs.plus/issues/425)).**
  `templates/confirm-signup.html` matches the Magic Link template. Supabase
  sends it to a new account. Before, that mail used the default Supabase
  template, a bare link that Yahoo filed as spam.

- **Admin Email setup page ([#423](https://github.com/docs-plus/docs.plus/issues/423)).**
  `GET /api/admin/email/setup` shows the email status, each problem, and `set`
  or `missing` for each secret. It never returns a secret value. It also runs
  a live connection check and shows the newest bounce, masked, and the email
  DLQ depth. It lists the `.env` lines to add. A test send,
  `POST /api/admin/email/setup/test-send`, mails the signed-in admin's own
  address through `deliverEmail`, once per minute. Without Redis it answers
  `503`. No route writes `.env`.
- **Resend webhook at `POST /api/email/webhooks/resend` ([#422](https://github.com/docs-plus/docs.plus/issues/422)).**
  Resend now reports delivery events back to the server. A permanent
  bounce, a complaint or a suppression writes one `email_bounces` row through
  `record_email_bounce`, which turns email off for that person. An
  `email.failed` event writes nothing. It logs an `operator` error, so
  `incident-email-operator` fires. The route checks the Svix signature over
  the raw body, with a 5-minute clock window. It records each `svix-id`
  once, so a redelivery writes nothing. An event from another environment's
  `ns` tag is ignored. The route exists only when `RESEND_WEBHOOK_SECRET` is
  set to a valid secret; otherwise it answers 404. An invalid secret logs
  `email webhook secret invalid` and never holds mail. A new warning alert,
  `incident-email-webhook-unauthorized`, fires on more than 50 rejected
  signatures in 10 minutes. `POST /api/email/bounce` now writes through the
  same function.

- **MCP connector at `/api/mcp`.** A person connects docs.plus to Claude or
  ChatGPT and signs in as themselves through the Supabase OAuth server. The
  server is stateless, one MCP server per request, on
  `@modelcontextprotocol/server` `2.0.0`. Ten tools: `find_documents`,
  `create_document`, `get_outline`, `read_document`, `append_to_document`,
  `edit_blocks`, `replace_text`, `list_chat_rooms`, `read_chat_thread` and
  `post_chat_message`. Each tool except `find_documents` and
  `create_document` takes a slug and checks the caller's access before
  it reads or writes. Writes and chat posts work only in documents the caller
  owns. Reads
  stop at 100 000 characters and say so, hide media URLs, and frame the text
  as data. A post removes every `@`, so it sends no mention. Each person
  gets 60 calls a minute. Set `MCP_AUTH_ISSUER` to the Supabase issuer.

- **A connected app edits in place, never a heading, never media.**
  `replace_section` is gone. A section read numbers each block. `edit_blocks`
  inserts, replaces or removes whole blocks at one numbered position. It
  refuses to remove a block that holds a picture, video, embed, upload or file
  link. A new heading goes only at the end of the section. It must be deeper
  than the section heading and no shallower than the next heading, so it never
  takes over the subsections after it. `replace_text` changes one exact piece
  of text inside one paragraph, list item or table cell, and keeps its
  formatting. It never changes the name of an attached file. Neither tool
  touches the heading, and both refuse a stale `rev`. `replace_text` returns
  the new `rev`. `edit_blocks` does not, because it renumbers blocks, so the
  agent reads again. The internal hop modes are now `replace`, `append`,
  `blocks` and `text`. The old `section` mode is gone. So during a rolling
  deploy, an older replica refuses a new edit instead of replacing a whole
  section. ChatGPT keeps the tool list it saw when it connected: press
  **Refresh** on the docs.plus app.

- **`create_document` and server instructions.** A connected app makes a
  document, and the caller owns it. An anonymous caller is refused. A taken
  slug gets a suffix. A title whose slug is a webapp page, such as "Privacy",
  gets `-document`. One transaction writes the document and version 1, with
  `trigger: "mcp"` and the caller as `triggeredBy`. So refused text or a
  failed write leaves no document. The new-document notice mail is sent after
  the reply. The server's `instructions` tell the agent to use these tools,
  not a browser. Without them, claude.ai and ChatGPT opened docs.plus in a
  browser to make a document, and that document got another owner.

- **`GET /api/connected-apps/redirects`** returns the registered redirect
  URIs of the caller's own connected apps. Supabase grants omit them, and the
  webapp needs them to tell the real Claude and ChatGPT from an app that only
  borrows the name. It reads the grants with the caller's token. Any failure
  answers an empty map.

- **Tool hints follow the MCP and OpenAI definitions.** Read tools set
  `destructiveHint: false`. Write tools set `openWorldHint: true`, because a
  write to a public document publishes. `post_chat_message` only adds, so it
  is not destructive, but room members who follow every message and are away
  get a notification. Its description says so. The server info carries
  `title` and `websiteUrl`.

- **`GET /api/admin/mcp/usage` counts MCP tool calls.** Each call adds to
  three Redis keys a day: calls per tool and outcome, calls per `client_id`,
  and distinct callers. The keys expire after 35 days. The route takes `days`
  from 1 to 35 and groups calls by app name. It returns no user id, email or
  client id. A Redis fault never fails a tool call. The admin dashboard shows
  it on the MCP Usage page.

- **A validation `400` names each rejected input.** `error.fields` holds one
  `{ path, message }` per field.

- Public `POST /api/email/validate`. Body is `{ email }`. Both answers are
  200 `{ isValid }`. A bad body is the house envelope.

- **Pad title rename posts a workspace-chat notice.** A successful
  `PUT /api/documents/:documentId` that changes `title` on an existing row
  calls `notify_document_title_change` after the Prisma write. The call is
  detached and never rejects, so a hung or missing RPC cannot fail the
  rename. A create, an unchanged title, an empty title, or a signed-out
  rename posts nothing.

- Mention, everyone, and regular-message INSERT triggers skip
  `type = notification`. A Pad title notice cannot mail or write inbox
  rows.

- **Markdown import keeps playable media.** A paragraph that is only a media
  URL becomes that media node (`video`, `audio`, and the six embeds). A typed
  `![youtube](url)` (and the same for the other block media nodes) is lifted
  out of its paragraph so `PATCH /content` accepts the JSON. Filter links,
  labeled links, and a media URL inside a list item stay links. Picture size
  is still empty on the import JSON; Settings replace writes natural width
  and height in the browser.
- **Content-change notifications reach a private document's owner alone.** A
  save fans out on every commit, and the worker decides the audience.
  Supabase cannot decide it, because `isPrivate`, `ownerId` and `deletedAt`
  live in Prisma. Workspace membership also admits any signed-in visitor. A trashed document reaches
  nobody. A private document with no owner reaches nobody. The rule is checked
  again at send time, because a document can turn private after the carrier row
  is written. A `content_change` always takes the digest branch, never the
  immediate one, which has no privacy re-check. A digest left with nothing to
  say marks its `email_queue` rows `'skipped'` rather than mailing an empty
  page. The daily email cap now counts immediate rows only. One digest marks
  one row per notification, so counting every row read a 60-notification
  digest as 60 emails. That loosens the cap for existing daily and weekly readers, on
  purpose.
- **Content-change followers, in the database.** A new `notification_category`
  value, `content_change`, carries "this document changed" on
  `public.notifications`. The subscription is workspace membership itself, so
  there is no new table. `workspace_members.content_email_muted_at` holds the
  whole state. `NULL` means following, while `left_at` is also `NULL`.
  `notify_document_content_change` is the service-role fan-out. It writes one
  carrier per eligible follower and skips editors, muted members, and anyone
  already holding an unread carrier from the last 24 hours. It writes nothing
  else: a document no signed-in person has ever opened has no `workspaces` row,
  so it reaches nobody, the owner included. `set_document_follow` and
  `get_document_follow_state` are the browser-facing pair, both gating on
  `auth.uid()`. Push defaults off for this type and needs an explicit opt-in;
  email defaults on. Two migrations ship it, because Postgres forbids using an
  enum value added in the same transaction.
- **What changed in a document, per heading section.**
  `GET /api/documents/:documentId/changes?since&until&scope` compares the newest stored
  snapshot at or before `since` with the newest at or before `until`. Service-role only.
  `since` is required, `until` defaults to the moment the request is served, and `scope` is
  `summary` (default) or `headings`. The `headings` scope adds the full TOC tree,
  unchanged headings included. Read-only: nothing is written and no live document loads.
  Two fast paths answer without decoding a snapshot, when both ends resolve to the same
  version row and when two rows hold identical bytes. `changed` comes from the section
  statuses, never from the bytes, so a window that only spans the editor's first-open
  `toc-id` stamping pass reports `changed: false`. A section's `magnitude` is null when the
  edit changed formatting rather than words; its status still says `modified`. Attribution
  is decoration, and a profile-lookup outage empties `contributors` rather than failing.
  A section that keeps its text and its `toc-id` but changes place is `moved`.
  `summary.sectionsMoved` counts them, and a `moved` section makes `changed` true. An
  insertion does not mark later sections `moved`. On a very large TOC the route
  reports no `moved` section. A section can also carry `removedExcerpt`, the text that
  left, and `runs`, the ordered `same`, `removed` and `added` text around the edit.
- **Owner-only Favorite.** `PUT /api/documents/:documentId/favorite` accepts
  `{ favorite: boolean }` and writes a `DocumentFavorite` join for `token.sub`
  (`userId` + `documentId`). Migration `20260901100000_add_document_favorites` adds the
  table. Soft-deleted documents are `404`. Soft-delete of the document keeps the join, so
  restore stays favorited. Purge cascade-drops the row.
- **Owner live lists pin Favorites first.** `GET /api/documents?ownerId=token.sub`
  returns `isFavorite` and orders that user's Favorites first, then `sort`. Another user's
  Favorite never pins a row. Trash and the public fleet omit both.
- **DocumentGridPreview.** `DocumentMetadata.preview` JSON. SQL NULL means never
  extracted. `{ heading: null, lines: [] }` means empty or a failed extract.
  Heading is stored even when it equals Title. The paper omits heading at paint
  when it equals Title. Owner live list and Owner Trash list include `preview`
  and fill SQL-NULL rows. Fill persists with `Promise.all` after decode and
  returns a Map. `refreshDocumentGridPreview` always replaces. The owner list
  mapper runs `parseDocumentGridPreview`. SQL NULL stays null. Invalid JSON
  becomes `{ heading: null, lines: [] }`. Fleet, create, slug GET, and update
  omit `preview`. Persist uses raw SQL so `@updatedAt` does not move. Worker
  refresh runs after the persist transaction commits. Type lives in
  `src/lib/documentGridPreview.ts`. Do not reuse admin `DocumentPreview`.
- **Last opened.** `DocumentMetadata.lastOpenedAt`. Sort key `lastOpenedAt_desc`.
  Owner live list and Owner Trash list include it. Fleet, create, slug GET,
  and update omit it. `POST /api/documents/:documentId/opened` is owner-only,
  raw SQL, 30-second debounce, trash → 404. Does not move `@updatedAt`.
- **`history.list` takes `since`.** A first page sent with `since` carries
  `anchor`, the newest version at or before that instant. When retention
  removed every such row, `anchor` is the oldest surviving row. `anchor` is
  never added to `versions`. List and watch replies and failures echo the
  request's `since`, `version` and `beforeVersion`.
- **Admin digest settings.** `GET` and `PUT /api/admin/email/digest-grouping`
  read and write `{ grouping, maxKb }`. `grouping` is `document` (one mail per
  document) or `aggregate` (one combined mail). `maxKb` is the HTML size the
  digest fit works toward, a JSON integer from 10 to 102. A `PUT` body needs at
  least one of the two. A bad body is the house envelope, `400` with code
  `VALIDATION_ERROR`. The values live in the Redis keys `email:digest-grouping`
  and `email:digest-max-kb`. A missing or bad value, or no Redis, reads as
  `document` and 90 KB. `PUT` answers `503` when Redis is not available. The
  worker reads both values when it builds each digest.
- **The change digest is a document sheet.** `buildDigestEmail` walks the
  documents once (`walkDigest`). HTML and plain text only paint that block
  list, so a View link cannot exist on one part and vanish from the other.
  The shell is the shared mail frame with `frame: 'sheet'` (gray well, about
  960px). Other mail stays the card frame. The sheet top bar is the mark, the
  title, a bell, and the reader face. The mark and the title open the
  document. The bell opens `#notifications` on the first document. There is
  no greeting and no View-all button. A status bar on each document holds the
  change-window line and the signed footer links. Under a heading, notices
  come first, then the passage. A notice with no preview text reads "media".
  Heading chats stay `DigestNotification` rows. A chat whose channel is not a
  heading stays as the same notice row. A removed heading's chat stays in
  that channel. A heading with no change and no new heading chat stays out.
  The heading row has no Chat or View link. The subject counts every chat
  line, under a heading or in a leftover channel, plus one per Change digest
  block.
- **The digest fit works toward `maxKb`.** It measures the HTML with the real
  unsubscribe footer. It drops the oldest chat first, then shortens one
  passage, but only in a context run after an edit. Change runs stay whole, so
  a mail can still go over `maxKb`. The fit drops a heading only when the
  heading came in for its chats alone and no chat is left.

- **Alerts for Redis down and a missing replica.** `dep-redis-down` pages
  when `redis_up` is 0 for 1 minute, because a Redis outage pauses every
  save with no other signal. `infra-replica-missing` pages when a job has
  fewer than 2 replicas up for 5 minutes. A lost replica's `up` series
  vanishes, so the target-down rule cannot see it.

- **`GET /api/documents` takes `scope=all|owned|joined`.** Settings →
  Documents uses it to list owned and joined documents together. A joined
  document is one the caller opened while signed in and does not own. An
  ownerless document counts. The server reads the caller's memberships from
  the token through the service role, so the client never sends ids. A
  private or deleted document the caller does not own is never listed. Only
  the caller's own Favorites pin first. A row the caller does not own sorts as
  never opened and never carries `lastOpenedAt`. `scope` needs a `token`
  (`401` without one) and refuses `deleted=true` (`400`). A failed membership
  read answers `503 SERVICE_UNAVAILABLE`, never an empty list. Deploy this
  server before the webapp.

- **Every admin write logs its actor.** `adminAuthMiddleware` writes one
  `Admin action` line per non-GET admin request, with `actorId`, `method`,
  `path`, `status` and `requestId`. The request logger has no user
  ([#404](https://github.com/docs-plus/docs.plus/issues/404)).

- **Last left and document occupancy.** The collaboration server keeps one
  Redis sorted set per document, `doc-occupancy:<documentId>`. It holds each
  visible socket of a signed-in person. The pad sends a stateless
  `{ msg: 'reading', visible }` message after each sync, and again when its
  tab is shown or hidden. A visit counts after 10 s in view. When a socket
  that counted closes, the server stamps Last left through the service-role
  RPC `mark_document_connection_closed`, from migration
  `20260907153621_add_workspace_member_last_connection_closed_at`. That
  column, `workspace_members.last_connection_closed_at`, only moves forward.
  The content-change fan-out skips each person in the set. A failed or empty
  read skips nobody, so the fan-out notifies rather than mutes. Both features
  need `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.

### Changed

- **Admin routes are ready for an `sb_` secret key.** `supabaseRest` sent
  the service-role key both as `apikey` and as a Bearer token. An `sb_` key
  is not a JWT, and Supabase says to send it on `apikey`, not as a Bearer
  token. An `sb_` key now goes on `apikey` only. A legacy JWT key still
  sends both headers.
- **The REST edge probe moved to `/health/live` ([#210](https://github.com/docs-plus/docs.plus/issues/210)).**
  Traefik now probes `/health/live`, which calls no dependency. A Redis fault
  no longer takes both REST replicas out of the pool. `/health` keeps the
  dependency check and its `503`. Its three checks run at the same time, each
  with a 2 s deadline.
- **The revert cooldown and the retention sweep are fleet-wide.** The revert
  cooldown, one revert per document every 2 s, now lives in Redis. Without
  Redis, each process keeps its own cooldown. The retention sweep runs under a
  Redis lease, so one worker replica runs each pass. Public media reads also
  get their own rate limit, 10 times `RATE_LIMIT_MAX`. So a document's
  pictures no longer spend the global rate limit.
- **The server signs unsubscribe links.** `src/lib/unsubscribeToken.ts` signs
  and checks each footer token with `EMAIL_UNSUBSCRIBE_SECRET`. Before,
  Postgres signed them with `app.unsubscribe_secret`, which a hosted Supabase
  project cannot set. So every footer link had no token, and the route
  refused it. Migration `20260908132041_move_unsubscribe_signing_to_node`
  drops the SQL signer and keeps `apply_unsubscribe`, the write. Set the
  secret as Migration step 3 says.
- **Email retries only what time can fix ([#421](https://github.com/docs-plus/docs.plus/issues/421)).**
  A failed send is now `transient`, `permanent` or `operator`. A transient
  failure makes up to 6 attempts with a 30 s exponential backoff, about 15
  minutes in all. Before, it was 3 attempts in about 15 seconds. A permanent
  or operator failure goes to the dead-letter queue at once, with
  `failureKind` and `failureCode`. `scripts/drain-email-dlq.ts` replays
  operator entries and fresh transient ones, and discards permanent ones. It
  is a dry run unless you pass `--apply`. A Resend send times out after 15 s.
  SMTP takes no deadline, so it sets a 30 s socket timeout instead. Resend
  mail carries the tags `job_id`, `email_type` and `ns`. Email log lines mask
  every address. Two new alerts fire: `incident-email-operator` (critical)
  and `incident-email-transient-surge` (warning).

- **Email providers sit behind one small contract ([#419](https://github.com/docs-plus/docs.plus/issues/419)).**
  `src/config/email.ts` resolves the config once, as `ready`, `off` or
  `invalid`. Providers read `config.email.delivery`, never `process.env`. The
  worker `/health` adds `workers.email.configStatus`. Under `invalid`, the held
  email consumer no longer fails it. A queued Resend send carries an `Idempotency-Key` built from the
  job id. A pgmq email message older than 24 hours settles `skipped` with
  `stale`. The `Email job completed` line now carries `messageId`. The new
  `incident-email-config-invalid` alert pages on `email config invalid`.

- **`GET /changes` sections show only real edits, and name media and level
  changes ([#448](https://github.com/docs-plus/docs.plus/issues/448)).** A
  `runs` list never holds only `same` and `gap` runs. An edit that changes
  only whitespace or invisible marks gives no `runs`. Those marks are U+00A0,
  a zero-width space, non-joiner or joiner, a word joiner, a bidi mark (LRM,
  RLM or ALM) and U+FE0F. The excerpts are cleared with the `runs`. An excerpt with no visible text is left out. An added or removed image, video or embed reads `image`,
  `video` or `embed` in `runs` and in a whole section's excerpt. A new
  optional `previousLevel` holds the baseline level of a `modified` heading
  whose level changed. Word counts do not change. A section measure that
  throws now logs at warn.
- **Admin notification stats read `users.notification_preferences`.** Apply
  the Supabase migration `20260930120000_private_notification_preferences`
  before you deploy this server (Migration step 4).
- The unsubscribe page follows the device's dark mode.

- **A connected app's token works only at `/api/mcp`.** A token that carries
  a `client_id` claim comes from the OAuth flow. Admin routes and every other
  signed-in route answer `403`, an optional route treats it as signed out, and
  the WebSocket refuses it. A browser session token is unchanged.

- **`/api/mcp` names its scopes: `openid email profile`.** The `401`
  `WWW-Authenticate` header carries `scope`, and the resource metadata carries
  `scopes_supported`. Claude asks for these scopes, plus `offline_access`, so
  it no longer asks for `phone`. An existing grant keeps its old scopes until the person
  reconnects. ChatGPT still asks for every scope Supabase lists, `phone`
  included. No account holds a phone number, because phone sign-up is off, so
  this pin is defense in depth. The server info also carries a `description`.

- **`test:e2e:duplicate-media` forces local storage from the package script.**
  The storage backend is now picked once from validated config, which freezes at
  import, so the script's own `process.env` assignment would land too late. Run
  the script through `bun run test:e2e:duplicate-media`, never `bun` directly, or
  its purge deletes by prefix from the bucket named by `DO_STORAGE_ENDPOINT`.
- **`history.list` returns one page.** A page holds up to 50 rows, newest
  first, with `hasMore`. When `hasMore` is true, the reply carries
  `nextBefore`. Send it back as `beforeVersion` to get the next older page,
  whose `response` carries that `beforeVersion`. A client that ignores `hasMore` sees only the
  newest page.
- **`history.watch` has a per-connection rate limit.** Past it, the server
  answers `history_failed` with reason `rate-limited`, as `history.list`
  already does for its cooldown.

- **`realtime-doc-persist-stalled` pages on edits that do not save**, not on
  open sockets. Readers who never type no longer page it. It stays
  fleet-wide, because both replicas count a relayed edit and only one saves
  it. The runbook now checks Redis first and restarts one replica last.
- **`worker-queue-backlog` pages on any backlog held for 10 minutes**, not only
  one above 100 jobs.
- **Traefik runs with 1.0 CPU and 512M.** At 33 people in one document it hit
  its 0.5 CPU limit and was 83% throttled.

### Fixed

- **The sign-in templates state the real expiry ([#425](https://github.com/docs-plus/docs.plus/issues/425)).**
  `templates/magic-link.html` and `templates/change-email-address.html` said
  the link expires in 15 minutes. Production expires it after 3600 seconds, so
  both now say 1 hour.
  The footers drop the fixed `2026`, because Supabase templates have no date
  variable. The Magic Link and Confirm signup footers name the reader's
  address with `{{ .Email }}`.

- **The unsubscribe link asks before it changes anything ([#445](https://github.com/docs-plus/docs.plus/issues/445)).**
  `GET /api/email/unsubscribe` now checks the token and shows an Unsubscribe
  button. It writes nothing, so a mail link scanner can no longer unsubscribe
  a reader. The button posts `confirm=yes` to the same URL, and that post
  writes. One-click unsubscribe from a mail client is unchanged. Links in
  mail already sent still work, and they now open the confirm page.
- **Without Redis, a failed mail is no longer sent twice ([#421](https://github.com/docs-plus/docs.plus/issues/421)).**
  The service sent again after an inline failure. Now an inline failure is
  final: the row settles `failed`, and the pgmq message is acked. A skipped
  inline send no longer reports success to `/send-generic` and `/send-digest`.
- **A late `stale`, `skipped` or `failed` settle no longer overwrites a `sent`
  row ([#421](https://github.com/docs-plus/docs.plus/issues/421)).** A pgmq
  redelivery after the mail went out could mark it `skipped`.
- **The Notifications DLQ table shows a Reason ([#421](https://github.com/docs-plus/docs.plus/issues/421)).**
  A dead-letter job never fails itself, so its BullMQ `failedReason` was
  always empty. `GET /api/admin/audit/notifications/dlq` now reads the reason
  from the entry. It also returns a summary with a masked `to`, not the whole
  job, which held the raw address and the mail body.

- **A mail queued without an id could be skipped as already sent ([#419](https://github.com/docs-plus/docs.plus/issues/419)).**
  BullMQ counter ids restart after a Redis reset, but the sent log keeps
  `email:<id>` for 7 days. `queueEmail` now gives such a job a UUID. pgmq
  notifications and digests already passed stable ids. So this fix reaches
  only the service-role `/send-generic` and `/send-digest` routes, and a
  notification with no `queue_id`.
- **`/send-generic` now sets the Reply-To header ([#419](https://github.com/docs-plus/docs.plus/issues/419)).**
  The route accepted `replyTo` but dropped it, so the mail had no Reply-To
  header. The generic send now passes it to the provider.
- **A retry renders the same body.** The unsubscribe token now takes its time
  from the job's `created_at`, not the clock.
- **SMTP works without a user and a password.** So local dev mail can reach
  the Supabase mail catcher at `http://localhost:54324`. ENV.md, section Email,
  lists the lines to set in `.env.local`.

- **A content write to a cold document waits for its own commit ([#229](https://github.com/docs-plus/docs.plus/issues/229)).**
  Each document has a per-document lock, and a `200` carries the saved
  `version`. A save that cannot be confirmed in 20 s answers `503` with
  `SAVE_NOT_CONFIRMED`. When earlier writes still hold the lock, the answer
  is `503` with `DOCUMENT_BUSY`, and nothing is applied.
- **A chat push opens the message.** The worker builds
  `/<slug>?chatroom=…&msg_id=…`, because the queued row has no link.

- **A signed-in first edit that creates the row owns it.** The slug→documentId
  anchor stamps the editor's `ownerId` and `email`, then broadcasts
  `{type:'owner'}` to the room. A signed-out or anonymous editor leaves the row
  ownerless. A `P2002` cede never claims a row. When the anchor fails, or cedes
  the slug to another id, the worker's no-row backstop creates the row. It
  stamps the editor that the save carries and sends no live event. A direct
  connection needs a metadata row, so it never reaches that create. The worker
  `update: {}` arm is unchanged.

- **ODT export and portable JSON no longer read an array as a node.** The shared
  `isRecord` guard accepted arrays, so a `content` array could reach a branch
  meant for a node. No shipped document is known to have hit it.

- An unknown history `type` is refused with `history_failed`.

- **The digest plain-text part uses the HTML caps.** A channel card shows 5
  lines and an 80-character preview. Before, the plain text showed 3 lines and
  50 characters.

- **`APP_URL` is read once, as `config.email.appUrl`.** A trailing `/` is
  trimmed, and an empty value falls back to `https://docs.plus`. Email links
  no longer get `//` when `APP_URL` ends in `/`. When `APP_URL` is `''`, a
  push link now starts with `https://docs.plus`, not a bare `/<slug>`.

- **An awareness frame over 64 KiB is refused before it applies.** The
  refusal closes that document connection and counts in
  `ws_awareness_frames_dropped_total`. The budget fits about 120 people.
- **Alerting counters start at 0.** A labelled series did not exist before
  its first increment, so `increase()` missed the first lost save after each
  deploy. The WS and worker processes now seed their alerting series on
  startup.

- **Push reaches Chrome, Android, Edge, Brave and Opera again.** `isSafeUrl`
  ran the IPv6 range rules on hostnames, so `fcm.googleapis.com` counted as
  private. From 2026-08-09 the sender refused every such device and switched
  it off. The range rules now run on IP literals only, and
  `resolvesToPublicAddress` still checks a hostname after DNS
  ([#398](https://github.com/docs-plus/docs.plus/issues/398)).
- **The push sender keeps a device on after a refusal or an outage.** An SSRF
  refusal skips the send and leaves the row alone, because the refusal can
  come from our own filter. A row that the URL filter refuses is not a failed
  delivery, so it no longer makes the job retry and dead-letter. A row that
  the DNS check refuses still counts as a delivery attempt, so the job
  retries when no other row succeeds. It adds nothing to `failed_count`. A
  `429`, a `5xx` or a network error no longer raises `failed_count`. Any
  other error with no status, such as a bad subscription key, still adds 1.
  `last_error` records `HTTP <code>`, `Network error` or `Send error`. Each
  send carries a 1-day TTL and a 10 s timeout
  ([#417](https://github.com/docs-plus/docs.plus/issues/417)).
- **A purged document id stays gone.** `PUT /api/documents/:docId` answers
  `404` for a purged id and no longer creates its row again. The WebSocket
  gate reads the purge tombstone even when a row exists
  ([#407](https://github.com/docs-plus/docs.plus/issues/407)).
- **`online_at` follows the status heartbeat.** `update_user_online_at` now
  stamps it on every status write. It changed only with the status, so an
  active person looked offline after 2 minutes. Apply the Supabase migration
  `20261006120000_push_online_at_and_preference_checks` (Migration step 4)
  ([#417](https://github.com/docs-plus/docs.plus/issues/417)).
- **`update_notification_preferences` refuses a value the push and email
  triggers cannot cast.** It answers `22023` `invalid_preference_value` and
  names the key. A bad value used to abort message inserts. The same
  migration carries it
  ([#417](https://github.com/docs-plus/docs.plus/issues/417)).

### Security

- **Known gap: MCP titles outside the data frame ([#457](https://github.com/docs-plus/docs.plus/issues/457)).**
  The connector frames document and chat text as data. `find_documents` does
  not frame titles. With `scope: 'public'`, it can show other owners'
  document titles outside the data frame. `get_outline` and `list_chat_rooms`
  also repeat heading titles unframed, in `structuredContent`. This release
  ships with the gap. The fix is planned with
  [#456](https://github.com/docs-plus/docs.plus/issues/456) for the next
  release.
- **Logs redact nested tokens.** Pino matched top-level keys only. So a
  nested `Authorization` header, and an `access_token` or `refresh_token`
  nested in an OAuth body or an error, were logged in clear. The redact paths
  now cover them.
- **Push gateway status needs an admin token ([#433](https://github.com/docs-plus/docs.plus/issues/433)).**
  `GET /health/push` showed queue counts and the VAPID subject with no auth. Admins read the same status on
  `GET /api/admin/push/gateway`. That route always answers `200` with the
  status, even when push is not set up. `GET /api/email/health` stays public,
  because it already returns status only ([#423](https://github.com/docs-plus/docs.plus/issues/423)).
- **A heading chat belongs to its own document ([#402](https://github.com/docs-plus/docs.plus/issues/402)).**
  The MCP chat tools find a room by the document and the heading's
  `section_id`, then read and post by that room's channel id. A channel row
  that another document holds is never read or posted to. The change digest
  places a heading chat by `heading_id`. Migration
  `20261009115900_scope_heading_channels.sql` adds that column. Apply it
  before this deploy (Migration step 4).
- **Media of a document in Trash stops serving ([#408](https://github.com/docs-plus/docs.plus/issues/408)).**
  `GET /api/plugins/hypermultimedia/:documentId/:mediaId` answers `404`
  `NOT_FOUND` while the document is in Trash. After Restore, it serves again.
  A document with no metadata row still serves. Media that a live document
  names under the prefix of a document in Trash also stops serving until
  Restore. Older duplicates and pasted images can name another document's
  prefix. New S3 objects are no longer `public-read`, so every public read goes
  through the media route. A duplicate no longer copies media whose prefix
  document is in Trash. That media becomes a missing image in the copy.
  Copies already in a browser cache stay until their one-year `immutable`
  entry expires. See Migration for existing objects.

- **Supabase refuses a connected app's token on the Data API, Storage and Realtime.** Apply
  the migration `20260928120000_refuse_connected_app_tokens` (Migration step
  4). A new install gets it from
  `packages/supabase/scripts/31-connected-app-token-gate.sql`. The Data
  API answers `403` with the code `connected_app`. Storage and Realtime refuse
  the token too. The MCP tools use the service-role key, so they still work.
  Check the existing `pgrst.db_pre_request` first, as
  [configuration](../../docs/self-hosting/configuration.md#turn-on-the-mcp-connector)
  says. The Supabase Auth API has no such check, so also turn on the password
  sign-in hook below. In production, turn on Secure password change too, as
  [configuration](../../docs/self-hosting/configuration.md#turn-off-password-sign-in)
  says ([#441](https://github.com/docs-plus/docs.plus/issues/441)). The local
  `packages/supabase/config.toml` now sets `secure_password_change = true`. A
  running local stack takes it after a Supabase stop and start.

- **Supabase can refuse every password sign-in.** docs.plus does not use
  passwords. `packages/supabase/scripts/32-password-sign-in-hook.sql`, paired
  with the migration `20260928130000_reject_password_sign_in_hook`, adds
  `public.hook_block_password_tokens`. As the Custom Access Token hook, which
  every Supabase plan has, it refuses a token for a password sign-in with
  "Invalid login credentials". Google and email-link sign-in do not change.
  Confirm email must stay on. The operator turns the hook on, as
  [configuration](../../docs/self-hosting/configuration.md#turn-off-password-sign-in)
  says. It stays off on the local stack.

- **Outside development, `getErrorResponse` answers every 5xx with `Internal server error`.**
  The `code` is unchanged, and the server logs the original. A Prisma or
  Supabase message used to reach production `500` responses. A handler that
  calls `fail()` keeps its own fixed message, which never carries driver text.
  Five admin routes now answer a `500` with a fixed message and log the
  Supabase error. They are resend confirmation, toggle admin, list admins,
  list media storage and delete ghost account. The media storage export cap
  still answers `400` with its own message
  ([#413](https://github.com/docs-plus/docs.plus/issues/413)).

- **REST health checks are cached, and their bodies carry no error text.**
  Each database, Redis and Supabase check is cached for 5 s per process. A
  `/health` flood then costs at most one call per dependency every 5 s on
  each replica. A failed check no longer returns driver error text. The
  server logs the reason instead. The `rest-api` container healthcheck now
  reads `/health/database`, so a Redis stall no longer marks both replicas
  unhealthy and drops every `/api` route
  ([#405](https://github.com/docs-plus/docs.plus/issues/405)).

- **Service-role functions refuse `public`, `anon` and `authenticated`.** The
  Supabase migration `20261006130000_close_client_write_and_grant_gaps`
  revokes them. It also moves the three `28-ghost-accounts-audit.sql`
  functions into a migration. Production already held these revokes, so a
  fresh deploy now matches it
  ([#397](https://github.com/docs-plus/docs.plus/issues/397)).
- **Clients no longer update `channels` or write `workspaces`.** The same migration
  revokes UPDATE on `channels`, so the channel-wide mute is no longer
  client-writable. The per-user mute on `channel_members` is unchanged. It
  revokes INSERT and UPDATE on `workspaces`, and `join_workspace` is the only
  writer ([#401](https://github.com/docs-plus/docs.plus/issues/401),
  [#409](https://github.com/docs-plus/docs.plus/issues/409)).
- **A reply stays in its channel, and Bookmarks show only readable
  messages.** `set_replied_message_preview` refuses a parent from another
  channel. `get_user_bookmarks` returns only messages the caller can read.
  Clients no longer write `message_bookmarks`; the bookmark RPCs do. The
  same migration carries all three
  ([#410](https://github.com/docs-plus/docs.plus/issues/410)).
- **A Private document's chat opens only for its owner.** The Supabase
  migration `20261008130000_private_document_chat_gate` adds
  `public.document_access`, a copy of the Private flag and the owner. Chat
  reads, sends, edits, media, read receipts, `join_workspace`, notifications
  and unread counts check it. A missing row means public. The same migration
  makes `purge_document_footprint` delete the row, so a purged document leaves
  no Private flag or owner behind. A restore of a Private document writes the
  row first, so a restore after a partial purge does not open its chat. A
  failed write answers `503`, and the document stays in Trash.
  `PUT /api/documents/:docId` and `PATCH /api/admin/documents/:id` write the
  row with the service role on every Private change. A failed write answers
  `503 SERVICE_UNAVAILABLE` on the PUT and `500` on the admin route, so the
  caller can retry. Both failures fail closed. When Private turns on, the row
  is written before the Prisma write, so a failed write leaves the document
  public and changes nothing. When Private turns off, the row is written after
  the Prisma write, so a failed write leaves the chat closed. If the Prisma
  write fails after the row write, the chat stays closed on a public document.
  A retry that carries `isPrivate` repairs either case. The backfill does not.
  Apply `20261006130000_close_client_write_and_grant_gaps` first, because the
  bookmark panel gate lives there. Then apply this migration, deploy this
  server, and run `scripts/backfill-document-access.ts`, as Migration steps 4
  to 6 say. Until the backfill runs, Private documents' chat stays open
  ([#396](https://github.com/docs-plus/docs.plus/issues/396)).
- **A picked chat mention notifies the user it was picked for.** A username
  change no longer sends it to the next holder of that name. A typed `@name`
  still notifies the current holder of that name. The Supabase migration
  `20261009120300_resolve_mentions_by_user_id` carries the fix. Apply it
  before this deploy (Migration step 4) ([#415](https://github.com/docs-plus/docs.plus/issues/415)).
- **A local media purge refuses an id that is not one path segment.** On a
  server with `PERSIST_TO_LOCAL_STORAGE=true`, a crafted document id could
  reach another document's media folder, or a folder outside the storage root.
  The purge now logs a warning and deletes nothing for such an id. The
  WebSocket room name and `PUT /api/documents/:docId` now refuse an id outside
  `[A-Za-z0-9_-]`, 1 to 100 characters. The PUT answers `400`, and the
  WebSocket counts `ws_auth_rejections_total{reason="invalid-document-id"}`
  ([#426](https://github.com/docs-plus/docs.plus/issues/426)).
- **A signed-in WebSocket closes when its access token expires.** At the
  token's `exp`, the server closes the socket with code `4408`. The webapp
  reconnects with a fresh token, so `onAuthenticate` checks the identity again.
  In production, a token already past `exp` is refused like an invalid one.
  Each signed-in tab
  reconnects about once per token lifetime, which is 1 hour by default
  ([#430](https://github.com/docs-plus/docs.plus/issues/430)).
- **Production jobs run only from `main`, and Traefik reads a copy of its config.**
  A manual `CI/CD Production` or `CI/CD Observability` run from another
  branch now skips every job on the production runner. `docker-compose.prod.yml`
  mounts Traefik's config from `${TRAEFIK_CONFIG_DIR:-./scripts/traefik}`. The
  production deploy copies `scripts/traefik/` to
  `/opt/projects/prod.docs.plus/.deploy/traefik` before `up -d traefik redis`. Set
  `TRAEFIK_CONFIG_DIR=/opt/projects/prod.docs.plus/.deploy/traefik` in the host
  `.env` before that deploy. Traefik then recreates once, so deploy in a quiet
  window. Staging keeps the default. A self-hoster copies `scripts/traefik/`
  outside the clone and sets `TRAEFIK_CONFIG_DIR` to that copy, as
  [install step 4](../../docs/self-hosting/install.md#4-point-your-domains-at-the-server)
  says ([#437](https://github.com/docs-plus/docs.plus/issues/437)).
- **Monitoring containers get less access
  ([#443](https://github.com/docs-plus/docs.plus/issues/443)).** Alloy no
  longer mounts the Docker socket. It reads the Docker API through
  `docker-socket-proxy`, with GET only and events off. A tmpfs hides the host
  socket from node-exporter. `postgres-exporter` reads `POSTGRES_EXPORTER_DSN`,
  a read-only `pg_monitor` login, when it is set. Otherwise it falls back to
  `DATABASE_URL`.
- **The ghost-account delete checks each account again before it deletes
  ([#412](https://github.com/docs-plus/docs.plus/issues/412)).**
  `DELETE /api/admin/audit/ghost-accounts/:id` answers `409` when the user
  signed in after the list loaded, is an admin, or does not exist. A non-uuid
  id answers the house `400`. The bulk delete counts a refused id under `failed`.
  A failed impact read or admin read now deletes nothing. Before, a failed
  impact read could fall through to a hard delete. Revoking admin access is one
  locked call to `public.admin_revoke_admin`, so two revokes at the same moment
  cannot leave zero admins. See Migration.
- **A soft delete clears the public profile
  ([#427](https://github.com/docs-plus/docs.plus/issues/427)).** When a
  ghost-account delete keeps the row, it now clears the name, photo, bio and
  links. It sets the username to `deleted_` plus the first 12 hex characters
  of the id, and removes the user's `user_avatars` objects. Messages keep their
  author, who shows the placeholder name and the default avatar.
- **Owner and author profiles no longer carry `status`
  ([#434](https://github.com/docs-plus/docs.plus/issues/434)).** This covers
  the `ownerProfile` on `GET /api/documents/:docName`, the documents list
  `owner`, and the `history.list` profiles. Anyone could read the first of
  these without signing in. No client read the field.

### Removed

- The SendGrid provider. `SENDGRID_API_KEY` stays in the schema only so that
  a leftover key reads `invalid`.
- `SMTP_FROM_NAME`. Nothing ever read it, so its removal changes nothing.
- The `noreply@docs.plus` fallback sender.

- `latestSnapshot` from the `history.list` reply. It carried the head version's
  snapshot. The head now loads through `history.watch`, like every other
  version.

### Documentation

- Add **Sign-in mail (Supabase Auth)** to
  [docs/self-hosting/configuration.md](../../docs/self-hosting/configuration.md).
  It lists the dashboard SMTP settings, the minimum interval, the rate limit,
  the OTP expiry and the branded templates. Without custom SMTP, Supabase sends
  about 2 sign-in mails an hour ([#425](https://github.com/docs-plus/docs.plus/issues/425)).

- Record the changes route in [API.md](./API.md), with its window semantics, both
  response shapes, the status table and the section-matching rules. The limits are
  stated rather than omitted. A formatting-only edit reports a null magnitude. A
  caller that rotates every `toc-id` defeats pairing. Request examples live in
  [scripts/documents.http](./scripts/documents.http).
- Record the Favorite route and owner-list `isFavorite` in [API.md](./API.md). The
  required-token list in [docs/api/authentication.md](../../docs/api/authentication.md)
  now includes favorite and unfavorite.
- Record Markdown import media in [API.md](./API.md). A lone media URL, or a
  provider address written as an image, becomes a player node that `PATCH /content`
  accepts. Picture size stays empty on that JSON.
- Record `preview`, `lastOpenedAt`, `lastOpenedAt_desc`, and
  `POST /api/documents/:documentId/opened` in [API.md](./API.md). Owner Trash
  includes `preview`.
- Document the MCP connector for users and for developers, in
  [docs/mcp/README.md](../../docs/mcp/README.md) and
  [docs/mcp/reference.md](../../docs/mcp/reference.md).
  [docs/self-hosting/configuration.md](../../docs/self-hosting/configuration.md)
  says how to turn on the Supabase OAuth server. It also says how to run the
  Supabase script that refuses a connected app's token.
  [docs/api/authentication.md](../../docs/api/authentication.md) says that the
  docs.plus server accepts a connected app's token only at `/api/mcp`. The
  user guide starts with Settings → Connected apps, where a person connects
  and disconnects each app.

### Internal

- One document access rule, `decideDocumentAccess` in
  `src/lib/documentAccess.ts`, serves the REST conversion routes.
- Removed `queue.test.ts` and `worker.test.ts`. They compared constants they
  set themselves and imported no source.

- **The document-changes route now has a real-infrastructure end-to-end script.**
  `bun run test:e2e:document-changes` boots both entry points against Postgres and
  Redis, then drives its assertions over five scenarios. Those are a real edit cycle,
  an empty window, an unstamped baseline, the auth and tombstone gates, and the anchor
  a window actually used. It also pins the two failures no unit test reaches. A
  snapshot that will not decode answers `500`. A `since` before every surviving row
  answers a null baseline rather than an error. A step in `backend-ci.yml` runs the
  script on every backend change.

## [2.0.1] — 2026-08-31

**An operator release.** No route contract changes and no API surface changes. This entry
names runtime behaviour, the image, and one test correction. webapp and hocuspocus share
`2.0.1`. This package is private and is not published to npm.

### Fixed

- **A crashed process now exits `1`.** All three entrypoints routed `uncaughtException` into
  `shutdown()`, whose success path ended at `process.exit(0)`, so a crash reported success.
  Docker's restart policy and `concurrently --kill-others-on-fail` both key on the exit
  code, so neither reacted. `shutdown()` now takes an exit code. The `SIGINT` and `SIGTERM`
  handlers are wrapped, because a bare handler receives the signal name and it would land
  in that parameter. A clean `SIGTERM` still exits `0`.

### Changed

- **The production image no longer stamps ownership with a recursive `chown`.** That
  rewrites every inode, so Docker stored a second full copy of the tree — 1.91 GB in one
  layer, and 125.3 s of every production build. `COPY --chown` writes ownership as each
  layer lands. Only the media write path is stamped, because `storage.local.ts` resolves
  `./temp/<plugin>` against the working directory the entrypoint sets. `node_modules` and
  the generated Prisma client now stay root-owned and read-only to the runtime user.
- **The production install is scoped with `--filter '@docs.plus/hocuspocus'`.** A bare root
  install resolves every workspace member, so the image shipped two Next.js versions, four
  `@next/swc` native binaries, `react-icons`, `@emoji-mart/data` and `typescript` — about
  950 MB that REST, the collaboration server and the worker never import. The image is
  961 MB on the production host, down from 5.67 GB.
- **The Bun floor is `1.4.0`.**

### Tests

- `tests/integration/worker.test.ts` awaits real events instead of fixed sleeps. It held
  5,500 ms of `Bun.sleep` in a file costing 5,733 ms. The shutdown case slept two seconds
  and then asserted the exit code, so a correct process whose drain took longer failed.
  It now awaits the subprocess exit and polls for readiness. The suite falls from 7,952 ms
  to 3,117 ms at 578 pass and 0 fail. **The runtime is not the cause** — on the unchanged
  tests Bun 1.3.14 took 7,256 ms and Bun 1.4.0 took 7,952 ms.

### Notes

- **The metascraper `5.50.6` pin stays.** An attempt to drop it failed deploy `33365858244`
  in Backend E2E with `TypeError: require() async module` on Bun 1.4.0. Four separate local
  checks passed before it shipped and every one was wrong. See `AGENTS.md` §Dependencies
  for the list, and do not re-attempt the drop from a laptop.

## [2.0.0] — 2026-08-26

**First stable tag of hocuspocus after the Etherpad years and the `2.0.0-beta.*` line.** webapp and hocuspocus share `2.0.0`. Admin stays `1.0.0`. This package is private and is not published to npm.

### Highlights

- **Persist is eventual.** Durable store waits 10 s idle, or 60 s while typing continues. The pad status chip is a 300 ms local timer. The version row is durable after the worker publishes `document:saved`.
- **Private is owner-only.** REST slug read and the WebSocket room share `resolvePrivateAccess`. Anonymous or ownerless-private → `sign-in-required`. Signed-in non-owner → `denied`.
- **Versions and restore.** The versions routes list, read, checkpoint, restore, delete, and diff a version. The pad Restore button sends `history.revert`. Conversion writes no document content.
- **Three processes, narrow public edge.** REST, collaboration, and the persist worker. Traefik publishes `/api`, `/health`, and the collaboration `/websocket` route. OpenAPI and the internal listener stay inside the network.
- **Draft identity.** A new slug derives `documentId` from the slug and epoch. The first edit anchors the metadata row.
- **Service-role writes name the operation.** Content and version writes need the service-role bearer. Claim columns stay `null`. `trigger` carries the meaning.

### Breaking

- Store pads as Hocuspocus/Yjs snapshots. Etherpad is gone from this package.
- Run three processes: REST (`start:rest`), WebSocket (`start:ws`), and worker (`start:worker`).
- Require the persist worker. Without it, store jobs pile up in Redis and no version row is written. A job waiting in the queue keeps its payload, because the WebSocket process re-arms the key every 10 minutes.
- Require the flat heading schema. Nested heading history must run `migrate:nested-to-flat` first.
- Require camelCase media node names. Legacy PascalCase rows need `migrate:media-node-names`.
- Gate Private to the owner only. Signed-in non-owners get `denied`.
- Drop the first-claimer arm. Flipping Private no longer writes `ownerId`.
- Gate owned metadata `PUT` to the owner. Every other caller gets `403`.
- Require `Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>` on every content and version route.
- Address content by `documentId` only. Never by slug.
- Reject a heading-less `replace` with `422`. Documents stay title-first.
- Require `ownerId` on list to match JWT `sub`. Missing token → `401`. Mismatch → `403`.
- Refuse user-JWT `content` or `ownerId` on create. Both need the service-role key.
- Soft-deleted documents refuse new WebSocket joins.
- Keep anonymous sign-in off. Anonymous or ownerless Private rooms hit `sign-in-required`.

### Migration

**Nested → flat headings.** Snapshot Postgres. From `apps/hocuspocus.server`:

```bash
bun run migrate:nested-to-flat:dry
bun run migrate:nested-to-flat
```

Keep `ENABLE_SCHEMA_MIGRATION=true` through the window, then turn it off.

**Media node names.** Deploy the 2.0 camelCase extension first. Snapshot Postgres. See [migrate-media-node-names.md](./docs/migrate-media-node-names.md).

```bash
bun run migrate:media-node-names:dry
bun run migrate:media-node-names
```

Re-run `:dry` until it reports zero rows. Then turn `ENABLE_SCHEMA_MIGRATION` off.

**Self-host / deploy.** Run `bun run prisma:migrate:deploy` first, and let it finish before any process starts. `DocumentPurgeTombstone` must exist, or every handshake that finds no metadata row is denied, which is the new-pad flow. Then start worker, then WebSocket, then REST. All three must stay up.

**Private / ownership.** Do not expect a Private flip to mint an owner. Backfill `ownerId` before sealing ownerless rows.

**If you consume the API.** Read [API.md](./API.md). A content `PATCH` `200` means applied and queued, not a durable Postgres commit.

### Added

- Add document REST: create, list, slug read, metadata, trash, restore, duplicate, and purge.
- Add `GET` and `PATCH /api/documents/:documentId/content` with `mode=replace` or `append`.
- Forward each PATCH to the collaboration process on the internal hop.
- Serve `/metrics` and the internal service-role write endpoints on the collaboration process's own listener. It binds `HOCUSPOCUS_INTERNAL_HTTP_PORT` (default `4003`) and `HOCUSPOCUS_INTERNAL_HTTP_HOST` (default `0.0.0.0`). Traefik never routes it, and REST reaches it over `HOCUSPOCUS_INTERNAL_URL`.
- Cap each content body at 5 MiB, 50 000 nodes, and 100 nesting levels.
- Add versions REST: list, checkpoint, read, block diff, delete, and restore. Service-role only.
- Add WebSocket ops `history.list`, `history.watch`, and `history.revert`.
- Stamp version rows with `trigger`, `triggeredBy`, and `contributors`.
- Record per-range authorship on live edits. Diff responses join `clientIds` to profiles at read time.
- Add `GET /api/documents/:documentId/export` for `docx`, `md`, and `odt`.
- Add `POST /api/documents/:documentId/import` for `docx` and `md`. Import returns Tiptap JSON only.
- Accept the service-role key or a user token on conversion. Apply the same privacy and lock checks as the pad.
- Re-host Word-embedded images through the media route when `PUBLIC_RESTAPI_URL` is set.
- Cap imports at 10 MiB upload, 40 MiB inflated `.docx`, and 65 536 Markdown characters.
- Report import `warnings` for title promotion, a synthesized title, dropped media, and unsupported elements.
- Share `resolvePrivateAccess` and `resolveWsAccess` on REST and WebSocket.
- Live-seal a room over Redis when Private, Deleted, or Read-only changes. Deleted closes every connection. Private closes every non-owner. Read-only marks every non-owner socket read-only.
- Enforce read-only on the write path. Non-owners get `connectionConfig.readOnly = true`.
- Relay only `{ type: 'docTitle' }` on the default stateless arm, up to 64 KiB.
- Derive a draft `documentId` from slug and purge epoch.
- Record every purge in the `DocumentPurgeTombstone` table. The collaboration handshake now tells a purged document apart from one that never existed, and denies the purged one. That denial counts as `ws_auth_rejections_total{reason="purged"}`.
- Add owner-only duplicate of the latest Yjs snapshot.
- Add claim-check persist. The worker merges, strips, and then publishes `document:saved`.
- Add operator DLQ drain that re-enqueues stranded saves through the merge path.
- Add an hourly autosave prune job that thins old versions (`DOC_AUTOSAVE_RETENTION_DAYS`, default `30`). Add a soft-delete reaper (`DOC_DELETE_RETENTION_DAYS`, default `30`). Set either to `0` to turn it off.
- Add `scripts/backfill-strip-ghosts.ts` to erase recoverable deleted text from old rows.
- Add `document_store_rejections_total` so a swallowed fallback failure stays alertable.
- Answer `503` with code `AUTH_UNAVAILABLE` when Supabase token verification is unreachable. The code is distinct from `SERVICE_UNAVAILABLE`, so a caller can tell an auth outage from any other one.
- Serve OpenAPI 3.1 at `GET /openapi.json` and Swagger UI at `GET /docs`. Both stay off the public edge.
- Expose REST health probes at `/health`, `/health/database`, `/health/redis`, `/health/supabase`, and `/health/push`. Each answers `200` when healthy and `503` when not.
- Add collaboration readiness at `/health/ready` gated on Postgres.
- Gate the persist worker's `/health` on dequeue liveness. The check fails once the oldest waiting store job passes `STORE_QUEUE_MAX_WAIT_AGE_MS` (`120_000` ms), so a parked fetch loop can no longer report healthy.
- Serve one-click unsubscribe at `GET` and `POST /api/email/unsubscribe`. The `POST` arm is the RFC 8058 `List-Unsubscribe-Post` handler that mail clients call. The token is the only credential.
- Add the admin media-storage audit and stats for the signups trend, communication, and message types.

### Changed

- Treat a content `PATCH` `200` as applied and queued. It is not a durable database row.
- Keep GET content on the persisted head. Active browser edits can trail by the store debounce.
- Read the persisted head for export. Live unsaved edits are not in the file.
- Debounce durable store at 10 s idle, or 60 s while typing continues.
- Move Yjs decode and metadata strip off the WebSocket loop into the worker.
- Seal rooms on purge only. Soft-delete still flushes the close-time window.
- Thin unnamed autosave versions past `DOC_AUTOSAVE_RETENTION_DAYS` to one row per document per day. A name a person typed is exempt forever. The machine triggers `revert-backup` and `schema-migration` are not, so a very old restore stops being undoable.
- Clamp private rows out of any list without a verified owner scope.
- Return `404` for a soft-deleted slug. Never synthesize a draft under that slug.
- Ignore Private and Read-only on an ownerless row. Title stays open.
- Verify WebSocket identity with Supabase `getUser`. The room name is the Prisma `documentId`.
- Route email and push through pgmq → worker → BullMQ. There is no public `/api/push`.
- Stream media reads. Align the document media MIME allowlist with chat.
- Floor a `DO_STORAGE_MAX_FILE_SIZE` under 1 MB back to the 10 MB default, with a startup warning. A mis-set value can no longer brick pad media upload.
- Put rate-limit `429` on the house envelope with code `RATE_LIMIT_EXCEEDED`. The one limit is `RATE_LIMIT_MAX` (default `100`) per 15-minute window. Responses carry `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`. A `429` adds `Retry-After`. Health routes are exempt.
- Sample cron health every 60 s. Export queue, pgmq, and cron metrics from the worker.

### Fixed

- Stop a rejected `store()` from wedging the debouncer for the process lifetime.
- Merge raw then strip so deleted text inside a surviving parent does not return.
- Re-arm claim-check TTLs so a worker outage does not strand payloads.
- Remove soft-deleted DLQ entries instead of parking them for the reaper.
- Give the store dead-letter drain an `unresolved` disposition. An entry with no metadata row and no purge tombstone stays in the queue for an operator instead of being discarded.
- Stop a purged document from recreating via a close-time flush.
- Rehost duplicate media under the copy prefix. Forward-only for older copies. The server answers `413` when a source snapshot names more than `MAX_DUPLICATE_MEDIA_OBJECTS` (`32`) objects.
- Bump the slug epoch with the metadata delete so a purged slug cannot reuse the id.
- Check the retention window before the reaper purge calls the Supabase RPC and deletes media. A document that is no longer past retention is refused.
- Re-assert staleness inside the admin bulk stale delete. It runs the same predicate the stale list serves, so a slug that is no longer stale is reported back and left alone.
- Measure `.docx` zip inflation under a budget.
- Keep DOCX export image fetches on the media origin. Inline only PNG and JPEG.
- Wrap stray inline nodes on Markdown import so the result composes with `PATCH /content`.
- Key the rate limiter on client IP alone. A Redis store fault no longer 500s limited routes.
- Require a verified user for media upload. Gate upload on privacy, soft-delete, and read-only.
- Resolve outbound hosts before trusting them for link-metadata fetch.
- Resolve a push endpoint host on every send, and treat a failed lookup as unsafe. That refusal charges nothing against the device, so one resolver problem cannot deactivate a live subscription.
- Bound `history.list` per connection and `history.revert` per document.
- Make the published OpenAPI document match the routes it documents.

### Security

- Reject invalid or expired JWTs in production at `onAuthenticate`.
- Stop the default stateless arm from forwarding client-chosen envelopes.
- Enforce Private from authoritative metadata on REST and WebSocket.

### Removed

- Remove the Etherpad application from this package.
- Drop the first-claimer arm that wrote `ownerId` on the first lock flip.
- Drop dead `history.prev` and `history.next` stateless branches.
- Remove `/api/email/send`. Generic send is service-role only.

### Documentation

- Keep the public contract in [API.md](./API.md) and [docs/api](../../docs/api).
- Document environment variables in [ENV.md](./ENV.md).
- Document the media-name migration in [migrate-media-node-names.md](./docs/migrate-media-node-names.md).
- Add an operator runbook at [`docs/RUNBOOK-backend.md`](../../docs/RUNBOOK-backend.md). It covers four Grafana alerts, and each of those alerts links to it through a `runbook_url` annotation.

---

## Pre-`2.0` history

This package shipped as `2.0.0-beta.103` with the webapp. There is no earlier hocuspocus changelog. Operator notes from the beta line land in this `2.0.0` entry. The package descends from the `backend/` directory of the first commit, `5af33c42e`, dated 2022-09-20. It has used Hocuspocus with Prisma and Postgres since then.

---

[Unreleased]: https://github.com/docs-plus/docs.plus/compare/v2.3.0...HEAD
[2.3.0]: https://github.com/docs-plus/docs.plus/releases/tag/v2.3.0
[2.2.0]: https://github.com/docs-plus/docs.plus/releases/tag/v2.2.0
[2.1.0]: https://github.com/docs-plus/docs.plus/releases/tag/v2.1.0
[2.0.1]: https://github.com/docs-plus/docs.plus/releases/tag/v2.0.1
[2.0.0]: https://github.com/docs-plus/docs.plus/releases/tag/v2.0.0
