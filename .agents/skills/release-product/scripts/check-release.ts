// Deterministic pre-handover audit for a docs.plus product release.
// Catches the repeat mistakes from v2.1.0, v2.3.0, v2.3.6 and v2.3.7:
//   1. Milestone leaks or unlogged exclusions in RELEASE-NOTES.md / COVERAGE.md
//   2. Missing benchmark rows or user-facing items between RELEASE-NOTES.md and docs/DEMO.md
//   3. Accidental /demo/<term> filter-link collisions or missing editor formats in docs/DEMO.md
//   4. Earlier-release commits credited to this release (git merge-base vs previous tag)
//   5. Rounded numbers, "% faster", Mod+ keys, laptop/dev qualifiers or forced "-100 %" on banners
//   6. Version/install.md/banner/star-demo asset drift
//
// Usage:
//   bun .agents/skills/release-product/scripts/check-release.ts <X.Y.Z>
import { execSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'

const version = process.argv[2]
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('usage: bun .agents/skills/release-product/scripts/check-release.ts <X.Y.Z>')
  process.exit(2)
}

const errors: string[] = []
const warnings: string[] = []

const read = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf8') : null)

const run = (cmd: string): { ok: boolean; out: string } => {
  try {
    return {
      ok: true,
      out: execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    }
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string }
    return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

// ---------------------------------------------------------------------------
// 1. Versions, docs/self-hosting/install.md, and static release assets
// ---------------------------------------------------------------------------
for (const pkgPath of ['apps/webapp/package.json', 'apps/hocuspocus.server/package.json']) {
  const raw = read(pkgPath)
  if (!raw) {
    errors.push(`Missing ${pkgPath}`)
    continue
  }
  const pkg = JSON.parse(raw) as { version?: string }
  if (pkg.version !== version) {
    errors.push(`${pkgPath} version is "${pkg.version}", expected "${version}"`)
  }
}

const installMd = read('docs/self-hosting/install.md')
if (!installMd) {
  errors.push('Missing docs/self-hosting/install.md')
} else if (!installMd.includes(`v${version}`)) {
  errors.push(`docs/self-hosting/install.md does not reference tag v${version}`)
}

for (const asset of ['.github/assets/star-demo-light.webp', '.github/assets/star-demo-dark.webp']) {
  if (!existsSync(asset)) {
    errors.push(`Missing ${asset}`)
  } else {
    const kb = statSync(asset).size / 1024
    if (kb > 500) errors.push(`${asset} is ${kb.toFixed(1)} KB (cap is 500 KB)`)
  }
}

const bannerLightPng = `apps/webapp/public/demo-assets/release-${version}-banner.png`
const bannerDarkPng = `apps/webapp/public/demo-assets/release-${version}-banner-dark.png`
const bannerLightHtml = `apps/webapp/public/demo-assets/release-${version}-banner.html`
const bannerDarkHtml = `apps/webapp/public/demo-assets/release-${version}-banner-dark.html`

for (const path of [bannerLightPng, bannerDarkPng, bannerLightHtml, bannerDarkHtml]) {
  if (!existsSync(path)) errors.push(`Missing release banner file: ${path}`)
}

// ---------------------------------------------------------------------------
// 2. Release note + note-coverage.ts + COVERAGE.md
// ---------------------------------------------------------------------------
const notePath = `Notes/release-${version}/RELEASE-NOTES.md`
const coveragePath = `Notes/release-${version}/COVERAGE.md`
const note = read(notePath)
if (!note) {
  errors.push(`Missing ${notePath}`)
} else {
  if (!note.includes(`release-${version}-banner.png`)) {
    errors.push(`${notePath} does not include light banner release-${version}-banner.png`)
  }
  if (!note.includes(`release-${version}-banner-dark.png`)) {
    errors.push(`${notePath} does not include dark banner release-${version}-banner-dark.png`)
  }

  // Run note-coverage.ts and verify 0 out-of-milestone citations + COVERAGE.md entries
  const covRun = run(`bun .agents/skills/release-product/scripts/note-coverage.ts ${version}`)
  if (!covRun.ok) {
    errors.push(`note-coverage.ts ${version} failed:\n${covRun.out.trim()}`)
  } else {
    const out = covRun.out
    const strayMatch = out.match(/The note cites issues outside v[\d.]+ — remove them \((\d+)\):/)
    if (strayMatch && Number(strayMatch[1]) > 0) {
      errors.push(`${notePath} cites ${strayMatch[1]} issue(s) outside milestone v${version}`)
    }

    const coverageMd = read(coveragePath)
    if (!coverageMd) {
      errors.push(
        `Missing ${coveragePath} (must log a decision for every line from note-coverage.ts)`
      )
    } else {
      // Every uncited milestone issue from note-coverage.ts must appear in COVERAGE.md
      const unnamedBlock = out.match(
        /v[\d.]+ issues the note does not cite[^\n]*\(\d+\):\n([\s\S]*?)\n\nFor each line/
      )
      if (unnamedBlock) {
        const missingIssues = [...unnamedBlock[1].matchAll(/#(\d+)/g)].map((m) => m[1])
        for (const num of missingIssues) {
          if (!new RegExp(`#${num}\\b`).test(coverageMd)) {
            errors.push(
              `Uncited v${version} issue #${num} has no exclusion reason in ${coveragePath}`
            )
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 3. docs/DEMO.md — structure, formats, filter-link collisions, note parity
// ---------------------------------------------------------------------------
const demoMd = read('docs/DEMO.md')
if (!demoMd) {
  errors.push('Missing docs/DEMO.md')
} else {
  const whatsNewMatches = [...demoMd.matchAll(/^# .*What's new/gm)]
  if (whatsNewMatches.length !== 1) {
    errors.push(
      `docs/DEMO.md must have exactly 1 "# 🆕 What's new" H1 (found ${whatsNewMatches.length})`
    )
  }

  const whatsNewIdx = demoMd.indexOf("# 🆕 What's new")
  const heading = `## docs.plus ${version}`
  const secStart = demoMd.indexOf(heading, whatsNewIdx >= 0 ? whatsNewIdx : 0)
  if (secStart < 0) {
    errors.push(`docs/DEMO.md is missing "${heading}" under "# 🆕 What's new"`)
  } else {
    // Must be the first ## under # 🆕 What's new (newest release first)
    const firstSubIdx = demoMd.indexOf('\n## ', whatsNewIdx)
    if (firstSubIdx >= 0 && firstSubIdx + 1 !== secStart) {
      errors.push(`"${heading}" must be the first release section under "# 🆕 What's new"`)
    }

    const nextSec = demoMd.indexOf('\n## ', secStart + heading.length)
    const sec = demoMd.slice(secStart, nextSec < 0 ? undefined : nextSec)
    const rest = demoMd.slice(0, secStart) + (nextSec < 0 ? '' : demoMd.slice(nextSec))

    // Banner image present
    if (!sec.includes(`/demo-assets/release-${version}-banner.png`)) {
      errors.push(`docs/DEMO.md "${heading}" is missing /demo-assets/release-${version}-banner.png`)
    }

    // Editor format checks (feedback_demo_uses_every_format)
    if (!/==[^=\n]+==/.test(sec)) {
      errors.push(`docs/DEMO.md "${heading}" needs one ==highlight== (editor formats rule)`)
    }
    if (!/^- \[x\] /m.test(sec) && !/^\d+\. /m.test(sec)) {
      errors.push(
        `docs/DEMO.md "${heading}" needs a task list (- [x]) or ordered list (editor formats rule)`
      )
    }
    if (!/^\| .* \|$/m.test(sec)) {
      errors.push(`docs/DEMO.md "${heading}" has no Markdown table`)
    }

    // Filter-link collision check against EVERY existing /demo/<term> link outside this section
    const outsideTerms = [
      ...new Set(
        [...rest.matchAll(/\[[^\]]+\]\(\/demo\/([^)\s#?]+)/g)].map((m) => decodeURIComponent(m[1]))
      )
    ]
    for (const term of outsideTerms) {
      // /demo/released is intentionally shared across all release entries
      if (term.toLowerCase() === 'released') continue
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s-]+/g, '[\\s-]+')
      const hit = sec.match(new RegExp(escaped, 'i'))
      if (hit) {
        errors.push(
          `docs/DEMO.md filter collision: existing /demo/${encodeURIComponent(term)} matched "${hit[0]}" inside "${heading}"`
        )
      }
    }

    // Check that the new section defines at least one /demo/<term> filter link unique to itself
    const ownTerms = [
      ...new Set(
        [...sec.matchAll(/\[[^\]]+\]\(\/demo\/([^)\s#?]+)/g)].map((m) => decodeURIComponent(m[1]))
      )
    ]
    if (!ownTerms.length) {
      errors.push(`docs/DEMO.md "${heading}" must include a /demo/<term> filter link`)
    } else {
      for (const term of ownTerms) {
        const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s-]+/g, '[\\s-]+')
        const rx = new RegExp(escaped, 'i')
        if (!rx.test(sec)) {
          errors.push(
            `docs/DEMO.md "${heading}" filter link /demo/${term} does not match its own section`
          )
        }
        if (rx.test(rest)) {
          errors.push(
            `docs/DEMO.md "${heading}" filter link /demo/${term} also matches outside "${heading}" (choose a unique phrase)`
          )
        }
      }
    }

    // Note-to-Demo benchmark table parity check
    if (note) {
      const noteTableIdx = note.indexOf('## ⚡ Faster and steadier')
      if (noteTableIdx >= 0) {
        if (!sec.includes('### Faster and steadier')) {
          errors.push(
            `RELEASE-NOTES.md has "## ⚡ Faster and steadier" but docs/DEMO.md "${heading}" lacks "### Faster and steadier"`
          )
        } else {
          const nextH2 = note.indexOf('\n## ', noteTableIdx + 1)
          const notePerf = note.slice(noteTableIdx, nextH2 < 0 ? undefined : nextH2)
          const isTableDataRow = (m: RegExpMatchArray) =>
            !/^\s*-+\s*$/.test(m[2]) && !/^\s*Before\s*$/i.test(m[2])
          const noteRows = [
            ...notePerf.matchAll(/^\|([^|\n]+)\|([^|\n]+)\|([^|\n]+)\|([^|\n]+)\|([^|\n]+)\|$/gm)
          ].filter(isTableDataRow)
          const demoRows = [
            ...sec.matchAll(/^\|([^|\n]+)\|([^|\n]+)\|([^|\n]+)\|([^|\n]+)\|([^|\n]+)\|$/gm)
          ].filter(isTableDataRow)

          if (demoRows.length < noteRows.length) {
            errors.push(
              `docs/DEMO.md "${heading}" Faster table has ${demoRows.length} rows, fewer than RELEASE-NOTES.md (${noteRows.length} rows)`
            )
          }

          // Check every RELEASE-NOTES.md benchmark "Now" figure appears in docs/DEMO.md section
          for (const row of noteRows) {
            const label = row[1].replace(/[*`]/g, '').trim()
            const nowVal = row[3].replace(/[*`]/g, '').trim()
            const changeVal = row[4].replace(/[*`]/g, '').trim()
            if (!/%|none/i.test(changeVal)) {
              errors.push(
                `RELEASE-NOTES.md row "${label}" Change column "${changeVal}" must include a % or "none"`
              )
            }
            // Extract primary numeric token from "Now" (e.g. "1 row", "0 of 624", "274.5 ms", "1,527")
            const numToken = nowVal.match(
              /[\d,.]+(?:\s*(?:ms|s|MB|MiB|KiB|B|bytes|lines|rows?))?/
            )?.[0]
            if (numToken && !sec.includes(numToken)) {
              warnings.push(
                `RELEASE-NOTES.md benchmark "${label}" (Now: ${nowVal}) may be missing from docs/DEMO.md "${heading}"`
              )
            }
          }
        }
      }
      const noteSaferIdx = note.indexOf('## 🔒 Safer by default')
      if (noteSaferIdx >= 0 && !sec.includes('### Safer by default')) {
        errors.push(
          `RELEASE-NOTES.md has "## 🔒 Safer by default" but docs/DEMO.md "${heading}" lacks "### Safer by default"`
        )
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Prose, terminology & banner hygiene
// ---------------------------------------------------------------------------
const checkSurfaceProse = (label: string, text: string) => {
  // Never write "% faster" — always "% less time"
  const fasterMatches = [...text.matchAll(/\d+\s*%\s+faster\b/gi)]
  for (const m of fasterMatches) {
    errors.push(`${label}: writes "${m[0]}" — use "% less time" instead`)
  }
  // Never write Mod+ key notation in user prose
  const modKey = text.match(/\bMod\+[A-Za-z0-9]/g)
  if (modKey) {
    errors.push(`${label}: writes "${modKey[0]}" — use ⌘+K (Ctrl+K) notation`)
  }
  // Never say "outline" for TOC in user prose (ignore code spans)
  const stripped = text.replace(/`[^`]*`/g, '')
  if (/\bdocument outline\b|\boutline panel\b|\bheading outline\b/i.test(stripped)) {
    errors.push(`${label}: uses "outline" for TOC — say "TOC"`)
  }
}

if (note) checkSurfaceProse(notePath, note)
if (demoMd) {
  const start = demoMd.indexOf(`## docs.plus ${version}`)
  if (start >= 0) {
    const next = demoMd.indexOf('\n## ', start + 1)
    checkSurfaceProse(`docs/DEMO.md [${version}]`, demoMd.slice(start, next < 0 ? undefined : next))
  }
}

for (const bannerPath of [bannerLightHtml, bannerDarkHtml]) {
  const html = read(bannerPath)
  if (!html) continue
  const visible = html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ')
  checkSurfaceProse(bannerPath, visible)
  if (/\b(?:on one laptop|dev build|local test|local docker)\b/i.test(visible)) {
    errors.push(
      `${bannerPath}: contains laptop/dev/local condition — keep laptop-only numbers in RELEASE-NOTES.md, not on the banner`
    )
  }
  if (/[-−]100[\s\u202f]*%/.test(visible)) {
    warnings.push(
      `${bannerPath}: contains "−100 %" — count-to-zero reads better as "none" (check maintainer ruling)`
    )
  }
  if (/\b\d+\.\d+[MK]\b/.test(visible)) {
    errors.push(
      `${bannerPath}: contains abbreviated rounded count (e.g. "1.39M") — quote exact canonical numbers`
    )
  }
}

// ---------------------------------------------------------------------------
// 5. Shipping-release credit check (git merge-base against previous product tag)
// ---------------------------------------------------------------------------
const rootChangelog = read('CHANGELOG.md') ?? ''
const prevTagMatch = [...rootChangelog.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)]
  .map((m) => m[1])
  .find((v) => v !== version)

if (prevTagMatch) {
  const prevTag = `v${prevTagMatch}`
  const tagExists = run(`git rev-parse --verify --quiet ${prevTag}`).ok
  if (tagExists) {
    const secStart = rootChangelog.indexOf(`## [${version}]`)
    const nextSec = secStart >= 0 ? rootChangelog.indexOf('\n## [', secStart + 1) : -1
    const section =
      secStart >= 0 ? rootChangelog.slice(secStart, nextSec < 0 ? undefined : nextSec) : ''
    const shas = [...new Set([...section.matchAll(/\b([0-9a-f]{9,40})\b/g)].map((m) => m[1]))]
    for (const sha of shas) {
      if (run(`git merge-base --is-ancestor ${sha} ${prevTag}`).ok) {
        warnings.push(
          `CHANGELOG.md [${version}] cites commit ${sha} which is already in ${prevTag} — confirm shipping-release credit ("shipped in ${prevTagMatch}, measured here")`
        )
      }
    }
  }
}

// Check for unnumbered (no #issue) entries left in CHANGELOG.md [Unreleased] so standalone
// changes (like README visual demos or docs updates without an issue) are never silently missed.
const unreleasedStart = rootChangelog.indexOf('## [Unreleased]')
if (unreleasedStart >= 0) {
  const nextHeading = rootChangelog.indexOf('\n## [', unreleasedStart + 1)
  const unreleased = rootChangelog.slice(unreleasedStart, nextHeading < 0 ? undefined : nextHeading)
  let sub = ''
  for (const raw of unreleased.split(/\n(?=(?:### |- ))/)) {
    const h = raw.match(/^### (\w+)/)
    if (h) {
      sub = h[1]
      continue
    }
    if (!raw.startsWith('- ')) continue
    if (!['Added', 'Changed', 'Fixed', 'Security', 'Documentation'].includes(sub)) continue
    if (!/#\d+\b|\/issues\/\d+\b/.test(raw)) {
      const preview = raw.slice(2).replace(/\s+/g, ' ').slice(0, 95)
      warnings.push(
        `CHANGELOG.md [Unreleased] ${sub} has an unnumbered entry (verify it belongs in a later release, not ${version}): ${preview}`
      )
    }
  }
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
console.log(`Release audit for docs.plus ${version}`)
console.log(`  Errors:   ${errors.length}`)
console.log(`  Warnings: ${warnings.length}`)

if (warnings.length) {
  console.log('\nWarnings:')
  for (const w of warnings) console.log(`  - ${w}`)
}
if (errors.length) {
  console.log('\nErrors (blockers):')
  for (const e of errors) console.log(`  - ${e}`)
  process.exit(1)
}
console.log('\nPASS — release kit checks passed.')
