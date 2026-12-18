/**
 * Static import-graph guard ensuring `rest-api` (`src/index.ts`) never transitively
 * imports worker-only modules (`lib/queue`, `changeSummaryQueue`, `pgmqConsumer`,
 * `email/pgmqConsumer`, `email/worker`, `push/pgmqConsumer`, `push/sender`, `web-push`).
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'

import { describe, expect, it } from 'bun:test'

const SRC_ROOT = resolve(import.meta.dir, '../..')
const REST_ENTRY = resolve(SRC_ROOT, 'index.ts')

const FORBIDDEN_MODULES = new Set([
  'lib/bullmqWorker.ts',
  'lib/queue.ts',
  'lib/storeDlqDrain.ts',
  'lib/storeDocumentWorker.ts',
  'lib/changeSummaryQueue.ts',
  'lib/changeSummaryWorker.ts',
  'lib/trashPurgeWorker.ts',
  'lib/pgmqConsumer.ts',
  'lib/email/pgmqConsumer.ts',
  'lib/email/worker.ts',
  'lib/push/pgmqConsumer.ts',
  'lib/push/sender.ts',
  'lib/metrics/ws.ts',
  'lib/metrics/worker.ts'
])

const FORBIDDEN_PACKAGES = new Set(['web-push'])

const transpiler = new Bun.Transpiler({ loader: 'ts' })

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null
  const base = resolve(dirname(fromFile), specifier)
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    resolve(base, 'index.ts'),
    resolve(base, 'index.tsx')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile() && !candidate.endsWith('.json')) {
      return candidate
    }
  }
  return null
}

function collectRuntimeGraph(entryFile: string): {
  localFiles: Map<string, string[]>
  externalPackages: Map<string, string[]>
} {
  const visited = new Set<string>()
  const localFiles = new Map<string, string[]>()
  const externalPackages = new Map<string, string[]>()

  const queue: Array<{ file: string; chain: string[] }> = [
    { file: entryFile, chain: [relative(SRC_ROOT, entryFile)] }
  ]

  while (queue.length > 0) {
    const { file, chain } = queue.shift()!
    if (visited.has(file)) continue
    visited.add(file)
    const rel = relative(SRC_ROOT, file)
    localFiles.set(rel, chain)

    const source = readFileSync(file, 'utf8')
    const imports = transpiler.scanImports(source)
    for (const imp of imports) {
      if (
        imp.kind === 'import-statement' ||
        imp.kind === 'dynamic-import' ||
        imp.kind === 'require-call'
      ) {
        if (!imp.path.startsWith('.')) {
          if (!externalPackages.has(imp.path)) {
            externalPackages.set(imp.path, [...chain, imp.path])
          }
          continue
        }
        const resolved = resolveLocalModule(file, imp.path)
        if (!resolved || !resolved.startsWith(SRC_ROOT)) continue
        if (!visited.has(resolved)) {
          queue.push({ file: resolved, chain: [...chain, relative(SRC_ROOT, resolved)] })
        }
      }
    }
  }

  return { localFiles, externalPackages }
}

describe('rest-api vs hocuspocus-worker process isolation', () => {
  it('never transitively imports any worker-only module or web-push from src/index.ts', () => {
    const { localFiles, externalPackages } = collectRuntimeGraph(REST_ENTRY)

    // Sanity check that traversal actually walked the REST app graph.
    expect(localFiles.size).toBeGreaterThan(20)
    expect(localFiles.has('lib/email/queue.ts')).toBe(true)
    expect(localFiles.has('lib/push/health.ts')).toBe(true)

    const leakedModules: Array<{ module: string; chain: string }> = []
    for (const forbidden of FORBIDDEN_MODULES) {
      const chain = localFiles.get(forbidden)
      if (chain) leakedModules.push({ module: forbidden, chain: chain.join(' -> ') })
    }
    expect(leakedModules).toEqual([])

    const leakedPackages: Array<{ pkg: string; chain: string }> = []
    for (const forbidden of FORBIDDEN_PACKAGES) {
      const chain = externalPackages.get(forbidden)
      if (chain) leakedPackages.push({ pkg: forbidden, chain: chain.join(' -> ') })
    }
    expect(leakedPackages).toEqual([])
  })

  it('keeps deleted mixed barrels, legacy metrics, and absorbed helpers absent', () => {
    expect(existsSync(resolve(SRC_ROOT, 'lib/email/index.ts'))).toBe(false)
    expect(existsSync(resolve(SRC_ROOT, 'lib/push/index.ts'))).toBe(false)
    expect(existsSync(resolve(SRC_ROOT, 'lib/email/settings.ts'))).toBe(false)
    expect(existsSync(resolve(SRC_ROOT, 'lib/contentChangeAudience.ts'))).toBe(false)
    expect(existsSync(resolve(SRC_ROOT, 'lib/metrics.ts'))).toBe(false)
    expect(existsSync(resolve(SRC_ROOT, 'lib/metrics/index.ts'))).toBe(false)
    expect(existsSync(resolve(SRC_ROOT, 'lib/consumeWithin.ts'))).toBe(false)
    expect(existsSync(resolve(SRC_ROOT, 'api/controllers/admin-stats.controller.ts'))).toBe(false)
  })

  it('keeps process-scoped metrics modules isolated across WS and worker entrypoints', () => {
    const wsGraph = collectRuntimeGraph(resolve(SRC_ROOT, 'hocuspocus.server.ts'))
    expect(wsGraph.localFiles.has('lib/metrics/registry.ts')).toBe(true)
    expect(wsGraph.localFiles.has('lib/metrics/ws.ts')).toBe(true)
    expect(wsGraph.localFiles.has('lib/metrics/rest.ts')).toBe(false)
    expect(wsGraph.localFiles.has('lib/metrics/worker.ts')).toBe(false)

    const workerGraph = collectRuntimeGraph(resolve(SRC_ROOT, 'hocuspocus.worker.ts'))
    expect(workerGraph.localFiles.has('lib/metrics/registry.ts')).toBe(true)
    expect(workerGraph.localFiles.has('lib/metrics/worker.ts')).toBe(true)
    expect(workerGraph.localFiles.has('lib/metrics/rest.ts')).toBe(false)
    expect(workerGraph.localFiles.has('lib/metrics/ws.ts')).toBe(false)
  })
})

describe('ws-protocol zero-infra isolation', () => {
  const WS_PROTOCOL_ENTRY = resolve(SRC_ROOT, 'modules/ws-protocol/index.ts')
  const FORBIDDEN_WS_PROTOCOL_MODULES = new Set([
    'lib/queue.ts',
    'lib/prisma.ts',
    'lib/redis.ts',
    'config/env.ts',
    'lib/accessRealtime.ts',
    'lib/auth.ts',
    'lib/metrics/registry.ts',
    'lib/metrics/rest.ts',
    'lib/metrics/ws.ts',
    'lib/metrics/worker.ts',
    'lib/instrument.ts'
  ])
  const FORBIDDEN_WS_PROTOCOL_PACKAGES = new Set([
    '@hocuspocus/server',
    'ioredis',
    'bullmq',
    'prom-client',
    '@prisma/client',
    '@sentry/bun'
  ])

  it('never transitively imports queue, prisma, redis, env, or @hocuspocus/server runtime from src/modules/ws-protocol', () => {
    const { localFiles, externalPackages } = collectRuntimeGraph(WS_PROTOCOL_ENTRY)

    // Sanity check that traversal actually walked the ws-protocol module graph.
    expect(localFiles.has('modules/ws-protocol/index.ts')).toBe(true)
    expect(localFiles.has('modules/ws-protocol/wsRoomProtocol.ts')).toBe(true)
    expect(localFiles.has('modules/ws-protocol/types.ts')).toBe(true)

    const leakedModules: Array<{ module: string; chain: string }> = []
    for (const forbidden of FORBIDDEN_WS_PROTOCOL_MODULES) {
      const chain = localFiles.get(forbidden)
      if (chain) leakedModules.push({ module: forbidden, chain: chain.join(' -> ') })
    }
    expect(leakedModules).toEqual([])

    const leakedPackages: Array<{ pkg: string; chain: string }> = []
    for (const forbidden of FORBIDDEN_WS_PROTOCOL_PACKAGES) {
      const chain = externalPackages.get(forbidden)
      if (chain) leakedPackages.push({ pkg: forbidden, chain: chain.join(' -> ') })
    }
    expect(leakedPackages).toEqual([])
  })

  it('keeps absorbed ws-protocol helper files deleted', () => {
    expect(existsSync(resolve(SRC_ROOT, 'lib/watchBudget.ts'))).toBe(false)
    expect(existsSync(resolve(SRC_ROOT, 'extensions/statelessRelay.ts'))).toBe(false)
    expect(existsSync(resolve(SRC_ROOT, 'lib/historySectionStateless.ts'))).toBe(false)
  })
})
