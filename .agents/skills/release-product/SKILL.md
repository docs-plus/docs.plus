---
name: release-product
description: Cut a docs.plus product release end to end — rulings, changelogs, version bumps, docs sync, the GitHub Release note, the release banner, the demo page and the ship order. Use when the maintainer asks to prepare, review or ship a new docs.plus version, or runs the release-product workflow.
---

# Releasing docs.plus

This is the playbook from the v2.1.0 release (2026-10-13). It covers every step that took a day of back and forth.
`RELEASE_POLICY.md` stays authoritative for versioning. The [`release-extensions`](../release-extensions/SKILL.md) skill owns the npm side.

## How to run it

The saved workflow `.claude/workflows/release-product.js` drives the agents. Run it in two passes.

1. **Plan pass.** `Workflow({ name: 'release-product' })` with no args. It gathers the facts and returns the open rulings. Ask the maintainer those rulings with `AskUserQuestion`, one batch, with a recommended option first.
2. **Draft pass.** Run it again with `resumeFromRunId` of the plan pass, so the facts come from cache. Agents write every file in parallel, other agents verify each one, and a readiness panel gives a verdict. Pass this exact shape:

   ```js
   args: {
     version: '2.2.0',
     date: '2026-11-20',
     base: '38f06c6bc', // optional; pass it in both passes or in neither
     decisions: {
       version: '2.2.0',
       knownGaps: 'ship #457, named in the hocuspocus Security section',
       publishExtensions: true, // required boolean; the workflow stops without it
       extensionBehaviour: 'ship with migration notes',
       commitPolicy: 'agents commit nothing'
     }
   }
   ```

3. **Main loop.** The workflow cannot use the Artifact tool or the browser, so the main loop builds the banner and runs the browser checks (sections 5, Demo page, and 6, Banner).
4. **Hand over.** Leave every change uncommitted. The maintainer reviews by hand, then runs §Ship.

## Rulings to ask every release

Never decide these alone. Each one changed the v2.1.0 work.

- **Version.** The product version lives in `apps/webapp` and `apps/hocuspocus.server`. `apps/admin-dashboard` keeps its own version. Breaking self-host changes still shipped as a minor in 2.1.0, with one SemVer-exception sentence.
- **Known gaps.** Ship with an open security or data issue, or block? If it ships, it goes in the hocuspocus CHANGELOG Security section and on the issue. It never goes in the release note.
- **Extensions.** Publish the `@docs.plus/extension-*` packages? Check `git diff <base>..HEAD --name-only -- 'extensions/*/src/**'`. From Phase 2 on they move together (lockstep).
- **Behaviour changes in extensions.** Ship them in this release with migration notes, or hold them?
- **Commit policy.** Default: agents commit nothing. The maintainer reviews every change by hand.

## Facts to gather

- **Base commit.** The last product release commit, not the last tag. On 2.1.0 the base was `38f06c6bc`, because the `v2.0.1` tag is not an ancestor of `main`. Never build a compare link from a tag that is not an ancestor.
- **Numbers.** Count from the base only:
  - commits: `git rev-list --count <base>..HEAD`;
  - feature, fix and docs commits, by conventional prefix;
  - issues closed in milestone `vX.Y.Z`: `gh issue list --milestone vX.Y.Z --state all --json number,title,labels,state`. Never use raw `bug` or `Security` label counts on the scoreboard or banner — audit each issue against its merged diff (exclude no-code rulings and internal CI from product bug/security counts; include unlabeled security fixes) and record the audited totals in `BENCHMARKS.md`;
  - test count from the last green `check:ci` output;
  - Supabase migrations added under `packages/supabase/migrations/`.
- **Repository counts.** Read live stars, forks and watchers with `gh repo view docs-plus/docs.plus --json stargazerCount,forkCount,watchers` for the README star demo.
- **Benchmarks.** Every before-and-after number since the base, audited as §Benchmarks says. When a release has one, it goes into the release note, the demo page and the changelog Highlights (maintainer ruling, 2026-11-09).
- **Changed packages.** Which `package.json` files must move, and which extension `src/` trees changed.
- **Headline features.** Read the closed issues and the commits. Ask the maintainer which UI items to show; on 2.1.0 the Find bar and the Share card QR code were missed until they sent screenshots.

