# Domain glossary

Shared names for docs.plus domain concepts. Architecture reviews and deepenings use these terms at seams.

## Pad TOC

- **Title** — the first line of the document. Always a heading. Its Block style cannot change.
- **Pad title** — `DocumentMetadata.title`. Header rename, Documents list, social card, TOC label, and breadcrumbs. Not Title. The two stores are not kept in sync. A signed-in rename posts a workspace-chat notice (`title_changed`). History paints the latest live notice and the snapshot username. Chat paints the live username.
  _Avoid_: Title, Outline Title, document title
- **Title write** — changing Pad title. Same persist and room relay for the pad and the Documents list. Stored Pad title is plain text, not HTML. Does not write Title. Client home: `apps/webapp/src/utils/titleWrite.ts`.
- **Block style** — the TOC role of the caret block: Title, Subtitle, heading level 1–6, or Normal. Not visual size.
- **Subtitle** — a paragraph style, not a heading. It is not a TOC heading.
- **Divider** — a horizontal rule (`hr`) leaf block in the pad body. It is not a TOC heading.
- **HeadingScale** — visual size by rank inside a section. Distinct from Block style. The same heading level can look larger or smaller depending on the section.
- **Heading slug trail** (`?h=`) — TOC ancestry from the target heading up through each parent to Title. Not a join of every heading before the target. Each slug uses only `[a-z0-9.-]`, and `>` joins them like a breadcrumb. `id=` is the resolver.
- **Pad URL** — the one module that builds, writes and reads pad addresses, except the exceptions listed in `apps/webapp/CLAUDE.md` §Pad URL (`padUrl`, `apps/webapp/src/services/padUrl.ts`; pure core `padUrlCore` in the shared package `packages/pad-url`, which the server builds its links from too). `link` builds from the Pad base, `go` changes the Live address and picks the history writer, and `read` parses old forms too. `padUrlCore.place` names the one place an address opens: filter, then chat, then heading, then document. Callers check the History hash or `?version=` first. A filter term writes a space as `-`, and the filter treats any run of whitespace or hyphens as one gap.
- **Pad base** — origin plus pad slug, with no filter, chat or heading state. Every copied, shared or stored link starts here.
- **Live address** — `window.location`. Pad URL plans and writes from it, never from `router.asPath`, which a raw `replaceState` leaves stale. A reader that must re-render on a route change may still read the path and `mode` from `router.asPath`, because raw writes touch only `h` and `id`.
- **TOC** — the table of contents: the heading tree read from the document, and the rows that show it. Each heading has a parent, index, level and section range. One cached walk, `outlineOf(doc)`, serves the TOC rows, the move planner and section actions. An empty heading is in it. The word `outline` stays only in code names, such as `outlineOf`, and in the MCP tool `get_outline`.
  _Avoid_: outline, document outline, TOC items
- **TOC move** — moving a section from the TOC to a target: a gap between visible rows, or onto a row (nest as last child). The slot sets the level. The gap the section left is its home slot and changes nothing. Module: `tocMove.ts`.
- **Wide TOC** — the desktop TOC column. Painted width ≥ 240. Wrap titles, nest, fold, Heading Chat Surface, unread, and presence live here.
  _Avoid_: Tick rail, persist-rail
- **Tick rail** — session-only 32px heading minimap (`TocTickRail`) in the pad row. Desktop only. Hides folded descendants. Depth-fits to `min(84% of the viewport, live rail)` and fills leftover slots around the spy. Windows the 8px list. Keep-in-view spy follow. A short stack sits in the middle of the live rail and recenters with `--motion-panel` when chat opens or closes. Persist is last committed Wide TOC width only (`docsy:toc-width`, greater than 240). Refresh and workspace change restore Wide TOC. Not a second TOC product.
  _Avoid_: SideContinuum, Outline minimap, persist-rail
- **Painted width** — the TOC column width this frame. Locks to 32 in `rail` and `settle-to-rail`.
- **tocWidth** — last committed Wide TOC width only (`>= 240`). Never the rail or a viewport-narrowed clamp; narrowing the window clamps only live **Painted width** and never overwrites `docsy:toc-width`. `desktopPadGeometry` writes it on explicit user release or keyboard step, never on every pointer move.
- **TocSurfaceContext** — the memoized TOC surface context (`TocSurfaceProvider` / `useTocSurface` in `apps/webapp/src/components/toc/TocSurfaceContext.tsx`) that shares density, desktop Full Chat Mode, drag-lock, and toggle state across Wide TOC and mobile TOC rows without prop drilling.
- **usePassiveHoverOverlay** — the lean shared TOC hover-overlay primitives (`apps/webapp/src/components/toc/hooks/usePassiveHoverOverlay.ts`: `isFocusVisible`, keyed self-cleaning `useDwellTimer`, and `usePassiveHoverOverlay` for `overlayRegistry` passive registration + open-gated bubble-phase Escape dismissal) used by `TocDelegatedTooltip` and `useRailPreview`.

## Pad tools

- **Find** — caret find in the open pad (`TipTap/extensions/caret-find/`). A literal, case-insensitive text search that includes Title. It unfolds a hit only for the session and never writes folds to storage. Desktop opens it with ⌘F / Ctrl+F only; the pad toolbar has no Find button. The phone opens it from the TOC drawer.
  _Avoid_: Filter, Find in document (for Filter)
- **Filter** — the heading filter (`matchSections`). It folds sections that do not match. It is not a text search.
- **Crinkle** — the folded-paper widget decoration (`TipTap/extensions/heading-fold/`, `_heading-fold.scss`) drawn below a folded heading. It stacks 2–4 3D **pleats** (each a `--back` and `--front` **facet**) and animates live section content in `bounded` mode or falls back to zero-layout `compositor` mode. A folded child inside a folding parent renders as an isolated 2D `clip-path` **nested fold stub** (`.heading-fold-nested-stub`). Full rules: `apps/webapp/CLAUDE.md` §Heading Fold Crinkle.
  _Avoid_: accordion divider, fold stub (for a live crinkle)
