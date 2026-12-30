# docs.plus API

The base URL, the response shape, the error codes, and the rate limit. Read this once, then go to [Quickstart](quickstart.md) to make your first call. For the credential your call needs, see [Authentication](authentication.md).

This page does not list every route. The full route-by-route contract is [`apps/hocuspocus.server/API.md`](../../apps/hocuspocus.server/API.md).

## Base URL

The REST API is one process, and it listens on port `4000`.

```
http://localhost:4000
```

On a self-hosted deployment it sits behind your reverse proxy. Only two path prefixes are routed to the public edge, `/api` and `/health`. Everything else answers inside your network only.

On a deployed server, the base URL is your [`PUBLIC_RESTAPI_URL`](../../apps/hocuspocus.server/ENV.md#public-origin), the origin with no `/api`. Every public path on these pages already starts with `/api` or `/health`.

## Machine-readable spec

The REST surface, except `/api/mcp`, `/api/connected-apps/redirects`, and `/api/connected-apps/clients/:clientId/redirects`, is published as OpenAPI 3.1 at `GET /openapi.json`. A browsable page is at `GET /docs`. Request schemas are generated from the live validation schemas, so they cannot drift from what the server accepts. For the routes the spec leaves out, see [MCP connector reference](../mcp/reference.md).

Locally, with the stack running, fetch the spec from any directory:

```bash
curl http://localhost:4000/openapi.json
```

Or open `http://localhost:4000/docs` in a browser.

On a server, run this at the repository root. It writes the spec to `openapi.json`:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production exec -T rest-api \
  bun -e "fetch('http://localhost:4000/openapi.json').then(r => r.text()).then(console.log)" > openapi.json
```

Your public API host does not serve `/openapi.json` or `/docs`, and both stay local and internal only ([#168](https://github.com/docs-plus/docs.plus/issues/168)). The OpenAPI document currently bundles `/api/admin/*` and `GET /metrics`, so public exposure requires a separate public-only spec build.

Use the spec for request and response shapes. Use these pages for behaviour: what a status code guarantees, whether a call is safe to retry, and what one write costs.

## Response shape

A successful call returns the payload under `data`.

```json
{
  "success": true,
  "data": {
    "documentId": "kR4pZ2mQ7tY1nB8xW3v",
    "version": 12
  }
}
```

An error returns a message and a code under `error`.

```json
{
  "success": false,
  "error": {
    "message": "Document not found",
    "code": "NOT_FOUND"
  }
}
```

When a request fails schema validation, the `400` (`VALIDATION_ERROR`) also carries `error.fields`. It holds one `{ path, message }` object per rejected input, and `path` is a dotted string. Use it to show which field to fix. A few checks inside a handler return `VALIDATION_ERROR` without `error.fields`, so treat it as optional.

`error.details` appears only when the server runs with `NODE_ENV=development`. Do not depend on it.

Three route groups still answer with older shapes:

- `{ "error": "..." }` from the email handlers, the admin routes' auth check, and a media file that storage cannot find or read.
- `{ "success": false, "code": "...", "message": "..." }` from `/api/metadata`, with `code` and `message` at the top level.
- The email `bounce` success body, which carries its own fields with no `data` wrapper.

Next step: read the [response envelope](../../apps/hocuspocus.server/API.md#response-envelope) section of `apps/hocuspocus.server/API.md` before you write a client that parses errors.

## Error codes

| Status | Code                              | Meaning                                                                                                            |
| ------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `400`  | `VALIDATION_ERROR`, `BAD_REQUEST` | The request body or a parameter failed validation                                                                  |
| `401`  | `UNAUTHORIZED`                    | No credential, or one the server could not verify                                                                  |
| `403`  | `FORBIDDEN`                       | A valid credential that is not allowed to do this                                                                  |
| `404`  | `NOT_FOUND`                       | No such document, or it was deleted                                                                                |
| `409`  | `CONFLICT`                        | The slug is taken or reserved, or the document already exists                                                      |
| `413`  | `PAYLOAD_TOO_LARGE`               | Over a size cap                                                                                                    |
| `415`  | `UNSUPPORTED_MEDIA_TYPE`          | A file type the converter refuses                                                                                  |
| `422`  | `UNPROCESSABLE_ENTITY`            | Valid syntax, but the content breaks a contract rule                                                               |
| `429`  | `RATE_LIMIT_EXCEEDED`             | Over the rate limit                                                                                                |
| `500`  | `INTERNAL_SERVER_ERROR`           | An unhandled failure                                                                                               |
| `503`  | `SERVICE_UNAVAILABLE`             | A dependency is down                                                                                               |
| `503`  | `DOCUMENT_BUSY`                   | Another write to this document was still saving. Nothing was applied, so a retry after a few seconds is safe       |
| `503`  | `SAVE_NOT_CONFIRMED`              | The write was applied but not yet confirmed as saved. Wait about a minute, then verify with `GET` before you retry |
| `503`  | `AUTH_UNAVAILABLE`                | The server could not reach Supabase to verify your token                                                           |

Some routes answer with a more exact code, such as `TOO_COMPLEX` (`413`), `SLUG_TAKEN` (`409`) or `COOLDOWN_ACTIVE` (`429`). The [contract document](../../apps/hocuspocus.server/API.md) lists them for each route.

`AUTH_UNAVAILABLE` is worth handling separately. It means your credential may be fine and the check itself failed, so a retry can succeed. Next step: retry it with a backoff, and do not sign the user out.

A `422` on a content write usually means a contract rule, not a malformed body. The three that catch people are covered in [Quickstart](quickstart.md).

## Rate limiting

Edge IP limiters cover most requests except `/health`, `/health/*`, `/api/admin/*`, `POST /api/web-vitals`, and verified `/api/mcp` calls. Dedicated route limiters cover document sharing, slugs, admin, and Web Vitals.

- The global limit is [`RATE_LIMIT_MAX`](../../apps/hocuspocus.server/ENV.md#security) requests per 15 minutes, and the code default is `100`. Your server may set another value, so read `X-RateLimit-Limit` rather than assume 100.
- Public media reads (`GET /api/plugins/hypermultimedia/*`), favicons (`/api/metadata/icon`), and link previews (`/api/metadata`, `/api/metadata/image`, `/api/metadata/archive`) each get ten times the global budget.
- The social card (`/api/documents/:documentId/card.png`) gets four times the global budget, so crawlers never spend a reader's budget.
- Public Markdown reads (`GET /api/documents/:slug/markdown`) get `60/min/IP` (`doc-markdown`).
- Email edge routes get separate IP buckets: `email-webhook` (`120/min/IP`), `email-unsubscribe` (`30/min/IP`), and `email-validate` (`10/min/IP` on `POST /api/email/validate`).
- Per-user route limiters cover `POST /api/documents/:documentId/duplicate` (`doc-duplicate`, `10/15 min/user`), `GET /api/documents/:documentId/slug/check` (`doc-slug-check`, `60/min/user`), `PUT /api/documents/:documentId/slug` (`doc-slug-rename`, `10/hr/user`), and `GET /api/connected-apps/clients/:clientId/redirects` (`mcp-client-redirects`, `30/min/user`).
- Fail-closed sharing limiters return `503` when Redis is unavailable.
  - `preview` (`30/min/IP`), `redeem` (`10/min/user`), and `reset` (`10/hr/doc`).
  - `email` (`30` recipients `/hr/caller`) and `resend` (`1/5 min/invite`).
  - `access-requests` (`10/hr/user`) and `ownership-transfer` (`5/hr/user`).
- Admin routes (`/api/admin/*`) enforce `rl-admin-read` (`300/15 min/admin`) and `rl-admin-write` (`60/15 min/admin`, fails closed in production). `rl-admin-resend` allows `5/15 min/admin` and fails closed. `rl-admin-auth-fail` allows `60/15 min/IP` for failed auth only; valid calls spend zero points.
- `POST /api/web-vitals` enforces `30` beacons per minute per IP (`204` on drop). It fails closed on Redis outages and uses a bounded in-memory limiter when Redis is unconfigured.
- Every other route spends from the global budget, including upload `POST` calls on the media path.
- A verified `/api/mcp` call skips the global budget and spends a per-person budget (see [MCP reference](../mcp/reference.md)). A request without an accepted token still spends the global budget. A Supabase Auth outage (`503`) on `/api/mcp` charges `mcp-auth-503` (`100/min/IP`) instead.
- The media, favicon, link-preview, and card multipliers are fixed in source. No environment variable changes them.
- All IP limiters key on the client address alone. The user agent is not part of the key.
- There is no separate allowance for a service-role caller.

Every response that a limiter charges carries `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`. A `429` also carries `Retry-After`, in seconds.

Two behaviours to plan for. A request with neither `x-forwarded-for` nor `x-real-ip` skips IP limiters, so direct local calls are not limited. When Redis is unavailable, edge IP limiters, `rl-admin-read`, and `rl-admin-auth-fail` fail open. Admin mutations, admin resend, sharing/invite/access-request/ownership-transfer limiters, and `POST /api/web-vitals` fail closed.

The limit is low for bulk work. Next step: prefer one large write over many small ones, and read [Quickstart](quickstart.md) before importing.

## Health

Each dependency route returns `200` when healthy and `503` otherwise. `/health/live` always answers `200`. None is rate limited.

| Path                   | Reports                                                                   |
| ---------------------- | ------------------------------------------------------------------------- |
| `GET /health/live`     | The process only. Calls no dependency                                     |
| `GET /health`          | Overall status. Answers `200` while a non-critical dependency is degraded |
| `GET /health/database` | PostgreSQL                                                                |
| `GET /health/redis`    | Redis                                                                     |
| `GET /health/supabase` | Supabase                                                                  |

Use `GET /health/live` for a load-balancer check. `GET /health` is the dependency report, so do not use it to route traffic. Next step: if you need a stricter gate, read the health section of the contract document, because the collaboration process has a separate database-gated path.

Each REST API process reuses a dependency result for 5 seconds, so a burst of checks costs one call per dependency. A failed check returns only its status and time. The reason goes to the server log.

## What is not a public API

Some routes exist and are not for you to call. Building against one will break.

- The internal listener on port `4003`. It carries service-role write endpoints and is never routed publicly.
- `GET /metrics`. It is a Prometheus endpoint, and it is unrouted rather than authenticated.
- `/api/admin/*`. The admin dashboard is the only intended client.
- The service-role email routes: `preview/:type` and `bounce`. Delivery runs through a queue. `POST /api/email/validate` is the public magic-link check. `POST /api/email/webhooks/resend` takes only Resend's signed calls.
