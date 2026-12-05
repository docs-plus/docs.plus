/** Signal-safe offline mute guard for adopted human reviewers during local seeding. */

import type { SupabaseClient } from '@supabase/supabase-js'

import { TIMED_OUT, withinTimeout } from '../../src/lib/withinTimeout'
import type { PersonaUser } from './types'

const RESTORE_TIMEOUT_MS = 3_000

interface HumanReviewerBackup {
  status: string
  online_at: string | null
  notification_preferences: Record<string, unknown> | null
}

export interface SignalTarget {
  on(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown
  off(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown
}

export interface QuietReviewerOptions {
  restoreTimeoutMs?: number
  onStderr?: (message: string) => void
  signalTarget?: SignalTarget
  exit?: (code: number) => void
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseHumanReviewerBackup = (value: unknown, email: string): HumanReviewerBackup => {
  if (!isPlainRecord(value) || typeof value.status !== 'string') {
    throw new Error(`Invalid reviewer snapshot for "${email}": missing string status`)
  }
  const onlineAt = value.online_at
  if (onlineAt !== null && onlineAt !== undefined && typeof onlineAt !== 'string') {
    throw new Error(`Invalid reviewer snapshot for "${email}": online_at must be string or null`)
  }
  const prefs = value.notification_preferences
  if (prefs !== null && prefs !== undefined && !isPlainRecord(prefs)) {
    throw new Error(
      `Invalid reviewer snapshot for "${email}": notification_preferences must be a plain object`
    )
  }
  return {
    status: value.status,
    online_at: onlineAt ?? null,
    notification_preferences: prefs ?? null
  }
}

/**
 * Marks an adopted human reviewer offline with email/push paused during seeding,
 * restoring the snapshot on exit, error, or SIGINT/SIGTERM within a bounded timeout.
 */
export const withQuietOfflineReviewer = async <T>(
  supabase: SupabaseClient,
  reviewer: PersonaUser,
  run: () => Promise<T>,
  options?: QuietReviewerOptions
): Promise<T> => {
  if (reviewer.isSynthetic) return run()

  const restoreTimeoutMs = options?.restoreTimeoutMs ?? RESTORE_TIMEOUT_MS
  const writeStderr = options?.onStderr ?? ((msg: string) => process.stderr.write(msg))
  const signalTarget = options?.signalTarget ?? process
  const exit = options?.exit ?? ((code: number) => process.exit(code))

  const { data: orig, error: selectError } = await supabase
    .from('users')
    .select('status, online_at, notification_preferences')
    .eq('id', reviewer.id)
    .single()

  if (selectError || !orig) {
    throw new Error(
      `Failed to snapshot human reviewer "${reviewer.email}" before muting: ${selectError?.message ?? 'no row returned'}`
    )
  }

  const backup = parseHumanReviewerBackup(orig, reviewer.email)
  let muteStarted = false
  let restoringPromise: Promise<void> | null = null
  let signalHandled = false

  const restoreOnce = (): Promise<void> => {
    if (!muteStarted) return Promise.resolve()
    if (restoringPromise) return restoringPromise

    restoringPromise = (async () => {
      try {
        const result = await withinTimeout(
          Promise.resolve(
            supabase
              .from('users')
              .update({
                status: backup.status,
                online_at: backup.online_at,
                notification_preferences: backup.notification_preferences
              })
              .eq('id', reviewer.id)
          ),
          restoreTimeoutMs
        )
        if (result === TIMED_OUT) {
          writeStderr(
            `⚠️  Timed out (${restoreTimeoutMs} ms) restoring human reviewer ${reviewer.email} (${reviewer.id}) status="${backup.status}" and notification_preferences.\n`
          )
        } else if (result.error) {
          writeStderr(
            `⚠️  Failed to restore human reviewer ${reviewer.email} (${reviewer.id}) status="${backup.status}": ${result.error.message}\n`
          )
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        writeStderr(
          `⚠️  Error restoring human reviewer ${reviewer.email} (${reviewer.id}) status="${backup.status}": ${detail}\n`
        )
      }
    })()

    return restoringPromise
  }

  const handleSignal = (exitCode: number) => () => {
    if (signalHandled) {
      exit(exitCode)
      return
    }
    signalHandled = true
    void restoreOnce().finally(() => exit(exitCode))
  }

  const onSigInt = handleSignal(130)
  const onSigTerm = handleSignal(143)
  signalTarget.on('SIGINT', onSigInt)
  signalTarget.on('SIGTERM', onSigTerm)

  try {
    muteStarted = true
    const { error: muteError } = await supabase
      .from('users')
      .update({
        status: 'OFFLINE',
        online_at: null,
        notification_preferences: {
          ...(backup.notification_preferences ?? {}),
          push_enabled: false,
          email_enabled: false
        }
      })
      .eq('id', reviewer.id)

    if (muteError) {
      muteStarted = false
      throw new Error(
        `Failed to mute human reviewer "${reviewer.email}" before seeding: ${muteError.message}`
      )
    }

    return await run()
  } finally {
    await restoreOnce()
    signalTarget.off('SIGINT', onSigInt)
    signalTarget.off('SIGTERM', onSigTerm)
  }
}