## Benchmarks

Built on 2.3.0 (2026-11-09), where an audit corrected about 30 claims before they shipped. The ledger and its evidence are in `Notes/local-docs/2026-11-09-v230-team/`.

1. **Collect.** Read every `perf` commit body, the issue comments that hold results, and each module's `BENCHMARK.md`. Put each number in one ledger, `BENCHMARKS.md`, beside the release notes. A row holds the before and after, where it ran (production, laptop, dev build, headless Chrome), n, the source, and a Use: Promote, Note, Internal or No claim.
2. **Audit.** Two agents check every row against its source, and assume it is wrong until proved. Save what they read in an `evidence/` folder.
3. **Re-run** what runs locally, one at a time: `apps/hocuspocus.server/scripts/bench-link-extractor.ts`, `redis-sync-probe.ts` and `bench-prisma-bytea.ts`. Record the date, machine, command and raw output. Mark a re-run row 🔁, and say whether one side or both sides ran again.
4. **Promote.**
   - The release note gets a "⚡ Faster and steadier" table: **Before, Now, Change, Measured on**. When a release spans live, local, and container tests, split it into bold-labeled groups (e.g., **On our live site**, **local production build on one laptop**, **small server container on one laptop**); `check-release.ts` filters repeated header/separator rows automatically. Every before-and-after row shows its change as a whole percent rounded **down** (`floor`, `(1 - after / before) × 100`): write `"96 % less time"`, never `"96 % faster"`. Use `"none"` instead of forcing `"−100 %"` on a count to zero unless the maintainer explicitly approves a percent. Keep exact canonical source numbers (never round `21.71 s` to `21.7 s`, `102.49–102.52 s` to `102.5 s`, or `1,392,680` to `1.39M`). Each row names the thing in plain words: "Home page code your browser downloads", not "Home JS, compressed". "Measured on" says where, in plain words: "our live site", "a lab test on one laptop". A tool name may follow the plain place: "a lab test on one laptop, Lighthouse mobile run".
   - The demo page gets a `### Faster and steadier` H3 in the release's What's new entry with the same rows and Change column.
   - Each changelog gets a Highlights bullet.
   - Quote only Promote and Note rows.
   - **Credit the shipping release.** Before crediting any gain to `X.Y.Z`, run `git merge-base --is-ancestor <sha> v<previous>`. If the change already shipped in an earlier tag, add a footnote (_"The changes behind this row shipped in A.B.C. This release measured them on our live pipeline."_) and keep it off the release banner (found on 2.3.6 `#569` and 2.3.7 `#559`).
5. **Proof-check.** Two agents test every claim in the finished copy against the ledger. Fix every finding before the copy ships.

Rules the 2.3.0 audit found:

- **Keep the condition.** "In a dev build" and "on one laptop" stay in every sentence that quotes such a number.
- **Compare release to release.** Never quote a "before" that includes a feature that never shipped. On 2.3.0 that turned 330 → 129 ms into 213 → 129 ms.
- **No production claim without a production before.** A production "after" alone is "its longest frame is …", never "opens faster".
- **Name the measured thing.** A fill frame is not page open, and a pad that renders is not one that opens.
- **Counts trace to logs.** Save the test logs, and recount tests, issues and commits at the tag.

Rules the 2.3.8 bench work found:

