import { ModalClose, ModalDescription, ModalHeading } from '@components/ui/Dialog'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import { ScrollArea } from '@components/ui/ScrollArea'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { useStore } from '@stores'
import {
  formatShortcut,
  resolveShortcutLabels,
  SHORTCUT_HELP_GROUPS,
  type ShortcutHelpGroup,
  type ShortcutPlatform,
  SHORTCUTS
} from '@utils/shortcuts'
import { createElement, Fragment, type ReactNode } from 'react'

export const SHORTCUTS_HELP_DIALOG_ID = 'shortcuts-help'

/** True when `ShortcutsHelpDialog` is the currently open `GlobalDialog`. */
export function isShortcutsHelpDialogOpen(): boolean {
  const { isOpen, config } = useStore.getState().globalDialog
  return isOpen && config.id === SHORTCUTS_HELP_DIALOG_ID
}

/** Opens the Keyboard shortcuts guide in `GlobalDialog` at the `2xl` width. */
export function openShortcutsHelpDialog(): void {
  useStore.getState().openDialog(createElement(ShortcutsHelpDialog), {
    id: SHORTCUTS_HELP_DIALOG_ID,
    size: '2xl'
  })
}

function ShortcutKbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-field border-base-300 bg-base-200 text-base-content inline-flex min-w-[1.5rem] items-center justify-center border px-1.5 py-0.5 font-mono text-xs leading-tight font-medium whitespace-nowrap">
      {children}
    </kbd>
  )
}

function ShortcutGroupSection({
  group,
  platform
}: {
  group: ShortcutHelpGroup
  platform: ShortcutPlatform
}) {
  const headingId = `shortcuts-group-${group.id}`

  return (
    <section aria-labelledby={headingId}>
      <ListGroupLabel id={headingId} className="mb-1.5">
        {group.title}
      </ListGroupLabel>
      <dl className="divide-base-300/60 divide-y">
        {group.items.map((item) => {
          const labels = resolveShortcutLabels(item, platform)
          const separator = item.separator ?? '/'

          return (
            <div key={item.id} className="flex items-center justify-between gap-3 py-1.5">
              <dt className="text-meta text-base-content min-w-0">{item.label}</dt>
              <dd className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                {labels.map((label, index) => (
                  <Fragment key={label}>
                    {index > 0 && (
                      <span className="text-base-content/60 text-xs" aria-hidden="true">
                        {separator}
                      </span>
                    )}
                    <ShortcutKbd>{label}</ShortcutKbd>
                  </Fragment>
                ))}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}

/**
 * Keyboard shortcuts reference body. Mounted inside `GlobalDialog` (or the standalone
 * `Modal` fallback on static routes without `GlobalDialog`).
 */
export function ShortcutsHelpDialog() {
  const platform = useShortcutPlatform()
  const isApple = platform === 'apple'
  const helpShortcut = formatShortcut(SHORTCUTS.help, platform)

  const leftGroups = SHORTCUT_HELP_GROUPS.filter(
    (group) => group.id !== 'formatting' && group.id !== 'blocks'
  )
  const rightGroups = SHORTCUT_HELP_GROUPS.filter(
    (group) => group.id === 'formatting' || group.id === 'blocks'
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-base-300 relative shrink-0 border-b px-6 pt-6 pb-4">
        <ModalHeading className="pr-10">Keyboard shortcuts</ModalHeading>
        <ModalDescription className="mt-1">
          Press <ShortcutKbd>{helpShortcut}</ShortcutKbd> anytime to open or close this guide.
        </ModalDescription>
        <ModalClose />
      </div>

      <ScrollArea className="min-h-0 flex-1 overscroll-contain" scrollbarSize="thin">
        <div className="px-6 py-5">
          <div className="grid grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-2">
            <div className="space-y-6">
              {leftGroups.map((group) => (
                <ShortcutGroupSection key={group.id} group={group} platform={platform} />
              ))}
            </div>
            <div className="space-y-6">
              {rightGroups.map((group) => (
                <ShortcutGroupSection key={group.id} group={group} platform={platform} />
              ))}
            </div>
          </div>

          {isApple && (
            <p className="border-base-300 text-meta text-base-content/60 mt-5 border-t pt-3">
              On compact Mac keyboards, hold <ShortcutKbd>fn</ShortcutKbd> for{' '}
              <ShortcutKbd>{formatShortcut(SHORTCUTS.contextMenu, platform)}</ShortcutKbd> and{' '}
              <ShortcutKbd>{formatShortcut(SHORTCUTS.renameDoc, platform)}</ShortcutKbd>.
            </p>
          )}
        </div>
      </ScrollArea>
    </div>
  )
}
