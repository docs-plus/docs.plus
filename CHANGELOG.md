<!-- markdownlint-disable MD024 -->

# Changelog

All notable changes to docs.plus are documented here.

This file is the product changelog. Every app, package and extension keeps its own `CHANGELOG.md` with the detail, for example [`apps/webapp/CHANGELOG.md`](apps/webapp/CHANGELOG.md), [`apps/hocuspocus.server/CHANGELOG.md`](apps/hocuspocus.server/CHANGELOG.md) and [`packages/supabase/CHANGELOG.md`](packages/supabase/CHANGELOG.md). [`RELEASE_POLICY.md`](RELEASE_POLICY.md) says which change goes where. Versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Section headings follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) plus the house order in [`RELEASE_POLICY.md`](RELEASE_POLICY.md).

---

## [Unreleased]

### Fixed

- The pad search keeps vowel signs, combining marks and joiners, so a Hindi, Thai or Persian title finds its pad ([#993](https://github.com/docs-plus/docs.plus/issues/993)).

## [2.5.0] — 2026-12-30

This minor release is a SemVer exception. Its breaking changes touch only self-hosters and API callers, while the `2.x` pad product line is unchanged ([RELEASE_POLICY.md Status](RELEASE_POLICY.md#status)).

### Highlights

- **Sharing you control.** The Share **Publish** tab puts the QR code, the access badge and the link in one card. Owners can set a custom link name, and old links redirect. Readers can request access, and an owner can pass a document to another person, who must accept. Owners can also set an end date for access and limit export and copying ([#619](https://github.com/docs-plus/docs.plus/issues/619), [#830](https://github.com/docs-plus/docs.plus/issues/830), [#832](https://github.com/docs-plus/docs.plus/issues/832), [#834](https://github.com/docs-plus/docs.plus/issues/834)).
- **A redesigned pad.** The desktop toolbar gains **Undo** and **Redo**, and it folds tools away on narrow windows. The Slash menu has 8 text colors and 8 highlight colors. The link box, **Command jump** and the phone controls are simpler ([#948](https://github.com/docs-plus/docs.plus/issues/948), [#949](https://github.com/docs-plus/docs.plus/issues/949), [#950](https://github.com/docs-plus/docs.plus/issues/950), [#951](https://github.com/docs-plus/docs.plus/issues/951), [#952](https://github.com/docs-plus/docs.plus/issues/952), [#953](https://github.com/docs-plus/docs.plus/issues/953)).
- **Reading modes and shortcuts.** Adds desktop **Viewing mode**, **Read full screen**, the **Title** menu and a keyboard shortcuts dialog ([#175](https://github.com/docs-plus/docs.plus/issues/175), [#613](https://github.com/docs-plus/docs.plus/issues/613), [#614](https://github.com/docs-plus/docs.plus/issues/614), [#621](https://github.com/docs-plus/docs.plus/issues/621)).
- **Better lists and downloads.** Lists keep their levels and checkboxes when you edit, paste, import or export them. History compare now marks list changes ([#939](https://github.com/docs-plus/docs.plus/issues/939), [#940](https://github.com/docs-plus/docs.plus/issues/940), [#941](https://github.com/docs-plus/docs.plus/issues/941), [#942](https://github.com/docs-plus/docs.plus/issues/942), [#943](https://github.com/docs-plus/docs.plus/issues/943), [#944](https://github.com/docs-plus/docs.plus/issues/944)). A download now includes the newest typing ([#967](https://github.com/docs-plus/docs.plus/issues/967)).
- **AI labels.** Version History and chat name the AI app behind a change or message. You can hide the labels, or hide your app name from others ([#899](https://github.com/docs-plus/docs.plus/issues/899)).
- **Less waiting, in lab tests on one laptop.** The work to empty a Trash moved to the background. The request for 100 documents takes 99 % less time (median `457.23 ms` to `3.55 ms`) ([#216](https://github.com/docs-plus/docs.plus/issues/216)). Four admin requests at once take 45 % less time (median `9.21 ms` to `5.06 ms`) ([#888](https://github.com/docs-plus/docs.plus/issues/888)). The `DocumentMetadata` indexes use 38 % fewer bytes (`1,220,608 B` to `745,472 B`) ([#887](https://github.com/docs-plus/docs.plus/issues/887)).
- **Extensions family lockstep `2.5.0`.** All six `@docs.plus/extension-*` packages move together to `2.5.0`:
  - `extension-hyperlink`: a click on a link opens the preview again with `prosemirror-view` 1.45.0 and later. You can also delete the last letter of an icon link ([#980](https://github.com/docs-plus/docs.plus/issues/980), [#983](https://github.com/docs-plus/docs.plus/issues/983)).
  - `extension-hypermultimedia`: Markdown import always gives a valid document for media, and a failed X script no longer hides later X posts ([#981](https://github.com/docs-plus/docs.plus/issues/981), [#1000](https://github.com/docs-plus/docs.plus/issues/1000)).
  - `extension-indent`: `Tab` stays in the list, and three new commands indent and outdent list items ([#940](https://github.com/docs-plus/docs.plus/issues/940), [#942](https://github.com/docs-plus/docs.plus/issues/942)). With `enabled: false`, it takes no key ([#1008](https://github.com/docs-plus/docs.plus/issues/1008)).
  - `extension-inline-code`, `extension-mermaid` and `extension-placeholder`: no change in behavior.

### Breaking

- `@hocuspocus/server` `3.4.4` and `4.11.0` replicas cannot run together. See Migration ([#702](https://github.com/docs-plus/docs.plus/issues/702)).
- `POST /api/documents/trash/purge` now answers `202 { queued: true }` before the documents are gone. In `2.4.0` it answered `{ purged: <count> }` after the purge ([#216](https://github.com/docs-plus/docs.plus/issues/216)).
- 15 API routes without a caller are gone. See Removed ([#472](https://github.com/docs-plus/docs.plus/issues/472), [#895](https://github.com/docs-plus/docs.plus/issues/895)).
- `POST /api/documents` now answers `409` for a reserved link name, such as `settings`, and for an old link name of another document. `PUT /api/documents/:docId` saves a changed name instead of answering `409`. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#619](https://github.com/docs-plus/docs.plus/issues/619)).
- Some `400` answers of the document and media routes now use the standard error envelope. Detail: `apps/hocuspocus.server/CHANGELOG.md`.

### Migration

- **If you self-host**, follow the ordered steps in the [hocuspocus 2.5.0 Migration](apps/hocuspocus.server/CHANGELOG.md#250--2026-12-30). They cover eight Supabase migrations, six Prisma migrations and one new Traefik `Host` rule. No new environment variable is required.
- Stop all `3.4.4` `hocuspocus-server` replicas before you start `4.11.0`. The two versions cannot sync live edits with each other ([#702](https://github.com/docs-plus/docs.plus/issues/702)).
- Deploy `hocuspocus.server` before or alongside `webapp`, so stored text colors and MCP inline formatting roll out together.
- **If you use the npm packages**, read the upgrade notes in the `[2.5.0]` entries of [`extension-hyperlink`](extensions/extension-hyperlink/CHANGELOG.md), [`extension-hypermultimedia`](extensions/extension-hypermultimedia/CHANGELOG.md) and [`extension-indent`](extensions/extension-indent/CHANGELOG.md). Some keys, links and Markdown imports act in a new way.

### Added

- Adds personal desktop **Viewing mode** (`⌥⇧⌘C` / `Ctrl+Alt+Shift+C`) and session-only **Read full screen** with section stepping and live collaboration. Detail: `apps/webapp/CHANGELOG.md` ([#613](https://github.com/docs-plus/docs.plus/issues/613), [#614](https://github.com/docs-plus/docs.plus/issues/614)).
- Adds the **Pad title** action menu (`Title ▾`) with **Favorite** and **Follow changes**, quiet save-status hover card, dismissible first-visit banner, `Mod+Shift+L` theme flip, and `Mod+/` keyboard shortcuts dialog. Detail: `apps/webapp/CHANGELOG.md` ([#175](https://github.com/docs-plus/docs.plus/issues/175), [#610](https://github.com/docs-plus/docs.plus/issues/610), [#612](https://github.com/docs-plus/docs.plus/issues/612), [#615](https://github.com/docs-plus/docs.plus/issues/615), [#621](https://github.com/docs-plus/docs.plus/issues/621), [#625](https://github.com/docs-plus/docs.plus/issues/625)).
- Adds four Grafana alerting rules for worker dequeue stalls (`worker-replica-dequeue-stalled`), retention lease stalls (`worker-retention-lease-stalled`), rate-limit fail-open events (`slo-rate-limit-fail-open`), and degraded revert cooldowns (`realtime-revert-cooldown-degraded`). Zero-seeds their Prometheus series on boot. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#154](https://github.com/docs-plus/docs.plus/issues/154), [#243](https://github.com/docs-plus/docs.plus/issues/243)).
- Adds a **Connected apps** column and drawer section in admin Users (`GET /api/admin/users/connected-apps`, `admin_get_user_connected_apps()`) and discloses admin visibility on `/privacy`. Detail: `apps/admin-dashboard/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, `apps/webapp/CHANGELOG.md`, `packages/supabase/CHANGELOG.md` ([#573](https://github.com/docs-plus/docs.plus/issues/573)).
- Adds brand-level AI provenance (`via Claude`, `via ChatGPT`, `via AI`) across Version History and Chat, backed by `@docs.plus/app-trust`, `Documents.viaApp`, and zero-oracle `message_agent_provenance` RLS. Adds **Show AI labels in History & Chat** and **Hide my AI app name from others** controls with live previews in Settings. The second control shows `via AI` to other people, also on past edits and messages. Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, `packages/supabase/CHANGELOG.md`, `packages/app-trust/CHANGELOG.md` ([#899](https://github.com/docs-plus/docs.plus/issues/899)).
- Adds owner custom **Link name** editing for public documents (3 to 60 characters) in Share **Publish** with 6 s Undo and automatic HTTP `307` redirects from old link names (`DocumentSlugAlias`). Bumps slug epochs across all historical aliases on purge. Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, `packages/pad-url/CHANGELOG.md` ([#619](https://github.com/docs-plus/docs.plus/issues/619)).
- Adds owner toggles to block export, print, and copy for `Can view` / `Can comment` readers (`disableViewerExport`) and to control visitor document copies (`allowVisitorCopy`). On an `Invite only` document, `Can view` and `Can comment` can no longer make a copy, and the API answers `403`. Adds chat host moderation (`document_chat_bans` for public documents, `moderator_hide_message`, and **Removed from chat** restore). Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, `packages/supabase/CHANGELOG.md` ([#832](https://github.com/docs-plus/docs.plus/issues/832)).
- Adds access requests from locked document gates and read-only pads with 7-day decline cooldowns, manager approval in Share, `'access_request'` bell alerts, and request/outcome emails. Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, `packages/supabase/CHANGELOG.md`, `packages/email-templates/CHANGELOG.md` ([#830](https://github.com/docs-plus/docs.plus/issues/830)).
- Adds accept-required ownership transfer (`DocumentOwnershipTransfer`, exact-email `/invite#dpt_…` flow, 7-day offer limit, `4410` live sync), custom collaborator grant expirations with a 5-minute worker reaper, and live-Yjs-snapshot Open document copying. Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, `packages/email-templates/CHANGELOG.md` ([#834](https://github.com/docs-plus/docs.plus/issues/834)).
- Adds an opt-in per-connection WebSocket sync byte budget (`WS_SYNC_BUDGET_BYTES`, default `0` measure-only) with first-sync exemption and explicit `1008` refusal. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#836](https://github.com/docs-plus/docs.plus/issues/836)).
- Expands the Slash menu (`/`) with mid-line triggers, 6-context commands, 8-hue text and highlight colors, table actions, and new **Table** and **Divider** rows. Adds `/date`, `/comment`, session recents, and forward-only mark exit (`InlineMarkExit`). Detail: `apps/webapp/CHANGELOG.md`, `packages/doc-diff/CHANGELOG.md` ([#949](https://github.com/docs-plus/docs.plus/issues/949)).
- Upgrades **Command jump** (`Mod+Shift+K` and context-smart `Mod+K` outside text inputs) with fuzzy search, `#`/`@`/`>`/`?` prefixes, mode exits, recents, workspace documents, document actions (such as download, print and rename), themes, and a page search for the typed words. Adds workspace documents and auto-highlighted search to the `Mod+K` hyperlink picker, which also matches the words you select. Detail: `apps/webapp/CHANGELOG.md` ([#950](https://github.com/docs-plus/docs.plus/issues/950), [#951](https://github.com/docs-plus/docs.plus/issues/951)).
- Adds 8-hue semantic text colors, multi-color highlights (`==text==`, `<mark data-color="...">`), `<span data-text-color="...">`, and `<sup>`/`<sub>` across Markdown, DOCX, ODT, print CSS, browser paste, and MCP writing tools. Before, a DOCX export dropped highlights, and Markdown dropped superscript and subscript. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `apps/webapp/CHANGELOG.md`, `packages/doc-diff/CHANGELOG.md`.
- Adds **Indent** and **Outdent** buttons for lists to the phone formatting drawer ([#943](https://github.com/docs-plus/docs.plus/issues/943)).

### Changed

- Redesigns the pad controls on desktop and phone. The toolbar gains **Undo** and **Redo**. It is now one `Tab` stop, with arrow keys to move inside it, and it folds tools away on narrow windows. The toolbar button **Document settings** is now **Details** in the header, and **History** is now **Version history**. On a phone, the pad title opens the document actions, which now hold **Version history** and **Details**, and the TOC drawer opens **Command jump**. The phone keyboard bar keeps the one-frame `[name | − | +]` heading stepper, **Aa** (with **Indent**, **Outdent**, **Quote**, **Inline code** and **Code block**), **Link**, **Comment**, and **Insert** (**Media**, **Table**, **Divider** and **Diagram**, in place of the picture button). The Slash menu and link box are simpler. Detail: `apps/webapp/CHANGELOG.md` ([#948](https://github.com/docs-plus/docs.plus/issues/948), [#949](https://github.com/docs-plus/docs.plus/issues/949), [#950](https://github.com/docs-plus/docs.plus/issues/950), [#951](https://github.com/docs-plus/docs.plus/issues/951), [#952](https://github.com/docs-plus/docs.plus/issues/952), [#953](https://github.com/docs-plus/docs.plus/issues/953)).
- Shows the desktop **Editing** / **Viewing** toolbar switcher as an icon and chevron at every width. Detail: `apps/webapp/CHANGELOG.md` ([`43bf3932e`](https://github.com/docs-plus/docs.plus/commit/43bf3932e)).
- Redesigns the Share **Publish** tab with one QR and link card, an access badge, and an inline owner link-name strip. Adds bordered share tiles, framed owner controls, and a daisyUI `swap` check on **Copy link**. Detail: `apps/webapp/CHANGELOG.md` ([`8e96cf366`](https://github.com/docs-plus/docs.plus/commit/8e96cf366)).
- Bundles self-hosted Inter variable fonts, updates floating elevation and `160 ms` transitions, and caps the desktop reading column at `47rem`. Body text grows from `16px` to `17px` on a wide window, with a `28px` line height. Detail: `apps/webapp/CHANGELOG.md` ([#623](https://github.com/docs-plus/docs.plus/issues/623), [#624](https://github.com/docs-plus/docs.plus/issues/624)).
- Renames the Slash menu **Picture** row to **Media**, which `/video`, `/audio` and `/youtube` now find too. Batches Slash insert and deletion into one undo step, and hides redundant list items inside matching lists. Detail: `apps/webapp/CHANGELOG.md` ([#332](https://github.com/docs-plus/docs.plus/issues/332), [#333](https://github.com/docs-plus/docs.plus/issues/333), [#334](https://github.com/docs-plus/docs.plus/issues/334), [#346](https://github.com/docs-plus/docs.plus/issues/346)).
- Moves Trash bulk purge (`POST /api/documents/trash/purge`) off the request path onto a background worker queue (`202 { queued: true }`) so emptying large Trashes never times out. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `apps/webapp/CHANGELOG.md` ([#216](https://github.com/docs-plus/docs.plus/issues/216)).
- Drains WebSocket replicas during deploys. `/health` and `/health/ready` answer `503` while a replica drains, and rooms close after a 6 s wait. The deploy checks `/` and `/demo` on every new webapp container before traffic moves. A new Grafana alert reports bursts of webapp `5xx` answers. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#709](https://github.com/docs-plus/docs.plus/issues/709)).
- Routes `admin.docs.plus/api/admin` directly to `rest-api` via Traefik (`rest-api-admin-sameorigin`) while keeping `prodback.docs.plus` active for a two-stage rollout. Trims and normalizes `API_URL` in the admin dashboard for same-origin paths. Detail: `apps/admin-dashboard/CHANGELOG.md` ([#889](https://github.com/docs-plus/docs.plus/issues/889)).
- Moves admin email opt-out counts to a 7-day rolling Redis fleet counter (`email:optouts:{YYYY-MM-DD}`, zero PII) with a process-counter fallback. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `apps/admin-dashboard/CHANGELOG.md` ([#892](https://github.com/docs-plus/docs.plus/issues/892)).
- Speeds up admin dashboard boot, charts, and cache refreshes. Statically imports `AuthGuard`, removes chart mount animations, normalizes drawer query keys, narrows mutation invalidations, and adds `DataTable` empty-page recovery. Detail: `apps/admin-dashboard/CHANGELOG.md` ([#891](https://github.com/docs-plus/docs.plus/issues/891), [#893](https://github.com/docs-plus/docs.plus/issues/893)).
- Drops two admin-only size-sort indexes on `DocumentMetadata` and sets `fillfactor = 85`. Frequent metadata writes can then use Postgres HOT updates. Optional admin sorts run in memory. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#887](https://github.com/docs-plus/docs.plus/issues/887)).
- Switches `hocuspocus-server` deploy and rollback smoke checks to DB-gated `/health/ready` and removes the hardcoded port-4000 `HEALTHCHECK` from the backend Dockerfile. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#156](https://github.com/docs-plus/docs.plus/issues/156), [#158](https://github.com/docs-plus/docs.plus/issues/158)).
- Updates `/terms` for four-tier document access with `LEGAL_POSTAL_ADDRESS`, and removes `"classrooms"` from `/` metadata and hero copy for `UK00004038871` compliance. Detail: `apps/webapp/CHANGELOG.md` ([#241](https://github.com/docs-plus/docs.plus/issues/241)).
- Ports the collaboration server to bare `@hocuspocus/server@4.11.0` on `Bun.serve` with `Hocuspocus.destroy()`, zero `crossws` in the bundle, native `storeDelay: 0`, and `@hocuspocus/provider@3.4.4` kept wire-compatible. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#702](https://github.com/docs-plus/docs.plus/issues/702)).
- Changes how lists respond to edits. `Tab` now stays in the editor, also on a first item. Press Escape and then `Tab` to leave. A list type change keeps nested lists of another kind, with their checkboxes. A list button or shortcut on a heading or code block now does nothing. Typing `[ ] `, `- ` or `1. ` at the start of an item changes the type of that item. Detail: `extensions/extension-indent/CHANGELOG.md` ([#940](https://github.com/docs-plus/docs.plus/issues/940)).
- Moves media out of a sentence, heading or link into its own block on Markdown import. Detail: `extensions/extension-hypermultimedia/CHANGELOG.md` ([#981](https://github.com/docs-plus/docs.plus/issues/981)).
- Word and Markdown exports handle unusual whitespace and very large tables faster. A very large table in Markdown has no alignment spaces.
- The webapp now accepts `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, which wins over `NEXT_PUBLIC_SUPABASE_ANON_KEY` when both are set. The anon key alone still works, and the Docker build still passes only that key. Detail: `apps/webapp/CHANGELOG.md` ([#172](https://github.com/docs-plus/docs.plus/issues/172)).
- Changes `Ctrl+Enter` in the chat box on Windows and Linux. It now starts a new line, as `⌘+Enter` does on a Mac. Before, it sent the message. Detail: `apps/webapp/CHANGELOG.md` ([#612](https://github.com/docs-plus/docs.plus/issues/612)).

### Fixed

- Keeps your caret in place when another person edits a nearby block ([#532](https://github.com/docs-plus/docs.plus/issues/532)). A comment now scrolls to its exact text ([#341](https://github.com/docs-plus/docs.plus/issues/341)). A selected divider shows an outline ([#340](https://github.com/docs-plus/docs.plus/issues/340)). Typing states expire when their stop signal is lost ([#342](https://github.com/docs-plus/docs.plus/issues/342)). Screen readers no longer read the mention status twice ([#339](https://github.com/docs-plus/docs.plus/issues/339)). The comment button on selected text now opens the chat on a document you can comment on but not edit ([`ac3fc4933`](https://github.com/docs-plus/docs.plus/commit/ac3fc4933)). Detail: `apps/webapp/CHANGELOG.md`.
- Stops turning bare file names such as `SKILL.md` into links. Real sites such as `docs.rs` now need `https://` in front. Detail: `extensions/extension-hyperlink/CHANGELOG.md` ([#632](https://github.com/docs-plus/docs.plus/issues/632)).
- Fixes Change digest emails. Kept text no longer shows as deleted when a heading is added or removed ([#450](https://github.com/docs-plus/docs.plus/issues/450)). An unread alert no longer holds back the next digest, which still goes out at 9:00 AM, daily or weekly ([#451](https://github.com/docs-plus/docs.plus/issues/451)). A digest no longer leaves out changes, or fails to come, when there is no record of your last visit. You no longer count as a contributor in your own digest ([#452](https://github.com/docs-plus/docs.plus/issues/452)). Emoji stay whole ([#453](https://github.com/docs-plus/docs.plus/issues/453)). Detail: `apps/hocuspocus.server/CHANGELOG.md`.
- Shows a card with a reload button when a document fails to draw ([#478](https://github.com/docs-plus/docs.plus/issues/478)). A browser error without an HTTP status now shows the right error text, not a `404` ([#488](https://github.com/docs-plus/docs.plus/issues/488)). Detail: `apps/webapp/CHANGELOG.md`.
- Fixes admin service accuracy and concurrency. Keeps creation trend dates in UTC, counts all owner documents beyond the 25-row preview, matches bounce emails exactly, and bounds stale-document RPC concurrency fail-closed. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#890](https://github.com/docs-plus/docs.plus/issues/890)).
- Fixes admin user list sorting, search wildcard escaping, and 30-day/60-day anonymous session previews (`all_anonymous`). Detail: `packages/supabase/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, `apps/admin-dashboard/CHANGELOG.md` ([#894](https://github.com/docs-plus/docs.plus/issues/894)).
- Drops queued and fallback saves for purged documents when a `DocumentPurgeTombstone` row exists, preventing post-purge metadata resurrection and false new-document emails. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#362](https://github.com/docs-plus/docs.plus/issues/362)).
- Hardens multi-replica document writes, sharing lifecycles, and email delivery. Guards backup and migration saves against `DocumentPurgeTombstone` and routes version checkpoints and restores to the live room replica. Masks `section-timeline` AI brands per viewer after cache reads, preserves active timed grants on Invite-only flips, and emails cancelled ownership transfers on delete or revoke. Guards reserved slugs across all seven writers, evicts alias link cards on privacy transitions, and fails closed on email send-time gates. Detail: `apps/hocuspocus.server/CHANGELOG.md`.
- Fixes live slug-rename preservation across SSR re-renders, `?share=requests` auth-hydration sign-in handoff, and push notification query preservation. Fixes `'direct_message'` unread counts, drops `user_details_json` to remove PostgREST `ComputedFields` leaks, and batches live chat AI provenance reads. Detail: `apps/webapp/CHANGELOG.md`, `packages/supabase/CHANGELOG.md`.
- Escapes backslashes before pipes in copied Markdown table cells (`copySectionSlice.ts`, CodeQL alert 77). Detail: `apps/webapp/CHANGELOG.md`.
- Fixes collapsed-caret Slash highlight and text color commands so earlier text on the line stays unstyled. Fixes `Mod+K` link picker error handling and aligns `Title ▾` (`DocumentTitleMenu`) onto the warm `Merged list` cache. Detail: `apps/webapp/CHANGELOG.md`.
- Fixes phone sheets that sat under the keyboard or did not scroll in landscape, and an uploaded image that did not open its media sheet. **Edit link** and **Remove link** no longer change another link ([#1007](https://github.com/docs-plus/docs.plus/issues/1007)). Detail: `apps/webapp/CHANGELOG.md`, `extensions/extension-hyperlink/CHANGELOG.md`.
- Fixes the last letter of a link with an icon, which `Backspace` and `Delete` could not remove. Detail: `extensions/extension-hyperlink/CHANGELOG.md` ([#983](https://github.com/docs-plus/docs.plus/issues/983)).
- Accepts Markdown imports with a video or player inside a sentence or a list item. Before, the server refused the file. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `extensions/extension-hypermultimedia/CHANGELOG.md` ([#981](https://github.com/docs-plus/docs.plus/issues/981)).
- Fixes the hyperlink extension for apps that install it from npm. With `prosemirror-view` 1.45.0 and later, a click on a link opened nothing. docs.plus pads were not affected. Detail: `extensions/extension-hyperlink/CHANGELOG.md` ([#980](https://github.com/docs-plus/docs.plus/issues/980)).
- Fixes a pad that froze after two edits or an Undo left a list, quote or table empty. Version restore now accepts such a version. After an Undo, the caret also goes back to the place of the edit ([#939](https://github.com/docs-plus/docs.plus/issues/939)).
- Fixes keys in nested and mixed lists. `Tab`, `Shift-Tab`, `Enter` and `Backspace` now work in nested and mixed lists, and the caret stays with its text. In a table cell, `Tab` and `Shift-Tab` now indent and outdent list items. A first item and a top-level item still move between cells. `Delete` and `Backspace` next to a list no longer select the whole list ([#940](https://github.com/docs-plus/docs.plus/issues/940), [#942](https://github.com/docs-plus/docs.plus/issues/942)).
- Keeps lists when you paste them. Checklists from GitHub, Notion and Google Docs keep their checkboxes. Lists from Word become real lists with levels. Pasted Markdown keeps its nesting ([#942](https://github.com/docs-plus/docs.plus/issues/942)).
- Keeps list levels, numbering and checkboxes through Markdown and DOCX import and export, and ODT export. A DOCX import warns you when it cannot keep a part of a list ([#941](https://github.com/docs-plus/docs.plus/issues/941)).
- Fixes history compare so that it marks outdent, list type change, split and join. Chat messages keep the start number and type of a numbered list ([#944](https://github.com/docs-plus/docs.plus/issues/944)).
- Keeps a heading when you press `Backspace` or `Delete` beside it, also with `Control+k` or `Shift+Delete`. A heading with text no longer merges into the line above, so its section and chat stay. `Backspace` at its start moves the caret up, and `Delete` at the end of the text above does nothing ([#945](https://github.com/docs-plus/docs.plus/issues/945)).
- Exports now read the live room snapshot first and fall back to Postgres when cold. Downloads wait up to 2 s for pending edits after the save picker closes, removing the stopgap delay warning. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `apps/webapp/CHANGELOG.md` ([#967](https://github.com/docs-plus/docs.plus/issues/967)).
- Shows the result message when you restore or delete the last document in the Trash. If the request fails, the documents come back to the list. Before, both were lost. Detail: `apps/webapp/CHANGELOG.md`.
- Keeps a matching document in **Command jump** when the server answers with fewer rows. Detail: `apps/webapp/CHANGELOG.md` ([#1009](https://github.com/docs-plus/docs.plus/issues/1009)).
- Raises the phone keyboard when opening **Find in document** from **Command jump** ([`4a92a7db1`](https://github.com/docs-plus/docs.plus/commit/4a92a7db1)). Detail: `apps/webapp/CHANGELOG.md`.
- Bounds DOCX list import work so crafted files cannot stall the server. Walks each numbering definition once, skips linked definitions, and ignores Word levels outside `0`–`8`. Caps depth at `MAX_LIST_LEVEL = 31` and filler items at `MAX_FILLER_ITEMS = 500` ([`bfc12ace3`](https://github.com/docs-plus/docs.plus/commit/bfc12ace3)). Detail: `apps/hocuspocus.server/CHANGELOG.md`.
- Escapes list and heading markers at the start of a line of text during Markdown export, also when the text is bold or a link. Leaves code spans unescaped ([`5e4cde2e9`](https://github.com/docs-plus/docs.plus/commit/5e4cde2e9)). Detail: `apps/hocuspocus.server/CHANGELOG.md`.
- Shows the link of a later X post at once after X's script fails, and asks for the script again. The first X post waits at most 10 s. A closed editor no longer stays in memory. Detail: `extensions/extension-hypermultimedia/CHANGELOG.md` ([#1000](https://github.com/docs-plus/docs.plus/issues/1000)).
- Word files keep repeated spaces.

### Security

- Updates `axios`, `domutils`, `es-toolkit`, `mysql2`, `parse5` and `probe-image-size` past their high-severity advisories.
- Hardens admin authentication with pre-upstream JWT and connected-app gates, per-IP failed-auth rate limits, and single-flight `GET`/`HEAD` verification. Enforces fail-closed production mutation limiters and cold-Redis recovery. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `apps/admin-dashboard/CHANGELOG.md` ([#888](https://github.com/docs-plus/docs.plus/issues/888), [#891](https://github.com/docs-plus/docs.plus/issues/891)).
- Skips operator new-document notification emails for `Invite only` MCP documents so private titles and slugs stay out of operator mail. Detail: `apps/hocuspocus.server/CHANGELOG.md`.
- Hardens server and browser Markdown parsing against quadratic unclosed-tag DoS and raw HTML block injection (`applySafeMarked`), failing closed on unknown tags and invalid stored colors. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `apps/webapp/CHANGELOG.md`, `packages/doc-diff/CHANGELOG.md`.
- Reads Markdown for import and connected-app (MCP) writes in a separate process. A file that takes longer than 10 s to read is refused, and so is a very long chain of quote markers on one line. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#946](https://github.com/docs-plus/docs.plus/issues/946), [#957](https://github.com/docs-plus/docs.plus/issues/957)).

### Removed

- Removes the **Copy document** button from the desktop toolbar. The action is now **Copy as rich text** in the **Title** menu. Detail: `apps/webapp/CHANGELOG.md` ([#621](https://github.com/docs-plus/docs.plus/issues/621)).
- Removes the unused `POST /api/email/send-generic` route and the retired `ws-frame-repeat` probe script. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#472](https://github.com/docs-plus/docs.plus/issues/472), [#602](https://github.com/docs-plus/docs.plus/issues/602)).
- Removes 14 uncalled legacy `/api/admin/*` routes and the unused worker `GET /health/ready` endpoint. Keeps `GET /api/admin/push/gateway` and all underlying Supabase RPCs intact. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#157](https://github.com/docs-plus/docs.plus/issues/157), [#895](https://github.com/docs-plus/docs.plus/issues/895)).

### Documentation

- Defines **Heading subtree** beside **Section** in `CONTEXT.md` and aligns section terminology in `apps/hocuspocus.server/API.md` ([#234](https://github.com/docs-plus/docs.plus/issues/234)).
- Documents Version History compare rules (`ChangeSet` in read-only editors) and `document-versions` `initWsOps` wiring in area `CLAUDE.md` files ([#209](https://github.com/docs-plus/docs.plus/issues/209)).
- Updates `docs/self-hosting/install.md` with all nine `docker-compose.prod.yml` Traefik `Host(` rules, including `rest-api-admin-sameorigin`. Adds `check-grants.sql` to the non-schema Supabase skip list ([#533](https://github.com/docs-plus/docs.plus/issues/533), [#889](https://github.com/docs-plus/docs.plus/issues/889)).
- Records `#168` and `#166` in `apps/hocuspocus.server/API.md` and `docs/api/README.md`: `/openapi.json` and `/docs` stay internal only, and service-role callers share the REST rate limiter. Codifies parked Supabase query rules in `packages/supabase/CLAUDE.md`. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `packages/supabase/CHANGELOG.md` ([#166](https://github.com/docs-plus/docs.plus/issues/166), [#168](https://github.com/docs-plus/docs.plus/issues/168), [#326](https://github.com/docs-plus/docs.plus/issues/326)).
- Aligns `README.md` and `docs/DEMO.md` with four-tier General access and shipped `v2.4.0` behavior. Marks `#865` as `Built` in `docs/roadmap/README.md`. Refreshes `.github/assets/star-demo-{light,dark}.webp`.
- Documents semantic inline Markdown formatting and fail-closed HTML rules across `apps/hocuspocus.server/API.md`, `docs/mcp/reference.md`, and `docs/mcp/README.md`. Adds **Inline Markdown codec**, **Bounded inline-mark policy**, and **Open-pad membership** to `CONTEXT.md`.
- Says in `docs/mcp/reference.md` that the AI app name is masked for each viewer when history is read ([`399e215d0`](https://github.com/docs-plus/docs.plus/commit/399e215d0), [#899](https://github.com/docs-plus/docs.plus/issues/899)).

### Internal

- Patches `@tiptap/core`, `@tiptap/extension-list` and `@tiptap/y-tiptap` for the list fixes. Sends two of the defects upstream as pull requests ([tiptap#9124](https://github.com/ueberdosis/tiptap/pull/9124), [tiptap#9125](https://github.com/ueberdosis/tiptap/pull/9125)), with `release/v3` backports ([tiptap#9127](https://github.com/ueberdosis/tiptap/pull/9127), [tiptap#9128](https://github.com/ueberdosis/tiptap/pull/9128)). None is merged.
- Requires `Node.js >= 24.11.0` in `scripts/doctor.ts` and `scripts/dev-local-preflight.ts`, matching `package.json` `engines` and `CONTRIBUTING.md` ([#149](https://github.com/docs-plus/docs.plus/issues/149)).
- Pins `bunx prisma@7.10.1 migrate deploy` in `.github/workflows/backend-ci.yml` so CI never resolves Prisma 8 prereleases ([#604](https://github.com/docs-plus/docs.plus/issues/604)).
- Adds the shared `@docs.plus/app-trust` workspace package (`packages/app-trust`) and wires it into app Dockerfiles, `apps/webapp/next.config.js`, and `.github/scripts/detect-change-scopes.sh` ([#573](https://github.com/docs-plus/docs.plus/issues/573), [#899](https://github.com/docs-plus/docs.plus/issues/899)).
- Publishes generated Supabase `<Database>` types from `@docs.plus/supabase_back/types` (`packages/supabase/types/database.ts`) across `webapp`, `admin-dashboard`, and `hocuspocus.server`. Consolidates chat SQL hydration onto `internal.hydrated_messages` and `internal.notification_salience`, and adds a read-only `check-grants.sql` 0-row gate to `.github/workflows/supabase-policies.yml`. Detail: `packages/supabase/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, `apps/webapp/CHANGELOG.md`, `apps/admin-dashboard/CHANGELOG.md`.
- Builds required extension packages in `.github/workflows/fuzz.yml` before `bun test`. Ignores floating semver-major tags for `tecnativa/docker-socket-proxy` in `.github/dependabot.yml`.
- Consolidates shared inline Markdown parsing, ranked fuzzy search, bounded inline-mark rules, `Mod+K` link suggestions, and self-hosted-safe open-pad membership behind five deepened modules. Detail: `packages/doc-diff/CHANGELOG.md`, `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`.
- Corrects the `@tiptap/y-tiptap` patch rule in `AGENTS.md`. Checks collaborative undo caret placement at the pinned `@tiptap/y-tiptap` `3.3.0`: the upstream fix for [tiptap#7102](https://github.com/ueberdosis/tiptap/issues/7102) is already present, so no product code changes.
- Raises the `/[...slugs]` `check:bundle` cap from `1,339,233 B` to `1,360,000 B` after CI measured `1,347,202 B` ([`c012a2b71`](https://github.com/docs-plus/docs.plus/commit/c012a2b71)). Detail: `apps/webapp/CHANGELOG.md`.
- Hardens `.github/workflows/prod.docs.plus.yml`. Services roll callees before callers, and a rollback runs in reverse. A major change of `@hocuspocus/server` stops the old replicas first. The deploy refuses an `INVITE_LINK_SECRET` shorter than 32 characters ([`b308a2b2f`](https://github.com/docs-plus/docs.plus/commit/b308a2b2f)).
- Classifies the legacy production category `'thread_message'` in `internal.notification_salience` ([`895caf783`](https://github.com/docs-plus/docs.plus/commit/895caf783)), and fixes teardown deadlocks in the real-infra E2E scripts ([`d8fc670bd`](https://github.com/docs-plus/docs.plus/commit/d8fc670bd)). Detail: `packages/supabase/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`.
- Blocks `make clean` when a production Docker stack is running. Before, it stopped the stack and deleted its volumes. It also never removes production images, volumes or the network now. Use `make down` to stop production ([#476](https://github.com/docs-plus/docs.plus/issues/476)).
- Aligns the Grafana cron staleness rules and the App Performance dashboard with the current `pg_cron` schedules. A healthy daily job no longer raises an alert. A stopped digest job now raises one after 15 minutes, not 26 hours. The daily rule also watches four more prune jobs ([#938](https://github.com/docs-plus/docs.plus/issues/938)).
- Updates GitHub Actions pins: `codeql-action` `4.39.7` and `setup-node` `7.2.0` ([#969](https://github.com/docs-plus/docs.plus/pull/969), [#970](https://github.com/docs-plus/docs.plus/pull/970), [#971](https://github.com/docs-plus/docs.plus/pull/971), [#972](https://github.com/docs-plus/docs.plus/pull/972)).
- Updates developer tools: Stylelint `18`, `stylelint-config-standard` `41`, `stylelint-config-standard-scss` `18`, `@typescript-eslint/parser` `8.77.0`, Babel `7.29.21`, `postcss` `8.5.35`, `lint-staged` `17.7.1`, `@types/react` `19.3.4` and `@cypress/code-coverage` `4.1.4` ([#977](https://github.com/docs-plus/docs.plus/pull/977), [#978](https://github.com/docs-plus/docs.plus/pull/978), [#986](https://github.com/docs-plus/docs.plus/pull/986)).
- Raises the `starterKitAppGz` bundle limits of three extensions. Hyperlink moves to `26,665 B` and mermaid to `5,348 B`, from the sizes that CI measures. Hypermultimedia moves to `37,930 B` for the Markdown fix ([#981](https://github.com/docs-plus/docs.plus/issues/981)). Detail: the changelog of each extension.

## [2.4.0] — 2026-12-11

### Highlights

- **Four-tier document sharing, invites, and per-document AI access controls.** Every document now supports **Full access**, **Can edit**, **Can comment**, **Can view**, and **Invite only**, with a unified `SharePopover` and mobile `ShareSheet`, role-scoped `/invite#` links, direct email invites, **Shared with me**, and owner-set **Connected AI apps** (`Only my AI apps can edit`, `Collaborators' AI apps can edit`, `Read only for all AI apps`, `Block all AI apps`) plus `via AI` chat provenance ([#620](https://github.com/docs-plus/docs.plus/issues/620), [#824](https://github.com/docs-plus/docs.plus/issues/824)–[#833](https://github.com/docs-plus/docs.plus/issues/833)).
- **Desktop chatroom layouts, floating chats, 3D heading folds, and Section History.** Switch seamlessly between **Bottom Dock**, **Right Dock**, **Full Chat Mode** (with TOC channel sidebar and 3-pane details), and **Floating Chat Cards** without losing drafts or uploads; fold sections with 60 fps 3D paper-pleat physics; and inspect any section's edit timeline with **Section history** ([#869](https://github.com/docs-plus/docs.plus/issues/869)–[#875](https://github.com/docs-plus/docs.plus/issues/875), [#904](https://github.com/docs-plus/docs.plus/issues/904)–[#935](https://github.com/docs-plus/docs.plus/issues/935)).
- **Notifications, Change digest emails, and Follow updates overhaul.** Adds a zero-WebSocket Home bell, unified `NotificationPanel`, passive TOC change bars, `#history?compare=since` deep links, real user avatars and left-accent section callouts in emails, adaptive `'auto'` digest grouping, and participation-based **Follow updates** ([#856](https://github.com/docs-plus/docs.plus/issues/856)–[#867](https://github.com/docs-plus/docs.plus/issues/867), [#901](https://github.com/docs-plus/docs.plus/issues/901)–[#903](https://github.com/docs-plus/docs.plus/issues/903)).
- **Lighter Home page, lazy `/demo` media, and clean Safari printing.** On our live site, Home page wire JS fell **38 %** (`965,119 B` to `597,211 B`), `/demo` pictures shrank **63 %** (`10,248,865 B` to `3,724,692 B`), pictures loaded before scroll fell **89 %** (`28 of 28` to `3 of 35`), third-party embeds loaded before scroll fell from `5 of 5` to `0 of 5` (**none**), Safari print placeholders fell from `34 of 35` to `0 of 35` (**none**), and adversarial 256 KiB Markdown parsing fell **99 %** (`16.5 s` to `74 ms`, local lab test on one laptop) ([#571](https://github.com/docs-plus/docs.plus/issues/571), [#723](https://github.com/docs-plus/docs.plus/issues/723), [#733](https://github.com/docs-plus/docs.plus/issues/733), [#734](https://github.com/docs-plus/docs.plus/issues/734)).
- **Extensions family lockstep `2.4.0`:** All six `@docs.plus/extension-*` packages bump together to `2.4.0` with `@tiptap/core` and `@tiptap/pm` `^3.33.1`, including `HyperlinkBase` + tree-shaking (`extension-hyperlink`), image **Alt text** + lazy embeds + media safety (`extension-hypermultimedia`), nested mixed-list `Tab`/`Shift-Tab` (`extension-indent`), multi-mark inline code (`extension-inline-code`), and Pele `1.13.0` (`extension-mermaid`).

### Migration

- Self-hosters upgrading from `v2.3.8` must set `INVITE_LINK_SECRET`, `ADMIN_ALLOWED_ORIGINS`, and `EMAIL_UNSUBSCRIBE_SECRET`, apply all `18` Supabase migrations (`17` Milestone `v2.4.0` + `1` admin; diff from **`v2.3.7`**, not `v2.3.8`, because `10` of these files already sat on `main` when `v2.3.8` shipped with zero announced migrations) and all `7` Prisma migrations (`6` Milestone `v2.4.0` + `1` admin), drain residual `push-notifications` Redis jobs, sync hosted Supabase Auth email templates, and run the three idempotent backfills (`backfill-document-access.ts`, `backfill-document-editors.ts`, `backfill-follow-state.ts`). See the complete rollout order in [`apps/hocuspocus.server/CHANGELOG.md`](apps/hocuspocus.server/CHANGELOG.md#240--2026-12-11).

### Added

- Two new MCP tools for AI apps. `move_block` moves one block inside a section, so a picture can
  change places with its caption and settings intact ([#720](https://github.com/docs-plus/docs.plus/issues/720)). `rewrite_section` writes a whole
  section body again from Markdown and keeps every picture, video and file in it. The Markdown
  names each media block by its number, and the tool refuses a write that would lose one
  ([#719](https://github.com/docs-plus/docs.plus/issues/719)).
- Adds a compact Home notification bell (zero WebSockets), calm split badges (direct count vs passive dot), and account-wide PWA app badges. Adds a unified `NotificationPanel` with `This doc | All docs`, an unread filter, and **Mark as unread**. Detail: `apps/webapp/CHANGELOG.md` ([#862](https://github.com/docs-plus/docs.plus/issues/862)).
- Adds `History at a Section` (**Show changes** in the desktop TOC menu), passive 3 px left `success` TOC change bars with hover tooltips, and the nameless heading-chat `Section change line` above the feed. Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md` ([#865](https://github.com/docs-plus/docs.plus/issues/865)).
- Adds `#history?compare=since` deep links, a change stepper (`HistoryCompareStepper`), and `"Review changes"` on the Change digest status bar, anchored to an immutable `baseline_at` timestamp. Detail: `apps/webapp/CHANGELOG.md`, `packages/email-templates/CHANGELOG.md` ([#860](https://github.com/docs-plus/docs.plus/issues/860), [#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Adds a quiet **Follow updates** row in `Document settings`, 3-state participation-based Follow (`none` / `following` / `muted`), new-account default-on email with 15-minute mention/reply fallback, and updated Privacy and Terms disclosures. Legacy accounts keep their opt-out state. Detail: `apps/webapp/CHANGELOG.md`, `packages/supabase/CHANGELOG.md` ([#863](https://github.com/docs-plus/docs.plus/issues/863)).
- Adds 7-day deliverability and engagement health tiles (`DeliveryHealthCard`), Email DLQ Replay/Discard, bounce Unsuppress, and failure-summary cards in the admin dashboard. Detail: `apps/admin-dashboard/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md` ([#859](https://github.com/docs-plus/docs.plus/issues/859), [#866](https://github.com/docs-plus/docs.plus/issues/866)).
- Adds desktop Right Dock and Full Chat Mode beside Bottom Dock. Switching layouts keeps drafts, uploads, voice notes, and media embeds mounted. Detail: `apps/webapp/CHANGELOG.md` ([#869](https://github.com/docs-plus/docs.plus/issues/869), [#870](https://github.com/docs-plus/docs.plus/issues/870), [#872](https://github.com/docs-plus/docs.plus/issues/872), [#875](https://github.com/docs-plus/docs.plus/issues/875)).
- Turns Wide TOC into a channel sidebar in Full Chat Mode with folded unread dots, **Next unread**, and **Mark as read**. Adds **Peek section**, live section-editing presence, Command jump (`⌘+⇧+K`) **Channels**, composer `⌘K` heading links, and keyboard panel resizing. Detail: `apps/webapp/CHANGELOG.md` ([#873](https://github.com/docs-plus/docs.plus/issues/873), [#874](https://github.com/docs-plus/docs.plus/issues/874), [#875](https://github.com/docs-plus/docs.plus/issues/875)).
- Adds four-tier document sharing (**Full access**, **Can edit**, **Can comment**, **Can view**, and **Invite only**), `SharePopover` and mobile `ShareSheet`, a `People` list with Editors and owner-only Visitors, hybrid direct email invites, role-scoped `/invite#` fragment links, and a **Shared with me** filter and Command jump group. Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, `packages/supabase/CHANGELOG.md`, `packages/email-templates/CHANGELOG.md`, and `packages/pad-url/CHANGELOG.md` ([#620](https://github.com/docs-plus/docs.plus/issues/620), [#824](https://github.com/docs-plus/docs.plus/issues/824), [#826](https://github.com/docs-plus/docs.plus/issues/826), [#827](https://github.com/docs-plus/docs.plus/issues/827), [#828](https://github.com/docs-plus/docs.plus/issues/828), [#829](https://github.com/docs-plus/docs.plus/issues/829), [#831](https://github.com/docs-plus/docs.plus/issues/831), [#833](https://github.com/docs-plus/docs.plus/issues/833)).
- Adds per-document **Connected AI apps** controls (`Only my AI apps can edit`, `Collaborators' AI apps can edit`, `Read only for all AI apps`, `Block all AI apps`), `via AI` provenance badges on MCP chat posts, the MCP `get_changes` tool, and plain-link downgrade for outside media URLs written via MCP. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `apps/webapp/CHANGELOG.md`, and `packages/supabase/CHANGELOG.md` ([#343](https://github.com/docs-plus/docs.plus/issues/343), [#345](https://github.com/docs-plus/docs.plus/issues/345), [#380](https://github.com/docs-plus/docs.plus/issues/380), [#695](https://github.com/docs-plus/docs.plus/issues/695), [#826](https://github.com/docs-plus/docs.plus/issues/826), [#831](https://github.com/docs-plus/docs.plus/issues/831)).
- Adds privacy-safe Core Web Vitals beacons (`POST /api/web-vitals`), Grafana App Performance Web Vitals panels (`24h p75 timing`, `24h p75 CLS`, `1h dropped beacons`), and Grafana SLO alert rules (`rules-app-slo.yml`). Detail: `apps/hocuspocus.server/CHANGELOG.md` and `apps/webapp/CHANGELOG.md` ([#731](https://github.com/docs-plus/docs.plus/issues/731), [#838](https://github.com/docs-plus/docs.plus/issues/838)).

### Changed

- Rebuilt the admin dashboard into five operational domains (Overview, Users, Documents, Delivery,
  and MCP) with static prerendering, dark-mode boot parity, detail drawers, and SQL/Prisma-backed
  metrics (`list_admin_users`, UTC-aligned view rollups, trigger-maintained `workspace_media_usage`
  and `DocumentMetadata` size counters), removing direct browser Supabase reads, full-table JS
  scans, Yjs stale decodes, and partial client CSV exports. Detail:
  `apps/admin-dashboard/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, and
  `packages/supabase/CHANGELOG.md`.
- Bold, italic, strike, highlight and links can now sit on inline code, as in Notion. Before,
  Markdown import dropped the bold from ``**`x`**`` and the MCP refused the write ([#721](https://github.com/docs-plus/docs.plus/issues/721)).
- Replace with a file now has a cap per person. The document owner may upload a Word file of up to
  40 MB; everyone else keeps 10 MB. Markdown stays at 65,536 characters for everyone, because a
  bench showed larger Markdown blocks the server ([#722](https://github.com/docs-plus/docs.plus/issues/722)).
- Unifies immediate, admin, and Supabase auth emails onto the `#eef1f6` pad-frame header with dark mode, 375 px mobile layout, Outlook wrappers, and RTL support. Adds adaptive `'auto'` digest grouping (`1–2` docs per-doc, `3+` combined), `<= 9`-render binary-search HTML fitting, and 15-minute `Undo` on unsubscribe. Detail: `packages/email-templates/CHANGELOG.md`, `packages/supabase/CHANGELOG.md` ([#860](https://github.com/docs-plus/docs.plus/issues/860)).
- Removes the Push BullMQ queue hop so Web Push sends directly from `pgmq`. Consolidates email internals into focused modules with no worker import leak into `rest-api`, and replaces fragmented webapp notification stores with `privateTopicHub`, `notificationClient`, `pushDevice`, `crossTabSync`, and `resetPadChatState`. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `apps/webapp/CHANGELOG.md` ([#859](https://github.com/docs-plus/docs.plus/issues/859), [#861](https://github.com/docs-plus/docs.plus/issues/861)).
- Consolidates `messages` insert triggers into one ordered trigger with `PUBLIC`-only `@mention` enrolment, 5-minute reaction dedupe, and coalesced `BULK_READ` broadcasts. Detail: `packages/supabase/CHANGELOG.md` ([#858](https://github.com/docs-plus/docs.plus/issues/858)).
- Cuts Home (`/`) first-load JS under an enforced `check:bundle` budget (`562,725 B <= 584,156 B` cap), preloads the `DocumentPage` chunk at module scope on pad routes, lazy-loads desktop and mobile History views (`-78,832 B`, `1,351,188 B` to `1,272,356 B`; CI `check:bundle` `/[...slugs]` `1,273,098 B <= 1,339,233 B`), compresses demo PNG assets, and defers off-screen preview clone loads. Detail: `apps/webapp/CHANGELOG.md` ([#571](https://github.com/docs-plus/docs.plus/issues/571), [#733](https://github.com/docs-plus/docs.plus/issues/733), [#734](https://github.com/docs-plus/docs.plus/issues/734)).
- Refreshed 44 minor and patch dependencies across workspaces (`next@16.5.1` on admin dashboard, `hono`, `bullmq`, `ioredis`, `nodemailer`, `@sentry/bun`, `@takumi-rs/*`, `@turbodocx/html-to-docx`, `mammoth`, `dompurify@3.5.1`, `recharts@3.11.3`, and lint/test tooling) while keeping patched `@tiptap/*@3.33.1`, `@sentry/nextjs`, `pele`, and webapp `next@15.5.29` pinned; updated `sanitizeDiagramSvg` for `dompurify@3.5.1`'s nullable fragment return type. Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, and `apps/admin-dashboard/CHANGELOG.md`.
- Serializes cross-replica document content writes with a Redis write lease and adds hop `requestId` tracing plus REST drain diagnostics. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#381](https://github.com/docs-plus/docs.plus/issues/381), [#455](https://github.com/docs-plus/docs.plus/issues/455), [#838](https://github.com/docs-plus/docs.plus/issues/838)).
- Displays real circular user photos for recipients and chat senders across Change digest and notification emails (uploaded avatars before OAuth photos, with initial-circle fallback), renders whole added and removed sections in left-accent preview callouts with word counts, shows inline `Old → New` heading renames, and treats pure media resize or alignment tweaks as quiet `Edited` sections matching formatting edits. Detail: `packages/email-templates/CHANGELOG.md`, `packages/pad-url/CHANGELOG.md`, `packages/doc-diff/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, and `packages/supabase/CHANGELOG.md` ([#901](https://github.com/docs-plus/docs.plus/issues/901), [#902](https://github.com/docs-plus/docs.plus/issues/902), [#903](https://github.com/docs-plus/docs.plus/issues/903)).
- Upgrades the desktop message hover toolbar with smart contextual actions based on message owner, age, content type, permissions, and panel width, straightens left-bordered Reply and Document comment indicators with zero left radius, unifies desktop chat composer margins across Right Dock, Bottom Dock, Floating Chat Cards, and Full Chat, wraps long document titles in the Full Chat TOC header instead of truncating them, upgrades the Floating Chats Hub and shaded bars to full readable house typography with keyboard-navigable section search and live open/unread status, and reclaims full row width in the desktop TOC by unifying red unread counts, presence avatars, and hover-only actions inside a vertically centered gradient-feathered right-edge overlay. Detail: `apps/webapp/CHANGELOG.md` ([#917](https://github.com/docs-plus/docs.plus/issues/917), [#918](https://github.com/docs-plus/docs.plus/issues/918), [#919](https://github.com/docs-plus/docs.plus/issues/919), [#921](https://github.com/docs-plus/docs.plus/issues/921)).
- Polishes the desktop pad header and chatroom shell: combines desktop **Share** into a unified split button, opens heading chats in your default/saved dock (with Floating on `Shift+Click` or while a floating tray is already open), removes redundant toolbar chat, bookmarks, and Line 2 header status clutter, switches chat notifications to the native bell trio, simplifies empty chat states, and smooths channel-switch loading skeletons and motion. Detail: `apps/webapp/CHANGELOG.md` ([#918](https://github.com/docs-plus/docs.plus/issues/918), [#919](https://github.com/docs-plus/docs.plus/issues/919), [#922](https://github.com/docs-plus/docs.plus/issues/922), [#923](https://github.com/docs-plus/docs.plus/issues/923)).
- Centers the desktop TOC drag handle on the middle left of each heading row to mirror the right-edge controls. Wrapped headings still keep their fold chevron on the first line. Rebuilds the desktop chatroom breadcrumb to show the full heading path whenever space allows and trim long segments before folding into `···`. Adds pill hit targets, truncation-only tooltips, and an indented multi-line overflow menu. Detail: `apps/webapp/CHANGELOG.md` ([#926](https://github.com/docs-plus/docs.plus/issues/926), [#928](https://github.com/docs-plus/docs.plus/issues/928)).
- Animates heading folds and unfolds with 60 fps 3D paper-pleat physics that keep live section content visible while creasing. Adds a subtle hover and keyboard-focus peek (`64° → 55°`, `40 ms` hover-intent delay) with zero-recoil launch into unfold. Uses theme-matched `light-dark()` paper shading across all seven themes, with a zero-layout compositor fallback on huge documents and tiny one-line sections. Detail: `apps/webapp/CHANGELOG.md` ([#913](https://github.com/docs-plus/docs.plus/issues/913)).
- Upgrades Section History with persistent `#history?section=<tocId>` links, a `This section` Edit Log, and smart auto-compare. Renames the desktop TOC menu item to **Section history** and opens it to signed-out visitors on every non-workspace heading. Makes the Tick rail `"Section edited · View changes"` cue keyboard-clickable, folds unrelated sections into paper crinkles around the focused section, frames it with boundary lines, and expands sub-heading-only diffs automatically. Adds instant section scrolling, desktop **Copy section**, and a **Restore entire document** confirmation warning. Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md` ([#929](https://github.com/docs-plus/docs.plus/issues/929), [#930](https://github.com/docs-plus/docs.plus/issues/930), [#931](https://github.com/docs-plus/docs.plus/issues/931), [#932](https://github.com/docs-plus/docs.plus/issues/932), [#933](https://github.com/docs-plus/docs.plus/issues/933), [#934](https://github.com/docs-plus/docs.plus/issues/934), [#935](https://github.com/docs-plus/docs.plus/issues/935)).

### Fixed

- Copying chat messages to another app no longer includes decorative link icons, and copying a
  single chat link preserves its `<a href>` link target
  ([#697](https://github.com/docs-plus/docs.plus/issues/697)).
- Editing a link on phones or removing a link on desktop and phones now targets the live link even
  after a co-editor shifts text above it
  ([#696](https://github.com/docs-plus/docs.plus/issues/696)).
- Hardened rolling deploys and core API paths: in-flight MCP calls now drain before `mcpModule`
  closes, `shutdown()` ignores duplicate signals, document search no longer crashes on `%` or
  returns every document on punctuation-only queries, corrupt `.docx` DEFLATE streams return
  `422`, `GET /export` enforces the large-decode gate, and `GET /api/connected-apps/redirects`
  requires a non-anonymous user with per-user rate limiting. Detail:
  `apps/hocuspocus.server/CHANGELOG.md`.
- Fixed webapp `Select` listbox keyboard handling and `role="combobox"`, stopped `99+` unread
  badge reflow loops on headings, prevented pre-connect `SIGNED_IN` from latching collab
  disconnect state, and guarded OAuth consent actions against stale authorization IDs. Detail:
  `apps/webapp/CHANGELOG.md`.
- Removed `15` render-closure captures of editors and providers across webapp layouts, sheets,
  TOC, chat, and history hooks ([#785](https://github.com/docs-plus/docs.plus/issues/785)), and
  fixed `Tab` and `Shift-Tab` inside nested mixed lists in `@docs.plus/extension-indent` so
  indenting targets the innermost list item ([#679](https://github.com/docs-plus/docs.plus/issues/679)).
- Read-only and locked pads now disable editing toolbars, media insert, TOC add-heading, chat
  **Copy to doc**, and mobile edit controls, while commenting on selected text and media stays
  enabled on read-only documents. Detail: `apps/webapp/CHANGELOG.md`
  ([#825](https://github.com/docs-plus/docs.plus/issues/825)).
- Raises active TOC row contrast (`--menu-active-fg`) to WCAG AA across all seven themes. Hardens narrow Right Dock layouts, live heading breadcrumbs, and scroll read-cursor stability during resize. Detail: `apps/webapp/CHANGELOG.md` ([#871](https://github.com/docs-plus/docs.plus/issues/871), [#873](https://github.com/docs-plus/docs.plus/issues/873)).
- Fixes pinned-message jumps (`42501`), Full Chat **Mark as read** on heading channels, `240 px` TOC drag retention, **View in doc** and comment-anchor jumps into folded sections or behind Bottom Dock, and Full Chat toolbar overflow and keyboard focus. Detail: `apps/webapp/CHANGELOG.md` ([#875](https://github.com/docs-plus/docs.plus/issues/875)).
- Fixes TOC **Open chat** heading scroll, cold `#402` channel deep-link scroll, narrow-viewport `tocWidth` overwrites, Tick rail hover blocking chat shortcuts, desktop `Find` staying open behind Full Chat Mode, page-2 `'Untitled document'` title flicker in Notifications, `invitation` bell badge salience, double Yjs decodes on the History Authors tab, and unguarded `DocumentGridPreview` retry overwrites while cutting Change digest double renders and batching notification delivery queries. Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, `packages/doc-diff/CHANGELOG.md`, and `packages/email-templates/CHANGELOG.md` ([#875](https://github.com/docs-plus/docs.plus/issues/875), [#877](https://github.com/docs-plus/docs.plus/issues/877)).
- The MCP connector no longer advertises `tools.listChanged`, matching its fixed tool set. Detail:
  `apps/hocuspocus.server/CHANGELOG.md` ([#460](https://github.com/docs-plus/docs.plus/issues/460)).
- Preserves target `#hash` fragments across sign-in via `next_hash`, closes Service Worker, Realtime, and timer leaks, fixes six `Y.Doc` leaks, and adds a **Re-enable email** flow for bounced accounts. Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md` ([#857](https://github.com/docs-plus/docs.plus/issues/857), [#859](https://github.com/docs-plus/docs.plus/issues/859), [#861](https://github.com/docs-plus/docs.plus/issues/861)).
- Change digest emails and History Compare now show clear diffs when you replace or update images, videos, embeds, Mermaid diagrams, checklists, dividers, or custom extension blocks instead of blank sections. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `apps/webapp/CHANGELOG.md`, `packages/doc-diff/CHANGELOG.md` ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Blocks offline TOC section drags to protect concurrent peer edits ([#714](https://github.com/docs-plus/docs.plus/issues/714)), patches `@tiptap/core` indented block parsing ([#723](https://github.com/docs-plus/docs.plus/issues/723)), sets `@tiptap/core` peer dependencies to `^3.33.1` across all six publishable extensions, logs upstream HTTP statuses on Wayback misses ([#691](https://github.com/docs-plus/docs.plus/issues/691)), hardens `extension-hypermultimedia` media attributes and Markdown fallbacks ([#716](https://github.com/docs-plus/docs.plus/issues/716), [#717](https://github.com/docs-plus/docs.plus/issues/717), [#734](https://github.com/docs-plus/docs.plus/issues/734)), adds accessible heading labels on desktop panel popover dialogs ([#248](https://github.com/docs-plus/docs.plus/issues/248)), and fixes paste-title Cypress cleanup and heading coverage ([#684](https://github.com/docs-plus/docs.plus/issues/684), [#685](https://github.com/docs-plus/docs.plus/issues/685)). Detail: `apps/webapp/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md`, and `extensions/extension-hypermultimedia/CHANGELOG.md`.
- Fixes Change digest pairing across paste, file import, and REST replace so re-keyed sections diff inline instead of flattening into full-paragraph red and green walls cut mid-word. Anchors digest diffs to frozen `baseline_at` timestamps, renders cleanly in Outlook dark mode, and survives single-document enrichment timeouts without dropping sibling updates. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `packages/email-templates/CHANGELOG.md`, `packages/doc-diff/CHANGELOG.md`, and `packages/supabase/CHANGELOG.md` ([#901](https://github.com/docs-plus/docs.plus/issues/901)).
- Fixes message hover-toolbar corner clipping and dropdown misalignment, keeps message row highlights and compact timestamps active while hovering the floating action bar, disables menus on unsent or failed messages, and targets the active Floating Chat Card section when copying a message to the document. Detail: `apps/webapp/CHANGELOG.md` ([#917](https://github.com/docs-plus/docs.plus/issues/917)).
- Fixes long document titles colliding with the sync chip, the Floating Chats Hub `+` button failing to open its popover, the Full Chat `@Mention` button inserting plain text instead of a mention node, and the desktop chatroom resize border failing to switch to a resize cursor on hover. Detail: `apps/webapp/CHANGELOG.md` ([#918](https://github.com/docs-plus/docs.plus/issues/918), [#919](https://github.com/docs-plus/docs.plus/issues/919), [#922](https://github.com/docs-plus/docs.plus/issues/922), [#923](https://github.com/docs-plus/docs.plus/issues/923)).
- Fixes the Bottom Dock chatroom breadcrumb collapsing wide paths to `··· › Leaf` and stops toolbar overflow clipping on breadcrumb focus rings. Fixes dropdown menus ignoring caller max-width bounds. Detail: `apps/webapp/CHANGELOG.md` ([#928](https://github.com/docs-plus/docs.plus/issues/928)).
- Fixes nested folded sections collapsing or leaking clones when a parent section folds and unfolds. Removes stray V-notch shadows, horizontal bleed bars above and below crinkles, and dark-mode settle pops. Fixes first crinkle unfold skipping animation after a browser reload. Keeps newly inserted blocks hidden inside folded sections, and hardens caret and bottom-of-document scroll stability around folds. Detail: `apps/webapp/CHANGELOG.md` ([#913](https://github.com/docs-plus/docs.plus/issues/913), [#914](https://github.com/docs-plus/docs.plus/issues/914), [#915](https://github.com/docs-plus/docs.plus/issues/915), [#916](https://github.com/docs-plus/docs.plus/issues/916)).
- Fixes Safari printing `"Loading image…"` placeholders on unscrolled pads by eagerly loading and decoding lazy pad images before print and hiding loading shells in `@media print`. Detail: `apps/webapp/CHANGELOG.md` ([#734](https://github.com/docs-plus/docs.plus/issues/734)).
- Excludes `.js.map` files from `next-pwa` precaching so `sw.js` activates cleanly and serves `/` offline without hitting 404 Sentry-deleted source maps. Detail: `apps/webapp/CHANGELOG.md` ([#571](https://github.com/docs-plus/docs.plus/issues/571), [#733](https://github.com/docs-plus/docs.plus/issues/733)).

### Security

- Hardened the admin API with live token verification (`bypassCache: true`), immediate expired-JWT
  rejection, a dedicated production `ADMIN_ALLOWED_ORIGINS` origin gate, per-admin Redis rate
  limiters (fail-closed on production mutations and confirmation resends), structured
  `event: 'admin.audit'` Loki logging, and a non-retry Traefik `rest-api-admin` router. Self-hosters
  must set `ADMIN_ALLOWED_ORIGINS` and apply the Supabase and Prisma migrations before deploying.
  Detail: `apps/hocuspocus.server/CHANGELOG.md` and `packages/supabase/CHANGELOG.md`.
- Every import is now refused when it holds more than 50,000 nodes, nests deeper than 100
  levels, or when its saved state would pass 12 MiB. A larger document could not open in a browser
  ([#722](https://github.com/docs-plus/docs.plus/issues/722)).
- Added automated CodeQL (`javascript-typescript` and GitHub `actions`, `security-extended`) and
  OpenSSF Scorecard (`publish_results: true`) workflows on GitHub-hosted runners, hardened all
  three legacy Discord workflows with top-level `permissions: {}` and safe env-var shell reads,
  enabled GitHub Secret Protection, Push Protection, and Dependabot malware alerts, and resolved
  all CodeQL production findings (linear URL/image checks, service-worker `message` origin guard,
  inline boot-script `<` escaping, fixed-point HTML stripping, and backslash-safe Markdown alt
  escaping).
- Restricts `workspace_members_select` RLS to each user's own row and mirrors `document_access.is_deleted` fail-closed across chat and notification policies. Scrubs `EmailSentLog` on account erasure, enforces strict preference and push-subscription caps, and adds `EMAIL_UNSUBSCRIBE_SECRET_PREVIOUS` rotation with spam-complaint auto-suppression. Detail: `packages/supabase/CHANGELOG.md`, `apps/hocuspocus.server/CHANGELOG.md` ([#856](https://github.com/docs-plus/docs.plus/issues/856), [#857](https://github.com/docs-plus/docs.plus/issues/857)).
- Hardens `public.message_counter_batch_worker()` as `SECURITY DEFINER` with `SET search_path = public`, revokes browser execution, and limits `EXECUTE` to `service_role`. Detail: `packages/supabase/CHANGELOG.md` ([#876](https://github.com/docs-plus/docs.plus/issues/876)).
- Restricts avatar URLs across the webapp, Service Worker, backend, admin dashboard, and emails to one shared trusted-host allowlist in `@docs.plus/pad-url`. Detail: `packages/pad-url/CHANGELOG.md`, `apps/webapp/CHANGELOG.md`, `apps/admin-dashboard/CHANGELOG.md`, and `packages/email-templates/CHANGELOG.md` ([#640](https://github.com/docs-plus/docs.plus/issues/640)).
- Hardens sharing, invite links, and notifications: fail-closed `INVITE_LINK_SECRET` HMAC tokens in URL fragments (scrubbed from history and Sentry), fail-closed Redis invite rate limiters, server-only `via_agent` chat provenance, and channel-access gating on `mark_workspace_notifications_as_read`. Detail: `apps/hocuspocus.server/CHANGELOG.md`, `apps/webapp/CHANGELOG.md`, and `packages/supabase/CHANGELOG.md`.
- Adds root `package.json` dependency overrides for `css-what` (`^8.1.0`) and `minimatch` (`^11.0.10`), resolving three moderate `linkedom` runtime advisories and one low dev advisory (`bun audit` down to zero runtime findings). Detail: `apps/hocuspocus.server/CHANGELOG.md`.

### Documentation

- `README.md` now includes a top-bar `Status` link to `https://status.docs.plus` and live
  `Uptime (30d)`, `OpenSSF Scorecard`, and `CodeQL` badges, and `.github/WORKFLOWS.md` documents
  the new Compose deploy and security workflows.
- The demo's 2.3.0 section names more fixes: the link rename, the empty title heading, imported
  links, phone link sheets, the iPhone chat icon, Google sign-in branding, the title-row Delete,
  Documents list rows that open in a new tab, and a link preview that no longer changes the
  document.
- The demo now names the Escape key, the three Link previews switches, the link form cleanup,
  underline in Markdown, five more fixes and four more safety changes. Its keys use ⌘ notation
  throughout.
- The whole demo now uses the editor's own formats: ordered and task lists, tables for keys and
  limits, quotes, highlights and a new Mermaid diagram. Every heading and every `/demo/<word>`
  filter link is unchanged. The Writing chapter now says that a highlight marks the one line a
  reader must see first.
- The demo now states the Word import cap per caller, shows bold inline code, and says a
  connected AI app can move a picture or rewrite a section without deleting media.
- Corrected MCP documentation (`docs/mcp/`, `apps/hocuspocus.server/API.md`, `ENV.md`) and
  `context7.json` rules to match shipped code ([#461](https://github.com/docs-plus/docs.plus/issues/461)),
  verified all 13 MCP tools end to end against a local Ollama (`qwen3:8b`) OAuth host and cleared
  tested host markers in `docs/mcp/README.md` ([#357](https://github.com/docs-plus/docs.plus/issues/357)),
  documented `APP_URL` in self-hosting MCP setup
  ([#337](https://github.com/docs-plus/docs.plus/issues/337)), aligned `API.md` outside-media
  plain-link downgrade behavior ([#695](https://github.com/docs-plus/docs.plus/issues/695)), and
  synced all six extension READMEs to `@tiptap/core` and `@tiptap/pm` `^3.33.1`.

### Internal

- Adds an idempotent `make seed-local` command (`SLUG=`, `REVIEWER=`, `CLEAN=1`) with seven local-only safety gates. Each run purges any prior seed document and recreates a six-version multi-user review pad (`Q4 Release Launch Playbook`) with 16 nested headings, Mermaid, tables, YouTube embeds, media diffs, contextual heading chats, media attachments, bookmarks, and all six notification bell types. Detail: `apps/hocuspocus.server/CHANGELOG.md` ([#877](https://github.com/docs-plus/docs.plus/issues/877)).
- Hardened `apps/github-relay` after a `#releases` permission denial (`HTTP 403`) dropped the `v2.3.7` Discord post. Added startup and periodic Discord channel permission checks on internal `GET /health`, every 10 minutes while healthy and every 4 minutes while unhealthy. Stamping the timer before each request keeps failures inside Loki's 10-minute window and stops `incident-github-relay-delivery` from flapping. Gated `CI/CD GitHub Relay` deploys on permission denials, added the Loki alert (`scripts/observability/grafana/provisioning/alerting/rules-app-logs.yml`), and cleared `X-GitHub-Delivery` IDs on dropped jobs for redelivery. Converted release Markdown tables into Discord bullet lists, linked `CHANGELOG.md` and real `Compare Diff` URLs, and capped button URLs at 512 characters. Detail: [`apps/github-relay/CHANGELOG.md`](apps/github-relay/CHANGELOG.md) and [`.github/WORKFLOWS.md`](.github/WORKFLOWS.md).
- Updated `scripts/check-next-server.ts` to skip shell `-c` wrapper processes so unrelated
  worktree shell commands containing `next dev` redirections do not fail the pre-push guard.
- Upgraded the `release-product` skill (`.agents/skills/release-product/SKILL.md`), refactored
  `.claude/workflows/release-product.js` into three sequential stages (`Prep` → `release-note` and
  `COVERAGE.md` → `demo-page` and `banner-brief`), and added
  `.agents/skills/release-product/scripts/check-release.ts` to verify release versions, banners,
  `note-coverage.ts`, multi-group `docs/DEMO.md` benchmark parity and filter-link collisions, prose
  hygiene, and `git merge-base` shipping-release credit before handover.
- Shared the extension byte-budget bench runner under `scripts/lib/extension-bench/`, added PR CI
  checks for `@docs.plus/extension-hypermultimedia` and `@docs.plus/extension-mermaid` alongside
  `@docs.plus/extension-hyperlink`, and deferred `helperOnlyGz` limits on the two new benches
  until pure-annotation opt-in ([#784](https://github.com/docs-plus/docs.plus/issues/784)).
- Fixed rolling-deploy rollback deadlocks in `.github/workflows/prod.docs.plus.yml` (clean up
  failed `NEW_IDS`, assert `HEALTHY == TARGET`), wired `@docs.plus/github-relay` tests into
  `quality-lint.yml` with scoped path detection, hardened `apps/github-relay` (atomic batching,
  strict FIFO retries, 15 s fetch timeouts, live triage updates), cleaned
  `apps/admin-dashboard/docker/Dockerfile.bun`, and hardened `backup-prod.sh` and
  `upgrade-host.sh`.
- Isolated `apps/hocuspocus.server/tests/integration/documents.test.ts` from the live Redis
  duplicate rate limiter via `createDocumentsRouter` so back-to-back `bun run check:ci` runs with
  local Redis up no longer fail with `429 Too Many Requests`.
- Replaced the three legacy Discord workflows (`discord-activity.yml`, `discord-github.yml`, `discord-release.yml`) and their webhook secrets with the standalone `@docs.plus/github-relay` Bun and SQLite service (`apps/github-relay/`, `docker-compose.github-relay.yml`, `.github/workflows/github-relay.docs.plus.yml`), posting live-updating Components V2 cards, weekday `#triage` digests, and 2-week and monthly `#github` shipped reports alongside workspace `Dockerfile.bun` manifest copies and the `scripts/check-ci.ts` test gate. Detail: [`apps/github-relay/CHANGELOG.md`](apps/github-relay/CHANGELOG.md) and [`.github/WORKFLOWS.md`](.github/WORKFLOWS.md).
- Upgraded Uptime Kuma to `louislam/uptime-kuma:2.5.12-slim-rootless` (pinned by digest) in a
  dedicated `docker-compose.uptime-kuma.yml` stack behind Traefik (`status.docs.plus`), with a
  dedicated `/socket.io` router, case-insensitive `/metrics` block, `cap_drop: [ALL]`,
  `512M` memory cap, fail-fast `/app/extra/healthcheck` CI gate, and WAL-safe online SQLite
  backups in `scripts/ops/backup-prod.sh` ([#748](https://github.com/docs-plus/docs.plus/issues/748)).
- `scripts/ops/backup-prod.sh` and three systemd units add off-host backups of the production
  stores. Each dump streams through `age` into object storage, daily or weekly, and nothing is
  staged on the host disk ([#748](https://github.com/docs-plus/docs.plus/issues/748)).
- The image build step samples host load every 5 s and prints an "Image build calls" summary.
  The first sample took 517 s: 83 s backend, 433 s front
  ([#567](https://github.com/docs-plus/docs.plus/issues/567)).
- Extracts private zero-build `@docs.plus/doc-diff` (`packages/doc-diff`). Wires its tests into `scripts/check-ci.ts` and `.github/scripts/detect-change-scopes.sh`, and copies it into the webapp, backend, and admin Dockerfiles. Detail: `packages/doc-diff/CHANGELOG.md` ([#864](https://github.com/docs-plus/docs.plus/issues/864), [#865](https://github.com/docs-plus/docs.plus/issues/865)).
- Adds the volume-guarded `worker-email-complaint-rate-high` (`> 0.10%` 7d) Grafana alert, switches `worker-notification-job-failures` to `for: 0s` across both `push` and `email` `pgmq` queues, and links every worker alert to `docs/RUNBOOK-backend.md` in `scripts/observability/grafana/provisioning/alerting/rules-workers.yml` ([#859](https://github.com/docs-plus/docs.plus/issues/859), [#866](https://github.com/docs-plus/docs.plus/issues/866)).
- Adds `apps/hocuspocus.server/scripts/backfill-follow-state.ts` (dry-run by default) to promote existing owners and editors into 3-state `'following'` without touching passive visitors or sticky mutes ([#863](https://github.com/docs-plus/docs.plus/issues/863)).
- Parallelizes production Docker builds with shared BuildKit cache mounts in `.github/workflows/prod.docs.plus.yml`, wires `check:bundle` into `scripts/check-ci.ts`, and maps `packages/pad-url/*` to `admin=true` in `.github/scripts/detect-change-scopes.sh` ([#566](https://github.com/docs-plus/docs.plus/issues/566), [#567](https://github.com/docs-plus/docs.plus/issues/567), [#733](https://github.com/docs-plus/docs.plus/issues/733)).
- Adds `patches/@tiptap%2Fcore@3.33.1.patch` to fix indented block parsing in Tiptap 3.33.1 ([#723](https://github.com/docs-plus/docs.plus/issues/723)).

## [2.3.8] — 2026-12-05

### Highlights

- **Faster opens and 56 % smaller live collab database.** Clearing legacy `y-tiptap` position-migration maps in place cut `/demo` download size on the collaboration socket by `88 %` (`2,645,182 B` to `298,505 B`), cut `/demo` fill time by `31 %` (`4,135.5 ms` to `2,852 ms`), cut server pad load `p50` by `83 %` (`0.0714 s` to `0.0119 s`) and `p95` by `95 %` (`1.9614 s` to `0.0856 s`), cut WebSocket stall-hours by `91 %` (`57` to `5`, `0` in the last 6 days), and shrank stored pad heads in our live collab database by `56 %` (`41,337,505 B` to `17,904,331 B`) ([#738](https://github.com/docs-plus/docs.plus/issues/738), [#701](https://github.com/docs-plus/docs.plus/issues/701)).
- **Local-first reopen, honest sync chip, and zero leaked tabs.** Reopening a cached pad hydrates from IndexedDB first, cutting socket traffic by `99 %` (`3,586,811 B` to `746 B` sent on a `3.59 MB` pad, `n = 5`, local production build on one laptop) and dropping `1009` disconnects to `none` on a `17,479,621 B` (`16.67 MiB`, over the `16 MiB` frame limit) pad (`n = 1`, `60 s` observation, local production build on one laptop) ([#740](https://github.com/docs-plus/docs.plus/issues/740)). The sync chip waits for server confirmation (`5 of 5` premature `"Synced"` flashes down to `none` under a `1,000 ms` one-way delay, `n = 5`, local production build on one laptop) ([#835](https://github.com/docs-plus/docs.plus/issues/835)), and switching pads 20 times now keeps `1` live document in memory instead of `21` (`95 %` fewer, `2` runs each, local production build on one laptop) ([#781](https://github.com/docs-plus/docs.plus/issues/781), [#782](https://github.com/docs-plus/docs.plus/issues/782)).
- **Duplicate any public document, edit picture alt text, and connect AI tools.** Signed-in people can now duplicate any readable public or Open page into their own editable copy ([#820](https://github.com/docs-plus/docs.plus/issues/820)), edit image **Alt text** from the picture toolbar `⋯` menu ([#798](https://github.com/docs-plus/docs.plus/issues/798)), open `/llms.txt` or **Connect AI app (MCP)** from Command jump (`⌘+⇧+K`) ([#821](https://github.com/docs-plus/docs.plus/issues/821)), fetch raw Markdown on public pages with `Accept: text/markdown` ([#822](https://github.com/docs-plus/docs.plus/issues/822)), and create **Invite only** pads directly from connected AI apps ([#815](https://github.com/docs-plus/docs.plus/issues/815)).
- **Link previews hold up under load, and extensions stay sharp.** In the `1 CPU / 512 MiB` lab test on one laptop, link previews cut burst fetches by `98 %` (`64` to `1`, `3` runs each), cut frozen-cache latency by `96 %` (`3` runs before / `2` after, IP rate limit off), stopped `60 %` good-link loss beside `20` unresponsive sites/s under the new `64`-slot cap (`0 of 2,000`, `3` runs before / `2` after), and cut length-declared image memory by `28–36 %` with zero OOMs (`3` runs each) ([#786](https://github.com/docs-plus/docs.plus/issues/786)–[#791](https://github.com/docs-plus/docs.plus/issues/791)). Extensions remain at `2.3.0` on npm (holding the next family publish for `2.4.0`), while docs.plus runs the new `@docs.plus/extension-hyperlink` (`HyperlinkBase`, single-pass autolink, tree-shaking, 5 link-editing fixes; [#769](https://github.com/docs-plus/docs.plus/issues/769)–[#778](https://github.com/docs-plus/docs.plus/issues/778), [#780](https://github.com/docs-plus/docs.plus/issues/780)) and `@docs.plus/extension-hypermultimedia` (**Alt text**; [#798](https://github.com/docs-plus/docs.plus/issues/798)) improvements from source.
- **Tighter MCP, OAuth, and parser security.** OAuth consent now judges every registered redirect URI ([#810](https://github.com/docs-plus/docs.plus/issues/810)), `/api/mcp` rejects JSON-RPC batch arrays and closes unused subscription streams ([#811](https://github.com/docs-plus/docs.plus/issues/811)), Private-document slug existence is hidden on MCP errors ([#814](https://github.com/docs-plus/docs.plus/issues/814)), Markdown parsing bounds nesting depth at `32` levels ([#812](https://github.com/docs-plus/docs.plus/issues/812)), and `rest-api` serializes large snapshot decodes (`>= 4 MiB`) behind a `768M` cap (`821.8` to `769.4 MiB`, `6 %` less peak memory on concurrent local `.docx` exports, `n = 5`) ([#754](https://github.com/docs-plus/docs.plus/issues/754)).

### Migration

There are **no Supabase or Prisma database migrations** in 2.3.8. Deploy `apps/hocuspocus.server` before `apps/webapp` so `GET /api/documents/:slug/markdown` is live before Next.js content negotiation serves `Accept: text/markdown` ([#822](https://github.com/docs-plus/docs.plus/issues/822)), and raise `rest-api` from `512M` to `768M` ([#754](https://github.com/docs-plus/docs.plus/issues/754)). Follow the full checklist in [`apps/hocuspocus.server/CHANGELOG.md`](apps/hocuspocus.server/CHANGELOG.md#238--2026-12-05).

### Added

- Images now include an **Alt text** action in the media toolbar's `⋯` More actions menu to edit
  or clear a picture's description in one undoable step, syncing the live `<img>` DOM and Markdown
  export ([#798](https://github.com/docs-plus/docs.plus/issues/798)).
- Anyone signed in can now duplicate any readable public or Open document into their own copy
  ([#820](https://github.com/docs-plus/docs.plus/issues/820)).
- AI coding agents and crawlers get `/llms.txt` (`200 text/plain; charset=utf-8`), and Command
  jump (`⌘+⇧+K` / `Ctrl+Shift+K`) adds a **Connect AI app (MCP)** link to `/mcp`
  ([#821](https://github.com/docs-plus/docs.plus/issues/821)).
- Public pad URLs now answer with raw Markdown when a client asks for `Accept: text/markdown`
  (without creating drafts or leaking Private documents)
  ([#822](https://github.com/docs-plus/docs.plus/issues/822)).
- Connected AI apps can now create **Invite only** documents directly through `create_document`
  with `private: true` ([#815](https://github.com/docs-plus/docs.plus/issues/815)).

### Changed

- Server snapshot persistence now clears legacy `@tiptap/y-tiptap` `3.0.10` position-migration
  maps in place without rebuilding document history. State vectors stay equal and stored heads
  shrink: a synthetic `12,551,504 B` (`12.55 MB`) seed drops to `297,365 B` (`97 %` less). In production pass 1,
  the backfill cleared `125` heads (`15,568,003 B` to `4,183,427 B`, `73 %` less, `0` refused),
  and total stored heads fell from `41,337,505 B` (`1,085` heads) to `17,904,331 B` (`1,118`
  heads, `56 %` less; `0` marked left). Opening `/demo` (`n = 10`, production) dropped from
  `2,645,182 B` to `298,505 B` on the collab socket (`88 %` fewer bytes) and from `4,135.5 ms` to
  `2,852 ms` to fill (`31 %` less time); 7-day server room load `p50` fell `0.0714 s` to `0.0119 s`
  (`83 %` less time), `p95` fell `1.9614 s` to `0.0856 s` (`95 %` less time), and WS stall-hours
  fell from `57` to `5` (`91 %` fewer; `0` alerts). Detail: `apps/hocuspocus.server/CHANGELOG.md`
  ([#738](https://github.com/docs-plus/docs.plus/issues/738)).
- Upgraded all `@tiptap/*` packages to `3.33.1` and `@tiptap/y-tiptap` to `^3.3.0`, and removed
  the local `3.0.10` patch. Added one-shot `onContentError` GlitchTip reporting so schema-invalid
  documents cannot fail silently. Detail: `apps/webapp/CHANGELOG.md`
  ([#701](https://github.com/docs-plus/docs.plus/issues/701)).
- The pad collaboration client now waits for the local IndexedDB mirror to hydrate
  (`waitForLocalMirror`, capped at `1,000 ms`, non-blocking when IndexedDB is missing or throws)
  before constructing `HocuspocusProvider`. On reopen (`n = 5`, local production build on one
  laptop): for a `3.59 MB` pad, socket sent bytes fell from `3,586,811 B` to `746 B` (`99 %` less)
  and received bytes fell from `3,586,297 B` to `247 B` (`99 %` less); for a `12.57 MB` pad, sent
  bytes fell from `12,572,169 B` to `746 B` (`99 %` less) and received bytes fell from
  `12,571,655 B` to `247 B` (`99 %` less). On a `17,479,621 B` (`16.67 MiB`, over the `16 MiB`
  frame limit) local copy (`n = 1`, `60 s` observation, local production build on one laptop),
  `1009` closes fell from `1` to `none` (`82 %` fewer bytes sent). Detail:
  `apps/webapp/CHANGELOG.md` ([#740](https://github.com/docs-plus/docs.plus/issues/740)).
- The pad sync status chip now waits for server confirmation via `unsyncedChanges` instead of
  claiming `"Synced"` on local transmit alone. Under a `1,000 ms` one-way WebSocket delay
  (`n = 5`, local production build on one laptop), premature `"synced"` fell from `5 of 5` to
  `0 of 5` (`none`). Detail: `apps/webapp/CHANGELOG.md`
  ([#835](https://github.com/docs-plus/docs.plus/issues/835)).
- Link previews hold up under heavy load. On one server at 1 CPU and 512 MiB in a lab test on one
  laptop: a flood of link previews no longer crashes it, length-declared images use `28–36 %` less
  memory (`503–511.4 MiB` to `323.2–359.7 MiB`) at 100 per second (`0/3` OOMs at `200/s`, `3` runs
  each), a frozen cache answers in `96 %` less time (`10,044.88–10,076.01 ms` to `315.75–316.58 ms`,
  `3` runs before / `2` after, IP rate limit off), and 500 requests for one new link make `1` fetch
  instead of `64` (`98 %` fewer, `3` runs each). Under the new `64`-slot cap, a preview for a site
  that never answers now gives up after `3 s` instead of `8 s`, so beside 20 such links per second,
  good links no longer lose their preview (`0 of 2,000` vs `1,208–1,210 of 2,000`, `3` runs before /
  `2` after). Detail:
  `apps/hocuspocus.server/CHANGELOG.md`
  ([#786](https://github.com/docs-plus/docs.plus/issues/786),
  [#787](https://github.com/docs-plus/docs.plus/issues/787),
  [#789](https://github.com/docs-plus/docs.plus/issues/789),
  [#790](https://github.com/docs-plus/docs.plus/issues/790),
  [#791](https://github.com/docs-plus/docs.plus/issues/791)).
- `rest-api` now runs one large snapshot decode (`>= 4 MiB`) at a time across export, duplicate,
  content read, version read, version diff, and MCP cold read, and raises its memory limit from
  `512M` to `768M`. A second large read waits up to `10 s` and returns `503` (`Retry-After: 10`)
  if the slot stays busy; exports show `"This document is busy. Try again in a few seconds."` and
  duplicate shows `"The server is busy right now. Try again in 10 seconds."`. In local `n = 5`
  concurrent `12.55 MB` `.docx` exports on one laptop, peak RSS dropped from `821.8 MiB` to
  `769.4 MiB` (`6 %` less); over 7 days on our live site, peak RSS stayed below baseline
  (`318,136,320 B` vs `356,745,216 B`, `0` restarts, `0` large-decode fires). Detail:
  `apps/hocuspocus.server/CHANGELOG.md`
  ([#754](https://github.com/docs-plus/docs.plus/issues/754)).
- MCP live reads and writes now route directly to the collaboration replica holding the open room
  through a Redis room-owner registry, eliminating stale `rev` conflicts across replicas. Detail:
  `apps/hocuspocus.server/CHANGELOG.md` ([#816](https://github.com/docs-plus/docs.plus/issues/816)).
- The OAuth consent page now evaluates every registered redirect URI (weakest trust wins), marks
  Cursor as `"On this computer"` (`local`), and limits client redirect lookups
  ([#810](https://github.com/docs-plus/docs.plus/issues/810)).
- Extension improvements running in docs.plus (npm lockstep publish held for `2.4.0`):
  `@docs.plus/extension-hyperlink` adds `HyperlinkBase` (`-6,623 B` min / `-1,982 B` gz vs prior
  `Hyperlink`, `-6,873 B` min / `-2,086 B` gz vs HEAD `Hyperlink` on a StarterKit app via esbuild
  on one laptop; `-2 kB` first-load JS in docs.plus, local `build:ci`), single-pass autolink
  (`43–48 %` less paste time, `17–24 %` less select-all Bold time in the 2,000-line extension
  benchmark, `6` sessions in headless Chrome on one laptop — not a full pad), tree-shakeable ESM
  helpers (`normalizeHref` `121,842 B` to `9,861 B` gz, `91 %` smaller; `368,244 B` to `19,997 B`
  min, `94 %` smaller, esbuild on one laptop), and typed special-URL rows. Detail:
  `extensions/extension-hyperlink/CHANGELOG.md`, `packages/floating-popover/CHANGELOG.md`
  ([#769](https://github.com/docs-plus/docs.plus/issues/769),
  [#773](https://github.com/docs-plus/docs.plus/issues/773),
  [#774](https://github.com/docs-plus/docs.plus/issues/774),
  [#775](https://github.com/docs-plus/docs.plus/issues/775),
  [#776](https://github.com/docs-plus/docs.plus/issues/776)).

### Fixed

- Markdown paste no longer freezes a live pad on deep input, keeps pasted links on `hyperlink`,
  and reliably detects tables, task lists, and multi-heading pastes
  ([#817](https://github.com/docs-plus/docs.plus/issues/817)).
- Typing a closing ` ``` ` or `~~~` fence and pressing `Enter` exits code blocks cleanly,
  opening fences accept tags like `c++` and `c#`, and WebDriver browser sessions suppress the
  new-pad pro-tip toast ([#818](https://github.com/docs-plus/docs.plus/issues/818)).
- The pad editor, Pad title, toolbar, and Block style control now expose complete accessible
  names and ARIA roles ([#819](https://github.com/docs-plus/docs.plus/issues/819)).
- MCP read media markers (`[image: <alt>]`, `[upload in progress]`, `[file]`), Open-document
  refusals, `move_block` annotations, write-tool `outputSchema`, MCP CORS headers, and edit-tool
  guards in `replace_text`, `append_to_document`, and `rewrite_section` are fixed
  ([#813](https://github.com/docs-plus/docs.plus/issues/813),
  [#814](https://github.com/docs-plus/docs.plus/issues/814)).
- Links behave: formatting part of a link keeps the whole link (in both the pad and chat composer),
  a link keeps its own address when you type next to it, a removed link stays removed while others
  edit, Enter inside a link gives two linked halves that one undo joins again, and a dictated
  phrase links a URL in its middle.
  Detail: `extensions/extension-hyperlink/CHANGELOG.md`
  ([#770](https://github.com/docs-plus/docs.plus/issues/770),
  [#771](https://github.com/docs-plus/docs.plus/issues/771),
  [#772](https://github.com/docs-plus/docs.plus/issues/772),
  [#778](https://github.com/docs-plus/docs.plus/issues/778),
  [#780](https://github.com/docs-plus/docs.plus/issues/780)).
- Moving between pads no longer keeps the pads you left in memory. After 20 pad switches, live
  documents fall from 21 to 1 (`95 %` fewer, `2` runs each), in a local production build on one
  laptop
  ([#781](https://github.com/docs-plus/docs.plus/issues/781),
  [#782](https://github.com/docs-plus/docs.plus/issues/782)).
- GlitchTip web and worker containers now share a named `glitchtip-uploads` volume at
  `/code/uploads`. Uploaded webapp sourcemaps persist across restarts, assemble into
  `sourcecode_debugsymbolbundle` (`0` to `110` bundles), and symbolicate live production client
  events back to original `src/` paths and source lines
  ([#841](https://github.com/docs-plus/docs.plus/issues/841)).
- The admin Documents row-actions menu now renders in a Floating UI portal so it is never clipped
  by the table's horizontal scroll box, even on single-row search results. Detail:
  `apps/admin-dashboard/CHANGELOG.md` ([#849](https://github.com/docs-plus/docs.plus/issues/849)).
- Creating a document with initial content now selects only public metadata columns, fixing
  `BigInt` JSON serialization on `POST /api/documents`. Detail:
  `apps/hocuspocus.server/CHANGELOG.md` ([#855](https://github.com/docs-plus/docs.plus/issues/855)).

### Security

- The MCP HTTP transport now rejects JSON-RPC batch arrays, disables unused live-subscription
  streams, closes rate-limit bypasses, closes the Private-document slug existence oracle on MCP
  access errors, and bounds Markdown nesting depth (`MAX_MARKDOWN_NESTING = 32`) and AST size
  before recursive walks
  ([#811](https://github.com/docs-plus/docs.plus/issues/811),
  [#812](https://github.com/docs-plus/docs.plus/issues/812),
  [#814](https://github.com/docs-plus/docs.plus/issues/814)).

### Documentation

- Synced public docs and the demo page for `2.3.8`: added `## docs.plus 2.3.8` (with `d26`–`d29`
  illustrations, grouped benchmark tables, and a Mermaid AI/Markdown flow) and fixed four body
  truth-drift items in `docs/DEMO.md`; refreshed `.github/assets/star-demo-{light,dark}.webp`
  (`100` stars); updated `README.md`, `docs/media-in-markdown.md`, `docs/mcp/{README,reference}.md`,
  `apps/hocuspocus.server/API.md`, `docs/api/{README,authentication}.md`, and
  `docs/self-hosting/{README,install}.md` (Cursor `"On this computer"`, Invite only create,
  `[image: <alt>]`, `has no owner`, `32`-level nesting cap, `400`/`404`/`415` MCP transport
  errors, dedicated rate limiters, `14 GB` RAM, and eight Traefik host rules)
  ([#798](https://github.com/docs-plus/docs.plus/issues/798),
  [#810](https://github.com/docs-plus/docs.plus/issues/810)–[#812](https://github.com/docs-plus/docs.plus/issues/812),
  [#814](https://github.com/docs-plus/docs.plus/issues/814),
  [#815](https://github.com/docs-plus/docs.plus/issues/815),
  [#820](https://github.com/docs-plus/docs.plus/issues/820)–[#822](https://github.com/docs-plus/docs.plus/issues/822)).

### Internal

- Webapp server logs in production now write single-line Pino JSON (`level` `20`/`30`/`40`/`50`,
  `time`, `msg`, and cycle-safe serialized errors/context) so Alloy extracts `level="50"` for
  Loki and Grafana alerts without changing browser or local dev logs. Detail:
  `apps/webapp/CHANGELOG.md` ([#711](https://github.com/docs-plus/docs.plus/issues/711)).
- Bounded extension Cypress browser concurrency (`EXTENSION_CONCURRENCY=3`, 2 s stagger,
  longest-first scheduling, 15 s heartbeats) and parallelized independent `scripts/check-ci.ts`
  gates across four stages, cutting full local `check:ci` from `354.6 s` to `176.3 s` (`50 %` less
  time) and all six extension Cypress suites from `253.0 s` (with `> 15 m` hangs) to `89.2 s`
  (`64 %` less time, `0` hangs) on one macOS laptop
  ([#868](https://github.com/docs-plus/docs.plus/issues/868)).
- Added `scripts/bench-sync-chip.ts`, `scripts/check-sync-chip.ts`, and `scripts/proxy-ws-delay.ts`
  to benchmark pad sync-chip timing over a delayed WebSocket proxy and verify content safety
  checks ([#835](https://github.com/docs-plus/docs.plus/issues/835)).
- Raised `realtime-ws-loaded-bytes` Grafana threshold from `30e6 B` to `50e6 B` from observed
  production RSS slope ([#842](https://github.com/docs-plus/docs.plus/issues/842)), added
  link-metadata metrics and `1 CPU / 512 MiB` lab benchmark suites
  ([#792](https://github.com/docs-plus/docs.plus/issues/792),
  [#793](https://github.com/docs-plus/docs.plus/issues/793)), accepted the measured image-stream
  outbound-fetch ruling ([#788](https://github.com/docs-plus/docs.plus/issues/788)), and closed
  link-icon viewport lazy-loading as measured with no code change
  ([#777](https://github.com/docs-plus/docs.plus/issues/777)).

## [2.3.7] — 2026-11-30

### Highlights

- **New pads keep saving through an early server restart.** In a local test that killed the
  collaboration server inside a new pad's first 10 s window, 7 of 10 pads saved nothing before,
  and 0 of 10 after (100 % fewer, n = 10; 7-day production and real iPhone checks pass)
  ([#799](https://github.com/docs-plus/docs.plus/issues/799)).
- **Safari's offline copy stays compact and never blocks live sync.** In Safari 27.2, 13 offline
  update rows compact to 1 row on every reload across 5 reloads, and deleting the offline copy
  keeps live edits syncing to another browser in 452 ms ([#751](https://github.com/docs-plus/docs.plus/issues/751)).
- **Word import and export stay within safe memory bounds.** A crafted Word table cell that added
  577.6 MB on export now adds 10.6 MB (98 % less memory, one laptop, n = 5), and Word import
  warns when tracked changes were accepted ([#677](https://github.com/docs-plus/docs.plus/issues/677)).
  A 298 KiB Word file that unpacked to 39 MiB and added 841.9 MiB is now refused; no admitted file
  measured adds more than 219.0 MiB (73 % less memory, one laptop, n = 5)
  ([#577](https://github.com/docs-plus/docs.plus/issues/577)).
- **Richer Mermaid diagrams with Pele 1.13.0.** Diagram labels accept `<sub>`, `<sup>`, `<code>`
  and `<kbd>`, keep `List<T>` intact, stay readable on custom fills in dark themes, and report
  error line numbers through MCP ([#805](https://github.com/docs-plus/docs.plus/issues/805)).
- **Faster AI-app edits and zero duplicate versions.** On one laptop (n = 5), an MCP edit on a
  3.6 MB pad fell from 2,273.5 ms to 274.5 ms held (87 % less time) and 3,470.9 ms to 1,554.4 ms
  cold (55 % less time) ([#726](https://github.com/docs-plus/docs.plus/issues/726)). In production
  over 7 days, duplicate byte-equal adjacent versions fell from 5 of 414 (1.20 %) to 0 of 624
  (0 %, with 7 live unchanged saves skipped), and local orphan save data fell from 298 MB to none
  ([#704](https://github.com/docs-plus/docs.plus/issues/704)).
- **Hardened production stack and faster engineering loops.** Production moved in place from
  Debian 11 to Debian 13 (known package CVEs 6,515 to 1,527, 76 % fewer; [#747](https://github.com/docs-plus/docs.plus/issues/747)),
  Traefik moved to v3.7.18 with 300 s upload timeouts and doubled CPU ([#746](https://github.com/docs-plus/docs.plus/issues/746),
  [#802](https://github.com/docs-plus/docs.plus/issues/802), [#803](https://github.com/docs-plus/docs.plus/issues/803)),
  monitoring self-logs fell 99 % (1,392,680 to 1,343 lines/day; [#712](https://github.com/docs-plus/docs.plus/issues/712)),
  webapp Docker installs (shipped in 2.3.0, measured here) fell 84 % (158.0 s to 24.8 s; [#559](https://github.com/docs-plus/docs.plus/issues/559)),
  docs-only CI fell 81 % (278 s to 52 s; [#563](https://github.com/docs-plus/docs.plus/issues/563)),
  and Bun 1.4.5 typecheck/format gates cut local checks by 91 % and 98 % ([#794](https://github.com/docs-plus/docs.plus/issues/794),
  [#795](https://github.com/docs-plus/docs.plus/issues/795)).

### Changed

- An AI app's edit returns sooner. The server no longer waits 1 s after each of the two saves in
  one edit. On one laptop (n = 5, 3.6 MB pad, `804fc4aa0` confound), an MCP edit fell from
  2,273.5 ms to 274.5 ms held (87 % less time) and from 3,470.9 ms to 1,554.4 ms cold (55 % less
  time); store job mean rose 11 % held and 27 % cold, and cold reads rose 22 %. Detail:
  `apps/hocuspocus.server/CHANGELOG.md` ([#726](https://github.com/docs-plus/docs.plus/issues/726)).
- History no longer gains a second version when one pad state is saved twice, as happens when two
  servers hold the same pad. The latest version is kept, and it lists every editor of that save.
  Over 7 days in production, byte-equal adjacent versions fell from 5 of 414 (1.20 %) to 0 of 624
  (0 %, 7 live unchanged saves skipped), and local orphan claim-check data fell from 298 MB to
  none (n = 5). Detail: `apps/hocuspocus.server/CHANGELOG.md`
  ([#704](https://github.com/docs-plus/docs.plus/issues/704)).
- Diagrams draw with Pele 1.13.0, up from 1.8.0. Labels take more HTML tags, such as `<sub>`,
  `<sup>`, `<code>` and `<kbd>`, and text such as `List<T>` stays whole. Labels on a custom fill
  stay readable in dark themes. When an agent writes a diagram with a mistake, the MCP now names
  its line ([#805](https://github.com/docs-plus/docs.plus/issues/805)).
- Word import warns when tracked changes were accepted (`17 of 17` tracked files warned first,
  `0 of 130` clean files had false warnings), and Word export clamps extreme table spans
  (`MAX_TABLE_SPAN = 64`), cutting memory added by one crafted cell from 577.6 MB to 10.6 MB
  (98 % less memory, one laptop, n = 5) ([#677](https://github.com/docs-plus/docs.plus/issues/677)).
- Each person now gets one save notice and one access notice per event, not one per
  collaboration replica. With 2 replicas in a local test, each client got 2 save notices per save
  before and 1 after (50 % fewer). Detail: `apps/hocuspocus.server/CHANGELOG.md`
  ([#758](https://github.com/docs-plus/docs.plus/issues/758)).
- Typing in a pad no longer writes the same save status to the workspace store on every keystroke
  (101 writes per 100 characters to 2, local profiling build, n = 5; not a speed gain). Detail:
  `apps/webapp/CHANGELOG.md` ([#736](https://github.com/docs-plus/docs.plus/issues/736)).

### Fixed

- A new pad keeps saving when the collaboration server restarts in its first seconds. Before,
  typing after such a restart could stay in the browser only. In a local test, 7 of 10 pads saved
  nothing before, and 0 of 10 after (100 % fewer, n = 10); 7-day production and real iPhone
  checks pass. Detail: `apps/webapp/CHANGELOG.md`
  ([#799](https://github.com/docs-plus/docs.plus/issues/799)).
- Safari's offline copy compacts reliably and a closed offline copy never stops live sync. In
  Safari 27.2, 13 update rows compact to 1 row on every reload across 5 reloads, deleting the
  offline copy keeps live edits syncing in 452 ms, and 7-day production `idb:compact` traces fell
  to 2 (71 % fewer than the 7-trace bar) with 0 uncaught errors. Detail:
  `apps/webapp/CHANGELOG.md` ([#751](https://github.com/docs-plus/docs.plus/issues/751)).
- When a chat message fails to send, the list now scrolls with the taller failed message, so its
  Retry button shows in full. In a local Linux test, the list stopped 16 px short before, and only
  8 of 24 px of Retry showed ([#730](https://github.com/docs-plus/docs.plus/issues/730)).
- Slow media uploads past 60 s now finish (`readTimeout: 300s`; 5 of 5 10 MiB uploads over
  102.49–102.52 s returned `200` vs `502` at 60.21 s before), and when a client closes a media
  upload before the body finishes, the server logs `499 CLIENT_CLOSED_REQUEST` instead of `500` and
  sends no error alert ([#803](https://github.com/docs-plus/docs.plus/issues/803)).
- GlitchTip browser counts are usable again: `next-pwa` service-worker register rejections are
  filtered (0 in 7-day production read), and the temporary Safari IndexedDB flood throttle was
  removed after `#751` passed 7 days in production. Detail: `apps/webapp/CHANGELOG.md`
  ([#752](https://github.com/docs-plus/docs.plus/issues/752)).
- Fixed the README demo link for the table of contents so it opens the TOC section instead of an
  empty view ([#809](https://github.com/docs-plus/docs.plus/issues/809)).
- Rebuilt `packages/supabase/seed.sql` for the `#755` function revokes and gated seed drift in
  `check:ci` ([#808](https://github.com/docs-plus/docs.plus/issues/808)).

### Security

- Traefik moves to pinned `v3.7.18` with `aliasHeadersStrategy: delete`, `cpus: '2.0'`, and a
  `300s` HTTPS `readTimeout`, drops `www.new.docs.plus`, and redirects `www.docs.plus` to
  `docs.plus` ([#746](https://github.com/docs-plus/docs.plus/issues/746),
  [#802](https://github.com/docs-plus/docs.plus/issues/802),
  [#803](https://github.com/docs-plus/docs.plus/issues/803)). Under a local flood test (n = 5),
  edge CPU throttling fell from 23.18 s to 0.05–0.19 s (99 % less) and median `/health` fell from
  0.261 s to 0.012–0.118 s. **Self-hosters:** see Migration.
- A Word import now parses one at a time per server process, caps unpacked Word XML text at
  2.5 MiB and 14,500 tags, caps pictures at 128 (`413 TOO_MANY_IMAGES`), and rejects zip files
  whose entry counts disagree (`422`). A 298 KiB Word file that unpacks to 39 MiB used to add
  841.9 MiB; now it is refused and no admitted file we measured adds more than 219.0 MiB (73 %
  less memory, one laptop, n = 5). Three concurrent imports held `/health` for at most 978 ms vs
  1,678 ms (41 % less time). Detail: `apps/hocuspocus.server/CHANGELOG.md`
  ([#577](https://github.com/docs-plus/docs.plus/issues/577)).
- The production server moved in place from Debian 11 to Debian 13, one release at a time. Known
  security issues (CVEs) in installed packages fell from 6,515 to 1,527 (76 % fewer), fixed-not-installed
  from 117 to 11 (90 % fewer). Linux kernel 5.10 to 6.12, OpenSSL 1.1.1w to 3.5.7, OpenSSH 8.4p1
  to 10.0p1, Docker 29.1.3 to 29.10.0. In the 24 h after the move, 0 alerts fired and 0 save jobs
  failed ([#747](https://github.com/docs-plus/docs.plus/issues/747),
  [#708](https://github.com/docs-plus/docs.plus/issues/708)).
- Grafana's internal `/metrics` page is no longer public (4 of 6 paths to 0; `/metrics` 905,142 B
  `200` to 19 B `404`, 99 % fewer bytes) ([#745](https://github.com/docs-plus/docs.plus/issues/745)).
- The webapp's image route, `/_next/image`, no longer fetches remote hosts (3 of 3 remote probe
  pictures came back before, 0 of 3 after) ([#641](https://github.com/docs-plus/docs.plus/issues/641)).
- New dependency versions now wait 3 days before `bun add`, a new resolve, Dependabot or
  `bun run update` takes them (3 of 3 intake paths), and `npm-check-updates` is pinned to 23.1.1
  ([#653](https://github.com/docs-plus/docs.plus/issues/653)).
- The production deploy writes env files as owner-only (`install -m 600`; world-readable prod env
  files 10 to 0) ([#742](https://github.com/docs-plus/docs.plus/issues/742)).
- The production deploy runner moved to `/opt/actions-runner/prod` under its `svc.sh` systemd unit
  with a runner-only `.env`; `Runner.Worker` app secret keys fell from 74 to 0 (100 % fewer)
  ([#743](https://github.com/docs-plus/docs.plus/issues/743)).
- Production SSH is now keys-only (`PasswordAuthentication no`, offered auth methods 2 to 1), with
  `fail2ban` protecting `sshd` through the `systemd` backend and Recovery Console proven
  ([#744](https://github.com/docs-plus/docs.plus/issues/744)).
- Google Analytics is turned off for production: Home-to-pad navigation no longer leaks pad
  addresses to Google (`5 of 5` to `0 of 5` trials), stored values are queued for deletion with
  2-month retention, and `/privacy` no longer lists Google Analytics
  ([#741](https://github.com/docs-plus/docs.plus/issues/741)).
- Per-connection collaboration sync byte histograms (`ws_sync_message_bytes`,
  `ws_sync_window_bytes`) are live in production to measure sync traffic budgets
  ([#659](https://github.com/docs-plus/docs.plus/issues/659)).

### Documentation

- Published [`docs/benchmarks/bun-1.4.md`](docs/benchmarks/bun-1.4.md), a consolidated Bun 1.4.x
  benchmark report covering type checking, formatting, unit tests, sync-byte bounds, lockfile
  guards and image installs with audited ranges and conditions
  ([#660](https://github.com/docs-plus/docs.plus/issues/660),
  [#649](https://github.com/docs-plus/docs.plus/issues/649)).
- Self-hosting: `docker-compose.prod.yml` now has seven `Host(` lines, not six. The new
  `rest-api-mcp` router serves `/api/mcp`. With the bundled Traefik, edit its `Host` too, as
  [Install, step 4](docs/self-hosting/install.md#4-point-your-domains-at-the-server) lists
  ([#726](https://github.com/docs-plus/docs.plus/issues/726)).
- `CONTRIBUTING.md`, the three app READMEs and the `eslint-config` README now name `bun fmt` and
  `bun check --no-script` as the format and type-check commands
  ([#794](https://github.com/docs-plus/docs.plus/issues/794),
  [#795](https://github.com/docs-plus/docs.plus/issues/795)).
- `README.md` now shows an animated light and dark star demo under Community and support, refreshed to live repository counts (`100` stars, `17` forks, `6` watching) for 2.3.7.
- Added a `docs.plus 2.3.7` section to `docs/DEMO.md` with its audited numbers and light/dark
  release banner.

### Migration

- **Traefik `v3.7.18`:** Pull `traefik:v3.7.18` before deploying, remove `dynamic/redirects.yml`
  beside `dynamic/tiny.yml`, and roll back the image tag and `scripts/traefik/traefik.yml`
  together because `v3.6` refuses `aliasHeadersStrategy`
  ([#746](https://github.com/docs-plus/docs.plus/issues/746)).
- **MCP Traefik router:** Edit the new `rest-api-mcp` `Host(` line in `docker-compose.prod.yml`
  if you use the bundled Traefik ([#726](https://github.com/docs-plus/docs.plus/issues/726)).
- **Observability deploy order:** Deploy `back` before `observability` so `worker-job-failures`
  does not page on retries counted by older workers. See
  [`apps/hocuspocus.server/CHANGELOG.md`](apps/hocuspocus.server/CHANGELOG.md#migration).

### Internal

- Added `scripts/render-star-demo.ts` and `.github/assets/star-demo.source.html` to build the light and dark README star WebP demos offline using workspace Playwright and `img2webp`, wired into `.claude/workflows/release-product.js` and `.agents/skills/release-product/SKILL.md`.
- Webapp Docker image installs fell from 158.0 s to 24.8 s (84 % less time, n = 6 before / n = 15
  after; install changes shipped in 2.3.0, measured here) ([#559](https://github.com/docs-plus/docs.plus/issues/559)).
- Guarded the all-zeros `github.event.before` fallback in `.github/workflows/prod.docs.plus.yml`
  to `push` events so pull requests evaluate change scopes. Docs-only and `.agents/**` PRs pass
  CI in 52 s median (48–55 s, 81 % less time vs 278 s median, 0 of 3 build/test jobs), README
  media skips extension suites (1 to 0 jobs), and admin-only PRs run 2 of 4 gate jobs
  ([#562](https://github.com/docs-plus/docs.plus/issues/562),
  [#563](https://github.com/docs-plus/docs.plus/issues/563),
  [#759](https://github.com/docs-plus/docs.plus/issues/759)).
- The web app and the admin dashboard pin `@sentry/nextjs` at 11.10.0 because 11.13.0+ loads a
  Bun-only file that Next standalone does not trace ([#807](https://github.com/docs-plus/docs.plus/issues/807)).
- The critical store-failure alert now pages on one save that failed all attempts (`retried`
  counted separately), and `/api/mcp` gets its own Traefik router and edge latency panel
  ([#726](https://github.com/docs-plus/docs.plus/issues/726)).
- CI runs Bun 1.4.5, up from 1.4.4, matching production images
  ([#806](https://github.com/docs-plus/docs.plus/issues/806)).
- `bun run typecheck` runs `bun check --no-script` across all 15 workspaces: 5.28 s to 0.44 s on
  one laptop (91 % less time, n = 5; 22 s to 2 s in CI, 90 % less time)
  ([#794](https://github.com/docs-plus/docs.plus/issues/794)).
- The format gate runs `bun fmt` instead of Prettier: 10.82 s to 0.15 s on one laptop (98 % less
  time, n = 5; `check:ci` 97.24 s to 85.54 s, 12 % less time)
  ([#795](https://github.com/docs-plus/docs.plus/issues/795)).
- Monitoring self-logs dropped from 1,392,680 to 1,343 lines a day (99 % fewer, 7 days in
  production), Loki got 768 MiB and query range caps, and Alloy keeps log positions on its volume
  (271,824 to 176 re-sent lines on recreate, 99 % fewer)
  ([#712](https://github.com/docs-plus/docs.plus/issues/712),
  [#783](https://github.com/docs-plus/docs.plus/issues/783)).
- Prometheus keeps 45 days of metrics (up from 15 d) under a 3 GiB cap with `prometheus-tsdb-loss`
  and `prometheus-tsdb-near-cap` rules; 18-day read confirmed baseline `1793145600` intact at
  33.0 % of cap ([#749](https://github.com/docs-plus/docs.plus/issues/749)).
- Observability deploys validate Grafana rules in a throwaway container before deploying and fail
  on any rule in error health ([#753](https://github.com/docs-plus/docs.plus/issues/753)).
- Alert rules and App Performance panels exclude health probes (which were 92.8 % of REST
  requests), fix wrong panel values (10 to none), add Postgres disk/growth alerts (256 MiB / 24 h),
  event-loop 1 s stall panel and warning, store phase/size/loaded-bytes metrics, worker
  concurrency=1 with 2 GiB cap, push deactivation metrics, shutdown open-work logs, and alert text
  fixes ([#607](https://github.com/docs-plus/docs.plus/issues/607),
  [#642](https://github.com/docs-plus/docs.plus/issues/642),
  [#703](https://github.com/docs-plus/docs.plus/issues/703),
  [#710](https://github.com/docs-plus/docs.plus/issues/710),
  [#727](https://github.com/docs-plus/docs.plus/issues/727),
  [#729](https://github.com/docs-plus/docs.plus/issues/729),
  [#737](https://github.com/docs-plus/docs.plus/issues/737),
  [#750](https://github.com/docs-plus/docs.plus/issues/750),
  [#760](https://github.com/docs-plus/docs.plus/issues/760),
  [#761](https://github.com/docs-plus/docs.plus/issues/761)).
- Removed the dead stage pipeline (`stage.docs.plus.yml`, env template, docs)
  ([#725](https://github.com/docs-plus/docs.plus/issues/725)).
- Made CI failure alerts reach Telegram (`runner-watchdog` secrets set; browser suites alert only
  on green-to-red flips) and fixed both browser suites to pass 10 consecutive runs on `main`
  ([#557](https://github.com/docs-plus/docs.plus/issues/557),
  [#730](https://github.com/docs-plus/docs.plus/issues/730)).
- Cleaned up `apps/hocuspocus.server/bunfig.toml` (removed stray `~` folder; `bun test` 16.93 s to
  16.21 s, 4 % less time) ([#657](https://github.com/docs-plus/docs.plus/issues/657)).
- Added `scripts/ops/upgrade-host.sh` (staged host upgrade + ICU guard for runner)
  ([#747](https://github.com/docs-plus/docs.plus/issues/747),
  [#708](https://github.com/docs-plus/docs.plus/issues/708)).
- Added the shared content-safety checklist, Measured format, Benchmark template, and
  `note-coverage.ts` verification to the `release-product` skill
  ([#762](https://github.com/docs-plus/docs.plus/issues/762)).

## [2.3.6] — 2026-11-16

### Highlights

- **The home page sends your browser 75 % less code.** On our live site, the home page code,
  compressed, fell from 3,869,403 to 965,119 bytes, from 2026-11-10 to 2026-11-11. This counts each
  file the home page lists, fetched once, except `polyfills` and `_ssgManifest`. Google Analytics is
  not counted ([#732](https://github.com/docs-plus/docs.plus/issues/732)).
- **Our server gets a document faster since the database move. This is a server change, not docs.plus
  code.** On 2026-11-11 the database that stores documents moved from New York (NYC1) to London,
  with an upgrade from PostgreSQL 14 to 18.6. In the first 24 hours on our live site, the typical
  time (the middle request) for our server to get a document fell from 180 ms to 7.5 ms, 96 % less
  time. In the slow case, where 1 request in 20 was slower, it fell from 1,365 ms to 46.5 ms, 97 %
  less. The typical time for the database to answer one test question fell from 72.6 ms to 5.0 ms,
  93 % less. London also answered more requests: 3,213 against 608 per 24 hours. This is one
  server step, not the time to open a document. Large documents did not load faster. A server you
  run yourself does not get this from the upgrade ([#728](https://github.com/docs-plus/docs.plus/issues/728)).

### Changed

- Home and pads load less JavaScript. The social-link icons now ship as the 71 icons they use,
  not three whole icon packs. On production, Home's JavaScript over the wire, compressed, fell from
  3,869,403 B to 965,119 B, 75 % less (2026-11-10 to 2026-11-11). This counts every script Home
  lists, fetched once, except `polyfills` and `_ssgManifest`. Google Analytics is not counted ([#732](https://github.com/docs-plus/docs.plus/issues/732)).

### Security

- Three notification lookups no longer answer a signed-out caller. They now need a signed-in
  session, the only kind the app uses ([#755](https://github.com/docs-plus/docs.plus/issues/755)).

### Documentation

- The demo's What's new has a docs.plus 2.3.6 part, with its measured numbers and where each was
  measured.

## [2.3.0] — 2026-11-09

### Highlights

- **Links now show where they go.** A link icon before each pad link shows the site's
  favicon, the docs.plus logo, or a mail or phone glyph. A link with no icon stays a plain
  link. Links in posted chat messages show the same icons ([#516](https://github.com/docs-plus/docs.plus/issues/516),
  [#678](https://github.com/docs-plus/docs.plus/issues/678)).
- **A hovercard previews a link before you open it.** On a desktop pad, rest the pointer on
  a link. A web link shows the page's picture, title and description, and our server fetches
  all of it. A link to another pad, a heading, a chat or a version gets its own card
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- **A shared pad link shows what is inside.** In a chat app or on a social site, the link to a
  public pad with an owner shows a social card. The card has the pad's name and its first
  paragraph or section names. It never shows a person's name, a face or message text, and a Private pad never gets
  one. Self-hosters turn each kind on with `SOCIAL_CARD_KINDS`
  ([#663](https://github.com/docs-plus/docs.plus/issues/663)).
- **Faster and steadier.** In a dev build, the frame that first draws a 2000-link pad took
  213 ms before this release, with no link icons. Now it takes 129 ms with the new icons ([#516](https://github.com/docs-plus/docs.plus/issues/516)). In
  headless Chrome on a dev build, 20 reloads used to leave 42 offline copies (22.6 MB). Now
  one copy stays (0.55 MB) ([#638](https://github.com/docs-plus/docs.plus/issues/638)). A
  slow Supabase read no longer sends a pad to the error page. The pad renders in about 2 s
  when one read stalls, or about 4 s when both do ([#596](https://github.com/docs-plus/docs.plus/issues/596)).

### Breaking

- Pull `traefik:v3.6` at 3.6.18 or later, or Traefik does not start. The bundled
  `traefik.yml` now drops query strings from the access log, and older builds refuse that key
  ([#515](https://github.com/docs-plus/docs.plus/issues/515)). After the pull,
  `docker run --rm traefik:v3.6 version` prints the build you have.
- Set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, or the production worker reports
  unhealthy. The repository deploy then rolls back
  ([#608](https://github.com/docs-plus/docs.plus/issues/608)).
- `get_document_member_previews`, `get_document_members` and
  `admin_get_document_member_counts` take a document id, not a slug. `p_slugs` becomes
  `p_document_ids`, and `p_slug` becomes `p_document_id`. The webapp and the REST server in this
  release send the new names ([#574](https://github.com/docs-plus/docs.plus/issues/574)).
- `POST /api/email/send-digest` is removed, and it now answers 404. Nothing in the repo called
  it. Digests send only through the email queue
  ([#661](https://github.com/docs-plus/docs.plus/issues/661)).

### Migration

**If you self-host.** Read the [hocuspocus Migration](apps/hocuspocus.server/CHANGELOG.md#migration)
before you deploy, and follow its order. This release adds eight Supabase migrations. Seven go
with the backend and frontend deploy. `20261103120000` goes only after the backend is live
([#661](https://github.com/docs-plus/docs.plus/issues/661)). Until `20261023120000` and the backend both land, the member
faces, the roster and the admin member counts fail
([#574](https://github.com/docs-plus/docs.plus/issues/574)).
[`packages/supabase/CHANGELOG.md`](packages/supabase/CHANGELOG.md) says what each migration does.

The Supabase Auth mail templates moved to
[`packages/supabase/templates/`](packages/supabase/templates/). After the frontend deploy, paste
`magic-link.html` into **Magic Link** and `confirm-signup.html` into **Confirm signup**. Paste
them after the deploy, not before: the new links need the new frontend.

The deploy's `migrate` step applies two Prisma migrations for the social card. Before you turn on the `document`
card kind (`SOCIAL_CARD_KINDS`), run `scripts/backfill-card-data.ts` once in a one-off container: a dry run first, then `--apply`
([#663](https://github.com/docs-plus/docs.plus/issues/663)).

The new optional setting `APP_HOSTS` lists the hosts that serve pads. Empty means the `APP_URL`
host and its `www.` form. Each entry is a bare host name, such as `docs.plus`. A scheme, a port or
a path stops the server at boot. See
[hocuspocus Security](apps/hocuspocus.server/CHANGELOG.md#security)
([#687](https://github.com/docs-plus/docs.plus/issues/687)).

Four more new settings are optional. `SOCIAL_CARD_KINDS` is empty by default, so every pad link
shows the Fallback card until you turn kinds on. `GITHUB_TOKEN` and `STACKEXCHANGE_KEY` raise the
quotas for link preview facts. `LINK_ICON_MAX_BYTES` caps one link icon, at 32768 bytes by
default. [`apps/hocuspocus.server/ENV.md`](apps/hocuspocus.server/ENV.md)
describes each one.

**If you use the npm extensions.** All six `@docs.plus/extension-*` packages raise their
`@tiptap/core` and `@tiptap/pm` peer floor to `^3.32.2`. Upgrade both first. No export or option
was removed. The hyperlink and hypermultimedia defaults and output changed, so read
[`extension-hyperlink` migration](extensions/extension-hyperlink/docs/migration.md) and
[`extension-hypermultimedia` migration](extensions/extension-hypermultimedia/docs/migration.md).
[`extension-mermaid`](extensions/extension-mermaid/CHANGELOG.md) now hands non-Mermaid code
blocks to the next node view ([#627](https://github.com/docs-plus/docs.plus/issues/627)).

### Added

- A media node keeps its caption and its options through Markdown, on all nine media kinds
  ([#244](https://github.com/docs-plus/docs.plus/issues/244)). The caption rides in the
  Markdown title slot, `![video](url "My caption")`. Size, placement and player options ride
  in an option block after the link, `![video](url){width=800 controls=false}`. So an AI app
  that writes Markdown, a Markdown import and a Markdown export keep them. The guide is
  [Media in Markdown](docs/media-in-markdown.md).
- A shared pad link now shows a docs.plus card in chat apps and on social sites
  ([#663](https://github.com/docs-plus/docs.plus/issues/663)). A public pad with an owner shows
  its real content: its name, its first paragraph or its section names, and an "Open the
  document" link. From 3 members the card also says "N people joined". Every other pad link
  shows the Fallback card, the docs.plus homepage card. A section, a chat room, a message, a version or a filter
  link can get a card of its own. Each kind turns on with `SOCIAL_CARD_KINDS`, and every kind is
  off by default. Since 2026-11-03, docs.plus runs the pad card (`document`) only. A card never
  shows a name, a face or message text, and a Private pad never gets one.
- When a pad's description only repeats its title or address, the link preview shows the
  docs.plus description instead ([#663](https://github.com/docs-plus/docs.plus/issues/663)).
- The server icon route `GET /api/metadata/icon` finds a site's icon for pad links. It
  tries `/favicon.ico` first. When that file has no icon, it reads the site's page head, as
  on Notion. `LINK_ICON_MAX_BYTES` caps one icon at 32768 bytes by default, so the LinkedIn
  and Figma icons fit. A link with no icon gets an empty `204`, so the browser console shows
  no `404` ([#515](https://github.com/docs-plus/docs.plus/issues/515)).
- Every pad link shows a link icon before its text: the site's favicon, the docs.plus logo,
  or a mail or phone glyph. A link with no icon stays a plain link
  ([#516](https://github.com/docs-plus/docs.plus/issues/516)). A pasted link gets its icon too
  ([#636](https://github.com/docs-plus/docs.plus/issues/636)). Links in posted chat messages
  show the same icons, and a click opens the link preview
  ([#678](https://github.com/docs-plus/docs.plus/issues/678)).
- The Home Screen app now has a launch image for every current iPhone size, so no iPhone
  opens it on a black screen ([#255](https://github.com/docs-plus/docs.plus/issues/255)).
- On a desktop pad, rest the pointer on an external link and a hovercard opens. The request
  starts after 150 ms, and the card opens at 500 ms at the earliest. It shows the page's
  picture, site, title and description. Our server fetches all of it, so your browser sends
  nothing to the linked site. A click still opens the link preview
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- The hovercard shows up to three facts for some pages. A job page shows its place, work type
  and posting date. A GitHub repository shows stars, language and last push. A Stack Overflow
  question shows its answers ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- A docs.plus link has its own hovercard on the desktop pad. It covers a link to another pad, a
  heading, a chat, a message, a filter or a version. A Private pad you cannot open shows only
  "This document is private" ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- A web link with no preview says why, and warns when its text names another site. When the site
  blocked our server or did not answer, **View archived copy** asks the Wayback Machine for the
  closest copy ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- A link whose text is its own web address shows a **Use page title** button on its hovercard.
  One click puts the page title in place of the address
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- A web link pasted on its own into a pad shows the page title in place of its address
  ([#681](https://github.com/docs-plus/docs.plus/issues/681)). One undo brings the address back.
  ⌘+⇧+V (Ctrl+Shift+V) pastes the address as is.
- A link to another docs.plus pad, pasted on its own into a pad, shows that pad's title
  ([#680](https://github.com/docs-plus/docs.plus/issues/680)). A link to a Private pad keeps its
  address.
- Settings → Appearance has a "Link previews" card with three switches: hovercards, page titles
  for pasted links, and pad titles for pasted pad links. Each switch is on by default, is stored
  per browser, and applies only while you are signed in. A visitor who is not signed in gets all
  three on ([#242](https://github.com/docs-plus/docs.plus/issues/242),
  [#681](https://github.com/docs-plus/docs.plus/issues/681),
  [#680](https://github.com/docs-plus/docs.plus/issues/680)).
- A link to a part of this pad shows as a chip with its kind icon: heading, chat, filter, version
  or top ([#174](https://github.com/docs-plus/docs.plus/issues/174)). A filter link's preview
  names every term.
- With the caret inside a link, Mod+K opens its preview and Alt+Enter opens the link. Mod-click
  opens a new tab. Links show the hand cursor only while Mod is held
  ([d21895f01](https://github.com/docs-plus/docs.plus/commit/d21895f01),
  [9789e6577](https://github.com/docs-plus/docs.plus/commit/9789e6577)).
- The tick rail section preview is now a card you can use
  ([#645](https://github.com/docs-plus/docs.plus/issues/645)). Its chat button opens that
  heading's chat. The keyboard can Tab into the card and leave it with Escape.
- A History share link carries `?version=<n>`, so it opens History at that version, and the server
  can draw that version's card ([#668](https://github.com/docs-plus/docs.plus/issues/668)).
- DOCX import accepts every tracked change in a file and says so, with the new warning code
  `tracked-changes-accepted` ([#662](https://github.com/docs-plus/docs.plus/issues/662)).

### Changed

- Markdown export writes a resized audio or video as `![video](url){width=400 height=300}`. It
  wrote `![video](url width=400 height=300)` before. Import still reads the old form
  ([#244](https://github.com/docs-plus/docs.plus/issues/244)).
- Markdown import reads text in braces right after a picture or a player as an option block. So
  `![chart](chart.png){draft}` now loses `{draft}`. Before, that text stayed in the pad. Put a
  space before the brace to keep it ([#244](https://github.com/docs-plus/docs.plus/issues/244)).
- A pad link to the docs.plus home page or to `new.docs.plus` now shows the docs.plus logo, as
  a link to another pad does. It showed the site icon before
  ([#516](https://github.com/docs-plus/docs.plus/issues/516), maintainer ruling 2026-11-09).
- Markdown export, and what an AI app reads, now writes underlined text as `<u>text</u>`. Before,
  it wrote `++text++`. Markdown import reads only `<u>` now, so older `++text++` comes in as
  plain text. The change comes from TipTap 3.32.2
  ([7c3d7d26c](https://github.com/docs-plus/docs.plus/commit/7c3d7d26c)).
- Google sign-in now shows "docs.plus" in Google's account chooser, not the Supabase project
  address. Supabase Auth answers on the custom domain `auth.docs.plus`, and Google verified the
  docs.plus brand. A self-hoster can do the same: see
  [Turn on Google sign-in](docs/self-hosting/configuration.md#turn-on-google-sign-in).
- The privacy page now says how docs.plus uses the data that Google sign-in sends, and lists
  your data rights. It also says which link data goes to our server, to GitHub, to Stack
  Exchange and to archive.org
  ([a19f6f7c1](https://github.com/docs-plus/docs.plus/commit/a19f6f7c1),
  [9faaae60d](https://github.com/docs-plus/docs.plus/commit/9faaae60d)).
- The production deploy now aborts below 20 GB free disk, up from 10 GB. It prunes Docker
  build cache toward a free-space target, not by age
  ([#564](https://github.com/docs-plus/docs.plus/issues/564)).
- The production deploy now stops when `VAPID_PUBLIC_KEY` and `NEXT_PUBLIC_VAPID_PUBLIC_KEY`
  differ ([#609](https://github.com/docs-plus/docs.plus/issues/609)).
- When several people edit one document on two collaboration replicas, fast typing costs less
  Redis traffic. On a 5.36 MB edited document, one keystroke cost 281 KB. Now it costs about 70
  KB at one key per 50 ms, and 120 to 127 KB at one key per 100 ms (two sessions). A patch on
  `@hocuspocus/extension-redis` 3.4.4 sends the sync request at most once per 250 ms
  ([#595](https://github.com/docs-plus/docs.plus/issues/595)).
- The frame that first draws a large pad is shorter. The editor now mounts before the first sync, so a
  cold load builds each block once. Before, it built each block four times in dev, and twice in
  production by our code trace. In a dev build, on a 2000-link pad, the link icons add 26 ms to
  the first fill frame instead of 117 ms
  ([#516](https://github.com/docs-plus/docs.plus/issues/516)).
- The production deploy builds the images in their own `images` job first. The deploy stops
  before it changes production when an image is missing, or when the host env file changed
  between the two jobs ([#565](https://github.com/docs-plus/docs.plus/issues/565)).
- Link previews are read by our own page parser, not metascraper. On a snapshot of 95 page
  heads, on one laptop, it parsed the median page in about one seventh of the time. It also finds pictures and
  descriptions that some sites tag in a non-standard way ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- The link preview server reads only the page head, up to 1 MiB, and
  names itself as `DocsplusBot`, never as another crawler
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- The page's picture in the hovercard, and the Vimeo, SoundCloud, Spotify and Loom thumbnails
  in chat and Insert media, now load through our server (`GET /api/metadata/image`). Link icons
  come only from our icon route. The privacy page lists what still loads straight from other sites
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- Link metadata and its image route spend their own rate-limit bucket, at ten times
  `RATE_LIMIT_MAX` per 15 minutes. So hovering does not use up the main API budget
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- Copied and shared pad links are easier to read. Pasted into a rich editor, a heading link reads
  like a breadcrumb, `…/demo?h=docs.plus-demo>whats-new>docs.plus-2.2.0&id=…`, and a filter link like
  `/demo/draw-a-diagram`. A link you copy no longer carries your open filter or chat
  ([#646](https://github.com/docs-plus/docs.plus/issues/646)).
- A desktop TOC drag now moves a section like a folder in a file manager
  ([#499](https://github.com/docs-plus/docs.plus/issues/499)). The drop slot sets the level. A
  drop on the middle of a row nests the section inside that row.
- A paste from the same pad keeps each heading's id, so a full cut and paste keeps heading chats
  and `?id=` links ([#700](https://github.com/docs-plus/docs.plus/issues/700)).
- A heading with no text now has a TOC row, with a grey label such as "Heading 2"
  ([#499](https://github.com/docs-plus/docs.plus/issues/499)).
- A plain click on a link to another pad opens that pad in the same window, in the pad and in
  chat. Mod-click and middle-click still open a new tab
  ([#359](https://github.com/docs-plus/docs.plus/issues/359)).
- A plain link in the pad and the chat composer underlines on hover. Before, it faded
  ([02ca037bf](https://github.com/docs-plus/docs.plus/commit/02ca037bf)).
- **Extensions.** Each of the six `@docs.plus/extension-*` packages has changes for the next
  family release. Each package's `CHANGELOG.md` holds the detail.
  - [`extension-hyperlink`](extensions/extension-hyperlink/CHANGELOG.md): link icons, the
    hovercard, page titles for pasted links, link keys, and one `navigate` option for every link
    it opens ([#242](https://github.com/docs-plus/docs.plus/issues/242),
    [#513](https://github.com/docs-plus/docs.plus/issues/513),
    [#514](https://github.com/docs-plus/docs.plus/issues/514)).
  - [`extension-hypermultimedia`](extensions/extension-hypermultimedia/CHANGELOG.md): captions
    and options through Markdown, captions through HTML, and images with no file extension
    ([#244](https://github.com/docs-plus/docs.plus/issues/244),
    [#637](https://github.com/docs-plus/docs.plus/issues/637)).
  - [`extension-mermaid`](extensions/extension-mermaid/CHANGELOG.md): `mermaidNodeView` for
    your own code block view, and other code blocks pass through
    ([#627](https://github.com/docs-plus/docs.plus/issues/627),
    [#628](https://github.com/docs-plus/docs.plus/issues/628)).
  - [`extension-indent`](extensions/extension-indent/CHANGELOG.md),
    [`extension-inline-code`](extensions/extension-inline-code/CHANGELOG.md) and
    [`extension-placeholder`](extensions/extension-placeholder/CHANGELOG.md): no source change.
    They raise the Tiptap peer floor, and all three update their docs.

### Fixed

- Renaming a link no longer removes it when its old text was a web address, such as an
  autolinked `example.com` or a pasted link whose title holds a domain
  ([extension-hyperlink](extensions/extension-hyperlink/CHANGELOG.md)).
- On a phone, the link sheet for a `mailto:`, `tel:` or `slack://` link shows a mail, phone or
  Slack icon, as the desktop preview does. It showed an empty grey box before
  ([#517](https://github.com/docs-plus/docs.plus/issues/517)).
- **Folded sections open again.** A folded section stayed shut. A click on its fold in the pad
  or on its arrow in the table of contents did nothing
  ([3ad154202](https://github.com/docs-plus/docs.plus/commit/3ad154202)).
- **Email sign-in works from any browser.** A sign-in link opened in a mail app's own browser,
  such as Gmail's, signed in nowhere. The link now signs in wherever it opens, and sign-in
  errors say what to do next
  ([7d6fe22c4](https://github.com/docs-plus/docs.plus/commit/7d6fe22c4),
  [f6539d7f6](https://github.com/docs-plus/docs.plus/commit/f6539d7f6)).
- **Sign-in no longer stops when the browser wrongly says offline.** Chrome can report offline
  after a Mac sleeps while the network works. Email sign-in, Google sign-in and online status
  then failed until Chrome restarted
  ([ede9e0224](https://github.com/docs-plus/docs.plus/commit/ede9e0224)).
- **The pad no longer adds an empty H1 at the end of every document**
  ([#572](https://github.com/docs-plus/docs.plus/issues/572)). A document that already ends in
  one keeps it until someone deletes it or replaces the document.
- **A slow database read no longer sends a pad to the error page.** The pad's owner and sign-in
  reads now wait at most 2 s each. A late owner read renders the pad without the owner's
  profile ([#596](https://github.com/docs-plus/docs.plus/issues/596)).
- **TOC moves are safer.**
  - Two people who move one section at the same time no longer leave two copies of it
    ([#510](https://github.com/docs-plus/docs.plus/issues/510)).
  - "Delete section" no longer shows on the title row, where it could delete the whole
    document. It also no longer shows on a locked pad, and a locked pad starts no drag
    ([#611](https://github.com/docs-plus/docs.plus/issues/611)).
  - A drop below a folded row lands after that row's whole section. A caret inside a dragged
    section moves with it ([#499](https://github.com/docs-plus/docs.plus/issues/499)).
- **Heading links and heading chats hold.**
  - A heading link lands on its heading, even when a fold or a filter hides it
    ([#338](https://github.com/docs-plus/docs.plus/issues/338)).
  - A Settings file replace keeps more heading chats, `?id=` links and folds. Its confirm card
    names each heading chat that holds messages and will lose them
    ([#474](https://github.com/docs-plus/docs.plus/issues/474)).
  - The file replace warning now says that History keeps the earlier version
    ([#662](https://github.com/docs-plus/docs.plus/issues/662)).
- **Small things in the pad work better.**
  - Opening a link preview no longer changes the document, so co-editors get no update
    ([#519](https://github.com/docs-plus/docs.plus/issues/519)).
  - Desktop link Edit works after a co-editor types above the link
    ([#678](https://github.com/docs-plus/docs.plus/issues/678)).
  - A `/new` link's preview says that it opens a blank document in a new tab
    ([6a7675247](https://github.com/docs-plus/docs.plus/commit/6a7675247)).
  - The phone edit toolbar stays hidden on a read-only pad
    ([#308](https://github.com/docs-plus/docs.plus/issues/308)).
  - After a heading deep link, the first Tab goes to "Skip to main content", not to a TOC row
    ([#309](https://github.com/docs-plus/docs.plus/issues/309)).
  - A push notification click marks the notification read when it opens a new window
    ([#312](https://github.com/docs-plus/docs.plus/issues/312)).
  - Documents list rows are real links, so a middle-click or a Cmd-click opens a new tab
    ([#699](https://github.com/docs-plus/docs.plus/issues/699)).
  - Pad addresses behave. A notification row names the document, not a filter term. A stale
    `?msg_id=` no longer opens another room. A tap on a heading in the phone TOC drawer keeps
    the heading in the address. A filter link with `%25` no longer throws
    ([#646](https://github.com/docs-plus/docs.plus/issues/646)).
  - The TOC does less work on long documents. The unread count no longer scans every chat for
    each row, and a sash drag resizes the TOC once per frame
    ([ea14e4ad4](https://github.com/docs-plus/docs.plus/commit/ea14e4ad4),
    [24b788e86](https://github.com/docs-plus/docs.plus/commit/24b788e86)).
- **Chat emails open the right pad.** An immediate chat email opened the home page, and a digest
  link could open a new empty pad. An immediate chat email now opens the pad at the message, and a
  digest opens the pad's chat ([#647](https://github.com/docs-plus/docs.plus/issues/647)). Each
  digest row now reads the status of its own mail, so the admin `sent` count is right.
- **The admin dashboard is safer.** A failed view-stats read now
  fails the stale-document audit and purges nothing. Before, it scored every document as never
  viewed ([#578](https://github.com/docs-plus/docs.plus/issues/578)). The MCP Usage page no
  longer fails with a 500 when no OAuth app is registered
  ([cf97baaf7](https://github.com/docs-plus/docs.plus/commit/cf97baaf7)).
- **Member faces show on every document again.** Documents made before 2026-08-09, the
  `/demo` pad among them, showed no faces in the Documents list, no roster and no admin
  member count. The lookup now uses the document's id, never its slug
  ([#574](https://github.com/docs-plus/docs.plus/issues/574)).
- **Imported links now open in the link preview.** Markdown import and connected-app (MCP)
  writes store links on the hyperlink mark, so the pad can preview and edit them
  ([#335](https://github.com/docs-plus/docs.plus/issues/335)).
- Document views keep the visit duration when the visit closes before the view queue drains
  ([#603](https://github.com/docs-plus/docs.plus/issues/603)).
- Typing in a diagram no longer highlights every code block in the pad again
  ([#631](https://github.com/docs-plus/docs.plus/issues/631)).
- The link preview shows the site's icon again, not a tiny copy of the page's picture. It asks
  only our icon route, and never shows the page's picture or a video thumbnail
  ([#633](https://github.com/docs-plus/docs.plus/issues/633)).
- The pad and chat link forms refuse text that is not one whole link. Before, `hello google.com`
  passed and was stored as `https://hello google.com`
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- The link forms store `google.com,` as `https://google.com`, and `user@example.com.` as an
  email link. Before, the trailing punctuation stayed in the stored link ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- Changing only a link's URL no longer undoes a co-editor's change to the link text
  ([#643](https://github.com/docs-plus/docs.plus/issues/643)).
- A typed link that ends in a closing parenthesis, such as a Wikipedia `Foo_(bar)` link, keeps
  it. Before, autolink cut the `)` off the stored link, in the pad and in chat
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- Pasting a link into an empty line no longer throws "Position tracking requires synchronized
  editor text" and drops the paste. `@tiptap/y-tiptap` 3.0.10 carries a `bun patch` until
  upstream ships a fix ([ueberdosis/tiptap#8584](https://github.com/ueberdosis/tiptap/issues/8584)).
  The Docker images copy `patches/` before each install.
- On iPhone Safari, the chat icon in the phone TOC drawer opens the chat again. The chat used to
  close as soon as it opened ([#639](https://github.com/docs-plus/docs.plus/issues/639)).
- The offline copy of a pad no longer grows on every load. It used to keep two more full copies
  of the document per reload, and every load decoded all of them. In headless Chrome on a dev
  build, 20 reloads of a 2000-link pad left 42 copies (22.6 MB) and a 202 ms frame. It now stays at one copy (0.55 MB)
  ([#638](https://github.com/docs-plus/docs.plus/issues/638)).
- **Phone editing on Android works with the keyboard up.** The slash menu and the link editor no
  longer drop the keyboard or leave edit mode
  ([#251](https://github.com/docs-plus/docs.plus/issues/251)). Enter just before a link with an
  icon no longer adds an empty line break
  ([#513](https://github.com/docs-plus/docs.plus/issues/513)).
- **Phone sheets work better with a keyboard and a screen reader.** Close returns focus to the
  link that opened the sheet. The page behind a sheet stays hidden from screen readers. Shift+Tab
  wraps inside the sheet ([#248](https://github.com/docs-plus/docs.plus/issues/248),
  [#310](https://github.com/docs-plus/docs.plus/issues/310)).
- **Pasted images no longer vanish.** Many image sites and CDNs serve images from an address
  with no file extension. Paste and HTML import dropped such an image with no warning. Now it
  stays. An image that fails to load says "Couldn’t load this image" and names its site. It no
  longer shows the browser's broken-image icon
  ([#637](https://github.com/docs-plus/docs.plus/issues/637)). Detail in
  [`extension-hypermultimedia`](extensions/extension-hypermultimedia/CHANGELOG.md).

### Security

- A table `colspan` is clamped to 64 on every export and on DOCX import. So one stored huge
  value can no longer make an export stop the REST process
  ([#662](https://github.com/docs-plus/docs.plus/issues/662)). Detail in
  [`apps/hocuspocus.server/CHANGELOG.md`](apps/hocuspocus.server/CHANGELOG.md).
- The webapp runs Next.js 15.5.28 and DOMPurify 3.4.17, for the October advisories. The admin
  dashboard runs Next.js 16.4.4. Redeploy both apps
  ([8f5b13f6e](https://github.com/docs-plus/docs.plus/commit/8f5b13f6e)).
- **Sentry stays on the narrow collection baseline.** `@sentry/nextjs` and `@sentry/bun` are
  `11.10.0`. Sentry 11 sends cookies and request bodies by default. `dataCollection` keeps the
  version 10 limits, and MCP tool text stays off
  ([7c3d7d26c](https://github.com/docs-plus/docs.plus/commit/7c3d7d26c)).
- **Site icons no longer come from Google.** Profile links, Settings links and link previews load
  site icons from the docs.plus server. Before, each icon sent the reader's IP address and the
  site to Google ([#517](https://github.com/docs-plus/docs.plus/issues/517)).
- **A link in a pad can no longer leak data through its icon.** An AI agent can be tricked into
  writing a link such as `https://<data>.attacker.example`. Every reader's pad then fetched that
  host's icon, so the data reached the attacker with no click. The icon route now fetches only
  the site's main domain ([#690](https://github.com/docs-plus/docs.plus/issues/690)).
- **A pad that turns Private hides its cached link cards.** Before, a link preview could show its
  title for up to 24 h after the pad turned Private
  ([#687](https://github.com/docs-plus/docs.plus/issues/687)).
- **Link card text drops control and bidi characters**, so a page title can no longer flip how
  a hovercard reads ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- **A chat email or digest leaves out a pad its reader cannot open,** such as someone else's
  Private pad or a pad in Trash ([#647](https://github.com/docs-plus/docs.plus/issues/647),
  [eefbb35de](https://github.com/docs-plus/docs.plus/commit/eefbb35de)).
- **History has a per-connection byte budget.** Each connection may receive about 20 MB of
  History replies per 10 s ([#214](https://github.com/docs-plus/docs.plus/issues/214)).
- **An erased account can no longer write back its profile, preferences or push devices.**
  Needs Supabase migration `20261024120000`
  ([#579](https://github.com/docs-plus/docs.plus/issues/579)).
- **New pgmq and storage objects no longer start open to anon and authenticated.**
  Needs Supabase migration `20261026120000`
  ([#570](https://github.com/docs-plus/docs.plus/issues/570)).
- **A crafted page can no longer block the server.** Our old page parser took 28 s on one
  crafted page. On one laptop, the new one took about 30 ms at worst on every crafted input we tried, up to 1 MiB ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- **One collaboration WebSocket message is capped at 16 MiB again.** Bun 1.4.4 raised the
  limit to 100 MiB, and a larger message now closes the socket with `1009`. Redeploy the backend
  ([#651](https://github.com/docs-plus/docs.plus/issues/651)).
- **Error reports no longer carry the `url` query value of a link preview request.** The webapp
  and the server filter it from `GET /api/metadata` and `GET /api/metadata/image` before they send
  a report. Server reports of the preview fetch keep only the host of the linked site, and the
  privacy page says so ([#242](https://github.com/docs-plus/docs.plus/issues/242)).

### Removed

- `get_bookmark_count` and `admin_get_user_notification_subs` are dropped. Nothing called
  them. Needs Supabase migration `20261025120000`
  ([#605](https://github.com/docs-plus/docs.plus/issues/605)).

### Documentation

- `README.md` is now two screens long. Its detail moved to `CONTRIBUTING.md` and `docs/`
  ([#541](https://github.com/docs-plus/docs.plus/issues/541)).
- The demo page at [docs.plus/demo](https://docs.plus/demo) has seven new pictures. They show the
  link icons, the hovercard, a pasted link taking its title, a card for a page that shares no
  preview, links into the same page, the share card, and media captions in Markdown. The page also
  says that a filter or a message link shows the page card.

### Internal

- Prisma is 7.10.1 ([#198](https://github.com/docs-plus/docs.plus/issues/198)).
- One shared package, `@docs.plus/pad-url`, builds every pad link in the webapp and the server,
  so both give the same answer ([#648](https://github.com/docs-plus/docs.plus/issues/648)).
- The App Performance dashboard plots the card chat read p95 on its own seconds axis. The
  deploy's Bun version check can no longer fail a deploy; it only warns.
- The `commit-msg` hook checks only the first line of a message, and caps it at 72 characters.
  Before, a body line that looked like a subject let a bad subject pass. The hook also rejects
  AI attribution, such as `Co-authored-by: Cursor`, and "Generated with" banners. A human
  co-author line still passes.
  [CONTRIBUTING.md](CONTRIBUTING.md) lists the rules.
- The `release-product` skill has a Benchmarks section. Every speed or reliability number is
  checked against its source and re-run where it runs locally. It then goes into the release
  note, the demo page and the changelog Highlights with the place it was measured.
- Each house skill has one copy, in `.agents/skills/<name>/`. `.cursor/skills/<name>` is a
  symlink to it, and `check:agent-docs` fails when it is not. Prettier now checks the house
  skills, which it had skipped.
- The root catalog holds `tailwindcss` and `@tailwindcss/postcss` at exactly 4.3.3. Tailwind
  4.3.4 writes a nested `@scope` rule that Lightning CSS rejects, so the webapp CSS failed to
  build with "Invalid empty selector". Lift the pin when a Tailwind release fixes it.
- CI runs Bun 1.4.4, the version the production images ship. Each deploy's run summary prints
  the image's Bun beside CI's, and warns when they differ
  ([#650](https://github.com/docs-plus/docs.plus/issues/650)).
- `apps/admin-dashboard` and the `packages/` folders that had none now keep their own
  `CHANGELOG.md`, with history back to 2.0.0 where the folder existed.
  [`RELEASE_POLICY.md`](RELEASE_POLICY.md) says which change goes where.

## [2.2.0] — 2026-10-22

**A release for AI apps and diagrams, and a security round for self-hosters.** The webapp and
hocuspocus share `2.2.0`. Admin stays `1.0.0`. Semantic Versioning would make this `3.0.0`.
It stays `2.2.0`, because the breaks touch only self-hoster config and API callers, and the
`2.x` pad product line is unchanged ([RELEASE_POLICY.md Status](RELEASE_POLICY.md#status)).

The six `@docs.plus/extension-*` packages publish `2.2.0` together.
`@docs.plus/extension-mermaid` is new, and this is its first publish. Each package's
`CHANGELOG.md` lists its changes.

### Highlights

- **Mermaid diagrams.** Write a ` ```mermaid ` block and see the diagram
  under it, in the pad and in History. [Pele](https://pele.run), the Mermaid
  renderer by Steph Ango ([@kepano](https://x.com/kepano)), draws it. The same engine ships as
  the new `@docs.plus/extension-mermaid` package ([#521](https://github.com/docs-plus/docs.plus/issues/521)).
  AI apps connected through the MCP connector can write diagrams too. The
  server checks each one before the write and refuses one that does not parse
  or is too large. The size limits are 10,000 characters and 250 edges. They
  were measured on a real iPhone and a real Android phone, so a large diagram
  never freezes a phone ([#522](https://github.com/docs-plus/docs.plus/issues/522)).
- **More AI apps, one page to start.** A public `/mcp` page gives the MCP
  server URL and the steps for each AI app. Settings › Connected apps adds a
  terminal agent grid for Claude Code, Codex, Copilot CLI and Cline. It also
  adds a setup prompt for any other agent, and Add to LM Studio and Add to
  Replit. Claude Code, Codex and Cursor now connect to production, and the
  consent page names Cursor ([#458](https://github.com/docs-plus/docs.plus/issues/458),
  [#548](https://github.com/docs-plus/docs.plus/issues/548),
  [#549](https://github.com/docs-plus/docs.plus/issues/549),
  [#550](https://github.com/docs-plus/docs.plus/issues/550)).
  Many people on one hosted AI app no longer share one rate limit
  ([#551](https://github.com/docs-plus/docs.plus/issues/551)).
- **Nobody misses chat because docs.plus thought they were online.** Some
  people showed as Online for good, so a plain chat message sent them no bell,
  push or email. Online now means a recent heartbeat, and nobody is stuck
  ([#489](https://github.com/docs-plus/docs.plus/issues/489),
  [#490](https://github.com/docs-plus/docs.plus/issues/490)). A chat email is
  skipped when you already read the message in the chat
  ([#497](https://github.com/docs-plus/docs.plus/issues/497)).
- **Safer by default.** Supabase grants are closed on helper functions,
  self-gated RPCs, anon tables and new partitions
  ([#469](https://github.com/docs-plus/docs.plus/issues/469),
  [#470](https://github.com/docs-plus/docs.plus/issues/470),
  [#318](https://github.com/docs-plus/docs.plus/issues/318),
  [#315](https://github.com/docs-plus/docs.plus/issues/315)). New tables and
  functions start closed ([#316](https://github.com/docs-plus/docs.plus/issues/316)).
  Restore now takes the same per-document lock as content writes
  ([047cc0b34](https://github.com/docs-plus/docs.plus/commit/047cc0b34)).
  A Private document's images now load only for its owner
  ([#439](https://github.com/docs-plus/docs.plus/issues/439)).
- **Extensions 2.2.0.** All six `@docs.plus/extension-*` packages ship `2.2.0` together.
  Changed lists what each package brings.

### Breaking

- Set `REDIS_PASSWORD`, or the stack does not start
  ([#438](https://github.com/docs-plus/docs.plus/issues/438)).
- Set `MEDIA_COOKIE_SECRET`, or nobody can load a Private document's images
  ([#439](https://github.com/docs-plus/docs.plus/issues/439)).
- With the bundled Traefik, edit the `Host` in the new `rest-api-wellknown` rule
  in `docker-compose.prod.yml`. With your own proxy, route
  `/.well-known/oauth-protected-resource` to `rest-api`
  ([#550](https://github.com/docs-plus/docs.plus/issues/550)).
- New Supabase tables, sequences and functions start closed. A custom migration
  must grant its own objects ([#316](https://github.com/docs-plus/docs.plus/issues/316)).
- Open Supabase grants are revoked. A caller that uses the anon key or
  PostgREST directly may lose access
  ([#469](https://github.com/docs-plus/docs.plus/issues/469),
  [#470](https://github.com/docs-plus/docs.plus/issues/470),
  [#318](https://github.com/docs-plus/docs.plus/issues/318)).
- `create_direct_message_channel`, the `pg_net` extension, four `public`
  functions and the `PushSentLog` table are dropped
  ([#319](https://github.com/docs-plus/docs.plus/issues/319),
  [#320](https://github.com/docs-plus/docs.plus/issues/320),
  [#321](https://github.com/docs-plus/docs.plus/issues/321)).
- The MCP read tools return text only, with no `structuredContent`
  ([#456](https://github.com/docs-plus/docs.plus/issues/456),
  [#457](https://github.com/docs-plus/docs.plus/issues/457)).
- `/mcp` is now a reserved slug
  ([#458](https://github.com/docs-plus/docs.plus/issues/458)).

### Migration

**If you self-host.** Read the [hocuspocus 2.2.0 Migration](apps/hocuspocus.server/CHANGELOG.md#220--2026-10-22)
before you deploy, and follow its order. Set `REDIS_PASSWORD` (32 characters or more) in
`.env.production`, and in `.env.observability` if you run the observability stack. Set
`MEDIA_COOKIE_SECRET` (32 characters or more) in `.env.production`. Edit the
`rest-api-wellknown` `Host` line, or route the well-known path in your own proxy. Run
`packages/supabase/scripts/check-grants.sql` before and after the 14 new Supabase
migrations. After them it should return no rows.

**If you use the npm extensions.** The five existing packages need no change. To draw
diagrams, add `@docs.plus/extension-mermaid`. Its `CHANGELOG.md` has the details.

### Changed

- **Extensions 2.2.0.** The six npm packages share one version.
  - [`extension-mermaid`](extensions/extension-mermaid/CHANGELOG.md): new. It draws a
    Mermaid code block as a live diagram, with Pele
    ([#521](https://github.com/docs-plus/docs.plus/issues/521)).
  - [`extension-hyperlink`](extensions/extension-hyperlink/CHANGELOG.md),
    [`extension-hypermultimedia`](extensions/extension-hypermultimedia/CHANGELOG.md),
    [`extension-indent`](extensions/extension-indent/CHANGELOG.md),
    [`extension-inline-code`](extensions/extension-inline-code/CHANGELOG.md) and
    [`extension-placeholder`](extensions/extension-placeholder/CHANGELOG.md): no behaviour
    change. They move to `2.2.0` with the family. Their READMEs link the new Discord invite
    ([#480](https://github.com/docs-plus/docs.plus/issues/480)). The hyperlink,
    hypermultimedia and inline-code docs now match the 2.x code
    ([#485](https://github.com/docs-plus/docs.plus/issues/485)).

### Fixed

- **Small things in the pad and Settings work better.**
  - Add link (Mod-K) with no selection inserts the URL you typed
    ([1dac1cf64](https://github.com/docs-plus/docs.plus/commit/1dac1cf64)).
  - URLs and commands on `/mcp` and in Connected apps show in a monospace face
    ([ebdc6cd47](https://github.com/docs-plus/docs.plus/commit/ebdc6cd47)).
  - Your online status stays right when you switch tabs or reload
    ([#492](https://github.com/docs-plus/docs.plus/issues/492)).
  - The @ picker and the avatars agree on who is online
    ([#493](https://github.com/docs-plus/docs.plus/issues/493)).
  - The Discord links work again ([#480](https://github.com/docs-plus/docs.plus/issues/480)).
  - The Codex setup command opens one sign-in, not two
    ([5af33da38](https://github.com/docs-plus/docs.plus/commit/5af33da38)).
- The full-Docker dev stack works. It mounts the webapp source, starts the backend
  and admin containers, and reaches the host Supabase on Linux
  ([#482](https://github.com/docs-plus/docs.plus/issues/482)).

### Internal

- Register `extension-mermaid` as the sixth family package
  ([#527](https://github.com/docs-plus/docs.plus/issues/527)).
- Make the generated Supabase types reproducible. A failed run never empties
  `supabase.ts`, and two runs on an unchanged database give the same file
  ([#498](https://github.com/docs-plus/docs.plus/issues/498)).
- Check Supabase script parity and grant allowlists in `check:ci`. One check
  fails when a function in `scripts/` differs from its newest migration.
  Another fails when copies of a role allowlist disagree
  ([92ec0aebb](https://github.com/docs-plus/docs.plus/commit/92ec0aebb)).

## [2.1.0] — 2026-10-13

**A feature release for writers, and an email change for self-hosters.** The webapp and
hocuspocus share `2.1.0`. Admin stays `1.0.0`. Semantic Versioning would make this `3.0.0`.
It stays `2.1.0`, because the breaks touch only self-hoster config and API routes, and the
`2.x` pad product line is unchanged ([RELEASE_POLICY.md Status](RELEASE_POLICY.md#status)).

The five `@docs.plus/extension-*` packages publish `2.1.0` together. It is their first
lockstep family release; each package's `CHANGELOG.md` lists its changes.

### Highlights

- **AI apps.** Connect Claude, ChatGPT or another AI app through the docs.plus MCP
  connector. It reads what you can open, and it edits only the documents you own.
- **Change digest.** Turn on email and follow a document, and get an email when other people
  edit it. The email marks added and removed words under each changed heading.
- **Write, find and share faster.** Type `/` to insert a block, and press ⌘+⇧+K to jump.
  Press ⌘+F for a floating Find bar with a match count. Share with the Share card's QR
  code and Present view, and pin favorites in the Documents list.
- **A calmer, clearer UI.** Cards, dialogs, menus and phone sheets share one look.
  Headings follow one size scale, and loading screens match the page they turn into.
- **Security round.** Private chat, chat write rules, files in Trash, server error text and
  deploy secrets are all tighter.
- **Extensions 2.1.0.** All five `@docs.plus/extension-*` packages ship `2.1.0` together, as
  one tested family. Changed lists what each package brings.

### Breaking

- Set `EMAIL_PROVIDER` (`resend` or `smtp`) and `EMAIL_FROM` to send mail
  ([#419](https://github.com/docs-plus/docs.plus/issues/419)). A provider key without
  `EMAIL_PROVIDER` now holds all mail. With no provider key, email is off.
- SendGrid is removed. Use the SendGrid SMTP relay with `EMAIL_PROVIDER=smtp`.
- Both deploy workflows stop when `EMAIL_PROVIDER`, `EMAIL_FROM`,
  `EMAIL_UNSUBSCRIBE_SECRET` or `PUBLIC_RESTAPI_URL` is empty in the host env file.
- `GET /api/email/health` returns only `status` and `queue_connected`
  ([#423](https://github.com/docs-plus/docs.plus/issues/423)). Admins read the rest on
  `GET /api/admin/email/setup`.
- Owner and author profiles no longer carry `status`
  ([#434](https://github.com/docs-plus/docs.plus/issues/434)). See Security.
- `GET /health/push` is removed and answers 404
  ([#433](https://github.com/docs-plus/docs.plus/issues/433)). See Security.

### Migration

**If you self-host.** Read the [hocuspocus 2.1.0 Migration](apps/hocuspocus.server/CHANGELOG.md#210--2026-10-13)
before you deploy, and follow its order. Set `EMAIL_PROVIDER` and `EMAIL_FROM`, or mail does
not send. Set `EMAIL_UNSUBSCRIBE_SECRET` to at least 32 characters, or unsubscribe links do
not work. Apply two Supabase migrations later than the others:
`20261009120500_hide_user_presence_columns` and `20261009130100_narrow_channel_insert_grant`.
The Migration says when. Until `apps/hocuspocus.server/scripts/backfill-document-access.ts`
runs with `--apply`, the chat of an existing Private document stays open. Run it without
`--apply` first to see the rows. If you store media on S3, set the existing objects private
after the server deploys. Turn on the Custom Access Token hook in the Supabase dashboard.
It is off until you turn it on, and it refuses a token for a password sign-in. It is
step 10 of the Migration. Keep **Confirm email** on, or a new person's first email-link
sign-in fails. Then compare `.env.example` with your env file.

**If you use the npm extensions.** Raise `@tiptap/core` and `@tiptap/pm` to `^3.31.3` or
later. In hyperlink, a `class` on a single link no longer renders; use the
`HTMLAttributes.class` option instead. In hypermultimedia, move a selector or test on
`[aria-pressed]` in the `…` menu to `[aria-checked]`. Each package's `CHANGELOG.md` has the
details.

### Added

- Share a document with a QR code. The share card shows the code beside the
  link, so a phone opens the document with one scan. Click the code for a
  full-screen Present view sized for a projector. It shows the code, the
  document title and the link in large text. A button next to Close switches
  the view to a dark background for a dark room, and dims the code's white
  plate to light grey. The app theme does not change.
  A private document shows no code. The card shares a clean document link,
  with no heading, chat or Filter state from the address bar. Its access line
  says "Anyone with the link can edit" unless the document is Read-only, and
  the owner sees Change next to it. On a desktop, a toolbar toggle after
  Filter also shows the code in a small card at the top right of the pad.
  Drag the card's corner to size the code from 128 px to 1024 px. A reload or
  another document hides the card
  ([#377](https://github.com/docs-plus/docs.plus/issues/377)).

- Connect an AI app to docs.plus through the MCP connector. Claude, ChatGPT,
  Claude Code, Codex and other MCP apps sign in as you on a consent page. The
  page trusts an app by its return address, never by its name.
  The app can read the documents and chat you can open. It can create a
  document, which is yours and public. It edits and posts only in documents
  you own. It never changes a section's heading, and it never removes media.
  Settings → Connected apps shows the server status, setup steps for each app,
  and the apps with access. Disconnect removes an app. Settings → Security
  says how many apps have access, and the privacy page says what an app
  receives. History shows a "Connected app" badge on a version that an app
  wrote. The admin dashboard counts tool calls on its MCP Usage page. A
  self-hoster sets `MCP_AUTH_ISSUER`; see [docs/mcp](docs/mcp).

- Find text in the open document. On a desktop, ⌘+F (Ctrl+F) opens a small
  floating Find bar at the top right of the pad. It shows a count such as
  "3 of 12", up to 9,999 matches, with Previous and Next buttons. ⌘+G, ⌘+⇧+G
  and F3 step through the matches, and Escape closes the bar. Find opens a
  folded section to show a match, and folds it again when you move on. A
  short selection fills in the query. On a phone, Find is a docked row, and
  the TOC drawer offers it too
  ([#393](https://github.com/docs-plus/docs.plus/issues/393)).

- Type `/` on an empty line to insert a block. The list offers Heading 1 to 6,
  Subtitle, Normal, Bullet list, Ordered list, Task list, Blockquote, Code block, Picture and Link
  to a section. Type after the `/` to filter it. It does not open in the
  title, in a code block, or in a document you cannot edit. On a phone, it
  opens as a sheet.

- Press ⌘+⇧+K (Ctrl+Shift+K) to jump to a place or a document. The rows depend on the
  page. Home and every document offer New document and Demo. An open document adds History,
  Filter and Find in document. When you are signed in, the list adds
  Notifications on a document, the Settings tabs and the documents you own, newest opened first. Type to
  filter the list.

- See your unread notification count on the installed app's icon, where the
  browser supports it. Share a Word or Markdown file to docs.plus from another
  app, and it becomes a new document you own. Home now has an Install app
  button. An export opens the browser's save picker where one exists, and the
  share sheet on iOS. The installed app on iOS opens on a launch screen. The
  status chip warns "No offline copy" when the browser stops saving the local
  copy of the document.

- Sync your settings across your tabs and devices. A setting you save shows in
  every open tab and on every device where you are signed in. A field you are
  still editing keeps your change. The theme stays per browser.

- See the documents you joined in Settings → Documents. One list shows the
  documents you own and the ones you opened while signed in. A menu picks
  All documents, Owned by me or Joined. A document you do not own names its
  owner, and its ⋮ menu offers only Open in new tab and Copy link. Home shows
  the same list, with the first 8 rows and See all
  ([#390](https://github.com/docs-plus/docs.plus/issues/390)).

- Report a document from Settings. While a document is open, Settings shows
  Report a problem after Report an issue. It opens a mail to the contact
  address that the legal pages publish. The mail holds only the document link
  and the kind of report. Home does not show the row.

- Skip to the document from the keyboard. Skip to main content now leads into
  the pad. Most phone sheets and the TOC and History drawers keep keyboard
  focus inside while they are open. Escape closes them, and focus goes back to
  the control that opened them.

- Play chat audio in a themed player, with seek and 1×, 1.5×, or 2× speed. A
  voice note sent from now on shows its waveform and length before you press
  play. Starting one clip pauses the others.

- Show what a chat member is doing besides typing. A small smile on their
  avatar means they are choosing an emoji, and a mic means they are recording
  a voice note. The chip shows in the chat header and on the heading's row in
  the table of contents. It bounces for about five seconds and then rests.
  With reduced motion it stays still. A face shows one thing at a time, so
  the typing bounce stops while a chip shows. Reactions do not show a chip.

- Show a Pad title rename in History and in workspace chat. After a signed-in
  rename, chat shows who changed it and the old and new titles. History paints
  the latest live notice above the editor and uses the snapshot username. Chat
  paints the live username, or the snapshot username until the live one
  arrives. A rename from Settings → Documents updates the
  open pad header and the room when that document is open. A rename does not
  mint a History version. There is no email and no bell for this notice.

- Favorite owned documents from Settings → Documents. The ⋮ menu lists Favorite or
  Unfavorite after Duplicate, before Private. Favorited documents sit at the top of the
  list and the grid. The chosen sort still orders inside each group. A gold star mark
  shows the state on the row and the tile while the menu is closed. There is no toolbar
  star. Soft-delete keeps the mark, so a restored document stays favorited. Trash does
  not list Favorites. A Favorite change finishes even when the menu closes before the
  server answers.
- Keep playable media and picture size on Markdown replace. Settings → Import &
  export turns a lone video, audio, or embed URL into a player, and writes each
  picture's natural width and height. A labeled link and a filter link stay links.
  Paste of a bare file address is unchanged.
- See the first page of each document on its grid tile in Settings →
  Documents, so you know a document before you open it. An empty document
  shows “Empty document”. List and Trash rows keep the document icon.
- Sort Settings → Documents by Last opened. Opening an owned pad stamps Last
  opened. Last modified does not move. A document never opened shows
  “Never opened”. A copy from Duplicate has never been opened, so it sorts at
  the end.
- Group the rest of the list and the grid with date headers: Today, Yesterday,
  Previous 7 days, Previous 30 days, and Earlier. Favorites stay at the top,
  above a thin line, with no date header. Title sorts stay a flat list. In the
  Last opened sort, a document you never opened sits under Never opened.
- Drag the desktop table of contents narrow to fold it into the tick rail, a
  32px map of the headings. Docked chat then spans the full width of the pad.
  Hover or focus a tick to preview its section, and click it to jump there.
  The rail hides headings inside a folded section. The button at the top of
  the rail opens the full table again at its last width. A refresh also opens
  the full table.
- Get a change digest email when other people edit a document you follow. You
  follow a document when you open it while signed in. The mail comes only
  when Enable email notifications is on in Settings → Notifications. Turn Follow off in
  Document settings to stop that mail. The owner of a Private or Read-only
  document does not see Follow, because nobody else can edit that document.
  The mail is a document sheet on a gray well. The mark and the title open
  the document. A bell shows the unread count and opens the notification list
  on that document. Under each changed heading, chats sit first, then the
  passage. A chat with no text reads "media". Added words are green, and
  removed words are red and struck through. A chat that is not under a
  heading stays as its own row. Headings with no change stay out. An added
  heading is washed green, and a removed one is red and struck through. A
  heading can carry a small grey label: Moved, Edited, or Heading level
  changed. A heading with no name reads "Untitled heading". When the mail
  cannot show the edits, it says that the document changed. The bottom bar
  names when the document changed, and offers Manage preferences and
  Unsubscribe. It reads "Changed since you left", with how long ago. Last left is the
  last time you were reading that document. Without a usable Last left, it
  reads "Changed in the last day" or "Changed in the last week", or names a
  start date.
  A plain-text mail marks removed words `[-like this-]` and added
  words `{+like this+}`. Like the HTML mail, it shows up to 5 messages per
  channel and 80 characters of each. You get no mail for edits you saw live:
  the server skips a reader whose tab still shows the document. Last left
  moves only while that tab is in view. Each document gets its own mail by default. In
  Admin Notifications, an admin can send one combined mail instead and set the
  HTML size limit from 10 to 102 KB. The default is 90 KB. In the
  notification list, View on a document change opens History with compare
  already painted. Compare runs from Last left to the newest version.
- Name how many people contributed in the digest email, under the changed-since
  line. The count covers the same window as the sections beneath it. It is a
  floor, not a head count, and it is left out when nobody is named.
- Check the email setup from the admin dashboard. The new Email setup page
  names each problem, and shows each secret only as set or missing. It runs a
  live connection check, and shows the newest bounce and the email dead-letter
  queue. Send test email sends one mail to your own address, at most once a
  minute
  ([#423](https://github.com/docs-plus/docs.plus/issues/423)).
- Turn email off for a reader whose mail bounces or who reports it as spam.
  When `RESEND_WEBHOOK_SECRET` is set, Resend reports delivery events to the
  server. A permanent bounce, a complaint or a suppression turns that person's
  email off
  ([#422](https://github.com/docs-plus/docs.plus/issues/422)).
- Fill in your profile from your own card. Your empty card still says "No bio
  or links yet.", and now offers Add bio and links, which opens Settings on
  Profile. Another person's empty card stays a plain line
  ([#307](https://github.com/docs-plus/docs.plus/issues/307)).
- Show an error card with Try again when a part of the page fails to load. It
  used to stay a skeleton forever. The first press tries again in place, and a
  second press reloads the page. The Settings sections and both QR codes use
  it.
- Send new accounts a branded Confirm signup mail. It used to be a bare link
  that a mail provider filed as spam. The sign-in and change-email mails now
  state the real link expiry, 1 hour, not 15 minutes. An operator pastes these
  templates into the Supabase dashboard by hand
  ([#425](https://github.com/docs-plus/docs.plus/issues/425)).
- Ask what changed in a document, per heading, between two times with
  `GET /api/documents/:documentId/changes`. It is service-role only. It reads
  only, and it loads no live document.

### Changed

- **Extensions 2.1.0.** The five npm packages share one version for the first time. Each
  README is now a short start page with an **Open in StackBlitz** example, and the full
  reference moved to `docs/` pages.
  - [`extension-hyperlink`](extensions/extension-hyperlink/CHANGELOG.md): text typed at a
    link edge stays plain ([#374](https://github.com/docs-plus/docs.plus/issues/374)).
    Pasted or loaded HTML can no longer style a link
    ([#399](https://github.com/docs-plus/docs.plus/issues/399)).
  - [`extension-hypermultimedia`](extensions/extension-hypermultimedia/CHANGELOG.md): a
    corner drag keeps the aspect ratio. One key press never deletes media
    ([#376](https://github.com/docs-plus/docs.plus/issues/376)). The `…` menu works from the
    keyboard, and hosts can import `isSafeMediaSrc`.
  - [`extension-inline-code`](extensions/extension-inline-code/CHANGELOG.md): the package
    loads on Safari and iOS Safari before 16.4.
  - [`extension-indent`](extensions/extension-indent/CHANGELOG.md) and
    [`extension-placeholder`](extensions/extension-placeholder/CHANGELOG.md): no behavior
    change. They move to `2.1.0` with the family.
- Send a voice note when you let go of the mic on a phone. It sends by itself
  only when the composer holds nothing else; otherwise it waits for your Send.
  A hold under one second sends nothing and shows how to record. While you
  hold, a lock rises above the mic and Slide to cancel follows your finger.
  Android phones buzz when the note starts, locks, or is ready to cancel. After
  a lock, Stop opens a preview with Send and Discard.

- Give the app one calmer, consistent look. Sign-in, app consent, access gates
  and error pages share one card, with a clear title and one main action. Every
  confirmation uses one dialog, with Cancel first and the action last. Dialogs,
  menus and phone sheets look and behave the same. Labels, hints and links have
  stronger contrast in every theme. Emails are easier to read, and the admin
  dashboard theme matches the app.

- **Reading and writing feel cleaner.**
  - Headings of one level in a section share one size, from 24pt down to 14pt. The smallest heading no
    longer looks like body text ([#367](https://github.com/docs-plus/docs.plus/issues/367), [#369](https://github.com/docs-plus/docs.plus/issues/369)).
  - Two plain paragraphs sit closer, so short lines under a heading read as one block
    ([#370](https://github.com/docs-plus/docs.plus/issues/370)).
  - An empty line's hint shows only its heading chain, in one grey with 4.5:1 contrast
    ([#371](https://github.com/docs-plus/docs.plus/issues/371)).
  - The heading chat button shows while the pointer is over its section
    ([#372](https://github.com/docs-plus/docs.plus/issues/372)).
  - TOC rows of one heading level line up. The phone TOC spans the full drawer,
    and screen readers name an empty heading by its level
    ([#373](https://github.com/docs-plus/docs.plus/issues/373)).
  - Clear formatting removes text styles only. It keeps headings, Block style and links
    ([#392](https://github.com/docs-plus/docs.plus/issues/392)).
  - Backspace or Delete on an empty line between two lists of the same type joins them
    ([#378](https://github.com/docs-plus/docs.plus/issues/378)).
  - The link form opens with the URL field focused, so the first letter lands there
    ([#366](https://github.com/docs-plus/docs.plus/issues/366)).
- **Every click menu works like the right-click menus** ([#391](https://github.com/docs-plus/docs.plus/issues/391)). The Documents ⋮
  menu has four clear groups, and Private and Read-only are check rows inside it.
  Shift+F10 or the Menu key on a focused row opens the TOC and chat menus. Menu rows
  show a keyboard focus outline.
- **Loading screens match the page they turn into** ([#463](https://github.com/docs-plus/docs.plus/issues/463),
  [#464](https://github.com/docs-plus/docs.plus/issues/464)). The pad skeleton keeps its bones inside the sheet. Chat, panels and
  popovers share one skeleton look.

- Close the docked chat by dragging its top edge down, the way the table of
  contents folds into the tick rail. Let go below 160 px to close it. Let go
  between 160 and 320 px, and the panel returns to 320 px. The Close button
  stays.

- Fade the table of contents at an edge where more headings are out of view.
  On desktop only the bottom edge fades, so the sticky document title stays
  whole. The phone drawer fades both edges.

- Load History one page at a time. The sidebar lists the newest 50 versions,
  and Show older versions loads 50 more. While older versions remain, the
  count shows a plus, as in "50+ versions". A shared link to an older version
  loads older pages until it finds that version. If you open many versions in
  a few seconds, History asks you to wait a moment.

- Hide Restore in History from signed-out visitors and from readers who cannot
  edit the document. They can still read and compare every version. A visitor
  used to see Restore and then a sign-in message.

- Fade a copy control to a check when the copy works. The Share dialog, link
  previews, chat message menus, bookmarks, notifications, Settings →
  Documents, and History version links all fade. A menu that closes after a
  copy first waits for the check to show.

- Give chat message actions one set of names: Copy Link, Copy to Doc, Edit,
  and Delete. The right-click menu, the phone long-press menu, and the ⋯ menu
  match, and Edit sits above Delete in each. A message with files keeps Copy
  Link, where it used to say Share message link.

- Retry only an email failure that time can fix. A failed send is now
  transient, permanent or operator. Only a transient failure retries, for about
  15 minutes. The other two go to the dead-letter queue at once. A script
  replays the entries that are safe to send again. Without `--apply`, it only
  reports them
  ([#421](https://github.com/docs-plus/docs.plus/issues/421)).

- Name Resend as the email provider on the privacy page. A new section says
  where mail data goes. Resend keeps sent mail and its logs for 30 days
  ([#424](https://github.com/docs-plus/docs.plus/issues/424)).

- Send fewer cursor updates while people edit. Editors no longer resend an
  unchanged cursor, or send back a cursor they just received. At 40 clients
  in a local test, WebSocket CPU fell from 33.0 % to 3.1 % per replica
  (−90 %), and cursor messages fell 1,153× (−99 %). Typing did not get
  faster.

- Ask a signed-out visitor to sign in before they paste or upload media,
  import or export. They used to get a failed request and an error toast.

- Queue a title or description that you save while offline. It sends when you
  are back online, and it updates the header even after the dialog closes.

- Simplify Settings. One Time zone field picks your zone, shown like
  "(UTC+03:30) Tehran", with a way back to this device's zone. The digest
  frequency setting names the zone that daily and weekly digests use. Trash and
  Apps with access show only when they hold something.

- Share a chat link through the phone or system share sheet. The chat Share
  button opens it where the device has one. Elsewhere it still copies the link.

- Buzz briefly on Android when a long-press opens a chat message menu.

- Hold the server steadier under load. The revert cooldown and the retention
  sweep now run across all replicas, and public media reads get their own rate
  limit ([#243](https://github.com/docs-plus/docs.plus/issues/243)). Supabase
  and storage calls time out instead of hanging. An awareness frame over
  64 KiB is refused. The hocuspocus CHANGELOG has the details.

- Give clearer REST answers. A content `PATCH` waits for its save, or answers
  `503` with `SAVE_NOT_CONFIRMED`; it never sends a false `200`
  ([#229](https://github.com/docs-plus/docs.plus/issues/229)). A validation
  `400` names each bad field. `POST /api/email/validate` is a public route on
  the API server ([#246](https://github.com/docs-plus/docs.plus/issues/246)).

### Fixed

- The admin dashboard works on your own hosts. Its Content Security Policy
  allowed only docs.plus and supabase.co hosts, so a self-hosted dashboard
  could not reach its API. It now also allows the hosts in
  `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SUPABASE_URL` and
  `NEXT_PUBLIC_GLITCHTIP_DSN`, read at build time.
- Fix the email footer links. View All Notifications opens the document and its
  notifications panel. Manage preferences opens Settings on Notifications. Both
  used to open a blank document named after the link, because the app has no
  page at those addresses. Unsubscribe still works. The same fix reaches the
  Manage Preferences button on the unsubscribe page.
- Mark your first message in an empty chat as sent. It was saved at once, but
  it kept the clock icon until you reloaded the page.

- Keep a chat message you send while scrolled far up. The jump to the newest
  messages could drop it from the list. If that send then failed, its text was
  lost.

- Keep your chat draft and files across sends, replies, edits, and comments. A
  failed comment gives back its text, its mode, and its files. Ending a reply or
  a comment no longer deletes a file you just sent. A file that is still sending
  now stays with its message when you end a reply, an edit, or a comment, or
  press Escape. That message used to fail or show a broken tile. Sending a
  comment no longer deletes your saved draft. An edit or a comment that you
  start while an earlier send checks its files keeps its text. Switching
  between a reply and a comment removes the files you added for the one you
  leave.

- Let Escape close only what is on top. Closing the mention list, a link
  popover, or the media gallery no longer also cancels a reply, an edit, or a
  comment. Starting a voice note closes the emoji panel.

- Split a long chat message by the length the database stores. A piece no
  longer fails or holds no text. An edit that is too long is refused before it
  saves, and your text stays in the composer.

- Make slide up to lock, slide left to cancel, and the 5-minute limit work
  while you hold the mic on a phone. A composer style let the browser read a
  slide as a scroll, and that ended the hold. Cancel discards the note. Letting
  go while the browser asks for the microphone turns the microphone off. A
  second finger on the screen no longer moves or ends the hold. When a
  recording stops by itself, its timer and sound levels now stop too. If you
  let go before the first microphone prompt and then refuse it, an error now
  says so.

- Save a voice note recorded on an iPhone as `.m4a`. It was named `.webm`,
  though it holds MP4 audio.

- Show a file at once when you add it while three others upload, and count it
  toward the 10-file limit. It used to stay hidden until its upload started.

- Notify the right people when a chat message holds an @. A capital letter
  after a username no longer mentions a shorter name. An email address in a
  message no longer stops the alert to members on All notifications. Your own
  message never mentions you.

- Bounce the avatar of a chat member who is typing. The bounce was defined but
  never played, because another animation on the same face replaced it.

- Make the chat composer work with a keyboard, a screen reader, and touch. Each
  button's name matches its tooltip, and each format button says when it is on,
  on the phone grid too. The + menu, the mention list, and the emoji panel work
  from the keyboard. Small controls on a phone are 44 px targets.

- Make Copy Link in a chat message's ⋯ menu a real button. It now works from
  the keyboard, and a screen reader names it as a button.

- Fix smaller chat composer faults. A file over 10 MB is refused when you add
  it, unless it is a picture that can shrink. A file that cannot fit shows no
  Retry. A failed chat load shows the error, not a skeleton that never ends. An
  edit with nothing left shows the mic, not a Send that fails. Add link and Edit
  link put the cursor in the address field. Opening a comment focuses the right
  composer. Strikethrough survives a send, and the composer no longer offers a
  heading or a divider that a send removes. The first comment on a heading with
  no chat works for a user who joined late.

- Make a signed-in person the owner of a new document when they first click
  into it, type in it or open its chat. Owner controls show at once, with no
  reload. A signed-out person leaves the document open, so anyone can rename
  it. Typing in a document that already exists never makes you its owner.

- Keep a notification preference you change just before closing Settings. If you
  turned a toggle off and closed the panel within half a second, the change was lost
  without a message. The toggle came back on the next time you looked.

- Stop one document going missing from Settings → Documents after a delete. Pressing
  Load more asked the server for the wrong position, so a document was skipped until
  the page was reloaded.

- Close Settings when your session ends while it is open from the editor toolbar. It
  used to stay on screen as an empty shell that could not close itself. The other
  three places that open Settings already closed it.

- Show formatting edits in version compare. Bolding a word, changing a link's address, or
  moving a heading to another level painted no highlight at all. The reader saw an
  unchanged document, though the edit was really there. The diff now compares marks and
  attributes as well as words. A formatting-only edit gets an edge on the block rather than
  a background tint, because the words did not change.
- Stop version compare drawing an empty strikethrough. A formatting edit reports a change
  that holds no text, but the removed-text marker was drawn anyway. It told the reader a
  word had gone when none had.
- Keep a new, unsaved document at its address when you rename its Pad title on
  a phone, or save its description or tags. The server used to file it under
  the new title, so a reload at the same address lost it.
- Stop the docked chat panel losing 1 px each time you click its resize handle.
- Keep the colour of a saved highlight. The server stored it, but the pad
  dropped it.
- Deliver push notifications to Chrome, Android, Edge, Brave and Opera again.
  A server check read their push service address as private, so these
  browsers got no push from 2026-08-09
  ([#398](https://github.com/docs-plus/docs.plus/issues/398)).
- Turn push back on for a device the server switched off. The app saves the
  device again, at most once a day, when you open docs.plus signed in. An
  outage at the push service no longer switches devices off
  ([#417](https://github.com/docs-plus/docs.plus/issues/417)).
- Stop pushes for the old account after you sign out. Sign-out now removes
  this browser's push subscription first
  ([#417](https://github.com/docs-plus/docs.plus/issues/417)).
- Give every notification type a real title. A document change or an account
  notice no longer arrives as "New notification"
  ([#417](https://github.com/docs-plus/docs.plus/issues/417)).
- Stop a mail link scanner from unsubscribing a reader. The unsubscribe link
  now opens a confirm page, and only its Unsubscribe button changes your mail
  settings. A mail client's one-click unsubscribe still works
  ([#445](https://github.com/docs-plus/docs.plus/issues/445)).
- Notify the person that a picked chat mention names, even after a rename. A
  typed @name still notifies whoever holds that name now
  ([#415](https://github.com/docs-plus/docs.plus/issues/415)).
- Keep the faces on TOC headings after someone leaves. They used to go
  blank. The header count no longer counts people who left.
- Open the chat message hover menu on the first pointer move. When a card slid
  under a still pointer, the menu stayed closed until the pointer left and came
  back.
- Close the old document's chat when you switch documents. Opening chat from a
  phone sheet now needs one Back press, not two.
- Open the exact chat message from a chat push or a notification row, even
  when the message is in another document.
- Mail the published contact address from Contact support. It used to open a
  public document named "support". An Enter that confirms an IME candidate no
  longer saves a rename.
- Refuse privacy, terms and c as a document name. These names open app pages,
  so a document with one of them had no working link.
- Refuse a Private or Read-only change while offline. It used to wait in a
  queue, so a closed tab lost it with no error. Duplicate and access changes in
  the Documents ⋮ menu now finish even when the menu closes before the server
  answers.
- Count account alerts in the bell as they arrive, such as a failed email
  delivery. Alerts with no chat channel were left out of the count.

### Security

- Close a Private document's chat to everyone but its owner
  ([#396](https://github.com/docs-plus/docs.plus/issues/396)).
- Stop document content from changing the page's styles
  ([#399](https://github.com/docs-plus/docs.plus/issues/399)).
- Stop a viewer from changing the Pad title that other people see. The pad
  reads the title from the server
  ([#406](https://github.com/docs-plus/docs.plus/issues/406)).
- Keep server error text out of responses. Outside development, a server
  error from the shared error handler says only "Internal server error".
  A handler that sets its own message keeps it
  ([#413](https://github.com/docs-plus/docs.plus/issues/413)).
- Keep database and Redis error text out of the REST health responses, and
  stop a Redis stall from taking every `/api` route down
  ([#405](https://github.com/docs-plus/docs.plus/issues/405)).
- Show a plain, fixed message on the sign-in error page. An expired or used
  sign-in link says so. Every other error shows one general message
  ([#411](https://github.com/docs-plus/docs.plus/issues/411)).
- Keep server secrets out of the webapp and admin containers. In
  `docker-compose.prod.yml` they no longer load the whole `.env.production`,
  only the keys they read
  ([#403](https://github.com/docs-plus/docs.plus/issues/403)).
- Tighten the chat and workspace write rules. A reply stays in its own
  channel, and Bookmarks list only messages you can still read. The
  service-role function revokes now live in a migration
  ([#397](https://github.com/docs-plus/docs.plus/issues/397),
  [#401](https://github.com/docs-plus/docs.plus/issues/401),
  [#409](https://github.com/docs-plus/docs.plus/issues/409),
  [#410](https://github.com/docs-plus/docs.plus/issues/410)).
- Stop a chat client from writing message fields that the server owns. A
  client can no longer set a message's order or time, move it to another
  channel, or post it as a system notice
  ([#400](https://github.com/docs-plus/docs.plus/issues/400)).
- Keep the database grant fix from 2026-09-28 in the repository, so a fresh
  install matches production. Guests and signed-in users can no longer read the
  analytics tables or call the admin, cron and notification helper functions.
  Monthly view tables now have row security on
  ([#314](https://github.com/docs-plus/docs.plus/issues/314)).
- Keep the access token out of the document page data. The offline cache
  keeps that data, so the next person on a shared device could read the token
  ([#429](https://github.com/docs-plus/docs.plus/issues/429)).
- Clear chat drafts on sign-out. A draft belongs to a chat, not to a person,
  so the next person on a shared browser could see unsent text. Sign-out also
  removes four old document keys from browser storage
  ([#444](https://github.com/docs-plus/docs.plus/issues/444)).
- Clear the text, files and comment quote of a chat message when it is
  deleted. Before, a signed-in account could still read a deleted message
  ([#435](https://github.com/docs-plus/docs.plus/issues/435)).
- Show guests only the chat files that a sent message uses. An upload that
  was never sent can no longer be listed with the public key
  ([#432](https://github.com/docs-plus/docs.plus/issues/432)).
- Give the monitoring containers less access. Alloy no longer mounts the Docker
  socket. It reads the Docker API through a proxy that allows only GET calls.
  node-exporter no longer sees the host Docker socket. The Postgres exporter can
  use `POSTGRES_EXPORTER_DSN`, the connection string for a read-only
  `pg_monitor` login, in place of the app database URL
  ([#443](https://github.com/docs-plus/docs.plus/issues/443)).
- Keep each heading chat inside its own document. A client could open, and
  post in, a chat that another document held. A copy of a document now starts
  with empty heading chats. A later database step also stops a client from
  choosing a new chat's id
  ([#402](https://github.com/docs-plus/docs.plus/issues/402)).
- Stop serving the files of a document in Trash. Restore serves them again.
  New uploads to S3 are private, so every read goes through the server
  ([#408](https://github.com/docs-plus/docs.plus/issues/408)).
- Refuse a document id that is not one plain name. A crafted id could delete
  another document's files on local storage
  ([#426](https://github.com/docs-plus/docs.plus/issues/426)).
- Close a signed-in live connection when its sign-in token expires. The app
  reconnects with a fresh token
  ([#430](https://github.com/docs-plus/docs.plus/issues/430)).
- Check a ghost account again just before an admin deletes it. Revoking admin
  access can no longer leave zero admins. A deleted account now loses its
  public name, photo, bio and links
  ([#412](https://github.com/docs-plus/docs.plus/issues/412),
  [#427](https://github.com/docs-plus/docs.plus/issues/427)).
- Stop profile photos in SVG. A public bucket shows an SVG as a page, and an
  SVG can carry script
  ([#431](https://github.com/docs-plus/docs.plus/issues/431)).
- Hide each person's online status and last-active time from other people.
  The webapp stops reading both now. The database change that removes access
  ships at least 24 hours later
  ([#434](https://github.com/docs-plus/docs.plus/issues/434)).
- Take the push gateway status off the public `/health/push` route. That route
  now answers 404. Admins read the push gateway status on
  `GET /api/admin/push/gateway`
  ([#433](https://github.com/docs-plus/docs.plus/issues/433)).
- Take a live chat message's avatar from the author's profile, not from
  presence, because any client can forge presence
  ([#428](https://github.com/docs-plus/docs.plus/issues/428)).
- Stop a pasted node or a chat row from crashing a document page
  ([#436](https://github.com/docs-plus/docs.plus/issues/436)).
- Make each new document link from a cryptographic random source
  ([#442](https://github.com/docs-plus/docs.plus/issues/442)).
- Run production deploys only from `main`. When the host `.env` sets
  `TRAEFIK_CONFIG_DIR`, Traefik reads a copy that the deploy writes, so a
  runner checkout no longer changes live routing
  ([#437](https://github.com/docs-plus/docs.plus/issues/437)).
- Keep signed-in replies out of the service worker cache. Chat, notification
  and profile rows no longer stay in the browser after sign-out.
- Keep a connected app's token inside the MCP server. The token cannot reach
  database tables, Storage or Realtime directly. An AI app asks only for
  openid, email and profile. Logs redact tokens at any depth.
- Log who made each admin write
  ([#404](https://github.com/docs-plus/docs.plus/issues/404)).
- Keep a purged document id gone. A later write no longer creates its row again
  ([#407](https://github.com/docs-plus/docs.plus/issues/407)).
- Publish the local and dev Postgres, Redis and app ports on loopback only.
  Production compose is unchanged
  ([#414](https://github.com/docs-plus/docs.plus/issues/414)).

### Removed

- Remove passkeys. Sign-in is Google or an email link. Settings → Security no longer
  lists passkeys. Local Auth has passkeys turned off.
- Remove the unused Elastic APM keys from `.env.example`. No code read them,
  and the `NEXT_PUBLIC_` prefix would put the secret token in the browser bundle
  ([#446](https://github.com/docs-plus/docs.plus/issues/446)).

### Documentation

- Bring the self-hosting, local setup, API and MCP pages in line with the
  code. Each claim was checked against the code, and a fresh-reader walk
  covered local setup and a private server. `docs/self-hosting/install.md`
  now installs from the newest release tag, adds an admin account, and upgrades with a backup
  first. `docs/self-hosting/README.md` gains backup and restore.
  `docs/self-hosting/configuration.md` gains Google sign-in, push
  notifications, build values, observability and Supabase sign-in mail.

## [2.0.1] — 2026-08-31

**A measurement release.** No new features and no user-facing change. This entry names
runtime, build and test work, plus two defects found while measuring. The webapp and
hocuspocus share `2.0.1`. Admin stays `1.0.0`.

### Changed

- Raise the Bun floor to `1.4.0` across `engines`, `bun-types`, and every document that
  names it. CI and production already ran `1.4.0`, so this makes the repository say what
  it runs.
- Cut the backend image by scoping its production install to the backend closure. It was
  installing the whole workspace, so it shipped two Next.js versions and four SWC binaries
  that the REST, WebSocket and worker processes never import.
- Stop stamping ownership with a recursive `chown` in the backend image. `COPY --chown`
  writes ownership as each layer is written, instead of storing a second copy of the tree.
- Stop the webapp runtime image inheriting the build toolchain. It carried a C++ compiler,
  `python3` and a second JavaScript runtime it never used.
- Declare per-deploy values below the install in the webapp and admin images, so a changing
  git hash no longer invalidates the dependency install on every build.
- Run the five clean-room extension suites concurrently in the local gate.

### Fixed

- Exit non-zero when a backend process crashes. All three entrypoints routed an uncaught
  exception into a shutdown whose success path exited `0`, so a crash reported success and
  nothing downstream reacted.
- Restore the webapp Cypress duration split. It never loaded its timings file, so the
  four-way split was balancing by file count rather than by recorded duration.
- Await real events instead of fixed sleeps in the worker integration test. The shutdown
  case slept two seconds and then asserted the exit code, so a correct process whose drain
  took longer failed the test.
- Make the `.dockerignore` secret patterns recursive. A root-anchored `*.pem` matched only
  the context root, so a nested key still reached the build context.

### Measured

Verified on the production host in deploy `33367037524`.

|                         | before  | after  |
| ----------------------- | ------- | ------ |
| Production Docker build | 997 s   | 683 s  |
| webapp image            | 727 MB  | 332 MB |
| backend image           | 5.67 GB | 961 MB |
| Backend test suite      | 7.9 s   | 3.1 s  |
| Extension test gate     | 209 s   | 88 s   |
| Full local CI gate      | 290 s   | 163 s  |

The build-cache work lands from the next deploy onward. This one was the first build with
the new layer structure, so only 2 of 165 steps could be cached.

## [2.0.0] — 2026-08-26

**First stable product tag after the Etherpad years and the `2.0.0-beta.*` line.** This entry names the live docs.plus pad. The five `@docs.plus/extension-*` packages already shipped `2.0.0` on 2026-08-11. webapp and hocuspocus share `2.0.0`. Admin stays `1.0.0`.

### Highlights

- **Heading Chatroom.** Open chat from a heading or the TOC. See unread on TOC rows and heading chips.
- **TOC.** The desktop TOC and the mobile TOC both show the headings and fold. Presence and drag are desktop only. Long titles wrap.
- **Document Version History.** List versions, compare two, and restore one. Share `#history?version=` links.
- **Private / Read-only.** Private is owner-only. Turning Private ON clears and disables Read-only.
- **Document conversion.** Import Word or Markdown. Export Word, Markdown, or OpenDocument. Print a PDF from the browser print dialog.
- **Chat media.** Attach up to 10 files. The Feed album tiles pictures and video in the message. Open the Gallery playlist to step through them. Media stays inside the column.

### Breaking

- Replace the Etherpad pad with the Next.js pad.
- Treat Private as owner-only. A signed-in stranger is denied. An anonymous visitor must sign in.
- Refuse Access mutation on an Open document. Locks move only when an owner exists.
- Flipping Private or Read-only no longer claims ownership.
- On an owned document, only the owner may change title, description, and keywords.
- Turn Private ON and the control clears and disables Read-only until the document is public again.
- Turn anonymous sign-in off. Local Auth matches production.

### Migration

**If you used Etherpad docs.plus.** Open your documents at [docs.plus](https://docs.plus). The editor is the Next.js pad. Etherpad plugins do not load.

**If you treated Private as any signed-in user.** Private now means only the owner may open the document. Sign in as the owner to change locks. An Open document has no owner, so it cannot turn Private.

**If you claimed an Open document by flipping Private first.** That path is gone. The server records a signed-in creator as the owner. A later lock flip never sets one.

**If you self-host.** `make dev-local` is the contributor path. Production needs Postgres, Supabase, S3, email, and DNS. The persist worker is required. See [Self-hosting](docs/self-hosting/README.md) and [hocuspocus CHANGELOG](apps/hocuspocus.server/CHANGELOG.md).

**If you consume the npm extensions.** They already shipped. Read each package `CHANGELOG.md`.

### Added

- Open or create a document from the home page. Type a name, or choose Create New Document.
- Visit `new.docs.plus` and land in a fresh document straight away. The same jump works at `/new`, which the installed app uses for its New Document shortcut. A one-time tip on a new document names that host.
- Edit a public pad with more than one person at once. On desktop, presence shows on the TOC and beside Title.
- Format pad text with Bold (⌘+B), Italic (⌘+I), Underline (⌘+U), Strikethrough (⌘+⇧+S), and Highlight (⌘+⇧+H). Press Ctrl in place of ⌘ on Windows and Linux. The buttons sit on the desktop toolbar, and in the mobile Text formatting panel while the keyboard is up.
- Add a Bullet List, an Ordered List, or a Task List from the desktop Lists menu. The mobile Text formatting panel offers the same three lists. A blockquote button sits on the desktop toolbar only.
- Add a code block, or mark inline code, from the Code menu on the desktop toolbar. The mobile toolbar has no Code menu, so type instead: three backticks start a block, and backticks around text make a span. ⌘+E, or Ctrl+E, toggles the span. The block highlights syntax for the nine languages it detects, and the pad has no language picker.
- Clear Formatting strips every mark from selected text, hyperlinks and inline code included. With nothing selected it clears block formatting instead and leaves marks in place.
- Add the Block style picker: Normal text, Subtitle, and Heading 1 to Heading 6. Title is not a choice. It is the locked first line, and the picker reads Document title there.
- Step Block style on mobile with a one-frame control: name, then minus and plus.
- Size headings with HeadingScale by section rank. HeadingScale is automatic, not a user font-size control.
- Indent paragraphs and headings with Tab. Outdent with Shift-Tab. Inside a list, Tab nests the item instead.
- An empty top-level paragraph or heading shows a breadcrumb of its parent headings, for example `Install > Docker > Heading 3`. Only the block holding the caret shows one. The first line reads `Enter document name`. A block inside a list or a quote keeps a short label, and an empty code block reads `Write code`.
- The mobile pad opens in read mode. Tap the round pencil button, or double-tap the text, to start typing. Closing the keyboard returns the pad to read mode. The pencil button hides while the Chat pane is open, and neither path unlocks a Read-only document.
- Open the Text formatting panel from the mobile pad toolbar. That toolbar appears only while the on-screen keyboard is open, so tap the pencil button first.
- Convert pasted Markdown into pad blocks. Paste a media URL to embed. Paste an image to upload.
- Copy the whole pad to the clipboard from Copy Document in the desktop toolbar. It writes rich text and plain text. Where the rich write is not available, the fallback copies plain text only.
- Insert pad media from Embed URL or Upload: Picture, Video, Audio, YouTube, Vimeo, SoundCloud, Spotify, Loom, and X.
- The Upload tab takes a file up to 10MB. Sign in first: an anonymous editor gets an `Authentication required` message. A placeholder holds the spot while the file uploads, and Cancel stops it. docs.plus refuses a larger file with a message before any upload starts.
- Set a caption on pad media. Choose Left, Center, Right, Wrap left, or Wrap right. Margin only changes the gap when text wraps.
- The desktop media toolbar hides Margin unless the media wraps, and keeps Replace URL, Copy, and Delete in an overflow menu. Download covers Picture, Video, and Audio only. Mobile opens a layout sheet with no Replace URL.
- Create, preview, and edit hyperlinks on the pad. Open the link box with ⌘+K on macOS, or Ctrl+K elsewhere. In the box, pick a heading from this document. Sign in and the box also lists your Bookmarks, the chat messages you saved in this document. The preview shows the page title with a favicon or preview image, and falls back to the raw URL.
- Click a link that points into the current document, then pick the destination in the link preview. It scrolls to the top or a heading, opens the Heading Chatroom, applies a filter, or opens Document Version History. A link inside a chat message runs on the click itself.
- Deep-link headings with Heading slug trail (`?h=` ancestry) and the `id=` resolver.
- The desktop TOC marks the heading you are reading and scrolls that row into view. The mobile TOC is a drawer, and it opens at that row.
- Open the mobile TOC drawer from the menu button in the pad title bar. Its footer opens Filter and Document settings, plus Bookmarks when you are signed in.
- Drag a desktop TOC row to move its whole section. Drag it sideways to change its heading level. Level chips on the row show the levels you can reach: up to three steps each way, inside H1 to H6.
- Right-click a desktop TOC heading row for Chat Room, Fold Section, Focus Section, Copy link, and Delete Section.
- Focus Section filters the document to that one section. Delete Section removes the heading, its text, and its sub-headings, after a confirm dialog.
- Fold a section from the TOC chevron, shown only on a heading that has sub-headings. The pad collapses the text to paper strips. Click a strip to unfold. Each fold is stored in your own browser, so readers do not share folds.
- Filter sections from Filter with typeahead, chips, Reset, and Match all. Filter terms stay in the URL path.
- Append a Heading 1 at the document end from Add headings.
- Comment from a text selection on desktop only, in a heading or in body text. Comment from media on desktop and mobile. Comments open Heading Chatroom.
- Turn Read-only on and everyone except the owner stops typing on the pad. Document Version History always opens the pad read-only, and hides the heading chat and comment controls.
- Show a gate page when a private document will not open. It asks you to sign in, or it says only the owner may open it. When the server could not check at all, the page offers Try again instead.
- Read Heading Chatroom messages on a public document without signing in. To send or react, sign in and then choose Join Channel. Unread counts also need an account.
- Format a chat message with bold, italic, inline code, a link, lists, a quote, or a code block. Open Text formatting from the composer plus menu.
- Record voice into the attachment strip.
- Mention people and `@everyone` from the composer. Insert emoji from the composer panel.
- Open message actions from the desktop hover menu or a mobile long press. A long press also shows quick reactions, and a reaction needs a signed-in account. Signed-in members of that chat also get a desktop right-click menu.
- React to a chat message. Reply to any message. Edit or delete your own.
- Copy a message link with `?chatroom=` and `msg_id=`. Copy a message into the document.
- Reply in Thread turns a chat message into a new Heading and opens its chat.
- Bookmark a chat message from its hover, right-click, or long-press menu. You must sign in first. Open Bookmarks on the pad to find it again. The panel lists this document only.
- Open Notifications on the pad. It has Unread, Mentions, and Read tabs, and lists this document only. Mark all read clears both unread counts.
- Keep an unsent chat message per channel. The chat draft comes back when you reopen that chat in the same browser.
- Mark an image attachment as a spoiler before you send it. Only the desktop composer shows the toggle, and only for images.
- Reveal spoiler media with two taps before the gallery opens.
- Jump to the latest chat messages. Unread from the server and this session stack on one chip. Show peer read marks on own messages.
- Set a Heading Chatroom to All notifications, Mentions only, or Muted while you are signed in. One toolbar button cycles the three states and shows the current one as an icon. Muted still notifies you about replies and reactions to your own messages.
- Dock chat on desktop. Mount the mobile Chat pane with Pane mode `closed`, `half`, or `expanded`.
- Drag the Chat pane grabber to snap Pane mode. On a phone, the hardware back button closes the Chat pane, a sheet, or a drawer.
- Add Settings → Documents: search, sort, list or grid, Rename, Duplicate, and Trash restore or purge.
- Undo a document delete for six seconds. In Trash, each document counts down the days it has left. Select rows for bulk Restore or Delete forever, or clear everything with Empty trash.
- Add Settings → Profile: avatar, username, name, bio, and social links.
- Add Settings → Security. It shows the account email you signed up with, and email changes are not supported yet. Add, rename, and remove passkeys on the same page. The passkey card hides when the auth service has passkeys turned off.
- Open Settings as a full-screen mobile takeover. Confirm Sign out before the session ends.
- Add Settings → Notifications for push and email. Choose which events reach you: mentions, replies, or reactions. Each set appears only after its channel is on. Email frequency runs from Immediately to a Daily digest, a Weekly digest, or Never.
- Add Quiet Hours to Settings → Notifications, with a start time, an end time, and a timezone. It appears once push notifications are on. On iOS, push needs docs.plus on the Home Screen and iOS 16.4 or later.
- Stop docs.plus email from the link inside the message. `/unsubscribe` needs no sign-in, and a mail client can unsubscribe in one click. docs.plus also pauses your email after a bounce, and names the address that failed.
- Open a peer profile dialog from an avatar or a mention.
- Show the last account used on this browser when you sign in again. The form offers that person's avatar, name, email, and a `Continue as` button. Choose `Not you?` to forget the account. Signing out keeps it.
- Add `/privacy` and `/terms`, linked from the home footer.
- Serve `/sitemap.xml` and `/robots.txt`. Only the home page, `/privacy`, and `/terms` are listed. Every user document stays `noindex`.
- Share a docs.plus link and the preview shows a real card, not the square app icon. The home page also carries `Organization` structured data.
- Add Graphite and Paper themes beside Light, Dark, and High Contrast. System follows the base pair only.
- Cycle Light, Dark, and System from the desktop pad header while signed out. The full theme picker lives in Settings, which needs a sign-in.
- Install docs.plus as an app from the browser prompt. The installed app carries a New Document shortcut.
- Mirror every open document into IndexedDB as you type. Text written just before a reload survives it and re-syncs on reconnect. A document you have not opened in this browser cannot load offline.
- Show a banner on the pad when your sign-in ends while you edit. Sign in from the banner, or from the status chip. The document stays open. The banner says Session expired only when you were signed in before.
- Show a card in place of the document when the server cannot be reached before the document arrives. docs.plus keeps retrying, and the card clears itself once sync returns.
- Show who holds text in a version on the desktop Authors tab. None and Not recorded are common.

### Changed

- Lead sign-in with Continue with Google.
- Share one sign-in form across hosts. A phone opens it in a bottom sheet. A desktop opens it in a centered dialog.
- Run Continue with Google in a popup window, so the page you were on never reloads. A phone, or a blocked popup, falls back to a full-page redirect.
- A new document is public until an owner turns Private.
- On an Open document, anyone may retitle, signed in or not.
- Share Access mutation across Document settings and the Documents ⋮ menu. Confirm Private ON first.
- Hide Copy link once Private is on. Disable Read-only while Private is on.
- Turning Private ON live-seals the room and kicks non-owners.
- Soft-delete to Trash. The reaper purges after the retention window (default 30 days).
- Treat the pad status chip as local. Its icon changes 300 ms after your last edit. In that state the chip shows an icon and a tooltip, never a status word.
- Treat durable persist as the version row. The chip icon changes when the worker publishes `document:saved`. Its tooltip then reads `All changes saved`.
- Show a word on the pad status chip only when sync is not healthy. Connecting shows while the document loads. Offline, Error, Reload, and Sign in show when sync is in trouble. On mobile the chip stays hidden until then.
- Debounce durable store at 10 s idle, or 60 s while typing continues.
- Keep a local draft across reload until the worker writes the first version.
- Restore rewrites the shared live document for every connected editor.
- Thin unnamed autosave versions older than 30 days to one per day. A name you typed is kept. A machine backup is not, so a very old restore stops being undoable.
- Stage an import and show lossy-conversion warnings before Replace document.
- File exports use the last saved snapshot, not live unsaved keystrokes.
- Print only the document. Hide the pad shell. Browser Print / Save as PDF uses that page.
- Build heading share URLs with Heading slug trail to Title, not every prior heading.
- Size the Chat pane from the live pad shell, so its composer stays reachable in every Pane mode.
- The home page makes room only when the on-screen keyboard opens. Tapping the name field alone no longer shrinks it.
- A narrow desktop window keeps the desktop pad. Only a phone or a tablet gets the mobile pad.
- Fade between palettes when you change the theme. The fade is skipped on the mobile shell, on High Contrast, and under reduced motion.

### Fixed

- Clamp Feed album tiles to the measured column so chat media does not overflow.
- Move the pad caret to the tapped spot on iOS Safari, after the browser snaps it to a word boundary. The fix skips a tap on a hyperlink.
- Stop a link edit on a phone from crashing the pad.
- Close the emoji picker together with the chat reaction sheet. The picker used to stay open after the sheet closed.
- Seed a new document outside undo history so the first undo cannot empty the pad.
- Fix Filter on a phone. It used to do nothing.
- Close mobile sheets with the hardware back button instead of leaving the document.
- Recover a failed OAuth code exchange, clear the stale code, and prompt a retry.
- Re-ask the server after a sign-in on the private gate. The first answer was decided before that sign-in.
- Reopen the collaboration socket after a sign-in on an open document. The pad picks up the new scope without a page reload.
- Recover an open tab after a deploy removes the page asset it needs. docs.plus reloads the tab by itself, and stops after two tries in five minutes.
- Evict a thinned history version and open the newest row instead of looping.
- Put the mobile pad on iPad. Safari reports a Macintosh user-agent, so the shell used to stay on desktop.

### Removed

- Remove the Etherpad application from the docs.plus product.
- Remove anonymous sign-in.
- Remove the signed-in-user Private rule. A signed-in non-owner now sees You don’t have access to this document.
- Drop the mobile chat sheet. Mobile chat is the Chat pane only.

### Documentation

- Add reader docs under `docs/` for self-hosting, the API, and decision records.
- Point API callers at [`docs/api`](docs/api), [`apps/hocuspocus.server/API.md`](apps/hocuspocus.server/API.md), and [`apps/hocuspocus.server/CHANGELOG.md`](apps/hocuspocus.server/CHANGELOG.md).
- The OpenAPI page at `/docs` is not on the public edge.
- Document `make dev-local` as the contributor first-run path in `README.md` and `CONTRIBUTING.md`.
- Direct vulnerability reports to `security@docs.plus`. Do not open a public GitHub issue for one.
- Serve `/.well-known/security.txt`, so a reporter finds the address without opening the repository.
- Index the five npm extensions in `extensions/README.md`.

---

## Pre-`2.0` history

docs.plus reaches this tag through two code lines. They share no common ancestor.

**The Etherpad line, to 2022-09.** docs.plus `1.x` was an Etherpad fork. Its last tag is `v1.8.18`, dated 2022-09-07. That code is not reachable from `main`.

**A collaboration server, 2022-09 to 2023-03.** The current `main` starts on 2022-09-20 with a Vite client and a Hocuspocus server. Its first Prisma schema already named Postgres and a `Documents` table of snapshot bytes. Supabase arrived in 2023-01 and brought sign-in.

**The Next.js pad, 2023-04 to 2023-08.** A Next.js and Tiptap pad replaced the Vite client. The editor extensions moved into their own packages, starting with the hyperlink extension in 2023-05. The version string reached `2.0.0-beta.103` on 2023-08-03 and did not move again until this tag.

**Chat, 2024.** Messages, threads, reactions, and mentions landed from 2024-01. Chat then bound to headings. That is the Heading Chatroom in this release.

**The build-out, 2025 to 2026.** Document Version History got its own screen in 2025-02. The admin dashboard and web push notifications followed in 2026-01. The server gained its document content, conversion, and version modules in 2026-07.

**What the record does not show.** These years have no per-release history. `v2.0.0-alpha.103` is the only pre-release tag on GitHub, dated 2023-05-12. `2.0.0-beta.103` was a version string, never a tag. A generated changelog written in 2023 was deleted in 2025, and [`RELEASE_POLICY.md`](RELEASE_POLICY.md) forbids restoring it. Read the git log for anything finer.

---

[Unreleased]: https://github.com/docs-plus/docs.plus/compare/v2.3.0...HEAD
[2.3.0]: https://github.com/docs-plus/docs.plus/releases/tag/v2.3.0
[2.2.0]: https://github.com/docs-plus/docs.plus/releases/tag/v2.2.0
[2.1.0]: https://github.com/docs-plus/docs.plus/releases/tag/v2.1.0
[2.0.1]: https://github.com/docs-plus/docs.plus/releases/tag/v2.0.1
[2.0.0]: https://github.com/docs-plus/docs.plus/releases/tag/v2.0.0