- **Isolate one change before you clear it.** A run of the full head against the last release hid a +4.5 % cost of one change under the gains of the others. Run base = the commit before the change, head = the change, before you call its cost noise.
- **Keep a control in every timed run.** `control` is a copy of `base`. Its change is the noise of that run. Quote a head change only when every session sits outside the control range; report σ and the MDE beside it.
- **Pin every browser for a series.** Use Chrome for Testing and Playwright's WebKit, which do not update themselves. A system browser can update mid-series (Firefox 159 became 160 on 2026-11-13) or lose focus (Safari). Record the version per session, and void a session whose version or focus changed.
- **Prove the harness compares what it claims.** A marker that exists only in `base` must appear only in `base`'s build. On 2026-11-13 every variant was built from the working tree, so `base` equalled `head`; a skeptic caught it before any timed run.
- **Check `n_before` vs `n_after` and test flags from raw artifacts.** Never flatten asymmetric runs (`3 before, 2 after`) into `"3 runs each"`, and carry every non-default flag (`IP rate limit off`, same-release `64`-slot cap) into the ledger and table row.
- **Check guard counters before claiming live causality.** If a production safety gate's counter fired `0` times in the 7-day window (as `#754` `large_decode_total` did on 2.3.8), frame the live metric as a **guard** and credit the causal gain only to the local stress test that actually triggered the gate.
- **Verify every claimed UI string, schema field, and error message against source.** Read the component/handler diff before writing notes, changelogs, or visuals — never paraphrase from issue summaries (caught false `#814` `"app icons"`, split `#754` busy notices, and `#811` full-batch rejection).

### Content-safety checklist

Run it for any change to a save path, a sync path or a deploy roll. Use a scratch pad you create, in desktop Chrome and phone Safari. Delete the pad after. Never type into `/demo`.

1. Reload. Every typed word is there.
2. Open the pad in two browsers. Type a unique 20-character marker in each. Each marker appears exactly once in both, by Ctrl+F, after 10 s and after a reload.
3. Go offline, type a unique 20-character marker, then go online. The marker appears exactly once in the other browser, by Ctrl+F, after 10 s and after a reload.
4. Close a tab 50 ms after typing. The text is there after reopen.
5. On a local `make dev-local`, restart one replica while typing a unique 20-character marker. The marker appears exactly once, by Ctrl+F, after 10 s and after a reload.
6. For 7 days after the deploy, failed store jobs stay at or below the week before the deploy. The store dead-letter queue and `document_persist_fallback_total` stay at 0.
7. For the same 7 days, `Caught error during storeDocumentHooks` stays at 0 in Loki.

Record each item as pass or fail, with the date, in the Measured comment. Revert if any item 1-5 fails. Rollback is the issue's own Rollback section.

### Measured comment format

Post one comment headed `Measured, <YYYY-MM-DD>`.

- **Question:** what the read answers, in one line.
- **Setup:** the commit SHA, the runtime version, and the machine: a named laptop, a GitHub runner or production. Name the machine class, never a hostname, address or port.
- **Method:** the exact command, script path or query, warm or cold, and what was held fixed.
- **Result:** a table with units. With n of 5 or more, give the median and min–max. Give p95 only at n of 20 or more. An exact count needs no n.
- **Raw data:** the JSON or CSV. Attach only files with no personal data. Scan the draft for hostnames, addresses, ports, job ids and secrets before you post it.
- **Not measured:** what the read does not show.
- **Verdict:** keep or revert, against the pass rule, in one line.

A CI deploy record adds the #554 SP3 line under Result. A vendor number never goes in Result. M1 numbers come only from the #569 `stats.ts` output. n = 5 never comes from `gh run rerun`. Pad fill time comes from `fillcheck.ts`.

### Benchmark section

Each issue that claims a number has one `## Benchmark` section under its summary, with these rows: Metric, Before, After, Condition, How to run, Pass rule, Guard, Owner, Claim. A tracker has a ledger table instead: child, metric, before, after, status. Write "not measured yet" in place of a number nobody has read, and say who reads it and by when.

## Artifacts and their rules

Every prose file follows the [tech-writer](../tech-writer/SKILL.md) skill and Simplified English.

### 1. Changelogs

- Root `CHANGELOG.md`, and the `CHANGELOG.md` of every app, package and extension whose folder changed since the base commit. The Changelogs paragraph of [`RELEASE_POLICY.md`](../../../RELEASE_POLICY.md) says which change goes where.
- Keep an empty `## [Unreleased]` heading above the new `## [X.Y.Z] — YYYY-MM-DD` entry.
- Sections: Highlights, Breaking, Migration, Added, Changed, Fixed, Security, Removed, Documentation, Internal. Link each item to its issue.
- The root entry carries an extensions outline and the UI and UX improvements. The maintainer counts those as proof that the product improves.
- The hocuspocus entry carries the full self-host Migration checklist: new env vars, migrations, backfills. A missing env var once held every email.
- Never auto-generate entries from commit subjects.

