# Changelog

All notable changes to `@docs.plus/extension-hypermultimedia` are documented
here. Entries from 2.0.0 onward follow
[Keep a Changelog](https://keepachangelog.com); earlier entries use the
historical Conventional Commits format. The project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [2.5.0] — 2026-12-30

### Highlights

- Markdown import now always gives a valid document for media. Before, a collaborative editor could
  delete the paragraph around the media, with its text ([#981](https://github.com/docs-plus/docs.plus/issues/981)).

### Changed

- Markdown import moves media out of sentences, headings, bold text and links into its own block.
  The text around it stays, in order. A list item that starts with media gets an empty first
  paragraph ([#981](https://github.com/docs-plus/docs.plus/issues/981)).
- With `@tiptap/markdown` before 3.35.3, all editors and the app share one `marked`. A direct
  `marked.parse()` call now throws for any text that holds `![`. Before, it threw only for typed
  media. The [import guide](docs/paste-and-import.md#media-beside-other-content) gives the fix.
- Markdown export handles unusual whitespace in a caption faster.

### Fixed

- Importing `![youtube](…)`, or any other typed media, put the block node inside a paragraph, which
  the schema forbids. `setContent` stayed silent, and `insertContent` threw. In a collaborative
  editor, the next client deleted that paragraph. Text already lost does not come back
  ([#981](https://github.com/docs-plus/docs.plus/issues/981)).
- After X's script failed once, each later X post stayed hidden for 10 seconds, and the page never
  asked for the script again. Now a later post shows its link at once and asks for the script again
  ([#1000](https://github.com/docs-plus/docs.plus/issues/1000)).
- The first X post of a visit kept its closed editor in memory. Now the script tag holds no editor
  ([#1000](https://github.com/docs-plus/docs.plus/issues/1000)).
- The first X post now waits at most 10 seconds for the script, and then shows its link. Before, it
  had no time limit ([#1000](https://github.com/docs-plus/docs.plus/issues/1000)).

### Documentation

- The README links to the [Extension Lab](https://lab.docs.plus/hypermultimedia/), where you can try the package live.
- The import guide says where media goes beside other content, what a task item needs, and how to
  use only some of the nodes.
- The migration guide has a section for 2.4.0 to 2.5.0.
- Three new caveats cover media beside text, media in a task item, and a linked image with
  `Image: false` ([#985](https://github.com/docs-plus/docs.plus/issues/985)).
- A new caveat covers an image without a size, which is stretched to 320 × 240. This is not new in
  2.5.0, and it is not fixed yet ([#1005](https://github.com/docs-plus/docs.plus/issues/1005)).

### Internal

- Raised `starterKitAppGz` in `scripts/bench/bytes-budget.json` from `37,190 B` to `37,930 B`. The
  Markdown fix adds 733 B gzip to a StarterKit app ([#981](https://github.com/docs-plus/docs.plus/issues/981)).

## [2.4.0] — 2026-12-11

### Added

- Added an **Alt text** action (`alt-text`) in the image node's `…` More actions overflow menu
  (`NODE_ACTION_RECIPES.image`), backed by `createAltTextPopover` / `openAltTextPopover` and the
  `altTextPopover` kit slot, allowing users to edit or clear image `alt` text in one undoable
  transaction with Markdown export round-trip support
  ([#798](https://github.com/docs-plus/docs.plus/issues/798)).

### Fixed

- Iframe embed node views write host `HTMLAttributes` (such as `loading="lazy"`) and `referrerpolicy` before `src`, so off-screen embeds defer loading ([#734](https://github.com/docs-plus/docs.plus/issues/734)).
- Preserved `video` and `audio` `controls: false` across HTML export, `setContent`, and copy/paste by omitting the native `controls` attribute and emitting `data-controls="false"`. Parsed `controls`, `autoplay`, `loop`, and `muted` into real booleans and synced `muted` onto live media elements ([#717](https://github.com/docs-plus/docs.plus/issues/717)).
- Degraded Markdown lines for disabled media nodes to plain links instead of broken `image` nodes or leaked `{…}` options ([#716](https://github.com/docs-plus/docs.plus/issues/716)). Schemas without a link mark render plain URL text, and unsafe destinations stay plain text.
- Synced `updatedNode.attrs.alt` to the live `<img>` DOM attribute inside `createImageNodeView`'s
  `update()` handler so editing or undoing image `alt` text updates the rendered element in place
  without a reload ([#798](https://github.com/docs-plus/docs.plus/issues/798)).

### Security

- Replaced the backtracking image-URL regex in `isImageUrl` with WHATWG `URL` parsing and an
  anchored extension check, replaced overlapping wildcards in `inputRegex` with linear character
  classes, excluded `data:image/svg+xml` in `isImageUrl`, gated `Image.parseHTML` and
  `HyperImagePastePlugin` through `isSafeMediaSrc`, and escaped backslashes alongside brackets
  when serializing image alt text to Markdown.
- Unified host `HTMLAttributes` sanitization in `src/utils/mediaNodeDom.ts` (blocking `on*`,
  `srcdoc`, `formaction`, and `xlink:href` across `Image`, `X`, HTML media, and iframe embed
  renderers and node views, writing `src` last on live `<img>` elements) and gated `Video` `poster`
  attributes through `isSafeMediaSrc`.

### Changed

- Raised `@tiptap/core` and `@tiptap/pm` peer dependency floors from `^3.32.2` to `^3.33.1`
  ([#701](https://github.com/docs-plus/docs.plus/issues/701)). `@tiptap/core` declares `^3.33.1`
  directly instead of pinning through the workspace catalog
  ([#723](https://github.com/docs-plus/docs.plus/issues/723)).

### Internal

- Added a gzip byte-budget bench (`scripts/bench/`) wired into PR CI (`starterKitAppGz`:
  `36,075 B`; `helperOnlyGz` is deferred until pure annotations opt-in)
  ([#784](https://github.com/docs-plus/docs.plus/issues/784)).
- `typecheck` runs `bun check --no-script`, not `tsc --noEmit`
  ([#794](https://github.com/docs-plus/docs.plus/issues/794)).

## [2.3.0] — 2026-11-09

### Highlights

- **Media through Markdown.** Every media node keeps its caption in the title slot. Its size and placement ride an option block: `![video](src "Caption"){width=800}`. So do the `video`, `audio` and `x` player options.
- **Captions through HTML.** A captioned node of any of the nine kinds renders a `<figure data-hm-figure>` with a `<figcaption>`, so a copied caption survives.
- **Clear load errors.** A failed image names its site, and every failed media says what failed, in place of "Could not load media".
- **Pasted images stay.** An `<img>` whose `src` has no file extension now survives paste and HTML import.
- **Upgrading from 2.2.0.** No export or option was removed, but the Markdown and HTML output changed. The first entry under Changed lists each change. [Upgrading from 2.2.0](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-hypermultimedia/docs/migration.md#upgrading-from-220) says what to check.

### Added

- Markdown carries the media caption in the CommonMark title slot, on all nine nodes, both ways: `![youtube](src "My caption")` ([#244](https://github.com/docs-plus/docs.plus/issues/244)). Before, Markdown dropped every caption. An image title now reads into the caption.
- Markdown carries layout in an option block after the closing parenthesis: `![youtube](src){width=800 float=right}`. The keys are `width`, `height`, `display`, `float`, `clear`, `margin` and `justify-content`. `image` takes the same block, without `justify-content`. `x` takes it without `width` and `height`. Import reads `justifyContent` too ([#244](https://github.com/docs-plus/docs.plus/issues/244)).
- The option block carries player options. `video` takes `controls`, `autoplay`, `loop`, `muted`, `preload` and `poster`. `audio` takes the same keys except `poster`. `x` takes `maxwidth`, `theme`, `lang`, `hide_media` and `hide_thread` ([#244](https://github.com/docs-plus/docs.plus/issues/244)).
- Import drops an unknown key, and a value that fails its check. `poster` passes the same scheme gate as `src`. Export runs every value through the same checks ([#244](https://github.com/docs-plus/docs.plus/issues/244)).
- `MediaLoadingShellContext` gains an optional `sourceHost` field. The built-in shell names that site under the error message ([#637](https://github.com/docs-plus/docs.plus/issues/637)).

### Changed

- **Upgrading from 2.2.0.** No export or option was removed. Check these if your app reads our Markdown or HTML, or depends on the old behaviour. Each one has its own entry in this release:
  - The `@tiptap/core` and `@tiptap/pm` peer floor is now `^3.32.2`.
  - Markdown export writes the caption in the title slot, and the options in a `{…}` block after the `)`.
  - Markdown export leaves out a value equal to the writer's node default. A reader with other node options fills in its own default.
  - Markdown export writes `(` in a `src` as `%28`.
  - Markdown import reads an image title as a visible caption.
  - Markdown import stores the canonical `src` for `x` and `spotify`, not the URL as written.
  - A captioned node other than `image` renders inside `<figure data-hm-figure>`. The figure takes the clear and margin, and the float when the node is floated. An `x` figure takes none.
  - The `youtube`, `vimeo`, `spotify` and `loom` iframes carry no `allowfullscreen` attribute. Fullscreen lives in `allow`.
  - An `<img>` whose `src` has no file extension now imports from HTML.
  - The error text "Could not load media" is gone, and the stylesheet hides a failed `<img>`.
- **Markdown export writes the option block, and only for a value that differs from the node default** ([#244](https://github.com/docs-plus/docs.plus/issues/244)). A `video` at 640 × 480 now exports as `![video](src)`. A resized one exports as `![video](src){width=400 height=300}`, where it wrote `![video](src width=400 height=300)` before. Import still reads the old in-parenthesis form. A parser of your own that reads our old export needs the new form. See [Migrating to the option block](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-hypermultimedia/docs/migration.md#migrating-to-the-markdown-option-block).
- Markdown export writes both `(` and `)` in a `src` as `%28` and `%29`. Before, only `)` was encoded, so an unbalanced `(` broke the image on import ([#244](https://github.com/docs-plus/docs.plus/issues/244)).
- The `@tiptap/core` and `@tiptap/pm` peer floor is now `^3.32.2`. It was `^3.31.3`.
- A popover from the media toolbar, `openMediaPopover` or `openToolbarPopover` reads its Tab cycle on each Tab. So a control that renders after it opens joins the cycle.
- A failed image shows "Couldn’t load this image" and a second line that names the site, for example "From picsum.photos. The link may be broken." The broken-image glyph is hidden. Other media show "Couldn’t load this video", "…audio" or "…embed". Before, every kind showed "Could not load media" ([#637](https://github.com/docs-plus/docs.plus/issues/637)). A custom shell with no `.hm-loading-shell__message` element gets the new text in its `aria-label`. For an image, the label also names the site.

### Fixed

- A Spotify track imported from Markdown now gets the 152 px track height, as a pasted track does. Before, it rendered 352 px tall. Import also stores the canonical share URL ([#244](https://github.com/docs-plus/docs.plus/issues/244)).
- An X post imported from Markdown now stores the normalized `https://x.com/<user>/status/<id>` URL, as paste and `setX` do ([#244](https://github.com/docs-plus/docs.plus/issues/244)).
- An image alt that holds `[` survives Markdown export. Export now escapes `[` as well as `]` ([#244](https://github.com/docs-plus/docs.plus/issues/244)).
- An `<img>` whose `src` has no image file extension, such as `https://picsum.photos/id/1/200/100`, now survives paste and HTML import ([#637](https://github.com/docs-plus/docs.plus/issues/637)). Before, the image vanished with no warning. A bare URL pasted as text still needs an extension to become an image. Pasted web or email HTML can also carry tracking pixels with no extension; those now become image nodes too.
- Tab and Shift-Tab in a popover skip a control that cannot take focus: one that is disabled, inside `[inert]`, not rendered, or at `tabindex="-1"`. Before, Tab onto a disabled control left focus where it was. The popover engine is bundled, so this package gets the fix too.
- A caption on `video`, `audio`, `youtube`, `vimeo`, `soundcloud`, `spotify`, `loom` or `x` now survives HTML ([#244](https://github.com/docs-plus/docs.plus/issues/244)). Before, only `image` kept it, so clipboard copy and the toolbar Copy action dropped the text. A captioned node now renders as a `<figure data-hm-figure>` with a `<figcaption>`, and parses it back. For a floated media node, the `<figure>` takes the float, clear and margin, and the media element inside keeps its size. For a media node that is not floated, the `<figure>` takes the clear and margin, so a `margin: auto` media node stays centered. X writes no layout to HTML, so its `<figure>` has no placement. A node without a caption renders the same HTML as before.
- `youtube`, `vimeo`, `spotify` and `loom` iframes no longer make Chrome log "Allow attribute will take precedence over 'allowfullscreen'". Fullscreen now lives only in the `allow` list. `allowfullscreen: true` adds `fullscreen` there, and `false` removes it. Before, `getHTML()` and clipboard copy wrote `allowfullscreen="true"` beside an `allow` list that already named `fullscreen`. The live YouTube iframe also carried the legacy attribute. The YouTube `allow` default now names `fullscreen`. Old HTML with `allowfullscreen` still parses.

### Documentation

- The README Caveats list what Markdown drops, and `docs/api.md` Caveats name each dropped attribute.
- `docs/paste-and-import.md` documents the caption title slot and the option block, with every key and its values ([#244](https://github.com/docs-plus/docs.plus/issues/244)).
- `docs/migration.md` gains Upgrading from 2.2.0. It covers the Markdown option block and the other changes a host should check.
- `docs/paste-and-import.md` shows how to load `@tiptap/markdown`, and lists the defaults that export leaves out. It gives the old size form and the audio and video file extensions. The loading shell docs say that no option changes the error text.
- `docs/embeds.md` and the `youtube`, `vimeo`, `spotify` and `loom` READMEs say that fullscreen lives only in `allow`.
- `docs/resize-and-loading.md` and `docs/styling.md` document `sourceHost` and `.hm-loading-shell__detail` ([#637](https://github.com/docs-plus/docs.plus/issues/637)).
- The README and `docs/api.md` Caveats say the kit has no translation option. `docs/migration.md` shows how a custom shell shows its own error words, and why screen readers still hear English.
- The README peer line now names `^3.32.2`, the range the package publishes.
- On npm, the docs.plus badge now opens the docs.plus repository. Before, a click opened the badge image.
- The README says how to install the Tiptap peers and which YouTube URL forms an insert takes. It shows a JSON document with an image and a YouTube node. It warns that an insert in a new editor replaces leading media unless you call `focus('end')` first. The README and `docs/api.md` Caveats add two silent failures: that insert, and an audio or video URL with a query string, which Markdown imports as an image.
- `docs/paste-and-import.md` and `docs/migration.md` say the old size form needs `width=` before `height=`. They say an `image` token in that form imports as text. `docs/paste-and-import.md` says export escapes the caption for you and turns each line break into one space.
- `docs/migration.md` quotes the loading text and lists the six `ctx` fields. It says only `image` sets `sourceHost`. `docs/media-toolbar.md` no longer says Markdown drops the caption.

### Internal

- The bundled popover engine gains an optional `onRemove` callback on `createPopover`, which runs after the popover has left the DOM. This package does not use it, and its popovers behave as before.
- The linked-image spec ignores `img.ProseMirror-separator`. TipTap 3.32 inserts that zero-size image inside a link.
- The package `author` field and the `LICENSE` copyright line now name Harvey Marzban.

## [2.2.0] — 2026-10-22

No behaviour change; aligned to the family.

### Documentation

- The README links to the new Discord invite ([#480](https://github.com/docs-plus/docs.plus/issues/480)).
- The API and security docs name `isSafeMediaSrc`, the scheme gate ([#485](https://github.com/docs-plus/docs.plus/issues/485)).

## [2.1.0] — 2026-10-13

An earlier draft of this entry carried the date 2026-09-17. That draft was
never published to npm and never tagged. This entry replaces it and lists
every change since 2.0.0.

### Highlights

- A corner drag keeps the aspect ratio on `image`, `video`, `youtube`,
  `vimeo` and `loom`, as in Word, Google Docs and Notion.
- The `…` overflow menu is a keyboard menu. It uses the docs.plus menu row,
  and the Delete row has a divider before it and danger ink.
- No single key press deletes media. The first press next to media selects
  it, and the next press deletes it (#376).
- Hosts can import `isSafeMediaSrc` to check a media URL before they insert
  it.
- Unlisted Vimeo links keep their access hash through insertion and HTML
  round-trips.
- X fallback markup keeps the configured post options when oEmbed fails.

### Added

- `isSafeMediaSrc` is exported from the package entry. The docs.plus
  Markdown import uses it to refuse an unsafe URL before it creates a media
  node.
- `--hm-toolbar-danger` sets the Delete row ink in the overflow menu. The
  default is `light-dark(#dc2626, #f87171)`. See #391.
- `.media-toolbar__menu-divider` is a new class. It draws each separator in
  the overflow menu.
- The `…` button carries `aria-haspopup="menu"` and `aria-expanded`.
  `aria-expanded` is `true` while the menu is open and `false` otherwise.
- `openMediaPopover` takes an `onHide` callback. It runs when the popover
  hides, or when another popover replaces it.
- A selected media node shows a 1px frame in `--hm-resize-border` (#376).
  The frame is `.ProseMirror-selectednode > .hm-media-host::after`.
- A host that already styles `.ProseMirror-selectednode` now sees two frames.
  Drop one of them, or hide the kit frame with the selector above.

### Changed

- The `@tiptap/core` and `@tiptap/pm` peer range is now `^3.31.3`. It was
  `^3.22.3`.
- The `@floating-ui/dom` dependency is now `^1.8.0`. It was `^1.7.6`.
- Overflow menu rows match the docs.plus menu row: `8px 10px` padding, 14px
  text at weight 500, and 16px icons. The panel has `6px` padding and a
  `176px` minimum width. Submenu rows use the same values. A row with
  keyboard focus also shows a 2px `--hm-toolbar-active-fg` outline.
- Group labels in the overflow menu are sentence case, not uppercase.
- A submenu inside the overflow menu has no border, shadow or padding of its
  own, so the menu shows one frame.
- A divider now goes before the overflow row whose action `id` is
  `delete`, and that row uses danger ink. Both key on the id, not on the
  row's place. The built-in order puts Delete last.
- `dividerAfter` now draws a divider in the overflow menu too, not only in
  the inline bar.
- The overflow menu is `role="menu"`, with the name "More actions". The
  2.0.0 entry called this shell role-neutral. Action rows are `menuitem`, or
  `menuitemcheckbox` when the action declares `isActive`. Each submenu is a
  labelled group, and its pressed rows become `menuitemradio`, such as the X
  Size and Theme options. Rows carry `tabindex="-1"`.
- Rows inside the `…` menu now carry `aria-checked`, not `aria-pressed`. The
  2.0.0 entry said that toggle rows expose `aria-pressed`. To migrate, move a
  host selector or test on `[aria-pressed]` in that menu to
  `[aria-checked]`. The `--active` row classes did not change.
- Inline bar buttons and the inline submenu popovers, such as Align and
  Margin, keep `aria-pressed`.
- Arrow keys, `Home` and `End` move between rows, and a letter key jumps to
  the next row that starts with it. `Escape` closes the menu and returns
  focus to `…`. `Enter` or `Space` on `…` opens the menu on its first row.
  A row picked with `Enter` or `Space` also returns focus to `…`.
- A corner handle on `image`, `video`, `youtube`, `vimeo` and `loom` always
  keeps the aspect ratio. `Shift` no longer changes a resize. Side handles
  still resize one axis. See #379.
- On those five nodes, the `160` × `80` floor and the column width keep the
  ratio during a corner drag. When the column is too narrow for a floor at
  that ratio, the column wins.
- `audio`, `soundcloud` and `spotify` keep a free corner drag, because their
  players have a fixed height.
- The kit registers a `MediaDeleteKeys` keymap at priority 101 for Backspace
  and Delete. A host keymap for those keys at priority 100 or lower now runs
  after it next to media (#376).

### Fixed

- `Enter` on a button in the built-in media toolbar no longer edits the
  document. ProseMirror took the key, so the button never clicked. A toolbar
  from a custom `mediaToolbar` factory must stop these keys itself. See #391.
- Backspace no longer deletes a media node in one press (#376). In an empty
  line under media, the first Backspace removes the line and keeps the media.
  The caret stays after the media. The next Backspace selects the media, and
  one more deletes it.
- Delete works the same way forward. Media right after the caret is selected
  first, and the next Delete removes it.
- This holds for every media node, inline images included.
- The hover delete key now acts only while the editor has no focus. A focused
  editor's own keys select media first.
- Backspace or Delete on a focused row in a toolbar popover no longer deletes
  the media. This covers the `…` menu, the Align and Margin submenus, and
  Replace URL.
- X fallback markup keeps the theme, width, language, privacy, alignment and
  hidden-content options after an oEmbed failure.
- Unlisted Vimeo URLs keep the hash in their path through insertion and HTML
  round-trips. A hash in the query string still wins. This addresses
  [the standalone contribution](https://github.com/HMarzban/extension-hypermultimedia/pull/4).
- Iframe embeds no longer set `allowfullscreen` when `allow` already includes
  `fullscreen`. Chrome treats `allow` as the winner and warned on Vimeo, Loom
  and Spotify. YouTube still emits `allowfullscreen`, because its `allow`
  list does not include fullscreen.

### Documentation

- The README is a short start page. It covers why to use the package,
  install, a Quickstart that shows a result, the caveats that fail with no
  error, and common tasks.
- The full reference moved to `docs/` on GitHub: `api.md`, `embeds.md`,
  `media-toolbar.md`, `paste-and-import.md`, `resize-and-loading.md`,
  `styling.md`, `security.md` and `migration.md`.
- The install line leads with `npm install`. `pnpm`, `yarn` and `bun`
  follow on the next line.
- An **Open in StackBlitz** button runs the Quickstart in the browser.
  The app lives in `examples/vanilla`, and preflight fails when it drifts
  from the README.
- A "For AI coding agents" row points agents at this README as plain
  Markdown on jsDelivr.
- The README opens with a GIF: a pasted YouTube URL becomes a player, then
  a corner drag resizes it.
- The Quickstart image is a photo served from docs.plus.
- The image README and `docs/resize-and-loading.md` describe the corner rule
  for every resizable node. The keyboard shortcut table, now in
  `docs/api.md`, has no `Shift` row.
- `docs/media-toolbar.md` describes the overflow menu keys and roles, and
  the `delete` id contract for the divider and danger ink.
  `docs/styling.md` lists `--hm-toolbar-danger` and
  `.media-toolbar__menu-divider`.

### Internal

- `bun run docs:gif` re-records the README GIFs.
- The npm keyword `tiptap extension` is now `tiptap-extension`.

## [2.0.0] — 2026-08-11

First major release on the docs.plus alpha-v2 line. The kit fully retires
tippy.js and positions every surface with Floating UI. It renames node types to
camelCase, renames the Twitter node to X, and adds a Loom node. The kit rebuilds
the media toolbar around a declarative action registry, in the node's top-right
corner. Every media node gains an editable caption.

### Highlights

- **Floating UI engine.** Media toolbars and popovers render through
  `@docs.plus/floating-popover` (`@floating-ui/dom`) — tippy.js is gone.
- **Top-right media toolbar.** A declarative action registry drives an overlay
  inside the node: common actions inline, the rest behind a `…` overflow menu.
  Hosts swap the whole surface via the `mediaToolbar` factory slot (e.g. a
  mobile bottom-sheet).
- **Editable captions** on every media node, stored in the `caption` attribute.
- **camelCase node names** and an **X (formerly Twitter)** node following x.com
  conventions.
- **Loom** embeds (`loom.com/share` + `/embed`).
- **One configuration entry** — markdown image support lives on the node, so a
  single `HyperMultimediaKit.configure({ Image, … })` covers everything.

### Breaking

- **No default export.** Import the named `HyperMultimediaKit` — the former `{ HyperMultimediaKit }` wrapper default was an undocumented runtime trap and is gone.
- Node type names are camelCase: `Image→image`, `Video→video`, `Audio→audio`,
  `Youtube→youtube`, `Vimeo→vimeo`, `SoundCloud→soundcloud`, `Twitter→x`. Stored
  documents need the migration below.
- `Twitter`/`setTwitter`/`TwitterOptions` → `X`/`setX`/`XOptions`.
- The media toolbar moved from a floating popover (placement buttons + margin
  select) to a top-right overlay inside the node. A declarative action registry
  drives it. Common actions render inline. Replace URL, copy, delete, and
  node extras (X size/theme) live behind a `…` overflow menu. Alignment options
  follow the wrap vocabulary (Left, Center, Right, Wrap left, Wrap right).
- Removed the tippy modal API: `createFloatingToolbar`, `hideCurrentToolbar`, the
  `*Modal` exports (`imageModal`/`youtubeModal`/`twitterModal` + aliases), and
  the `modal` node option.
- `tippy.js` removed as a dependency. Floating positioning comes from
  `@docs.plus/floating-popover`, a private workspace package bundled into `dist`
  at build time — nothing extra to install. `@floating-ui/dom` is the package's
  only runtime dependency.
- Removed the dead `ImageNodeOptions.toolbar` option and `ImageToolbarFunction`
  type, superseded by the kit-level `mediaToolbar`/`mediaActions`. Also removed
  the dead `transform` image attribute and the unused exported image helper types
  (`ImageUrlValidator`, `ImageExtension`, `ImageUrlProtocol`, `ImageFloat`,
  `ImageClear`, `ImageDisplay`).
- Removed the audio `volume` kit option and node attribute. `volume` is not an
  HTML content attribute. It exists only as a property of `HTMLMediaElement`.
  The node rendered it with `setAttribute`, so `<audio volume="0.5">` was
  ignored by every browser and the option never changed playback in any
  published version. Set `HTMLMediaElement.volume` on the element directly if
  you need it.

### Added

- URL detection API. `detectMediaType(url)` returns the media node a URL should
  render (`'image' | 'video' | 'audio' | 'youtube' | 'vimeo' | 'soundcloud' |
'spotify' | 'loom' | 'x'`) or `null` for non-media, testing specific providers and images
  before the generic video/audio file-extension matchers. The new `isVideoUrl` /
  `isAudioUrl` matchers are exported from the package root. So are the existing
  per-node validators (`isImageUrl`, `isValidYoutubeUrl`, `isValidVimeoUrl`,
  `isValidSoundCloudUrl`, `isValidLoomUrl`, `isValidXUrl`), `parseYoutubeVideoId`,
  and the `MediaNodeType` union. `isMediaUrl`, the paste-autoconvert
  predicate, is unchanged — it still excludes raw video/audio URLs so pasted
  `.mp4`/`.mp3` links stay links.
- `caption` attribute and an editable `<figcaption>` on every media node. The
  attribute is the source of truth and persists via collaboration and JSON.
  HTML serialization carries the caption for `image` only — which includes
  clipboard copy/paste and the toolbar Copy action.
- **`editorFileUpload` host contract.** Pasting image files dispatches one
  `CustomEvent` on `document` with `{ files, editor }` in `detail`. The event
  carries every image on the clipboard, so the host uploads and inserts them itself.
  No base64 ever enters the document. One event per paste carries every image;
  the host inserts them in clipboard order.
- Built-in **loading shell** for images, video/audio, iframe embeds, and X
  (`loadingShell` kit option; styles ship in `./styles.css`).
- Base toolbar actions — inline: Align, wrap-margin presets, Caption,
  View original (↗ arrow-outward), Download (image/video/audio); overflow `…`:
  Replace URL, Copy, Delete.
- `right` placement — block-aligns a node to the right edge without text wrap
  (Align offers Left, Center, Right, Wrap left, Wrap right). It round-trips
  through `getMediaPlacementAttrs` / `getCurrentMediaPlacement` as
  `margin: 0 0 0 auto`.
- Margin control for wrap placements: choosing Wrap left/right adds a button
  beside Align showing the current gap. It opens the presets (0"–1", default
  1/2") in a floating-popover submenu, with a divider grouping the alignment
  section. Adds the optional `MediaAction.dividerAfter` flag.
- Replace URL — a URL-editor dialog popover anchored to the media node (below
  it, flipping above when space runs out) swaps the node's `src` in place. It
  preserves the node identity (`keyId`), caption, size, and placement instead
  of delete-and-reinsert. Replacement is same-type only: each provider node
  validates with its own canonical URL guard. A YouTube node accepts only
  YouTube URLs, and an X node normalizes to the canonical status URL. The
  image, video and audio nodes accept any non-empty URL, mirroring their insert
  commands. The dialog content is a factory slot: the `replaceUrlPopover` kit
  option returns custom content or `null` to render a host surface instead.
  `createReplaceUrlPopover` / `openReplaceUrlPopover` (plus their option types)
  are exported for reuse.
- `openToolbarPopover` / `closeToolbarPopover` exports — the positioned-popover
  building blocks the built-in toolbar uses, available to custom `mediaToolbar`
  surfaces. One popover at a time; outside-click and Escape dismissal built in.
- `resolveMediaNodePos` export — resolves a media wrapper element to its
  current document position. Custom toolbar actions re-resolve at action
  time instead of trusting the open-time snapshot.
- Hover controls track the node through collaborative edits: the toolbar,
  resize gripper, and Delete-key targeting follow position shifts from content
  inserted above the node.
- Toolbar accessibility: the bar carries `aria-label="Media toolbar"`, and
  toggle actions and submenu items expose `aria-pressed`. Escape with focus
  inside the toolbar dismisses it and refocuses the editor. Overflow/submenu
  popover shells are intentionally role-neutral.
- Icon-only toolbar buttons show a floating tooltip on hover and focus, in
  place of the native `title`. The tooltip is a shared `role="tooltip"` bubble
  with a 400ms delay, hidden on click so it never lingers over an opening menu.
  The tooltip ships from the shared `@docs.plus/floating-tooltip` package,
  bundled into `dist` like the popover engine. `attachTooltip` /
  `hideTooltip` are re-exported for custom `mediaToolbar` surfaces, and
  `.floating-tooltip` joins the styling-contract classes.
- The bundled popover engine treats a popover as one-shot once opened: hiding
  releases its ownership, so it is never re-shown. Toolbar menus, submenus and
  the Replace URL dialog already build a fresh popover per open, so no toolbar
  behaviour changes. The guarantee is that a dismissed menu cannot reappear
  detached from the single-popover invariant.
- Micro-motion: the media toolbar fades in on mount and fades out before removal
  (the exit is deferred past the fade). Hover states fade, and tooltips rise
  toward rest. Overflow/submenu popovers play both transitions and scale from
  the anchored side via a placement-derived `transform-origin`. Motion follows
  the docs.plus language — 120ms `ease-out` enter, 80ms `ease-in` exit — all
  compositor-only (`transform`/`opacity`/color) and fully zeroed under
  `prefers-reduced-motion: reduce`.
- `mediaActions` and `isUploadedMedia` kit options; exported `MediaAction` types,
  `resolveMediaActions`, and the action handlers (`viewOriginalMedia`,
  `downloadMedia`, `copyMediaNode`, `removeMediaNode`, `canViewOriginal`,
  `isDownloadable`). `BASE_ACTIONS`/`NODE_ACTIONS` stay internal.
- Host-agnostic `mediaToolbar` kit option + exported `createMediaToolbar`.
  Custom elements are stamped with a structural `data-hm-toolbar` lifecycle
  marker — reuse, dismissal, and context refresh are handled for you, no
  built-in skin class required.
- `Loom` node + kit option.
- `isMediaUrl(url)` export for host paste-precedence
  (`Hyperlink.configure({ shouldAutoLink: (url) => !isMediaUrl(url) })`).
- Shared `utils/media-placement.ts` for desktop toolbar and mobile sheet
  placement/margin presets (`getMediaPlacementAttrs`, `getCurrentMediaPlacement`).
- `./styles.css` export — `dist/styles.css` bundles `resize-gripper.css`,
  `media-loading-shell.css`, `media-node-x.css`, `media-node-loom.css`,
  `media-node-spotify.css`, and `media-toolbar.css`. Import it in one line
  (`import '@docs.plus/extension-hypermultimedia/styles.css'`) to load the shipped
  styles, matching `@docs.plus/extension-hyperlink`.
- Dark mode in the shipped stylesheet — `--hm-*` tokens use `light-dark()` and
  follow the nearest ancestor's `color-scheme`.
- `styles.css` ships the `.floating-popover` shell rules (fade/scale/arrow) so
  toolbar popovers animate standalone.
- `prefers-reduced-motion: reduce` disables the loading shimmer/spinner animation.
- Escape cancels a resize drag (snaps back, commits nothing).
- README **Gallery** — nine node types in light/dark (`assets/*-{light,dark}.png`); regenerate with `bun run docs:screenshots`.
- **Spotify embed node.** A ninth media node embeds Spotify tracks, albums,
  playlists, artists, shows, and episodes through the official iframe player
  (`open.spotify.com/embed/{type}/{id}`). Paste a Spotify URL or call
  `setSpotify({ src, theme })` — `theme: 1` selects the light player; a track
  defaults to the compact height, everything else to the full-art height. The
  player is fixed-height (drag-resizable, height pinned on narrow columns) and
  round-trips through `![spotify](url)` markdown. Pasting a Spotify URL or its
  "Copy embed" `<iframe>` code (HTML or plain text) inserts the node. New root
  exports: `isValidSpotifyUrl`, `parseSpotifyEntity`, `SPOTIFY_ENTITY_TYPES`.
- **`mediaToolbarIcons` kit slot.** Hosts swap toolbar, overflow, alignment
  submenu, and replace-URL icons by key (`caption`, `more`, `align:center`,
  custom action ids) without replacing toolbar factories or reimplementing
  submenus. The inline align button reuses the `align:<placement>` icons, so a
  host supplies one icon per placement and never a dynamic resolver.
- **`composeMediaActions` builder + `layoutMediaActions` sugar.** Rearrange
  toolbar bricks by id with `add` / `move` / `replace` / `remove` /
  `setPlacement` / `order`. You can also declare the inline and overflow rows by
  id, instead of hand-splicing the `mediaActions` array. Both compose over the
  existing `mediaActions` slot.

### Changed

- Toolbar icons are unified on the Google Material Symbols (outlined) set,
  matching `@docs.plus/extension-hyperlink`; alignment uses Google-Docs-style
  glyphs (align-left, align-center, image-left, image-right).
- `closeMediaToolbar()`'s document-wide fallback only removes toolbars carrying
  `data-node-type`.
- Loom embed defaults include `scrolling: 'no'` to avoid iframe scrollbars at fixed heights.
- The default media-toolbar skin aligns with the docs.plus floating-surface
  language: 10px shells (toolbar + menus, was 8px) with 8px inner controls
  (was 6px). The radii are lockstep with extension-hyperlink's radii. The skin
  also carries a deeper two-layer overlay shadow (`--hm-toolbar-shadow`).
  Consumers who retheme via the `--hm-*` custom properties are unaffected; the
  lockstep `.floating-tooltip` block is unchanged.
- Built-in toolbar icons resolve from a single Material map in `resolveMediaToolbarIcon`
  (host `mediaToolbarIcons` override first). `MediaAction.icon` is optional — omit it
  on custom bricks and supply keys via `mediaToolbarIcons` instead.
- The toolbar action list is now ordered purely by array position. The internal
  numeric `order` field on `MediaAction` is removed. Author bricks in display
  order and arrange with the builder (X's "Post options" now anchors after
  Replace URL via a per-node recipe rather than `order: 45`).

### Fixed

- `![alt](src)` markdown routing to media nodes is now gated on the src actually
  validating for that node type. As a result, an image whose alt text collides with
  a reserved literal (`x`, `video`, `audio`, …) imports as an image. It no longer
  imports as a permanently broken embed. Trade-off: an `![audio]`/`![video]` whose URL has no
  recognized media extension now imports as an image rather than a media node.
- Vimeo and X paste rules claim a URL pasted mid-sentence (previously they read the whole
  pasted block and silently failed). The Vimeo pattern keeps the full URL tail, so the
  unlisted-video `?h=` param survives into the embed. `.webm` is no longer treated as an
  image extension — those URLs route to the video pipeline.
- The media toolbar's Copy action no longer throws out of its clipboard fallback in
  non-secure contexts. Download routes HTTP error responses (404/expired signed URL)
  to the open-in-tab fallback instead of saving a corrupt file.
- The shipped type definitions no longer augment the global `Window` with `twttr`
  (a local accessor replaces the `declare global` block). `prefers-reduced-motion`
  now actually suppresses the toolbar entrance animation and popover transition (the
  entrance rules out-specified both guards). The unused `.floating-popover-arrow` rules
  moved out of this package — the hyperlink bundle owns arrow skins.
- `getHTML()` and clipboard copy no longer throw once a `video`/`audio` node
  exists (leaf-node content hole removed; bogus `contentDOM` dropped).
- Resize drags commit to the node actually under the gripper — the drag-end
  position is re-resolved from the DOM (keyId-first, type-guarded). Listeners and
  pointer capture release even if the commit throws. `updateNodeDimensions`
  refuses non-media positions.
- Gripper-resized `audio` no longer snaps back visually (`syncAudioNodeLayout`
  mirrors committed `width`/`height`).
- The document-level delete-on-hover handler yields to real editing: Backspace/
  Delete with a focused text caret edits text (bails on `TextSelection`). While
  editing a caption it edits the caption text instead of deleting the whole
  media node.
- Caption text is trimmed on commit, matching the mobile sheet; a whitespace-only
  caption clears to `null`.
- A visible caption no longer overflows onto the paragraph below the media. The
  node-view wrapper drops its redundant fixed `height`, so it grows to contain the
  caption. The loading shell and media surface still carry the pixel size.
- YouTube `ccLanguage` maps to the official `cc_lang_pref` param; YouTube URL
  detection uses exact host matching.
- Pasted plain-text `data:image/...` URLs respect `allowBase64: false`.
- Invalid or hostile `blockquote.twitter-tweet` hrefs no longer create a broken
  X node; the X parse rule outranks StarterKit's blockquote rule.
- `setVideo`/`setAudio` return `false` on missing `src` (documented contract).
- Static-HTML export prefers committed `width`/`height` over kit defaults.
- The image markdown input rule requires the leading `!` (plain links no longer
  convert) and drops the global flag.
- Loading shell `destroy()` detaches media `load`/`error` listeners; `markReady`/`markError` detach too. Error state keeps the overlay visible (ready-only hides it).
- X embed: `mountXEmbed` reports failure; `loadXScript` times out and aborts when the node view is destroyed.
- X loading shell tracks widget layout (`ResizeObserver`) and switches to fluid height after render so tall posts are not clipped.
- X post embeds: wrapper width follows `maxwidth`; `data-x-theme` backgrounds and corner clip remove light/dark corner bleed after `widgets.js` paint.
- Media toolbar hover bridge: deferred hide + expanded popover hit area so the pointer can reach the portaled toolbar without dismissal.
- Re-hovering a media node within the toolbar exit window no longer mounts a
  second toolbar — `openMediaToolbar` purges `[data-hm-closing]` siblings before
  append.
- Resize gripper uses `setPointerCapture` so drags stay attached over iframes, outside the editor, and at constraint limits; drags also end on blur and `pointercancel`.
- Loading shell dimensions stay in sync with gripper resize on iframe embeds and video. Ready shells use a transparent background so gray placeholder does not show through.
- Iframe embed resize writes pixel `style` width/height on the `<iframe>` (not only HTML attrs) so the player fills the gripper.
- Image node view uses subtree `ignoreMutation` (not ignore-all).
- Image insertion no longer appends a phantom empty image node (`priority: 1100`
  had made image ProseMirror's default-fill block).
- `keyId` is minted per insert (was a shared build-time default).
- `video` input-rule width/height destructuring.
- X (Twitter) oEmbed HTML is sanitized before `innerHTML`; the embed anchor reads
  the correct `src`.
- Resize gripper no longer leaks `document` keyboard listeners across rebuilds.
- Iframe embeds (YouTube, Vimeo, SoundCloud, Loom) set
  `referrerpolicy="strict-origin-when-cross-origin"` on the player iframe. Under a
  host page whose `Referrer-Policy` strips the cross-origin `Referer`, the provider
  could not verify the embedding domain. It rendered a "player configuration error"
  instead of the video. The element-level policy sends the origin without relaxing
  the page's global header.
- Resize gripper overlays the visible media box exactly. The overlay widget was
  inheriting the host editor's content-flow margin, which shifted it off the media
  box and desynced its drag coordinates. It now forces `margin: 0` and measures the
  loading-shell host via `getBoundingClientRect`, so the selection box hugs the
  player and excludes the caption.
- Media embeds (YouTube, Vimeo, SoundCloud, Loom, X) no longer reload when a
  focus-trap opens elsewhere in the editor — a Floating UI popover, a dialog. The
  loading shell is no longer an `aria-live` / `role="status"` region. Such a region
  inside the editor makes focus-trap libraries stamp `inert` across the document,
  which ProseMirror reconciles by recreating the iframe node views. Iframe embeds
  are now leaf node views with no `contentDOM`, matching the other media nodes.
- Caption editing no longer deletes the media node on the first typed character.
  The trigger was a `NodeSelection` that ProseMirror still held on the node
  (click-to-lock, then toolbar Caption). Focus now collapses that selection before
  input reaches the editor.
- Media blocks no longer overflow the editor column on narrow viewports. Wrappers
  and loading shells cap at `max-width: 100%` while preserving committed
  width/height attrs via `aspect-ratio` (live editor; static HTML export still
  emits fixed pixel dimensions).
- Media toolbar `…` overflow menu toggles closed on a second click (outside
  dismiss no longer races the trigger). Menu anchors to the toolbar bar with
  `bottom-end` so it aligns to the toolbar's right edge.
- Overflow/submenu gap under the toolbar tightened (2px offset); cross-axis
  `shift` disabled so the menu stays flush with the bar's end edge.
- Wrap left/right no longer overflows the editor column: floated media gets
  `max-width: calc(100% - horizontal margins)` so pixel width + wrap gap stay
  inside the parent.
- Pasting a copied media node mints a fresh `keyId` instead of reusing the
  serialized one. Two nodes sharing an id resolved to the same first-match
  `[data-key-id]`, so the resize gripper drove the original while sitting over
  the copy.
- A captioned image keeps `float`, `margin`, `clear` and `display` through an
  HTML round-trip. It parses from its `<figure>`, and those four attributes were
  read off that element instead of the inner `<img>`. As a result, a wrapped
  image came back centred after a copy/paste.
- `video` and `audio` keep width, height and placement through an HTML
  round-trip. The values were emitted only inside the wrapper's inline `style`,
  which nothing parses back, so the node returned at schema defaults.
- Reserved markdown alts route only through each node's own tokenizer. The image
  node's `parseMarkdown` also emitted `{ type: 'audio' }`, `{ type: 'youtube' }`
  and so on, which have no schema node when the kit disabled them. Tiptap caught
  the schema error and replaced the whole document with an empty one. Side effect:
  marked-image shapes the tokenizer does not match (`![audio](url "title")`,
  `![audio](<url>)`) now import as images.
- YouTube and Vimeo store the page URL after an HTML round-trip, not the player
  URL. `renderHTML` serializes the iframe widget URL and both nodes read it back
  verbatim, so markdown export emitted the embed URL. With
  `Youtube: { nocookie: true }` the round-trip was worse. The nocookie host is not
  a watch host, so the next embed build produced an empty `src` and the video went
  blank. Vimeo keeps the unlisted-video `?h=` token through the unwrap.
- An X node ignores a literal `src` attribute on pasted `blockquote.twitter-tweet`
  markup. Tiptap merges per-attribute reads over the parse rule's own result, and
  `src` had no per-attribute reader, so the raw attribute overwrote the normalized
  status URL. `renderHTML` now normalizes the value it emits as well, which also
  covers documents persisted before the parse fix.
- The `![alt](url)` image input rule no longer swallows the space that triggers
  it. The trailing lookahead let the match end one character before the typed
  text. The rule therefore inserted a duplicated `)` and left the `!` in the document.
- `editor.can().updateImageDimensions({ keyId })` reports `false` when no image
  carries that `keyId`. The command ran its scan only when dispatching, then
  returned `true` unconditionally.
- Hover controls in one editor no longer tear down another editor's media
  toolbar. With no active target the teardown fell back to a `document`-wide
  query for mounted bars; it is now scoped to the editor's own DOM.
- The media toolbar no longer writes node attributes on a read-only editor. An
  open toolbar survived `setEditable(false)`, and align, margin, size, theme and
  Replace URL all still dispatched.

### Security

- **Toolbar button labels render as text, not markup.** A media node's `margin`
  attribute is document-controlled and was reported verbatim inside the label. An
  attribute carrying HTML therefore executed script the moment the toolbar opened.
  Labels are written with `textContent`; a stored payload now renders as literal
  text.
- **Dangerous schemes are refused where `src` enters the document.**
  `javascript:`, `data:`, `vbscript:`, `file:` and `blob:` are rejected at
  `parseHTML` for the four nodes that lacked a check: `video`, `audio`, `vimeo`
  and `youtube`. They are also rejected on markdown import, and in the Replace URL
  dialog. Markdown import and the Replace URL dialog admit inline `data:image/*`
  payloads for the image node; SVG stays excluded because it carries script. The embed builders already refused to render a bad
  URL, but the raw value still reached the collaborative document. This is not a
  whole-document guarantee. Insert commands and collaborative sync write `src`
  without passing the gate, which is why the read side carries its own allowlist.
- **Layout attributes cannot inject CSS declarations into exported HTML.**
  `margin` is read verbatim off pasted elements and concatenated into the
  wrapper's inline `style`; a value carrying `;`, `}` or `url(` is dropped. This
  also covers the server-side DOCX/ODT/HTML export path, which serializes through
  the same `renderHTML`.
- **"View original" and the download fallback open only `http(s):`, `blob:` and
  root-relative sources.** Insert commands and collaborative sync can both put a
  value in `src` that the parse-time gate never saw. The `window.open` sink
  therefore re-checks rather than trusting the stored value.

### Removed

- `tippy.js`; `utils/floating-toolbar.ts`, `utils/tippyHelper.ts`; dead rotation
  code.
- `utils/media-toolbar.ts` internals and `nodes/x/xToolbar.ts`, folded into the
  action registry.

### Internal

- The published manifest no longer declares `engines` — the monorepo's Node floor gated engine-strict consumer installs even though the shipped bundle is plain browser-targeted ESM/CJS.
- `Logger` (`src/utils/logger.ts`) is error-only: `console.error` survives the
  shared tsup pure policy; the unused `warn`/`debug` levels were dropped.
- Clean-room Cypress E2E suite + Bun playground. The playground harness lives in
  the shared `@docs.plus/playground` package; `test/playground/` holds only
  `main.ts`. No change to the published package.
- Media layout CSS (live + export + image block) routes through one
  `layoutStyle` module (`StyleLayoutOptions` / `mediaLayoutCss` /
  `applyMediaLayoutToDom`). Node options re-export the same type (no dual
  layout contracts).
- Toolbar popovers open via `openMediaPopover` (menu + Replace dialog); engine
  dismiss/shift knobs stay inside that adapter.

### Migrating from 1.x to 2.0

- Config keys are unchanged except `Twitter` → `X`; update `setTwitter` → `setX`.
- **Stored documents (docs.plus / Hocuspocus)**: run `bun run --filter @docs.plus/hocuspocus migrate:media-node-names` (fail-closed; preview with `:dry`) to rewrite legacy PascalCase node types. The on-load shim (`ENABLE_SCHEMA_MIGRATION`) covers stragglers.
- **Stored documents (external adopters)**: rewrite node `type` strings in JSON or Yjs exports. The mappings are `Image`→`image`, `Video`→`video`, `Audio`→`audio`, `Youtube`→`youtube`, `Vimeo`→`vimeo`, `SoundCloud`→`soundcloud`, `Twitter`→`x`. Attr keys are unchanged except command renames (`setTwitter`→`setX`). See the [media-node-rename runbook](https://github.com/docs-plus/docs.plus/blob/main/apps/hocuspocus.server/docs/migrate-media-node-names.md) for the full mapping even if you do not run the CLI.
- Replace removed `createFloatingToolbar`/`*Modal` usage with the built-in toolbar or the `mediaToolbar` factory.
- **Recommended pairing with `@docs.plus/extension-hyperlink`** when both ship in one editor — configure `shouldAutoLink: (url) => !isMediaUrl(url)` so media URLs become nodes, not links.

#### One-shot rename script

Run this in your project root and review the diff. The patterns are anchored on
purpose — a blanket `Twitter` → `X` replace would corrupt `twitter.com` hosts in
URLs, parse rules, and the sanitizer allowlist.

```bash
rg -l "setTwitter|TwitterOptions|Twitter:" \
  | xargs sed -i.bak \
    -e 's/setTwitter/setX/g' \
    -e 's/TwitterOptions/XOptions/g' \
    -e 's/Twitter:/X:/g'
```

#### Code diff

Import the named kit:

```diff
-import HyperMultimediaKit from '@docs.plus/extension-hypermultimedia'
+import { HyperMultimediaKit } from '@docs.plus/extension-hypermultimedia'
```

Rename the kit config key:

```diff
 HyperMultimediaKit.configure({
-  Twitter: { theme: 'dark' }
+  X: { theme: 'dark' }
 })
```

Rename the insert command:

```diff
-editor.commands.setTwitter({ src: 'https://x.com/jack/status/20' })
+editor.commands.setX({ src: 'https://x.com/jack/status/20' })
```

Drop the tippy modal API. The toolbar is built in. Pass `mediaToolbar` only to
render your own surface:

```diff
-import { createFloatingToolbar, imageModal, youtubeModal, twitterModal } from '@docs.plus/extension-hypermultimedia'
-
 HyperMultimediaKit.configure({
-  Image: { modal: imageModal },
-  Youtube: { modal: youtubeModal },
-  Twitter: { modal: twitterModal }
+  mediaToolbar: (options) => renderMobileSheet(options)
 })
```

Drop the per-node toolbar option:

```diff
 HyperMultimediaKit.configure({
-  Image: { toolbar: myImageToolbar }
+  Image: {}
 })
```

## Pre-2.0 release history

The `1.x` changelog below lived on the pre-monorepo `HMarzban/extension-hypermultimedia` repository. Public versions from that era are superseded by this `2.0.0` entry. Recover the full text from git history (`extensions/extension-hypermultimedia/CHANGELOG.md` before this archive) if you need per-patch notes.

## [1.3.1] (2024-01-14) — archived

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** depricate "defaultOptions" [#1](https://github.com/HMarzban/extension-hypermultimedia/issues/1) ([89add0e](https://github.com/HMarzban/extension-hypermultimedia/commit/89add0ecbf35e18d534f9157b805292b5c80bee7))

## [1.3.0](https://github.com/HMarzban/extension-hypermultimedia/compare/v1.2.0...v1.3.0) (2023-11-14)

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** naming ([5ecadef](https://github.com/HMarzban/extension-hypermultimedia/commit/5ecadef366036e122e286b7050d3397a4db81ec4))
- **@docs.plus/extension-hypermultimedia:** use default value for width and height ([5e65aee](https://github.com/HMarzban/extension-hypermultimedia/commit/5e65aee3a4669ca388e8acad5fcf2fd5f1cd4b62))

### Features

- **@docs.plus/extension-hypermultimedia:** audio and video extension support ([4de250b](https://github.com/HMarzban/extension-hypermultimedia/commit/4de250bf3b4bdfd4effaee82382b3fff32383ac2))
- **@docs.plus/extension-hypermultimedia:** support audio tag ([814a956](https://github.com/HMarzban/extension-hypermultimedia/commit/814a956025da841cd48cc73d5509c6673904dcb8))
- **@docs.plus/extension-hypermultimedia:** support video tag ([606ae44](https://github.com/HMarzban/extension-hypermultimedia/commit/606ae4499f9ed096a4f29a195a969c8205ffacc7))

## [1.3.0-alpha.1](https://github.com/HMarzban/extension-hypermultimedia/compare/v1.2.0...v1.3.0-alpha.1) (2023-11-09)

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** naming ([5ecadef](https://github.com/HMarzban/extension-hypermultimedia/commit/5ecadef366036e122e286b7050d3397a4db81ec4))

### Features

- **@docs.plus/extension-hypermultimedia:** audio and video extension support ([4de250b](https://github.com/HMarzban/extension-hypermultimedia/commit/4de250bf3b4bdfd4effaee82382b3fff32383ac2))
- **@docs.plus/extension-hypermultimedia:** support audio tag ([814a956](https://github.com/HMarzban/extension-hypermultimedia/commit/814a956025da841cd48cc73d5509c6673904dcb8))
- **@docs.plus/extension-hypermultimedia:** support video tag ([606ae44](https://github.com/HMarzban/extension-hypermultimedia/commit/606ae4499f9ed096a4f29a195a969c8205ffacc7))

## [1.3.0-alpha.0](https://github.com/HMarzban/extension-hypermultimedia/compare/v1.2.0...v1.3.0-alpha.0) (2023-11-09)

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** naming ([5ecadef](https://github.com/HMarzban/extension-hypermultimedia/commit/5ecadef366036e122e286b7050d3397a4db81ec4))

### Features

- **@docs.plus/extension-hypermultimedia:** audio and video extension support ([4de250b](https://github.com/HMarzban/extension-hypermultimedia/commit/4de250bf3b4bdfd4effaee82382b3fff32383ac2))
- **@docs.plus/extension-hypermultimedia:** support audio tag ([814a956](https://github.com/HMarzban/extension-hypermultimedia/commit/814a956025da841cd48cc73d5509c6673904dcb8))
- **@docs.plus/extension-hypermultimedia:** support video tag ([606ae44](https://github.com/HMarzban/extension-hypermultimedia/commit/606ae4499f9ed096a4f29a195a969c8205ffacc7))

## 1.2.0 (2023-10-31)

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** adjust iframe width & height when resize again ([ed6657c](https://github.com/HMarzban/extension-hypermultimedia/commit/ed6657c011001e65599d7f5baa1bc4a80709f852))
- **@docs.plus/extension-hypermultimedia:** ensure the tippy wrapper stretches widely ([1bf84db](https://github.com/HMarzban/extension-hypermultimedia/commit/1bf84db78f0bd4a838ca5a6975657c35e55b856e))
- **@docs.plus/extension-hypermultimedia:** make sure pick attrs from node attrs ([8e00479](https://github.com/HMarzban/extension-hypermultimedia/commit/8e004797454d8c70892f3a6c4804b50d2f9ee254))

### Features

- **@docs.plus/extension-hypermultimedia:** inline or block node level ([11dd402](https://github.com/HMarzban/extension-hypermultimedia/commit/11dd402e86ad689d6146ffd1f9d1e156919af719))

## 1.1.2-alpha.5 (2023-10-31)

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** adjust iframe width & height when resize again ([ed6657c](https://github.com/HMarzban/extension-hypermultimedia/commit/ed6657c011001e65599d7f5baa1bc4a80709f852))
- **@docs.plus/extension-hypermultimedia:** ensure the tippy wrapper stretches widely ([1bf84db](https://github.com/HMarzban/extension-hypermultimedia/commit/1bf84db78f0bd4a838ca5a6975657c35e55b856e))
- **@docs.plus/extension-hypermultimedia:** make sure pick attrs from node attrs ([8e00479](https://github.com/HMarzban/extension-hypermultimedia/commit/8e004797454d8c70892f3a6c4804b50d2f9ee254))

### Features

- **@docs.plus/extension-hypermultimedia:** inline or block node level ([11dd402](https://github.com/HMarzban/extension-hypermultimedia/commit/11dd402e86ad689d6146ffd1f9d1e156919af719))

## 1.1.2-alpha.4 (2023-10-30)

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** adjust iframe width & height when resize again ([ed6657c](https://github.com/HMarzban/extension-hypermultimedia/commit/ed6657c011001e65599d7f5baa1bc4a80709f852))
- **@docs.plus/extension-hypermultimedia:** ensure the tippy wrapper stretches widely ([1bf84db](https://github.com/HMarzban/extension-hypermultimedia/commit/1bf84db78f0bd4a838ca5a6975657c35e55b856e))
- **@docs.plus/extension-hypermultimedia:** make sure pick attrs from node attrs ([8e00479](https://github.com/HMarzban/extension-hypermultimedia/commit/8e004797454d8c70892f3a6c4804b50d2f9ee254))

### Features

- **@docs.plus/extension-hypermultimedia:** inline or block node level ([11dd402](https://github.com/HMarzban/extension-hypermultimedia/commit/11dd402e86ad689d6146ffd1f9d1e156919af719))

## 1.1.2-alpha.3 (2023-10-30)

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** adjust iframe width & height when resize again ([ed6657c](https://github.com/HMarzban/extension-hypermultimedia/commit/ed6657c011001e65599d7f5baa1bc4a80709f852))
- **@docs.plus/extension-hypermultimedia:** ensure the tippy wrapper stretches widely ([1bf84db](https://github.com/HMarzban/extension-hypermultimedia/commit/1bf84db78f0bd4a838ca5a6975657c35e55b856e))
- **@docs.plus/extension-hypermultimedia:** make sure pick attrs from node attrs ([8e00479](https://github.com/HMarzban/extension-hypermultimedia/commit/8e004797454d8c70892f3a6c4804b50d2f9ee254))

### Features

- **@docs.plus/extension-hypermultimedia:** inline or block node level ([11dd402](https://github.com/HMarzban/extension-hypermultimedia/commit/11dd402e86ad689d6146ffd1f9d1e156919af719))

## 1.1.2-alpha.2 (2023-10-30)

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** adjust iframe width & height when resize again ([ed6657c](https://github.com/HMarzban/extension-hypermultimedia/commit/ed6657c011001e65599d7f5baa1bc4a80709f852))
- **@docs.plus/extension-hypermultimedia:** ensure the tippy wrapper stretches widely ([1bf84db](https://github.com/HMarzban/extension-hypermultimedia/commit/1bf84db78f0bd4a838ca5a6975657c35e55b856e))
- **@docs.plus/extension-hypermultimedia:** make sure pick attrs from node attrs ([8e00479](https://github.com/HMarzban/extension-hypermultimedia/commit/8e004797454d8c70892f3a6c4804b50d2f9ee254))

### Features

- **@docs.plus/extension-hypermultimedia:** inline or block node level ([11dd402](https://github.com/HMarzban/extension-hypermultimedia/commit/11dd402e86ad689d6146ffd1f9d1e156919af719))

## 1.1.2-alpha.1 (2023-10-27)

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** adjust iframe width & height when resize again ([ed6657c](https://github.com/HMarzban/extension-hypermultimedia/commit/ed6657c011001e65599d7f5baa1bc4a80709f852))
- **@docs.plus/extension-hypermultimedia:** ensure the tippy wrapper stretches widely ([1bf84db](https://github.com/HMarzban/extension-hypermultimedia/commit/1bf84db78f0bd4a838ca5a6975657c35e55b856e))
- **@docs.plus/extension-hypermultimedia:** make sure pick attrs from node attrs ([8e00479](https://github.com/HMarzban/extension-hypermultimedia/commit/8e004797454d8c70892f3a6c4804b50d2f9ee254))

### Features

- **@docs.plus/extension-hypermultimedia:** inline or block node level ([11dd402](https://github.com/HMarzban/extension-hypermultimedia/commit/11dd402e86ad689d6146ffd1f9d1e156919af719))

## 1.1.2-alpha.0 (2023-10-26)

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** adjust iframe width & height when resize again ([ed6657c](https://github.com/HMarzban/extension-hypermultimedia/commit/ed6657c011001e65599d7f5baa1bc4a80709f852))
- **@docs.plus/extension-hypermultimedia:** ensure the tippy wrapper stretches widely ([1bf84db](https://github.com/HMarzban/extension-hypermultimedia/commit/1bf84db78f0bd4a838ca5a6975657c35e55b856e))
- **@docs.plus/extension-hypermultimedia:** make sure pick attrs from node attrs ([8e00479](https://github.com/HMarzban/extension-hypermultimedia/commit/8e004797454d8c70892f3a6c4804b50d2f9ee254))

## 1.1.1-alpha.0 (2023-10-26)

### Bug Fixes

- **@docs.plus/extension-hypermultimedia:** adjust iframe width & height when resize again ([ed6657c](https://github.com/HMarzban/extension-hypermultimedia/commit/ed6657c011001e65599d7f5baa1bc4a80709f852))
- **@docs.plus/extension-hypermultimedia:** ensure the tippy wrapper stretches widely ([1bf84db](https://github.com/HMarzban/extension-hypermultimedia/commit/1bf84db78f0bd4a838ca5a6975657c35e55b856e))

## 1.1.0 (2023-10-26)

**Note:** Version bump only for package @docs.plus/extension-hypermultimedia
