import { forceShowPWAInstallPrompt } from '@components/pwa'
import * as toast from '@components/toast'
import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import Select from '@components/ui/Select'
import { ToggleRow } from '@components/ui/ToggleRow'
import { ToggleRowSkeleton } from '@components/ui/ToggleRowSkeleton'
import { useNotificationPreferences } from '@hooks/useNotificationPreferences'
import { usePlatformDetection } from '@hooks/usePlatformDetection'
import { usePushNotifications } from '@hooks/usePushNotifications'
import { Icons } from '@icons'
import type { EmailFrequency, NotificationPreferences } from '@types'
import { useState } from 'react'
import { LuBell, LuClock, LuGlobe, LuMail, LuSmartphone } from 'react-icons/lu'

import { useUpdateNotificationPreferences } from '../hooks/useUpdateNotificationPreferences'
import { NotificationsSkeleton } from '../SettingsPanelSkeleton'
import type { TabType } from '../types'
import { getBrowserTimezone, TIME_OPTIONS } from '../utils/timezoneOptions'
import SettingsCard, { SettingsCardHeader } from './SettingsCard'
import TimezoneSelect from './TimezoneSelect'

// `'never'` is intentionally omitted from the UI selector; the master email switch owns off.
// `immediate` (Immediate chat + daily digest) is labeled Default for new accounts.
const EMAIL_FREQUENCY_OPTIONS: {
  value: Exclude<EmailFrequency, 'never'>
  label: string
  help: string
  hint?: string
}[] = [
  {
    value: 'immediate',
    label: 'Immediate chat + daily digest',
    hint: 'Default',
    help: 'Chat mentions and replies email after 15 minutes if unread. Document changes arrive in your daily 9:00 AM digest, grouped automatically when multiple documents change.'
  },
  {
    value: 'daily',
    label: 'Daily digest (9 AM)',
    help: 'One email at 9:00 AM in your time zone, grouped automatically when multiple documents change.'
  },
  {
    value: 'weekly',
    label: 'Weekly digest (Mondays)',
    help: 'One email on Mondays at 9:00 AM in your time zone, grouped automatically when multiple documents change.'
  }
]

function emailFrequencyOption(value: EmailFrequency | undefined) {
  return EMAIL_FREQUENCY_OPTIONS.find((row) => row.value === value) ?? EMAIL_FREQUENCY_OPTIONS[0]
}

// Shown on iOS Safari (not PWA): push requires "Add to Home Screen".
interface IOSPWANoticeProps {
  iosSupportsWebPush: boolean
}

const IOSPWANotice = ({ iosSupportsWebPush }: IOSPWANoticeProps) => {
  if (!iosSupportsWebPush) {
    // iOS < 16.4 — push is not available at all
    return (
      <Banner tone="info" role="note" title="Not available on this device">
        <p>
          Push notifications require iOS 16.4 or later. Update your device to enable this feature.
        </p>
      </Banner>
    )
  }

  // iOS ≥ 16.4 but not in PWA mode — guide user to install
  return (
    <Banner
      tone="info"
      role="note"
      icon={LuSmartphone}
      title="Add to Home Screen to enable"
      actions={
        <Button variant="quiet" onClick={() => forceShowPWAInstallPrompt()}>
          Add to Home Screen
        </Button>
      }>
      <p>
        On iOS, push notifications only work when the app is installed on your home screen. Add
        docs.plus to your home screen to receive notifications.
      </p>
    </Banner>
  )
}

interface NotificationsSectionProps {
  onSelectTab?: (tab: TabType) => void
}

