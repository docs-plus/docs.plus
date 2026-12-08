import { usePresentUsers } from '@hooks/usePresentUsers'
import { isFacePresent } from '@services/workspacePresenceSync'
import { selectDocumentId, useAuthStore, useChatStore, useStore } from '@stores'
import { twMerge } from '@utils/twMerge'

import { useSectionEditors } from '../../../hooks/useSectionEditors'
import type { HeadingBreadcrumbItem } from '../../../utils/buildHeadingPath'
import type { SectionEditor } from '../../../utils/resolveSectionEditors'

type Props = {
  className?: string
  /** `null` while the heading path is still resolving; `[]` when confirmed removed. */
  headingPath: HeadingBreadcrumbItem[] | null
}

function firstName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return ''
  return trimmed.split(/\s+/)[0] ?? trimmed
}

function formatLine2EditorLabel(editors: readonly SectionEditor[]): string {
  if (editors.length === 0) return ''
  const lead = firstName(editors[0].name)
  if (!lead) return ''
  return editors.length === 1 ? `${lead} editing doc` : `${lead} +${editors.length - 1} editing doc`
}

/**
 * Quiet read-only Line 2 status metadata inside the `48px` (`h-12`) `ChatroomToolbar`.
 * Renders zero interactive `<button>` elements so the 2-line header avoids WCAG target
 * overlap (SC 2.5.8). Uses real presence + Hocuspocus awareness only (never fabricates
 * member counts). At `<= 400px` narrow Right Dock, hides presence when a live editor is
 * active so the editing signal stays legible.
 */
export const HeaderStatusMeta = ({ className, headingPath }: Props) => {
  const headingId = useChatStore((state) => state.chatRoom.headingId ?? '')
  const workspaceId = useStore(selectDocumentId)
  const profileId = useAuthStore((state) => state.profile?.id ?? null)

  const presentInChannel = usePresentUsers(headingId)
  const onlineInDoc = useStore((state) => {
    if (!state.usersPresence) return 0
    let count = 0
    for (const user of state.usersPresence.values()) {
      if (user.id !== profileId && isFacePresent(user)) count += 1
    }
    return count
  })

  const isWorkspaceChat = Boolean(headingId && workspaceId && headingId === workspaceId)
  const isRemovedSection = Boolean(
    headingId && !isWorkspaceChat && headingPath !== null && headingPath.length === 0
  )
  const canTrackEditors = Boolean(headingId && !isWorkspaceChat && !isRemovedSection)
  const editors = useSectionEditors(headingId || null, canTrackEditors)

  const onlineInChannel = presentInChannel.length
  const editorLabel = canTrackEditors ? formatLine2EditorLabel(editors) : ''
  const hasEditor = editorLabel.length > 0

  let presenceText: string
  if (isRemovedSection && onlineInChannel === 0) {
    presenceText = 'Section removed from document'
  } else if (isRemovedSection) {
    presenceText = `Section removed · ${onlineInChannel} online`
  } else if (isWorkspaceChat) {
    presenceText =
      onlineInChannel > 0 ? `Document chat · ${onlineInChannel} online` : 'Document chat'
  } else if (onlineInChannel > 0) {
    presenceText = `${onlineInChannel} online`
  } else if (onlineInDoc > 0) {
    presenceText = `${onlineInDoc} active in document`
  } else {
    presenceText = profileId ? 'Only you' : 'Section discussion'
  }

  return (
    <div
      className={twMerge(
        'text-base-content/60 flex h-4 max-w-full min-w-0 items-center gap-1.5 overflow-hidden text-xs leading-4 font-normal tabular-nums',
        className
      )}>
      <span
        className={twMerge(
          'inline-flex shrink-0 items-center whitespace-nowrap',
          hasEditor && '@max-[400px]/chat:hidden'
        )}>
        {presenceText}
      </span>

      {hasEditor && (
        <>
          <span
            aria-hidden="true"
            className="bg-base-300 inline-block h-2.5 w-px shrink-0 select-none @max-[400px]/chat:hidden"
          />
          <span
            data-testid="section-editors-badge"
            className="inline-flex min-w-0 shrink items-center gap-1.5 overflow-hidden font-medium text-[var(--success-ink)]">
            <span aria-hidden="true" className="bg-success size-1.5 shrink-0 rounded-full" />
            <span className="truncate">{editorLabel}</span>
          </span>
        </>
      )}
    </div>
  )
}
