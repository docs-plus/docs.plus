import { Icons } from '@icons'

import { useOptionalChatroomContext } from '../../chatroomContextBase'
import type { MessageRow } from '../../types/chat-items'
import { parseMessageMedias } from '../../utils/messageMediaPaths'

type MediaEntry = {
  key: string
  messageId: string
  name: string
  type: string
  author: string
}

type LinkEntry = {
  key: string
  messageId: string
  href: string
  host: string
  author: string
}

const URL_REGEX = /https?:\/\/[^\s<>()"']+/gi

function extractSafeUrls(content: string | null | undefined): string[] {
  if (!content) return []
  const matches = content.match(URL_REGEX)
  if (!matches) return []
  const urls: string[] = []
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?)]+$/, '')
    try {
      const parsed = new URL(cleaned)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        urls.push(parsed.href)
      }
    } catch {
      // Ignore malformed URLs in message text.
    }
  }
  return urls
}

function authorLabel(msg: MessageRow): string {
  return msg.user_details?.fullname?.trim() || msg.user_details?.username?.trim() || 'Member'
}

export type ChannelMediaSummary = {
  files: readonly MediaEntry[]
  links: readonly LinkEntry[]
  totalCount: number
}

export function useChannelMediaSummary(): ChannelMediaSummary {
  const chatroomCtx = useOptionalChatroomContext()
  const listRef = chatroomCtx?.listRef
  const items = listRef?.current?.data.get() ?? []
  const files: MediaEntry[] = []
  const links: LinkEntry[] = []
  const seenLinks = new Set<string>()

  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    if (!item || item.kind !== 'message') continue
    const msg = item.row
    const author = authorLabel(msg)

    const medias = parseMessageMedias(msg.medias)
    medias.forEach((media, idx) => {
      files.push({
        key: `${msg.id}:media:${idx}`,
        messageId: msg.id,
        name: media.name || media.type || 'Attachment',
        type: media.type || 'file',
        author
      })
    })

    for (const href of extractSafeUrls(msg.content)) {
      const dedupeKey = `${msg.id}:${href}`
      if (seenLinks.has(dedupeKey)) continue
      seenLinks.add(dedupeKey)
      try {
        const parsed = new URL(href)
        links.push({
          key: dedupeKey,
          messageId: msg.id,
          href,
          host: parsed.hostname.replace(/^www\./, ''),
          author
        })
      } catch {
        // Already validated above.
      }
    }
  }

  return { files, links, totalCount: files.length + links.length }
}

export const MediaDetailsTab = ({
  summary,
  onJump
}: {
  summary: ChannelMediaSummary
  onJump?: () => void
}) => {
  const chatroomCtx = useOptionalChatroomContext()
  const { files, links, totalCount } = summary

  const handleJump = (messageId: string) => {
    if (chatroomCtx) void chatroomCtx.scrollToMessage(messageId)
    onJump?.()
  }

  return (
    <div className="scrollbar-custom min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
      {totalCount === 0 ? (
        <p className="text-base-content/60 text-sm">
          Files, images, and links shared in this channel will appear here.
        </p>
      ) : (
        <>
          <section className="space-y-1.5">
            <h3 className="text-base-content/50 text-[11px] font-semibold tracking-wide uppercase">
              Files &amp; images {files.length > 0 ? `· ${files.length}` : ''}
            </h3>
            {files.length === 0 ? (
              <p className="text-base-content/50 text-xs">No files shared yet.</p>
            ) : (
              <ul className="divide-base-300/40 divide-y">
                {files.map((file) => {
                  const Icon =
                    file.type === 'image'
                      ? Icons.image
                      : file.type === 'video'
                        ? Icons.video
                        : file.type === 'audio'
                          ? Icons.mic
                          : Icons.fileText
                  return (
                    <li key={file.key}>
                      <button
                        type="button"
                        onClick={() => handleJump(file.messageId)}
                        className="hover:bg-base-300/50 focus-visible:ring-primary rounded-field flex w-full items-center gap-2.5 px-1.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none">
                        <Icon size={15} aria-hidden className="text-base-content/60 shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="text-base-content block truncate text-sm font-medium">
                            {file.name}
                          </span>
                          <span className="text-base-content/50 block truncate text-xs">
                            {file.author}
                          </span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className="space-y-1.5">
            <h3 className="text-base-content/50 text-[11px] font-semibold tracking-wide uppercase">
              Shared links {links.length > 0 ? `· ${links.length}` : ''}
            </h3>
            {links.length === 0 ? (
              <p className="text-base-content/50 text-xs">No links shared yet.</p>
            ) : (
              <ul className="divide-base-300/40 divide-y">
                {links.map((link) => (
                  <li key={link.key}>
                    <button
                      type="button"
                      onClick={() => handleJump(link.messageId)}
                      className="hover:bg-base-300/50 focus-visible:ring-primary rounded-field flex w-full items-center gap-2.5 px-1.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none">
                      <Icons.link size={15} aria-hidden className="text-base-content/60 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="text-base-content block truncate text-sm font-medium">
                          {link.host}
                        </span>
                        <span className="text-base-content/50 block truncate text-xs">
                          {link.href}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  )
}
