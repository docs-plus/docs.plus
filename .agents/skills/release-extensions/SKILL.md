---
name: release-extensions
description: Publish or cut a release of the @docs.plus/extension-* packages — package contract, release-family flow, OTP publish, version doctrine, preflight gates, and CHANGELOG style. Use when publishing, cutting a release, bumping an extension version, or preparing a CHANGELOG for npm.
---

# Releasing the `@docs.plus/extension-*` family

`RELEASE_POLICY.md` at the repo root is authoritative for versioning doctrine. Moved verbatim out of the repo-root [AGENTS.md](../../../AGENTS.md).

## Publishing And Releases

### Extension Package Contract

- Publish workspace extensions under the org-owned `@docs.plus` scope.
- `exports.require.types` must point to `./dist/index.d.cts`, not `.d.ts`.
- `sideEffects` must include CSS, e.g. `['**/*.css']`; do not use bare `false`.
- Every scoped package needs `publishConfig.access: "public"` or `bun publish` defaults to private and can 402.
- Package metadata should include `homepage`, `bugs`, and discovery-oriented `keywords`.
- **Public-facing docs follow the family install policy and stay cohesive.** Install lines for extension users follow the open-source norm (maintainer ruling, 2026-09-22). The Install block holds `npm install <pkg>` alone, so a copy runs one command. The next line names `pnpm add`, `yarn add`, and `bun add` with the full package name. Other install or remove commands in the docs use npm (`npm install`, `npm uninstall`). Add no `@next` soak lines. Contributor docs (`CONTRIBUTING.md`, repo scripts) stay Bun, because the monorepo needs it. This mirrors `extensions/README.md`. Keep the package READMEs at structural parity: shared Install/Contributing/Family boilerplate, and a framework-neutral `new Editor` Quickstart from `@tiptap/core`, not React `useEditor`. Use no per-package marketing taglines, and no `chrome` in any prose (use "UI"/"shell"/"toolbar", same as the §Code Quality vocabulary rule).
- **A package README is a short npm start page. The detail lives in `docs/*.md`.** The H2 spine is Why use it, Install, Quickstart, Caveats, Common tasks, Documentation, Part of docs.plus, Contributing, License. `Nodes` and `Gallery` are optional, and they sit before Documentation. The Quickstart must give a visible result from copy and paste alone. Caveats keeps only the silent failures. New reference text goes into the package `api.md` or a topic file in `docs/`, not into the README. `files` never ships `docs/`, so README links to it are absolute `blob/main` URLs. Links inside `docs/` stay relative. Do not re-add `/docs/` to a package `.gitignore`, or every README link returns 404.
- **The Quickstart has a live twin, and AI agents read the README.** `examples/vanilla/main.ts` holds the README Quickstart code word for word, and the "Open in StackBlitz" button runs it. `scripts/extension-preflight.sh` fails when the two drift; `bun scripts/check-quickstart-example.ts --write <extension-dir>` regenerates the example from the README. The README Caveats are the one home for silent failures, and `docs/api.md` Caveats must contain every README caveat. No `llms.txt` or adopter Agent Skill ships: on 2026-09-22 an eval scored the README alone 48 of 48, the same as README plus those files. At each release, compare the `context7.json` rules with the README Caveats.
- Extension publish audits expect every package at parity. Parity covers: package-local `CONTRIBUTING.md`, `bunx` release lifecycle hooks, README gallery assets via `docs:screenshots`, CI extension tests, and harness docs centralized in `extensions/README.md`. The gallery holds a hero plus `<details>`/`<picture>` scenes. Use no JS carousels. GitHub/npm READMEs are static HTML only. The cutover and e2e READMEs link to `extensions/README.md`, and do not duplicate its ports or scripts. Preview collapsible README galleries on GitHub or `bunx grip <readme>` — VS Code's default Markdown preview often won't render `<details>`/`<picture>`.
- Adding any root re-export through `src/index.ts` or `src/utils/index.ts` is a minor release, not a patch.
- Resolve `[Unreleased]` to a real version before `bun run build`, `bun pm pack`, and `bun publish`.
- **Re-record the README demo GIF before a publish that adds visible features.** npm freezes the README text and its alt text at publish; the GIF itself loads from `main`. Run `bun run docs:gif` (hyperlink, hypermultimedia, mermaid). The hyperlink story uses the playground's `?demo=on` mode and draws each shortcut on screen. On 2.3.0, recording the full story found a real bug: an edit that renamed an address-text link removed the link (`51fab3ed3`).
- **Test on the versions that npm users get, not only on our pins.** Root `overrides` hold `prosemirror-view` at `1.42.6`, but a fresh npm install takes the newest version that `@tiptap/pm` allows. #980 broke every link click for new users while all our tests passed. Before a family publish, do both steps by hand until #982 adds a check:
  1. Copy the repo outside the working tree. Raise every Tiptap and ProseMirror pin to the npm versions together, and drop the `@tiptap/core` and `@tiptap/extension-list` patches. Then run all six browser suites. A mix of old and new ProseMirror packages gives false failures.
  2. Pack the six packages, install them with npm in an empty project, and click a link in Chrome.
