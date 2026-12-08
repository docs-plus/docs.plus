import {
  type ChannelNotificationState,
  useNotificationToggle
} from '@components/chatroom/hooks/useNotificationToggle'
import Button from '@components/ui/Button'
import { ContextMenuRow, MenuItem, useContextMenuContext } from '@components/ui/ContextMenu'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import { Icons } from '@icons'
import { useAuthStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react'

type Props = {
  className?: string
  iconSize?: number
}

const NOTIFICATION_OPTIONS: readonly {
  state: ChannelNotificationState
  label: string
  description: string
}[] = [
  {
    state: 'ALL',
    label: 'All messages',
    description: 'Notify for every message in this heading chat.'
  },
  {
    state: 'MENTIONS',
    label: 'Mentions only',
    description: 'Notify only for @mentions and direct replies.'
  },
  {
    state: 'MUTED',
    label: 'Muted',
    description: 'Silence bell, push, and email (replies and reactions too).'
  }
]

const getNotificationOption = (state: ChannelNotificationState) =>
  NOTIFICATION_OPTIONS.find((opt) => opt.state === state) ?? NOTIFICATION_OPTIONS[1]

/**
 * Stateful notification glyph:
 * - `ALL`: plain bell
 * - `MENTIONS`: bell with `@` micro-badge pip
 * - `MUTED`: bell-off
 */
const NotificationBellIcon = ({
  state,
  size = 16,
  badgeRingClassName = 'ring-base-200 group-hover/notif:ring-base-300'
}: {
  state: ChannelNotificationState
  size?: number
  badgeRingClassName?: string
}) => {
  if (state === 'MUTED') {
    return <Icons.notificationsOff size={size} className="stroke-[1.75]" aria-hidden />
  }

  if (state === 'MENTIONS') {
    return (
      <span className="relative inline-flex items-center justify-center" aria-hidden>
        <Icons.notifications size={size} className="stroke-[1.75]" aria-hidden />
        <span
          aria-hidden="true"
          className={twMerge(
            'bg-primary text-primary-content absolute -top-1 -right-1.5 inline-flex h-3 min-w-3 items-center justify-center rounded-full px-0.5 text-[8.5px] leading-none font-bold ring-[1.5px]',
            badgeRingClassName
          )}>
          @
        </span>
      </span>
    )
  }

  return <Icons.notifications size={size} className="stroke-[1.75]" aria-hidden />
}

const NotificationLevelMenu = ({
  notificationState,
  loading,
  onSelect
}: {
  notificationState: ChannelNotificationState
  loading: boolean
  onSelect: (state: ChannelNotificationState) => void
}) => {
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const root = menuRef.current
    if (!root) return
    const checked = root.querySelector<HTMLButtonElement>(
      '[role="menuitemradio"][aria-checked="true"]'
    )
    const first = root.querySelector<HTMLButtonElement>('[role="menuitemradio"]')
    ;(checked ?? first)?.focus()
  }, [])

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const root = menuRef.current
    if (!root) return
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return
    }
    const items = Array.from(
      root.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)')
    )
    if (items.length === 0) return

    event.preventDefault()
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement)
    let nextIndex = 0
    if (event.key === 'ArrowDown') {
      nextIndex = currentIndex >= 0 ? (currentIndex + 1) % items.length : 0
    } else if (event.key === 'ArrowUp') {
      nextIndex =
        currentIndex >= 0 ? (currentIndex - 1 + items.length) % items.length : items.length - 1
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = items.length - 1
    }
    items[nextIndex]?.focus()
  }, [])

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Heading chat notification level"
      onKeyDown={handleKeyDown}
      className="flex flex-col gap-0.5">
      {NOTIFICATION_OPTIONS.map(({ state, label, description }) => {
        const isSelected = notificationState === state
        return (
          <button
            key={state}
            type="button"
            role="menuitemradio"
            aria-checked={isSelected}
            disabled={loading}
            onClick={() => onSelect(state)}
            className={twMerge(
              'rounded-field focus-visible:ring-primary flex w-full cursor-pointer items-start gap-2.5 px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset max-md:min-h-12',
              isSelected ? 'bg-primary/10' : 'hover:bg-base-200'
            )}>
            <span
              className={twMerge(
                'mt-0.5 inline-flex shrink-0',
                isSelected ? 'text-[var(--primary-ink)]' : 'text-base-content/70'
              )}>
              <NotificationBellIcon state={state} size={16} badgeRingClassName="ring-base-100" />
            </span>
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
  )
}

/**
 * Self-contained overflow menu item mounted only while the desktop `⋮` menu is open
 * in narrow coarse Right Dock, avoiding idle `useNotificationToggle` subscriptions.
 */
export const NotificationMenuRow = ({ onSelect }: { onSelect: () => void }) => {
  const { setIsOpen } = useContextMenuContext()
  const { notificationState } = useNotificationToggle()
  const activeOption = getNotificationOption(notificationState)

  return (
    <MenuItem
      onClick={() => {
        setIsOpen(false)
        onSelect()
      }}>
      <ContextMenuRow
        icon={
          <NotificationBellIcon
            state={notificationState}
            size={16}
            badgeRingClassName="ring-base-100"
          />
        }>
        {`Notifications: ${activeOption.label}`}
      </ContextMenuRow>
    </MenuItem>
  )
}

/**
 * Self-contained notification level selector mounted inside the desktop toolbar's
 * shared overflow popover only while open.
 */
export const NotificationLevelPanel = ({ onDone }: { onDone: () => void }) => {
  const { notificationState, loading, setNotificationState } = useNotificationToggle()

  return (
    <NotificationLevelMenu
      notificationState={notificationState}
      loading={loading}
      onSelect={(state) => {
        onDone()
        void setNotificationState(state)
      }}
    />
  )
}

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

  const activeOption = getNotificationOption(notificationState)

  return (
    <Popover placement="bottom-end" open={open} onOpenChange={setOpen}>
      {/* Controlled `open` disables Popover's `useClick`, so the trigger owns its toggle. */}
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          shape="square"
          disabled={loading}
          onClick={() => setOpen(!open)}
          tooltip={open ? undefined : `Notifications: ${activeOption.label}`}
          className={twMerge(
            'text-base-content/70 hover:text-base-content hover:bg-base-300 focus-visible:ring-primary group/notif rounded-field focus-visible:ring-2 focus-visible:outline-none',
            notificationState === 'MUTED' && 'text-base-content/50',
            open && 'bg-primary/15 hover:bg-primary/20 text-[var(--primary-ink)]',
            className
          )}
          aria-label={`Notifications: ${activeOption.label}`}
          aria-haspopup="menu"
          aria-expanded={open}>
          <NotificationBellIcon state={notificationState} size={iconSize} />
        </Button>
      </PopoverTrigger>

      <PopoverContent
        className={twMerge(popoverPanelClassName, 'w-72 max-w-[calc(100vw-1rem)] p-1.5')}>
        <NotificationLevelMenu
          notificationState={notificationState}
          loading={loading}
          onSelect={(state) => {
            setOpen(false)
            void setNotificationState(state)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