### 2. Versions and lockfile

Bump the product packages, and the extensions if they publish. Run `bun install`, then confirm `bun install --frozen-lockfile` passes. Commit `bun.lock` with the bumps.

### 3. Docs sync

Audit every public doc touched by the milestone's features, APIs, limits, or infra: `README.md`, `extensions/README.md`, `docs/self-hosting/{README,install}.md` (RAM, Traefik `Host(` count, tag), `docs/mcp/{README,reference}.md`, `docs/api/{README,authentication}.md`, `apps/hocuspocus.server/API.md`, `docs/media-in-markdown.md`, `RELEASE_POLICY.md`, and `AGENTS.md` router rows. Also check every `extensions/*/CHANGELOG.md` `## [Unreleased]` when workspace catalog/peer floors move (even if npm publish is held).

Refresh `.github/assets/star-demo-light.webp` and `.github/assets/star-demo-dark.webp` with `bun scripts/render-star-demo.ts --stars <n> --forks <n> --watching <n>`, using the counts from §Facts to gather. Update the recent commit rows in `.github/assets/star-demo.source.html` when needed. The script reuses Playwright from `packages/playground` and local `img2webp` (`brew install webp`). It fails if either file exceeds `500 KB`.

### 4. Release note

- File: RELEASE-NOTES.md in `Notes/` under a `release-X.Y.Z` folder (gitignored). It becomes the GitHub Release body.
- Use the [launch](../launch/SKILL.md) skill, mainly `references/shipped-changes.md`: outcome first ("You can now…"), major, medium and minor tiers, numbers only from the change.
- Use the approved warm tone from v2.0.1: one emoji per heading, the symptom before the fix, small tables, and a surprise at the end.
- **Promote outcomes only.** No known gaps, no refactor talk, no CI talk (maintainer ruling, 2026-10-13).
- **Plain words for a reader with no technical knowledge** (maintainer ruling, 2026-11-14). He rejected a card that said "Signed-out visitors can now run 0 of 3. Three notification functions now need a signed-in session": "user must know what's happened even those who have no technical idea and knowledge at all." The test: a person who never heard of JavaScript, p50, a store, MCP, a parser or "largest paint" reads the heading and its first sentence, and can retell what changed. Name what a person sees or does: "the home page sends your browser 75 % less code", not "Home JavaScript fell 75 %". Explain a needed term once, beside it: "typical (the middle request)". Keep technical words for a footnote or the CHANGELOG. The "Measured on" column follows §Benchmarks step 4. Plain never means rounder or bigger: copy every number, and keep its condition ("on one laptop", "not a speed gain"). This rule binds the release note, the demo's What's new, the banner and every X post and card.
- **Include a stats section,** for example "43 days in numbers". Every figure must trace to §Facts to gather.
- **Include a "⚡ Faster and steadier" section** when the release has benchmarks (§Benchmarks).
- **Scope is the release milestone, and only that milestone** (maintainer ruling, 2026-11-15). The note, the changelog version section, the demo's What's new, the banner, every X card and post, and the scoreboard counts cover only the issues in GitHub milestone `vX.Y.Z`. Start from `gh issue list --milestone vX.Y.Z --state all`, and map every commit since the last tag to its issues' milestones before you write a line. On 2.3.6 the first draft was written from all 90 commits since `v2.3.0`. Only 2 code commits closed v2.3.6 issues. The draft led with v2.3.8 link work and also claimed v2.3.7 and v2.4.0 items. He said: "I don't want to see the commit and achievement from that milestone in this milestone at all." Code from several milestones can sit on `main` together. Which commit the tag points at is his call at "start the release". Never decide it.
- **List every user-facing change: the note covers the whole changelog, not a pick.** Always finalize and verify all `CHANGELOG.md` files **before** drafting `RELEASE-NOTES.md` or `docs/DEMO.md` — never draft them in parallel from memory. Walk every `[X.Y.Z]` entry across root, `apps/*`, `packages/*`, and any touched `extensions/*` changelogs (even when an extension does not publish to npm, its user-visible changes such as `#805` Pele 1.13.0 still belong in the note). Before you call the note done, run `bun .agents/skills/release-product/scripts/note-coverage.ts X.Y.Z` and `bun .agents/skills/release-product/scripts/check-release.ts X.Y.Z`. `note-coverage.ts` reads every tracked `CHANGELOG.md` and prints every uncited entry, shared-issue entry, unreferenced entry, older Unreleased entry, out-of-milestone leak, and uncited milestone issue. Write an explicit decision for every printed line in `COVERAGE.md` inside that release's notes folder (the note line that covers it, or a named reason: internal, CI/deploy, admin-only, self-host internals, or already counted) and show the maintainer that file.
- **The devil is in the details** (maintainer ruling, 2026-11-09). A half mention is a miss: each detail gets its own clear line in user words. Write keys as ⌘+K (Ctrl+K), never `Mod+K`. One `#242` link once hid eighteen entries, among them the link keys, the link form cleanup and three privacy fixes. That is why the script has the shared-issue list. Promote the small details too: shortcuts, privacy wins, new refusal/error messages, small fixes and speed numbers sell the product.
- **The demo's What's new gets the same check.** Mirror every user-facing feature, security win, and `Faster and steadier` benchmark row from `RELEASE-NOTES.md` into `docs/DEMO.md` `## docs.plus X.Y.Z`, or state why a row stays release-note-only. Run `bun .agents/skills/release-product/scripts/check-release.ts X.Y.Z` to prove note-to-demo parity and zero `/demo/<term>` filter-link collisions.
- **The demo shows the editor's formats** (maintainer ruling, 2026-11-09). Write it like a pro user: ordered lists for steps, task lists (`- [x]`) for fixes, tables for keys and benchmarks, a bold lead per feature item, one `==highlight==` per section at most, a blockquote for one surprise or promise, and Mermaid for a flow. A section of plain paragraphs is not done. Keep every existing heading byte for byte. Every `/demo/<word>` link is a measured filter, and matching is per text run: never mark part of a multi-word term, and never introduce an existing `/demo/<term>` word into the new release section (`Pele`, `diagram`, `owner-only`, `offline copy`, `account`, `folder` all collided on 2.3.0/2.3.7). Only `/demo/released` may match across releases. `check-release.ts` verifies zero collisions and unique self-matching filter links automatically. `docs/DEMO.md` is over the 64 KiB Markdown replace cap, so publish it through the docs.plus MCP tools, section by section: keep every media block, replace the text around it, re-read before each edit, and never retry blind (#719–#722). Since #721, inline code can carry bold, italic, strike, highlight and links.
- Put the banner on top as a `<picture>` with a dark `source`, served from `https://docs.plus/demo-assets/`. Create the Release after the deploy, so these URLs work. On 2.1.0 the PNGs rode on Release assets while the deploy ran; that was a stopgap, and it added two download rows the maintainer questioned.

