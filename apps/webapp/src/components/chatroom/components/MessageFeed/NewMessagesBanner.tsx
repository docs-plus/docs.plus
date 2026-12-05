import Button from '@components/ui/Button'
import { useAuthStore } from '@stores'
import { formatCappedCount } from '@utils/formatCappedCount'
import { format, parseISO } from 'date-fns'

export type NewMessagesBannerProps = {
  count: number
  sinceIso?: string | null
  onMarkAsRead: () => void
}

function formatBannerLabel(count: number, sinceIso: string | null | undefined) {
  const countLabel = `${formatCappedCount(count)} new message${count === 1 ? '' : 's'}`

  if (!sinceIso) return countLabel

  try {
    return `${countLabel} since ${format(parseISO(sinceIso), 'h:mm a')}`
  } catch {
    return countLabel
  }
}

export const NewMessagesBanner = ({ count, sinceIso, onMarkAsRead }: NewMessagesBannerProps) => {
  const isAuthed = !!useAuthStore((state) => state.profile?.id)
  if (!isAuthed || count <= 0) return null

  return (
    <div
      className="border-base-300 bg-primary text-primary-content relative z-30 shrink-0 border-b px-3 py-2 text-sm motion-safe:animate-[doc-region-in_200ms_ease-out_both]"
      role="status"
      aria-live="polite">
      <div className="flex w-full items-center justify-between gap-3 group-data-[chat-layout=full]/chat:mx-auto group-data-[chat-layout=full]/chat:max-w-[52rem]">
        <span className="min-w-0 truncate font-medium">{formatBannerLabel(count, sinceIso)}</span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="text-primary-content hover:bg-primary-content/15 shrink-0 max-md:min-h-11 max-md:px-3"
          onClick={onMarkAsRead}>
          Jump to latest
        </Button>
      </div>
    </div>
  )
}
