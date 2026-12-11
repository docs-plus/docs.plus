<!-- markdownlint-disable MD024 -->

# Changelog

All notable changes to `@docs.plus/github-relay` are documented here.

This app is private and ships inside docs.plus, so each heading names the docs.plus release that carried the change. The `version` in its `package.json` is not a release line. Section headings follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) plus the house order in [`RELEASE_POLICY.md`](../../RELEASE_POLICY.md).

---

## [Unreleased]

## [2.4.0] — 2026-12-11

### Added

- Add Discord channel permission verification (`src/discord/permissions.ts`) at startup and on a timer. Expose channel status on internal `GET /health` and gate `CI/CD GitHub Relay` deploys on definitive permission denials.
- Add Grafana Loki alert rule (`incident-github-relay-delivery`) for dropped Discord jobs, failed channel permission checks, and scheduled digest failures.
- Initial standalone `@docs.plus/github-relay` Bun and SQLite webhook relay service (`apps/github-relay/`).
  - Verifies GitHub webhook signatures (`X-Hub-Signature-256`) on `POST /webhook/github` and returns `202` in milliseconds into per-channel SQLite WAL FIFO queues with delivery-ID deduplication, batch windows, star cooldowns, and `entity -> message_id` anchors.
  - Renders live-updating Discord Components V2 cards via the REST-only Bot API (updating existing anchors with `PATCH`, threading updates via `message_reference`), posts scheduled weekday triage digests to `#triage` plus 2-week (alternate Fridays) and monthly (1st of month) shipped reports to `#github` (commits, releases, merged PRs, closed issues, contributors, stars, and open `Up for grabs` issues), and exposes `GET /health` plus internal `POST /internal/digest`.
  - Ships with `Dockerfile`, `.env.example`, `discord-users.json`, and 30 unit tests (`bun run --filter @docs.plus/github-relay test`).

### Fixed

- Recheck unhealthy Discord channels every 4 minutes, stamp the timer before the request, and log recovery when checks pass again. Staying inside Loki's 10-minute window stops `incident-github-relay-delivery` from flapping every 11 minutes.
- Convert GitHub Markdown pipe tables in release notes into Discord bullet lists instead of raw `|` lines. Preserve `<br>` inside table cells and inline code tags during HTML stripping.
- Link product release cards to `CHANGELOG.md` and resolve real `Compare Diff` URLs from the release body or previous matching tag. Omit the button when no previous tag exists instead of duplicating the release tag URL.
- Release stored `X-GitHub-Delivery` IDs when a queued job drops, so manual GitHub redelivery succeeds after fixing the cause.
- Cap Discord link button URLs at 512 characters and block cross-repo compare URL traversal.
- Fall back to unauthenticated GitHub REST requests when a configured `GITHUB_TOKEN` returns `401` or `403`, so an expired or org-blocked token does not zero out snapshots.
- Record `X-GitHub-Delivery` only after JSON parsing succeeds, so malformed `400` payloads do not burn delivery IDs before redelivery.
- Extracted batch coalescing into `src/queue/batcher.ts` with single-flight flush awaited in `stop()` and atomic peek-then-transaction deletes, persisted projected entity state synchronously on webhook ingestion, enforced strict per-channel FIFO ordering across retries while dropping terminal 4xx jobs, added 15 s timeouts on all Discord and GitHub fetches, fixed `clampRetryMs` and outage digest `runKey` handling, hardened ingress body caps and sanitization/Components V2 text budgets, and updated existing triage anchors on lifecycle transitions (`43` unit tests; wired into `quality-lint.yml`).
