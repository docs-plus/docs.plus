<!-- markdownlint-disable MD024 -->

# Changelog

All notable changes to `@docs.plus/email-templates` are documented here.

This package is private and ships inside docs.plus, so each heading names the docs.plus release that carried the change. The `version` in its `package.json` is not a release line. Section headings follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) plus the house order in [`RELEASE_POLICY.md`](../../RELEASE_POLICY.md).

---

## [Unreleased]

## [2.5.0] — 2026-12-30

### Added

- Adds four sharing email templates and builders (`buildAccessRequestEmail`, `buildAccessRequestOutcomeEmail`, `buildOwnershipTransferEmail`, and `buildOwnershipTransferStatusEmail`) matching `document-invite.eta` legal footer tokens and safe URL rules. Preserves `/invite#dpt_…` fragments verbatim in HTML and plain text ([#830](https://github.com/docs-plus/docs.plus/issues/830), [#834](https://github.com/docs-plus/docs.plus/issues/834)).

## [2.4.0] — 2026-12-11

### Added

- Adds runtime `appUrl` support to every template builder and renderer (`buildDigestEmail`, `buildNotificationEmail`, `buildNewDocumentEmail`, `renderUnsubscribePage`, and footer helpers). Self-hosted installs no longer emit hardcoded production URLs ([#857](https://github.com/docs-plus/docs.plus/issues/857)).
- Adds a `"Review changes"` link (`reviewChangesUrl`) on the Change digest status bar. Clicking it opens `#history?compare=since` directly ([#860](https://github.com/docs-plus/docs.plus/issues/860)).
- Adds a 15-minute `Undo` POST form in `unsubscribe.eta`. Readers can reverse one-click unsubscribe, `unfollow_doc`, or `weekly` actions right away ([#860](https://github.com/docs-plus/docs.plus/issues/860)).
- Adds hidden preheaders (`buildDigestPreheader`), dark-mode `color-scheme` CSS, 375 px mobile rules, Outlook MSO table wrappers, and `dir="auto"` RTL text attributes ([#860](https://github.com/docs-plus/docs.plus/issues/860)).
- Adds document invite and direct-grant email templates (`buildDocumentInviteEmail`, `document-invite.eta`) with role labels, inviter context, and fragment-based `/invite#` links ([#829](https://github.com/docs-plus/docs.plus/issues/829)).
- Adds left-accent whole-section preview callouts with word-count badges, inline `<del>Old</del> → <ins>New</ins>` heading renames, stacked `gap` snippet rows, isolated Outlook `[data-ogsc]`/`[data-ogsb]` dark-mode `<style>` rules, frame-gated CSS (`sheet` vs `card`), real `recipientAvatarUrl` rendering in `digest.eta` sheet headers, and the exported `countDocumentItems` helper ([#901](https://github.com/docs-plus/docs.plus/issues/901), [#903](https://github.com/docs-plus/docs.plus/issues/903)).

### Changed

- Replaces legacy blue banners in `notification.eta` and `new-document.eta` with the unified `#eef1f6` pad-frame header in `base.eta` ([#860](https://github.com/docs-plus/docs.plus/issues/860)).
- Updates aggregate digest headers, per-document unread badges (`docUnreadCount`), and the plain-text legal footer (`LEGAL_REASON`, `LEGAL_OPERATOR`, `LEGAL_POSTAL_ADDRESS`) ([#860](https://github.com/docs-plus/docs.plus/issues/860)).
- Replaces linear trimming in `fitDigestDocuments` with deterministic binary search capped at `DIGEST_FIT_MAX_RENDERS = 9` renders using shared `prepareDigest` without per-probe `structuredClone`. Reserves `DIGEST_QP_HEADROOM_RATIO = 0.88` headroom so quoted-printable mail stays under Gmail's 102 KB clip ([#860](https://github.com/docs-plus/docs.plus/issues/860)).
- Accepts optional `maxBytes` directly in `buildDigestEmail`, retaining the fitted `PreparedDigest` so callers render Change digest HTML once at send time with zero trailing re-render.
- Scores `fitDigestDocuments` candidate mutations by actual rendered HTML bytes with monotonic binary search, keeping QP headroom without over-truncating unchanged sections ([#901](https://github.com/docs-plus/docs.plus/issues/901)).

### Fixed

- Enforces `safeHttpUrl` across every link emitted by `walkDigest`, `resolveFooterItems`, and plain-text notification/new-document templates so malformed or non-HTTP URLs never appear in HTML or text mail ([#860](https://github.com/docs-plus/docs.plus/issues/860)).
- Passes `view.safeActionUrl` into `renderDocumentInviteHtml` so HTML and plain-text invite emails emit identical sanitized action links, and prunes unused invite helper re-exports from the package barrel.

### Security

- Validates email avatar URLs through shared `@docs.plus/pad-url` `trustedAvatarUrl` so untrusted hosts fall back to initials ([#640](https://github.com/docs-plus/docs.plus/issues/640)).

## [2.3.7] — 2026-11-30

### Internal

- `typecheck` runs `bun check --no-script`, not `tsc --noEmit`
  ([#794](https://github.com/docs-plus/docs.plus/issues/794)).

## [2.3.0] — 2026-11-09

### Changed

- `DigestDocument.workspace_id` is now required. It holds the exact-case documentId
  ([#661](https://github.com/docs-plus/docs.plus/issues/661)).

### Internal

- The package has a `typecheck` script, so the root `bun run typecheck` gate now checks it
  ([#658](https://github.com/docs-plus/docs.plus/issues/658)).

## [2.1.0] — 2026-10-13

### Added

- **`buildDigestEmail` is the one digest entry point.** It returns `subject`, `html` and `text`
  together, so the subject count and both bodies cannot disagree. `countDigestItems` counts each
  chat line, plus one per Change digest block.
- **The plain-text parts live beside the HTML.** `buildNotificationEmailText` and
  `buildNewDocumentEmailText` build the plain text of the other two mail kinds.
- **The digest shows what changed in each document
  ([#201](https://github.com/docs-plus/docs.plus/issues/201)).** A `DigestDocument` can carry
  `content_changes`, the sections that changed in the window. `walkDigest` builds one block list.
  The HTML and the plain text only paint that list.
- **The digest is a document sheet.** `base.eta` takes `frame: 'sheet'`: a white sheet up to 960px
  wide on a gray well. Other mail keeps `frame: 'card'`. The top bar holds the mark, the title, a
  bell with the digest item count, and the reader's initials. The mark and the bell are hosted
  PNGs, because Gmail strips inline SVG. Under each changed heading, notices come first, then
  the passage. Added words are washed green, and removed words are red and struck through. The
  plain text marks them `{+...+}` and `[-...-]`.
- **Each changed heading shows its state
  ([#448](https://github.com/docs-plus/docs.plus/issues/448)).** An added heading is washed green,
  and a removed one is red and struck through. A heading carries one muted label: "Heading level
  changed" or "Moved". A modified heading with no passage reads "Edited". A nameless heading reads "Untitled heading". A
  block with no sections says that the document changed.
- **The change window and the contributors.** `changeWindowLine` reads "Changed since you left",
  with how long ago. Without a usable Last left, it reads "Changed in the last day" or "Changed in
  the last week", or it names a start date. `contributorLine` names how many people contributed.
  It returns an empty string for 0, so "0 people contributed" never ships.
- **`fitDigestDocuments` shrinks a digest until its HTML fits a byte limit.** It drops the oldest
  chat first. It then shortens one passage, and it cuts only a context run that follows an edit.
  Change runs stay whole, and a heading that changed is never removed. A `gap` run marks
  skipped context.
- `DigestChannel.heading_id` holds the heading toc-id of a heading chat
  ([#402](https://github.com/docs-plus/docs.plus/issues/402)). A payload queued before that change
  has none.
- `getEmailSubject` answers `content_change` with "A document you follow changed".
- The digest payload types live in `src/types.ts` and are exported: `DigestDocument`,
  `DigestChannel`, `DigestNotification`, `DigestContentChanges`, `DigestChangedSection`,
  `DigestChangeRun`, `DigestFrequency` and the `NotificationType` union.

### Changed

- **The unsubscribe page asks before it changes anything
  ([#445](https://github.com/docs-plus/docs.plus/issues/445)).** With `confirm`,
  `renderUnsubscribePage` renders an Unsubscribe button. The button posts `confirm=yes` to the
  same URL. The Unsubscribe button and the Manage preferences link darken on hover.
- The unsubscribe page is rebuilt as a server-rendered twin of the webapp PageCard. It follows the
  device's dark mode.
- One resolved footer per mail. `EmailFooter` carries the unsubscribe URL, its label and the
  preferences URL together, so the label and the URL cannot name different scopes.
  `footerLinksText` gives the plain-text part the same links as the HTML.
- `FONT_STACK` is now `Helvetica, Arial, sans-serif`, the app type stack.

### Fixed

- **Footer links no longer open a blank document.** View All Notifications linked
  `/notifications`, and Manage preferences linked `/settings/notifications`. The app has no page at
  either address. They now open the first document with `#notifications`, and
  `/#settings?tab=notifications`. The unsubscribe page uses the same Manage preferences link.
- The digest footer labelled a digest-only link "Unsubscribe from all". A per-type label such as
  "Unsubscribe from replies" could carry the all-mail URL. The plain-text parts carried a fixed
  tokenless URL.
- The plain-text digest shows up to 5 lines per channel and 80 characters of each preview, like the
  HTML. Before, it showed 3 lines and 50 characters.
- Footer and meta text was too light. It now uses `COLORS.textMeta`, at least 4.5:1 on every
  ground.

### Removed

- The `renderDigestEmail` and `templateHelpers` exports. `buildDigestEmail` is the entry point,
  and templates reach the helpers through `it.h`.
- The `msoButton` helper, the `UnsubscribeLinks` type and the digest `periodStart` parameter.
- The `COLORS` keys `primaryLight`, `secondary`, `textLight`, `success` and `error`, and the
  `RADIUS` keys `sm` and `xl`.
- The `success`, `showManageLink`, `showUndoLink` and `token` parameters of
  `renderUnsubscribePage`. It takes `showHomeLink` and `confirm`.

### Internal

- `eta` moves from `^3.5.0` to `^4.6.0`.
- The `test` script sets `APP_URL` and `NEXT_PUBLIC_APP_URL` to `https://docs.plus`. A local
  `.env.local` that points at localhost no longer breaks the digest snapshot.

## [2.0.0] — 2026-08-26

### Added

- **eta templates for every mail the server sends.** `renderNotificationEmail`,
  `renderDigestEmail` and `renderNewDocumentEmail` wrap their body in `base.eta`. eta escapes
  `<%= %>` output by default. `renderUnsubscribePage` renders a standalone HTML page.
- **Subjects and mail headers.** `getEmailSubject` names the subject for each notification type.
  `buildListUnsubscribeHeaders` builds the RFC 8058 one-click `List-Unsubscribe` and
  `List-Unsubscribe-Post` headers.
- **Shared tokens and helpers.** `COLORS`, `SPACING`, `RADIUS`, `FONT_STACK`, `APP_NAME` and
  `APP_URL` hold literal values, because mail clients ignore CSS variables. `templateHelpers`
  holds the avatar, the button, the Outlook VML button and the footer links.

### Security

- `avatar()` draws only an `http:` or `https:` URL. Any other value falls back to initials, so a
  stored avatar URL cannot add markup to the mail. `button()` and `msoButton()` escape their label.

### Internal

- `bun test` pins each template with a snapshot and checks input escaping.

---

## Pre-`2.0` history

The folder started on 2023-05-26 (`bcbe9d6e5`) with static Supabase sign-in templates:
`magic-link.html`, then `change-email-address.html`. On 2026-02-17 (`03a582009`) it became the
`@docs.plus/email-templates` package, with the eta engine and five `.eta` templates. The two
Supabase templates moved to `templates/` in the hocuspocus server, where they still live.
