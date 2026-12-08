import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import { usePresentUsers } from '@hooks/usePresentUsers'
import { selectPresenceOthers } from '@services/workspacePresenceSync'
import { useAuthStore, useChatStore, useStore } from '@stores'
import { selectCallerUserId, selectCanComment } from '@utils/documentAccessPolicy'
import { useMemo } from 'react'

import { useOptionalChatroomContext } from '../../chatroomContextBase'

type PersonEntry = {
  id: string
  displayName: string
  username?: string | null
  avatar_url?: string | null
  avatar_updated_at?: string | number | null
  online: boolean
  isSelf: boolean
}

function resolveDisplayName(person: {
  display_name?: string | null
  full_name?: string | null
  username?: string | null
  email?: string | null
}): string {
  return (
    person.display_name?.trim() ||
    person.full_name?.trim() ||
    person.username?.trim() ||
    person.email?.trim() ||
    'Collaborator'
  )
}

function insertMentionIntoComposer(username: string): void {
  const editor = useChatStore.getState().chatRoom.editorInstance
  if (!editor || editor.isDestroyed) return
  editor.chain().focus().insertContent(`@${username} `).run()
}

const PersonRow = ({ person, canMention }: { person: PersonEntry; canMention: boolean }) => (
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
        onClick={() => insertMentionIntoComposer(person.username!)}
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
  canMention
}: {
  title: string
  people: readonly PersonEntry[]
  canMention: boolean
}) => {
  if (people.length === 0) return null
  return (
    <section className="space-y-1">
      <h3 className="text-base-content/50 text-[11px] font-semibold tracking-wide uppercase">
        {title} · {people.length}
      </h3>
      <ul className="divide-base-300/40 divide-y">
        {people.map((person) => (
          <PersonRow key={person.id} person={person} canMention={canMention} />
        ))}
      </ul>
    </section>
  )
}

export function useChannelPeopleGroups(channelId: string, headingId: string) {
  const profile = useAuthStore((state) => state.profile)
  const usersPresence = useStore((state) => state.usersPresence)
  const ownerProfile = useStore((state) => state.settings.metadata?.ownerProfile)
  const channelMembers = useChatStore((state) => state.channelMembers.get(channelId))
  const presentInChannel = usePresentUsers(headingId)

  return useMemo(() => {
    const seen = new Set<string>()
    const inChannel: PersonEntry[] = []
    const activeInDoc: PersonEntry[] = []
    const collaborators: PersonEntry[] = []

    if (profile?.id) {
      seen.add(profile.id)
      inChannel.push({
        id: profile.id,
        displayName: resolveDisplayName(profile),
        username: profile.username,
        avatar_url: profile.avatar_url,
        avatar_updated_at: profile.avatar_updated_at,
        online: true,
        isSelf: true
      })
    }

    for (const user of presentInChannel) {
      if (!user.id || seen.has(user.id)) continue
      seen.add(user.id)
      inChannel.push({
        id: user.id,
        displayName: resolveDisplayName(user),
        username: user.username,
        avatar_url: user.avatar_url,
        avatar_updated_at: user.avatar_updated_at,
        online: true,
        isSelf: false
      })
    }

    if (usersPresence) {
      for (const user of selectPresenceOthers(usersPresence.values(), profile?.id)) {
        if (!user.id || seen.has(user.id)) continue
        seen.add(user.id)
        activeInDoc.push({
          id: user.id,
          displayName: resolveDisplayName(user),
          username: user.username,
          avatar_url: user.avatar_url,
          avatar_updated_at: user.avatar_updated_at,
          online: true,
          isSelf: false
        })
      }
    }

    if (channelMembers) {
      for (const member of channelMembers.values()) {
        const id = member?.id ?? member?.member_id
        if (!id || seen.has(id)) continue
        seen.add(id)
        collaborators.push({
          id,
          displayName: resolveDisplayName(member),
          username: member.username,
          avatar_url: member.avatar_url,
          avatar_updated_at: member.avatar_updated_at,
          online: false,
          isSelf: false
        })
      }
    }

    if (ownerProfile?.id && !seen.has(ownerProfile.id)) {
      seen.add(ownerProfile.id)
      collaborators.push({
        id: ownerProfile.id,
        displayName: resolveDisplayName(ownerProfile),
        username: ownerProfile.username,
        avatar_url: ownerProfile.avatar_url,
        avatar_updated_at: ownerProfile.avatar_updated_at,
        online: false,
        isSelf: false
      })
    }

    return {
      inChannel,
      activeInDoc,
      collaborators,
      totalCount: inChannel.length + activeInDoc.length + collaborators.length
    }
  }, [channelMembers, ownerProfile, presentInChannel, profile, usersPresence])
}

export const PeopleDetailsTab = () => {
  const chatroomCtx = useOptionalChatroomContext()
  const storeChannelId = useChatStore((state) => state.chatRoom.channelId ?? '')
  const channelId = chatroomCtx?.channelId || storeChannelId
  const headingId = useChatStore((state) => state.chatRoom.headingId ?? '')
  const callerUserId = useAuthStore(selectCallerUserId)
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))

  const { inChannel, activeInDoc, collaborators, totalCount } = useChannelPeopleGroups(
    channelId,
    headingId
  )

  return (
    <div className="scrollbar-custom min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
      {totalCount === 0 ? (
        <p className="text-base-content/60 text-sm">No active participants yet.</p>
      ) : (
        <>
          <PeopleGroup title="In this channel" people={inChannel} canMention={canComment} />
          <PeopleGroup title="Active in document" people={activeInDoc} canMention={canComment} />
          <PeopleGroup title="All collaborators" people={collaborators} canMention={canComment} />
        </>
      )}
    </div>
  )
}