### 5. Demo page

- Source: `docs/DEMO.md`, shown at https://docs.plus/demo. It is a read-only document. The owner publishes it through the docs.plus MCP tools, section by section (§4).
- **A new picture written through the MCP needs its size in the Markdown.** The server leaves width and height empty, and the pad then draws the picture at 320×240. Add the size block on the image line, such as `{width=830 height=467}` for a 16:9 picture in the 830px column. No MCP tool can remove a picture after the write, so get this right the first time (found on 2.3.6).
- First run a feature-truth audit: check every claim on the page against the code, and fix the lines that are now wrong.
- Write the release's What's new in plain words, as §4 Release note rules: each H3 names what a reader can now do or see, before any detail.
- The page ends with one H1, `# 🆕 What's new`, newest release first. Add the release as `## docs.plus X.Y.Z` right under that H1, with the banner image, the date, and one H3 per headline. End each H3 with a filter link such as `/demo/connected%20app`. Never add a second What's new H1 (maintainer ruling, 2026-10-22).
- When the release has benchmarks, add a `### Faster and steadier` H3 with the Promote and Note rows, each with its condition (§Benchmarks). Keep that title in every release. End the H3 with a filter term that appears only in this release's H3, such as `/demo/lab%20test` on 2.3.6. So `/demo/steadier` opens the Faster section of every release, and that is accepted (ruled 2026-11-14).
- **Every new section gets a picture before the release** (maintainer ruling, 2026-11-09). That covers each section the release adds, and each section whose feature changes what a reader sees. 2.3.0 needed seven (`d18` to `d24`), because its link sections were written with none.
  - Build each picture from the house kit `kit.css`, in the untracked folder `Notes/PROPOSAL-demo/`, at 1280×720, as one HTML file beside it, such as `d18-link-icons.html`. The folder's README holds the rules. Never draw a second visual language.
  - A team works best: designers propose concepts through different lenses, an art director merges them into one brief per picture, one illustrator builds each picture, and a fresh reviewer checks it against the code. A drawn UI part that does not match the code is a blocker.
  - Render with headless Chrome at 1x: `--headless=new --hide-scrollbars --window-size=1280,720 --screenshot=<png> file://<html>`. Look at every PNG yourself before it ships.
  - When the server draws the real thing (a social card, say), render the real output, as the kit folder's `render-kinds.ts` script does in its `cards` folder.
  - Copy each PNG to `apps/webapp/public/demo-assets/`, and put it after the section's first paragraph with alt text that says what it shows.
  - Never picture a feature that production has off. Hold that picture and its text until the switch-on.