- **After `bun publish`, check npm through the registry, not by hand-built URLs.** `dist-tags.latest` updates within about a minute, but the tarball can answer 404 on the CDN for about three more minutes. Read `versions[X].dist.tarball` from `https://registry.npmjs.org/@docs.plus%2F<pkg>` and wait for a 200 before you inspect the published files.
- **The Extension Lab shows the published packages, so update it after each publish.** Its code is in the repo `HMarzban/tiptap-editor-demo`, and it installs from npm, not from this workspace. Raise the six versions there, run `bun install` and `bun run ci`, and try the changed features. A push to its `main` deploys it. Its example files are copied by users and AI agents, so change them when an option they use changes. Link to a package as `https://lab.docs.plus/<extension>/`, for example `https://lab.docs.plus/hyperlink/`.
- `prepublishOnly` runs `release-preflight`; it asserts:
  - publisher user-agent is `bun/*`;
  - every `dist/...` path in the consumer's `exports` map exists on disk;
  - no literal `catalog:` leaks into built bundles.

### Release And Publish

- `RELEASE_POLICY.md` is authoritative for versioning doctrine, cutover phase, lockstep activation, `release:family`, CHANGELOG style, soak/promotion, CI guards, and readiness checklists. Bullets below are the operational subset agents need at the keyboard.
- Phase 2 lockstep has been active since 2026-10-13: all publishable extensions ship together at one version through `release:family`. Phase 1 cutover is complete; all five shipped `2.0.0` independently on 2026-08-11. `.github/workflows/lockstep-guard.yml` fails a PR whose extension versions differ, unless the PR has the `lockstep-bypass` label.
- Lockstep release entry:

```bash
bun run release:family
```

The only root release/publish script is `"release:family": "bun scripts/release-family.ts"`. Do not reintroduce the removed `release`, `release:major`, `release:minor`, `release:patch`, `version*`, or parallel `publish` scripts.

- Publishing happens on the maintainer laptop because npm 2FA-on-write requires OTP. Do not put `NPM_TOKEN` in CI for publishing:

```bash
bun publish --tag latest --otp <6-digit>
```

- Releases are stable-only: every publish goes to the default `latest` tag when the maintainer decides it is ready. There is no `@next` dist-tag, no soak window, and no promotion step. `RELEASE_POLICY.md` §Release Readiness records that decision on 2026-07-07. The webapp already soaks every change from `workspace:*` source in production before npm sees it.
- Release tags are `<package-name>@<semver>` (e.g. `@docs.plus/extension-hyperlink@2.0.0`). `v<semver>` is reserved only as a fallback for future repo-wide releases.
- Release notes use the state-machine `awk` slice; the range form fails because both ends can match the same heading:

```bash
awk '/^## /{ if (found) exit; if (/^## \[<ver>\]/) found=1 } found' extensions/<pkg>/CHANGELOG.md
```

- Announcement happens after npm publish:
  - The product GitHub Release is the announcement gate. It names each extension version.
  - Discord `#github` and `#releases`: delivered by `apps/github-relay` via the GitHub repository webhook (`DISCORD_GITHUB_CHANNEL_ID` and `DISCORD_RELEASES_CHANNEL_ID` in `/opt/projects/prod.docs.plus/.env.github-relay`).
  - Release cards: extension releases show a pinned `npm install <pkg>@<version>` hint; `v*` product releases omit npm install. Pre-release formatting stays dormant because releases are stable-only.

### Extension Version Doctrine

- All publishable `@docs.plus/extension-*` packages share the same major, tracking the docs.plus product line.
- `1.x` = 2023 product line.
- `2.x` = docs.plus alpha v2.
- Extensions are leaf packages; lockstep is policy, not graph-forced.
- Family-release script invariants in `scripts/release-family.ts`:
  - Use `spawnSync` helper calls, no shell strings, so the OTP stays off the shell command line and out of shell history. The spawned `bun publish` still carries it in its own argv, so `ps` can read it for the life of that child.
  - It creates no per-package GitHub Release. It pushes the tags, and the product Release announces the family (`RELEASE_POLICY.md` §Product, ruled 2026-08-26).
  - Push an explicit tag list only. Never run `git push --tags`.
- CLI flags: `--dry-run`, `--allow-noop`, `--generate-noop-changelogs`, `--help`. Publishes always target the default `latest` tag; the former `--tag <next|latest>` flag was removed with the stable-only decision.
- Preflight aggregates errors before any OTP prompt:
  1. lockstep;
  2. CHANGELOG entries;
  3. `dist/` freshness against `src/`;
  4. per-package `prepublishOnly`;
  5. clean working tree and `HEAD` matches `origin/main`;
  6. `npm whoami` and `git user.email`;
  7. local and remote tag collisions — except a local tag on `HEAD` whose version is already on npm, which a previous run wrote;
  8. no-op detection via `git diff <prevTag>..HEAD -- extensions/<pkg>/src/`.
- CHANGELOG style guide — prose follows the [Simplified English house standard](../tech-writer/SKILL.md#simplified-english-house-standard):
  - Themed sections per major: Highlights, Breaking, Added, Changed, Fixed, Security, Removed, Documentation, Internal.
  - Include code-diff migration guides and one-shot rename scripts for mechanical changes.
  - Disclose mispublishes/unpublishes honestly.
  - Add a brief pre-X.0 development history when public versions diverge from internal milestones.
  - Never auto-generate entries from commit subjects. Lerna/Changesets/Release-Please are not adopted.
