# WebSocket

How to connect a Yjs client to a document room, and what the server checks when you do. For the REST surface, see [API overview](README.md).

This page covers connecting, access and the version history messages. It does not describe the Yjs wire protocol, which is Hocuspocus and is documented upstream.

## What it is

The collaboration process listens on port `4001` and speaks the Hocuspocus protocol over Yjs. It is how the editor stays in sync, and it is a separate process from the REST API on port `4000`.

Use it when you want live changes. Use the REST content routes when you want to read or write once from a server.

## Connect

```ts
import { HocuspocusProvider } from '@hocuspocus/provider'

const provider = new HocuspocusProvider({
  url: 'ws://localhost:4001',
  name: '<DOCUMENT_ID>',
  token: async () =>
    JSON.stringify({
      accessToken: await getAccessToken(),
      slug: '<SLUG>',
      deviceType: 'desktop'
    })
})
```

Two values and one function to replace. `<DOCUMENT_ID>` is the 19-character id from a document read or a create call — see [Quickstart](quickstart.md). `<SLUG>` is that document's slug. `getAccessToken()` stands for your own code that returns a current Supabase access token for the signed-in person.

Locally the URL is `ws://localhost:4001`. On a deployed server, use the webapp's `NEXT_PUBLIC_PROVIDER_URL` value. See [Webapp and admin build values](../self-hosting/configuration.md#webapp-and-admin-build-values).

**Pass `token` as a function.** The server closes a signed-in socket with code `4408` when its access token expires. The provider then reconnects and calls `token` again. A fixed string resends the expired token. In production, the server refuses a token that is already past its expiry.

Install the provider with Bun:

```bash
bun add @hocuspocus/provider yjs
```

## The room name is the document id

`name` is the room, and it must be the `documentId`. It is not the slug. A name with a character outside `[A-Za-z0-9_-]`, or longer than 100 characters, is refused.

The token also carries a `slug`, and the server uses it for context only. Authorisation reads the room name, never the id inside the token. So a client cannot reach another document by changing the token.

Next step: resolve the id once through `GET /api/documents/<SLUG>` and store it. Do not derive a room name yourself.

An unknown slug returns `200` with a draft, not `404`. A draft has no `id` or `createdAt`. Treat that as a mistyped slug.

## Anonymous connections

A public document accepts a connection with no token at all. That is deliberate — it is how a visitor reads and edits a public document without signing in.

Send a token when you have one. It is what gives the change an author, so version history can name who wrote what. Restore (`history.revert`) also needs that token and a writable connection. A visitor may read history. A visitor cannot restore.

## Invite only documents and four-tier access

Each document has a `generalAccess` floor (`edit`, `comment`, `view`, or `invite`) and optional per-user `DocumentGrant` roles (`full`, `edit`, `comment`, `view`). On connect, `onAuthenticate` loads metadata, purge tombstones, and the caller's active grant in one SQL query. Effective access is `max(generalAccess, personalRole)`.

When a document is **Invite only** (`generalAccess = 'invite'`), only its owner and signed-in collaborators with an active grant may connect. Anonymous visitors and ungranted signed-in callers are refused.

Two fail-closed rules stay intentional. An Invite only document with no owner refuses everyone. When the server cannot look up metadata or grants, it refuses rather than assuming the document is public. Next step: treat an access refusal as final, and do not retry it like a network drop.

## Read-only connections and live close codes

Hocuspocus keeps `authorizedScope` binary. Connections with effective role `owner`, `full`, or `edit` connect read-write. Connections with `comment` or `view` connect read-only: you receive updates, and document writes do not apply. Chat posting permissions are enforced separately in Supabase RLS.

Two custom close codes handle live access changes while a socket is open:

- **`4409` (`Document access removed`):** Preceded by stateless `{ "type": "accessRemoved" }`. Sent when a document moves to Invite only without keeping the caller or when an Invite only grant is revoked. Clients stop reconnecting and wipe local IndexedDB state.
- **`4410` (`Document access changed`):** Sent when a caller's role or general access changes without eviction. Clients reconnect, re-authenticate, and refresh document metadata.

Two stateless messages do not close the socket:

- **`settings`:** The owner changed a sharing switch. It carries `agentAccessPolicy`, `disableViewerExport` or `allowVisitorCopy`.
- **`draftSlug`:** The link name of a new draft was taken, so the first edit saved another one. It carries the new `slug`.

A server can also cap the sync bytes that one connection sends in 60 seconds. Over the cap, the socket closes with code `1008`. The cap is off unless the operator sets [`WS_SYNC_BUDGET_BYTES`](../../apps/hocuspocus.server/ENV.md#sync-byte-budget).

Next step: read `generalAccess` and `effectiveRole` from the REST metadata response so your interface locks editing before anyone types.

## Version history messages

History travels over the same socket as stateless messages. The client sends `{ msg: 'history', type, … }`. The server answers only that connection, with `{ msg: 'history.response', type, response }`.

| `type`            | You send                                   | `response`                                                                             |
| ----------------- | ------------------------------------------ | -------------------------------------------------------------------------------------- |
| `history.list`    | `beforeVersion?`, `since?`                 | `{ versions, hasMore, nextBefore?, beforeVersion?, anchor?, profiles, clientAuthors }` |
| `history.watch`   | `version`                                  | That version with its Yjs bytes, or `null`                                             |
| `history.revert`  | `version`                                  | `{ restoredFrom, backupVersion }`                                                      |
| `history.section` | `mode` (`changed-toc` \| `heading-status`) | Changed heading IDs or one heading's last-change status since `since`                  |

Every list and watch reply, success or failure, repeats the `since`, `version` and `beforeVersion` you sent. They sit at the top level of the frame, beside `response`. Use them to match a reply to its request.

A failure carries `error: 'history_failed'` and may carry `reason`. An unknown `type` is refused the same way.

On `history.revert`, `reason` is one of `unauthorized`, `read-only`, `not-found`, `invalid-content`, `persist-failed`, `draft-document` or `rate-limited`. Restore allows one call per document every 2 seconds. A call inside that window fails with `reason: 'rate-limited'`.

`versions` is one page of 50, newest first. A row saved by a connected AI app has its name in `viaApp`, or `AI` when the author hides the name. To read the next page, pass `nextBefore` back as `beforeVersion`. An older page also carries that `beforeVersion` inside `response`.

On a first page sent with `since`, `anchor` is the newest version at or before that instant, else the oldest version. It is not added to `versions`, but it can repeat a row that `versions` holds.

Each connection has a rate limit on list and watch requests. A request over it fails with `reason: 'rate-limited'`.

## Ports, and what not to connect to

| Port   | Process              | For you?                                                                                        |
| ------ | -------------------- | ----------------------------------------------------------------------------------------------- |
| `4000` | REST API             | Yes — not published on a deployed server; connect through the proxy on `443` under `/api`       |
| `4001` | Collaboration socket | Yes — not published on a deployed server; connect through the proxy on `443` under `/websocket` |
| `4002` | Worker health        | No                                                                                              |
| `4003` | Internal listener    | No — never routed publicly                                                                      |

Port `4003` carries service-role write endpoints and metrics. Its internal routes need the service-role key, but `/metrics` has no check. Next step: never expose it through a reverse proxy.

## Where to go next

- [Quickstart](quickstart.md) — resolve a `documentId` and write content over REST.
- [Hocuspocus documentation](https://tiptap.dev/hocuspocus/introduction) — the wire protocol and the provider options.