- **Slash menu** — `/` on an empty textblock that is not Title opens a list of block inserts. Each row runs an existing editor command. Owned by `apps/webapp/src/components/TipTap/slash/slashMenuCore.ts` behind thin Tiptap (`extensions/slash-menu/slash-menu.ts`) and list/sheet (`SlashMenuList.tsx`, `SlashMenuSheet.tsx`) adapters.
- **Keyboard shortcuts** — canonical chord catalog, platform/ARIA formatting, and shortcut matching (`apps/webapp/src/utils/shortcuts.ts`), distinct from UA and device detection in `apps/webapp/src/utils/platform.ts`.
- **Pad surface opener** — single client seam (`apps/webapp/src/services/padSurfaceOpener.ts`) owning availability, prerequisite transitions, and host registration for pad popovers, sheets, and Present QR.
- **Command jump** — Mod+Shift+K opens a dialog of places (including desktop chat layout actions on live pads), live document `Channels` (when chat is open) / `Headings` (from cached `outlineOf(doc)` + unreads), and owned pads. It moves the reader; it inserts nothing. Not the Slash menu.
- **Link icon** — the 1em element before a pad link's text, class `hyperlink-icon`, from `padLinkIcon`: the docs.plus logo, a mail or phone glyph, or the site's favicon. Not stored in the document.
  _Avoid_: favicon (for the element), inline icon, decoration, widget
- **Hovercard** — the desktop pad card that opens when the pointer rests on a link: a web link, another pad, or a part of this pad. A web card shows the page's picture, title, up to three facts and description, all fetched by our server, never straight from the linked site. A docs.plus card comes from the open pad or from our own server. Its only edit is Use page title. A click on the link opens the link preview instead. Not on the phone or in chat.
  _Avoid_: hover card, link tooltip, preview (the click popover)
- **Page image** — the one picture `GET /api/metadata` names for a page, as `image.url`. It can come from `og:image`, an oEmbed `thumbnail_url`, or a site handler such as the GitHub avatar or the Reddit or Wikipedia thumbnail. `GET /api/metadata/image` relays it. User-facing text says "the page's picture".
  _Avoid_: social image, share card, og:image (for the value), hovercard picture
