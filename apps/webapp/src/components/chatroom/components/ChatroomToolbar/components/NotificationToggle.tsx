import {
  type ChannelNotificationState,
  useNotificationToggle
} from '@components/chatroom/hooks/useNotificationToggle'
import Button from '@components/ui/Button'
import {
  ContextMenuRow,
  MenuItem,
  MenuListProvider,
  useContextMenuContext,
  useMenuList
} from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import { useFloating } from '@floating-ui/react'
import { Icons } from '@icons'
import { useAuthStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import { useCallback, useState } from 'react'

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

const NotificationLevelMenuItems = ({
  notificationState,
  loading,
  onSelect
}: {
  notificationState: ChannelNotificationState
  loading: boolean
  onSelect: (state: ChannelNotificationState) => void
}) => {
  const { setIsOpen } = useContextMenuContext()

  return (
    <>
      {NOTIFICATION_OPTIONS.map(({ state, label, description }) => {
        const isSelected = notificationState === state
        return (
          <MenuItem
            key={state}
            role="menuitemradio"
            aria-checked={isSelected}
            disabled={loading}
            onClick={() => {
              setIsOpen(false)
              onSelect(state)
            }}>
            <ContextMenuRow
              variant={isSelected ? 'primary' : 'default'}
              disabled={loading}
              className={twMerge(
                'items-start max-md:min-h-12',
                isSelected &&
                  'bg-primary/10 group-hover:bg-primary/15 group-focus-visible:bg-primary/15'
              )}
              icon={
                <span
                  className={twMerge(
                    'mt-0.5 inline-flex',
                    isSelected && 'text-[var(--primary-ink)]'
                  )}>
                  <NotificationBellIcon
                    state={state}
                    size={16}
                    badgeRingClassName="ring-base-100"
                  />
                </span>
              }
              trailing={
                isSelected && (
                  <Icons.check size={16} aria-hidden className="mt-0.5 text-[var(--primary-ink)]" />
                )
              }>
              <span className="text-base-content block text-sm leading-tight font-semibold">
                {label}
              </span>
              <span className="text-meta text-base-content/60 mt-0.5 block leading-snug font-normal">
                {description}
              </span>
            </ContextMenuRow>
          </MenuItem>
        )
      })}
    </>
  )
}

/**
 * Self-contained overflow menu item mounted only while the desktop `⋮` menu is open
 * on narrow coarse docks (`<= 400px`), avoiding idle `useNotificationToggle` subscriptions.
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
 * shared overflow popover only while open. Uses canonical `useMenuList` for roving
 * keyboard nav and typeahead while the host `Popover` owns positioning and dismiss.
 */
export const NotificationLevelPanel = ({ onDone }: { onDone: () => void }) => {
  const { notificationState, loading, setNotificationState } = useNotificationToggle()
  const setOpen = useCallback(
    (next: boolean) => {
      if (!next) onDone()
    },
    [onDone]
  )

  const { refs, context } = useFloating({ open: true, onOpenChange: setOpen })
  const { getFloatingProps, listProps } = useMenuList(context, setOpen)

  return (
    <ul
      ref={refs.setFloating}
      {...getFloatingProps()}
      tabIndex={listProps.value.activeIndex === null ? 0 : -1}
      aria-labelledby={undefined}
      aria-label="Heading chat notification level"
      className="m-0 flex list-none flex-col gap-0.5 p-0 outline-none">
      <MenuListProvider {...listProps}>
        <NotificationLevelMenuItems
          notificationState={notificationState}
          loading={loading}
          onSelect={(state) => {
            void setNotificationState(state)
          }}
        />
      </MenuListProvider>
    </ul>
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
    <DropdownMenu
      placement="bottom-end"
      disabled={loading}
      onOpenChange={setOpen}
      className="w-72 max-w-[calc(100vw-1rem)] gap-0.5"
      trigger={({ ref, getProps }) => (
        <Button
          ref={ref}
          variant="ghost"
          size="sm"
          shape="square"
          disabled={loading}
          tooltip={open ? undefined : `Notifications: ${activeOption.label}`}
          {...getProps({
            'aria-label': `Notifications: ${activeOption.label}`
          })}
          className={twMerge(
            'text-base-content/70 hover:text-base-content hover:bg-base-300 focus-visible:ring-primary group/notif rounded-field focus-visible:ring-2 focus-visible:outline-none',
            notificationState === 'MUTED' && 'text-base-content/50',
            open && 'bg-primary/15 hover:bg-primary/20 text-[var(--primary-ink)]',
            className
          )}>
          <NotificationBellIcon state={notificationState} size={iconSize} />
        </Button>
      )}>
      <NotificationLevelMenuItems
        notificationState={notificationState}
        loading={loading}
        onSelect={(state) => {
          void setNotificationState(state)
        }}
      />
    </DropdownMenu>
  )
}
