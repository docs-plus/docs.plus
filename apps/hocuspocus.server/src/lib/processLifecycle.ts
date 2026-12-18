import type { Logger } from 'pino'

import { captureUnknown, flushObservability as defaultFlushObservability } from './instrument'

export interface UncaughtExceptionPolicy {
  threshold: number
  windowMs: number
  isFatal: (err: unknown) => boolean
}

export interface ProcessLifecycleOptions {
  name: string
  logger: Pick<Logger, 'info' | 'warn' | 'error'>
  onShutdown: (ctx: { exitCode: number }) => Promise<void>
  uncaughtPolicy?: UncaughtExceptionPolicy
  captureError?: (err: unknown) => unknown
  flushObservability?: () => Promise<unknown>
  exit?: (code: number) => void
  now?: () => number
}

export interface ProcessLifecycle {
  isDraining: () => boolean
  shutdown: (exitCode?: number) => Promise<void>
  handleUncaughtException: (err: unknown) => void
  handleUnhandledRejection: (reason: unknown) => void
  install: () => () => void
}

// Owns signal handling, drain state, re-entrant exit-code escalation, and
// guaranteed observability flush + exit across server and worker entrypoints.
// Domain teardown choreography stays in each caller's `onShutdown` callback.
export const createProcessLifecycle = ({
  name,
  logger,
  onShutdown,
  uncaughtPolicy,
  captureError = captureUnknown,
  flushObservability = defaultFlushObservability,
  exit = (code) => process.exit(code),
  now = Date.now
}: ProcessLifecycleOptions): ProcessLifecycle => {
  let draining = false
  let shutdownExitCode = 0
  let shutdownPromise: Promise<void> | null = null
  const errorTimestamps: number[] = []

  const shutdown = (exitCode = 0): Promise<void> => {
    shutdownExitCode = Math.max(shutdownExitCode, exitCode)
    if (shutdownPromise) return shutdownPromise

    draining = true
    logger.info({ exitCode: shutdownExitCode }, `Shutting down ${name} gracefully...`)

    shutdownPromise = (async () => {
      try {
        await onShutdown({ exitCode: shutdownExitCode })
        logger.info(`✅ ${name} shutdown complete`)
      } catch (err) {
        shutdownExitCode = Math.max(shutdownExitCode, 1)
        logger.error({ err }, `❌ Error during ${name} shutdown`)
        captureError(err)
      } finally {
        try {
          await flushObservability()
        } catch (flushErr) {
          logger.error({ err: flushErr }, `Failed to flush observability during ${name} shutdown`)
        }
        exit(shutdownExitCode)
      }
    })()

    return shutdownPromise
  }

  const handleUncaughtException = (err: unknown): void => {
    logger.error({ err }, `Uncaught exception in ${name}`)
    captureError(err)

    if (!uncaughtPolicy) {
      void shutdown(1)
      return
    }

    if (uncaughtPolicy.isFatal(err)) {
      logger.error({ err }, `Fatal error detected in ${name} — shutting down`)
      void shutdown(1)
      return
    }

    const currentTime = now()
    const cutoff = currentTime - uncaughtPolicy.windowMs
    while (errorTimestamps.length > 0 && errorTimestamps[0]! < cutoff) {
      errorTimestamps.shift()
    }
    errorTimestamps.push(currentTime)

    if (errorTimestamps.length >= uncaughtPolicy.threshold) {
      logger.error(
        { errorCount: errorTimestamps.length, windowMs: uncaughtPolicy.windowMs },
        `Error threshold exceeded in ${name} — shutting down`
      )
      void shutdown(1)
      return
    }

    logger.warn(
      {
        errorCount: errorTimestamps.length,
        threshold: uncaughtPolicy.threshold,
        windowMs: uncaughtPolicy.windowMs
      },
      `Non-fatal uncaught exception in ${name} — continuing`
    )
  }

  const handleUnhandledRejection = (reason: unknown): void => {
    logger.error({ err: reason }, `Unhandled promise rejection in ${name}`)
    captureError(reason)
  }

  const install = (): (() => void) => {
    // Wrapped: a bare handler receives the signal name, which would land in exitCode.
    const onSignal = () => {
      void shutdown(0)
    }

    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)
    process.on('uncaughtException', handleUncaughtException)
    process.on('unhandledRejection', handleUnhandledRejection)

    return () => {
      process.off('SIGINT', onSignal)
      process.off('SIGTERM', onSignal)
      process.off('uncaughtException', handleUncaughtException)
      process.off('unhandledRejection', handleUnhandledRejection)
    }
  }

  return {
    isDraining: () => draining,
    shutdown,
    handleUncaughtException,
    handleUnhandledRejection,
    install
  }
}