### 6. Banner

- Use the Claude Design canvas with the docs.plus design system (`Artifact` quickstart with `intent: "design"`). Make three or more concepts at 1280×720 and let the maintainer pick or combine.
- What worked on 2.1.0: a real pad scene (TOC, Find bar, AI app card, QR card, voice note), a big version number, and a strip of real numbers with Lucide icons. It ships in a light theme and a dark theme.
- **Use real product pieces.** Make the QR code with `.agents/skills/release-product/scripts/qr-svg.ts`; it opens the demo. Take AI logos and icons from `react-icons`, the same set as `apps/webapp/src/utils/aiAppBrands.ts`. Use only numbers from §Facts to gather.
- Third-party logos imply "works with". Confirm each one is true for MCP clients.
- **Render.** `.agents/skills/release-product/scripts/render-banner.js` (`bun <script> <artboard> <logo.svg> <out.html>`) expands the artboard into one page. Then render it at 2× with headless Chrome: `--headless=new --force-device-scale-factor=2 --window-size=1280,720 --screenshot=<out.png>`. Look at the PNG before saving it.
- Save `release-X.Y.Z-banner.png`, `release-X.Y.Z-banner-dark.png` and both HTML sources in `apps/webapp/public/demo-assets/`.
- **What the maintainer rejected on 2.3.0, in five rounds.** A banner that sells one feature, such as one hovercard on an empty well. A clean window with only two actions. A grid of equal tiles. Captions over the UI ("You paste", "A web page"). Each one read as a manual page, not as the product.
- **What the maintainer accepted on 2.3.0.** One real pad window as the stage: TOC, presence faces and an unread badge. Every new piece sits in it or breaks out of it, slightly tilted (−2.5°, 1.5° or 2°). The headline is a short verb beat ("Link it. Peek at it. Move it."), and the subline names every piece drawn. The strip holds five numbers with icon tiles.
- **Draw each piece from its code.** Read the component and its SCSS before you draw it: chip kinds and icons, preview layout and strings, the drag card, the ghost slot and the nest ring. A server-rendered image, such as the share card, goes in as the real PNG from production (`og:image`). Embed it in the HTML source as a `data:` URI, and point other logos at `../icons/logo.svg`, so the source works from disk and on docs.plus.
- **Apply the bench-card bar & strip rules to banners too.** Every after bar sits on a full-width track with zero end-glow (M1–M6), every bottom-strip KPI is unique (never repeat a card headline `%` in the strip), and topbar/popover UI (e.g., neutral icon-only save cloud + hover tooltip, real copy title `<title> (copy)`, real search input) must match the live component JSX verbatim.
- **Plain words on the banner too** (§4 Release note). The headline and subline must make sense to a reader with no technical knowledge.
- **Numbers come from the audited ledger only, and only from code shipped in this release** (§Benchmarks). A number marked "Note", a number that needs "dev build" or "on one laptop" beside it, or a gain whose commit shipped in an earlier tag (`git merge-base --is-ancestor`) stays in the release note, never on the banner. Quote exact canonical numbers (never rounded `1.39M`), and write `"none"` instead of forcing `"−100 %"` on a count to zero. On 2.3.0, a label count (37 `bug` issues) differed from the audited count (33 fixed). The ledger wins.
- **Before saving, check the live facts again.** That means the share card bytes, a repository's "Updated" date and every count. Recheck them if the release date slips.