- **Social card** — the 1200 × 630 picture a chat app or social site shows for a docs.plus pad link (`GET /api/documents/:documentId/card.png`). REST draws it from stored values only. Its kinds are Document, Heading, Chat, Message, Version and Filter; `SOCIAL_CARD_KINDS` switches each one on. A pad with no card, or a card that fails, shows the **Fallback card**, one static image: the 1280 × 640 homepage card (`og-card-1280x640.png`). The **drawn name** is the name a card draws: the Pad title, or the Title when the Pad title is only links or equals the slug.
  _Avoid_: og image, share image, preview card, Page image (that is another site's picture)
- **Diagram** — a code block whose language is exactly `mermaid`. The pad draws it with Pele below its source (`@docs.plus/extension-mermaid`). The document stores only the source text.
  _Avoid_: mermaid block, chart
- **Fold module** — the per-editor owner of each Diagram's folded state, head and Copy state (`createFolds`, `extensions/extension-mermaid/src/nodeView/fold.ts`). It writes `data-source` as output, and no script reads it back. Known limit: `blockAt` finds a block through `view.nodeDOM(pos)`. A host that wraps the node view DOM silently breaks caret-enter open and the arrow-key step.
- **Render loop** — the module that turns a Diagram's source edits, first visibility and Try again into published snapshots (`createRenderLoop`, `extensions/extension-mermaid/src/nodeView/renderLoop.ts`). It owns the redraw and error timing, the stale-run guard and the crash marker. The timing lives in its JSDoc.
- **Overlay arbiter** — the one O(1) registry of open floating and fullscreen overlays (zero-dep `apps/webapp/src/services/overlayRegistry.ts` imported by shared `components/ui/*` and self-registering pad/chat overlays, including the selection comment dock in `selectionChatPlugin.ts` via `dismissLayer('passive')`, plus pad-only `padOverlays` in `apps/webapp/src/services/padOverlays.ts`; layers `modal`, `menu`, `popover`, `passive`) that resolves Escape order, shortcut gating, and layout-switch dismissal without DOM portal scans or pulling TipTap into Home `/`. Passive previews and the selection comment dock dismiss on Escape, sash drags, and layout switches without blocking shortcuts.
  _Avoid_: blockingOverlay, DOM portal scans, pad-layout-switch

## Settings

- **Settings opener** — the one module that owns a host's Settings open state, the requested tab and overlay hash intake (`useSettingsOpener`, `apps/webapp/src/components/settings/hooks/useSettingsOpener.ts`). HomePage, PadTitle, MobilePadTitle and EditorToolbar each take one.
- **Hash intake** — the opener's `hashIntake` option. It picks which overlay hash a host consumes: `'none'` (EditorToolbar), `'settings'` (HomePage), or `{ notifications }` (both pad titles).

## Documents list

- **Favorite** — a per-user mark that pins a document to the top of Settings → Documents and the Home card. Stored as `DocumentFavorite` (`userId` + `documentId`). Available to the owner and active `DocumentGrant` holders. Soft-delete keeps the row; purge cascade drops it. In the Merged list, only the caller's own Favorites pin.
  _Avoid_: Bookmark (chat messages and the hyperlink picker), Pin (channel messages)
- **Owner live list** — the owner's live documents (`scope=owned`). Command jump reads this list alongside a separate Shared with me query. Pins only the caller's own Favorites first. Includes `isFavorite`, DocumentGridPreview, and Last opened.
  _Avoid_: public fleet (omits Favorite, DocumentGridPreview, and Last opened)
- **Shared with me** — live documents the caller does not own where they hold an active `DocumentGrant` (`scope=shared`). Includes Invite only documents. Rows carry `myRole`, `generalAccess`, `ownerDisplay`, `isFavorite`, and DocumentGridPreview, and never carry `lastOpenedAt` or Visitors. Its ⋮ menu offers Open in new tab, Copy link, Follow, Duplicate, Favorite, and Leave document. The Shared with me filter hides the Last opened sort.
  _Avoid_: Joined (no explicit grant), Recents
- **Joined** — a public, live document the caller opened while signed in without owning it or holding an active `DocumentGrant` (`scope=joined`). The proof is an active `workspace_members` row (`left_at` null) whose `workspace_id` equals `documentId` in exact case. An ownerless document counts. Explicit-grant documents stay out of Joined so rows never duplicate Shared with me. The server reads the set from `token.sub` (`apps/hocuspocus.server/src/lib/joinedDocuments.ts`); the client never sends ids. A failed read returns 503, never an empty list. A Joined row hides Visitors and shows only its owner's name when present. Its ⋮ offers Open in new tab, Copy link, Follow, and Duplicate (never Rename, Favorite, Leave document, or Delete).
  _Avoid_: Shared, Shared with me (opening joins a public doc without a grant), Recents (Joined has no visit order)
- **Merged list** — the default list in Settings → Documents and on Home (`scope=all`): owned, Shared with me, and non-grant Joined rows in one sort. Explicit-grant rows appear once as Shared with me and never duplicate in Joined. The Show filter picks All documents (`all`), Owned by me (`owned`), Shared with me (`shared`), or Joined (`joined`). Settings and Home share `docsplus:my-docs-scope` and `docsplus:my-docs-sort` in `sessionStorage`, so they share one query key.
- **Owner Trash list** — the owner's soft-deleted Documents. Includes DocumentGridPreview and Last opened. Omits Favorite. Same NULL fill as the Owner live list.
  _Avoid_: Owner live list
- **DocumentGridPreview** — the first-page extract painted on Documents grid paper. SQL NULL means never extracted. `{ heading: null, lines: [] }` means empty or a failed extract. The paper omits heading at paint when it equals Title. List and Trash rows paint `LuFileText`.
  _Avoid_: DocumentPreview (admin stale-doc shape), screenshot, thumbnail
- **Last opened** — `DocumentMetadata.lastOpenedAt`, stamped when the owner opens the pad. Sort key `lastOpenedAt_desc`. Does not move Last modified. Owner lists only. A row the caller does not own never carries it and sorts as never opened. The Shared with me and Joined filters hide this sort.
- **Date buckets** — Today / Yesterday / Previous 7 days / Previous 30 days / Earlier / Never opened. Used on date sorts in Settings → Documents and on Home. Favorites stay unbucketed. Never opened is for a null sort timestamp: Last opened with no stamp, or a row the caller does not own. Row badges and action flags project through `apps/webapp/src/components/settings/utils/documentRowState.ts` (`projectDocumentRow`).
- **Document operations** — the single client seam (`documentOperations`, `apps/webapp/src/services/documentOperations/index.ts`) for document favorite, duplicate, unmount-safe Owner Trash list lifecycles (soft-delete, restore, permanent delete, bulk restore, and async `202` Trash purge; `useDeleteDocument.ts` deleted), and export, owning list-cache patching, rollback, and toasts behind one authenticated `rest-api` transport port.

## Document access

- **Invite only** — the user-facing name of the closed general access state (`generalAccess = 'invite'`). Only the owner and active People with access can open the document or its chat. Code keeps `Private` only in legacy flag names (`isPrivate`, `PrivateDocumentGate`).
  _Avoid_: "Private" or "invite-only" in new UI text; "invite list"
- **People with access** — the signed-in collaborators with an active `DocumentGrant` on a document, besides the owner. Active grants are capped at 200 per document.
- **Access role** — one of four personal grant levels stored in `DocumentGrant.role`: `Full access` (`full`), `Can edit` (`edit`), `Can comment` (`comment`), and `Can view` (`view`). The document owner sits above all four as `owner`.
- **Full access** — the highest delegated Access role (`full`). A Full access member can edit, comment, and grant or revoke roles up to Full access, except the owner. Full access cannot widen General access, delete the document, or read the owner-only `visitors` list.
- **Can comment** — a role (`comment`) that locks pad editing while keeping heading chat, reactions, and chat media uploads open. Legacy `readOnly = true` public documents migrate to `comment` so open chatrooms stay writable.
- **Can view** — a read-only role (`view`) for both the pad and its chat. A Can view reader sees existing heading chats but cannot edit, post messages, react, or upload chat media.
- **Effective access** — the resolved permission for one caller: `max(generalFloor, personalRole)` (`resolveDocumentAccess` in `apps/hocuspocus.server/src/lib/documentAccess.ts`). Lower stored grants stay preserved beneath wider link access so returning to Invite only restores them.
- **Private** — the legacy boolean lockstep flag (`isPrivate = (generalAccess === 'invite')`). Supabase mirrors every owned document in `public.document_access` and active grants in `public.document_access_grants`. Settings → Documents never lists an ungranted Invite only or deleted document.
- **Private media** — an Invite only document's uploaded files. The media route serves them only with the owner's or an active grantee's `dp_media` cookie (#439). Anyone else gets `404`, as for Trash.
- **Read-only** — the legacy boolean lockstep flag (`readOnly = generalAccess IN ('comment', 'view')`). Switching to Invite only clears `readOnly` to `false`.
- **PrivateAccess** — legacy binary helper (`resolvePrivateAccess`), superseded by orthogonal `resolveDocumentAccess` (`allow` | `not-found` | `sign-in-required` | `denied` | `unavailable`).
- **PrivateGateVariant** — UI CTA after a blocked open: `sign-in-required` | `access-denied` | `check-unavailable` (`toPrivateGateVariant`). A degraded backend (`503 AUTH_UNAVAILABLE`) retries instead of offering sign-in.
- **Access mutation** — changing general access or collaborator grants (`isDocumentOwner`). An Open document has no owner, so access controls stay locked off.
- **isDocumentOwner** — the owner rule: `ownerId` equals the caller's id (`apps/hocuspocus.server/src/lib/documentAccess.ts` and `apps/webapp/src/utils/documentAccessPolicy.ts`). The client waits until metadata carries a `documentId`.
- **Access transition mirror** — the single backend seam for cross-database access writes split cleanly by layer: low-level Supabase mirror CRUD and `stampDocumentMembersLeft` in `apps/hocuspocus.server/src/lib/documentAccessMirror.ts`, and locked transaction orchestrators (`transitionDocumentAccess`, `transitionDocumentDeletion`, `grantDocumentAccess`, `revokeDocumentAccessGrant`, `withDocumentAccessLock`) in `apps/hocuspocus.server/src/lib/documentAccessTransactions.ts`. It owns the private transaction lock order (`doc-access` before `doc-grant`), mirrors `document_access` and `document_access_grants` fail-closed, revokes below-floor invite links on widen, stamps `left_at` on removed members, forgets link cards, and publishes Redis `doc:{id}:access` live seals strictly after commit.
- **Share surface seam** — `ShareSurfaceState` (`useShareSurfaceState.ts`, four domain slices: `document`, `people`, `access`, `inviteLink`) and `ShareOverviewSections`, the shared Share-tab seam behind desktop `SharePopover` and mobile `ShareSheet`.
- **Rate limit policy** — explicit per-surface throttling (`apps/hocuspocus.server/src/lib/rateLimitPolicy.ts`, `createRateLimitPolicy`, with `consumeWithin.ts` inlined and deleted). Global IP and admin-read buckets use `fail-open`; admin mutations, invite routes, and email test-send use `fail-closed`; `POST /api/web-vitals` and `revertCooldown.ts` use `memory-fallback`. Supports lazy Redis resolution, non-consuming `check(key)`, and outage `fallbackReason`.
- **Trusted avatar URL** — the shared avatar and storage-origin allowlist and canonical resolver (`packages/pad-url/src/trustedAvatarUrl.ts`: `trustedAvatarUrl`, `buildAvatarBucketUrl`, `resolveUserAvatarUrl`, `parseAllowedStorageOrigin`, `isLocalhostHost`) shared by webapp, hocuspocus, admin dashboard, and email templates, paired with `apps/webapp/public/service-worker.js` parity tests.
- **Open document** — a document with `ownerId = null` and `generalAccess = 'edit'`. Anyone can edit or retitle it, signed in or not. Access controls and Invite only stay refused until the document has an owner. A signed-in user's first focus, edit, or chat open claims ownership only when creating the row.
- **Live seal** — REST publish → Redis `doc:{id}:access` → WS handler (`apps/hocuspocus.server/src/lib/accessRealtime.ts`). Evictions send `{ type: 'accessRemoved' }` and close with `4409`. Role or general-access shifts without eviction close affected sockets with `4410`.
- **Editing lock** — client cannot edit: content-fork error, `authorizedScope === 'readonly'`, or `effectiveRole` below `edit` (`selectDocumentEditingLocked`).
- **Desktop reading mode** — the desktop Axis 2 reading-mode owner (`apps/webapp/src/services/desktopReadingMode/index.ts`) governing personal **Viewing mode**, session **Read full screen**, derived desktop editability, and shared browser-fullscreen ownership with Present QR, keeping `apps/webapp/src/utils/documentAccessPolicy.ts` strictly on Axis 1 **Editing lock** and durable access.
- **Viewing mode** — a personal, desktop-only choice to stop your own typing. Others still edit, and chat still works. It is never the Editing lock and never access. Remembered per document on this device.
  _Avoid_: "read mode", "Read-only" or a lock icon for this choice
- **Read full screen** — the desktop-only session mode (`settings.fullRead`, `apps/webapp/src/services/desktopReadingMode/index.ts`, `FullReadBar`) that presents the live document in large scaled text (`--full-read-scale`, zero transforms on `.ProseMirror`), one section at a time anchored on `focusedHeadingId` (`outlineOf(doc)`), with a `'full-read'` `HeadingFold` override unfolding all sections without mutating saved folds, and with the header, toolbar, wide TOC, docked/floating chat, and heading actions hidden. The state is "Full screen".
  _Avoid_: "Present" for this view; Present is the full-screen QR code (`PresentQrCode`)
- **Restore** — a signed-in writer putting a stored version back into the live document through `history.revert`. It writes through the Live document write. History is readable without a session. Restore requires signed-in write access (`effectiveRole >= 'edit'`).
  _Avoid_: client `setContent` as the write; showing Restore to a visitor
- **Agent access** — the owner's per-document policy (`DocumentMetadata.agentAccessPolicy`) for Connected apps at `/api/mcp`. Four tiers: `owner_only` (default), `collaborators_edit`, `read_only`, and `disabled`. Refusals return a JSON-RPC tool error (`isError: true`), never HTTP `403`.
- **AI attribution label** — a static `via AI` badge on heading chat messages written by a Connected app (`metadata.via_agent = true`). The server writes `via_agent`; `messages_self_insert` RLS rejects client spoofing. Version history labels MCP edits (`trigger = 'mcp'`) as Connected app.

## Pad session

- **Pad session** — the one module that opens a pad in the webapp store (`usePadSession`, `apps/webapp/src/hooks/usePadSession.ts`). It owns the store seed, the channel load, the workspace join and the reset on a document switch. Every async answer checks the session key (`userId:documentId`) before it writes, so a late answer for an old pad never lands. It is not an Open document, which is a document with no owner.

## Live document writes

- **Live document write** — the one module that writes to a live Y.Doc through a direct connection (`createLiveWrite`, `apps/hocuspocus.server/src/modules/document-content/infra/liveWrite.ts`). It owns the per-document lock (#229), the commit waits, the WS-shaped context and the version stamp. Content apply and Restore call `write`. The lock is per process.
- **Write plan** — what a caller hands to `write` (`LiveWritePlan`): `prepare`, `check`, `mutate`, the stamp and the actor. The step order lives in its JSDoc.
- **Stamp-only flush** — `flush`: an empty transact that fires one named store. It takes no lock and waits for no commit. The checkpoint uses it.
- **Snapshot projection** — post-commit derivation of `cardData`, `DocumentGridPreview`, and `Section print`s (`apps/hocuspocus.server/src/lib/snapshotProjection.ts`) via one head-guarded `DocumentMetadata` update and one `Documents.sectionPrints` CTE, gating both version change summaries and content-change fan-out on changed prints.
- **Large-decode gate** — single-slot per-process admission for `>= 4 MiB` snapshot decodes (`largeDecodeGate`, `apps/hocuspocus.server/src/lib/largeDecodeGate.ts`; pair sizing `Math.max`). Exposes compile-time sync `runSync` for pure-CPU decodes and `runAsync` for async export/import and high-priority `documentWorker` persistence.

## Document changes

- **Section** — one heading and the top-level nodes that follow it up to the next heading of any level, the unit the changes route and MCP edit tools report on. Not a Heading subtree, not the editor's decoration-based section, and not a Write Target.
- **Heading subtree** — a heading together with every following sibling block and deeper heading up to the next heading of the same or a smaller level. Used by the caller-side grouping rule on document content reads and by the TOC tree in `get_outline`. Differs from **Section**, which stops at the next heading of any level and owns no descendants.
- **Preamble** — the synthetic Section before the first heading. Level 0, owns no heading, and never nests: at any other level it would parent the whole TOC.
- **Anchor** — the newest stored version at or before an instant. `since` and `until` each resolve to one, so a window is two Anchors, never two timestamps.
  The `history.list` reply field `anchor` falls back to the oldest row where the Anchor is null.
- **Change window** — the version rows between the two Anchors. It supplies the version count, the triggers, and the contributors, and it is read separately from the section compare.
- **Magnitude** — words added and removed for a changed Section, plus its block counts. Null when the edit moved formatting rather than words, while the status still says modified.
- **Change digest** — the email that consumes this route. Two zero-infra modules own the pipeline: pure sync domain planning (`apps/hocuspocus.server/src/lib/email/digestModel.ts`: `buildDigestDocuments`, `groupDigestDocuments`, `planDigestMails`, `reconcileDigestSendRows`, `checkRecipientEmailEnabled`, `resolveHeadingLabel`, `resolveAnchorDate`) and async orchestration + settings (`apps/hocuspocus.server/src/lib/email/digest.ts`: `deliverDigest`, `gateDigestAtSendTime`, `readDigestSettings`, `writeDigestSettings`) behind storage/compute/mail ports; `pgmqConsumer.ts` (worker pgmq transport + 50-message batch prefetch) and `worker.ts` (BullMQ send-time execution) are its thin transport adapters. The mail is a document sheet with real recipient and sender avatars (`resolveUserAvatarUrl`, initial-circle fallback). The body is a heading (inline `Old → New` on renames), then its notifications, then its passage (inline word diffs on modified sections, left-accent preview callouts on whole added or removed sections, and a quiet `Edited` pill for formatting or media layout-only tweaks). A notification with no preview text reads "media". A heading link opens that place on the pad, and `"Review changes"` anchors to frozen `baseline_at`. The default grouping is adaptive `'auto'` (`1–2` docs per-doc, `3+` combined). Admin Notifications can override grouping and the HTML cap (default 90 KB). Fitting to the cap (`<= 9` HTML-byte-scored binary-search renders) runs once at send time after privacy and mute re-checks (`applySendTimeGate`).
- **Last left** — the instant a person's last live session on one document closed. Stored as `workspace_members.last_connection_closed_at`. `public.mark_document_connection_closed` is the only writer, and the service-role worker is the only caller (`packages/supabase/scripts/10-8-func-workspace_members.sql:315-355`). A returning reader's Change window starts here.
  _Avoid_: `left_at`, a different fact that ends the membership (`packages/supabase/scripts/03-1-workspace_members.sql:8`); `updated_at`, the arrival stamp `join_workspace` writes, which the roster renders as "Last seen" (`packages/supabase/scripts/10-8-func-workspace_members.sql:224`); Last opened, the owner-only pad-open stamp in §Documents list
- **Section print** — a 16-byte base64url SHA-256 hash of one flat Section's normalized content (`canonicalSection`, `segmentSections`, `parseSectionPrints`, and `diffSectionPrints` in `@docs.plus/doc-diff`), stored per version row in nullable `Documents.sectionPrints` (`{ v, s }`, including Preamble under `PREAMBLE_SECTION_KEY`). Used by 1-RTT `history.section` reads (`apps/hocuspocus.server/src/lib/historySection.ts`) and the zero-decode phantom-notice gate without decoding Y.Doc snapshots. Null means unknown, never unchanged.
- **History at a Section** — History scoped to one heading's `sectionScope`, persisted in `#history?section=<tocId>` independently of Compare (`apps/webapp/src/stores/historyStore.ts`). Opens from desktop TOC `"Section history"` (signed-in users and visitors on non-workspace headings), Heading chat `"View changes"` (signed-in only), or Tick rail `"Section edited · View changes"`. The sidebar splits `This section` (Edit Log backed by `history.section` `mode: 'section-timeline'`) from `All versions` (Snapshot Picker). Page 1 runs smart auto-compare (`since-changed`, `last-section-edit`, or `Last left` anchor / previous snapshot fallback so Compare is active on any multi-version document) and defaults `sidebarFilter` to `All versions` when 0 tracked edits exist so snapshots are immediately selectable. ProseMirror folds unrelated sections through a non-persistent `HeadingFold` `'history-section'` override (keeping the document title, strict ancestors, target section, and optional sub-headings open, and clearing the override on `"Show whole document"`) and frames the section with `Focused section` / `End of section` boundary rules and a heading rail, with zero opacity dimming. Desktop adds `Copy section`, and section-scoped Restore relabels to `"Restore entire document"` with a whole-document confirmation notice.
- **Section change line** — one passive, nameless derived row (`SectionChangeLine`) directly above a Heading chat's pinned bar and outside Virtuoso (zero Supabase writes, no editor names at launch) telling a signed-in returning member with a frozen visit Last left that the Section changed while they were away (`"This section changed · <relative time> · View changes"`). Shown only when the `history.section` (`heading-status`) reply lands before feed reveal. Clicking opens History at a Section and hides both the line and that heading's TOC change bar once History mounts.

## Chat media gallery

- **GallerySession** — pure playlist snapshot + index (`beginGallerySession` / `stepGallerySession` + `GALLERY_SESSION_CLOSED` in `gallerySession.ts`); the Zustand store clears transient handles around those calls.
- **GalleryActiveSlide** — identity-keyed zoom/media command registry colocated in `chatMediaGalleryStore.ts` (HMR-safe singleton; inactive unmount must not clear the active handle).
- **GalleryActiveMediaUrl** — sync resolved URL for copy/open on the click gesture (`publishGalleryActiveMediaUrl` / `readGalleryActiveMediaUrl` in the same store module — not a Zustand field).
- **Gallery playlist** — lightbox order is intentionally images → videos → audio (not feed mosaic / attachment order); built by `openGallerySession` inside `beginGallerySession`. Do not reorder to match the feed album.

## Chat feed album

- **FeedAlbumLayout** — feed mosaic for image/video tiles: `computeVisualMediaLayout` → `single | mosaic` absolute rects (`chatMediaVisualLayout.ts` orchestrates `feedAlbumProportionLayout` for 2–4 and `feedAlbumRowPacker` for ≥5 / panorama); geometry + cap policy in `feedAlbumLayout.ts` (`resolveFeedLayoutOptions`). Attach cap stays `CHAT_MEDIA_MAX_ATTACHMENTS` (10) at compose time — no feed `+N`. Distinct from Gallery playlist order. Domain names only (no vendor product names in symbols/filenames).
- **FeedColumnWidth** — definite column contract so absolute cover tiles do not shrink-wrap: media card `FEED_COLUMN_MEDIA_CARD_CLASS`, bubble fill `FEED_COLUMN_BUBBLE_FILL_CLASS`, measure via `resolveFeedColumnElement` / `clampFeedColumnWidth` (bubble ≥160px else `.message-feed`).

## Mobile pad split

- **Chat pane** — the mobile chat surface as a layout participant in the pad shell, sized to its visible height so its composer stays reachable. Distinct from the desktop docked chat panel and from the retired mobile chat sheet; do not call it either.
- **Reaction picker** — the surface that adds an emoji to a message. On a phone it is the `messageReaction` sheet. Distinct from the composer emoji panel. Not the Chat pane.
- **Pane mode** — one of the chat pane's positions: closed, half, or expanded. Named after the sibling precedent `ComposerEmojiPanelMode`. Not "full", which would imply the pane can cover the document, and not "snap" or "detent", which belong to `react-modal-sheet` and UIKit.
- **Split ratio** — the fraction of the pad shell the chat pane occupies in half mode. Always a fraction, never a pixel height, so a keyboard that shrinks the shell preserves the split instead of breaking it.
- **Document floor** — the height the document keeps in every pane mode, so its last section is always reachable. The chat pane can never cover it, which is why no mode collapses the document to zero.
- **Pane floor** — the chat pane's minimum height, the sum of its non-shrinkable furniture: grabber, header, feed padding, composer. Measure it; an estimate that omits the feed's own padding pushes the composer off-screen.
- **Pane shell measure** — the live pad-shell height, the height the pad header reserves, and the chat pane's bottom safe-area inset. The Chat pane and its grabber both size from this measure. Not a constant.

## Product HTTP

- **rest-api** — the Hono HTTP process on port 4000. The browser base is `NEXT_PUBLIC_RESTAPI_URL`, which already ends in `/api`.
- **Authenticated rest-api transport** — the shared zero-React JSON `token`-header client (`apps/webapp/src/services/restApi.ts`: `restApiRequest`, `createRestApiClient`, `documentRestPath`, `getRestApiToken`, `RestApiError`) used by document operations, sharing, metadata, opened-stamp, owner/trash lists, and title batches. Keeps ADR-0005 `Bearer` `inviteApi.ts`, binary exports, and multipart `FormData` uploaders separate.
- **Health** — Next `GET /api/health` only (`apps/webapp/src/pages/api/health.ts`). Do not retarget Traefik, Docker HEALTHCHECK, compose, or CI.
- **Validate** — `POST /api/email/validate` on rest-api. Public. Body `{ email }`. Success is `{ isValid }` on 200. House regex, then MX. Not the house envelope.
- **Status** — writing `users.status`. Heartbeat and visibility stay `updateUser` plus RLS. Tab close is a keepalive `PATCH` to Supabase REST. The client never reads it back, and migration `20261009120500` removed the client SELECT grant (#434). Not a Hono route.
- **Confirm** — unused Next `GET /api/auth/callback/confirm`. Deleted. No Hono stand-in and no Pages `auth/callback` page.
  _Avoid_: validate-email, updateUserStatus
- **Email setup** — the admin dashboard Delivery page (`apps/admin-dashboard/src/pages/delivery.tsx`) and its two routes, `GET /api/admin/email/setup` and `POST /api/admin/email/setup/test-send`. It shows each secret as `set` or `missing`, never its value. No route writes `.env` (#423).
  _Avoid_: email health (the public `GET /api/email/health` is the Email gateway status, which returns `status` and `queue_connected` only)
- **Push gateway status** — `GET /api/admin/push/gateway`, admin only. It answers 200 even when push is not configured, so read the VAPID and queue flags in the body. The public `GET /health/push` is removed and answers 404 (#433).
  _Avoid_: push health

## Backend runtime

- **BullMQ producer/worker seam** — thin lifecycle factories splitting lazy queue producers (`apps/hocuspocus.server/src/lib/bullmqProducer.ts`: `createLazyQueue`, `getMonitoredQueues`) from worker-only BullMQ consumers (`apps/hocuspocus.server/src/lib/bullmqWorker.ts`: `createManagedWorker`, `isTerminalJobFailure`) across store, email, change-summary (`changeSummaryWorker.ts`), and trash-purge (`trashPurgeWorker.ts`) queues so `rest-api` never imports `Worker`s and retry vs terminal failures report uniformly.
- **Soft-deleted document purge** — explicit 3-arm `PurgeScope` (`{ retention: Date } | { trashedByOwner: string } | { livePermanent: true }`) in `apps/hocuspocus.server/src/api/services/documentPurge.service.ts` closing concurrent restore-vs-purge races with atomic `deleteMany` predicates, paired with zero-infra `apps/hocuspocus.server/src/lib/drainTombstonedDocuments.ts` shared by hourly `reapSoftDeletedDocuments` and the worker `trash-purge` queue.
- **Process lifecycle** — shared graceful-shutdown coordinator (`apps/hocuspocus.server/src/lib/processLifecycle.ts`: `createProcessLifecycle`) used by `rest-api`, `hocuspocus-server`, and `hocuspocus-worker` for synchronous `isDraining()` flips, re-entrant `Math.max` exit-code escalation, ordered signal/drain teardown, observability flush, and optional sliding-window fatal `uncaughtPolicy`.
- **Process-scoped metrics** — four-file Prometheus split (`apps/hocuspocus.server/src/lib/metrics/registry.ts`, `apps/hocuspocus.server/src/lib/metrics/rest.ts`, `apps/hocuspocus.server/src/lib/metrics/ws.ts`, `apps/hocuspocus.server/src/lib/metrics/worker.ts`) with no barrel `index.ts`. Each process registers and zero-seeds only its own alert series; `processIsolation.test.ts` enforces the boundary.
- **Daily Redis telemetry window** — bounded UTC-day Redis pipeline helper (`apps/hocuspocus.server/src/lib/dailyRedisWindow.ts`: `runDailyRedisPipeline`, `utcDay`, `utcDayWindow`, 35-day TTL, `150 ms` timeout, readiness gate) shared by `apps/hocuspocus.server/src/lib/email/optOutStore.ts` and `apps/hocuspocus.server/src/modules/mcp/infra/usageStore.ts`.
- **Admin API router and services** — `createAdminRouter(deps)` (`apps/hocuspocus.server/src/api/routers/admin.router.ts`) mounts `adminAuthMiddleware` first over domain services: `apps/hocuspocus.server/src/api/services/adminDocuments.service.ts` (document catalog, detail, flags, impact, purge), `adminStats.service.ts` (aggregates only), `adminGhostAccounts.service.ts` (erasure, confirmation resend, anonymous cleanup), and `adminNotificationFailures.service.ts` (recent push activity). `admin-stats.controller.ts` is deleted.

## Email delivery

- **Failure kind** — the class of a failed send: `transient` (time fixes it), `permanent` (nothing fixes it) or `operator` (a person must act). Only `transient` retries, 6 attempts over about 15 minutes. The other two go to the email dead-letter queue at once. The entry carries `failureKind` and `failureCode` (#421).
  _Avoid_: error kind

## Admin account erasure

- **Account erasure** — removing one or more accounts through `eraseAccounts` (`apps/hocuspocus.server/src/api/services/adminGhostAccounts.service.ts`). The single ghost delete, the bulk ghost delete and the owner-request delete all call it. Each id passes the one `ghostDeleteRefusal` gate.
- **Erasure policy** — `ghost`: the gate, the impact read, then a soft or hard delete. `owner_request`: the gate without the ghost check, and always a soft delete.
- **Erasure outcome** — the result for one id (`ErasureOutcome`): `refused`, `failed`, `incomplete`, `soft_deleted` or `hard_deleted`. The first three form an Unfinished erasure (`UnfinishedErasure`).
  `incomplete` means the profile was cleared and stamped, but a side step failed: avatar, ban, push subscription or queued email removal.
  _Avoid_: ErasureFailure, partial erasure

## Admin dashboard

- **Admin session** — zero-React auth and fetch owner (`apps/admin-dashboard/src/services/adminSession.ts`: `createAdminSession`, `adminSession`, `ApiError`, `isRetryableAdminError`). Owns single-flight verification, token refresh, `401` retry, `signOut` epoch guards, and `onAuthFailure` listeners, removing the `AdminAuthContext` and `services/api.ts` cycle.
- **Admin cache coherence** — centralized React Query invalidation helpers (`apps/admin-dashboard/src/services/adminCache.ts`) keeping Documents, Users, Delivery, and Overview queries consistent after mutations.
- **Admin theme** — single zero-Zustand theme seam (`apps/admin-dashboard/src/lib/adminTheme.ts`: `THEME_BOOT_SCRIPT`, `useAdminTheme`, `applyAdminTheme`, `toggleAdminTheme`) using `useSyncExternalStore` and cached SSR/client snapshots. `stores/uiStore.ts` is deleted.
- **Admin pad access projection** — pure access-policy and flag-dialog projector (`apps/admin-dashboard/src/lib/adminDocumentAccess.ts`: `projectAdminPadAccess`, `projectAdminFlagDialog`) shared across document actions, list, drawer, and dialogs.

## Supabase checks

- **Function parity** — a function in both `scripts/` and `migrations/` has the same seed-order script definition as its newest migration definition (`packages/supabase/check-functions-parity.ts`). Attributes count inline or through a later `ALTER FUNCTION`. The key is `schema.name`, so overloads share one key.
- **Migration-only function** — a function the migrations define and `scripts/` never define. The parity check prints it as info, not as a failure.
- **Grant allowlist** — a hand-written list of the tables, columns or functions a role may use, copied in several SQL files. `packages/supabase/check-grant-allowlists.ts` fails when any pair of copies disagrees. It writes no SQL.
  Both checks run in `bun run check` (`packages/supabase`) and in the `check:ci` gates.

## MCP connector

- **MCP connector** — the docs.plus endpoint at `/api/mcp` that a connected app calls. In Claude and ChatGPT, the entry a person adds that points at this endpoint is also called a connector.
- **Connected app** — an AI app, such as Claude or ChatGPT, that a person connected to docs.plus through the Supabase OAuth server. Its token carries a `client_id` claim (`isConnectedAppToken` in `apps/hocuspocus.server/src/lib/jwtClaims.ts`). The docs.plus server accepts the token only at `/api/mcp`; its other REST routes and the WebSocket refuse it. It reads what the person can open, creates documents the person owns, and writes or posts under each document's **Agent access** policy (`owner_only` by default; `collaborators_edit` also permits edits by collaborators who can edit). The person sees and disconnects each one in Settings > Connected apps. That tab and the consent page judge an app by its registered redirect URIs, never by its name (`apps/webapp/src/utils/appTrust.ts`). User docs: `docs/mcp/README.md`.
  _Avoid_: host (only docs/mcp/reference.md uses it, as the MCP word), client (the OAuth registration), integration
- **MCP document operations** — `createDocumentOperations` (`apps/hocuspocus.server/src/modules/mcp/domain/documentOperations.ts`), the zero-SDK domain seam behind the thin MCP protocol adapter `tools/documentTools.ts`.

## Heading chat

- **Heading chat** — the chat of one heading in one document. Its `public.channels` row is keyed by `workspace_id` (the documentId) and `heading_id` (the heading's toc-id). `channels.id` is global, and a copied document keeps its source's toc-ids, so never find a heading chat by `id` alone (#402). `useHeadingChannel` is the one client resolve point.
- **Workspace chat** — the chat of the whole document. Its row keeps `id` and `heading_id` equal to the documentId.
- **Desktop chat layout** — the desktop chatroom's four surface states: Closed, Bottom Dock (`bottom`, default), Right Dock (`right`, side-by-side split with vertical resize sash), and Full Chat Mode (`full`, session-only expansion over `.workspaceStage` with dual-role Wide TOC channel sidebar on the left). Geometry and direct-DOM sash drags live in `desktopPadGeometry` (`apps/webapp/src/services/desktopPadGeometry/index.ts`, separate from `useChatStore`); room and layout transitions route through `headingChat` (`apps/webapp/src/services/headingChat.ts`), announcing explicit layout changes through `AppLiveAnnouncer`. `preferredDock` (`bottom | right`) persists in `docsy:chat-dock`; `full` never persists across reload or writes to Pad URL. `ChatroomToolbar` is the single desktop toolbar and shared overflow-popover host (signed-in Bookmarks and folded narrow-dock notifications), and `useHeadingBreadcrumbPath` syncs each chat window's `headingPath` in `useChatWindowsStore` as the single breadcrumb truth. Distinct from mobile **Pane mode** (`closed | half | expanded`).
- **Channel read cursor** — the single client owner (`channelUnread`, `apps/webapp/src/services/channelUnread.ts`) of per-channel `advance_read_cursor` scheduling, `lastOptimisticSeq` seeding, set-based tail unread suppression (`unreadSuppressedChannelIds`), and TOC `"Mark as read"` coordination.
- **Channel details** — the collapsible 3-tab right inspector (`<aside id="pad-chat-details">`, `Section` / `People` / `Media`) mounted beside `#pad-chat-region[role="main"]` in Full Chat Mode (`>= 1180px` docked `bg-base-200/50`; `< 1180px` L1 overlay below the `48px` toolbar over a `z-[43]` click-away scrim).
- **Floating chat tray** — the exclusive bottom-anchored desktop multi-chatroom tray (`DesktopFloatingChatTray`, backed by pure `chatWindowsMachine` + `solveFloatingTraySlots`, unified `useChatWindowsStore` covering docked/mobile/floating windows, `composerEditorRegistry`, and `publicTopicHub`). Hard cap `2` open cards (`>= 1280px`) / `1` (`< 1280px`), up to `5` In-Place Shaded Header Bars (`200×40px` fine / `212×44px` coarse), bottom-right `Chats` Hub popover, and `parkedTray` round-trip across Full Chat Mode.
- **Section editors** — remote collaborators whose Hocuspocus awareness document caret sits inside the current heading section (`useSectionEditors`). Read-only and throttled; shown only in floating card subtitles, never on TOC rows. (`Section peek` is retired.)

## Presence awareness

- **usersPresence** — Map of faces (presence Profiles) keyed by user id (`useStore.usersPresence`). A leave marks the face `OFFLINE`. It stays in the map until that user joins again or the next resubscribe. TOC heading stacks filter by `channelId`.
- **Presence awareness room** — the one module that writes usersPresence (`createPresenceRoom` in `workspacePresenceSync.ts`; wired as `presenceRoom` in `apps/webapp/src/services/presenceRoom.ts`). It takes inbound Realtime events and outbound intents: enter, typing, Activity and retrack. `createPresenceRoom` imports no store.
- **Realtime room seam** — `RealtimeRoomPort`: `listen`, `send` and `track` on one Realtime channel. Two adapters implement it: `supabaseRoom` in production and an in-memory room in the tests.
- **Private topic hub** — the ref-counted, per-topic-serialized hub (`privateTopicHub`, `apps/webapp/src/utils/supabase/subscribePrivateTopic.ts`) for Supabase private Realtime broadcast topics (`notifications:<uid>`, `profile:<uid>`, `chatroom-read:<cid>`), paired with shared `enqueueRealtimeTopicOp` for public `workspace:*` and `chatroom:*` channels.
- **presenceSync** — broadcast of `{id,channelId}` rows only (`workspacePresenceSync.ts`). Never creates face-less stub Profiles; attaches `channelId` to existing rows or holds it until a full track/broadcast profile arrives. Held rows die with the connection: `connect` replaces the faces, held rows and share timer together.
- **isFacePresent** — the one client rule for "is this face present" (`workspacePresenceSync.ts`). A typing face is present. Only a leave makes a face not present.
- **selectPresenceOthers** — drops self and every face that fails `isFacePresent` (`PresentUsers`, `usePresentUsers`); pass `map.values()` or a channel list.
- Avatar stacks never render stub-only id/`channelId` rows.
- **Activity** — what a chat member does now, other than typing: `choosingEmoji` or `recordingVoice` (`PresenceActivity`). It lives in client-only `Profile.activity`. An **activity chip** shows it on the avatar, one activity per face. _Avoid_: status (the Postgres enum `user_status`), typing.

## Document swarm

- **Swarm Actor** — a seeded, reusable authenticated identity used by the document swarm. Distinct from an anonymous viewer; can track presence, edit the pad, and send chat as itself.
- **Swarm Target** — a document URL the swarm may open. v1: must be public and not Read-only (and not soft-deleted); otherwise the swarm refuses to start.
- **Demo mode** — paced fake collaboration meant to be watched on a live pad (join, write, format, heading chat).
- **Stress mode** — same Swarm Actors and Swarm Target, higher concurrency and tighter loops to probe load. Not a separate product — a mode of the same swarm.
- **Swarm Host** — an allowlisted deployment the swarm may hit (local only: `localhost`, `127.0.0.1`, `*.local`). Production hosts are out of scope.
- **Swarm Script** — a named, fixed collaboration routine (e.g. prose, task-list, academy, chat) an actor can run.
- **Shuffle** — optional assignment mode: actors draw Swarm Scripts from a weighted pool instead of a fixed round-robin. Default remains deterministic assignment.
- **Write Target** — the pad section a Swarm Actor may type under for one script turn (not the Swarm Target document URL). Opaque to Swarm Scripts: Contention policy resolves it inside the pad module; scripts never see heading labels or RunOptions.
- **Heading Chat Surface** — pad-adjacent seam for opening a heading's chatroom and sending lines (TOC trigger, heading-action fallback, composer). Swarm Scripts call it; they do not own those selectors.
- **Contention** — how aggressively actors share the same Write Target. Demo defaults low (section-isolated); Stress defaults high (shared hotspot). Overridable by flag.
- **Swarm Run** — one invocation of the swarm against a Swarm Target. Stops on duration expiry, Ctrl+C, or `--until-stopped` operator kill.
- **Ramp** — staggered actor join over a window at the start of a Swarm Run. Default join pattern; optional churn (leave/rejoin mid-run) is a later add-on.
- **Script Outcome** — what a Swarm Script returns after one turn (success plus optional counters such as chat sends). The Swarm Run folds outcomes into the Swarm Report; scripts never mutate report state.
- **Swarm Report** — end-of-run operator summary for Stress (and optional Demo): joins, script actions, chat sends, errors; hard-failure threshold drives exit code. Reconnects appear only when a real Ramp/churn path increments them. Not a CI gate in v1.
- **Actor cap** — hard ceiling on concurrent Swarm Actors per Swarm Host (20 for local); over-cap runs require an explicit force override.

## Face inputs / Stack geometry

- **resolveFace** / **resolveDisplayName** / **toStackUser** (`utils/avatarFace.ts`) — normalize Profile/snake_case and caret camelCase, coalescing the `id` aliases (`user_id`, `member_id`). `<Avatar face={…}>` and `<AvatarStack users={…}>` resolve at the component, so callers pass the raw row; keep `resolveFace`/`toStackUser` for non-Avatar boundaries. Pure; no DiceBear/load stages.
- **Avatar** (`ui/Avatar`) takes `face` as its only identity input and owns `edge` (`ring`|`paper`|`well`|`none`) + bucket → OAuth → DiceBear.
- **stackGeometry** (`utils/avatarStackGeometry.ts`) — `SIZE`/`SPACING`/`TEXT`, `AvatarStackSurface` → `stackSurfaceToEdge` → `avatarEdgeClass`.
- **Custom avatar** — `avatar_updated_at` set ⇒ custom bucket upload; null falls back to OAuth `avatar_url` / DiceBear.
