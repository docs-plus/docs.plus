import { describe, expect, it } from 'bun:test'
import type { Logger } from 'pino'

import { createProcessLifecycle, type ProcessLifecycleOptions } from '../processLifecycle'

const deferred = () => {
  let resolve!: () => void
  let reject!: (err: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const createHarness = (overrides: Partial<ProcessLifecycleOptions> = {}) => {
  const logs: Array<{ level: 'info' | 'warn' | 'error'; args: unknown[] }> = []
  const captured: unknown[] = []
  const exitCodes: number[] = []
  let flushCount = 0
  let shutdownCalls = 0
  const shutdownExitArgs: number[] = []
  let currentTime = 1_000

  const logger = {
    info: (...args: unknown[]) => logs.push({ level: 'info', args }),
    warn: (...args: unknown[]) => logs.push({ level: 'warn', args }),
    error: (...args: unknown[]) => logs.push({ level: 'error', args })
  } as unknown as Pick<Logger, 'info' | 'warn' | 'error'>

  const lifecycle = createProcessLifecycle({
    name: 'test-service',
    logger,
    onShutdown: async ({ exitCode }) => {
      shutdownCalls += 1
      shutdownExitArgs.push(exitCode)
    },
    captureError: (err) => {
      captured.push(err)
    },
    flushObservability: async () => {
      flushCount += 1
    },
    exit: (code) => {
      exitCodes.push(code)
    },
    now: () => currentTime,
    ...overrides
  })

  return {
    lifecycle,
    logs,
    captured,
    exitCodes,
    getFlushCount: () => flushCount,
    getShutdownCalls: () => shutdownCalls,
    shutdownExitArgs,
    setNow: (ms: number) => {
      currentTime = ms
    }
  }
}

describe('createProcessLifecycle', () => {
  it('flips isDraining synchronously on shutdown and passes exitCode to onShutdown', async () => {
    const gate = deferred()
    const seenDrainingDuringShutdown: boolean[] = []
    const harness = createHarness({
      onShutdown: async ({ exitCode }) => {
        harness.shutdownExitArgs.push(exitCode)
        seenDrainingDuringShutdown.push(harness.lifecycle.isDraining())
        await gate.promise
      }
    })

    expect(harness.lifecycle.isDraining()).toBe(false)

    const pending = harness.lifecycle.shutdown(0)
    expect(harness.lifecycle.isDraining()).toBe(true)
    expect(harness.exitCodes).toEqual([])

    gate.resolve()
    await pending

    expect(seenDrainingDuringShutdown).toEqual([true])
    expect(harness.shutdownExitArgs).toEqual([0])
    expect(harness.getFlushCount()).toBe(1)
    expect(harness.exitCodes).toEqual([0])
  })

  it('deduplicates re-entrant shutdown calls and escalates exitCode via Math.max', async () => {
    const gate = deferred()
    let invocations = 0
    const harness = createHarness({
      onShutdown: async ({ exitCode }) => {
        invocations += 1
        harness.shutdownExitArgs.push(exitCode)
        await gate.promise
      }
    })

    const first = harness.lifecycle.shutdown(0)
    const second = harness.lifecycle.shutdown(1)
    const third = harness.lifecycle.shutdown(0)

    expect(invocations).toBe(1)
    gate.resolve()
    await Promise.all([first, second, third])

    expect(invocations).toBe(1)
    expect(harness.shutdownExitArgs).toEqual([0])
    expect(harness.getFlushCount()).toBe(1)
    expect(harness.exitCodes).toEqual([1])
  })

  it('escalates exitCode to 1 when a fatal uncaughtException lands during an in-flight SIGTERM drain', async () => {
    const gate = deferred()
    const harness = createHarness({
      uncaughtPolicy: {
        threshold: 5,
        windowMs: 60_000,
        isFatal: (err) => err instanceof Error && err.message.includes('ENOMEM')
      },
      onShutdown: async ({ exitCode }) => {
        harness.shutdownExitArgs.push(exitCode)
        await gate.promise
      }
    })

    const draining = harness.lifecycle.shutdown(0)
    const fatalErr = new Error('ENOMEM during drain')
    harness.lifecycle.handleUncaughtException(fatalErr)

    gate.resolve()
    await draining

    expect(harness.captured).toEqual([fatalErr])
    expect(harness.shutdownExitArgs).toEqual([0])
    expect(harness.exitCodes).toEqual([1])
  })

  it('captures error, flushes observability, and exits 1 when onShutdown throws', async () => {
    const boom = new Error('teardown failed')
    const events: string[] = []
    const harness = createHarness({
      onShutdown: async () => {
        events.push('onShutdown')
        throw boom
      },
      captureError: (err) => {
        events.push('capture')
        harness.captured.push(err)
      },
      flushObservability: async () => {
        events.push('flush')
      },
      exit: (code) => {
        events.push(`exit:${code}`)
        harness.exitCodes.push(code)
      }
    })

    await harness.lifecycle.shutdown(0)

    expect(harness.captured).toEqual([boom])
    expect(harness.exitCodes).toEqual([1])
    expect(events).toEqual(['onShutdown', 'capture', 'flush', 'exit:1'])
  })

  it('still calls exit even when flushObservability rejects', async () => {
    const harness = createHarness({
      flushObservability: async () => {
        throw new Error('sentry transport offline')
      }
    })

    await harness.lifecycle.shutdown(0)

    expect(harness.exitCodes).toEqual([0])
    expect(harness.logs.some((entry) => entry.level === 'error')).toBe(true)
  })

  it('shuts down immediately with exitCode 1 on uncaughtException without uncaughtPolicy', async () => {
    const gate = deferred()
    const harness = createHarness({
      onShutdown: async ({ exitCode }) => {
        harness.shutdownExitArgs.push(exitCode)
        gate.resolve()
      }
    })
    const err = new Error('boom')

    harness.lifecycle.handleUncaughtException(err)
    await gate.promise
    await harness.lifecycle.shutdown(0)

    expect(harness.captured).toEqual([err])
    expect(harness.lifecycle.isDraining()).toBe(true)
    expect(harness.shutdownExitArgs).toEqual([1])
    expect(harness.exitCodes).toEqual([1])
  })

  it('applies uncaughtPolicy: skips non-fatal errors below threshold, expires sliding window, and exits on fatal or threshold breach', async () => {
    const harness = createHarness({
      uncaughtPolicy: {
        threshold: 3,
        windowMs: 10_000,
        isFatal: (err) => err instanceof Error && err.message.includes('ENOMEM')
      }
    })

    const transient1 = new Error('transient-1')
    const transient2 = new Error('transient-2')
    const transient3 = new Error('transient-3')
    const transient4 = new Error('transient-4')

    // t=1000, t=6000: 2 errors inside window (< threshold 3) -> stay alive
    harness.setNow(1_000)
    harness.lifecycle.handleUncaughtException(transient1)
    harness.setNow(6_000)
    harness.lifecycle.handleUncaughtException(transient2)

    expect(harness.lifecycle.isDraining()).toBe(false)
    expect(harness.exitCodes).toEqual([])

    // t=12000: transient1 (t=1000) has expired (> 10_000ms ago), leaving 2 in window -> still alive
    harness.setNow(12_000)
    harness.lifecycle.handleUncaughtException(transient3)

    expect(harness.lifecycle.isDraining()).toBe(false)
    expect(harness.exitCodes).toEqual([])

    // t=15000: transient2 (6000), transient3 (12000), transient4 (15000) are all within 10s -> threshold 3 hit
    harness.setNow(15_000)
    harness.lifecycle.handleUncaughtException(transient4)
    await harness.lifecycle.shutdown(0)

    expect(harness.captured).toEqual([transient1, transient2, transient3, transient4])
    expect(harness.lifecycle.isDraining()).toBe(true)
    expect(harness.shutdownExitArgs).toEqual([1])
    expect(harness.exitCodes).toEqual([1])

    // Separate instance: fatal error bypasses threshold on first occurrence
    const fatalHarness = createHarness({
      uncaughtPolicy: {
        threshold: 5,
        windowMs: 60_000,
        isFatal: (err) => err instanceof Error && err.message.includes('ENOMEM')
      }
    })
    const fatalErr = new Error('ENOMEM: out of memory')

    fatalHarness.lifecycle.handleUncaughtException(fatalErr)
    await fatalHarness.lifecycle.shutdown(0)

    expect(fatalHarness.captured).toEqual([fatalErr])
    expect(fatalHarness.shutdownExitArgs).toEqual([1])
    expect(fatalHarness.exitCodes).toEqual([1])
  })

  it('captures unhandledRejection without triggering shutdown', () => {
    const harness = createHarness()
    const reason = new Error('rejected promise')

    harness.lifecycle.handleUnhandledRejection(reason)

    expect(harness.captured).toEqual([reason])
    expect(harness.lifecycle.isDraining()).toBe(false)
    expect(harness.exitCodes).toEqual([])
  })

  it('installs all four process listeners, passes numeric 0 on signal, and removes them cleanly on uninstall', async () => {
    const harness = createHarness()
    const events = ['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection'] as const
    const beforeCounts = Object.fromEntries(events.map((ev) => [ev, process.listenerCount(ev)]))
    const beforeSigterm = new Set(process.listeners('SIGTERM'))

    const uninstall = harness.lifecycle.install()
    try {
      for (const ev of events) {
        expect(process.listenerCount(ev)).toBe(beforeCounts[ev]! + 1)
      }

      const installedSigterm = process
        .listeners('SIGTERM')
        .find((listener) => !beforeSigterm.has(listener)) as
        ((signal: NodeJS.Signals) => void) | undefined
      expect(installedSigterm).toBeDefined()

      // Passing the signal name string verifies the wrapper never leaks 'SIGTERM' into exitCode.
      installedSigterm!('SIGTERM')
      await harness.lifecycle.shutdown(0)

      expect(harness.shutdownExitArgs).toEqual([0])
      expect(harness.exitCodes).toEqual([0])
    } finally {
      uninstall()
    }

    for (const ev of events) {
      expect(process.listenerCount(ev)).toBe(beforeCounts[ev])
    }
  })
})