### 7. Readiness

- Run `bun .agents/skills/release-product/scripts/check-release.ts X.Y.Z` and fix every error before handover. It enforces `note-coverage.ts`, `COVERAGE.md` completeness, `docs/DEMO.md` note parity, zero `/demo/<term>` filter-link collisions, editor formats, prose/banner hygiene, asset caps, and shipping-release credit.
- A panel of a head of engineering, a senior staff engineer and a tech writer reviews the whole diff and returns blockers.
- Run `LC_ALL=en_US.UTF-8 bun run check:ci`. Without the UTF-8 locale the script tests fail falsely.
- Run `bun run release:family --dry-run` when extensions publish. Expect only the clean-tree and npm-login checks to fail before commit.
- Check the fixed UI in a browser at phone width and on desktop.

## Ship

The maintainer runs these steps, in this order.

1. Commit in groups: fixes first, then `chore(extensions)`, `chore(release): docs.plus X.Y.Z`, `docs(demo)`, and any skill or tooling commit.
2. `git push origin main`. The pre-push hook runs the full `check:ci`, about 10 minutes.
3. **Deploy.** A plain push does not deploy. New `public/` assets need an empty `(build): front` commit and a push. Wait until `curl -sI https://docs.plus/demo-assets/release-X.Y.Z-banner.png` shows `content-type: image/png`. Before the deploy, that URL answers `200 text/html`.
4. **Extensions**, if they publish. The npm account uses a Chrome passkey, so no 6-digit code exists. Publish each package with `(cd extensions/<pkg> && bun publish)` and approve in the browser. Tick "skip two-factor for 5 minutes" so the rest go through. Wait until `npm view <pkg> dist-tags.latest --prefer-online` shows the new version for every package. Then run `bun run release:family`: it skips the publishes, then creates and pushes one tag per package.
5. `git tag vX.Y.Z && git push origin vX.Y.Z`, after the deploy commit. Product tags are **lightweight** (never `-a`, never `git push --tags`).
6. `gh release create vX.Y.Z --title "docs.plus X.Y.Z" --latest --notes-file Notes/release-X.Y.Z/RELEASE-NOTES.md`, after the banner is live.
7. Publish the changed `docs/DEMO.md` sections on /demo through the docs.plus MCP tools, then check the banner in light and dark, and that every new picture loads.
8. Check that the `Context7: refresh library` run for the GitHub Release is green. GitHub starts it only when the tagged commit holds `.github/workflows/context7-refresh.yml`. If no run appears, run `gh workflow run context7-refresh.yml`.

## Traps that bit on 2.1.0

- `release-family.ts` still asks for a 6-digit code. With a passkey, use the by-hand publish in §Ship step 4.
- npm can take minutes to show a new version. hypermultimedia took the longest. A second `bun publish` then answers 403 "cannot publish over", which is harmless.
- The pre-push hook runs `check:ci` for a tag push too.
- A CI Cypress run can fail where local passes. A real key sent right after `editor.commands.focus()` can be lost, because Tiptap focuses in the next animation frame. Wait for `.should('have.focus')` first.
- `gh release create` is not idempotent. Use `gh release edit` after the first run.
- The quickstart check takes folder names (`extension-indent`), not paths.
- `release-family.ts` refuses a dirty tree. Prove changes need their own commit before a rerun.
