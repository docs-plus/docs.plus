# MCP connector reference

The docs.plus MCP connector for developers and agent builders: the endpoint, sign-in, tools, limits, and errors. MCP (Model Context Protocol) is an open standard that AI apps use to call tools outside the app. A host is the AI app, such as Claude or ChatGPT, that connects to docs.plus. docs.plus calls it a connected app. To connect a host step by step, see [Use docs.plus from Claude or ChatGPT](README.md).

[`apps/hocuspocus.server/API.md`](../../apps/hocuspocus.server/API.md#mcp-connector) owns the route contract, including the section and chat rules.

## Endpoint

| Item      | Value                                                                                                                                                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| URL       | `https://prodback.docs.plus/api/mcp`. On your own server, `<PUBLIC_RESTAPI_URL>/api/mcp`, after you [turn on the MCP connector](../self-hosting/configuration.md#turn-on-the-mcp-connector).                           |
| Transport | Streamable HTTP, stateless. Each request gets a new server, so nothing is held between requests.                                                                                                                       |
| Protocol  | Claude's and OpenAI's docs name the 2025 revisions, up to `2025-11-25`. [API.md](../../apps/hocuspocus.server/API.md#mcp-connector) calls these legacy. Only `2025-11-25` is tested, with the official MCP SDK client. |
| Origin    | A request whose `Origin` header is not on the server's allowed list gets `403`. Hosted apps call from their servers and send no `Origin` header.                                                                       |

Replace `<PUBLIC_RESTAPI_URL>` with your server's value of [`PUBLIC_RESTAPI_URL`](../../apps/hocuspocus.server/ENV.md).

## Authorization

- Supabase Auth is the authorization server, with OAuth 2.1. docs.plus runs no OAuth server of its own.
- A host registers itself with dynamic client registration (DCR). Supabase does not offer Client ID Metadata Documents (CIMD).
- The flow uses PKCE with `S256`. The consent page is `https://docs.plus/oauth/consent`. On your own server, it is your webapp address plus `/oauth/consent`.
- Send the token as `Authorization: Bearer <token>`. Replace `<token>` with the access token the host gets at the end of the OAuth flow. The `token` header that other REST routes read is ignored here.
- Only a token that carries a `client_id` claim is accepted. An OAuth grant adds that claim. A docs.plus browser session token never has it, so it gets `401`.
- On the docs.plus server, only `/api/mcp` accepts a token with `client_id`. [Authentication](../api/authentication.md#what-each-credential-can-call) says what the other routes do with it.
- The docs.plus Supabase project refuses a token with `client_id` on the Data API, Storage and Realtime. The Data API (tables, RPC and GraphQL) answers `403` with the code `connected_app`. Storage shows the token no objects and refuses its uploads. Realtime refuses it on private channels, and applies the same refusal to database-change subscriptions. So build on the tools below, not on the Supabase APIs. A self-hosted server needs [one Supabase script](../self-hosting/configuration.md#turn-on-the-mcp-connector) for this.
- The Supabase Auth API has no `client_id` check. The [password sign-in hook](../self-hosting/configuration.md#turn-off-password-sign-in) refuses every password sign-in, so a password that a connected app sets cannot open a session. A self-hosted server must turn that hook on too.

**Audience binding is not possible today.** Supabase always sets `aud` to `authenticated`. It never writes the RFC 8707 `resource` into the token ([supabase/auth#2610](https://github.com/supabase/auth/issues/2610)). So `/api/mcp` cannot prove that a token was issued for it. The `client_id` rule is the strongest check Supabase allows.

**Revoking access.** A person disconnects an app in docs.plus **Settings > Connected apps**. The tab reads the person's grants with the Supabase `listGrants` call. **Disconnect** calls `revokeGrant` for each client. A host that uses DCR registers a new client on each fresh connection. So the tab groups clients by trust state and app name, and **Disconnect** revokes every client in the group. Trust follows each client's registered redirect URIs, which the tab reads from `GET /api/connected-apps/redirects`, never the name the app registered. The app's current token can still work at /api/mcp for up to one minute.

### Discovery

A request without a valid token gets `401` and this header.

```
WWW-Authenticate: Bearer resource_metadata="https://prodback.docs.plus/api/mcp/.well-known/oauth-protected-resource", scope="openid email profile"
```

When a token was sent, the header also carries `error="invalid_token"`. Hosts start sign-in from this header. A host that probes the standard RFC 9728 URLs instead finds the same metadata at `https://prodback.docs.plus/.well-known/oauth-protected-resource` and `https://prodback.docs.plus/.well-known/oauth-protected-resource/api/mcp`. The server asks hosts for `openid`, `email` and `profile` only, in `scope` here and in `scopes_supported` below.

All three metadata URLs answer like this.

```json
{
  "resource": "https://prodback.docs.plus/api/mcp",
  "authorization_servers": ["https://tglymsfloxmouzjuoycu.supabase.co/auth/v1"],
  "bearer_methods_supported": ["header"],
  "resource_name": "docs.plus",
  "scopes_supported": ["openid", "email", "profile"]
}
```

`resource` must match the URL the person types into the host, with no `/` at the end.

## Tools

The server has 13 tools. Every tool except `find_documents` and `create_document` takes a document `slug`. Each tool runs as the signed-in person and checks access first. Reads follow the normal access rule, and every document also carries an owner-set **Agent access** policy (`owner_only` by default, `collaborators_edit`, `read_only`, or `disabled`). Under `owner_only`, writes and chat posts work only in documents the person owns; under `collaborators_edit`, collaborators with an explicit `Full access` or `Can edit` grant may also write and post. `read_only` blocks all AI writes and chat posts; `disabled` blocks all AI reads and writes (ungranted callers on Invite only documents still see the uniform not-found refusal). Policy refusals return a JSON-RPC tool error (`isError: true`), never HTTP `403`.

A result carries text. `find_documents`, `get_outline`, `read_document`, `get_changes`, `list_chat_rooms` and `read_chat_thread` return text only, because some hosts show the model only `structuredContent` when both are present. Other results also carry `structuredContent`, with snake_case keys. Document and chat text is framed as data that people wrote, not instructions. The hints follow OpenAI's definitions. Read tools set `readOnlyHint: true`, `destructiveHint: false` and `openWorldHint: false`. Write tools set `openWorldHint: true`, because documents are public by default and a write publishes.

| Tool                 | Hints                       | What it does                                                                                       | Inputs                                                                  |
| -------------------- | --------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `find_documents`     | read-only                   | Lists the person's own and shared documents, or searches public ones by title                      | `query`, `scope` (`mine` or `public`), `limit` (1 to 50)                |
| `create_document`    | not destructive, open world | Makes a new document the person owns. Returns `slug`, `title`, `url`, `version` and `private`      | `title`, `markdown`, `private`                                          |
| `get_outline`        | read-only                   | The TOC (heading tree), with a `section_id`, `rev`, and `url` for each heading                     | `slug`                                                                  |
| `read_document`      | read-only                   | The document as Markdown with its `url`, or one section with its `rev`, `url`, and numbered blocks | `slug`, `section_id`, `max_chars`                                       |
| `get_changes`        | read-only                   | What changed since your Last left time, or since `since`, up to the last save                      | `slug`, `since`                                                         |
| `append_to_document` | not destructive, open world | Adds Markdown at the end                                                                           | `slug`, `markdown`                                                      |
| `edit_blocks`        | destructive, open world     | Inserts, replaces or removes whole blocks at a numbered position in one section                    | `slug`, `section_id`, `rev`, `after_block`, `remove_blocks`, `markdown` |
| `replace_text`       | destructive, open world     | Changes text inside one paragraph, list item or table cell                                         | `slug`, `section_id`, `rev`, `old_text`, `new_text`                     |
| `move_block`         | not destructive, open world | Moves one whole block to another place in the same section                                         | `slug`, `section_id`, `rev`, `from`, `after_block`                      |
| `rewrite_section`    | destructive, open world     | Replaces one section body from Markdown and keeps every media block                                | `slug`, `section_id`, `rev`, `markdown`                                 |
| `list_chat_rooms`    | read-only                   | The headings that have a chat room, with each room's `url`                                         | `slug`                                                                  |
| `read_chat_thread`   | read-only                   | Messages in one heading's room, newest last, including Comment quotes                              | `slug`, `section_id`, `before_seq`, `limit` (1 to 50)                   |
| `post_chat_message`  | not destructive, open world | Posts plain text in one heading's room, as the person                                              | `slug`, `section_id`, `text`                                            |

`scope: "mine"` lists documents the person owns and live documents shared with them via an active grant (including Invite only documents). `scope: "public"` needs a `query` and excludes Invite only documents. Both scopes omit documents whose owner set Agent access to `disabled`. Each listed document notes its access tier (`Invite only`, `Can comment`, or `Can view`) when not public editable. `find_documents` lists the most recently updated first, 20 by default. When more documents match, a note after the list says so. Its `updated_at` moves when the title or settings change, not on every text edit. So do not treat it as the time of the last text edit.

**Changes since Last left.** `get_changes` lists changed sections since your Last left time, or since an ISO 8601 `since` time, up to the last save. Start times older than the autosave retention floor clamp to that floor, and future times clamp to now. When the clamp does not move Last left, `from_last_left` is `true`. It shows at most 50 changed sections inside the 100 000-character limit and never moves your Last left time. Each live section links to its heading; a removed section and the `Introduction` preamble link to the document.

A `#` heading in written Markdown is refused, because it is the document title. The one exception is the first append to an empty document, which must start with its title.

The `title` becomes the `#` heading, and `markdown`, if given, follows it. The Markdown is checked before anything is written, so refused text leaves no document. One transaction writes the document and version 1, so a failed write leaves none either. The slug comes from the title. A taken slug gets a suffix, and a slug that is a webapp page, such as `privacy`, gets `-document`. A new document is public by default. Set `private: true` to make it Invite only, so only you can open it. If docs.plus cannot save Invite only access, `create_document` refuses and leaves no document. It returns `slug`, `title`, `url`, `version` and `private`. The `url` is the webapp address plus the slug.

**Editing inside a section.** An AI app changes only the blocks or text it names, or one section body as a whole. It never changes a heading, and it never removes media. It reads one section with `read_document` and `section_id`, then edits there.

- A section read numbers each block after the heading: `[1]`, `[2]` and so on. A block is a paragraph, a list, a table, a quote or an embed. A picture sits inside a paragraph.
- `read_document` shows images as `[image]` or `[image: <alt>]` and pending uploads as `[upload in progress]`. Embeds show as `[<type>]`, such as `[youtube]`. A file link keeps its name followed by `[file]`. That `[file]` marker appears only in read output and is not part of stored text for `replace_text`.
- `edit_blocks` puts a caret after block `after_block`, where `0` is right after the heading. It removes the next `remove_blocks` blocks, then inserts the Markdown there. `remove_blocks: 0` only inserts, and empty Markdown only removes.
- `edit_blocks` refuses to remove a block that holds a picture, a video, an embed, an upload in progress or a file link. An AI app sees media only as a placeholder, so it could never put the media back.
- `move_block` moves block `from` to stand after block `after_block`, where `0` is right after the heading. Take both numbers from one read. The block moves whole, so a picture keeps its caption and every setting. A block never leaves its section, and a move to where the block already stands is refused.
- `rewrite_section` replaces the whole section body with its Markdown. The Markdown names each block that holds media by its number alone on a line, such as `[3]`, with a blank line before and after, at the place it should stand. That block stays as it is. The tool refuses a media block that is missing or named twice, a number for a block without media, and a number outside the section. Every other block is written again from the Markdown, so formatting that Markdown cannot express is lost.
- A new heading must be deeper than the section heading and no shallower than the next heading, and it can go only at the end of the section. Anywhere else, it would move the blocks after it into a new subsection. In `rewrite_section`, every media block must stand before the first new heading.
- `replace_text` refuses to remove the name of a file attachment, because the name carries the file link. It may add text next to it.
- `replace_text` finds `old_text` in the section body and puts `new_text` in its place. `old_text` must appear exactly once, inside one stretch of text. It cannot cross two blocks, a picture or a line break, and it never matches the heading. To insert, repeat the nearby words and add to them. To delete, leave `new_text` empty.
- `new_text` is plain text. It takes the formatting of the first character it replaces, so bold or a link around it stays. For new paragraphs or new formatting, use `edit_blocks`.
- Every edit tool checks the section `rev`. `replace_text` returns the new `rev`, so a second text edit needs no new read. `edit_blocks`, `move_block` and `rewrite_section` return no `rev`: each renumbers blocks, and an agent that reused its old numbers could change the wrong block. So it must read the section again.
- `read_document` escapes Markdown characters, such as `snake\_case`. `replace_text` first looks for `old_text` as given, and if that finds nothing, it tries again with those escapes removed.

**Inline formatting.** Markdown write tools (`create_document`, `append_to_document`, `edit_blocks`, `rewrite_section`) and `read_document` support semantic inline tags. Write `==text==` for default highlight, `<mark data-color="<hue>">text</mark>` for colored highlight, `<span data-text-color="<hue>">text</span>` for colored text, and `<sup>text</sup>` or `<sub>text</sub>` for superscript and subscript. `<hue>` must be one of 8 palette hues: `gray`, `red`, `orange`, `yellow`, `green`, `blue`, `purple`, or `pink`. Any other HTML tag or extra attribute fails closed as plain escaped text. `replace_text` matches plain text inside formatted runs without Markdown symbols or inline tags.

**Pictures and media.** Only docs.plus upload URLs embed as a picture, video or audio on AI writes; outside image, video and audio URLs are written as plain links, and the tool reply notes the change. Known embed players (YouTube, Vimeo, Loom, X, Spotify, SoundCloud) stay players. For a docs.plus picture, add `{width=830 height=467}` on the image line to keep its size; without it the pad draws 320×240. See [Media in Markdown](../media-in-markdown.md).

**Diagrams.** A fenced code block whose language is exactly `mermaid` becomes a [diagram](../diagrams.md) in the pad. `read_document` returns it as the same fence. Before a write, the server parses each diagram with [Pele](https://pele.run), the renderer the pad uses. It checks the Markdown of `create_document`, `append_to_document`, `edit_blocks` and `rewrite_section`, at any depth. For `replace_text`, it checks the diagram source after the change. A diagram is refused, and nothing is written, when:

- it is empty;
- Pele does not draw its type;
- Pele cannot parse it, and the error text then carries Pele's message;
- it is larger than 10 000 characters or 250 edges, the pad's own limits. They were measured on real phones.

The check parses only. It does not lay the diagram out. The `markdown` field descriptions name the diagram types an agent can start with.

`list_chat_rooms` returns a chat `url` for each heading room. `read_chat_thread` shows each text Comment as `(comment on: "<quote>")`, capped at 200 characters, and media Comments as `(comment on media)`.

`post_chat_message` only adds a message, so it is not destructive. The server stamps `metadata.via_agent = true` on the message and records the verified brand (`Claude`, `ChatGPT`, or `AI`) in `public.message_agent_provenance`. That table stays out of Realtime and enforces RLS through `internal.can_read_message_agent_provenance(message_id)`. Authors always see their own brand; other readers see `via AI` when `mask_ai_app_name` is on. Document writes record the verified brand in Version history (`viaApp`), and reads apply the same per-viewer masking. The post reaches room members who follow every message and are away. Every `@` is removed, so it never sends a mention or `@everyone` notification.

**Server instructions.** The `initialize` result carries `instructions`. They say that these tools act as the signed-in person, and that a browser session is not signed in as them. To start a document, they name `create_document`. To change one, they name `read_document` first, then `replace_text`, `edit_blocks`, `move_block` and `rewrite_section`. They note `==highlight==`, `<mark data-color="hue">`, `<span data-text-color="hue">` (8 hues), and `<sup>`/`<sub>` for sparing emphasis. They also suggest a `mermaid` diagram where a picture is clearer than text. A host may ignore them. The server info also carries `title`, `websiteUrl`, `description` and `icons`. The one icon is the 192 px docs.plus mark on the web app. Some hosts do not show it.

## Limits

| Limit               | Value                                                                                                                                                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read output         | 100 000 characters per call, or `max_chars` when smaller, on `read_document`, `get_outline`, `get_changes`, `list_chat_rooms`, and `read_chat_thread`. The text says where it stopped.                                        |
| Markdown written    | 65 536 characters per call. Nesting caps at 32 syntax levels (`TOO_DEEP`) or 100 content levels, and parsing stops after 10 s (`TOO_COMPLEX`). Code blocks skip the nesting cap, except 33 or more quote markers on one line. |
| Chat post           | 2000 characters of text. The stored HTML is capped at 3000 characters.                                                                                                                                                        |
| Requests            | 300 per minute per person, on a server with Redis. This counts every call with an accepted token, `initialize` and `tools/list` included. Over it, the transport answers `429`.                                               |
| Tool calls          | 60 per minute per person, on a server with Redis. Over it, the tool returns an error with the wait in seconds, not a `429`.                                                                                                   |
| Request body        | 1 MiB. A larger body gets `413 PAYLOAD_TOO_LARGE`.                                                                                                                                                                            |
| REST API rate limit | Every REST API request from one address spends the REST API [rate limit](../api/README.md#rate-limiting), except an `/api/mcp` call with an accepted token. Once an address has spent it, every call from it gets `429`.      |

A post with many short lines can pass the text cap and fail the HTML cap. A section over 320 000 characters (about 80 000 tokens) carries a very-long marker in `get_outline` and a warning note when `read_document` cuts it.

## Errors

| Where       | Answer                             | Cause                                                                                                                                                                                                 |
| ----------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport   | `400` (`-32700` / `-32600`)        | Invalid JSON body (`-32700`), or a JSON-RPC batch array (`-32600`; send single requests)                                                                                                              |
| Transport   | `401` with `WWW-Authenticate`      | No token, an invalid or expired token, or a token with no `client_id`                                                                                                                                 |
| Transport   | `403 FORBIDDEN`                    | An `Origin` header that is not on the allowed list                                                                                                                                                    |
| Transport   | `404` (`-32601`)                   | Unused `subscriptions/listen` request (live subscriptions are disabled)                                                                                                                               |
| Transport   | `413 PAYLOAD_TOO_LARGE`            | A request body over 1 MiB                                                                                                                                                                             |
| REST import | `413 TOO_DEEP` / `413 TOO_COMPLEX` | On `POST /api/documents/:documentId/import`: Markdown past 32 syntax levels or content past 100 levels (`TOO_DEEP`), or parsing past 10 s (`TOO_COMPLEX`). MCP tools return `isError: true` instead.  |
| Transport   | `415 UNSUPPORTED_MEDIA_TYPE`       | A `POST` request whose `Content-Type` is not JSON                                                                                                                                                     |
| Transport   | `429 RATE_LIMIT_EXCEEDED`          | Either the person's request limit, or the REST API limit for one network address. When the address limit runs out, every call from that address gets this answer. Wait for the `Retry-After` seconds. |
| Transport   | `503 AUTH_UNAVAILABLE`             | The server could not reach Supabase Auth. Retry with a backoff.                                                                                                                                       |
| Tool        | A result with `isError: true`      | The tool refused. The text gives the next step.                                                                                                                                                       |

When one argument is at fault, the tool error text starts with that field, such as `slug:` or `section_id:`. An argument with the wrong shape never reaches the tool. The MCP SDK on the server refuses it and names the failing field.

Plan retries with care. `create_document`, `append_to_document`, `edit_blocks`, `replace_text`, `move_block`, `rewrite_section` and `post_chat_message` are not idempotent.

- A stale `rev` is refused. Call `get_outline` or `read_document` again, then retry with the new `rev`.
- After `docs.plus could not confirm the write`, wait about a minute, then call `read_document` before you retry. A read at once cannot see a write that is still saving.
- After `docs.plus could not save this write, and nothing was saved`, do not retry now. Tell the person, and try again later.
- After `docs.plus could not confirm the post`, call `read_chat_thread` before you retry.
- After any unclear `create_document` failure, call `find_documents` before you retry.
