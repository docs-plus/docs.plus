# Four-tier document roles and orthogonal grant resolution

Status: Accepted · Date: 2026-12-07

## Context

Previously, `DocumentMetadata` stored only two booleans: `isPrivate` and `readOnly`. That model could not share an Invite only document with chosen collaborators. It also could not separate `Can comment` from read-only `Can view` chat, or delegate access management without transferring ownership.

## Decision

Documents now carry a four-level `generalAccess` enum: `edit`, `comment`, `view`, and `invite`. Per-user grants live in `DocumentGrant` with a four-level `role` enum: `full`, `edit`, `comment`, and `view`.

Every backend surface resolves access through one pure function, `resolveDocumentAccess`:

- Rank order: `none (0) < view (1) < comment (2) < edit (3) < full (4) < owner (5)`.
- Formula: `effectiveRole = max(generalFloor, personalRole)`.
- Deleted rows and purged tombstones return `not-found`.
- Invite only documents require a signed-in owner or an active grant (`revokedAt IS NULL` and not expired).
- Lower stored grants stay intact beneath wider link access so returning to Invite only restores prior collaborator roles.

Legacy columns stay in strict lockstep on every write:

- `edit` maps to `isPrivate: false, readOnly: false`.
- `comment` and `view` map to `isPrivate: false, readOnly: true`.
- `invite` maps to `isPrivate: true, readOnly: false`.

Existing `readOnly = true` public rows migrate to `comment` so active open chatrooms remain writable. Active grants are capped at 200 per document. `Full access` can manage grants up to `full`, but cannot change the owner, widen general access, or view the owner-only `visitors` list.

Hocuspocus `authorizedScope` remains binary: `read-write` for `owner | full | edit` and `readonly` for `comment | view`. Chat posting enforcement lives in Supabase RLS instead of WebSocket sync frames.

## Alternatives

**Personal grant overrides general access.** Rejected. A person granted `Can view` on a public `Can edit` document would hold fewer rights signed in than signed out.

**Migrating legacy `readOnly = true` rows to `view`.** Rejected. Existing read-only pads allowed visitors to discuss the document in heading chat; migrating to `view` would silently break those rooms.

**Adding deferred v2.5.0 schema fields now.** Rejected. Fields for access requests, viewer export restrictions, and invite link metadata ship in the PRs that use them.

## Consequences

All access paths — REST slug read, WebSocket auth, media, duplicate, conversion, hovercard, MCP reads, pad links, and notifications — share one resolver.

Responses on `GET /api/documents/:docName` always carry `generalAccess`, `effectiveRole`, and `storedGrantRole`. Older clients still read `isPrivate` and `readOnly` cleanly during rolling deploys.
