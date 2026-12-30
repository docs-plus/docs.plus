<!-- markdownlint-disable MD024 -->

# Changelog

All notable changes to `@docs.plus/webapp` are documented here.

This file is the pad UI changelog. Write pad UI notes here. Write the
product announcement in the [root CHANGELOG](../../CHANGELOG.md). Do not
copy a bullet into both. The backend lives in
[`apps/hocuspocus.server/CHANGELOG.md`](../hocuspocus.server/CHANGELOG.md).
Versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Section headings follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
plus the house order in [`RELEASE_POLICY.md`](../../RELEASE_POLICY.md).

---

## [Unreleased]

## [2.5.0] — 2026-12-30

### Highlights

- **Sharing.** Redesigns the **Publish** tab around one QR and link card. Adds the **Link name** editor, access requests, ownership transfer, custom end dates for access, and switches for export and visitor copies ([#619](https://github.com/docs-plus/docs.plus/issues/619), [#830](https://github.com/docs-plus/docs.plus/issues/830), [#832](https://github.com/docs-plus/docs.plus/issues/832), [#834](https://github.com/docs-plus/docs.plus/issues/834)).
- **Pad controls.** Redesigns the header, the desktop toolbar, the Slash menu, the `Mod+K` link box, **Command jump** and the phone keyboard bar ([#948](https://github.com/docs-plus/docs.plus/issues/948), [#949](https://github.com/docs-plus/docs.plus/issues/949), [#950](https://github.com/docs-plus/docs.plus/issues/950), [#951](https://github.com/docs-plus/docs.plus/issues/951), [#952](https://github.com/docs-plus/docs.plus/issues/952), [#953](https://github.com/docs-plus/docs.plus/issues/953)).
- **Reading.** Adds desktop **Viewing mode**, **Read full screen**, the **Pad title** menu, and the keyboard shortcuts dialog ([#175](https://github.com/docs-plus/docs.plus/issues/175), [#613](https://github.com/docs-plus/docs.plus/issues/613), [#614](https://github.com/docs-plus/docs.plus/issues/614), [#621](https://github.com/docs-plus/docs.plus/issues/621)).
- **Lists and downloads.** Lists stay correct on edit, toggle, paste and compare ([#939](https://github.com/docs-plus/docs.plus/issues/939), [#942](https://github.com/docs-plus/docs.plus/issues/942), [#943](https://github.com/docs-plus/docs.plus/issues/943), [#944](https://github.com/docs-plus/docs.plus/issues/944)). A download waits up to `2,000 ms` for your newest typing ([#967](https://github.com/docs-plus/docs.plus/issues/967)).
- **AI labels.** Version History and chat show the AI app by name, with two switches in Settings ([#899](https://github.com/docs-plus/docs.plus/issues/899)).

### Added

- Adds **Indent** and **Outdent** buttons for lists to the phone **Aa** formatting drawer (`FormatSelection.tsx`). A phone keyboard has no `Tab` key. The buttons show only when the caret is in a list ([#943](https://github.com/docs-plus/docs.plus/issues/943)).
- Adds personal desktop **Viewing mode** (`services/desktopReadingMode/`), remembered per document on this device. Adds the right-hand `[Editing ▾]` / `[Viewing ▾]` toolbar switcher, the same switch in **Command jump**, `⌥⇧⌘C` / `⌥⇧⌘Z` shortcuts, and a typing-blocked hint while keeping heading chat and comments open ([#613](https://github.com/docs-plus/docs.plus/issues/613)).
- Adds session-only **Read full screen** (`FullReadBar`, `_full-read.scss`) with larger live prose, read themes and section stepping (`←` / `→`, `Page Up` / `Page Down`, `Shift+Space` / `Space`). It is on desktop only, in the Title menu and **Command jump**. It hides chat and comments and opens every folded section. `Escape` leaves it, and then the chat, the folds and the normal text size come back. The Present QR view opens above it, and focus returns to `#pad-main` at the end. Its `'full-read'` `HeadingFold` override has the top precedence ([#614](https://github.com/docs-plus/docs.plus/issues/614)).
- Adds the **Pad title** action menu (`DocumentTitleMenu`, `documentActions.ts`) sharing one action catalog with **Command jump** (`This document`), plus **Favorite**, `ReplaceDocumentModal` and a confirm-gated, owner-only **Move to trash** ([#621](https://github.com/docs-plus/docs.plus/issues/621)).
- Adds the quiet save-status cloud-check trigger (`ProviderSyncStatus`) with a hover/focus detail card showing relative save time (`lastSavedAt`) and click-to-open Version history. The time shows after the first save of a visit. The phone header shows a status only when there is a problem ([#615](https://github.com/docs-plus/docs.plus/issues/615)).
- Adds the dismissible `FirstVisitBanner` on desktop, for signed-out visitors of a document that anyone with the link can edit. A new document has its own text: sign in first to own it. A close holds for every document in that browser. **Read full screen** and Full Chat hide the banner ([#625](https://github.com/docs-plus/docs.plus/issues/625)).
- Adds `Mod+Shift+L` light/dark theme flipping (`flipThemeFamily`), which keeps the Graphite or Paper pair and replaces a **System** choice with a fixed theme, and the `Mod+/` grouped `ShortcutsHelpDialog` (`AppShortcutsHost`). A **Shortcuts** card in Settings › **Appearance** and a **Command jump** row open the same list ([#175](https://github.com/docs-plus/docs.plus/issues/175)).
- Adds brand-level AI provenance UI (`@docs.plus/app-trust`, `AiLabelsCard` `show_ai_labels` and `mask_ai_app_name` toggles with live previews in `ConnectedAppsSection`). Adds `MessageViaAiBadge` with Realtime `message_agent_provenance` hydration and History `via {brand}` pills gated by `show_ai_labels`. Labels are on and the mask is off by default. With the mask on, other people see `via AI`, also on past edits and messages ([#899](https://github.com/docs-plus/docs.plus/issues/899)).
- Adds the owner-only **Link name** editor in Share **Publish** for public documents (`LinkNameEditorRow`, 500 ms check, 6 s Undo, 3 to 60 characters). A taken name gets a suggestion. Emits `307` redirects on `matchedAlias` in `documentServerSideProps.ts` and handles WS `draftSlug` and `slugRenamed` frames. The name box on Home takes 60 characters, up from 30 ([#619](https://github.com/docs-plus/docs.plus/issues/619)).
- Adds `disableViewerExport` and `allowVisitorCopy` toggles in Share. The export block is off by default, and it also turns visitor copies off. Enforces export, print, copy, Markdown `403`, and duplicate gates across desktop, mobile, and History. On an `Invite only` document, `Can view` and `Can comment` no longer get **Make a copy**, also in the Documents list. Adds chat host moderation (`moderator_hide_message` delete, **Remove from chat** on public documents and never for the owner, **Removed from chat** restore list, and banned composer notice) ([#832](https://github.com/docs-plus/docs.plus/issues/832)).
- Adds access requests from `PrivateDocumentGate` (`403` pending/cooldown reload survival) and in-pad `Request edit access` / `Ask to comment` flows (`RequestAccessDialog`). Adds Share manager review (`AccessRequestsSection`, `?share=requests`) and `'access_request'` direct notification items ([#830](https://github.com/docs-plus/docs.plus/issues/830)).
- Adds accept-required ownership transfer (`OwnershipTransferSection`, `PendingTransferBanner`, and `/invite#dpt_…` exact-email accept/decline in `InvitePageContent`, `InviteCards`, and `inviteTokenStorage.ts`). Adds custom collaborator grant expiration controls (`CustomGrantExpiryDialog`, 7/30/90-day presets, and custom date on desktop and `ShareSheet`, each ending at 11:59 PM local time, and **Remove expiration**) ([#834](https://github.com/docs-plus/docs.plus/issues/834)).
- Expands the Slash menu (`TipTap/slash/`) with 6-context adaptation, mid-line whitespace triggers, table actions, **Table** (3×3 with a header row), **Divider**, `/date`, `/comment`, `Superscript`, `Subscript`, session recents (max 3), and `>3`-char unmatched auto-dismiss. Rows are one line. **Text color** and **Highlight** each open a swatch step with 8 hues. A typed color name, such as `/red` or `/redbg`, finds the color directly. **Heading 4** to **Heading 6**, **Inline code**, **Superscript**, **Subscript** and **Clear formatting** show only for a typed query. A typed query gives one flat list, and a blocked command shows disabled with its reason. `Tab` picks a row after you type a letter ([#949](https://github.com/docs-plus/docs.plus/issues/949)).
- Adds unified `InlineMarkExit` (`TipTap/extensions/inline-mark-exit.ts`, priority `105`) and forward-only bounded inline marks (`boundedInlineMarks.ts`). Picking a color, highlight, inline code, superscript, or subscript at a collapsed caret styles only newly typed text. Active marks pin an exit row above `Recent` and exit on `Escape`, boundary `ArrowRight`/`ArrowLeft`, or `Enter` onto an empty block.
- Upgrades **Command jump** (lazy `CommandJumpPanel.tsx`) with `Mod+K` outside editable targets, ranked fuzzy search, `#`/`@`/`>`/`?` scope chips, recents and mode exits. It also lists pad commands, document actions, `Theme: …` rows, **Find “…” in document**, and `Merged list` documents. Rows are one line. An empty query shows a short start with unread headings first, and an **All …** row opens a group. A typed query shows a **Top result**, then each group. On a phone, **Jump to** in the TOC drawer opens it as a full-height sheet with scope buttons ([#951](https://github.com/docs-plus/docs.plus/issues/951)).
- Redesigns the `Mod+K` link box (`TipTap/hyperlinkPopovers/`). The list is always open, with **Headings**, workspace **Documents** (excluding the open pad), **Bookmarks**, and **Show all**. A new link has a **Link text** field. Selected words bring up to 3 matches to the top, and a selected address fills the address field. Typed words also search Document titles on the server, and a typed address is the first row. The edit box also has **Remove link**. `Escape` takes at most two steps ([#950](https://github.com/docs-plus/docs.plus/issues/950)).
- Adds **Undo** and **Redo** buttons, an **Insert** menu (**Media**, **Table**, **Divider**, **Diagram**), and a **Table** menu inside a table to the desktop toolbar ([#952](https://github.com/docs-plus/docs.plus/issues/952)).
- Adds **More formatting**: the desktop toolbar folds tools into it by row width, so a narrow row no longer clips them (`toolbarStages.ts`) ([#952](https://github.com/docs-plus/docs.plus/issues/952)).
- Adds a **View only** or **Comment only** chip in place of the editing tools for those roles.
- Adds a phone **Document actions** sheet behind the pad title, and an **Insert** sheet (**Media**, **Table**, **Divider**, **Diagram**) that replaces the picture button on the keyboard toolbar ([#953](https://github.com/docs-plus/docs.plus/issues/953)).
- Adds tooltips on keyboard focus (`ui/Tooltip.tsx`).
- Adds browser Markdown paste support (`markdownPastePlugin.ts`, `createSafeMarked.ts`) for `<span data-text-color="<hue>">`, `<mark data-color="<hue>">`, `==highlight==`, `<sup>`, and `<sub>` with fail-closed HTML suppression. Adds `--prose-fg/bg-<hue>` tokens across all 7 themes (`globals.scss`, `document-styles.scss`, `_print.scss`).

### Changed

- Changes one list item when `[ ] `, `[x] `, `- ` or `1. ` is typed at its start (`listItemRetype.ts`). Makes the list buttons and shortcuts leave headings and code blocks outside a list as they are (`listToggleGuard.ts`). A type change still turns the whole list. When an unselected item would lose its check, only the selected items change. The Slash menu cannot add a list in a heading.
- Bundles self-hosted Inter variable fonts offline (`next/font/local`) and caps the desktop reading column at `--pad-sheet-max-width: 47rem`. Raises body text from `16px` to `17px`, with a `28px` line height. It is `16px / 26px` in a window below `640 px`, or in a pad column of `600 px` or less ([#623](https://github.com/docs-plus/docs.plus/issues/623), [#624](https://github.com/docs-plus/docs.plus/issues/624)).
- Adopts three-tier elevation (`--radius-floating: 14px` with dark `12%` inset border and `2px` high-contrast border, `inPageCardFrameClassName`, `10px` compact bars) and scoped `160 ms` placement-aware popover transitions (`--motion-popover-in`, `--motion-ease-spring`) ([#623](https://github.com/docs-plus/docs.plus/issues/623)).
- Unifies keyboard shortcuts, platform display hints, WAI-ARIA `aria-keyshortcuts`, Windows `AltGr` protection, and QWERTZ `Mod+-` zoom-out guards into `utils/shortcuts.ts` (`SHORTCUTS`) and SSR-safe `useShortcutHint.ts` ([#612](https://github.com/docs-plus/docs.plus/issues/612)).
- Renames the Slash menu **Picture** row to **Media** ([#334](https://github.com/docs-plus/docs.plus/issues/334)). `/video`, `/audio`, `/youtube` and other player names now find it too. One Slash pick is now one undo step (`stopCapturing()`), and list options that match the current list are hidden ([#332](https://github.com/docs-plus/docs.plus/issues/332), [#333](https://github.com/docs-plus/docs.plus/issues/333), [#346](https://github.com/docs-plus/docs.plus/issues/346)).
- Updates Owner Trash bulk purge (`services/documentOperations/`, `TrashSection.tsx`) for the async `202 { queued: true }` answer. A toast shows the progress (`"Deleting selected documents…"` / `"Emptying trash…"`). The list is not fetched again at once, so rows that still drain do not flash back ([#216](https://github.com/docs-plus/docs.plus/issues/216)).
- Updates `/terms` (`pages/terms.tsx`, `legalMetadata.ts`) for four-tier document access and adds `LEGAL_POSTAL_ADDRESS` under Contact. Removes `"classrooms"` from `/` metadata and hero typing copy (`homeMetadata.ts`, `homeTypingTexts.ts`) for `UK00004038871` trademark compliance ([#241](https://github.com/docs-plus/docs.plus/issues/241)).
- Discloses admin visibility of connected apps (`"Our admins can see which apps you connected."`) under `Connected AI apps` on `/privacy` (`pages/privacy.tsx`) ([#573](https://github.com/docs-plus/docs.plus/issues/573)).
- Routes the Title menu, Command jump, and the phone Document actions sheet through `useDocumentActions`, which reads the warm `Merged list` (`scope=all`, `updatedAt_desc`) cache. Lazily imports `@api` in `services/documentFollow.ts` and `@utils/supabase` in `services/restApi.ts` for self-hosted builds without Supabase env vars.
- Updates `ClearFormatting` (`TipTap/clearFormatting.ts`) to share bounded-mark and link-preservation helpers from `boundedInlineMarks.ts`. Adds `Ctrl+Space` on Windows and Linux, because `\` needs `AltGr` on many European keyboards ([#612](https://github.com/docs-plus/docs.plus/issues/612)).
- Shows the ` — type / for commands` hint on an empty top-level paragraph until the first Slash pick after a page load (`buildBreadcrumbPlaceholder.ts`).
- Reorders the desktop header: faces, **Share**, **Version history**, **Details**, bell, avatar, with 32px controls. **Details** moves there from the toolbar, where its name was **Document settings**. The **History** button is now **Version history**. Below `md`, **Version history** and **Details** return to the Title menu.
- Regroups the desktop toolbar: **Lists** holds **Indent** and **Outdent**, **Diagram** moves from **Code** to **Insert**, and **Block style** names each style with an icon.
- Makes the desktop toolbar one `Tab` stop (`useRovingToolbar.ts`). `←` and `→` move between its buttons, and `Home` and `End` go to the first and last one ([#952](https://github.com/docs-plus/docs.plus/issues/952)).
- Rebuilds the phone keyboard toolbar. The one-frame `[name | − | +]` heading stepper stays beside **Aa** (with **Indent**, **Outdent**, and new **Quote**, **Inline code** and **Code block** buttons), **Link**, **Comment**, and **Insert** ([#953](https://github.com/docs-plus/docs.plus/issues/953)).
- Changes the phone pad title tap from rename to **Document actions**, where **Rename** now lives. Phone header controls are 32px.
- Changes the TOC drawer footer to named **Find**, **Filter** and **Bookmarks** buttons, and adds a **Documents** button for signed-in users. **Details** and **Version history** move to **Document actions**.
- Moves signed-in **Follow** from **Details** to the Title menu and the phone **Document actions**, where its name is **Follow changes**. Removes the **Notification settings** button from **Details**.
- Renames **Hyperlink** and **Blockquote** to **Link** and **Quote**, and the **Insert media** panel to **Media**. Renames **Ordered list** to **Numbered list** in the toolbar and the Slash menu. In the Slash menu, **Normal** is now **Normal text** and **Link to a section** is now **Link**.
- Draws header, toolbar, and menu line icons at 1.75 (`line-icons`), with one menu arrow (`ui/MenuArrow`).
- Renders the desktop **Editing** / **Viewing** toolbar switcher (`PadModeMenu` in `EditorToolbar.tsx`) as icon and chevron only (`48 px`) at every width. The bar folds tools below `1168`, `1064`, `944` and `816 px` (`toolbarStages.ts`) ([`43bf3932e`](https://github.com/docs-plus/docs.plus/commit/43bf3932e)).
- Redesigns the Share **Publish** tab (`SharePublishTab.tsx`, `LinkNameEditorRow.tsx`, `SharePopover.tsx`, `ShareSheet.tsx`). Unifies the QR code (`120 px` desktop, `104 px` sheet), access badge, and inline owner link-name strip inside one card. Shows **More options** on desktop only, because the phone footer already has **Share**. Borders the `Send link to…` tiles, frames the owner visitor-copy and **Invite only** cards, and uses daisyUI `swap` on **Copy link** and **Copy invite link** ([`8e96cf366`](https://github.com/docs-plus/docs.plus/commit/8e96cf366)).
- Shows the pad's link error sentence in the chat link box.
- Accepts `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` at every webapp Supabase call site (`utils/supabase/key.ts`, `config/env.ts`). It wins over `NEXT_PUBLIC_SUPABASE_ANON_KEY` when both are set. The Docker build passes only the anon key. Forwards the `@supabase/ssr` cache headers onto server responses in `utils/supabase/server-props.ts` and `utils/supabase/api.ts` ([#172](https://github.com/docs-plus/docs.plus/issues/172)).
- Changes `Ctrl+Enter` in the chat composer on Windows and Linux from send to a new line, as `⌘+Enter` does on a Mac (`useTiptapEditor.ts`) ([#612](https://github.com/docs-plus/docs.plus/issues/612)).
- Starts diagram text open on desktop in a read-only pad too (`Mermaid.configure` `fold.initial: 'open'` in `TipTap.tsx`). Before, it started folded there. A phone still starts it folded, and a saved choice still wins ([`c176b1369`](https://github.com/docs-plus/docs.plus/commit/c176b1369)).

### Fixed

- Stops `Delete` and `Backspace` next to a nested list from selecting the whole list, in the pad and the chat composer (`listNodeSelectionGuard.ts`) ([#942](https://github.com/docs-plus/docs.plus/issues/942)).
- Keeps nested lists of another kind, with their checkboxes, when a list changes type (`patches/@tiptap%2Fcore@3.33.1.patch`). A bullet or number list under a task keeps its markers (`_task-list-placeholder.scss`) ([#942](https://github.com/docs-plus/docs.plus/issues/942)).
- Keeps pasted checklists, Word lists and Markdown as real lists (`extensions/paste-lists/`, `markdownPastePlugin.ts`). Chat messages keep the start number and type of a numbered list (`sanitizeContent.ts`) ([#942](https://github.com/docs-plus/docs.plus/issues/942)).
- Marks outdent, list type change, split and join in History compare (`compareDecorations.ts`) ([#944](https://github.com/docs-plus/docs.plus/issues/944)).
- Keeps a pad editable when a merge or Undo leaves a list, quote or table empty. The Undo caret also stays after an appended transaction (`patches/@tiptap%2Fy-tiptap@3.3.0.patch`) ([#939](https://github.com/docs-plus/docs.plus/issues/939)).
- Stops `Backspace` and `Delete` from merging a heading with text into the line above (`headingJoinGuard.ts`). The merge turned the heading into that line, so the pad lost its section and its Heading chat. `Backspace` at the start of the heading now moves the caret up, and `Delete` at the end of the text above does nothing. `Control+k`, `Shift+Delete` and `Alt+Shift+Delete` are covered too ([#945](https://github.com/docs-plus/docs.plus/issues/945)).
- Explains an import that the server refuses because the Markdown takes too long to read (`conversionErrors.ts`, `TOO_COMPLEX`) ([#957](https://github.com/docs-plus/docs.plus/issues/957)).
- Keeps the local caret in place when a remote edit lands in a sibling block. `@tiptap/y-tiptap` is pinned to `3.3.0` with a patch (`isSameLiveBlock`), and TOC moves still work ([#532](https://github.com/docs-plus/docs.plus/issues/532)).
- Resolves comment text anchors to the matching ProseMirror block position (`findTextAnchorBlockPos.ts`) instead of stopping at the enclosing heading ([#341](https://github.com/docs-plus/docs.plus/issues/341)).
- Opens the chat from the comment button on selected text when the pad is read-only for you (`selectionChatPlugin.ts`). In Chromium browsers, a `NotFoundError` stopped it before the chat opened ([`ac3fc4933`](https://github.com/docs-plus/docs.plus/commit/ac3fc4933)).
- Adds a `.ProseMirror-selectednode` focus outline to horizontal rule dividers ([#340](https://github.com/docs-plus/docs.plus/issues/340)).
- Sends `3 s` typing and activity keepalives with `8 s` expiry in `workspacePresenceSync.ts`, cancels active activity timers on pad switch, and clears leave timers on disconnect ([#342](https://github.com/docs-plus/docs.plus/issues/342)).
- Hides duplicate chat mention status text from screen readers ([#339](https://github.com/docs-plus/docs.plus/issues/339)).
- Disables `MediaInsertPanel` inputs and autofocus during **Viewing mode** and blocks mobile `insertMedia` when Axis 1 **Editing lock** is active ([#613](https://github.com/docs-plus/docs.plus/issues/613)).
- Wraps `<DocumentPage>` in `pages/[...slugs].tsx` with `<Sentry.ErrorBoundary>`, which draws a local `PadErrorCard` with a reload button. `<SlugPageLoader>` stays hidden during a crash, so no skeleton sits behind the card. The boundary resets when the document changes ([#478](https://github.com/docs-plus/docs.plus/issues/478)).
- Fixes `pages/_error.tsx` status fallback (`res?.statusCode || (err ? err.statusCode : 404)`) so client render errors without an HTTP `statusCode` show `"Something went wrong"` instead of `"Server error"` / `404` ([#488](https://github.com/docs-plus/docs.plus/issues/488)).
- Preserves live custom slug renames across SSR prop re-renders (`useYdocAndProvider.ts`) and syncs `ownerProfile` and `storedGrantRole` on ownership adoption (`utils/openPadMetadata.ts`). Aligns the mobile Invite-only Share Publish primary footer CTA (`resolveShareFooterAction`) and unifies duplicate checks (`canRoleDuplicateDocument`).
- Fixes `?share=requests` arrival during auth hydration and signed-out sign-in handoff (`hooks/useShareQueryArrival.ts`), and preserves query and hash params on push navigation (`services/notifications/navigation.ts`). Adds slug-cache title fallback for workspace-less sharing notifications and batches live `message_agent_provenance` reads in 50-id `.in()` chunks (`MessageViaAiBadge.tsx`).
- Replaces `user_details != null` inference in `useChannelRealtime` with explicit `source: 'rpc' | 'realtime'` arrival tagging. Simplifies `ItemContent` memo dependencies and wraps `DesktopMessageBody` and `MobileMessageBody` in `React.memo`.
- Escapes backslashes before pipes in copied Markdown table cells (`copySectionSlice.ts`, CodeQL alert 77).
- Stops collapsed-caret Slash highlight and text color commands from retroactively recoloring earlier text on the line or the trigger space.
- Fixes `Mod+K` hyperlink picker `Search + Enter` invalid-URL errors, adds a CJK IME `isComposing` guard on `Enter`, and clears `showError` on Step-1 `Escape` via `commitHref('')`. Fixes `SuggestionRow` `React.memo` invalidation and separates `Documents` vs `Bookmarks` loading states in `HyperlinkSuggestions`.
- Stops a co-editor's edit or caret move from reopening a dismissed Slash menu, and `Shift+Enter` or `Mod+Enter` from picking a command.
- Stops **Edit link** from changing the link at the caret when the chosen link is gone. Stops **Apply** and **Remove link** from writing after the pad locks ([#948](https://github.com/docs-plus/docs.plus/issues/948)).
- Keeps the picked link row when late results arrive or the pointer rests over a typed address, and scrolls the list with the arrow keys.
- Shows **Try again** when Documents or Bookmarks fail to load in the link box, and no longer blames the URL for every refused **Apply**.
- Stops `Mod+K` at phone width from also running the browser shortcut.
- Puts media that you insert at a heading on its own line below (`addLineBelowHeading`). Before, the media split or replaced the heading.
- Keeps an opening link address in the link box when the pointer rests on a suggestion, including `tel:` and app links. A refused **Remove link** says so.
- Keeps `localhost` in the words that the link box reads from an address with a port (`linkGroups.ts`).
- Closes the link box on **Back** when a co-editor removed its link (`handleEditBack.ts`).
- Keeps cached matches in **Command jump** when the server title search answers with fewer rows (`CommandJumpPanel.tsx`) ([#1009](https://github.com/docs-plus/docs.plus/issues/1009)).
- Leaves Escape and the arrow keys to an input method while it composes text in the link box.
- Raises the phone keyboard for **Find in document** from **Command jump** ([`4a92a7db1`](https://github.com/docs-plus/docs.plus/commit/4a92a7db1)).
- Reports a failed **Copy as rich text**, and no longer selects the whole document as a fallback.
- Shows the success or error message, and rolls the list back on an error, when a restore or a delete empties the Trash. Before, the Trash view closed first and both were lost (`services/documentOperations/`).
- Fixes `DocumentTitleMenu` Favorite and Follow cache misses against legacy `owned`/`shared` query keys and removes per-keystroke cache scans in `useOpenPadMembership`. Guards `documentFollow.toggle()` against concurrent mutations, fixes a 350 ms stale-search flash on query clear in `CommandJumpPanel`, and guards `useOwnerDocuments` and bookmark queries via `useOptionalQueryClient`.
- Keeps phone sheets above the keyboard, lets them scroll in landscape, and returns to typing after their close button (`BottomSheet.tsx`, `SheetLayout.tsx`).
- Stops **Version history** from opening again on a phone after it is closed (`historyShareUrl.ts`).
- Fixes the phone link sheet focus and **Apply** button, the color step of the Slash menu, and the scroll of the TOC drawer.
- Keeps the typed line above the phone keyboard, with one keyboard height for each screen width (`virtualKeyboardMetrics.ts`).
- Lets `Mod+K` open the link box from an empty chat composer.
- Corrects the key hints of **Bullet list**, **Numbered list** and the quote button in the chat toolbar (`formatToolbarLayout.tsx`). The Comment shortcut `⌘+⌥+M` now works on a Mac (`EditorToolbar.tsx`) ([#612](https://github.com/docs-plus/docs.plus/issues/612)).
- Fixes submenu arrow keys and `Escape` focus (`ui/ContextMenu.tsx`), and keeps tall dropdown menus on the screen (`ui/DropdownMenu.tsx`).
- Lets **Details** take keyboard focus the first time it opens (`PanelSurfaceSkeleton.tsx`).
- Stops **Edit link** and **Remove link** from changing another link with the same address (`@docs.plus/extension-hyperlink`) ([#948](https://github.com/docs-plus/docs.plus/issues/948), [#1007](https://github.com/docs-plus/docs.plus/issues/1007)).
- Lets `Backspace` and `Delete` remove the last letter of a link that shows an icon (`@docs.plus/extension-hyperlink`) ([#983](https://github.com/docs-plus/docs.plus/issues/983)).
- Hides the typed-address row in the link box until the address is complete.
- Opens the phone media sheet for an uploaded file, which had no media id (`uploadMediaFile.ts`).
- Waits up to `2,000 ms` for pending local Yjs updates via `beforeFetch` (`waitForProviderSync`) in `documentActions.ts` and `services/documentOperations/index.ts` before requesting export. Invokes `pickExportTarget` synchronously first so save pickers keep user activation and cancels skip waiting. Removes the stopgap `"Your last few seconds of typing may be missing."` note from `DocumentTitleMenu.tsx` and `DocumentActionsSheet.tsx` ([#967](https://github.com/docs-plus/docs.plus/issues/967)).

### Removed

- Removes the **Copy document** button from the desktop toolbar. The action is now **Copy as rich text** in the Title menu, the phone **Document actions** and **Command jump** ([#621](https://github.com/docs-plus/docs.plus/issues/621)).
- Removes **Import & export** from **Details**. **Make a copy** (**Duplicate** in that panel before), **Download**, **Replace with a file…**, and **Print** stay in the Title menu and phone **Document actions**. **Make a copy** there now opens the copy in a new tab. Before, you opened it from the message.

### Security

- Enforces `encodeURIComponent(documentId)` on document restore and permanent-delete routes and passes `'noopener'` on every new-tab document open (`services/documentOperations/`).

### Documentation

- Documents the Version History compare rule (`editable: false` read-only history editor using `ChangeSet` from `@tiptap/pm/changeset` via `packages/doc-diff`) in `apps/webapp/CLAUDE.md` ([#209](https://github.com/docs-plus/docs.plus/issues/209)).
- Updates `apps/webapp/CLAUDE.md`, `apps/webapp/src/components/TipTap/CLAUDE.md`, `extensions/CLAUDE.md`, `.cursor/docs/design-system.md`, and `CONTEXT.md` for Smart Slash, semantic prose colors, `InlineMarkExit`, Command jump, `Mod+K` suggestions, and `useOpenPadMembership`.

### Internal

- Deepens five client seams behind clean interfaces: `services/documentOperations/` (`DocumentOperationsPort`, zero-Supabase `cache.ts` and `exportFormats.ts`), `services/desktopReadingMode/` (Axis 2 modes + 2-owner `browserFullscreen` controller), `utils/shortcuts.ts` + zero-store `overlayRegistry.hasActiveModal()`, `services/padSurfaceOpener.ts` + `PadPopoverSurfaceHost.tsx`, and `TipTap/slash/slashMenuCore.ts` (8 files consolidated to 4). Deletes 14 obsolete shallow modules.
- Moves the Owner Trash lifecycles (`softDelete`, `restore`, `permanentDelete`, `bulkRestoreTrash`, `purgeTrash`) into `services/documentOperations/`. They patch the list at once, and roll back, resync and show a toast. Deletes `components/settings/hooks/useDeleteDocument.ts`. Callbacks no longer drop on unmount when the Trash count reaches `0`.
- Registers the desktop selection comment dock (`selectionChatPlugin.ts`) on `overlayRegistry` (`layer: 'passive', dismissOnLayoutSwitch: true`), with a 2-step Escape in Full Read. `overlayRegistry.dismissLayer('passive')` replaces `hideSelectionCommentDock` and the raw DOM removals in `padOverlays.ts` and `desktopPadGeometry`.
- Adds `services/restApi.ts`, one JSON transport with the `token` header and no React (`restApiRequest`, `createRestApiClient`, `documentRestPath`, `getRestApiToken`, `RestApiError`).
- Moves `documentOperations/transport.ts`, `useDocumentPeople.ts`, `useUpdateDocMetadata.ts`, `useTouchDocumentOpened.ts`, `useOwnerDocuments.ts`, `useTrashedDocuments.ts` and `getDocumentTitles.ts` onto it. The ADR-0005 Bearer `inviteApi.ts`, binary exports and multipart uploads stay separate.
- Switches `src/types/supabase.ts` to re-export `@docs.plus/supabase_back/types` and parameterizes all three Supabase client factories (`utils/supabase/{component,server-props,api}.ts`) with `<Database>`. Replaces casts across `src/api/**` and hooks with `.overrideTypes` and narrowed responses. Extracts `InviteCards.tsx`, and routes `useDocumentSharing.ts` through `documentRestPath`. Deletes the `utils/appTrust.ts` and `utils/displayClientName.ts` shims.
- Adds zero-import `@utils/fuzzySearch` (Unicode code-point and case-expansion safe ranked matcher with `rankFuzzyItems`), `@utils/sessionRecents`, `components/ui/HighlightedText.tsx`, and `hooks/useOptionalQueryClient.ts`. Adopts them across Command jump, `Mod+K` hyperlink suggestions, and Slash recents.
- Decomposes `TipTap/slash/` into six acyclic modules (`types`, `context`, `catalog`, `ranking`, `execute`, `session`) behind the `slashMenuCore.ts` facade with pre-indexed ranking and removes factory-scope `evalCache` from `slash-menu.ts`. Adopts `@docs.plus/doc-diff/{semanticColors,inlineMarkdownTags}`, extracts `boundedInlineMarks.ts` and `extensions/shared/is-inside-code-block.ts`, and confines the `marked` cast inside `createSafeMarked.ts`.
- Decomposes `commandJump/` into `types.ts`, `buildHeadingRows.ts`, `buildDesktopPadRows.ts`, `buildPlaceRows.ts`, `buildCommandJumpSections.ts`, `commandJumpSearch.ts`, `CommandJumpResults.tsx`, and `CommandJumpPanel.tsx`. Routes pad Bookmarks through `padSurfaceOpener('bookmarks')` and TOC rail toggling through `desktopPadGeometryActions.toggleTocRail()`.
- Deepens `TipTap/hyperlinkPopovers`: switches heading lookup to `transactionRequiresTocRebuild` and cached `outlineOf(doc)`, and resolves the picked row by item key via `resolveHighlightIndex`. Drops internal hook mocks in `HyperlinkEditor.test.tsx` and deletes `useLinkSuggestionState.ts`, `collectHeadings.ts`, and `collectHeadings.test.ts`.
- Removes unused exports, branches that could not run and duplicate tests from the Slash menu, the link box, **Command jump** and the list guards.
- Describes each desktop toolbar command once (`toolbarRows.ts`) for the bar and More. Shares marks, block styles, Insert blocks, and table actions with the phone sheets or the Slash menu.
- Adds `useDocumentActions`, the `documentActions`, `insert`, and `commandJump` sheets, and `closeSheetThen`. Deletes `ImportExportSection.tsx` and the inline export feedback mode. Keeps `HeadingSelection.tsx` for the phone heading stepper.
- Adds `hooks/useOpenPadMembership.ts` with `Set<string>` concurrent favorite tracking, centralizes `MERGED_DOCUMENTS_SORT` and `findFavoriteInPages` in `documentsQueryKey.ts`, extracts `canFavoriteDocument` in `documentAccessPolicy.ts`, and removes unused `readCachedDocumentFollow`.
- Raises the `/[...slugs]` cap in `apps/webapp/scripts/bundle-budget.json` from `1,339,233 B` to `1,360,000 B` after CI measured `1,347,202 B` ([`c012a2b71`](https://github.com/docs-plus/docs.plus/commit/c012a2b71)).
- Repairs three stale or flaky test specs ([#956](https://github.com/docs-plus/docs.plus/issues/956)).
- Updates developer tools: `@cypress/code-coverage` `4.1.4`, `@types/react` `19.3.4` and `postcss` `8.5.35`.

## [2.4.0] — 2026-12-11

### Highlights

- **Lighter Home page, lazy `/demo` media, offline SW, and clean Safari printing.** On our live site, Home wire JS fell **38 %** (`965,119 B` to `597,211 B`), `/demo` pictures shrank **63 %** (`10,248,865 B` to `3,724,692 B`), pictures loaded before scroll fell **89 %** (`28 of 28` to `3 of 35`), third-party embeds before scroll fell from `5 of 5` to `0 of 5` (**none**), Safari print placeholders fell from `34 of 35` to `0 of 35` (**none**), and `sw.js` activates cleanly with `0` precache warnings ([#571](https://github.com/docs-plus/docs.plus/issues/571), [#733](https://github.com/docs-plus/docs.plus/issues/733), [#734](https://github.com/docs-plus/docs.plus/issues/734)).
- **Four-tier document sharing & AI access UI.** Adds `SharePopover`, mobile `ShareSheet`, role-scoped `/invite#` redemption, direct email invites, **Shared with me**, `ViaAiBadge` (`via AI`), and owner-set **Connected AI apps** controls ([#620](https://github.com/docs-plus/docs.plus/issues/620), [#824](https://github.com/docs-plus/docs.plus/issues/824)–[#833](https://github.com/docs-plus/docs.plus/issues/833)).
- **Desktop chatroom layouts, floating chats, 3D heading folds, and Section History.** Adds **Bottom Dock**, **Right Dock**, **Full Chat Mode**, and **Floating Chat Cards** with zero-remount switching, 60 fps 3D paper-pleat folds, and persistent `#history?section=<tocId>` **Section history** ([#869](https://github.com/docs-plus/docs.plus/issues/869)–[#875](https://github.com/docs-plus/docs.plus/issues/875), [#904](https://github.com/docs-plus/docs.plus/issues/904)–[#935](https://github.com/docs-plus/docs.plus/issues/935)).
- **Unified notifications, Home bell, and History Compare.** Adds zero-WebSocket Home bell, unified `NotificationPanel`, passive TOC change bars, `#history?compare=since` stepper, and **Follow updates** ([#861](https://github.com/docs-plus/docs.plus/issues/861)–[#865](https://github.com/docs-plus/docs.plus/issues/865)).

### Added

- Adds a compact zero-WebSocket Home notification bell (`HomePage`) and account-wide PWA `navigator.setAppBadge` counts. Adds calm split badges (`NotificationBellBadge`: direct count vs passive dot) and Home document unread dots. Unifies desktop and mobile into one `NotificationPanel` with `This doc | All docs`, an unread filter, and **Mark as unread** ([#862](https://github.com/docs-plus/docs.plus/issues/862)).
- Adds `AppLiveAnnouncer` plus WAI-ARIA roles, accessible labels, and keyboard navigation across the notification bell, panel, and settings tabs ([#862](https://github.com/docs-plus/docs.plus/issues/862)).
- Adds `#history?compare=since` deep-link support, `HistoryCompareStepper`, shared `HistoryCompareBanner`, and a virtualized mobile `HistoryCompareSheet` ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Adds `History at a Section` (**Show changes** in desktop `TocContextMenu`, section-scoped compare decorations, and screen-reader Added/Removed labels). Adds passive 3 px left `success` TOC change bars with one delegated `TocDesktop` hover tooltip and `TocSectionPreview` cue (`useSectionChanges`), plus the nameless heading-chat `SectionChangeLine` above the feed ([#865](https://github.com/docs-plus/docs.plus/issues/865)).
- Adds a quiet **Follow updates** visitor row (`?follow=1`) in `DocumentAccessWell`, a first-sign-in email notice in `SignInForm` and `GoogleOneTapAuth`, one-time IANA timezone capture in `useProfileSync`, and email disclosures in `privacy.tsx` and `terms.tsx` ([#863](https://github.com/docs-plus/docs.plus/issues/863)).
- Adds interactive-only push permission outcome reporting (`POST /api/metrics/push-outcome`) inside `pushDevice.subscribe()` ([#866](https://github.com/docs-plus/docs.plus/issues/866)).
- Adds a monochrome Android notification badge (`public/icons/badge-monochrome-72x72.png`) and **Re-enable email** (`reenableEmailNotifications`) in `NotificationsSection` for bounced accounts ([#857](https://github.com/docs-plus/docs.plus/issues/857), [#861](https://github.com/docs-plus/docs.plus/issues/861)).
- Adds four desktop chatroom layouts (**Closed**, **Bottom Dock**, **Right Dock**, and **Full Chat Mode**) on a zero-remount `.workspaceStage` shell. Adds pure `resolveDesktopPadGeometry.ts` clamps (`1280px` soft TOC trim, `1024px` tight-band auto Tick rail with manual Reopen override, `<872px` Bottom fallback). Adds a two-button `LayoutSwitcher` (`Flip Dock` and `Full` / `Back to doc`) ([#869](https://github.com/docs-plus/docs.plus/issues/869), [#870](https://github.com/docs-plus/docs.plus/issues/870), [#872](https://github.com/docs-plus/docs.plus/issues/872)).
- Adds Full Chat Mode `max-w-[52rem]` framing, `FullChatSessionExpiredBanner`, toolbar **Bookmarks**, and `revealDocumentFromFullChat` bridges. Adds on-demand **Peek section** (`PeekSectionButton`) and read-only live section-editing presence (`SectionEditorsBadge`). Turns `TocDesktop` into a channel sidebar with a **Document chat** header, whole-row selection, 4-tier AA salience, and folded unread dots. Adds **Next unread (N)** and a channel context menu with **Mark as read** (`markChannelAsRead.ts`) ([#872](https://github.com/docs-plus/docs.plus/issues/872), [#873](https://github.com/docs-plus/docs.plus/issues/873), [#874](https://github.com/docs-plus/docs.plus/issues/874), [#875](https://github.com/docs-plus/docs.plus/issues/875)).
- Adds grounded empty channel cards with section excerpts (`MessagesEmptyState`) and channel-scoped desktop composer placeholders. Adds `CommandJump` **Channels** and layout actions plus composer `⌘K` pad-heading links (`useHyperlinkSuggestions`). Adds Escape Layer 6, safe desktop chat shortcuts (`⌘/Ctrl+Shift+.`, `⌘/Ctrl+Shift+Enter`, `Alt/⌥(+Shift)+↑/↓`), and `DesktopLayoutAnnouncer` ([#873](https://github.com/docs-plus/docs.plus/issues/873), [#874](https://github.com/docs-plus/docs.plus/issues/874)).
- Adds `SharePopover`, mobile `ShareSheet`, confirm-gated **Invite only** and **Make public** dialogs, People/Editors/Visitors views (`DocumentPeopleSection`), email and role-scoped invite-link management, `/invite` fragment redemption (`InvitePageContent`), **Shared with me** list scope and `CommandJump` group, **Leave document**, and per-document **Connected AI apps** controls ([#620](https://github.com/docs-plus/docs.plus/issues/620), [#824](https://github.com/docs-plus/docs.plus/issues/824), [#826](https://github.com/docs-plus/docs.plus/issues/826), [#828](https://github.com/docs-plus/docs.plus/issues/828), [#829](https://github.com/docs-plus/docs.plus/issues/829), [#831](https://github.com/docs-plus/docs.plus/issues/831), [#833](https://github.com/docs-plus/docs.plus/issues/833)).
- Adds `ViaAiBadge` (`via AI`) on MCP chat messages, `FloatingNode` nesting with non-dismissible modals, `WebVitalsReporter`, and the `check:bundle` first-load JS budget gate (`scripts/check-bundle-budget.ts`) ([#731](https://github.com/docs-plus/docs.plus/issues/731), [#733](https://github.com/docs-plus/docs.plus/issues/733), [#826](https://github.com/docs-plus/docs.plus/issues/826)).

### Changed

- The app now says TOC, not "outline", for the heading list. An empty TOC reads "Add headings to
  build a TOC.", and the install screenshot label reads "Find any section from the TOC".
- The Replace with a file card shows the caps that apply to you, and checks the file before upload.
  The owner may send a Word file of up to 40 MB; everyone else 10 MB. Sharing a file into the
  installed app uses the owner caps ([#722](https://github.com/docs-plus/docs.plus/issues/722)).
- In the pad, bold, italic, strike, highlight and links can sit on inline code. Inline code still
  turns an old `code` span into inline code ([#721](https://github.com/docs-plus/docs.plus/issues/721)).
- Replaces `stores/notification.ts`, `readDedupe.ts`, `hooks/useNotificationCount.ts`, and `NOTIFICATION_STATE_CHANGED` PubSub with four deep modules: `privateTopicHub`, `notificationClient` (backed by `services/notifications/{keys,cache,realtime}.ts` and `utils/crossTabSync.ts`), `pushDevice` (`services/pushDevice.ts` + pure `utils/push-notifications.ts`), and `resetPadChatState` ([#861](https://github.com/docs-plus/docs.plus/issues/861)).
- Switches History Compare and block authorship to shared `@docs.plus/doc-diff` with a bounded 16 MB `historyDecodeCache` ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Loads `BottomSheet` bodies lazily through `next/dynamic` with `ChunkLoadFallback`. Raises `<Toaster>` `zIndex` to `110` above `ChatMediaGallery` and batches cross-document title lookups through `GET /api/documents/titles` ([#861](https://github.com/docs-plus/docs.plus/issues/861), [#862](https://github.com/docs-plus/docs.plus/issues/862)).
- Refreshes `public/email/bell.png` for the pad-frame digest header. Marks `/unsubscribe`, `/api/email/unsubscribe`, and `/receive` as Workbox `NetworkOnly` and strips `notification_id` from Workbox cache keys ([#860](https://github.com/docs-plus/docs.plus/issues/860), [#861](https://github.com/docs-plus/docs.plus/issues/861)).
- Upgrades `ResizeHandle`, `useTocResize`, and `useResizeContainer` to Pointer Events with `var(--border)` dividers, coarse touch hit zones, direct-DOM Right Dock dragging, and keyboard slider resizing (`Arrow`, `Shift+Arrow`, `Home`, `End`). Updates `--menu-active-fg` in `_daisyui.scss` to `var(--primary-ink)` for WCAG AA contrast across all seven themes ([#869](https://github.com/docs-plus/docs.plus/issues/869), [#870](https://github.com/docs-plus/docs.plus/issues/870), [#873](https://github.com/docs-plus/docs.plus/issues/873), [#875](https://github.com/docs-plus/docs.plus/issues/875)).
- Cuts Home (`/`) first-load JS (`562,725 B <= 584,156 B` budget) by keeping Home/Settings access modules free of TipTap, Yjs, `headingChat`, and `padUrl` (`utils/documentAccessPolicy.ts`, `utils/documentAccessLifecycle.ts`, `hooks/useDocumentPeople.ts`), preloads `DocumentPage` at client module scope in `pages/[...slugs].tsx`, lazy-loads desktop and mobile History views from `DesktopLayout` and `MobileLayout` (`-78,832 B`, `1,351,188 B` to `1,272,356 B`; CI `check:bundle` `/[...slugs]` `1,273,098 B <= 1,339,233 B`), compresses demo PNGs, and defers preview clone loads ([#571](https://github.com/docs-plus/docs.plus/issues/571), [#733](https://github.com/docs-plus/docs.plus/issues/733), [#734](https://github.com/docs-plus/docs.plus/issues/734)).
- Refreshed minor and patch webapp dependencies including `dompurify@3.5.1` (adding a `DocumentFragment` fallback in `sanitizeDiagramSvg` for its nullable fragment return type) while keeping `next@15.5.29`, `@sentry/nextjs`, and patched `@tiptap/*@3.33.1` pinned.
- Deepens Share, `/invite`, and document-list seams: structures `useShareSurfaceState.ts` into `document`, `people`, `access`, and `inviteLink` slices shared across `SharePopover` and `ShareSheet` via `ShareOverviewSections.tsx` and `ShareRadioGroup.tsx`; unifies `SignInForm.tsx` and `isEmbeddedWebView` (`authLanding.ts`); centralizes row projections in `documentRowState.ts` (`projectDocumentRow`); and switches avatar checks to shared `@docs.plus/pad-url` with `service-worker.js` parity assertions ([#640](https://github.com/docs-plus/docs.plus/issues/640), [#827](https://github.com/docs-plus/docs.plus/issues/827), [#828](https://github.com/docs-plus/docs.plus/issues/828)).
- Consolidates TOC and desktop chatroom shells: shares TOC surface state via `TocSurfaceContext` and hover timing via `usePassiveHoverOverlay` (aligning the Full Chat TOC header to `48 px` and adding configurable `buildSectionPreview` block caps); streamlines `ChatroomToolbar` into `HeaderStatusMeta`, `MoreActionsMenu`, `useRovingToolbar`, and `solveSmartBreadcrumb` (retiring `BookmarksButton`, `CloseButton`, `MediaFilterToggle`, `ParticipantsList`, `PeekSectionButton`, and `SectionEditorsBadge`); caps Full Chat prose width at `78ch`; preserves `@media print` visibility when `#padPane` is hidden; syncs `MessagesEmptyState` excerpts live; and ignores stale composer memory without an editor instance on Escape.
- Consolidates the 12 sharing and invite offline-guarded mutations into `useShareMutation`, decouples `DocumentAccessWell` from `shareConfig.ts` via `formatGeneralAccessLabel`, flattens `InvitePageContent.tsx` into pure state cards, and unifies caller identity reads on `selectCallerUserId`.
- Redesigns the desktop message hover action bar (`MessageHoverMenu`, `HoverMenuActions`, pure `messageActions`): replaces daisyUI `.join`/`.join-item` with a padded L1 `38 px` toolbar (`p-1 gap-0.5`, `28×28 px` `rounded-field` ghost buttons, `16 px` `stroke-[1.75]` button-inherited icons, `placement="top"` tooltips, clamped `useRovingToolbar`, and flush `⋮` dropdown `offset={{ mainAxis: 10, crossAxis: 5 }}` with active primary tint); dynamically promotes contextual actions by owner, recency (`<= 15 min` **Edit**, `>= 24 h` archive **Copy link**), content (**Download**, Full Chat **View in doc**, substantive **Copy to doc**, active **Bookmark**), permissions (direct read-only actions with no empty `⋮`), and container width tier while cleanly partitioning promoted actions out of `⋮` (semantic group dividers in `MessageActionMenuList`; right-click stays complete) ([#917](https://github.com/docs-plus/docs.plus/issues/917)).
- Unifies desktop chat composer padding (`w-full px-3 pb-3 group-data-[chat-layout=full]/chat:px-6 group-data-[chat-layout=full]/chat:pb-4`) once in `ChannelComposer` across `ComposerDesktopLayout`, `ChatroomComposerSkeleton`, `ChannelComposerSurface`, and `ComposerBar`, replacing percentage `w-[98%]` sizing so the composer, skeleton, Join, and info banners align with message rows and headers across Right Dock, Bottom Dock, Floating Chat Cards, and Full Chat ([#919](https://github.com/docs-plus/docs.plus/issues/919)).
- Removes left border-radius (`rounded-r-field rounded-l-none`) on all left-bordered message indicators (`ReferenceJumpButton` Reply and Document comment cards, desktop `MessageCardContext` rows) and allows the Full Chat sticky **Document chat** `TocHeader` (`min-height: 3rem`, `52 px` coarse) to wrap long document titles cleanly without truncation ([#917](https://github.com/docs-plus/docs.plus/issues/917), [#921](https://github.com/docs-plus/docs.plus/issues/921)).
- Upgrades `FloatingChatsHub`, `FloatingShadedBar`, and `FloatingChatCard` headers to the house type scale (removing all `10–11 px` micro-text): widens the Chats Hub popover to `340 px`, replaces its raw `<input>` with the house `TextInput ghost size="sm"` + `Icons.search` + clear button and full combobox keyboard navigation (`ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`), renders `text-sm` (`14 px`) rows with 2-line title wrapping, separate `"Document chat"` subtitle, live unread and `Open`/`Collapsed` status pills, `size="sm"` `text-meta` footer actions (`dangerGhostClassName` on **Close all**), and an active primary state with `rotate-45` on the bottom-right `+` launcher ([#918](https://github.com/docs-plus/docs.plus/issues/918)).
- Reclaims full row width in the desktop TOC (`TocRow`, `TocRowTrail`, `tocDom`, `_tableOfContents.scss`, `TableOfContentsLoader`): removes the trailing grid column on desktop, standardizes changed-section accents on `info` (`--color-info` / `bg-info` / `--info-ink`), and unifies all trailing items (red `UnreadBadge` / chat trigger, presence `AvatarStack`, and Full Chat status) inside one vertically centered `.toc__trail-overlay` over a 22 px `--toc-row-bg` linear-gradient fade (`--pinned` when unread/presence/status is active, with `.toc__chat-trigger--hover` expanding beside `AvatarStack` on hover/context-menu/focus, 120 ms enter / 0 ms instant hide, never forced on idle `.menu-active` or `.menu-focus`, hidden during drag; mobile `TocModal` keeps its `44×44 px` in-flow trigger) ([#921](https://github.com/docs-plus/docs.plus/issues/921)).
- Polishes the desktop pad header, toolbar, and chatroom surfaces: introduces zero-prop `ShareSplitButton` and unified `DocumentAccessIndicator` in `PadTitle` (explicit `rounded-l-field`/`rounded-r-field` immune to `FloatingPortal` corner clipping, inset `bg-primary-content/25` divider, rotating chevron, `gap-3` header, `Sign in` `size="sm"`, lockstep `SlugPageLoader`), removes the redundant `toolbar-open-floating-chat` button from `EditorToolbar`, isolates `FormattingControls` from cold toolbar utilities, routes heading chat triggers (`headingChat.openFromTrigger`) to the default/saved dock (`bottom` or saved `right`, using Floating only on `Shift+Click` or while a floating tray is open, with `persistDock` in `headingChat.ts` / `FloatingChatCard.tsx`), simplifies `MessagesEmptyState` to house `<EmptyState icon={Icons.chatroom} title="No messages yet." />`, updates `ChatroomToolbar` (`Breadcrumb` with `14 px` `Icons.chevronRight` separators and `font-semibold` active leaf while keeping `solveSmartBreadcrumb` folding, native Lucide bell trio `LuBellRing`/`LuBell`/`LuBellOff` and `/35`-ink loading bell in `NotificationToggle`, `Icons.floatingWindow` `LuPictureInPicture2` in `MoreActionsMenu`, and removing Bookmarks from `MoreActionsMenu`), and upgrades chatroom loading skeletons and channel-switch motion (`animateEntry` initial-open-only `doc-content-in` cleared on `onAnimationEnd`, `120 ms step-end` skeleton gate in `MessageFeed`, 7-group bottom-anchored top-faded `ChatroomFeedSkeleton` at `max-w-[42rem]`, and muted-icon `ChatroomComposerSkeleton`) ([#918](https://github.com/docs-plus/docs.plus/issues/918), [#919](https://github.com/docs-plus/docs.plus/issues/919), [#922](https://github.com/docs-plus/docs.plus/issues/922), [#923](https://github.com/docs-plus/docs.plus/issues/923)).
- Anchors the desktop TOC drag handle (`.toc-drag-handle`) middle-left on `.toc__row` (`left: -10px; top: 50%` in `_tocDrag.scss`, removing the extra wrapper in `TocItemBody.tsx`). This mirrors `.toc__trail-overlay` on the middle right while keeping `.toc__fold-btn` aligned with line 1 on wrapped headings ([#926](https://github.com/docs-plus/docs.plus/issues/926)).
- Replaces desktop `ChatroomToolbar` `Breadcrumb` binary fold-before-trim logic with a trim-before-fold shifted water-filling solver (`solveSmartBreadcrumb.ts`) and cached computed-font Canvas measurement. Shows full labels when space allows, trims down to `80 px` ancestor and `144 px` leaf floors, and folds left-to-right only when needed. Never folds a lone short root that saves under `16 px`. Upgrades crumbs to `h-7 px-1.5` (`pointer-coarse:h-9`) `rounded-field` pills with `aria-current="page"` on the leaf `<button>`, truncation-only ancestor tooltips, `<bdi>` wrappers, and RTL-flipping chevrons. Adds modifier-click handling on ancestor links, focus rescue on `···` unmount, capped-indent `line-clamp-2` overflow rows, and a synced `ChatroomBreadcrumbSkeleton` ([#928](https://github.com/docs-plus/docs.plus/issues/928)).
- Rebuilds heading fold crinkles under `TipTap/extensions/heading-fold/` (`fold-metrics.ts`, `fold-widget.ts`, `fold-keyboard.ts`, `fold-content-snapshot.ts`, `paper-fold-animator.ts`, `types.ts`) and `_heading-fold.scss` / `_heading-fold-compositor.scss`. Runs a zero-read `requestAnimationFrame` 3D wave-accordion driver (`bounded` mode) with move-on-last-use facet slicing (`2,400`-element cap) and zero resting clone DOM. Couples margins monotonically to collapse fraction, and falls back to zero-layout `compositor` mode on tiny sections or documents over `400` trailing blocks ([#913](https://github.com/docs-plus/docs.plus/issues/913)).
- Adds fixed-facet-length 3D hover and `:focus-visible` peek (`createPaperHoverController`: `64° → 55°`, `59.5°` `:active` press, `40 ms` hover-intent delay) with zero-recoil unfold launch and back/front shade continuity. Moves crinkle optics to local `light-dark()` and `oklab` tokens across all seven themes. Paints flat `--pad-well` V-notch cutouts, insets facet shades by `1 px` (`--crinkle-shade-inset`) to keep paper edges unbroken, and unifies `mix-blend-mode: multiply` on `--back` shades ([#913](https://github.com/docs-plus/docs.plus/issues/913), [#915](https://github.com/docs-plus/docs.plus/issues/915), [#916](https://github.com/docs-plus/docs.plus/issues/916)).
- Decouples `sectionScope` from Compare and persists it in `#history?section=<tocId>` (`historyStore.ts`, `historyShareUrl.ts`), scoping `pendingReturnToc` and `returnToHeadingChat` by document ID. Disables `PadUniqueID` writes, `TitleDocument` H1 coercion, and `HeadingFold` stale pruning in the read-only History editor. `historyDecodeCache` serves cached `history.watch` snapshots before requesting the server. Adds `historySectionFocusPluginKey` boundary rules (`side: -10` / `10`) and heading rails (`_history-diff.scss`) with zero outside-prose opacity dimming, and temporarily crinkle-folds unrelated sections (`persist: false`, patching only child sub-headings on toggle and restoring saved folds with instant scroll anchoring on **Show whole document**). `historySectionScroll.ts` waits 2 rAFs before scrolling `.editorWrapper`, settles lazy media with a bounded `ResizeObserver`, and reveals folded sections on Compare stepping. Collapses `HistoryCompareBanner` to one line across all three section patterns and auto-expands sub-heading-only diffs. Adds desktop **Copy section** (`copySectionSlice.ts`) and relabels section-scoped Restore to **Restore entire document** with a `--warning-ink` confirm notice ([#930](https://github.com/docs-plus/docs.plus/issues/930), [#931](https://github.com/docs-plus/docs.plus/issues/931), [#932](https://github.com/docs-plus/docs.plus/issues/932)).
- Wires `history.section` (`mode: 'section-timeline'`) in parallel with `history.list`, adding `HistorySectionScopeBar` (`This section` | `All versions`) inside underline-tabbed `HistorySidebar` and mobile history drawers. Runs 3-tier smart auto-compare (`since-changed`, `last-section-edit`, `none` plus descendant `changedTocIds` checks) while keeping explicit `#history?...&version=<n>` links untouched. Resolves off-page version metadata across `list` and `timelineEntries` (`useGetVersionInfo`) and keeps true head `Latest` badges in `groupSessionsByDay`. Paints quiet `bg-info` section-edit dots in `All versions` and mounts `SectionCoverageFooter` for partial tracking. Renames desktop `TocContextMenu` **Show changes** to **Section history** for signed-in users and visitors (`!isWorkspaceRoot`) and updates the TOC hover tooltip. Upgrades `TocSectionPreview` `"Section edited · View changes"` into a keyboard-clickable button inside `FloatingPortal preserveTabOrder={false}` ([#929](https://github.com/docs-plus/docs.plus/issues/929), [#934](https://github.com/docs-plus/docs.plus/issues/934), [#935](https://github.com/docs-plus/docs.plus/issues/935)).
- Groups desktop `TocContextMenu` actions semantically (**Interact** → **Reference** → **Danger**) in both Dock/Closed and Full Chat Mode, always isolating **Delete section** behind `ContextMenuDivider` and separating non-danger groups only when both adjacent clusters hold at least 2 items. Updates **Chat room** to live **Open chat** / **Close chat** (syncing the idle `TocRowTrail` tooltip), shortens **Fold section** / **Unfold section** to **Fold** / **Unfold** with `Icons.collapseSection` / `Icons.expandSection`, switches **Focus section** to `Icons.focusSection` and disables it on empty headings, switches Full Chat **View in document** to `Icons.fileText`, adds a trailing `bg-info` dot and screen-reader suffix on changed **Section history** rows, and updates `ContextMenuRow` danger ink to `text-[var(--error-ink)]` and `ContextMenuDivider` to `h-[var(--border,1px)]` for WCAG AA hover contrast across all seven themes.

### Fixed

- Chat `HTMLBody` strips `.hyperlink-icon` spans from the copied `text/html` clipboard fragment
  while preserving wrapping `<a>` elements on single-link selections and leaving plain text and
  visible DOM unchanged (`stripLinkIconsOnCopy`)
  ([#697](https://github.com/docs-plus/docs.plus/issues/697)).
- Phone link Edit/Remove and desktop link Remove resolve the live anchor position via
  `resolveLiveLinkPos` and `removeHyperlinkAtPos` (with destroyed-editor and doc-bounds guards)
  instead of relying on stale sheet positions or the current editor selection
  ([#696](https://github.com/docs-plus/docs.plus/issues/696)).
- Tracked explicit collab `tokenState` in `collabSession.ts` so pre-connect `SIGNED_IN` cannot
  latch `rescopePending`, hoisted `syncScope` to module scope in `useEditorEditableState.ts`,
  fixed `Select` listbox `onKeyDown` merging and `role="combobox"`, stopped `99+` unread badge
  reflow loops in `headingWidgetUnread.ts`, and guarded OAuth `decide()` against stale
  authorization IDs and unhandled rejections.
- Audited `71` webapp components and hooks for V8 render-closure retention of `editor`,
  `hocuspocusProvider`, and `sheetData`: moved `15` render reads to call-time
  `useStore.getState()` or isolated hooks (`DesktopLayout`, `BottomSheet`, `MobilePadTitle`,
  `TocModal`, `useResizeContainer`, `useHeadingScrollSpy`, history hooks, `useEnableEditor`,
  `AppendHeadingButton`, and chat message handlers) ([#785](https://github.com/docs-plus/docs.plus/issues/785)).
- Enforced `selectDocumentEditingLocked` / `isDocumentEditingLocked()` across `EditorToolbar`,
  `StyleSelect`, `ToolbarSelect`, `DropdownMenu`, `insertMediaOpenRequest`, `MediaInsertPanel`,
  `MediaInsertSheet`, `useMediaInsert`, `uploadMediaFile`, `useMediaPasteUpload`,
  `AppendHeadingButton`, `TocDesktop`, `TocMobile`, chat **Copy to doc**
  (`useMessageActionMenuItems` and `useCopyMessageToDocHandler`), `EditFAB`, `useCaretPosition`,
  and `useResizeContainer` `abortDrag`. Added `selectCanComment` / `canCommentInDocument()` and
  DOM-selection focus checks (`hasActiveSelectionInView` + `selectionchange` cleanup) so all four
  pad comment triggers stay enabled on read-only documents and block during `providerStatus === 'error'`
  ([#825](https://github.com/docs-plus/docs.plus/issues/825)).
- Preserves target `#hash` fragments across sign-in via `next_hash`. Deep links such as `#notifications`, `#settings?tab=notifications`, and `#history?compare=since` survive OAuth and magic-link redirects ([#861](https://github.com/docs-plus/docs.plus/issues/861)).
- Handles coalesced `BULK_READ` notification broadcasts cleanly. Closes Service Worker, `Permissions`, timer, and Supabase Realtime `removeChannel()` leaks on unmount and sign-out ([#858](https://github.com/docs-plus/docs.plus/issues/858), [#861](https://github.com/docs-plus/docs.plus/issues/861)).
- Fixes History Compare (`compareDecorations.ts`, `stores/history.ts`, `useArmPendingHistoryCompare.ts`) on media, embed, Mermaid diagram, and custom extension edits: replaced media sources show an added outline plus a removed chip, same-source resizes stay attr-only, legacy PascalCase media normalizes cleanly, silent `hardBreak` nodes are skipped, removed labels omit raw UUIDs and generic player paths, `normalizeSteps` avoids mutating inputs, and unified `pendingCompare` state fixes StrictMode lookup hangs ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Fixes `stripNotificationIdPlugin` in `config/pwa/workbox-runtime-caching.js` so every statement terminates with a block (`}`) and `workbox-build` never emits invalid `sw.js` syntax when flattening Prettier semicolon-free callbacks (`workbox-runtime-caching.test.js`).
- Fixes cross-tab `BroadcastChannel` self-echo storms (`utils/crossTabSync.ts`), Realtime unknown-workspace sentinel and single-workspace `All docs` summary sync, `PUSH_SUBSCRIPTION_CHANGED` opt-out resurrection, `subscribePrivateTopic` teardown/resubscribe races, `SIGNED_OUT` chat/bookmark/section-change state cleanup, `SignInForm` resend countdown jitter, `useNotificationContextResolver` stale heading maps, and `TocDelegatedTooltip` scroll dismissal ([#861](https://github.com/docs-plus/docs.plus/issues/861), [#862](https://github.com/docs-plus/docs.plus/issues/862), [#865](https://github.com/docs-plus/docs.plus/issues/865)).
- Hardens narrow `360px` Right Dock layouts (`DesktopMessageBody`, `feedAlbumLayout`, `FormattingToolbar`, `AttachmentStrip`, `VoiceRecordingBar`, `Breadcrumb` overflow trigger, `ParticipantsList`, `PadQrCode`) and adds `@media (hover: none)` fallbacks. Adds Virtuoso resize read-cursor gating (`chatLayoutTransitionGate.ts`), live `useHeadingBreadcrumbPath` sync, `dismissLayoutSensitiveOverlays.ts`, and non-closing docked TOC title clicks ([#870](https://github.com/docs-plus/docs.plus/issues/870), [#871](https://github.com/docs-plus/docs.plus/issues/871)).
- Fixes `PinnedMessagesBar` jump failures (`42501`) by normalizing `pinned_messages` keys to `message_id` (`bootstrapStore.ts`). Fixes Full Chat `TocContextMenu` **Mark as read** on `#402` heading channels (`resolveHeadingChannelId` and `ChatroomContext` unread banner sync), `240 px` TOC width persistence (`resolveDesktopPadGeometry.ts`, `useTocResize.tsx`), non-modal prompt `role="dialog"` interference with Escape Layer 6 and chat shortcuts (`blockingOverlay.ts`), `ShareModal` **Change** panel anchoring from Full Chat, single-frame same-channel bookmark and notification jumps (`openChatFromLink.ts`), folded-section unfolding and Bottom Dock clearance on **View in doc** and comment-anchor jumps (`arriveAtHeading.ts`, `scrollToCommentAnchor.ts`), Full Chat toolbar responsive overflow (`Breadcrumb`, `ParticipantsList`, `SectionEditorsBadge`, `LayoutSwitcher`), **Document chat** right-click and leaf-fold hiding in `TocDesktop` and `TocContextMenu`, desktop composer heading link previews (`previewHyperlink.ts`), History overlay dismissal, and keyboard focus continuity across `Alt+↑/↓` and Full Chat exits ([#872](https://github.com/docs-plus/docs.plus/issues/872), [#873](https://github.com/docs-plus/docs.plus/issues/873), [#874](https://github.com/docs-plus/docs.plus/issues/874), [#875](https://github.com/docs-plus/docs.plus/issues/875)).
- Deepens the desktop pad shell, chat, History, notifications, and Realtime modules (removing `pubsub-js` and 45 shallow modules): consolidates desktop geometry and direct-DOM sash drags in `services/desktopPadGeometry.ts` (eliminating 60 Hz TOC drag re-renders, unread selector fan-out, and `docsy:toc-width` narrow-viewport overwrites), centralizes O(1) overlay and shortcut arbitration in `services/padOverlays.ts` (fixing `TocSectionPreview` shortcut blocking and desktop `FindBar` disarm in Full Chat), unifies Heading chat and layout transitions in `services/headingChat.ts` (fixing `TocContextMenu` `scrollTo` drop, cold `#402` link scroll, and same-channel `reopen` remounts), replaces three unread slices and full-pad badge scans with `services/channelUnread.ts`, O(1) `hoverChatPlugin` badge updates, and `privateTopicHub`-serialized `chatroom-read:*`, splits zero-Yjs `stores/historyStore.ts` + single-parse `providerStatelessRouter.ts` + single-pass 16 MB `historyDecodeCache.ts` from `#history`-only `historySession.ts`, and moves `AppProviders` inside `AppQueryClientRoot` with delta per-ID Pad title caching (`services/notifications/titleCache.ts`, fixing page-2 `'Untitled document'` flicker), declarative `NOTIFICATION_KIND_SPEC` (fixing `invitation` salience), signed-in pad push boot, and full `SIGNED_OUT` cache cleanup ([#875](https://github.com/docs-plus/docs.plus/issues/875)).
- Closes all `Can view` chat write bypasses (`composerMemory.ts`, `messageReactionWrite.ts`, `useComposerSubmit`, `useDeleteMessageHandler`), gates **Reply in thread** on `!editingLocked`, fixes `4410` WS retry/404/410 and `onAccessChangedAuthFailed`, fixes cold-cache **Copy invite link** (`staleTime: 0` fail-closed fetch), restores mobile `grant.expiresAt` and Back role retention, fixes `DocumentAboutSection` failed-patch rollback and `ImportExportSection` Invite only Duplicate, and fixes `CommandJump` partial-error masking plus lock and comment badges.
- Fixes desktop message hover-bar corner bleed on `⋮` hover/open (`FloatingPortal` breaking daisyUI `.join :last-child`), keeps the target `.msg_card` hover background, `3 px` left indicator, and compact-row timestamp active while the pointer moves onto the portaled hover bar (`data-menu-open="hover"`) or `⋮` dropdown (`data-menu-open="context"`), unwinds nested Escape (`⋮` before bar), suppresses hover/context menus on `pending`, `failed`, and deleted rows, resolves `Copy to doc` against `ChatroomContext.headingId` inside Floating Chat Cards, and hides **Reply in thread** on empty-text media messages ([#917](https://github.com/docs-plus/docs.plus/issues/917)).
- Blocks offline TOC drags (`#714`) and clears active drags on offline transitions, fixes `TipTap.tsx` caret bounds and trailing-slash `//storage/` avatar upload URLs, updates `cypress.config.ts:insertPadMeta` to write ADR-0003 lockstep `generalAccess`, and fixes `paste-title.cy.ts` test cleanup and heading-link coverage ([#684](https://github.com/docs-plus/docs.plus/issues/684), [#685](https://github.com/docs-plus/docs.plus/issues/685), [#714](https://github.com/docs-plus/docs.plus/issues/714)).
- Fixes cold-cache **Copy invite link** minting an edit link instead of reusing a lower-role link, cross-document callback corruption in `DocumentAboutSection` (keyed by document ID with mount guards), the `Switch account` sign-out race dropping `prompt=select_account` plus unmounted clipboard timers in `InvitePageContent`, and `runAccessRefresh` clearing `authorizedScope` while the live socket stays `readonly`.
- Adds `usePopoverLabel` in `components/ui/Popover.tsx` wired through `PanelPopoverHeader.tsx` so desktop `SharePopover` and sibling panel popovers expose `aria-labelledby` dialog names to screen readers ([#248](https://github.com/docs-plus/docs.plus/issues/248)).
- Fixes long-title collision against `ProviderSyncStatus` and `DocumentAccessIndicator` (`DocTitle` `min-w-0 flex-1`, `shrink-0 whitespace-nowrap` chips), wires controlled `onClick` + `aria-expanded` on `FloatingChatsHub`'s `+` button so clicking toggles the popover, updates `PeopleDetailsTab.insertMentionIntoComposer` to insert real Tiptap `{ type: 'mention', attrs: { id, label } }` nodes with surrounding spacing, and moves `<ResizeHandle data-resize-sash="chat" />` onto `ChatroomPanelLayout`'s outer `containerRef` (outside `@container/chat` and `doc-content-in`) with a straddling horizontal hit box (`top-[calc(var(--resize-sash-hit)/-2)]`, `after:bottom-1/2`) so `cursor: row-resize` / `col-resize` renders reliably on hover ([#918](https://github.com/docs-plus/docs.plus/issues/918), [#919](https://github.com/docs-plus/docs.plus/issues/919), [#922](https://github.com/docs-plus/docs.plus/issues/922), [#923](https://github.com/docs-plus/docs.plus/issues/923)).
- Fixes the Bottom Dock `Breadcrumb` shrink-wrap `ResizeObserver` feedback loop and wrong `effectiveChatWidth` fallback that collapsed wide paths to `··· › Leaf`. `<nav>` now fills its flex slot (`w-full flex-1 min-w-0`), measures synchronously in `useLayoutEffect` before paint, and resolves layout-aware fallback widths lazily. Removes `overflow-hidden` clipping on `ChatroomToolbar` and `Breadcrumb` so 4-sided `focus-visible:ring-2` rings stay intact. Moves `DropdownMenu` `maxWidth: '100%'` into `twMerge` as `max-w-full` so caller `max-w-*` bounds apply ([#928](https://github.com/docs-plus/docs.plus/issues/928)).
- Fixes nested folded sections hijacking parent pleats, collapsing Frame 0, and leaking stubs at rest (`fold-content-snapshot.ts`, `paper-fold-animator.ts`, `_heading-fold.scss`). Renders nested stubs as isolated 2D `clip-path` `.heading-fold-nested-stub` strips and scopes all crinkle JS and CSS selectors to direct children (`>`). Estimates visible height across folded descendants (`estimateVisibleSectionHeight`) and runs TOC toggles on hidden nested children synchronously (`instant: true`) ([#914](https://github.com/docs-plus/docs.plus/issues/914)).
- Fixes crinkle visual artifacts and settle glitches. Removes the `.heading-fold-stack::before` cavity shadow inside V-notches, deletes `.heading-fold-stack::after` horizontal bleed bars, and drops lateral side vignettes. Locks transitions for 2 `rAF`s (`data-fold-settled-lock="true"`) to stop settle jumps, and keeps `bounded` mode on mid-flight reversals of cold-upgraded unfolds ([#913](https://github.com/docs-plus/docs.plus/issues/913), [#915](https://github.com/docs-plus/docs.plus/issues/915), [#916](https://github.com/docs-plus/docs.plus/issues/916)).
- Fixes first crinkle unfold after browser reload skipping animation by moving keyed `Decoration.widget` registries to module-scoped `WeakMap<EditorView, ...>` tables that survive Tiptap `createView()` plugin reconfiguration (`fold-widget.ts`) ([#913](https://github.com/docs-plus/docs.plus/issues/913)).
- Fixes remote Yjs or local top-level block inserts showing inside folded sections by rebuilding decorations whenever `doc.content.childCount` changes (`heading-fold-plugin.ts`). Hardens intra-heading `Enter` and collapsed caret lifts (`fold-keyboard.ts`, `appendTransaction`) and pre-dispatch bottom-of-document scroll anchoring (`heading-fold.ts`). Fixes scrolled-above `display: none` height measurement (`fold-metrics.ts`), `<pre>`/`.tableWrapper` `scrollLeft`, border-box `realLastBottom`, and SVG `<svg id>` and inline `url(#...)` re-namespacing ([#916](https://github.com/docs-plus/docs.plus/issues/916)).
- Fixes Safari printing blank `"Loading image…"` placeholders on unscrolled pads (`utils/printDocument.ts`, `styles/_print.scss`, `DocumentHeader.tsx`, `useEditorKeyboardShortcuts.ts`): `Mod+P` and the Print button eagerly load all lazy pad images with a 4 s decode cap before `window.print()`, while `@media print` hides `.hm-loading-shell` and forces `.hm-media-slot` visible ([#734](https://github.com/docs-plus/docs.plus/issues/734)).
- Excludes `/\.map$/` from `next-pwa` `buildExcludes` in `next.config.js` so `sw.js` never precaches Sentry-deleted `.js.map` files or aborts cold service-worker activation with `bad-precaching-response` ([#571](https://github.com/docs-plus/docs.plus/issues/571), [#733](https://github.com/docs-plus/docs.plus/issues/733)).

### Security

- Strips `#dpi_` and `#dpe_` invite tokens from browser history (`history.state` + `router.isReady` shallow `router.replace`) and scrubs `dp[iet]_` tokens from Sentry payloads and breadcrumbs (`scrubSentryPayload`) ([#829](https://github.com/docs-plus/docs.plus/issues/829)).

### Removed

- Deletes retired binary-access, shim, and duplicated modules: `useLeaveDocument.ts`, `shareOpenRequest.ts` (moved to `popoverOpenRequest.tsx`), `PrivateIndicator.tsx`, `ReadOnlyIndicator.tsx`, `InviteSignInSection.tsx`, `inAppBrowser.ts`, `applyAccessStateless.ts`, `evictRemovedAccessDocument.ts`, `exitSealedDocument.ts`, `adoptOwner.ts`, `isDocumentOwner.ts`, and `isDocumentEditingLocked.ts`.
- Deletes `ChatroomToolbar/components/HeaderStatusMeta.tsx` (redundant with `ChannelDetailsPanel` `People` and `Active in doc`, simplifying the desktop `ChatroomToolbar` left column to a single-line `Breadcrumb`) ([#919](https://github.com/docs-plus/docs.plus/issues/919)).

### Internal

- `docker/Dockerfile.bun` copies `apps/github-relay/package.json` so `bun install --frozen-lockfile` resolves the workspace member.
- `docker/Dockerfile.bun` copies `packages/doc-diff` into the webapp builder so Next.js transpiles `@docs.plus/doc-diff` ([#864](https://github.com/docs-plus/docs.plus/issues/864)).
- Delegates Settings replace `toc-id` carry-over in `applyImportedContent.ts` to shared `@docs.plus/doc-diff/headingIds` and removes the duplicate local `carryHeadingIds.ts` helper ([#901](https://github.com/docs-plus/docs.plus/issues/901)).

## [2.3.8] — 2026-12-05

### Highlights

- **Local-first pad reopen cuts socket traffic by 99 %.** Waiting for IndexedDB hydration before connecting `HocuspocusProvider` cut reopen bytes on a `3.59 MB` pad from `3,586,811 B` sent / `3,586,297 B` received to `746 B` / `247 B` (`99 %` fewer, local production build, `n = 5`) and dropped WebSocket `1009` closes on a `17.48 MB` pad from `1` to `none` ([#740](https://github.com/docs-plus/docs.plus/issues/740)).
- **Honest sync chip and leak-free pad switching.** Driving the sync status chip from provider `unsyncedChanges` dropped premature `"Synced"` flashes from `5 of 5` to `0 of 5` under `1,000 ms` delay ([#835](https://github.com/docs-plus/docs.plus/issues/835)). Closing closed-pad document and editor retention cut live documents after 20 pad switches from `21` to `1` (`95 %` fewer, local production build) ([#781](https://github.com/docs-plus/docs.plus/issues/781), [#782](https://github.com/docs-plus/docs.plus/issues/782)).
- **Duplicate any public page, edit image alt text, and connect AI tools.** Added **Alt text** in the image toolbar `⋯` menu ([#798](https://github.com/docs-plus/docs.plus/issues/798)), **Duplicate** on readable public and Open pads ([#820](https://github.com/docs-plus/docs.plus/issues/820)), `/llms.txt` plus **Connect AI app (MCP)** in Command jump ([#821](https://github.com/docs-plus/docs.plus/issues/821)), and `Accept: text/markdown` on public pad URLs ([#822](https://github.com/docs-plus/docs.plus/issues/822)).

### Added

- `GET /llms.txt` serves `200 text/plain; charset=utf-8`, Command jump (`⌘+⇧+K` / `Ctrl+Shift+K`)
  adds **Connect AI app (MCP)** pointing to `/mcp`, and `'llms.txt'` is reserved in
  `@docs.plus/pad-url` ([#821](https://github.com/docs-plus/docs.plus/issues/821)).
- Signed-in users can duplicate any readable public or Open document from `DocumentRowMenu` (⋮) and
  `ImportExportSection` / `DocumentSettingsPanel` (`Open in new tab` toast action; visitor click
  opens the inline sign-in dialog) ([#820](https://github.com/docs-plus/docs.plus/issues/820)).
- Public pad pages (`/[...slugs]`) negotiate `Accept: text/markdown` in SSR
  (`documentServerSideProps.ts` -> `GET /api/documents/:slug/markdown`) with `Vary: Accept`,
  `X-Robots-Tag: noindex, nofollow`, `Cache-Control: no-store`, and Workbox `NetworkOnly` cache
  isolation (never matching `*/*` or creating drafts)
  ([#822](https://github.com/docs-plus/docs.plus/issues/822)).

### Changed

- `mediaToolbarLucide.ts` maps the new `alt-text` toolbar icon key to `LuFileText`
  ([#798](https://github.com/docs-plus/docs.plus/issues/798)).
- `conversionErrors.ts` now maps HTTP `503` to `"This document is busy. Try again in a few
seconds."` when a large snapshot decode times out waiting for the `rest-api` decode slot
  ([#754](https://github.com/docs-plus/docs.plus/issues/754)).
- The pad and the chat composer load `HyperlinkBase`, so they no longer ship the extension's
  built-in link forms. First-load JS drops 2 kB on `/`, the pad route and `_app` (local `build:ci`)
  ([#775](https://github.com/docs-plus/docs.plus/issues/775)).
- Enter inside a link keeps both halves linked to the old address
  ([#778](https://github.com/docs-plus/docs.plus/issues/778)).
- Pasting a long text and select-all formatting take less work, because autolink finds the changed
  text in one pass ([#773](https://github.com/docs-plus/docs.plus/issues/773)).
- `/oauth/consent` evaluates every registered redirect URI through `appTrust.ts`, downgrades
  Cursor to `"On this computer"` (`local`), and names Invite only defaults clearly on consent
  ([#810](https://github.com/docs-plus/docs.plus/issues/810),
  [#815](https://github.com/docs-plus/docs.plus/issues/815)).
- `useYdocAndProvider` waits for `IndexeddbPersistence` hydration via `waitForLocalMirror`
  (`IDB_HYDRATION_CAP_MS = 1_000`, non-blocking if IndexedDB is missing or throws) before
  constructing `HocuspocusProvider`. In local standalone production benchmarks (`n = 5`, Chromium):
  reopen upload fell from `3,586,018 B` to `0 B` (`none`; total socket sent `3,586,811 B ->
746 B`, `99 %` less) and download from `3,586,297 B` to `247 B` (`99 %` less) on a `3.59 MB`
  pad; on a `12.57 MB` pad, upload fell from `12,571,376 B` to `0 B` (`none`; total sent
  `12,572,169 B -> 746 B`, `99 %` less) and download from `12,571,655 B` to `247 B` (`99 %`
  less); first-visit sync held (`779 ms -> 774 ms`, `0 %` less time; `2,362 ms -> 2,300 ms`, `2 %`
  less time); and `1009` closes on a `17.48 MB` local copy fell from `1` to `none` with
  `4,909,298 B` offline-diff sent (`82 %` less than `27,329,047 B`)
  ([#740](https://github.com/docs-plus/docs.plus/issues/740)).
- The pad editor, Pad title, toolbar, and Block style `Select` control expose complete accessible
  names and ARIA roles (`aria-activedescendant` on the trigger, `tabIndex={-1}` on portaled
  options, and per-view HeadingActions selection/hover lifecycle cleanup)
  ([#819](https://github.com/docs-plus/docs.plus/issues/819)).
- Upgraded `@tiptap/*` to `3.33.1` and `@tiptap/y-tiptap` to `^3.3.0`, and dropped
  `patches/@tiptap%2Fy-tiptap@3.0.10.patch`. Added `captureMessageOnce('onContentError', ...)` in
  `TipTap.tsx` ([#701](https://github.com/docs-plus/docs.plus/issues/701)).

### Fixed

- Bold, italic, strike, underline or code on part of a link keeps the whole link, in the pad and in
  chat ([#770](https://github.com/docs-plus/docs.plus/issues/770)).
- A link keeps its own address when you type a space or format next to it, even when its text looks
  like another address ([#772](https://github.com/docs-plus/docs.plus/issues/772)).
- A link you remove stays removed while others edit the pad. Other people's editors no longer link
  text they did not type ([#771](https://github.com/docs-plus/docs.plus/issues/771)).
- Moving between pads no longer keeps every pad you left in memory. Each pad editor now gets its
  own Markdown parser, so a closed pad's document, connection and offline copy can be freed. After
  20 pad switches in a local production build (2 runs), live documents fall from 21 to 2: the open pad and
  one older editor that other code still holds. Command jump no longer keeps one of them
  ([#781](https://github.com/docs-plus/docs.plus/issues/781)).
- Moving between pads no longer keeps the last older pad in memory either. The listener that
  mirrors the server's edit permission was built in a render that still held the previous pad's
  editor; it is now rebuilt when the editor changes. After 20 pad switches, live documents fall
  from 2 to 1 (50 % fewer), in dev and in a local production build (2 runs each)
  ([#782](https://github.com/docs-plus/docs.plus/issues/782)).
- Dictation, an IME phrase or a text replacement that inserts a URL in the middle of a phrase now
  links it, as typed words do ([#780](https://github.com/docs-plus/docs.plus/issues/780)).
- The pad sync status chip (`CollabSession` + `useYdocAndProvider`) is driven by provider
  `unsyncedChanges` with a `300 ms` settle hold, read-only and clean-IDB reload drain guards, and
  `offline`/`error`/`unauthenticated` precedence. Under a `1,000 ms` one-way WebSocket delay
  (`n = 5`, standalone local production build): premature `"synced"` before `SyncStatus(true)`
  fell from `5 of 5` to `0 of 5` (`100 %` fewer), `keystroke-to-synced` minus
  `keystroke-to-SyncStatus(true)` moved from `-1,702 ms` to `+302 ms`, `Sync/Update` (`100`) and
  total WebSocket frames (`500`) stayed unchanged, and clean-IDB reload settles directly on
  `"All changes saved"` ([#835](https://github.com/docs-plus/docs.plus/issues/835)).
- Fixed Markdown paste live-pad freeze, dead pasted links, and table/task/multi-heading
  detection (`markdownPastePlugin.ts` + shared `sanitizeJsonContent` in `sanitizeContent.ts`)
  ([#817](https://github.com/docs-plus/docs.plus/issues/817)).
- Typing a closing ` ``` ` or `~~~` fence at the end of a code block and pressing `Enter`
  exits into a new paragraph (`code-block-lowlight.ts`), opening fences accept tags such as `c++`
  and `c#`, and `useNewDocumentTip` skips scheduling when `navigator.webdriver` is true
  ([#818](https://github.com/docs-plus/docs.plus/issues/818)).

### Internal

- `src/utils/logger.ts` now emits single-line Pino-compatible JSON (`level`: `20`/`30`/`40`/`50`,
  `time`, `msg`, cycle-safe serialized `Error`/context fields, and non-overwritable core keys) on
  the server in non-development environments so Alloy extracts `level` labels for Loki and
  `incident-error-surge`, aligned `logger.structured()` to numeric Pino levels, and routed
  fallback logs in `src/utils/observability.ts` and `src/utils/supabase/error-handler.ts` through
  `logger` (`src/utils/logger.test.ts`) ([#711](https://github.com/docs-plus/docs.plus/issues/711)).
- Added `apps/webapp/scripts/bench-pad-fill.ts` to time cold `/demo` fills and sum collab
  WebSocket bytes via CDP ([#738](https://github.com/docs-plus/docs.plus/issues/738)).

## [2.3.7] — 2026-11-30

### Highlights

- **New pads keep saving through an early server restart.** In a local test that killed the
  collaboration server inside the first 10 s window, 7 of 10 pads saved nothing before, and 0 of
  10 after (100 % fewer, n = 10; 7-day production and real iPhone checks pass)
  ([#799](https://github.com/docs-plus/docs.plus/issues/799)).
- **Safari's offline copy compacts to 1 row and never blocks live sync.** In Safari 27.2, 13
  update rows compact to 1 row across 5 reloads, deleting the offline copy keeps live edits
  syncing in 452 ms, and 7-day production `idb:compact` traces fell to 2 (71 % fewer than the
  7-trace bar) ([#751](https://github.com/docs-plus/docs.plus/issues/751)).

### Changed

- Typing in a pad no longer writes the same save status to the workspace store on every
  keystroke. On a local profiling build on one laptop (n = 5, 100 characters at 8 per second, 4×
  CPU throttle), store writes per 100 characters fall from 101 to 2. React commits and typing INP
  did not fall, so this is not a speed gain ([#736](https://github.com/docs-plus/docs.plus/issues/736) Step 0).
- The import card names two new refusals. `TOO_MANY_IMAGES` says an import holds at most 128
  pictures, and `IMPORT_BUSY` says the server is busy with another import. Both showed in
  Chromium and WebKit in a local check ([#577](https://github.com/docs-plus/docs.plus/issues/577)).
- Removed Google Analytics from `apps/webapp/src/pages/privacy.tsx` (dropped the analytics bullet
  and narrowed Google to sign-in only) to match turning `NEXT_PUBLIC_GA_ID` off in production
  ([#741](https://github.com/docs-plus/docs.plus/issues/741)).

### Fixed

- A new pad keeps saving when the collaboration server restarts in its first seconds. A restart
  before the first save could mark the pad as an unsaved draft again, and typing never cleared
  the mark, so nothing saved until the editor lost focus and got it back. In a local test that
  killed the server in that window, 7 of 10 pads saved nothing before, and 0 of 10 after (100 %
  fewer, n = 10; 7-day production and real iPhone checks pass)
  ([#799](https://github.com/docs-plus/docs.plus/issues/799)).
- Closed offline copies no longer break `Y.Doc` updates, and offline compaction commits
  atomically. The `y-indexeddb` `9.0.12` patch wraps every write so an aborted or closing store
  emits an `'error'` event instead of breaking the update listener, and runs `storeState` inside
  a fresh `readwrite` transaction so add and delete roll back together. Over 7 days in production
  on GlitchTip (`28037ba77` onward, `2026-11-17` to `2026-11-24`), `idb:compact` dropped to `2`
  traces (below the `< 7` bar, `71 %` fewer) with `0` uncaught `197`, `200`, or `192` errors. In
  real Safari 27.2, 13 rows compacted to 1 row on all 5 reloads and deleting the offline copy
  synced live edits in 452 ms ([#751](https://github.com/docs-plus/docs.plus/issues/751)).
- GlitchTip browser counts are usable again. `next-pwa` service-worker register errors (`AbortError`,
  `Cache.add`, and `Error: Rejected` with a `register` frame) are filtered (`0` in the 7-day
  production read on `28037ba77` to `e4d36ae0f`). Network failures and closed-database errors
  still report. The temporary Safari IndexedDB flood throttle added during rollout (`252 -> 1` per
  trace in local checks) was removed after `#751` passed 7 days in production
  ([#752](https://github.com/docs-plus/docs.plus/issues/752)).
- A failed chat send no longer hides its Retry button. The three status flips that follow a
  network reply pass `'smooth'` to Virtuoso's `data.map`, so a list at the bottom follows the
  taller failed row. A reader who scrolled up stays where they were. In a local Linux test, the
  list stopped 16 px short before, with 8 of 24 px of Retry showing. After, the gap is 0 px and all
  24 px show ([#730](https://github.com/docs-plus/docs.plus/issues/730)).

### Security

- Production `next.config.js` sets no `images.remotePatterns`, so `/_next/image` fetches no remote
  host. The loopback hosts stay for local runs. No code uses `next/image`. On production, 3 of 3
  remote probe pictures came back before, and none after
  ([#641](https://github.com/docs-plus/docs.plus/issues/641)).

### Documentation

- `README.md` names `bun check --no-script` as the type check
  ([#794](https://github.com/docs-plus/docs.plus/issues/794)).

### Internal

- `@sentry/nextjs` is pinned at 11.10.0. From 11.13.0 its `bun` export loads
  `build/cjs/index.bun.js`, which Next standalone does not trace, so the image failed to start on
  Bun with `Cannot find module` ([#807](https://github.com/docs-plus/docs.plus/issues/807)).
- The chatroom and editor browser suites pass on `main` again
  ([#730](https://github.com/docs-plus/docs.plus/issues/730)). On the fix commit, 5 back-to-back
  dispatches per suite failed 0 of 5 (and 10 consecutive green runs on `main`: chatroom 229 s,
  editor 723.5 s median).
  - `attachments.cy.ts` serves its picture from `cypress/fixtures/feed-image-32.png`.
  - `paste-keeps-toc-ids.cy.js` presses Ctrl for Mod on Linux and stops the `/editor` playground's
    copy hook at `body` (3 of 10 Linux failures before, 0 of 10 after).
- `typecheck` runs `bun check --no-script`, not `tsc --noEmit`
  ([#794](https://github.com/docs-plus/docs.plus/issues/794)).

## [2.3.6] — 2026-11-16

### Highlights

- **Home sends 75 % less JavaScript.** `socialIcons.ts` now loads only the 71 social-link icons it
  uses. On production, Home's JavaScript over the wire, compressed, fell from 3,869,403 B to
  965,119 B (2026-11-10 to 2026-11-11). This counts every script Home's HTML lists, fetched once,
  except `polyfills` and `_ssgManifest`. Google Analytics is not counted ([#732](https://github.com/docs-plus/docs.plus/issues/732)).

### Changed

- `socialIcons.ts` loads one small map of the 71 social-link icons, not the whole `fa`, `fa6` and
  `si` packs. Its computed-key read of a whole-pack `import()` had put every icon in first-load
  JavaScript. In the build's route table, `/` drops from 3.82 MB to 952 kB (75 % less) and
  `/[...slugs]` from 1.83 MB to 925 kB (49 % less) ([#732](https://github.com/docs-plus/docs.plus/issues/732)).

## [2.3.0] — 2026-11-09

### Highlights

- **Pad links now show a link icon.** A link with no icon stays a plain link. The icon is the site's favicon, the docs.plus logo, or
  a mail or phone glyph, in the pad, history and `/editor`
  ([#516](https://github.com/docs-plus/docs.plus/issues/516)).
- **A link in a desktop pad opens a hovercard.** Rest the pointer on a link to see the page's picture,
  title, facts and description. A link to another pad or to a part of this pad gets its own
  card ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- **The frame that first draws a big pad is shorter.** The editor now mounts before the first
  sync. In a dev build, that frame on a 2000-link pad took 213 ms before this release, with no
  link icons. Now it takes 129 ms with the new icons, or 103 ms without them. On docs.plus, in Chrome on one laptop, that pad's
  longest frame is 106 ms from the network and 75 ms from the offline mirror. Each number is
  the median of 5 runs ([#516](https://github.com/docs-plus/docs.plus/issues/516)).
- **The offline mirror stays small.** In headless Chrome on a dev build, 20 reloads of a
  2000-link pad used to leave 42 rows (22.6 MB). Now the mirror stays at 1 row (0.55 MB)
  ([#638](https://github.com/docs-plus/docs.plus/issues/638)).

### Added

- The tick rail section preview is now a card you can use
  ([#645](https://github.com/docs-plus/docs.plus/issues/645)). Move from a tick into its card,
  and the card stays open along the way. A chat button at the top right opens that heading's
  chat, or closes it when it is already open. A screen reader hears how many of its messages are
  unread. The keyboard can focus the tick, Tab into the card and leave it with Escape. Tab never
  lands on content hidden from screen readers. Embeds in the card never play. A video shows its
  own poster, and other embeds show a still tile with their icon. So a preview sends nothing to
  the embed host.
- The pad page head names a share image
  ([#663](https://github.com/docs-plus/docs.plus/issues/663)). A full page load asks REST for
  the pad's card with `card=1`. `og:image`, `twitter:image` and their alt text then point at that
  card. A pad with no card gets the Fallback card, the homepage card
  `icons/og-card-1280x640.png`. The head gives each image its own width and height: 1200 × 630
  for the Social card and 1280 × 640 for the Fallback card. `og:description` takes the card's
  sentence when REST sends one. Otherwise, a description that
  equals the Pad title or the slug is replaced by the product description. The card query
  carries only the keys of the place the link opens.
- A History share link now also carries `?version=<n>` in the address, so a server can draw
  that version's card ([#668](https://github.com/docs-plus/docs.plus/issues/668)). The pad
  takes the query off on arrival and opens History at that version, on a fresh load and on an
  in-app jump.
- Every pad link now shows a link icon before its text, in the pad, history and `/editor`
  ([#516](https://github.com/docs-plus/docs.plus/issues/516)). A link to another pad shows the
  docs.plus logo, and `mailto:` and `tel:` links show a mail or phone glyph. A link to the
  docs.plus home page (`https://docs.plus/`) or to any `new.docs.plus` address shows the logo
  too, from any origin (maintainer ruling, 2026-11-09). Other web links show the site's favicon
  from our own icon route. A link with no icon stays a plain link. Print and the chat composer
  show no link icons. This goes against Google Docs, Word and Notion on purpose (maintainer
  ruling, 2026-10-17).
- The Home Screen app links launch images for 440x956, 402x874, 420x912, 428x926 and 375x812
  at 3x, next to the three sizes it had. Every other iPhone, the iPhone 17 line among them,
  used to open on a black screen ([#255](https://github.com/docs-plus/docs.plus/issues/255)).
- On a desktop pad, resting the pointer on a link opens the hovercard
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)). The request starts after 150 ms,
  and the card opens at 500 ms at the earliest. It shows the page's picture, title, up to three
  facts and description, and all of it comes through our server. A job page shows its place, work
  type and posting date. A GitHub repository shows stars, language and last push. A Stack Overflow
  question shows its answers. A press or most keys close the card. Its title opens an external
  page in a new tab, and another pad in the same window. Mod-click and middle-click on the title
  open a new tab. The phone, chat, history and `/editor` do not get it.
- The card ends in a link line: the site icon, the host and the full path, then Copy link and
  Open in new tab. The site icon and the link line come from the link itself. Only the title,
  facts, description and picture come from the page
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- A slow page opens the card with loading bars and the link line, then fills it in place. With
  no data after 4 s, a web link shows the no-preview card below, and a docs.plus link says "No
  preview for this page." ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- A docs.plus link has its own hovercard on the desktop pad. It covers a link to another pad, and
  a link to a heading, heading chat, chat message, filter, version or version history, in this pad
  or another one. The title says what the link opens, a quiet breadcrumb says where it lives, and
  a few counts follow, such as sections, messages or versions. A filter card names its terms in
  the title. A private pad you cannot open shows only "This document is private"
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- Both cards run on the hyperlink extension's `hovercard` engine, which owns the timing, keys and
  frame. The pad draws its own content through the `render` option, so docs.plus never shows the
  extension's built-in card. It maps the frame's `--hl-*` tokens to the house tokens
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- A web link with no preview now shows its full address and says why: the site does not share
  previews, the page has no title or summary, or the site did not answer. A file link with no
  preview names its type, such as a PDF or a spreadsheet. When a link's text names a
  different site from the one it opens, the card shows a warning
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- Settings → Appearance has a "Link previews" card. Its first switch is "Show link previews on
  hover" ([#242](https://github.com/docs-plus/docs.plus/issues/242)). It is stored per browser
  and is on by default. It turns off web and docs.plus cards alike, and it applies only while
  you are signed in.
- When a site blocked our server or did not answer, the no-preview link card offers **View
  archived copy**. One click asks the Wayback Machine for the closest copy, then shows an
  "Open archived copy" link that opens it in a new tab. The link goes to archive.org only on
  that click.
- A link whose text is its own web address shows a **Use page title** button on its hover card.
  The button shows only on a pad you can edit, for example on a link typed or pasted as a plain
  address. One click puts the page title in place of the address and leaves the caret after it,
  so one undo brings the address back. The hover card's icon buttons, Use page title, Copy link
  and Open in new tab, show a tooltip on hover
  ([#242](https://github.com/docs-plus/docs.plus/issues/242),
  [#692](https://github.com/docs-plus/docs.plus/issues/692)).
- A web link pasted on its own into a pad shows the page title in place of its address
  ([#681](https://github.com/docs-plus/docs.plus/issues/681)). The link appears at once with the
  address, and the title replaces it when our server answers. One undo brings the address back.
  ⌘+⇧+V (Ctrl+Shift+V) pastes the address as is. A file link shows its file name, such as
  "Q3 Report.pdf" or "archive.zip". A title that reads as another site's address keeps the
  address ([#682](https://github.com/docs-plus/docs.plus/issues/682)). The chat composer,
  history and `/editor` keep the address.
  The second "Link previews" switch, "Use page titles for pasted links", turns it off. Like the
  first, it is per browser, on by default, and applies only while you are signed in. The pasted
  link goes to our server, as for a link preview.
- A link to another docs.plus pad, pasted on its own into a pad, shows that pad's title
  ([#680](https://github.com/docs-plus/docs.plus/issues/680)). A heading link shows the heading,
  then the pad title, such as "Budget · Q3 launch plan". The title comes from a request with no
  sign-in, so a link to a Private pad keeps its address, even for its owner. Chat, message,
  filter and version links keep their address. The title is written once; a later rename does
  not change it. The third "Link previews" switch, "Use pad titles for pasted pad links", turns
  it off, with the same rules as the second. The service worker never caches the pad card reply,
  so an offline paste never writes a title from before the pad turned Private.
- A link to a part of this pad shows its kind icon: heading, chat, filter, version or top
  ([#174](https://github.com/docs-plus/docs.plus/issues/174)). A screen reader speaks the kind,
  such as "Heading". The link renders as a chip with a light primary tint. In headings and the
  Subtitle the chip has no block padding. In print it is plain link text.
- A filter link's preview names the filtered view, its match mode and every term, as wrapping
  pills ([#174](https://github.com/docs-plus/docs.plus/issues/174)). This holds in the desktop
  preview, the phone sheet and the chat link dialog. On desktop, Copy, Edit and Remove move to a
  row under the chip, next to "In this document".
- Every internal-link chip in the desktop preview has a spoken name, such as "Go to heading: Setup."
  ([#174](https://github.com/docs-plus/docs.plus/issues/174)). A chat chip's label leads with the
  quoted heading name.
- With the caret inside a link, Mod+K opens that link's preview. Focus goes to its title, or to
  the chip for a link into this pad. Escape returns focus to the editor at the same caret.
  Outside a link, Mod+K still opens the create form.
- Alt+Enter with the caret inside a link opens the link, in the pad and the chat composer. An
  external page opens in a new tab. Another pad opens in the same window, and a link to a part of
  this pad runs in place. Outside a link, the composer still treats Alt+Enter as Enter.
- Links in the pad and the chat composer keep the text cursor at rest. They show the hand only
  while Cmd (macOS) or Ctrl is held.
- In the desktop preview, the title of a web link carries the hint "Open in a new tab. Tip:
  ⌘-click the link." On other systems it says Ctrl-click. A link to another pad has no hint.
- The title, the chip and the buttons in the desktop preview show the house focus ring.
- The phone chat link dialog has an "Open link" first row for every web link except a link to
  a part of this pad. An external link opens in a new tab, and a link to another pad opens in
  place. `mailto:` and `tel:` links get no Open row.
- One link-metadata cache, `fetchMetadata.ts`, serves the click preview, the phone sheet, the
  hovercard and media unfurls ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
  Callers of one link share one request, and a hover that leaves still fills the cache for the
  click that follows.

### Changed

- A paste from the same pad keeps each heading's `toc-id`
  ([#700](https://github.com/docs-plus/docs.plus/issues/700)). So a full cut and paste, or a
  select-all paste, keeps heading chats and `?id=` links. Copied HTML now names its pad. When an
  id is already in use, the original keeps it and the pasted copy takes a new one. A paste from
  another pad or another site still takes new ids.
- A desktop TOC drag now moves a section like a folder in a file manager
  ([#499](https://github.com/docs-plus/docs.plus/issues/499)). Let go between two rows, and
  the slot sets the level. Every sub-heading shifts by the same step and stops at H6. A move
  never pulls the headings that follow into the section. The sideways level offset and the
  level picker are gone. The title row has no grip, nothing lands above it, and a locked pad
  starts no drag. While a drop is allowed, the rail of the list it joins turns blue. A refused
  slot shows no line and the "no drop" cursor. The drag card stays where the row was, with its
  grip under the pointer, so the pointer no longer jumps off the grip when a drag starts. The
  drop line paints over the card. Let go on the middle of a row, and the section nests inside
  it as its last sub-section, with the row ringed in blue. A folded row opens to show it. Let
  go where the section started, and nothing changes.
- A heading with no text now has a TOC row, with a grey "Heading 2" style label. Before, it
  had no row, so the TOC showed its sub-headings under the heading above it, and a drag
  moved different headings from the ones it greyed out
  ([#499](https://github.com/docs-plus/docs.plus/issues/499)). Its drag card shows the same
  label.
- On desktop, a TOC title that wraps keeps its fold, grip and chat button on its first line, as
  in a file tree. Phone rows stay centered (maintainer ruling, 2026-11-06).
- Links in posted chat messages show the same icons as links in the document
  ([#516](https://github.com/docs-plus/docs.plus/issues/516)). A click on a
  message link opens the link preview: a popover on a computer, the Link sheet on a phone.
  Ctrl-click (⌘-click on a Mac) or a middle click opens a new tab. This also holds for a chat
  link to the open document, which used to jump inside the page
  ([#678](https://github.com/docs-plus/docs.plus/issues/678)).
- A link to another pad shows its address in the click preview and the phone sheet, not a
  scraped title. The pad's own card is the hovercard, and it knows who is reading.
- The privacy page now says how docs.plus uses, stores, shares and keeps the data that Google
  sign-in sends, and what closing an account removes. It says that names and profile photos are
  public, and it names DigitalOcean, the team mail for a new document, and Google Analytics
  cookies. It adds the Limited Use statement that Google's brand verification asks for.
- The privacy page now lists your data rights. It says how to download a document. It also says
  how to ask for a copy of your personal data, a correction, a deletion, or a limit on its use.
  The answer comes within one month.
- The privacy page now says more about links. A web link pasted into a document goes to our
  server, as a link preview does. For a GitHub repository or a Stack Overflow question, our server
  also asks api.github.com or api.stackexchange.com. A View archived copy click sends the link to
  archive.org, and our server keeps the answer for up to an hour. Link icons come from the site's
  main domain, in documents and in chat. `LEGAL_UPDATED` is now 4 November 2026.
- A plain click on a link to another pad now opens that pad in the same window, in the pad and
  in chat. Mod-click (Cmd on macOS, Ctrl elsewhere) and middle-click still open a new tab
  ([#359](https://github.com/docs-plus/docs.plus/issues/359)).
- `EditorContent` mounts the Tiptap editor hidden while `providerSyncing` is true, under the
  skeleton or `SyncErrorCard`. Mounted after the fill, its `createNodeViews()` rebuilt every
  block: 4 builds per cold load in dev, and 2 in production by our code trace. Now the fill builds once, and a
  sync error flip keeps the editor mounted. On a 2000-link pad, anchors created per load fell
  from 8004 to 2004. In a dev build, the link-icon cost in the fill frame fell from +117 ms
  to +26 ms
  ([#516](https://github.com/docs-plus/docs.plus/issues/516)).
- A plain link in the pad and the chat composer underlines on hover, 1px thick with a 2px
  offset. Before, it faded to 85% opacity. A link chip never underlines.
- The desktop preview shows the link as its title at once, with no loading skeleton. The page
  title replaces it when it arrives.
- The chat link dialog's Edit row now reads "Edit link".
- Mod-click on a link in the text of the pad or the chat composer opens it in a new tab, with no
  preview.
  Before, it opened the preview, like a plain click.
- Heading slugs in a `?h=` trail use only `a-z`, `0-9`, `.` and `-`, and drop apostrophes, so
  "What's new" reads `whats-new`. The trail still joins slugs with `>`. A pad with no title, or a
  heading the pad no longer holds, gives a link with `id=` only and no empty `h=`
  ([#646](https://github.com/docs-plus/docs.plus/issues/646)).
- Filter and Focus section terms in the path are lowercase, and any run of spaces and hyphens is
  one `-`: `/demo/draw-a-diagram-with-text`, and "pre - war" is `/demo/pre-war`. The filter
  treats any run of spaces, tabs or hyphens as one gap, so an old `%20` link still filters.
  `customer-research` also matches "customer research". A new link's chips show the path form.
  An old `%20` link shows the decoded words until the next filter change rewrites it
  ([#646](https://github.com/docs-plus/docs.plus/issues/646)).
- TOC Copy link writes two clipboard formats. Plain text keeps the encoded link with `%3E`, because
  some apps end a link at a raw `>`. A rich paste, as in Gmail or Google Docs, shows the trail with
  `>` and links to the full address ([#646](https://github.com/docs-plus/docs.plus/issues/646)).
- Copy to doc stores a message link as `?chatroom=&msg_id=`. A stored `?act=ch` link still opens
  its message. Before, under a filter, it stored the filter term as the pad name
  ([#646](https://github.com/docs-plus/docs.plus/issues/646)).

### Fixed

- Renaming a link in the edit form no longer removes it when its old text was a web address.
  The fix is in `@docs.plus/extension-hyperlink`.
- The phone link sheet shows a glyph for a link with no web address: mail for `mailto:`, phone
  for `tel:`, chat for `slack://`, and so on. The desktop preview does the same. Before, the sheet
  showed a grey box. A web link whose site icon fails to load still shows the grey box
  ([#517](https://github.com/docs-plus/docs.plus/issues/517)).
- A pad no longer saves an empty H1 at its end
  ([#572](https://github.com/docs-plus/docs.plus/issues/572)). Tiptap's trailing node added one
  after every Markdown replace, and after any edit that left a non-heading block last. Connected
  apps listed it as an "(untitled)" section. The pad turns `trailingNode` off. Gapcursor still
  lets you type below a final table.
- Typing in a Mermaid diagram no longer highlights every code block in the pad again
  ([#631](https://github.com/docs-plus/docs.plus/issues/631)). The pad loads its own copy of the
  lowlight plugin, `code-block-lowlight.ts`, which skips blocks whose language is `mermaid`.
- The click preview and the phone sheet show the site's icon again, not a small copy of the
  page's share picture ([#633](https://github.com/docs-plus/docs.plus/issues/633)). They ask only
  our icon route. A page picture or a video thumbnail never fills the icon slot.
- Rows and grid tiles on Home and in Settings → Documents are now real links. Middle-click,
  Cmd-click and Ctrl-click open the pad in a new tab. A plain click still opens it in the same
  tab ([#699](https://github.com/docs-plus/docs.plus/issues/699)).
- The sign-out dialog no longer says that editing needs sign-in, because anyone with the link
  can edit an open document. It now names joining the conversation and managing your documents.
- The Home page names the funder correctly: Grant for the Web.
- A fold opens again from its crinkle and from its TOC arrow. Tiptap's unmount and mount
  rebuild the editor view but keep the fold plugin, and the pad rebuilds it on load. The plugin
  held one `destroyed` flag for every view, so after the first rebuild no end-of-animation timer
  landed. Each fold stayed in `animating`, and `toggle` ignores a section while it animates. The
  flag, the timers and the previous-state snapshot now belong to each view
  (`heading-fold-plugin.ts`).
- Email sign-in now works when the link opens in another browser, such as a mail app's
  own browser. Before, the link signed in nowhere and showed only a vague error, so people
  asked again and hit the send limit. The link now carries `#token_hash=`, and
  `components/auth/authLanding.ts` signs in with `verifyOtp`, which needs no code verifier.
  Sign-in errors are now plain words under the field. When sign-ups are closed, the error does
  not point to Google, which is closed to new accounts too. The send limit shows a countdown on
  "Send a new link", and a spent link explains itself with a Sign in action. "Use a different
  email" does nothing while a new link is sending, and a screen reader reads a resend error. A
  failed Google sign-in no longer reads as an email problem. A sign-in started on a page with a
  hash, such as `#history?version=3`, now gets a working link. `/auth/error` shows the sign-in
  form instead of a Back button that did nothing in a new tab.
- Sign-in, presence and the notification bell no longer stop when the browser wrongly reports
  offline. Chrome can hold `navigator.onLine` at false after a Mac sleeps, while requests still
  work. The Supabase client refused every request while the flag was false, so email and Google
  sign-in failed with nothing in any log, and people showed as offline. No network work waits on
  the flag now; a request made while really offline fails on its own.
- After a failed first sync, the heading-id repair waits for sync to finish instead of retrying
  every second until the pad closes.
- Dragging text that holds a heading to another place in the same pad now keeps the heading's
  chat and links. A drag-copy gives only the copy a new id
  ([#700](https://github.com/docs-plus/docs.plus/issues/700)).
- A paste or a file replace never lets a heading take the pad's own id, which belongs to the
  pad-wide chat. The server refuses it on content writes too
  ([#474](https://github.com/docs-plus/docs.plus/issues/474)).
- Before a file replace, the confirm card names only headings whose chat holds messages. An
  opened but empty chat has nothing to lose
  ([#474](https://github.com/docs-plus/docs.plus/issues/474)).
- A heading link now lands on its heading, even when a fold or a Filter hides it
  ([#338](https://github.com/docs-plus/docs.plus/issues/338)). A click opens only the sections
  that hide the heading, for this session, and scrolls it to the top of the pad. Folds saved on
  the device do not change, so a reload folds them again. A cold `?id=` link now waits for sync
  and the Filter, then lands the same way. Saved folds now also survive a pad reload. Before,
  the empty doc before sync cleared them.
- A Settings file replace keeps more heading chats, `?id=` links and folds
  ([#474](https://github.com/docs-plus/docs.plus/issues/474)). A heading now keeps its id when
  only its level changes, or when it is renamed and its section text is unique and unchanged.
  Two sections that swap places no longer trade the ids of their same-named sub-headings. The
  replace card now names each heading that has a chat and will lose it.
- Two people who move one TOC section at the same time no longer leave two copies of it
  ([#510](https://github.com/docs-plus/docs.plus/issues/510)). After a merge, an editable
  client deletes a copy that equals the first, and gives a different copy a new heading id. So
  two sections no longer keep sharing a chat room, a fold or a digest pairing. A co-editor's
  caret in a sub-heading now stays put when a move changes its level.
- A caret inside a section you drag in the TOC now moves with the section. Before, it stayed
  at the old place, and the next key typed into the following heading
  ([#499](https://github.com/docs-plus/docs.plus/issues/499)).
- A TOC drop below a folded row now lands after that row's whole section, not inside it.
- "Delete section" no longer shows on the title row or on a read-only pad. On the title row it
  could delete the whole document.
- The TOC scrolls the focused heading's own row into view again. Before, it scrolled the
  whole section, so a parent row could stay out of sight.
- After a click on a TOC row, the scroll spy no longer jumps back to an earlier heading.
- A click on a TOC row now lands its heading at the top on a long pad. Before, diagrams and
  media that rendered during the scroll pushed the heading down, so it stopped short and
  another row took focus.
- A multi-step change that deletes a heading now always rebuilds folds and filter highlights.
- A co-editor's edit inside a folded section no longer shows that block under the fold, and
  no longer drops filter highlights.
- The TOC does less work on long documents. Typing in a heading re-renders only its own row,
  a drag measures the rows once, and the unread count no longer scans every chat per row.
- A pointer far above or below a short tick rail stack no longer opens the first or last
  tick's preview. Only the ticks and a small margin around them count as hover.
- A `/new` link in a pad now says what it does. Its click preview shows a "New document"
  chip that reads "Opens a blank document in a new tab", on desktop, in the phone sheet and in
  the chat composer dialog. The chip opens `/new` in a new tab, so the reader keeps their
  place, and the link shows the docs.plus logo. Before, the preview showed a bare "/new" with a
  broken site icon. `https://<app host>/new` works the same way
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- Desktop link Edit now finds the link after a co-editor types above it. Before, Apply did
  nothing in that case ([#678](https://github.com/docs-plus/docs.plus/issues/678)).
- **The Replace with a file warning names History.** It said there was no undo. History keeps
  the earlier version, and a restore brings it back. The warning also says that edits from the
  last minute may not be in History yet
  ([#662](https://github.com/docs-plus/docs.plus/issues/662)).
- **The link hovercard is wider, and its picture no longer pops.** The card is 24rem wide, and the
  picture keeps its 1.91:1 ratio. The card waits up to 300 ms for the picture. A later picture
  fades in, and a later failure folds the picture well away instead of removing it at once
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- **The link forms store the whole link without trailing punctuation.** The pad form and the
  chat link dialog store `toStoredLink(value)`, so `google.com,` becomes `https://google.com`.
- **The link form refuses a sentence.** `validateURL` from the hyperlink extension now accepts
  only one whole link. Before, `hello google.com` passed the pad and chat link forms.
- **Editing a link's URL no longer reverts a co-editor's link text.** When you leave the Text
  field untouched, Apply sends only the new `href`. Before, it sent the text from when the form
  opened.
- **A link Edit form takes its Text from the document
  ([#518](https://github.com/docs-plus/docs.plus/issues/518)).** Before, some forms read the
  screen text, so CSS such as `text-transform` changed what Apply wrote back. A form also no
  longer shows a neighbour link's text. This holds in the pad, the chat composer and the phone
  sheets.
- **Edit then Back no longer leaves a stale edit form.** The popover store now also clears the
  form when the open popover does not hold its host. Two examples are the preview after Back and
  a click on another link.
- **In the pad, Edit and Remove act only on the link they opened on.** The desktop and phone Edit
  forms and the phone sheet's Remove take the raw `href` the link had when they opened. They pass
  it to `getMarkRange`. If a co-editor's change moved another link under the stored position, the
  action does nothing. Before, Edit or Remove could hit that other link.
- **Chat embed thumbnails load through our server.** Vimeo, SoundCloud, Spotify and
  Loom thumbnails in chat and in Insert media now come from `GET /api/metadata/image`.
- **The chat icon in the phone TOC drawer opens the chat on iPhone Safari again
  ([#639](https://github.com/docs-plus/docs.plus/issues/639)).** The tap closes the drawer, and
  the drawer pops its history entry. Safari lands that pop about 90 ms later, after the chat pane
  had pushed its own entry, so the pop closed the chat. `useChatPaneHistory` now waits for that
  pop (`whenHistoryDismissSettles`) before it pushes.
- **The offline mirror stays at one row
  ([#638](https://github.com/docs-plus/docs.plus/issues/638)).** y-indexeddb stores a full doc
  copy on each load and trims only past 500 rows. `useYdocAndProvider` now merges the store to
  one row with `storeState`, 2 s after the first sync. In headless Chrome on a dev build, 20 reloads of a 2000-link pad used to
  leave 42 rows (22.6 MB). Its replay frame took 202 ms. Now the store stays at 1 row (0.55 MB),
  and a replay after the fill costs about 8 ms of script.
- **The Documents list shows member faces and the roster on older documents
  ([#574](https://github.com/docs-plus/docs.plus/issues/574)).** The faces and the roster
  now send the `documentId` exactly as stored. They used to send `lower(documentId)`, which
  matched no workspace made before 2026-08-09. Needs Supabase migration `20261023120000`.
- **Opening a link preview no longer changes the document
  ([#519](https://github.com/docs-plus/docs.plus/issues/519)).** Peers get no update, and the
  change digest no longer counts it.
- **The phone edit toolbar stays hidden when the pad is read-only
  ([#308](https://github.com/docs-plus/docs.plus/issues/308)).** An input that opened the
  keyboard in read mode used to show edit controls.
- **The skip link stays first in Tab order after a heading deep link
  ([#309](https://github.com/docs-plus/docs.plus/issues/309)).** On desktop, the first Tab
  went to a TOC row. It now goes to "Skip to main content".
- **Tab stays inside a bottom sheet while the sheet opens
  ([#310](https://github.com/docs-plus/docs.plus/issues/310)).** Focus moves into the sheet on
  its first visible frame. The sheet backdrop is no longer a Tab stop.
- **A push notification click marks the notification read when it opens a new window
  ([#312](https://github.com/docs-plus/docs.plus/issues/312)).** The bell and the app icon
  badge used to keep the old count.
- **Copied links no longer carry your open filter, chat or heading
  ([#646](https://github.com/docs-plus/docs.plus/issues/646)).** TOC Copy link, the chat
  breadcrumb's link, chat Share, Copy link in Bookmarks and Notifications, and the link picker now
  build from the pad's own address. Before, a heading link copied under a filter kept the filter
  path. Report no longer mails the filter terms either.
- **A notification row names the document, not a filter term.** It read the last part of the
  link's path, which can be a filter term
  ([#646](https://github.com/docs-plus/docs.plus/issues/646)).
- **A stale `?msg_id=` no longer opens another room at that message.** The address's message id
  anchors a chat only when the address names that room
  ([#646](https://github.com/docs-plus/docs.plus/issues/646)).
- **A tap on a heading in the phone TOC drawer keeps the heading in the address.** The drawer
  closes by going back one history entry, and that step undid the heading write. Pad URL now waits
  for the step to land, then writes ([#646](https://github.com/docs-plus/docs.plus/issues/646)).
- **A filter link with `%25` in a term no longer throws.** The filter decoded each term twice, so
  `/demo/100%25` failed ([#646](https://github.com/docs-plus/docs.plus/issues/646)).
- **The slash menu keeps the keyboard up on Android.** The menu closed about 600 ms after `/`,
  the keyboard dropped, and the pad left edit mode. The slash sheet turned on Chrome's keyboard
  overlay mode, so the pad read the keyboard as closed
  ([#251](https://github.com/docs-plus/docs.plus/issues/251)).
- **The phone link editor keeps edit mode on Android.** It hit the same overlay mode, so the URL
  field lost focus and Apply left the user out of edit mode. Every sheet that keeps the pad's
  keyboard up now skips the library's keyboard handling on Chromium and stays above the keyboard.
  The URL field also takes focus as soon as the sheet shows.
- **A phone sheet returns focus to the pad link that opened it.** Close used to leave focus on
  the page body. The sheet also lets go of its opener before it hides the page, so screen readers
  no longer see the pad header under a sheet opened from the TOC drawer
  ([#248](https://github.com/docs-plus/docs.plus/issues/248)).
- **Shift+Tab wraps inside a phone sheet.** It used to stop on the sheet itself and a hidden guard,
  and never reached the other controls ([#310](https://github.com/docs-plus/docs.plus/issues/310)).

### Security

- **Site icons no longer come from Google
  ([#517](https://github.com/docs-plus/docs.plus/issues/517)).** Profile links, Settings links and
  link previews load site icons from the docs.plus server. Before, each icon sent the reader's IP
  address and the site's origin to Google. A new Settings link no longer stores a fallback favicon
  URL. The privacy page now has a "Link icons" section.
- **A new Settings link stores only the page's title and description
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).** `sanitizeMetadata` no longer
  keeps the site's own icon address or theme color, which nothing read. Links saved before keep
  them, unread.

### Internal

- `heading-fold-plugin.test.ts` rebuilds the editor view and checks that a fold still opens and
  closes. The fold spec `heading-fold-unfold.cy.js` no longer checks unfold with `contain`, which
  passes on hidden text. It reads the crinkle phase and text visibility, and adds an unfold by a
  click on the crinkle.
- One module, Pad URL (`services/padUrl.ts`, over the shared package `@docs.plus/pad-url`), builds,
  writes and reads every pad address. `link` builds from the pad's own address, `go` changes the
  address bar and picks the history writer, and `read` also parses old link forms. It replaces
  `utils/filterRoute.ts`, `utils/stripChatDeepLinkFromUrl.ts`, `hooks/usePadShareUrl.ts` and the
  `APPLY_FILTER`, `REMOVE_FILTER` and `RESET_FILTER` topics in `eventsHub`.
- The link metadata cache stores a `LinkCard`, whose image URL is already our image route. No
  caller can reach the scraped image URL, so the privacy rule holds by type
  ([#242](https://github.com/docs-plus/docs.plus/issues/242)).
- `linkDestination` lives in `internalDocumentLink.ts`, which loads no router or Supabase. Link
  edit and remove take a required `expectedHref`, so the chat link dialog checks the stored
  href too.

## [2.2.0] — 2026-10-22

This entry holds the pad UI notes for this package. The highlights of the
release and the self-hosting steps are in the
[root CHANGELOG](../../CHANGELOG.md).

### Added

- **Mermaid diagrams in the pad, History and `/editor`.** Type a
  ` ```mermaid ` fence, or pick Diagram from the slash menu or the Code
  select, which inserts a starter example. The live diagram draws under the
  source. Writers start with the source open. Read-only views, History and
  visitors start with it folded, and each viewer's choice is remembered. The
  head shows Syntax, Copy and Hide source on hover. The SVG is sanitized, and
  print shows the drawn diagram. A diagram over 10,000 characters or 250 edges
  names the limit it hit. The PWA does not precache the renderer
  ([#528](https://github.com/docs-plus/docs.plus/issues/528), [#529](https://github.com/docs-plus/docs.plus/issues/529)).
- **Set up a terminal agent from Settings › Connected apps
  ([#548](https://github.com/docs-plus/docs.plus/issues/548)).** On a
  computer, the MCP server card now ends on a grid: Claude Code, Codex,
  Copilot CLI and Cline. Each cell copies that agent's add command. A last cell, **Any other agent**,
  copies a short prompt that tells the agent to show each change and wait
  for a yes. The **Other** tab gains **Add to LM Studio** and **Add to
  Replit**.
- **A public `/mcp` page shows the MCP server URL and how to add it to each
  AI app** ([#458](https://github.com/docs-plus/docs.plus/issues/458)). The
  sitemap lists it, and the home footer links it as **AI apps**. A document
  named "MCP" now opens on a random slug, because `mcp` is a reserved slug.

### Changed

- **Add an AI app has three tabs: Claude, ChatGPT and Other
  ([#548](https://github.com/docs-plus/docs.plus/issues/548)).** The Claude
  Code and Codex tabs are gone, because the terminal agent grid now holds
  their commands. A web link in **Other**, such as Replit, opens in a new
  tab, so Settings stays open.
- **The consent page names Cursor
  ([3eef1c98b](https://github.com/docs-plus/docs.plus/commit/3eef1c98b)).** A
  Cursor sign-in now shows **Returns you to www.cursor.com**, not the
  unverified warning. Its Settings row still reads **On this computer**,
  because Cursor also registers a local address.

### Fixed

- **Online status stays correct across tab switches and reloads.** The status
  writer keys on the signed-in user, waits before it writes OFFLINE, and logs a
  failed write ([#492](https://github.com/docs-plus/docs.plus/issues/492)).
- **The @ picker shows the same online people as the avatars**
  ([#493](https://github.com/docs-plus/docs.plus/issues/493)).
- **Hyperlink suggestions no longer ask for bookmarks before sign-in**
  ([#318](https://github.com/docs-plus/docs.plus/issues/318)).
- **A failed access change cannot write an old pad's data back
  ([633972f69](https://github.com/docs-plus/docs.plus/commit/633972f69)).**
  After a pad switch, the rollback now does nothing.
- **Add link (Mod-K) with nothing selected inserts the typed URL as the link
  ([1dac1cf64](https://github.com/docs-plus/docs.plus/commit/1dac1cf64)).**
  Before, Apply showed "Please enter a valid URL" and inserted nothing.
- **The Discord links point at a working invite** ([#480](https://github.com/docs-plus/docs.plus/issues/480)).
- **The `font-mono` utility works
  ([ebdc6cd47](https://github.com/docs-plus/docs.plus/commit/ebdc6cd47)).**
  The global `font-family` rule now sits in the Tailwind base layer, so a
  font utility can override it. URLs and commands on `/mcp` and in Settings ›
  Connected apps now show in a monospace face.
- **The Codex command opens one sign-in
  ([5af33da38](https://github.com/docs-plus/docs.plus/commit/5af33da38)).**
  `codex mcp add` already starts the sign-in. The 2.1.0 Codex tab also told
  you to run `codex mcp login`, which opened a second one. The grid copies
  only `codex mcp add`.

### Security

- **A Private document's images load only for its owner ([#439](https://github.com/docs-plus/docs.plus/issues/439)).**
  After sign-in and on each token refresh, the webapp asks the REST API for the
  media cookie that the image requests carry. Sign-out clears it. An image that
  loads before the cookie arrives retries once after it does.

### Internal

- One Presence awareness room is the only writer of presence faces
  ([8527f1540](https://github.com/docs-plus/docs.plus/commit/8527f1540)).
- One Pad session opens a pad; the duplicate `workspaceId` store field is gone
  ([633972f69](https://github.com/docs-plus/docs.plus/commit/633972f69)).
- One module answers every read-side owner question (`isDocumentOwner`)
  ([d9cf3df7d](https://github.com/docs-plus/docs.plus/commit/d9cf3df7d)).
- One Settings opener owns open state, the tab and hash intake for all hosts
  ([b0ae382fc](https://github.com/docs-plus/docs.plus/commit/b0ae382fc)).

## [2.1.0] — 2026-10-13

This entry holds the pad UI notes for this package. The highlights of the
release and the self-hosting steps are in the
[root CHANGELOG](../../CHANGELOG.md).

### Added

- **A QR code for the pad from the desktop toolbar.** A new toolbar toggle,
  after Filter, shows a small QR code at the top right of the workspace. It
  encodes the same clean pad link as the share card, with no heading, chat or
  Filter terms. The card sits 14px under the toolbar, and below the Find bar
  while Find is open. Hover the card to show a resize handle on its
  bottom-left corner. Drag it to size the code from 128px to 1024px, or less
  when docked chat or Find needs the room. The white margin stays thin at
  every size. A click on the handle switches between 128px and the largest
  size that fits. The arrow keys, Home and End work too. Hiding the card sets
  it back to 128px. A Private pad shows no QR, and the toggle is off there.
  The card always shows while the toggle is on. On a narrow window, it may
  cover the page's right margin. Nothing is saved: a reload or another pad
  hides it ([#377](https://github.com/docs-plus/docs.plus/issues/377),
  [#465](https://github.com/docs-plus/docs.plus/issues/465)).

- **Settings sync across your tabs and devices.** A setting you save shows in
  every open tab and on every device where you are signed in. A field you are
  still editing keeps your change. When two devices save different settings
  at once, both changes stay. The theme stays per browser, and every open tab
  of that browser follows it.

- **A red dot on Bookmarks shows that In progress holds items.** The dot shows
  on the desktop toolbar and in the phone TOC, before you open the panel.

- **OAuth consent page at `/oauth/consent`.** It asks "Allow Claude to use
  your docs.plus account?" and shows the signed-in account. It lists what
  the app will be able to do. It can read the documents you can open and
  their chat. It can create documents, and a new document is public. It can
  edit or post only in documents you own. Trust follows the redirect URI,
  never the name the app registered. Claude's and ChatGPT's exact callbacks
  show "Returns you to claude.ai" or "chatgpt.com". A `localhost`,
  `127.0.0.1` or `[::1]` redirect is marked as an app on this computer. Any
  other redirect gets a warning with its address, and the name in quotes.
  The buttons are **Cancel** and **Allow**. A redirect with a script scheme
  is refused. The `phone` scope adds no line, because no docs.plus account
  holds a phone number.
- **Settings has a Connected apps tab.** `#settings?tab=connected-apps`
  opens it. **Apps with access** lists the apps the person allowed, one row
  per app. A row says "Returns you to claude.ai" only when every registered
  redirect is that app's exact callback. `GET /api/connected-apps/redirects`
  supplies the redirects. Only such a row shows the brand mark. A loopback
  app is marked **On this computer**, and any other app **Unverified app**.
  An app that borrows a known name gets its own unverified row. It never
  loads an app's logo or links its address. **Disconnect** asks first, then
  revokes every connection in the row. The dialog says the app may keep what
  it read, and to remove the connector in the app too. For a row that is not Claude or
  ChatGPT, the button's `aria-label` and the dialog add "(unverified)" or
  "(on this computer)" to the name. The redirect lookup stops after 8 s. If
  it fails, every row shows **Unverified app**, and **Disconnect** stays.
  The card hides while the list loads or is empty.
- **The Connected apps tab opens with the docs.plus MCP server.** One short
  card shows the MCP mark and a live status: Online, Unreachable, or You're
  offline. It also has a **Setup guide** link. One row of chips shows what a
  connected AI app may do: read, create, edit and chat. The status only
  proves this browser reached the MCP service. The service worker never
  answers that check from its cache. **Apps with access** follows, then
  **Add an AI app**.
- **Add an AI app has one tab per app: Claude, ChatGPT, Claude Code, Codex
  and Other.** Each tab label carries the app's mark. Every tab but Other
  shows numbered steps.
  **Add to Claude** and **Open ChatGPT** copy the server URL and open the
  app in a new tab. Every tab ends on the consent-page check: the return
  address, or "an app on this computer". Claude opens its Add custom connector dialog with
  docs.plus filled in. That link is undocumented, so the copied URL is the
  fallback. Each value to copy sits in a code box with its own **Copy**.
  That covers the terminal commands, the server URL in ChatGPT step 2, and
  the MCP server URL in **Other**. **Other** also holds Add to Cursor and Add
  to VS Code. On a phone the
  card has no tabs: it shows the MCP server URL and says to add apps on a
  computer.
- A title such as "Privacy" or "Terms" no longer opens a document on the
  homepage. `privacy`, `terms`, `oauth`, `c` and `receive` are now reserved
  slugs, like `editor` and `new`. The `/oauth` and `/receive` routes are new,
  so a document that used either slug no longer opens.
- A primary `CopyButton` turns green when the copy succeeds. Before, it put
  green text on a blue button.
- **A transparent 96 px site icon.** Claude draws a connector's icon from
  Google's favicon service, on a dark tile. The opaque white icons showed
  there as a white square. `icon-96x96.png` is the logo with no background,
  and the page links it. `icon-192x192.png` is the same logo, kept as the
  file to upload in connector dialogs. Google refreshes its copy only after
  it crawls docs.plus again.
- **Settings → Security shows how you sign in and which apps have access.**
  **How you sign in** lists Google, Email link or both, from the account's
  identities, and says "docs.plus does not use passwords. Sign in with Google
  or an email link." **Apps with access** says how many AI apps can use the
  account, and it shows only when an app is connected. **Review connected
  apps** opens the Connected apps tab. The
  Account email card now uses sentence case.
- **/privacy has a Connected AI apps section.** It says what a connected app
  can read and change, and what it receives. It says what docs.plus records
  for each tool call, and how to stop an app. `LEGAL_UPDATED` is now
  28 September 2026.
- **The installed app icon shows the unread notification count.** A failed
  count fetch returns `null`, not `0`, so an error never clears the badge.
  Sign-out clears it.
- **iOS launch splash screens** for the installed app, linked by device size.
- **Home shows your documents and an Install app button.** A signed-in person
  sees the first 8 rows of the list in Settings → Documents. The list holds
  documents you own and documents you joined. Home and Settings share the Show and sort
  picks. Rows have avatars, the ⋮ menu, date groups, and Delete with Undo.
  With more than 8 rows, **See all** opens Settings → Documents. On a phone,
  Rename opens a dialog. **Install app** shows when the browser can install
  docs.plus.
- **The status chip warns "No offline copy"** when the browser stops saving
  the local copy of the pad.

- Your own empty profile card keeps one row: "No bio or links yet." and
  Add bio and links. The button opens Settings on Profile.

- History paints the latest Pad title rename above the editor. Chat paints
  the live username, then the snapshot name if the users join is missing.
  A Documents-list rename of the open pad writes the header and relays the
  room when a provider exists.

- `AvatarStack` `showActivity` paints an activity chip (`Icons.emoji` or
  `Icons.mic`) on a face's top-right corner, in `ParticipantsList` and
  `TocRowTrail`. It pops in over 200 ms, then plays `avatar-typing` 6 times
  (4.8 s, under the 5 s line in WCAG 2.2.2). The wire is `startActivity` /
  `stopActivity` on `typingIndicator`: 300 ms start delay, 3 s keepalive, 8 s
  expiry.

- `TocTickRail` is the desktop tick rail, a session-only 32px heading map.
  `DesktopEditor` deep-imports it into the `.editor` pad row, so docked chat
  can span the pad. `useTocResize` runs
  `wide | rail | drag | settle-to-rail | settle-to-wide`, and `stepTocRelease`
  is its only release step. A release under `TOC_SNAP_WIDTH` (120) snaps to
  the rail. A release from 120 to 240
  paints 240 for this session only. `docsy:toc-width` keeps only the last
  committed wide width over 240. A stored value at or below 240 reads as
  missing and opens at 320. The section preview is an L1 card
  (`popoverPanelClassName`) that clones the live section from
  `editor.view.dom`. A focused tick holds the preview only while it matches
  `:focus-visible`. `focusHeadingChatTrigger` falls back to the rail reopen
  button (`data-toc-rail-reopen`) and skips a trigger that cannot take focus.

- `ScrollArea` takes `fade` (`start`, `end` or `both`). `useScrollOverflow`
  sets `data-scroll-overflow`, and `_scrollArea.scss` paints an alpha
  `mask-image` only on an edge with hidden content. The desktop TOC passes
  `end`, so the sticky title row stays whole. `TocModal` passes `both`.
  `TocDesktop` portals its `DragOverlay` to `document.body`, so the mask does
  not clip the drag card.

- `DocumentSettingsPanel` shows a Follow toggle through `useDocumentFollow`
  for a signed-in reader, when `showFollow` is true. The owner of a Private or
  Read-only document does not see it, because nobody else can edit.
  `useDocumentFollow` stays disabled while Follow is hidden.

- History loads its list in pages. `HistorySidebarBody` renders a Show older
  versions footer while `historyHasMore` is true. `fetchOlderHistory` sends
  `history.list` with `beforeVersion` set to `historyNextBefore`. An
  older-page reply for a cursor the store has moved past is dropped. A
  first-page re-list keeps the older pages when the new page reaches the old
  head. Otherwise the page and its cursor replace the list. A refused or
  failed Show older keeps the sidebar. While older pages exist,
  `HistorySidebar` shows `{count}+ versions` and the desktop sidebar always
  virtualizes. A `rate-limited` watch clears both pending watch slots, stops
  loading, and shows an info toast. It does not evict the row or request the
  next one.

- History list and watch replies echo the request's `since`, `version` and
  `beforeVersion` on `HistoryStatelessPayload`. `sendHistoryListRequest` takes
  `{ beforeVersion, since }`, and `fetchHistory` sends `pendingCompareSince`
  as `since`. A `since` list reply stores its Anchor in `historyAnchor`
  (`{ since, item }`), never in `historyList`. `useArmPendingHistoryCompare`
  arms compare from that Anchor. When no Anchor arrived and no loaded row sits
  at or before Last left, it sends one silent list with `since`. It first
  waits for any silent list in flight and for `HISTORY_LIST_GAP_MS`. It
  retries a refusal once, then opens no compare. A watch failure goes to
  compare only when its `version` equals `pendingCompareVersion`. A failure
  whose echo names neither slot is dropped. Only a first page can be silent,
  so an older-page frame never clears `silentListRefresh`. A reply with no
  echo keeps the old path.

- A `#history?version=` link below the loaded pages loads older pages,
  `HISTORY_LIST_GAP_MS` apart, until the version arrives. Only then is the
  link judged unavailable. `loadingHistory` stays true during the walk, and
  `resetHistorySessionForMount` cancels it.

- **Settings → Documents lists the documents you joined.** One list shows
  the documents you own and the ones you opened while signed in. A **Show**
  menu beside the sort picks All documents, Owned by me or Joined, and the
  browser tab keeps your pick. A document you do not own shows its owner's
  name. Its ⋮ menu offers only Open in new tab and Copy link. Joined has its
  own empty state. Command jump still lists only your own documents.

- **Find text in the open pad.** On a computer, ⌘F (Ctrl+F) opens a small
  Find bar at the top right of the editor column. The page does not move when
  Find opens. Enter or ⌘G steps to the next match. Shift+Enter or Shift+⌘G
  steps back. Escape closes the bar. On a phone, Find is in the TOC
  drawer ([#393](https://github.com/docs-plus/docs.plus/issues/393)).

- **A slash menu inserts a block.** Type `/` on an empty line, then type to
  filter the list. It offers Heading 1 to 6, Subtitle, Normal, Bullet list,
  Ordered list, Task list, Blockquote, Code block, Picture and Link to a
  section. It opens only when the `/` text fills the whole line, so a `/` in a
  path stays text. It never opens in the title, in a code block or in a locked
  pad. On a phone, the list opens as a bottom sheet
  ([#251](https://github.com/docs-plus/docs.plus/issues/251)).

- **Command jump opens a place or one of your documents.** Press ⌘⇧K
  (Ctrl+Shift+K) on Home or in a pad, and press it again to close. Type to
  filter, then press Enter. The places depend on the page. They include
  History, the Settings tabs, Filter, Find in document, Notifications, New
  document and Demo. A signed-in person also sees the documents they own, by
  Last opened. Command jump never lists a document you only joined
  ([#254](https://github.com/docs-plus/docs.plus/issues/254)).

- **Share a file to docs.plus from the system share sheet.** The installed
  app takes Word (.docx), Markdown (.md, .markdown) and plain text (.txt)
  files. The file opens as a new document that you own. A signed-out person
  signs in first, and then the file opens. The `/receive` page shows the
  import, and it can offer Try again when the import fails. Chat Share now
  uses the system share sheet where the device has one.

- **Export asks where to save the file.** In a browser with a save picker,
  such as Chrome on a computer, Export opens it with a suggested file name.
  Cancel in the picker stops the export. On iOS, Export opens the share sheet.
  Other browsers download the file as before.

- **The pad has a skip link, and sheets hold the keyboard focus.** A **Skip to
  main content** button is the first Tab stop on a pad. It moves focus to the
  editor area. Most bottom sheets, and the TOC and history drawers, are
  now named dialogs. Escape closes them, and focus returns to the control
  that opened them.

- **Settings has a Report a problem row on a pad.** The row sits in the Open
  source group, after Report an issue. It shows only on a pad. It opens an
  email to the published contact address with the pad link. The email carries
  no document text, title or profile data.

### Changed

- **Live cursors use 90 % less of the server.** `hooks/guardProviderAwareness.ts`
  wraps the provider's awareness. It skips a `cursor` write equal to the
  stored value (`@tiptap/y-tiptap` 3.0.6+ re-sends it after every remote
  edit, [ueberdosis/y-tiptap#55](https://github.com/ueberdosis/y-tiptap/issues/55)),
  and skips re-sending awareness the provider just received
  (`@hocuspocus/provider` 3.x; fixed upstream in 4.5.0). In a local test
  with 40 browser editors, WebSocket CPU fell from 33.0 % to 3.1 % per
  replica (−90 %), and cursor messages fell 1,153× (−99 %). Edit latency did
  not change.
- **/privacy names Resend as the email provider.** Resend sends sign-in,
  notification and digest mail. Supabase sends sign-in links through Resend.
  A new "Where mail data goes" section says that Resend sends from Ireland
  and stores mail data in the United States. It says that the mail carries
  short extracts of document and chat text, and it names the transfer
  safeguards. Resend keeps sent mail and the mail logs for 30 days.
  `LEGAL_UPDATED` is now 12 October 2026 ([#424](https://github.com/docs-plus/docs.plus/issues/424), [#425](https://github.com/docs-plus/docs.plus/issues/425)).
- **Every click menu now works like the right-click menus.** The Documents ⋮
  menu in Settings and on Home has four groups. They are Open in new tab and
  Copy link; Rename, Duplicate and Favorite; Private and Read-only; and Delete.
  Private and Read-only are check rows inside the menu. The image viewer's ⋯
  menu, the toolbar list menus and the media toolbar ⋯ use the same menu rows.
  They take arrow keys and Escape, and show a visible keyboard focus ring. On
  a phone, these menus open the standard bottom sheet. Toolbar overflow
  buttons show ⋯, and row menus show ⋮ ([#391](https://github.com/docs-plus/docs.plus/issues/391)).

- **The heading chat button shows while the pointer is over its section.** On
  a desktop, the button shows anywhere over the heading and the blocks under
  it. A block under a nested heading shows only that heading's button. The
  button leaves when the pointer leaves the section or the document sheet
  ([#372](https://github.com/docs-plus/docs.plus/issues/372)).
- **One order for the chat message menus.** The hover ⋯ menu now lists Copy
  link, Download, Copy to doc, Edit and Delete in the same order as the
  right-click menu. Screen readers no longer read the "seen" footer as a
  disabled action. On a phone, the long-press menu has 44px rows and closes
  with Escape.
- **Open the TOC and chat menus from the keyboard.** Press Shift+F10 or
  the Menu key on a focused TOC row, or on a link in a message. The menu
  opens at that item, with its first row focused. Screen readers name the
  menus "Section options" and "Message options". In the TOC menu, Delete
  section loses its info icon, and Chat room uses the default row colour. A
  right-click on the TOC header or on empty chat space now shows the
  browser's own menu ([#391](https://github.com/docs-plus/docs.plus/issues/391)).

- **An empty line's hint now shows only its heading chain.** It no longer ends
  with `> Write here`. Every pad hint and the Title hint use one grey, a little
  darker than before. That grey passes 4.5:1 contrast in every theme. The chat
  composer hint does not change.

- **Settings → Documents shows Trash only when the trash holds a document.**
  When the last document leaves the trash, the list comes back.

- **One Time zone field.** Each zone reads like "(UTC+03:30) Tehran", and you
  can search by city or country. When the saved zone is not this device's
  zone, **Use this device's time zone** sets it back.

- Notification settings are now private to your account.

- **The app has one calmer, consistent look.** Sign-in, app consent, access
  gates and error pages share one card, with a clear title and one main
  action. Every confirmation uses one dialog, with Cancel first and the action
  last. Dialogs, menus and phone sheets now look and behave the same. Labels,
  hints and links are easier to read, with stronger contrast in every theme.
  Form fields show a label above, help below and a clear error. Empty lists,
  loading states and notices share one look. Screen readers and keyboards get
  better names, roles and focus rings. Emails have readable text contrast, and
  the admin dashboard theme now matches the app.

- The share card is wider, with the new QR code on the left. Hover the code
  to show a fullscreen button over a light blur. The card no longer shows the
  document name. The footer line says what anyone with the link can do, and
  the owner sees Change.

- **History marks a connected app's version.** A version an MCP tool wrote
  shows a "Connected app" badge, and its writers note says the writers were
  not recorded.

- `useVoiceRecorder` takes `onSend` and returns `sendPreview` and `discard`,
  not `onAttach`, `confirmAttach`, and three reset paths. `useSendVoiceWhenReady`
  sends a released note once its tile is ready. `addFiles` returns the ids it
  queued and creates each row before its upload starts. `MessageMediaItem`
  gains `duration` and `waveform`, which `readAudioShape` sets for voice notes.
  The pure `stepVoiceNote` (`MessageComposer/helpers/stepVoiceNote.ts`) now
  owns every voice transition. It returns the next state and a list of
  effects, and `useVoiceRecorder` runs them in order inside `dispatch`. A
  `VoiceMicRequest` object tracks each microphone request, so `startHold` and
  `startLockedFromMenu` are synchronous. The hook no longer returns
  `elapsedMs` or `isActive`. The overlay helpers
  `registerComposerVoiceStop` and `stopComposerVoiceRecording` are now
  `registerComposerVoiceDiscard` and `discardComposerVoiceNote`.

- `useComposerModeEdge` turns reply, edit and comment memory into one
  `ComposerModeEdge` per change: the new mode, `draftLoad` (`keep`, `fill` or
  `replace`) and `discardModeAdded`. Mount counts as an edge. The pure table
  is `composerModeEdgeAction`. `useComposerDraft` and
  `useComposerAttachmentLifecycle` read the edge, not the three memories. One
  behavior changes: a switch between reply and comment now deletes the
  uploads that the mode you leave added. Before, they stayed until the daily
  orphan cleanup.

- The sign-in form checks the email on rest-api, not on Next.

- The composer + menu is a dialog named Insert, with plain buttons and no
  menu roles.

- On a phone, the small composer controls grow to 44 px (`min-h-11 min-w-11`).
  Each attachment tile gets a 44 px remove button beside it.

- An own optimistic chat row carries `data-status` (`pending` or `failed`) on
  the card root. The status paints in the timestamp slot.

- `useResizeContainer` snaps the docked chat sash like `useTocResize`. Its
  modes are `open | drag | settle-to-min | settle-to-close`. Below 320 px the
  paint follows the pointer and the inner column fades. A release under
  `CHAT_SNAP_HEIGHT` (160) settles to 0, then calls `closeHeadingChatroom()`.
  A release from 160 to 320 settles back to 320. Both settles use
  `--motion-overlay-in`. Under reduced motion an abort writes 320 to
  `style.height` itself, because React skips a `paint` that is already 320.
  The stored height never goes below 320.
  `useSyncChatPanelHeight` replaces `useAdjustEditorSizeForChatRoom`. It writes
  `--chat-panel-height` on `.editor` before the tick rail paints.

- Copy success fades to a check through daisyUI `swap` / `swap-active`, not a
  keyed remount with `doc-region-in`. `CopyButton` drops its scale transition.
  A menu or sheet that closes after a copy holds for `COPY_FADE_HOLD_MS`
  (`MOTION_PANEL_MS × 2`) through `useCloseAfterHold`, and only after a
  successful copy. Documents ⋮ cancels that hold when another action runs. The
  chat `NotificationToggle` stacks its three icons by opacity and is disabled
  while an update is in flight. TOC Copy link, gallery copy and chat file-card
  copy stay hard cuts. In `LinkPreviewSheet`, Copy link wraps its `swap` in a
  `flex-1` span, because `.swap` centers its content. `useCopyHistoryVersionLink`
  runs on `useCopyToClipboard`, and `copyHistoryVersionLinkToClipboard` is gone.

- `useVersionRestore` returns `allowRestore`: a profile and no editing lock
  (`selectDocumentEditingLocked`), the same gates as `history.revert`. Without
  it the Restore control is hidden and an open confirm closes. The "Sign in to
  restore a version." toast is gone.

- Every chat message menu renders `MessageActionMenuList`: right-click, hover
  ⋯ and long press. The titles live once, in `useMessageActionMenuItems`:
  Copy link, Copy to doc, Edit and Delete. Copy link no longer becomes Share
  message link on a message with files. Edit sits above Delete in every menu.
  `MessageActionMenuItem` and `MessageActionMenuItemId` live in
  `MessageCard/hooks/messageActionMenu.ts`. Chat confirms open through
  `GlobalDialog`, and the chat room has no dialog host of its own.

- Editors send far fewer cursor updates. An unchanged cursor is no longer sent
  again after each remote edit, and a received cursor update is no longer
  sent back. Both come from upstream bugs (`@tiptap/y-tiptap` [#55](https://github.com/ueberdosis/y-tiptap/issues/55) and
  `@hocuspocus/provider` 3.x).

- On a phone, the Settings → Documents ⋮ menu opens the app's standard
  bottom sheet. Settings stays open behind it.
- Chat toolbar buttons show the app's tooltip. The close button reads
  "Close chat".
- A document with 4 members shows all 4 faces. Past 4, the row shows 3 faces
  and the count of the rest.

### Fixed

- **A phone no longer offers link edits on a read-only document.** The link
  preview sheet hides Edit link and Remove link there, as the desktop popover
  already did. Open and Copy link stay.

- **The pad loading skeleton matches the loaded pad.** The document bones stay
  inside the sheet. The TOC skeleton draws thin title lines on the
  real row positions, with nest rails, instead of filled slabs. The signed-out
  header shows History and Theme bones. On a phone, the page floor keeps its
  colour through the load ([#463](https://github.com/docs-plus/docs.plus/issues/463)).

- **Chat, panels and popovers share one skeleton look.** Text bones are plain
  lines, not pills. The tab track bones show in every theme. The Filter,
  Document settings and Insert media loaders open with the real panel header,
  so the header does not move when the panel loads. The link preview loader
  uses the house skeleton ([#464](https://github.com/docs-plus/docs.plus/issues/464)).

- **History, link pickers and the TOC preview load in place.** The
  History sidebar and its Authors tab show bones in the real row positions.
  The History toolbar keeps its copy-link button and shows bones for the
  version text. Show older versions shows a spinner and sends one request.
  The TOC preview card uses the real paddings and does not open when a
  section has nothing to show. The link preview, the mobile Link sheet, the
  link suggestions and Command jump show bone rows like their loaded rows.
  An upload left unfinished by an earlier session now says so, with Remove,
  instead of a spinner that never ends ([#463](https://github.com/docs-plus/docs.plus/issues/463), [#464](https://github.com/docs-plus/docs.plus/issues/464)).

- **Chat media and emoji keep their place while they load.** A feed image
  keeps its bone until the image has loaded, and mosaic bones have square
  corners. The audio bar, the file card copy slot and the lightbox slides load
  at their real size. Emoji-only messages and reaction pills keep their size
  before the emoji paints. The reaction sheet holds the picker height. The
  emoji-mart picker and its data no longer load with the app shell, because
  the picker loads them in its own chunk. Comment embed previews load on the
  real line sizes and gaps, and a failed stacked preview shows the image tile
  ([#463](https://github.com/docs-plus/docs.plus/issues/463), [#464](https://github.com/docs-plus/docs.plus/issues/464)).
- **The chat loaders match the loaded chat.** Feed bones sit where the
  avatars, names and lines land, with no tinted panel. The day separator
  keeps its two hairlines. The composer skeleton draws the placeholder line,
  not a filled field. A non-member sees the Join bar as soon as the channel
  loads. The breadcrumb keeps its real chevron and ends on a deleted heading.
  Participants show at once. The notification toggle shows a bone while it
  reads its state. A live message from another person now shows its author's
  name. A jump to a reply, a pin or the latest messages shows a spinner while
  it loads ([#464](https://github.com/docs-plus/docs.plus/issues/464)).
- **Settings loaders match the loaded settings.** The Settings skeleton shows
  the tab that will open, so the toolbar opens on Documents bones. With a
  named tab, a phone shows that tab's pane. Each section skeleton draws the
  real cards, headers, fields and rows, including your saved links and
  sign-in methods. Document settings opens its loader with the first card
  open and the same rows that the panel will show. Trash, the people list and
  the profile dialog keep their real line heights. The push and Follow
  switches show a bone while their state loads. Try again shows that it is
  busy while it reloads. The Documents list dims while it reloads, also with
  reduced motion on ([#463](https://github.com/docs-plus/docs.plus/issues/463), [#464](https://github.com/docs-plus/docs.plus/issues/464)).
- **Panel loaders match the loaded panels.** The Bookmarks and Notifications
  loaders keep the real body height, so the popover does not jump when the
  feed loads. Feed card bones keep the real preview frame and a slot for the
  Copy link button. The Notifications loader shows Mark all read only when
  you have unread notifications. A bookmark image shows a bone of the thumb
  size while its link loads, and offers a retry if the link fails. The Filter
  and Insert media loaders use the real body padding, and Insert media no
  longer draws a drop zone ([#463](https://github.com/docs-plus/docs.plus/issues/463), [#464](https://github.com/docs-plus/docs.plus/issues/464)).
- **The phone TOC drawer shows its frame while the pad loads.** Before
  the first sync, an opened drawer showed only the dimmed page. It now shows
  the header, the document title, the footer and TOC bones at the phone
  row size. Find stays disabled until the editor is ready. Bookmarks no
  longer pops into the footer late for a signed-in user. On a computer, the
  TOC no longer fades in after its bones ([#463](https://github.com/docs-plus/docs.plus/issues/463)).

- **The pad skeleton is in the first page load again.** The page shows the
  loading skeleton before any script runs. The skeleton header and toolbar
  now match the loaded ones control for control. The loaded header, the Edit
  button and the document no longer fade in when the skeleton leaves. A
  signed-in reader no longer sees Sign in while the profile loads; the avatar
  slot holds a round bone ([#463](https://github.com/docs-plus/docs.plus/issues/463), [#464](https://github.com/docs-plus/docs.plus/issues/464)).

- **The Add link form takes your typing at once.** After you select text and
  press the toolbar link button, the URL field has focus, so the first letter
  you type lands there ([#366](https://github.com/docs-plus/docs.plus/issues/366)).

- TOC rows of one heading level now start their titles at the same place.
  A heading with no subheadings keeps an empty space where the fold arrow
  sits, so it no longer shifts left. This holds in the desktop TOC and in
  the phone TOC. The fold arrow now tells screen readers whether the
  section is open ([#373](https://github.com/docs-plus/docs.plus/issues/373)).
- **Clear formatting keeps headings, Block style and links.** It removes text
  styles only: bold, italic, underline, strike, inline code, highlight,
  superscript and subscript. With no selection it changes no text, and the
  next text you type is plain. Before, a caret in a heading turned the heading
  into normal text, so its section, TOC row and chat went away. The button
  is off when there is nothing to clear. `⌘\` (`Ctrl+\` on Windows and Linux)
  runs it too. The chat composer has the same control at the end of its
  format bar ([#392](https://github.com/docs-plus/docs.plus/issues/392)).
- The bell now counts account-wide alerts, such as a failed email delivery, in
  every document. The count updates live when one arrives.
- On a phone, Undo and Redo are disabled when there is nothing to undo or redo.
- **Contact support** on the sign-in error page sends an email to the published
  contact address. It used to open a public document named "support".
- On a phone, Back after View in the bookmark or notification sheet takes one
  press. It used to take two.
- Enter that confirms an input-method (IME) candidate no longer saves a
  half-typed rename.
- An empty heading in the TOC has a name for screen readers, such as
  "Heading 2".

- Two plain paragraphs sit 0.25em apart, so short lines under a heading read as
  one block. Headings, subtitle, lists, tables, code and quotes keep the 0.75em
  gap.

- Headings of the same level in one section always share one size. Before, a
  section move, a new heading, a paste, undo or a remote edit could drop the
  size. The heading then fell back to a fixed default.
- Heading sizes run from 24pt to 14pt, and the document title takes no rank.
  Six levels in one section sit 2pt apart. The smallest heading is 14pt, so a
  short label heading no longer looks like 12pt body text.

- A heading inside a quote or a table now uses the same 24pt to 14pt range.
  Before, a small one there could look smaller than body text ([#369](https://github.com/docs-plus/docs.plus/issues/369)).
- Backspace or Delete on an empty line between two lists of the same type
  joins them into one list. A nested Delete no longer moves the empty line into
  a list item. Lists of different types lose the line but stay apart.

- The share card copies the clean document link. It used to copy the address
  bar, so heading, chat and filter parameters went out with the link.
- The share card says "Anyone with the link can edit" unless the document is
  Read-only. It used to say "view" for every public document.
- Share links encode the document URL, so a Facebook, X, LinkedIn, Reddit or
  Email link keeps the whole address. Links that open a new tab now say so to
  screen readers.
- Screen readers hear "Link copied" in the share card. The card body scrolls at
  400% zoom, so no share link is cut off.

- A chat notification from another pad opens that pad at the message.
- Signed-in REST replies never enter the service worker cache.
- Title and description saves made offline queue, then replay in order.
- The Share, Make private and Sign out dialogs have accessible names.

- `_chat-editor.scss` drops its unlayered `touch-action: manipulation` rule on
  `.composer-bar__actions .btn`. It overrode the mic's layered `touch-none`.

- The typing keyframe never ran. `.animate-badge-entry` came after
  `.avatar-typing` with the same specificity, so it won `animation`. A combined
  rule now plays both.

- `useChannelMessages` set `newestSeqRef` to null for an empty first window.
  The realtime drain reads null as "not loaded", so the first echo never
  merged. An empty first window now sets 0.

- `useJumpTo` waits until the new window lands. A send far from the tail
  appended into the old window, and the landing dropped the optimistic row.

- The desktop composer skeleton matches the loaded composer's geometry. A
  channel load error renders no composer and no skeleton.

- The composer input has no positive `tabindex`. Inline code and the mobile
  format grid show their active state.

- The composer link dialog opens and closes on the dialog motion tokens
  (`MOTION_DIALOG_IN_MS` / `MOTION_DIALOG_OUT_MS`).

- An ownerless Pad title stays editable after the metadata fetch. A missing
  or empty `ownerId` is open. The control waits for `documentId` so a
  pre-sync row does not flash as editable.

- A live chat notice used to say "someone" because a realtime INSERT has
  no users join. The chip now uses the snapshot username until that join
  is present.

- A refused history watch no longer strands compare mode or the URL. A
  refused compare watch with no base leaves compare mode. A refused view
  watch points `#history?version=` back at the version the editor shows.

- A composer that mounts in comment mode loads the saved draft. Before, it
  skipped the load, and the comment send then deleted the draft. Draft tiles
  now hydrate in comment mode, but comment files never enter the saved
  draft. `useComposerAttachmentDraft` splits `skipDraft` into `skipHydrate`
  and `skipWrite`. A send reads the live mode after the storage probe, so an
  edit or comment started during the probe keeps the editor.

- A send with files calls `releaseSentAttachments` on the active attachment
  list before its first `await`. Before, a reply, comment or edit that ended
  during the storage probe deleted uploads the send still named. The message
  was then refused or showed a broken tile. Escape during an edit send did
  the same through `cancelEditAttachments`. A failed probe or a failed edit
  returns the files to the list they left.

- The mic hold listeners in `ComposerPrimaryAction` follow the pressing
  pointer only, so a second finger no longer moves or ends the hold.
  `recorder.onstop` clears the timers and live levels, so a recorder that
  stops on its own leaks nothing. A first microphone denial after an early
  release now shows the error toast.

- A chat sash drag in `useResizeContainer` starts from `offsetHeight`, not
  `clientHeight`, so a click no longer shrinks the panel by its 1px
  `border-t`.

- The hover ⋯ menu Copy link is a `<button type="button">`. The `<a>` had no
  `href`, so it had no button role and no keyboard activation.

- `MobilePadTitle` and `DocumentSettingsPanel` send `slug` with their
  `useUpdateDocMetadata` saves, as `DocTitle` already did. A first save on a
  never-persisted draft then creates the row under the URL slug, not under
  `slugify(title)`.

- The `Highlight` extension declares a `color` attribute. It parses
  `data-color` or the inline background colour, and renders both. Upstream
  adds `color` only with `multicolor` on, so a stored highlight lost its
  colour.

- A visitor who pastes or uploads media, imports or exports sees the sign-in
  dialog. It used to send the request, which failed.
- Heading faces in the TOC no longer go blank after someone leaves.
- The header face count leaves out people who left.
- Remote carets set their color and avatar through checked values. An avatar
  loads only from the profile storage bucket or a Google profile host.

- Chat closes when you switch to another document. It used to stay open and
  show the old document's room.
- On a phone, Back after a document switch with chat open takes one press. It
  used to take two.
- On a wide screen, small dropdowns, such as the documents sort, are 32px
  tall. The small size was never built, so they showed at full size.
- Grid previews in Settings → Documents keep their 4:3 shape. A long first
  page no longer stretches the band.
- In a segmented control, such as the list and grid toggle, the selected
  segment shows its whole border.

- **Push recovers on a signed-in load.** `refreshSubscriptionIfNeeded` saves
  the subscription again at most once a day and never unsubscribes a working
  subscription. It restores a missing subscription when push was on for this
  device, so a subscription the browser replaced is saved at once. It
  subscribes again when the VAPID key changed. The old refresh
  ran every 30 days and unsubscribed first, so it could break a working
  subscription
  ([#417](https://github.com/docs-plus/docs.plus/issues/417)).
- **Sign-out unregisters this device's push subscription first.**
  `useSignOut` calls `unregisterPushSubscription` before `signOut()` when
  notification permission is granted, because the RPC needs a live session. The next person on this browser no longer
  gets the old account's pushes
  ([#417](https://github.com/docs-plus/docs.plus/issues/417)).
- **Every push shows a notification.** A bad or empty payload still shows a
  generic notification, because Chrome can revoke a subscription that shows
  nothing. Every server type has a title,
  `content_change` and `system_alert` included
  ([#417](https://github.com/docs-plus/docs.plus/issues/417)).

### Security

- **A heading chat belongs to its own document.** The chat opens the channel
  row that holds this document and this heading, never a row found by id
  alone. So a copy of a document starts with empty heading chats, and a row
  that another document made never opens here. A chat link opens a channel of
  this document, or a heading of this document, and nothing else. A new
  channel takes a server id, not the heading's toc-id. Old chats keep their
  history, links, unread badges and media
  ([#402](https://github.com/docs-plus/docs.plus/issues/402)).
- **A highlight colour is a hex or numeric `rgb()` value, or nothing.**
  `Highlight` checks `color` on parse and on render, because stored marks and
  Yjs updates skip parse. Document content can no longer add CSS to the page
  ([#399](https://github.com/docs-plus/docs.plus/issues/399)).
- **`docTitle` is a refetch signal.** The relay has no access check, so the
  signal carries no text. `useYdocAndProvider` routes it to
  `onDocTitleStateless` in `utils/titleWrite.ts`, which fetches the title over
  REST. One fetch runs at a time, with a 2 s gap before a rerun
  ([#406](https://github.com/docs-plus/docs.plus/issues/406)).
- **The sign-in error page never shows text from the URL.** `proxy.ts`
  forwards `error_code` only. `/auth/error` shows fixed copy: one message for
  `otp_expired`, and one for every other code
  ([#411](https://github.com/docs-plus/docs.plus/issues/411)).
- **A notification click opens same-origin URLs only.** The service worker
  opens `/` for any other `action_url`
  ([#417](https://github.com/docs-plus/docs.plus/issues/417)).
- **Document page props carry no access token.** `documentServerSideProps`
  sends `isAuthed` in its place, and the WS `token` callback reads
  `getSession()` only. The service worker caches page props, and its header
  rule cannot see a token in a body
  ([#429](https://github.com/docs-plus/docs.plus/issues/429)).
- **Sign-out clears chat drafts and the old document keys.** Once
  `signOut()` leaves no session, `useSignOut` awaits `clearAllComposerDrafts()`.
  It cancels queued draft writes first, so the pagehide flush cannot write one
  back. Sign-out also removes the unused `docId`, `padName`, `slug` and
  `title` keys, and `useDocumentMetadata` is deleted
  ([#444](https://github.com/docs-plus/docs.plus/issues/444)).
- **A live chat message takes its author's avatar from the profile, not from
  presence.** Any client can send a presence payload. A forged one could change
  the avatar on another user's live messages, and the name and avatar in the
  media gallery. Both now read the profile. One request serves every
  message by that author
  ([#428](https://github.com/docs-plus/docs.plus/issues/428)).
- **A paste or a channel row can no longer crash a document page.** Pasted
  HTML never creates an upload placeholder, and an unknown file type shows the
  image icon. The heading unread sync no longer builds a selector from a
  channel row ([#436](https://github.com/docs-plus/docs.plus/issues/436)).
- **A new document link comes from a cryptographic random source.** `/new`,
  the `new.` host, the home page and shared files make an 11-character link
  that nobody can predict and claim first
  ([#442](https://github.com/docs-plus/docs.plus/issues/442)).
- **New profile photos cannot be SVG.** The `user_avatars` and
  `channel_avatars` buckets accept JPEG, PNG, GIF and WebP only. Settings
  converts other images, or shows an error
  ([#431](https://github.com/docs-plus/docs.plus/issues/431)).
- **The profile read no longer asks for online status or last-active time.**
  The status heartbeat still writes `status` and does not read it back.
  Deploy this at least 24 hours before the Supabase migration. Otherwise, an
  older open tab fails to sign in
  ([#434](https://github.com/docs-plus/docs.plus/issues/434)).

### Removed

- Next routes for Validate, Status, and Confirm. The service worker no longer
  writes user status.

- `latestSnapshot` on the `history.list` wire type, and `latestSnapshot` /
  `setLatestSnapshot` in the history store. A failed watch no longer tries to
  hydrate from it. The list carries no document bytes.

- `useJumpTo` jumps to the present only. `JumpTarget` and the `jumpTo` field
  on `ChatroomContextValue` are gone. `snapToPresent` is the one caller.

- Five `window.__chatTestApi` hooks that no spec used: `currentTailSeq`,
  `lastSeenSeq`, `jumpToPresent`, `revealFeedSpoiler` and
  `isFeedSpoilerRevealed`.

- The "No more notifications" and "No more bookmarks" lines at the end of
  each list.

### Internal

- Add `uqr` and `components/ui/QrCode.tsx`. The QR ink uses three fixed
  tokens, `--qr-plate`, `--qr-ink` and `--qr-eye`, in every theme.
  `PresentQrCode.tsx` owns the Present `<dialog>`, full screen and focus
  return. `documentSettingsOpenRequest` opens the toolbar Document settings
  popover from the share card.

- Tab close holds the JWT in a ref and PATCHes `users` with keepalive.

- Chat stores and broadcast payloads have real types, not `any`. The unused
  typing map, the dead pin listener, and dead composer code are gone. The
  composer `ToolbarButton` takes a plain `isActive`. `SignInToJoinChannel`,
  the `setWorkspaceSetting` and `clearMemoryStates` store setters, and the
  unused `workspaceId` and `workspaceBroadcaster` fields are gone too.
  `ChatMediaUploadRunner` no longer appends a missing row, because `addFiles`
  creates each row first. `ChatList` drops its unused `channelId` prop and its
  `as any` casts.

- The desktop emoji picker no longer re-renders on every chat store change.

- The chat agent docs and the design system match the code again.

- A failed service-worker update check is no longer reported. The current
  worker stays in control, and the next check retries.

- `Select` drops its `color` prop and the `SelectColor` type.
  `selectSizeClassName` maps each size to a literal class, and
  `SearchableSelect` uses it too.

- `destroyChatRoomForHistory` is now `closeOpenChatRoom`. `DocumentPage`
  calls it on a document switch. `TabbedPanelBody` drops `endMessage`.

- `BottomSheet` mounts into the `mountPoint` its sheet data names, and holds
  it through the close tween. A registry entry can set `escapeKey: false`.
  The phone Documents ⋮ is the `documentRowMenu` sheet.

- Documents list cache writes reach every list of the user: each scope,
  search and sort.

## [2.0.1] — 2026-08-31

This package shared `2.0.1` with hocuspocus. The product notes are in the
[root CHANGELOG](../../CHANGELOG.md#201--2026-08-31).
