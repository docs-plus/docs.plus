import { ViaAiBadge } from '@components/chatroom/components/ChatList/ViaAiBadge'
import * as toast from '@components/toast'
import { AppMark, AppTile } from '@components/ui/AppMark'
import Button, { dangerGhostClassName } from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import { ToggleRow } from '@components/ui/ToggleRow'
import { ToggleRowSkeleton } from '@components/ui/ToggleRowSkeleton'
import type { AiAppProvenanceLabel, AppTrust, ConnectedAppGroup } from '@docs.plus/app-trust'
import { useNotificationPreferences } from '@hooks/useNotificationPreferences'
import { Icons } from '@icons'
import { twMerge } from '@utils/twMerge'
import { useState } from 'react'
import { LuPlugZap, LuTag } from 'react-icons/lu'

import { useConnectedApps } from '../hooks/useConnectedApps'
import { useDisconnectApp } from '../hooks/useDisconnectApp'
import { useUpdateNotificationPreferences } from '../hooks/useUpdateNotificationPreferences'
import { openDisconnectAppConfirm } from '../openDisconnectAppConfirm'
import { resolveAiLabelPreview } from '../utils/aiLabelPreview'
import { appsWithAccessText } from '../utils/appsWithAccessText'
import { formatShortDate } from '../utils/formatShortDate'
import { isMobileSurface } from '../utils/isMobileSurface'
import AgentSetupGrid from './AgentSetupGrid'
import ConnectCard from './ConnectCard'
import McpIntroCard from './McpIntroCard'
import SettingsCard, { SettingsCardHeader } from './SettingsCard'

// A known app needs no badge: its return address, not its name, proves who it is.
const TrustBadge = ({ trust }: { trust: AppTrust }) => {
  if (trust.kind === 'known') return null
  if (trust.kind === 'local') {
    return <span className="badge badge-sm badge-soft shrink-0">On this computer</span>
  }
  return (
    <span className="badge badge-sm badge-soft badge-warning shrink-0 text-[var(--warning-ink)]">
      Unverified app
    </span>
  )
}

// A brand mark only for a verified app: an unverified one could borrow any logo with the name.
const TrustMark = ({ group }: { group: ConnectedAppGroup }) => {
  if (group.trust.kind === 'known') return <AppMark app={group.trust.app} />
  return (
    <AppTile>
      {group.trust.kind === 'local' ? (
        <Icons.monitor size={18} />
      ) : (
        group.name.slice(0, 1).toUpperCase()
      )}
    </AppTile>
  )
}

const ConnectedAppRow = ({ group }: { group: ConnectedAppGroup }) => {
  const { mutateAsync, isPending } = useDisconnectApp()

  // mutateAsync, not mutate: the row unmounts when the list refetches, and mutate's callbacks die with it.
  const disconnect = async () => {
    try {
      await mutateAsync({ clientIds: group.clientIds })
      toast.Success(`${label} disconnected`)
    } catch {
      toast.Error(`Could not disconnect ${label}. Try again.`)
    }
  }

  const connections = group.clientIds.length
  // Two rows can share a name, so the control and dialog name the trust state too.
  const label =
    group.trust.kind === 'known'
      ? group.name
      : `${group.name} (${group.trust.kind === 'local' ? 'on this computer' : 'unverified'})`

  return (
    <li className="flex items-center gap-3 p-3 sm:p-4">
      <TrustMark group={group} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-base-content min-w-0 truncate text-sm font-semibold">
            <bdi>{group.name}</bdi>
          </p>
          <TrustBadge trust={group.trust} />
        </div>
        <p className="text-meta text-base-content/60 mt-0.5">
          {group.trust.kind === 'known' && `Returns you to ${group.trust.host} · `}
          Connected on {formatShortDate(group.grantedAt)}
          {connections > 1 && ` · ${connections} connections`}
        </p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        loading={isPending}
        aria-label={`Disconnect ${label}`}
        onClick={() => openDisconnectAppConfirm({ name: label, onConfirm: disconnect })}
        className={twMerge(dangerGhostClassName, 'shrink-0')}>
        Disconnect
      </Button>
    </li>
  )
}

