import { createSingleFlight } from '../../lib/singleFlight'
import type { BounceType } from '../../types/email.types'
import type { getSupabaseClient } from '../utils/supabase'

type AdminClient = NonNullable<ReturnType<typeof getSupabaseClient>>

const WINDOW_DAYS = 7
const CACHE_TTL_MS = 60_000

/** Gmail and Yahoo bulk-sender guidance: keep the spam complaint rate under 0.10%. */
const COMPLAINT_RATE_TARGET_PERCENT = 0.1

/** Aggregate counts and percents only. Nothing here names a user, a pad or a message. */
export interface DeliveryHealth7d {
  windowDays: number
  emailSent: number
  hardBounces: number
  softBounces: number
  complaints: number
  /** Percent of sent email; `null` while nothing was sent. */
  hardBounceRatePct: number | null
  softBounceRatePct: number | null
  complaintRatePct: number | null
  complaintTargetPct: number
  bellNotifications: number
  bellRead: number
  /** Percent of in-app notifications read; `null` while there were none. */
  bellReadRatePct: number | null
}

const percent = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((part / whole) * 10_000) / 100 : null

async function headCount(
  query: PromiseLike<{ count: number | null; error: unknown }>
): Promise<number> {
  const { count, error } = await query
  if (error) throw error
  return count ?? 0
}

async function queryDeliveryHealth7d(supabase: AdminClient): Promise<DeliveryHealth7d> {
  const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString()

  // Head-only counts over existing indexes: email_queue (status, created_at),
  // email_bounces (created_at desc) and notifications (created_at, BRIN).
  const bounceCount = (type: BounceType) =>
    headCount(
      supabase
        .from('email_bounces')
        .select('id', { count: 'exact', head: true })
        .eq('bounce_type', type)
        .gte('created_at', since)
    )

  const [emailSent, hardBounces, softBounces, complaints, bellNotifications, bellRead] =
    await Promise.all([
      headCount(
        supabase
          .from('email_queue')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'sent')
          .gte('created_at', since)
      ),
      bounceCount('hard'),
      bounceCount('soft'),
      bounceCount('complaint'),
      headCount(
        supabase
          .from('notifications')
          .select('id', { count: 'exact', head: true })
          .gte('created_at', since)
      ),
      headCount(
        supabase
          .from('notifications')
          .select('id', { count: 'exact', head: true })
          .gte('created_at', since)
          .not('readed_at', 'is', null)
      )
    ])

  return {
    windowDays: WINDOW_DAYS,
    emailSent,
    hardBounces,
    softBounces,
    complaints,
    hardBounceRatePct: percent(hardBounces, emailSent),
    softBounceRatePct: percent(softBounces, emailSent),
    complaintRatePct: percent(complaints, emailSent),
    complaintTargetPct: COMPLAINT_RATE_TARGET_PERCENT,
    bellNotifications,
    bellRead,
    bellReadRatePct: percent(bellRead, bellNotifications)
  }
}

const healthFlight = createSingleFlight<DeliveryHealth7d>()
let cached: { at: number; value: DeliveryHealth7d } | null = null

/**
 * Rolling 7-day deliverability and bell read rate. Cached for a minute and shared
 * between concurrent callers, so a refreshing dashboard cannot stack counts.
 */
export function getDeliveryHealth7d(supabase: AdminClient): Promise<DeliveryHealth7d> {
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return Promise.resolve(cached.value)
  return healthFlight('health7d', async () => {
    const value = await queryDeliveryHealth7d(supabase)
    cached = { at: Date.now(), value }
    return value
  })
}
