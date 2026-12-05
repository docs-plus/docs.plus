import {
  SectionPreviewBody,
  SectionPreviewHeading,
  SectionPreviewMediaWell
} from '@components/toc/components/SectionPreviewParts'
import { buildSectionPreview, type SectionPreview } from '@components/toc/utils/sectionPreviewClone'
import Button from '@components/ui/Button'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger,
  usePopoverState
} from '@components/ui/Popover'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { twMerge } from '@utils/twMerge'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { useSectionEditors } from '../../../hooks/useSectionEditors'
import { formatSectionEditorsTooltip } from '../../../utils/resolveSectionEditors'
import { chatToolbarIconButtonClassName } from './ShareButton'

type Props = {
  className?: string
}

function PeekSectionPopoverBody({ headingId, label }: { headingId: string; label: string }) {
  const { close } = usePopoverState()
  const initialHeadingIdRef = useRef(headingId)
  const [preview, setPreview] = useState<SectionPreview | null>(null)
  const editors = useSectionEditors(headingId, true)

  useEffect(() => {
    if (initialHeadingIdRef.current !== headingId) {
      close()
    }
  }, [close, headingId])

  useLayoutEffect(() => {
    setPreview(buildSectionPreview(headingId))
  }, [headingId])

  const handleViewInDoc = () => {
    close()
    headingChat.setLayout('reveal-document', {
      focusMain: 'always',
      afterReveal: () => arriveAtHeading(headingId)
    })
  }

  return (
    <div className="flex flex-col" data-testid="peek-section-popover">
      <div className="flex flex-col gap-1.5 p-3">
        <SectionPreviewHeading node={preview?.heading ?? null} fallback={label} />
        {preview?.body ? (
          <SectionPreviewBody node={preview.body} className="text-base-content/75 line-clamp-6" />
        ) : !preview?.media ? (
          <p className="text-base-content/60 text-xs">No content in this section yet.</p>
        ) : null}
      </div>

      {preview?.media && (
        <SectionPreviewMediaWell media={preview.media} imageHeightClassName="h-28" />
      )}

      <div className="border-base-300 bg-base-200/40 flex items-center justify-between gap-2 border-t px-3 py-2">
        <span className="text-base-content/70 flex min-w-0 items-center gap-1.5 text-xs">
          {editors.length > 0 ? (
            <>
              <span
                className="size-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: editors[0].color }}
                aria-hidden
              />
              <span className="truncate">{formatSectionEditorsTooltip(editors)}</span>
            </>
          ) : (
            <span className="truncate">Section preview</span>
          )}
        </span>
        <button
          type="button"
          onClick={handleViewInDoc}
          className="btn btn-ghost btn-xs text-primary hover:bg-primary/10 shrink-0 gap-1 font-medium">
          <span>View in doc</span>
          <Icons.fileOpen size={12} aria-hidden />
        </button>
      </div>
    </div>
  )
}

/**
 * On-demand section preview trigger inside `ChatroomToolbar` for Full Chat Mode.
 * Clones the current heading section lazily on open (zero RPC, zero live embeds)
 * and pairs it with a direct "View in doc" bridge.
 */
export const PeekSectionButton = ({ className }: Props) => {
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const headingLabel = useChatStore((state) => {
    const path = state.chatRoom.headingPath
    return path.length > 0 ? (path[path.length - 1]?.text ?? '') : ''
  })
  const workspaceId = useStore(selectDocumentId)

  if (effectiveLayout !== 'full' || !headingId || headingId === workspaceId || !headingLabel) {
    return null
  }

  return (
    <Popover placement="bottom-end">
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          shape="square"
          size="sm"
          tooltip="Peek section"
          aria-label="Peek section"
          data-full-chat-only="true"
          data-testid="chat-peek-section-btn"
          className={twMerge(chatToolbarIconButtonClassName, '[&_svg]:stroke-[1.75]', className)}>
          <Icons.fileText size={16} aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={`Section preview: ${headingLabel}`}
        className={twMerge(
          popoverPanelClassName,
          'w-96 max-w-[min(24rem,calc(100vw-2rem))] overflow-hidden p-0'
        )}>
        <PeekSectionPopoverBody headingId={headingId} label={headingLabel} />
      </PopoverContent>
    </Popover>
  )
}