const NotificationsSection = ({ onSelectTab }: NotificationsSectionProps) => {
  const { platform, isPWAInstalled, iosSupportsWebPush } = usePlatformDetection()

  // iOS in Safari (not PWA) — push won't work, show install guidance
  const isIOSBrowser = platform === 'ios' && !isPWAInstalled

  const {
    isSupported,
    isSubscribed,
    isLoading,
    isChecking,
    permission,
    error,
    getLastError,
    subscribe,
    unsubscribe
  } = usePushNotifications()
  // Until the first check ends, the switch is a bone: a subscribed person would see it off, then on.

  const { data: saved, isError, isFetching, refetch } = useNotificationPreferences()
  const { preferences, updatePreference, reenableEmail } = useUpdateNotificationPreferences()
  const [quietHoursError, setQuietHoursError] = useState<string | null>(null)

  const handlePreferenceChange = <K extends keyof NotificationPreferences>(
    key: K,
    value: NotificationPreferences[K]
  ) => {
    if (key === 'quiet_hours_start' || key === 'quiet_hours_end') {
      const nextStart =
        key === 'quiet_hours_start' ? (value as string) : preferences.quiet_hours_start
      const nextEnd = key === 'quiet_hours_end' ? (value as string) : preferences.quiet_hours_end
      if (nextStart && nextEnd && nextStart === nextEnd) {
        setQuietHoursError('Start and end times must be different.')
        return
      }
      setQuietHoursError(null)
    } else if (key === 'quiet_hours_enabled' && value === false) {
      setQuietHoursError(null)
    }

    updatePreference(key, value)
  }

  const handlePushChange = async (checked: boolean) => {
    if (checked) {
      const result = await subscribe()
      switch (result) {
        case 'denied':
          // The toggle help line carries the fix; the toast only names the result.
          toast.Error('Notifications blocked')
          break
        case 'dismissed':
          // User closed the browser permission prompt without choosing
          // Don't show toast - they made a conscious choice
          break
        case 'error':
          toast.Error(getLastError() || error || 'Failed to enable notifications')
          break
      }
    } else {
      // `usePushNotifications.unsubscribe()` owns the failure toast.
      await unsubscribe()
    }
  }

  const isPushBlocked = permission === 'denied'
  const isPushEnabled = isSubscribed && !isPushBlocked

  // iOS keeps this switch in the Settings app, outside the browser.
  const blockedDescription =
    platform === 'ios'
      ? 'Blocked. On iOS this setting lives in the Settings app, under docs.plus.'
      : 'Blocked. This setting lives in the browser site settings, reached from the address bar.'

  const pushDescription = isPushBlocked
    ? blockedDescription
    : isSupported
      ? 'Get notified about mentions, replies, and reactions.'
      : 'Push notifications are not supported in this browser.'

  if (!saved) {
    if (!isError) {
      return (
        <NotificationsSkeleton
          pushNotice={
            isIOSBrowser ? <IOSPWANotice iosSupportsWebPush={iosSupportsWebPush} /> : undefined
          }
        />
      )
    }
    return (
      <SettingsCard>
        <EmptyState
          layout="inline"
          tone="error"
          title="Couldn’t load notification settings."
          onRetry={refetch}
          retrying={isFetching}
        />
      </SettingsCard>
    )
  }

  const sameQuietHours =
    Boolean(preferences.quiet_hours_enabled) &&
    preferences.quiet_hours_start === preferences.quiet_hours_end
  const quietHoursAlert =
    quietHoursError ?? (sameQuietHours ? 'Start and end times must be different.' : null)
  const selectedEmailOption = emailFrequencyOption(preferences.email_frequency)

  return (
    <div className="space-y-4">
      <SettingsCard>
        <SettingsCardHeader icon={LuBell} title="Push notifications" />

        {isIOSBrowser ? (
          <IOSPWANotice iosSupportsWebPush={iosSupportsWebPush} />
        ) : (
          <div className="divide-base-300 divide-y">
            {isChecking ? (
              <ToggleRowSkeleton label="Push on this device" description={pushDescription} />
            ) : (
              <ToggleRow
                id="push-notifications"
                label="Push on this device"
                description={pushDescription}
                checked={isPushEnabled}
                onChange={handlePushChange}
                disabled={isLoading || !isSupported || isPushBlocked}
              />
            )}

            <div className="pt-2">
              <p className="text-meta text-base-content/60 pb-1">
                Applies to all subscribed devices
              </p>
              <div className="divide-base-300 divide-y">
                <ToggleRow
                  id="push-mentions"
                  label="Mentions"
                  description="When someone mentions you with @"
                  checked={Boolean(preferences.push_mentions)}
                  onChange={(checked) => handlePreferenceChange('push_mentions', checked)}
                />
                <ToggleRow
                  id="push-replies"
                  label="Replies"
                  description="When someone replies to your message"
                  checked={Boolean(preferences.push_replies)}
                  onChange={(checked) => handlePreferenceChange('push_replies', checked)}
                />
                <ToggleRow
                  id="push-reactions"
                  label="Reactions"
                  description="When someone reacts to your message"
                  checked={Boolean(preferences.push_reactions)}
                  onChange={(checked) => handlePreferenceChange('push_reactions', checked)}
                />
              </div>
            </div>
          </div>
        )}
      </SettingsCard>

      <SettingsCard>
        <SettingsCardHeader icon={LuGlobe} title="Time zone" />
        <TimezoneSelect
          value={preferences.timezone || getBrowserTimezone()}
          onChange={(tz) => handlePreferenceChange('timezone', tz)}
          wrapperClassName="max-w-xs"
        />
      </SettingsCard>

      <SettingsCard>
        <SettingsCardHeader icon={LuClock} title="Quiet hours" />

        <div className="divide-base-300 divide-y">
          <ToggleRow
            id="quiet-hours"
            label="Enable quiet hours"
            description="No push notifications or instant emails during these hours. The bell still shows them."
            checked={Boolean(preferences.quiet_hours_enabled)}
            onChange={(checked) => handlePreferenceChange('quiet_hours_enabled', checked)}
          />

          {preferences.quiet_hours_enabled && (
            <div className="space-y-2 py-3">
              <div className="flex items-center gap-3">
                <Select
                  id="quiet-start"
                  label="From"
                  labelPosition="above"
                  value={preferences.quiet_hours_start ?? '22:00'}
                  onChange={(val) => handlePreferenceChange('quiet_hours_start', val)}
                  options={TIME_OPTIONS}
                  wrapperClassName="flex-1"
                />
                <Select
                  id="quiet-end"
                  label="To"
                  labelPosition="above"
                  value={preferences.quiet_hours_end ?? '08:00'}
                  onChange={(val) => handlePreferenceChange('quiet_hours_end', val)}
                  options={TIME_OPTIONS}
                  wrapperClassName="flex-1"
                />
              </div>
              {quietHoursAlert && (
                <p
                  role="alert"
                  className="text-meta flex items-start gap-1.5 text-[var(--error-ink)]">
                  <Icons.alert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{quietHoursAlert}</span>
                </p>
              )}
            </div>
          )}
        </div>
      </SettingsCard>

      <SettingsCard>
        <SettingsCardHeader icon={LuMail} title="Email notifications" />

        {preferences.email_bounce_info && (
          <Banner
            tone="warning"
            title="Email delivery failed"
            className="mb-3"
            actions={
              <Button variant="quiet" onClick={() => void reenableEmail()}>
                Re-enable
              </Button>
            }>
            <p>
              We couldn&apos;t deliver emails to{' '}
              <span className="font-medium">{preferences.email_bounce_info.email}</span>. Your email
              notifications have been paused.
            </p>
            <p>Re-enable to try again.</p>
          </Banner>
        )}

        <div className="divide-base-300 divide-y">
          <ToggleRow
            id="email-notifications"
            label="Enable email notifications"
            description="Receive notifications via email when you're away from the app."
            checked={Boolean(preferences.email_enabled)}
            onChange={(checked) => handlePreferenceChange('email_enabled', checked)}
          />

          {preferences.email_enabled && (
            <>
              <ToggleRow
                id="email-mentions"
                label="Mentions"
                description="When someone mentions you with @"
                checked={Boolean(preferences.email_mentions)}
                onChange={(checked) => handlePreferenceChange('email_mentions', checked)}
              />
              <ToggleRow
                id="email-replies"
                label="Replies"
                description="When someone replies to your message"
                checked={Boolean(preferences.email_replies)}
                onChange={(checked) => handlePreferenceChange('email_replies', checked)}
              />
              <ToggleRow
                id="email-reactions"
                label="Reactions"
                description="When someone reacts to your message"
                checked={Boolean(preferences.email_reactions)}
                onChange={(checked) => handlePreferenceChange('email_reactions', checked)}
              />
              <ToggleRow
                id="email-content-changes"
                label="Document changes"
                description="When a document you follow is edited. These always arrive in a digest, never as a 15-minute ping."
                checked={Boolean(preferences.email_content_changes)}
                onChange={(checked) => handlePreferenceChange('email_content_changes', checked)}
              />
              <div className="py-3">
                <Select
                  id="email-frequency"
                  label="Email frequency"
                  labelPosition="above"
                  value={selectedEmailOption.value}
                  onChange={(val) =>
                    handlePreferenceChange('email_frequency', val as EmailFrequency)
                  }
                  options={EMAIL_FREQUENCY_OPTIONS}
                  helperText={selectedEmailOption.help}
                  wrapperClassName="max-w-xs"
                />
              </div>
            </>
          )}
        </div>
      </SettingsCard>

      {onSelectTab && (
        <div className="px-1">
          <Button variant="quiet" onClick={() => onSelectTab('documents')}>
            Manage followed documents in Documents
          </Button>
        </div>
      )}
    </div>
  )
}

export default NotificationsSection
