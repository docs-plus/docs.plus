import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import toast from 'react-hot-toast'
import { LuCheck } from 'react-icons/lu'

import { SectionCard } from '@/components/cards/SectionCard'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { fetchDigestGrouping, saveDigestGrouping } from '@/services/api'
import type { DigestGrouping } from '@/types'
import { errorMessage } from '@/utils/format'

const DIGEST_MAX_KB_MIN = 10
const DIGEST_MAX_KB_MAX = 102

function parseDigestGrouping(value: string): DigestGrouping | null {
  return value === 'auto' || value === 'document' || value === 'aggregate' ? value : null
}

interface DigestDraft {
  grouping: DigestGrouping
  maxKb: string
}

export function DigestSettingsCard() {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<DigestDraft | null>(null)

  const digestQuery = useQuery({
    queryKey: ['admin', 'delivery', 'digest-grouping'],
    queryFn: fetchDigestGrouping,
    staleTime: 5 * 60_000
  })

  const grouping = draft?.grouping ?? digestQuery.data?.grouping ?? 'auto'
  const maxKb = draft?.maxKb ?? String(digestQuery.data?.maxKb ?? 90)
  const isDirty = draft !== null

  const saveDigestMutation = useMutation({
    mutationFn: ({
      grouping: nextGrouping,
      rawMaxKb
    }: {
      grouping: DigestGrouping
      rawMaxKb: string
    }) => {
      const parsedKb = Number.parseInt(rawMaxKb, 10)
      if (
        !Number.isFinite(parsedKb) ||
        parsedKb < DIGEST_MAX_KB_MIN ||
        parsedKb > DIGEST_MAX_KB_MAX
      ) {
        throw new Error(
          `Max size must be a whole number between ${DIGEST_MAX_KB_MIN} and ${DIGEST_MAX_KB_MAX} KB.`
        )
      }
      return saveDigestGrouping({ grouping: nextGrouping, maxKb: parsedKb })
    },
    onSuccess: (saved, vars) => {
      queryClient.setQueryData(['admin', 'delivery', 'digest-grouping'], saved)
      setDraft((cur) =>
        cur && cur.grouping === vars.grouping && cur.maxKb === vars.rawMaxKb ? null : cur
      )
      toast.success('Change digest settings saved.')
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const controlsDisabled = digestQuery.isLoading || saveDigestMutation.isPending

  return (
    <SectionCard className="space-y-4 p-5">
      <div>
        <h2 className="text-base font-semibold">Change digest settings</h2>
        <p className="text-base-content/60 text-meta">
          Runtime Redis configuration controlling how change digest emails group and cap size.
        </p>
      </div>

      {digestQuery.error && (
        <ErrorBanner
          message={errorMessage(digestQuery.error, 'Failed to load change digest settings.')}
          onRetry={() => void digestQuery.refetch()}
        />
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (controlsDisabled) return
          saveDigestMutation.mutate({ grouping, rawMaxKb: maxKb })
        }}
        className="flex flex-wrap items-end gap-4">
        <label className="space-y-1">
          <span className="text-base-content/70 text-meta block font-medium">Grouping</span>
          <select
            value={grouping}
            disabled={controlsDisabled}
            onChange={(e) => {
              const next = parseDigestGrouping(e.target.value)
              if (next) setDraft({ grouping: next, maxKb })
            }}
            className="select select-sm border-base-300">
            <option value="auto">Auto (1–2 per pad, 3+ combined)</option>
            <option value="document">One email per pad</option>
            <option value="aggregate">Single combined digest</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="text-base-content/70 text-meta block font-medium">
            Max email size (KB)
          </span>
          <input
            type="number"
            min={DIGEST_MAX_KB_MIN}
            max={DIGEST_MAX_KB_MAX}
            value={maxKb}
            disabled={controlsDisabled}
            onChange={(e) => setDraft({ grouping, maxKb: e.target.value })}
            className="input input-sm w-32 tabular-nums"
          />
        </label>

        <button
          type="submit"
          disabled={!isDirty || controlsDisabled}
          className="btn btn-primary btn-sm gap-1.5">
          {saveDigestMutation.isPending ? (
            <span className="loading loading-spinner loading-xs" />
          ) : (
            <LuCheck className="h-3.5 w-3.5" aria-hidden />
          )}
          Save settings
        </button>
      </form>
      <p className="text-base-content/60 text-meta">
        Allowed size cap: {DIGEST_MAX_KB_MIN}–{DIGEST_MAX_KB_MAX} KB (default 90 KB; Gmail clips
        above 102 KB).
      </p>
    </SectionCard>
  )
}
