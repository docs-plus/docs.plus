# Hybrid email invites and role-scoped invite links

Status: Accepted · Date: 2026-12-07

## Context

Four-tier document access (`DocumentGrant`) lets an owner or `Full access` manager control access for known user IDs, but sharing needs two entry paths:

1. Direct invitations to people by email address, whether or not they have a docs.plus account yet.
2. Shareable invite links for `edit`, `comment`, or `view` access on `Invite only` or restricted public documents. Tokens stay out of query strings and server logs.

## Decision

### 1. Domain-separated HMAC tokens in URL fragments

Invite tokens are stateless signatures over database row UUIDs, keyed by `INVITE_LINK_SECRET` (at least 32 characters; missing secret fails closed with `503`):

- Role-scoped invite links: `dpi_<linkId>.<base64url(HMAC-SHA256("dpi:" + linkId, secret))>`
- Direct email invites: `dpe_<inviteId>.<base64url(HMAC-SHA256("dpe:" + inviteId, secret))>`

Tokens ride strictly in `/invite#<token>` URL fragments so browsers never send them in `Referer` headers or proxy access logs. Verification checks canonical base64url encoding, exact 32-byte decoded digest length, and `crypto.timingSafeEqual`, and strictly separates `dpi:` and `dpe:` domains.

### 2. Role-scoped invite links (`DocumentInviteLink`)

- Never grant `Full access` (enforced by Zod and Postgres `CHECK ("role" <> 'full')`).
- Offer only roles strictly above the document's `generalAccess` floor. Widening `generalAccess` revokes active invite links that fall at or below the new floor inside the locked transaction, and preview and redeem also refuse links at or below the current floor.
- Enforce one live link per `(documentId, role)` via a partial unique index `WHERE "revokedAt" IS NULL`.
- Bounded expiration: `1`, `7` (default), or `30` days.
- Removing a collaborator stamps `DocumentGrant.revokedAt`. Any link created on or before `revokedAt` cannot re-admit that user; resetting the link mints a new row with a newer `createdAt` that can.
- Redemption acquires `pg_advisory_xact_lock` in strict order: `doc-access` before `doc-grant`. It writes the Supabase grant mirror fail-closed before Postgres and keeps higher or equal grants (`already-granted`). Trashed or purged documents return `410 DOCUMENT_UNAVAILABLE`.

### 3. Hybrid direct email invites (`DocumentEmailInvite`)

- `POST /api/documents/:documentId/invites/email` accepts up to 10 addresses per request. It enforces a fail-closed limit of 30 recipient emails per hour and 50 open pending invites per document.
- Addresses pass house regex and bounded DNS MX validation (chunks of 5, 5-second total deadline) and hard-bounce / complaint suppression checks against `public.email_bounces`.
- Verified existing accounts receive an instant `DocumentGrant` and Supabase mirror row without creating a pending invite.
- Unregistered addresses create a 14-day `DocumentEmailInvite` enforced by a partial unique index `WHERE "acceptedAt" IS NULL AND "revokedAt" IS NULL`.
- BullMQ jobs carry `inviteId` and display metadata only — never raw `dpe_` tokens. `hocuspocus-worker` derives the `dpe_` HMAC inside `buildEmailMessage` at render time so Redis queues and dead-letter queues never store bearer secrets.
- `Full access` email invites require an exact verified email match (`confirmMismatch` is forbidden and returns `403 EMAIL_MISMATCH_FORBIDDEN`). Lower roles (`edit`, `comment`, `view`) return a structured `email-mismatch` prompt that the recipient may explicitly confirm.

### 4. Fail-closed rate limits and per-document MCP AI policy

- Abuse-sensitive invite routes use fail-closed `createRateLimitPolicy` (`apps/hocuspocus.server/src/lib/rateLimitPolicy.ts`) over Redis and return `503` when Redis is unavailable. Limits are `preview` 30/min/IP, `redeem` 10/min/user, `reset` 10/hr/doc, `email` 30 recipients/hr/caller, and `resend` 1/5 min/invite.
- Only the owner updates `DocumentMetadata.agentAccessPolicy` (`owner_only`, `collaborators_edit`, `read_only`, `disabled`) through `PUT /api/documents/:documentId/settings`. `/api/mcp` enforces it with JSON-RPC `isError: true` refusals, never HTTP `403`. MCP chat posts stamp server-only `metadata: { via_agent: true }`.

## Alternatives

**Storing raw invite tokens or signed URLs in Postgres or BullMQ.** Rejected. A database dump, Redis snapshot, or DLQ inspection would expose live bearer tokens.

**Allowing `confirmMismatch` on `Full access` email invites.** Rejected. Forwarding a `Full access` email would behave like a bearer `Full access` link, undermining the ban on `Full access` invite links.

**Fail-open rate limits (`toolBudget.ts`).** Rejected. During a Redis outage, preview enumeration or email invite spam would run unthrottled.

## Consequences

- `INVITE_LINK_SECRET` must be provisioned identically on `rest-api` and `hocuspocus-worker` before enabling invite routes.
- Preview answers one uniform `404` with `Cache-Control: no-store` for every invalid, expired, revoked, accepted, or trashed token.
- `GET /api/documents/:documentId/people` scopes active `inviteLinks` and `pendingEmailInvites` strictly to `Owner` and `Full access` callers.
