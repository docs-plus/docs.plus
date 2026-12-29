# Authentication

Which credential your call needs, which header carries it, and which calls a browser can never make. For the base URL and the response shape, see [API overview](README.md).

This page covers the REST API. For the collaboration socket, see [WebSocket](websocket.md).

## Three credentials

docs.plus authenticates against your own Supabase project. There is no separate docs.plus account system, and there are no API keys to mint.

| Credential        | Where it comes from                                   | Header                                              |
| ----------------- | ----------------------------------------------------- | --------------------------------------------------- |
| User access token | Supabase Auth, after a person signs in                | `Authorization: Bearer <jwt>` or `token: <jwt>`     |
| Service-role key  | Your Supabase project settings                        | `Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>` |
| Admin token       | A user token whose subject has a row in `admin_users` | `Authorization: Bearer <jwt>`                       |

Replace `<jwt>` with the access token Supabase returns for a signed-in user. Replace `<SUPABASE_SERVICE_ROLE_KEY>` with the service-role key from your Supabase project settings.

A connected app, such as Claude or ChatGPT, holds a fourth kind of token, for `/api/mcp` only. See [What each credential can call](#what-each-credential-can-call).

A user token can go in `Authorization: Bearer <jwt>` or in a `token` header. Both work on every route that takes a user token, except `/api/admin/`, which reads `Authorization` alone. The webapp sends `token`. `/api/mcp` also reads `Authorization` alone, but it takes a connected app's token, not a user token.

## Keep the service-role key on a server

On the routes it can call, the service-role key passes every document, public and private. The slug read is the one exception: see [Invite only documents admit the owner and active grantees](#invite-only-documents-admit-the-owner-and-active-grantees). The key is not scoped, and it cannot be narrowed. Treat it the way you treat a database password.

Never ship it to a browser, a mobile application, or any client you do not control. Next step: put every service-role call behind your own backend, and let your backend hold the key.

## What each credential can call

**No credential needed.** The health paths, `GET /api/metadata`, `GET /api/metadata/icon`, `GET /api/metadata/image`, `GET /api/metadata/archive`, `GET /api/documents/:documentId/card.png`, reading one media file, `DELETE /api/plugins/hypermultimedia/session`, `POST /api/documents/invites/preview`, `POST /api/web-vitals` (origin-gated `204`), the email unsubscribe pages, `GET /api/email/health`, `GET /api/email/status`, and `POST /api/email/validate`.

An Invite only document's media is the exception. It serves only with the owner's or an active grantee's `dp_media` cookie, and without one it answers `404`.

The unsubscribe link carries its own `token`, and that token is its only credential. A `GET` of the link checks the token and shows a confirm page. It changes nothing, so a mail link scanner cannot unsubscribe a reader. The page's button posts `confirm=yes` and gets an HTML result. Any other `POST` body is the RFC 8058 one-click post from a mail client, and it gets JSON.

**A user token, optional.** Listing documents without the `ownerId` filter, reading one document by slug, reading raw Markdown for a public document (`GET /api/documents/:slug/markdown`, public reads only), the link hovercard read `GET /api/documents/:docName/hovercard`, and updating document metadata with `PUT /api/documents/:docId`. Sending a token here changes what you see rather than whether the call works.

**A user token, required.** Listing your own and shared documents (`scope=all|owned|shared|joined`), plus document lifecycle actions (delete, restore, duplicate for non-anonymous users, favorite, `POST /api/documents/:documentId/opened`, permanent delete, empty trash). Non-anonymous owners also call `GET /api/documents/:documentId/slug/check` and `PUT /api/documents/:documentId/slug`. Sharing and invite routes also require a user token. This covers `GET /api/documents/:documentId/people`, `general-access`, `invite-only`, `grants/*`, `settings`, and `chat-bans` (`GET`, `POST`, `DELETE`). It also covers `access-requests` (`POST /api/documents/access-requests`, list, approve, decline) and `ownership-transfer` (`POST`, `DELETE`, `accept`, `decline`). Invite links, email invites, `POST /api/documents/invites/redeem`, and `POST /api/documents/invites/decline` require a user token too. Media uploads and `POST /api/plugins/hypermultimedia/session` require a user token too. So do `GET /api/connected-apps/redirects` and `GET /api/connected-apps/clients/:clientId/redirects` (non-anonymous only; both refuse a connected app's token).

**Service-role only.** Reading and writing document content, every document version route, and `GET /api/documents/:documentId/changes`. The service-role email preview and bounce routes. The `content` and `ownerId` fields when creating a document.

**A Resend webhook signature.** `POST /api/email/webhooks/resend` takes no key and no token. Resend signs each request with the endpoint's `whsec_` secret, and the server checks the `svix-signature` header. The route exists only when the server sets a valid `RESEND_WEBHOOK_SECRET`.

**Either a user token or the service-role key.** Creating a document, export (`GET /api/documents/:documentId/export`) and import (`POST /api/documents/:documentId/import`). On these routes the key passes every document. A user token is checked against that document's privacy and lock.

**An admin token.** Everything under `/api/admin/`.

**A connected app's token.** A token that carries a `client_id` claim comes from a connected app, such as Claude or ChatGPT. On this API, only `/api/mcp` accepts it, described in [MCP connector reference](../mcp/reference.md). It is sent as `Authorization: Bearer`, not in the `token` header. A route that requires a user token answers `403`, and so does `/api/admin/`. A route where a token is optional treats the caller as signed out. The WebSocket refuses the connection.

## One rule that surprises people

**Media upload refuses the service-role key.** Uploading requires a verified user, and the key is not a user token, so the server cannot resolve a person from it. A service-role caller therefore cannot upload media at all today.

Next step: if you are automating media, upload through a real signed-in account, and follow issue [#167](https://github.com/docs-plus/docs.plus/issues/167) for the decision on changing this.

## What failure looks like

| Status | Code               | Cause                                                   |
| ------ | ------------------ | ------------------------------------------------------- |
| `401`  | `UNAUTHORIZED`     | No credential, or one the server could not verify       |
| `403`  | `FORBIDDEN`        | A valid credential that is not allowed to do this       |
| `503`  | `AUTH_UNAVAILABLE` | The server could not reach Supabase to check your token |

`AUTH_UNAVAILABLE` is not a rejection. Your token may be valid and the check itself failed. Next step: retry with a backoff, and do not treat it as a sign-out.

## Invite only documents admit the owner and active grantees

An Invite only document (`generalAccess = 'invite'`) admits its owner and signed-in collaborators who hold an active `DocumentGrant`. Anonymous visitors and ungranted signed-in callers are refused, and so is every request when the row has no owner.

The refusal carries a hint at the top level of the body, beside the error, so a client can choose the right prompt.

```json
{
  "success": false,
  "error": { "code": "FORBIDDEN", "message": "..." },
  "access": "sign-in-required"
}
```

`access` is `sign-in-required` when signing in could help, and `denied` when it cannot. On `access: 'denied'`, the `403` body also includes `hasPendingRequest` and `cooldownUntil` for signed-in non-anonymous callers, with no document metadata.

**The service-role key does not open an Invite only document by slug.** That route enforces the access gate and ignores the key. So an automation cannot discover an Invite only document from its slug. Next step: capture the `documentId` when you create the document, and store it. For a document that already exists, its owner has to read it and hand you the id.
