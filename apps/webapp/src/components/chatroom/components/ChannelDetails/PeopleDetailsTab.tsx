import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import { composerEditorRegistry } from '@components/chatroom/services/composerEditorRegistry'
import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import { usePresentUsers } from '@hooks/usePresentUsers'
import { DOCKED_WINDOW_ID, useAuthStore, useChatStore, useStore } from '@stores'
import { selectCallerUserId, selectCanComment } from '@utils/documentAccessPolicy'
import { useMemo } from 'react'

import {
  type ChannelPeopleGroups,
  type PersonEntry,
  projectChannelPeopleGroups
} from './utils/projectChannelPeopleGroups'

function insertMentionIntoComposer(windowId: string, id: string, username: string): void {
  const editor = composerEditorRegistry.get(windowId)
  if (!editor || editor.isDestroyed) return

  const { $from } = editor.state.selection
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC', '\uFFFC')
  const needsLeadingSpace = textBefore.length > 0 && !/\s$/.test(textBefore)

  editor
    .chain()
    .focus()
    .insertContent([
      ...(needsLeadingSpace ? [{ type: 'text', text: ' ' }] : []),
      { type: 'mention', attrs: { id, label: username } },
      { type: 'text', text: ' ' }
    ])
    .run()
}

const PersonRow = ({
  person,
  canMention,
  windowId
}: {
  person: PersonEntry
  canMention: boolean
  windowId: string
}) => (
  <li className="flex items-center gap-2.5 py-1.5">
    <Avatar
      face={{
        id: person.id,
        full_name: person.displayName,
        username: person.username ?? undefined,
        avatar_url: person.avatar_url ?? undefined,
        avatar_updated_at: person.avatar_updated_at ?? undefined
      }}
      size="sm"
      presence={person.online ? 'online' : undefined}
    />
    <div className="min-w-0 flex-1">
      <div className="text-base-content truncate text-sm font-medium">
        {person.displayName}
        {person.isSelf && (
          <span className="text-base-content/50 ml-1 text-xs font-normal">(you)</span>
        )}
      </div>
      {person.username && (
        <div className="text-base-content/50 truncate text-xs">@{person.username}</div>
      )}
    </div>
    {canMention && !person.isSelf && person.username && (
      <Button
        variant="ghost"
        size="xs"
        onClick={() => insertMentionIntoComposer(windowId, person.id, person.username!)}
        aria-label={`Mention ${person.displayName}`}
        className="text-base-content/70 hover:text-base-content hover:bg-base-300/70 rounded-field shrink-0 px-2 text-xs font-medium">
        @Mention
      </Button>
    )}
  </li>
)

const PeopleGroup = ({
  title,
  people,
  canMention,
  windowId
}: {
  title: string
  people: readonly PersonEntry[]
  canMention: boolean
  windowId: string
}) => {
  if (people.length === 0) return null
  return (
    <section className="space-y-1">
      <h3 className="text-base-content/50 text-[11px] font-semibold tracking-wide uppercase">
        {title} · {people.length}
      </h3>
      <ul className="divide-base-300/40 divide-y">
        {people.map((person) => (
          <PersonRow key={person.id} person={person} canMention={canMention} windowId={windowId} />
        ))}
      </ul>
    </section>
  )
}

export function useChannelPeopleGroups(channelId: string, headingId: string): ChannelPeopleGroups {
  const profile = useAuthStore((state) => state.profile)
  const usersPresence = useStore((state) => state.usersPresence)
  const ownerProfile = useStore((state) => state.settings.metadata?.ownerProfile)
  const channelMembers = useChatStore((state) => state.channelMembers.get(channelId))
  const presentInChannel = usePresentUsers(headingId)

  return useMemo(
    () =>
      projectChannelPeopleGroups({
        profile,
        presentInChannel,
        usersPresence: usersPresence?.values(),
        channelMembers: channelMembers?.values(),
        ownerProfile
      }),
    [channelMembers, ownerProfile, presentInChannel, profile, usersPresence]
  )
}

export const PeopleDetailsTab = ({ groups }: { groups: ChannelPeopleGroups }) => {
  const chatroomCtx = useOptionalChatroomContext()
  const windowId = chatroomCtx?.windowId ?? DOCKED_WINDOW_ID
  const callerUserId = useAuthStore(selectCallerUserId)
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))
  const { inChannel, activeInDoc, collaborators, totalCount } = groups

  return (
    <div className="scrollbar-custom min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
      {totalCount === 0 ? (
        <p className="text-base-content/60 text-sm">No active participants yet.</p>
      ) : (
        <>
          <PeopleGroup
            title="In this channel"
            people={inChannel}
            canMention={canComment}
            windowId={windowId}
          />
          <PeopleGroup
            title="Active in document"
            people={activeInDoc}
            canMention={canComment}
            windowId={windowId}
          />
          <PeopleGroup
            title="All collaborators"
            people={collaborators}
            canMention={canComment}
            windowId={windowId}
          />
        </>
      )}
    </div>
  )
}
