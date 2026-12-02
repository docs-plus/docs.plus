import {
  type ChannelNotificationState,
  useNotificationToggle
} from '@components/chatroom/hooks/useNotificationToggle'
import Button from '@components/ui/Button'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import { Icons } from '@icons'
import { useAuthStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import { useState } from 'react'

import { chatToolbarIconButtonClassName } from './ShareButton'

type Props = {
  className?: string
  iconSize?: number
}

const NOTIFICATION_OPTIONS: readonly {
  state: ChannelNotificationState
  icon: typeof Icons.notifications
  label: string
  description: string
}[] = [
  {
    state: 'ALL',
    icon: Icons.notifications,
    label: 'All messages',
    description: 'Notify for every message in this heading chat.'
  },
  {
    state: 'MENTIONS',
    icon: Icons.mention,
    label: 'Mentions only',
    description: 'Notify only for @mentions and direct replies.'
  },
  {
    state: 'MUTED',
    icon: Icons.notificationsOff,
    label: 'Muted',
    description: 'Silence bell, push, and email (replies and reactions too).'
  }
]

export const NotificationToggle = ({ className, iconSize = 16 }: Props) => {
  // Anon viewers can't subscribe/mute notifications — there's no
  // channel_members row for them. Hide the toggle entirely rather than
  // showing a button that 401s on click.
  const profile = useAuthStore((state) => state.profile)
  const { notificationState, loading, fetchLoading, setNotificationState } = useNotificationToggle()
  const [open, setOpen] = useState(false)

  if (!profile?.id) return null

  if (fetchLoading) {
    return (
      <div
        // The `btn-sm` square box, so the bone matches its toolbar neighbours.
        className={twMerge('skeleton rounded-field size-8 shrink-0', className)}
        aria-hidden
      />
    )
  }

  const activeOption =
    NOTIFICATION_OPTIONS.find((opt) => opt.state === notificationState) ?? NOTIFICATION_OPTIONS[1]

  return (
    <Popover placement="bottom-end" open={open} onOpenChange={setOpen}>
      {/* Controlled `open` disables Popover's `useClick`, so the trigger owns its toggle. */}
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          shape="square"
          disabled={loading}
          onClick={() => setOpen((prev) => !prev)}
          tooltip={open ? undefined : `Notifications: ${activeOption.label}`}
          className={twMerge(chatToolbarIconButtonClassName, className)}
          aria-label={`Heading chat notifications: ${activeOption.label}`}
          aria-haspopup="menu"
          aria-expanded={open}>
          <span className="inline-grid place-content-center" aria-hidden>
            {NOTIFICATION_OPTIONS.map(({ state, icon: StateIcon }) => (
              <StateIcon
                key={state}
                size={iconSize}
                className={twMerge(
                  'col-start-1 row-start-1 stroke-[1.75] motion-safe:transition-opacity motion-safe:duration-[var(--motion-panel)] motion-safe:ease-[var(--motion-ease-enter)]',
                  notificationState === state ? 'opacity-100' : 'opacity-0'
                )}
              />
            ))}
          </span>
        </Button>
      </PopoverTrigger>

      <PopoverContent
        className={twMerge(popoverPanelClassName, 'w-72 max-w-[calc(100vw-1rem)] p-1.5')}>
        <div
          role="menu"
          aria-label="Heading chat notification level"
          className="flex flex-col gap-0.5">
          {NOTIFICATION_OPTIONS.map(({ state, icon: OptionIcon, label, description }) => {
            const isSelected = notificationState === state
            return (
              <button
                key={state}
                type="button"
                role="menuitemradio"
                aria-checked={isSelected}
                disabled={loading}
                onClick={() => {
                  setOpen(false)
                  void setNotificationState(state)
                }}
                className={twMerge(
                  'rounded-field focus-visible:ring-primary flex w-full items-start gap-2.5 px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset max-md:min-h-12',
                  isSelected ? 'bg-primary/10' : 'hover:bg-base-200'
                )}>
                <OptionIcon
                  size={16}
                  aria-hidden
                  className={twMerge(
                    'mt-0.5 shrink-0 stroke-[1.75]',
                    isSelected ? 'text-[var(--primary-ink)]' : 'text-base-content/70'
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="text-base-content block text-sm leading-tight font-semibold">
                    {label}
                  </span>
                  <span className="text-meta text-base-content/60 mt-0.5 block leading-snug">
                    {description}
                  </span>
                </span>
                {isSelected && (
                  <Icons.check
                    size={16}
                    aria-hidden
                    className="mt-0.5 shrink-0 text-[var(--primary-ink)]"
                  />
                )}
              </button>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
