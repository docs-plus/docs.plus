import { BookmarkPanelSkeleton } from '@components/bookmarkPanel/components/BookmarkPanelSkeleton'
import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import { indicatorDotClassName } from '@components/TipTap/toolbar/indicatorDot'
import Button from '@components/ui/Button'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import {
  selectInProgressBookmarkCount,
  selectIsSignedIn,
  useAuthStore,
  useChatStore,
  withInProgressBookmarks
} from '@stores'
import { twMerge } from '@utils/twMerge'
import dynamic from 'next/dynamic'

import { chatToolbarIconButtonClassName } from './ShareButton'

const BookmarkPanel = dynamic(
  () => import('@components/bookmarkPanel').then((m) => m.BookmarkPanel),
  { loading: (p) => <ChunkLoadFallback {...p} skeleton={<BookmarkPanelSkeleton />} /> }
)

type Props = {
  className?: string
}

/**
 * Signed-in Bookmarks trigger inside `ChatroomToolbar` when Full Chat Mode hides
 * `EditorToolbar`. Returns `null` in Dock modes and for signed-out readers.
 */
export const BookmarksButton = ({ className }: Props) => {
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const inProgressBookmarks = useChatStore(selectInProgressBookmarkCount)

  if (effectiveLayout !== 'full' || !isSignedIn) return null

  return (
    <Popover placement="bottom-end">
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          shape="square"
          size="sm"
          tooltip="Bookmarks"
          aria-label={withInProgressBookmarks('Bookmarks', inProgressBookmarks)}
          data-full-chat-only="true"
          className={twMerge(
            chatToolbarIconButtonClassName,
            'relative [&_svg]:stroke-[1.75]',
            className
          )}>
          <Icons.bookmark size={16} aria-hidden />
          {inProgressBookmarks > 0 && (
            <span
              data-testid="chat-bookmarks-in-progress-indicator"
              className={indicatorDotClassName('ring-base-200')}
              aria-hidden
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className={popoverPanelClassName}>
        <BookmarkPanel />
      </PopoverContent>
    </Popover>
  )
}
