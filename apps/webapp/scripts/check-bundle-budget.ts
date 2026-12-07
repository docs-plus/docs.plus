#!/usr/bin/env bun
/**
 * Checks gzipped JS route totals against apps/webapp/scripts/bundle-budget.json.
 * Reads .next/build-manifest.json and .next/react-loadable-manifest.json after build:ci.
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

const ROUTES = ['_app', '/', '/[...slugs]'] as const
type BudgetRoute = (typeof ROUTES)[number]

interface BuildManifest {
  pages?: Record<string, string[]>
}

interface LoadableEntry {
  id?: string | number
  files?: string[]
}

type ReactLoadableManifest = Record<string, LoadableEntry>

const DOCUMENT_PAGE_KEY = /(?:^|\/)\[\.\.\.slugs\]\.tsx\s*->\s*.*DocumentPage$/

function fail(message: string): never {
  console.error(`check-bundle-budget: ${message}`)
  process.exit(1)
}

function readJson<T>(filePath: string, label: string): T {
  if (!existsSync(filePath)) {
    fail(`missing ${label} at ${filePath}. Run webapp build:ci first.`)
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    fail(`invalid JSON in ${label} (${filePath}): ${detail}`)
  }
}

function requirePageFiles(manifest: BuildManifest, route: string): string[] {
  const files = manifest.pages?.[route]
  if (!Array.isArray(files) || files.length === 0) {
    fail(`build-manifest.json has no files for route "${route}"`)
  }
  return files
}

function collectDocumentPageChunks(loadable: ReactLoadableManifest): string[] {
  const matches = Object.entries(loadable).filter(([key]) => DOCUMENT_PAGE_KEY.test(key))
  if (matches.length === 0) {
    fail('react-loadable-manifest.json has no DocumentPage entry for [...slugs].tsx')
  }
  const files: string[] = []
  for (const [, entry] of matches) {
    if (Array.isArray(entry?.files)) {
      files.push(...entry.files)
    }
  }
  return files
}

function uniqueJsFiles(groups: string[][]): string[] {
  const seen = new Set<string>()
  for (const group of groups) {
    for (const file of group) {
      if (file.endsWith('.js')) seen.add(file)
    }
  }
  return [...seen]
}

function formatInt(n: number): string {
  return n.toLocaleString('en-US')
}

function formatDelta(delta: number): string {
  const sign = delta > 0 ? '+' : ''
  return `${sign}${formatInt(delta)}`
}

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    print: { type: 'boolean', default: false },
    'next-dir': { type: 'string' },
    budget: { type: 'string' }
  },
  strict: true
})

const nextDir = resolve(values['next-dir'] ?? resolve(import.meta.dir, '../.next'))
const budgetPath = resolve(values.budget ?? resolve(import.meta.dir, 'bundle-budget.json'))

const buildManifest = readJson<BuildManifest>(
  resolve(nextDir, 'build-manifest.json'),
  'build-manifest.json'
)
const loadableManifest = readJson<ReactLoadableManifest>(
  resolve(nextDir, 'react-loadable-manifest.json'),
  'react-loadable-manifest.json'
)
const budget = readJson<Record<string, number>>(budgetPath, 'bundle-budget.json')

for (const route of ROUTES) {
  const limit = budget[route]
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) {
    fail(`bundle-budget.json has invalid byte limit for "${route}"`)
  }
}

const appFiles = requirePageFiles(buildManifest, '/_app')
const homeFiles = requirePageFiles(buildManifest, '/')
const slugFiles = requirePageFiles(buildManifest, '/[...slugs]')
const documentPageFiles = collectDocumentPageChunks(loadableManifest)

const routeFiles: Record<BudgetRoute, string[]> = {
  _app: uniqueJsFiles([appFiles]),
  '/': uniqueJsFiles([homeFiles, appFiles]),
  '/[...slugs]': uniqueJsFiles([slugFiles, appFiles, documentPageFiles])
}

const gzipCache = new Map<string, number>()

function gzipBytesFor(relPath: string): number {
  const cached = gzipCache.get(relPath)
  if (cached !== undefined) return cached
  const absPath = resolve(nextDir, relPath)
  if (!existsSync(absPath)) {
    fail(`chunk file listed in manifest is missing: ${absPath}`)
  }
  const raw = readFileSync(absPath)
  const gzipped = Bun.gzipSync(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength))
  gzipCache.set(relPath, gzipped.byteLength)
  return gzipped.byteLength
}

const rows = ROUTES.map((route) => {
  const files = routeFiles[route]
  const measured = files.reduce((sum, file) => sum + gzipBytesFor(file), 0)
  const limit = budget[route]
  const delta = measured - limit
  const status = measured <= limit ? 'PASS' : 'FAIL'
  return { route, measured, limit, delta, status }
})

const header = `${'Route'.padEnd(14)}${'Measured B'.padStart(14)}${'Limit B'.padStart(14)}${'Delta B'.padStart(14)}  Status`
console.log(header)
console.log('-'.repeat(header.length))
for (const row of rows) {
  console.log(
    `${row.route.padEnd(14)}${formatInt(row.measured).padStart(14)}${formatInt(row.limit).padStart(14)}${formatDelta(row.delta).padStart(14)}  ${row.status}`
  )
}

if (values.print) {
  const calibrated = Object.fromEntries(
    rows.map((row) => [row.route, Math.ceil(row.measured * 1.05)])
  )
  console.log('\nCalibrated +5% ceilings:')
  console.log(JSON.stringify(calibrated, null, 2))
  process.exit(0)
}

const failedRoutes = rows.filter((row) => row.status === 'FAIL')
if (failedRoutes.length > 0) {
  console.error(
    `\nFAIL: ${failedRoutes.map((r) => `${r.route} (+${formatInt(r.delta)} B)`).join(', ')}`
  )
  process.exit(1)
}
