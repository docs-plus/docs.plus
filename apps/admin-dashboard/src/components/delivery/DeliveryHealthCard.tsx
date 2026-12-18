import { MetricTile } from '@/components/cards/MetricTile'
import { SectionCard } from '@/components/cards/SectionCard'
import type { DeliveryHealth7d, DeliveryOptOutCounts } from '@/types'
import { formatPercent, formatRelative } from '@/utils/format'

interface DeliveryHealthCardProps {
  health: DeliveryHealth7d | null | undefined
  optOuts: DeliveryOptOutCounts | null | undefined
  loading: boolean
}

function complaintTone(
  health: DeliveryHealth7d | null | undefined
): 'default' | 'success' | 'warning' | 'error' {
  if (!health || health.emailSent <= 0 || health.complaintRatePct === null) return 'default'
  if (health.complaintRatePct > health.complaintTargetPct) return 'error'
  if (health.complaintRatePct >= health.complaintTargetPct * 0.5) return 'warning'
  return 'success'
}

function bounceTone(health: DeliveryHealth7d | null | undefined): 'default' | 'warning' | 'error' {
  if (!health || health.emailSent <= 0) return 'default'
  const hardPct = health.hardBounceRatePct ?? 0
  const softPct = health.softBounceRatePct ?? 0
  if (hardPct >= 2) return 'error'
  if (hardPct >= 0.5 || softPct >= 2) return 'warning'
  return 'default'
}

export function DeliveryHealthCard({ health, optOuts, loading }: DeliveryHealthCardProps) {
  const windowDays = health?.windowDays ?? 7
  const isRedisOptOuts = optOuts?.source === 'redis'
  const optOutWindowDays = optOuts?.windowDays ?? 7

  return (
    <SectionCard className="space-y-4 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Deliverability &amp; engagement health</h2>
          <p className="text-base-content/60 text-meta">
            {isRedisOptOuts
              ? `Rolling ${windowDays}-day email deliverability, bell read rate, and opt-out split.`
              : `Rolling ${windowDays}-day email deliverability and bell read rate, plus process-lifetime opt-out split.`}
          </p>
        </div>
        {health && (
          <span className="text-base-content/70 text-meta tabular-nums">
            {health.emailSent.toLocaleString()} emails sent · target &lt;{' '}
            {health.complaintTargetPct.toFixed(2)}% complaints
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricTile
          label={`Spam complaint rate (${windowDays}d)`}
          value={formatPercent(health?.complaintRatePct, 2)}
          meta={
            health
              ? health.emailSent > 0
                ? `${health.complaints.toLocaleString()} of ${health.emailSent.toLocaleString()} sent · < ${health.complaintTargetPct.toFixed(2)}%`
                : `No emails sent in ${windowDays}d`
              : undefined
          }
          tone={complaintTone(health)}
          loading={loading}
        />

        <MetricTile
          label={`Hard bounce rate (${windowDays}d)`}
          value={formatPercent(health?.hardBounceRatePct, 2)}
          meta={
            health
              ? `${health.hardBounces.toLocaleString()} hard · ${health.softBounces.toLocaleString()} soft (${formatPercent(health.softBounceRatePct, 2)})`
              : undefined
          }
          tone={bounceTone(health)}
          loading={loading}
        />

        <MetricTile
          label={isRedisOptOuts ? `Opt-outs (${optOutWindowDays}d)` : 'Opt-outs (since restart)'}
          value={
            optOuts
              ? `${optOuts.unfollowDoc.toLocaleString()} / ${optOuts.globalCategory.toLocaleString()}`
              : '--'
          }
          meta={optOuts ? 'Doc unfollow / global category' : 'Process-lifetime counter'}
          loading={loading}
        />

        <MetricTile
          label={`Bell read rate (${windowDays}d)`}
          value={formatPercent(health?.bellReadRatePct, 1)}
          meta={
            health
              ? `${health.bellRead.toLocaleString()} of ${health.bellNotifications.toLocaleString()} read`
              : undefined
          }
          loading={loading}
        />
      </div>

      {optOuts && (
        <div className="border-base-300 text-base-content/70 text-meta flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <span className="tabular-nums">
            {isRedisOptOuts
              ? `Rolling ${optOutWindowDays}d fleet counter (UTC)`
              : `Resets on REST restart (since ${formatRelative(optOuts.since)})`}{' '}
            ·{' '}
            <span className="text-base-content font-medium">{optOuts.weekly.toLocaleString()}</span>{' '}
            weekly ·{' '}
            <span className="text-base-content font-medium">{optOuts.undo.toLocaleString()}</span>{' '}
            undo
          </span>
          <span className="text-base-content/60">Aggregate counts only</span>
        </div>
      )}
    </SectionCard>
  )
}
