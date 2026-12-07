# Two-database fail-closed access mirroring and live WebSocket re-scoping

Status: Accepted · Date: 2026-12-07

## Context

`DocumentMetadata` and `DocumentGrant` live in the Hocuspocus Prisma database. Heading chat tables, notifications, media buckets, and RLS policies live in Supabase Postgres. Collaborators also hold long-lived Hocuspocus WebSocket rooms open across role changes and revocations.

Without a synchronized mirror and live socket close codes, revoked users could keep reading chat or stay attached to an open CRDT room. Adding a second SQL query to WebSocket auth would also double connection-pool pressure against `DB_POOL_SIZE=5`.

## Decision

**Mirror every owned document and active grant.** Hocuspocus mirrors every owned document (`ownerId IS NOT NULL`) into Supabase `public.document_access`, including `general_access` and `is_deleted`. It mirrors every active grant into `public.document_access_grants`.

**Serialize grant writes with Postgres advisory locks.** Grant mutations run inside Prisma transactions guarded by `pg_advisory_xact_lock`. Document-level transitions take `doc-access:<documentId>` before any per-user `doc-grant:<documentId>:<userId>` lock to prevent deadlocks and enforce the 200-grant cap atomically.

**Order cross-database writes fail-closed.**

- Narrowing general access or switching to Invite only upserts `document_access_grants` and updates `document_access` before committing Prisma.
- Grant revocations (`DELETE /grants/me` and `DELETE /grants/:userId`) delete the Supabase `document_access_grants` row before stamping `revokedAt` in Prisma.
- Widening general access updates Prisma first, then updates the Supabase mirror.
- Revocations and Invite only transitions stamp `left_at` on both `workspace_members` and `channel_members` for removed users.
- Any access-narrowing transition calls `forgetPadCards` to invalidate cached link previews.

**Keep WebSocket auth to one SQL query.** `loadWsDocumentAccess` joins `DocumentMetadata`, `DocumentPurgeTombstone`, and `DocumentGrant` in a single `$queryRaw` call.

**Separate eviction from role shifts on live sockets.**

- Access removal sends stateless `{ "type": "accessRemoved" }` and closes targeted or unkept sockets with code `4409`. Clients stop reconnecting and wipe IndexedDB.
- Role or general-access shifts without eviction close affected sockets with code `4410` (`Document access changed`). Clients reconnect, re-authenticate, and refresh metadata.

## Alternatives

**Moving `DocumentGrant` exclusively into Supabase.** Rejected. Every REST and WebSocket hot path already queries Prisma; cross-database reads on `onAuthenticate` would add network hops and fail on Supabase outages.

**Second Prisma query for `DocumentGrant` in `onAuthenticate`.** Rejected. Under reconnect storms, two queries per socket would exhaust `DB_POOL_SIZE=5`.

**Using one close code for eviction and role shifts.** Rejected. Evicted clients must stop reconnecting and clear local caches, while role-shifted clients must reconnect smoothly.

## Consequences

Concurrent grant and revoke requests on the same `(documentId, userId)` serialize cleanly and leave both databases aligned. A Supabase mirror failure aborts the Prisma transaction with `503 SERVICE_UNAVAILABLE` rather than leaving chat open after revocation.

Grant expiration timers on live sockets are deferred until grant expiration UI ships.
