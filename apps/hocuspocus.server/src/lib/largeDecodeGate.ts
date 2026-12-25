import { largeDecodeTotal } from './metrics/registry'

export const LARGE_DECODE_BYTES = 4 * 1024 * 1024
export const LARGE_DECODE_WAIT_MS = 10_000
export const WORKER_LARGE_DECODE_WAIT_MS = 30_000

export type LargeDecodeOutcome = 'run' | 'waited' | 'refused'
export type LargeDecodePriority = 'normal' | 'high'

export type LargeDecodeRoute =
  | 'content-read'
  | 'mcp-cold-read'
  | 'export'
  | 'import'
  | 'markdown-parse'
  | 'duplicate'
  | 'version-read'
  | 'version-diff'
  | 'document-changes'
  | 'worker-store'
  | 'worker-projection'
  | 'worker-change-summary'
  | 'worker-digest-changes'

/** Compile-time guard: `runSync` rejects functions returning a Promise/PromiseLike. */
type SyncReturn<T> = T extends PromiseLike<unknown> ? never : T

export interface LargeDecodeRunOptions {
  /** Largest single snapshot materialized during `fn` (`Math.max` on pair paths). */
  bytes: number
  route: LargeDecodeRoute
  /** Defaults to gate's `defaultWaitMs` (`10_000`). Pass `0` for try-now (`import`). */
  waitMs?: number
  /** `'high'` jumps ahead of `'normal'` waiters (reserved for `worker-store`). */
  priority?: LargeDecodePriority
  /** Defaults to the gate's `onOutcome` (on the process singleton: `largeDecodeTotal.inc`). */
  onOutcome?: (outcome: LargeDecodeOutcome) => void
}

export type LargeDecodeResult<T> = { ok: true; value: T } | { ok: false; reason: 'busy' }

export interface LargeDecodeGate {
  /** Pure synchronous CPU decode/diff/projection only — structurally forbids I/O awaits inside the slot. */
  runSync<T>(options: LargeDecodeRunOptions, fn: () => SyncReturn<T>): Promise<LargeDecodeResult<T>>
  /** Async memory-bounded spans ONLY (`export`, `import`, `worker-store`). Never nest inside `runSync`/`runAsync`. */
  runAsync<T>(options: LargeDecodeRunOptions, fn: () => Promise<T>): Promise<LargeDecodeResult<T>>
}

export interface CreateLargeDecodeGateOptions {
  thresholdBytes?: number
  defaultWaitMs?: number
  onOutcome?: (route: LargeDecodeRoute, outcome: LargeDecodeOutcome) => void
}

type Waiter = (release: () => void) => void

/**
 * Isolated single-slot large-decode admission gate (#754).
 * Below `thresholdBytes`, runs `fn` directly with zero overhead and no outcome metric.
 * Above it, admits one caller at a time (`'high'` waiters ahead of `'normal'`, FIFO
 * within each tier) or returns `{ ok: false, reason: 'busy' }` after `waitMs`.
 */
export function createLargeDecodeGate(options?: CreateLargeDecodeGateOptions): LargeDecodeGate {
  const thresholdBytes = options?.thresholdBytes ?? LARGE_DECODE_BYTES
  const defaultWaitMs = options?.defaultWaitMs ?? LARGE_DECODE_WAIT_MS
  const gateOnOutcome = options?.onOutcome

  let held = false
  const highWaiters: Waiter[] = []
  const normalWaiters: Waiter[] = []

  const createRelease = (): (() => void) => {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = highWaiters.shift() ?? normalWaiters.shift()
      if (next) next(createRelease())
      else held = false
    }
  }

  const acquire = (runOptions: LargeDecodeRunOptions): Promise<(() => void) | null> => {
    const recordOutcome = (outcome: LargeDecodeOutcome): void => {
      if (runOptions.onOutcome) runOptions.onOutcome(outcome)
      else gateOnOutcome?.(runOptions.route, outcome)
    }

    if (!held) {
      held = true
      recordOutcome('run')
      return Promise.resolve(createRelease())
    }

    const waitMs = runOptions.waitMs ?? defaultWaitMs
    if (waitMs <= 0) {
      recordOutcome('refused')
      return Promise.resolve(null)
    }

    const queue = runOptions.priority === 'high' ? highWaiters : normalWaiters
    return new Promise((resolve) => {
      const waiter: Waiter = (release) => {
        clearTimeout(timer)
        recordOutcome('waited')
        resolve(release)
      }
      const timer = setTimeout(() => {
        const idx = queue.indexOf(waiter)
        if (idx !== -1) queue.splice(idx, 1)
        recordOutcome('refused')
        resolve(null)
      }, waitMs)
      queue.push(waiter)
    })
  }

  const runSync = async <T>(
    runOptions: LargeDecodeRunOptions,
    fn: () => SyncReturn<T>
  ): Promise<LargeDecodeResult<T>> => {
    if (runOptions.bytes < thresholdBytes) {
      return { ok: true, value: fn() }
    }
    const release = await acquire(runOptions)
    if (!release) return { ok: false, reason: 'busy' }
    try {
      return { ok: true, value: fn() }
    } finally {
      release()
    }
  }

  const runAsync = async <T>(
    runOptions: LargeDecodeRunOptions,
    fn: () => Promise<T>
  ): Promise<LargeDecodeResult<T>> => {
    if (runOptions.bytes < thresholdBytes) {
      return { ok: true, value: await fn() }
    }
    const release = await acquire(runOptions)
    if (!release) return { ok: false, reason: 'busy' }
    try {
      return { ok: true, value: await fn() }
    } finally {
      release()
    }
  }

  return { runSync, runAsync }
}

/** Process-wide single-slot gate shared by `rest-api` routes and `hocuspocus-worker` decoders. */
export const largeDecodeGate: LargeDecodeGate = createLargeDecodeGate({
  onOutcome: (route, outcome) => largeDecodeTotal.inc({ route, outcome })
})