// Hidden until the list loads and while it is empty, so a first visit opens on Add an AI app.
const ConnectedCard = () => {
  const { data: apps, isError, isFetching, refetch } = useConnectedApps()
  if (!isError && !apps?.length) return null

  return (
    <SettingsCard>
      <SettingsCardHeader
        icon={LuPlugZap}
        title="Apps with access"
        description={!isError && apps ? appsWithAccessText(apps.length) : undefined}
      />
      {isError || !apps ? (
        <EmptyState
          layout="inline"
          tone="error"
          title="Couldn’t load connected apps."
          onRetry={refetch}
          retrying={isFetching}
        />
      ) : (
        <ul className="border-base-300 rounded-box divide-base-300 divide-y border">
          {apps.map((group) => (
            <ConnectedAppRow key={group.key} group={group} />
          ))}
        </ul>
      )}
    </SettingsCard>
  )
}

const PreviewColumn = ({
  heading,
  label
}: {
  heading: string
  label: AiAppProvenanceLabel | null
}) => (
  <div className="bg-base-100 border-base-300 rounded-field border px-3 py-2">
    <p className="text-meta text-base-content/60 font-medium">{heading}</p>
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      <span className="text-base-content text-xs font-semibold">You</span>
      <span className="text-base-content/50 text-xs">Just now</span>
      {label ? <ViaAiBadge label={label} /> : null}
    </div>
    <p className="text-base-content/75 mt-0.5 text-xs">Updated the summary section.</p>
  </div>
)

const AiLabelsCard = () => {
  const { data: saved, isError, isFetching, refetch } = useNotificationPreferences()
  const { preferences, updatePreference } = useUpdateNotificationPreferences()

  const showAiLabels = preferences.show_ai_labels !== false
  const maskAiAppName = Boolean(preferences.mask_ai_app_name)
  const preview = resolveAiLabelPreview({ showAiLabels, maskAiAppName })

  return (
    <SettingsCard>
      <SettingsCardHeader
        icon={LuTag}
        title="AI labels"
        description="Control how edits and chat posts from connected AI apps appear in History and Chat."
      />

      {!saved ? (
        isError ? (
          <EmptyState
            layout="inline"
            tone="error"
            title="Couldn’t load AI label settings."
            onRetry={refetch}
            retrying={isFetching}
          />
        ) : (
          <div className="divide-base-300 divide-y">
            <ToggleRowSkeleton
              label="Show AI labels in History & Chat"
              description="Show which AI app made an edit or chat post. Applies only to your view."
            />
            <ToggleRowSkeleton
              label="Hide my AI app name from others"
              description="Show via AI to other people instead of the app name. Applies to past edits and messages too."
            />
          </div>
        )
      ) : (
        <>
          <div className="divide-base-300 divide-y">
            <ToggleRow
              id="ai-show-labels"
              label="Show AI labels in History & Chat"
              description="Show which AI app made an edit or chat post. Applies only to your view."
              checked={showAiLabels}
              onChange={(checked) => updatePreference('show_ai_labels', checked)}
            />
            <ToggleRow
              id="ai-mask-app-name"
              label="Hide my AI app name from others"
              description="Show via AI to other people instead of the app name. Applies to past edits and messages too."
              checked={maskAiAppName}
              onChange={(checked) => updatePreference('mask_ai_app_name', checked)}
            />
          </div>

          <div
            aria-label="AI label preview"
            className="border-base-300 bg-base-200/50 rounded-field mt-3 grid grid-cols-1 gap-3 border p-3 sm:grid-cols-2">
            <PreviewColumn heading="What you see" label={preview.selfLabel} />
            <PreviewColumn heading="What others see" label={preview.othersLabel} />
          </div>
        </>
      )}
    </SettingsCard>
  )
}

// One phone answer for both cards: a phone can neither run an agent nor open an app link.
const ConnectedAppsSection = () => {
  const [isPhone] = useState(() => typeof window !== 'undefined' && isMobileSurface())

  return (
    <div className="space-y-4 motion-safe:animate-[doc-content-in_180ms_ease-out_both]">
      <McpIntroCard>{!isPhone && <AgentSetupGrid />}</McpIntroCard>
      <ConnectedCard />
      <AiLabelsCard />
      <ConnectCard isPhone={isPhone} />
    </div>
  )
}

export default ConnectedAppsSection
