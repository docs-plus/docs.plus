import type { Profile } from '@types'

import { projectChannelPeopleGroups } from './projectChannelPeopleGroups'

const makePresence = (overrides: Partial<Profile> & { id: string }): Profile =>
  ({
    status: 'ONLINE',
    ...overrides
  }) as Profile

describe('projectChannelPeopleGroups', () => {
  it('deduplicates across buckets in priority order: self -> channel -> doc -> members -> owner', () => {
    const result = projectChannelPeopleGroups({
      profile: { id: 'u-self', display_name: 'Self User', username: 'self' },
      presentInChannel: [
        { id: 'u-self', display_name: 'Self Duplicate' },
        { id: 'u-chan', full_name: 'Channel Peer', username: 'chan' }
      ],
      usersPresence: [
        makePresence({ id: 'u-self', display_name: 'Self Presence' }),
        makePresence({ id: 'u-chan', display_name: 'Channel Peer Presence' }),
        makePresence({ id: 'u-doc', username: 'docpeer' }),
        makePresence({ id: 'u-offline', display_name: 'Offline Peer', status: 'OFFLINE' })
      ],
      channelMembers: [
        { id: 'u-chan', display_name: 'Channel Member Dup' },
        { id: 'u-doc', display_name: 'Doc Member Dup' },
        { id: 'u-offline', display_name: 'Offline Member' },
        { member_id: 'u-member-alias', email: 'alias@example.com' }
      ],
      ownerProfile: { id: 'u-owner', full_name: 'Doc Owner' }
    })

    expect(result.inChannel.map((p) => [p.id, p.isSelf, p.online])).toEqual([
      ['u-self', true, true],
      ['u-chan', false, true]
    ])
    expect(result.activeInDoc.map((p) => [p.id, p.online])).toEqual([['u-doc', true]])
    expect(result.collaborators.map((p) => [p.id, p.displayName, p.online])).toEqual([
      ['u-offline', 'Offline Member', false],
      ['u-member-alias', 'alias@example.com', false],
      ['u-owner', 'Doc Owner', false]
    ])
    expect(result.totalCount).toBe(6)
  })

  it('omits ownerProfile from collaborators when the owner is already present', () => {
    const result = projectChannelPeopleGroups({
      profile: { id: 'u-owner', display_name: 'Owner Self' },
      presentInChannel: [],
      usersPresence: [],
      channelMembers: [],
      ownerProfile: { id: 'u-owner', full_name: 'Owner Profile' }
    })

    expect(result.inChannel).toHaveLength(1)
    expect(result.collaborators).toHaveLength(0)
    expect(result.totalCount).toBe(1)
  })

  it('falls back through trimmed display_name, full_name, username, email, and Collaborator', () => {
    const result = projectChannelPeopleGroups({
      profile: null,
      presentInChannel: [
        { id: 'u-1', display_name: '   ', full_name: '  Ada Lovelace  ', username: 'ada' },
        { id: 'u-2', display_name: '', full_name: '  ', username: '  grace  ' },
        { id: 'u-3', email: '  linus@example.com  ' },
        { id: 'u-4', display_name: ' ', email: '  ' }
      ],
      usersPresence: null,
      channelMembers: null,
      ownerProfile: null
    })

    expect(result.inChannel.map((p) => [p.id, p.displayName])).toEqual([
      ['u-1', 'Ada Lovelace'],
      ['u-2', 'grace'],
      ['u-3', 'linus@example.com'],
      ['u-4', 'Collaborator']
    ])
  })

  it('returns empty groups when all sources are absent', () => {
    const result = projectChannelPeopleGroups({
      profile: null,
      presentInChannel: null,
      usersPresence: null,
      channelMembers: null,
      ownerProfile: null
    })

    expect(result).toEqual({
      inChannel: [],
      activeInDoc: [],
      collaborators: [],
      totalCount: 0
    })
  })
})
