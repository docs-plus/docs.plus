import { Tooltip } from '@components/ui/Tooltip'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { twMerge } from '@utils/twMerge'

import { useSectionEditors } from '../../../hooks/useSectionEditors'
import {
  formatSectionEditorsLabel,
  formatSectionEditorsTooltip
} from '../../../utils/resolveSectionEditors'

type Props = {
  className?: string
}

/**
 * Quiet Full-Chat-only indicator naming collaborators whose document caret sits
 * inside the current section. Returns `null` outside Full Chat Mode, in Document
 * chat, on deleted sections, or when nobody is editing the section.
 */
export const SectionEditorsBadge = ({ className }: Props) => {
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const hasHeadingPath = useChatStore((state) => state.chatRoom.headingPath.length > 0)
  const workspaceId = useStore(selectDocumentId)

  const enabled =
    effectiveLayout === 'full' && Boolean(headingId) && headingId !== workspaceId && hasHeadingPath
  const editors = useSectionEditors(headingId ?? null, enabled)

  if (!enabled || !headingId || editors.length === 0) return null

  const label = formatSectionEditorsLabel(editors)
  const tooltip = formatSectionEditorsTooltip(editors)

  return (
    <Tooltip title={`${tooltip} — click to view in document`} placement="bottom">
      <button
        type="button"
        data-full-chat-only="true"
        data-testid="section-editors-badge"
        aria-label={`${tooltip}. View in document`}
        onClick={() =>
          headingChat.setLayout('reveal-document', {
            focusMain: 'always',
            afterReveal: () => arriveAtHeading(headingId)
          })
        }
        className={twMerge(
          'bg-base-200 text-base-content/75 hover:bg-base-300 hover:text-base-content focus-visible:ring-primary rounded-field hidden h-7 max-w-44 items-center gap-1.5 px-2 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none @min-[780px]/chat:inline-flex',
          className
        )}>
        <span
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: editors[0].color }}
          aria-hidden
        />
        <Icons.pencilLine size={12} className="shrink-0 opacity-75" aria-hidden />
        <span className="truncate">{label}</span>
      </button>
    </Tooltip>
  )
}
