import { selectPresenceOthers } from '@services/workspacePresenceSync'
import type { Profile } from '@types'
import { type FaceSource, resolveDisplayName } from '@utils/avatarFace'

export type PersonEntry = {
  id: string
  displayName: string
  username?: string | null
  avatar_url?: string | null
  avatar_updated_at?: string | number | null
  online: boolean
  isSelf: boolean
}

export type ChannelPeopleGroups = {
  inChannel: readonly PersonEntry[]
  activeInDoc: readonly PersonEntry[]
  collaborators: readonly PersonEntry[]
  totalCount: number
}

export type ChannelPeopleProjectionInput = {
  profile: FaceSource | null | undefined
  presentInChannel: Iterable<FaceSource> | null | undefined
  usersPresence: Iterable<Profile> | null | undefined
  channelMembers: Iterable<FaceSource | null | undefined> | null | undefined
  ownerProfile: FaceSource | null | undefined
}

function resolvePersonLabel(source: FaceSource): string {
  return resolveDisplayName(source) || source.email?.trim() || 'Collaborator'
}

function toPersonEntry(
  source: FaceSource,
  id: string,
  options: { online: boolean; isSelf: boolean }
): PersonEntry {
  return {
    id,
    displayName: resolvePersonLabel(source),
    username: source.username,
    avatar_url: source.avatar_url ?? source.avatarUrl,
    avatar_updated_at: source.avatar_updated_at ?? source.avatarUpdatedAt,
    online: options.online,
    isSelf: options.isSelf
  }
}

/** Partition channel participants by live priority (self -> channel -> doc -> collaborators -> owner). */
export function projectChannelPeopleGroups({
  profile,
  presentInChannel,
  usersPresence,
  channelMembers,
  ownerProfile
}: ChannelPeopleProjectionInput): ChannelPeopleGroups {
  const seen = new Set<string>()
  const inChannel: PersonEntry[] = []
  const activeInDoc: PersonEntry[] = []
  const collaborators: PersonEntry[] = []

  if (profile?.id) {
    seen.add(profile.id)
    inChannel.push(toPersonEntry(profile, profile.id, { online: true, isSelf: true }))
  }

  if (presentInChannel) {
    for (const user of presentInChannel) {
      if (!user.id || seen.has(user.id)) continue
      seen.add(user.id)
      inChannel.push(toPersonEntry(user, user.id, { online: true, isSelf: false }))
    }
  }

  if (usersPresence) {
    for (const user of selectPresenceOthers(usersPresence, profile?.id)) {
      if (!user.id || seen.has(user.id)) continue
      seen.add(user.id)
      activeInDoc.push(toPersonEntry(user, user.id, { online: true, isSelf: false }))
    }
  }

  if (channelMembers) {
    for (const member of channelMembers) {
      const id = member?.id ?? member?.member_id
      if (!member || !id || seen.has(id)) continue
      seen.add(id)
      collaborators.push(toPersonEntry(member, id, { online: false, isSelf: false }))
    }
  }

  if (ownerProfile?.id && !seen.has(ownerProfile.id)) {
    seen.add(ownerProfile.id)
    collaborators.push(
      toPersonEntry(ownerProfile, ownerProfile.id, { online: false, isSelf: false })
    )
  }

  return {
    inChannel,
    activeInDoc,
    collaborators,
    totalCount: inChannel.length + activeInDoc.length + collaborators.length
  }
}
