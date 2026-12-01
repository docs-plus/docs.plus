import { describe, expect, it } from 'bun:test'

import {
  buildChannelHealthSnapshot,
  checkDiscordChannelPermissions,
  computeEffectiveChannelPermissions,
  findMissingChannelPermissions
} from '../discord/permissions.ts'

const ADMIN = 1n << 3n
const VIEW = 1n << 10n
const SEND = 1n << 11n
const EMBED = 1n << 14n
const HISTORY = 1n << 16n
const ALL_FOUR = VIEW | SEND | EMBED | HISTORY

describe('Discord channel permission evaluation', () => {
  const guildId = '1325766756584914974'
  const botId = '1574691674192351354'
  const botRoleId = '1574694781253193751'
  const baseRoles = [
    { id: guildId, permissions: ALL_FOUR.toString() },
    { id: botRoleId, permissions: ALL_FOUR.toString() }
  ]

  it('detects missing SEND_MESSAGES and EMBED_LINKS when @everyone channel overwrite denies them', () => {
    const bits = computeEffectiveChannelPermissions({
      guildId,
      userId: botId,
      memberRoleIds: [botRoleId],
      guildRoles: baseRoles,
      overwrites: [
        {
          id: guildId,
          type: 0,
          allow: (VIEW | HISTORY).toString(),
          deny: (SEND | EMBED).toString()
        }
      ]
    })

    expect(findMissingChannelPermissions(bits)).toEqual(['SEND_MESSAGES', 'EMBED_LINKS'])
  })

  it('restores access when the bot role has a channel-level allow overwrite and checks ow.type', () => {
    const bits = computeEffectiveChannelPermissions({
      guildId,
      userId: botId,
      memberRoleIds: [botRoleId],
      guildRoles: baseRoles,
      overwrites: [
        {
          id: guildId,
          type: 0,
          allow: (VIEW | HISTORY).toString(),
          deny: (SEND | EMBED).toString()
        },
        {
          id: botRoleId,
          type: 0,
          allow: ALL_FOUR.toString(),
          deny: '0'
        },
        // Wrong overwrite type (role type for user ID) must be ignored.
        {
          id: botId,
          type: 0,
          allow: '0',
          deny: SEND.toString()
        }
      ]
    })

    expect(findMissingChannelPermissions(bits)).toEqual([])
  })

  it('lets ADMINISTRATOR bypass channel denies and treats missing VIEW_CHANNEL as no access', () => {
    const adminBits = computeEffectiveChannelPermissions({
      guildId,
      userId: botId,
      memberRoleIds: [botRoleId],
      guildRoles: [
        { id: guildId, permissions: '0' },
        { id: botRoleId, permissions: ADMIN.toString() }
      ],
      overwrites: [{ id: guildId, type: 0, allow: '0', deny: ALL_FOUR.toString() }]
    })
    expect(findMissingChannelPermissions(adminBits)).toEqual([])

    const hiddenBits = computeEffectiveChannelPermissions({
      guildId,
      userId: botId,
      memberRoleIds: [botRoleId],
      guildRoles: baseRoles,
      overwrites: [{ id: guildId, type: 0, allow: '0', deny: VIEW.toString() }]
    })
    expect(findMissingChannelPermissions(hiddenBits)).toEqual([
      'VIEW_CHANNEL',
      'SEND_MESSAGES',
      'EMBED_LINKS',
      'READ_MESSAGE_HISTORY'
    ])
  })

  it('classifies ok, denied (overwrite, 403, unsupported type), and transient error while deduplicating channel IDs', async () => {
    const origFetch = globalThis.fetch
    let githubFetches = 0

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/users/@me')) {
        return Response.json({ id: botId, username: 'docs.plus GitHub' })
      }
      if (url.endsWith('/channels/100000000000000001')) {
        githubFetches += 1
        return Response.json({
          id: '100000000000000001',
          name: 'github',
          type: 0,
          guild_id: guildId,
          permission_overwrites: []
        })
      }
      if (url.endsWith('/channels/100000000000000003')) {
        return Response.json({
          id: '100000000000000003',
          name: 'releases',
          type: 5,
          guild_id: guildId,
          permission_overwrites: [
            {
              id: guildId,
              type: 0,
              allow: (VIEW | HISTORY).toString(),
              deny: (SEND | EMBED).toString()
            }
          ]
        })
      }
      if (url.endsWith('/channels/100000000000000004')) {
        return Response.json({
          id: '100000000000000004',
          name: 'forum',
          type: 15,
          guild_id: guildId,
          permission_overwrites: []
        })
      }
      if (url.endsWith('/channels/100000000000000005')) {
        return new Response('upstream outage', { status: 503 })
      }
      if (url.endsWith(`/guilds/${guildId}/members/${botId}`)) {
        return Response.json({ roles: [botRoleId] })
      }
      if (url.endsWith(`/guilds/${guildId}/roles`)) {
        return Response.json(baseRoles)
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    try {
      const results = await checkDiscordChannelPermissions(
        'bot-token',
        {
          github: '100000000000000001',
          triage: '100000000000000001',
          releases: '100000000000000003'
        },
        { maxAttempts: 1, backoffBaseMs: 0 }
      )
      expect(githubFetches).toBe(1)
      expect(results.length).toBe(2)

      const snapshot = buildChannelHealthSnapshot(results, '2026-12-01T00:00:00Z')
      expect(snapshot.ok).toBe(false)
      expect(snapshot.hasDenied).toBe(true)
      expect(snapshot.hasTransientError).toBe(false)

      const mixed = await checkDiscordChannelPermissions(
        'bot-token',
        {
          github: '100000000000000001',
          triage: '100000000000000004',
          releases: '100000000000000005'
        },
        { maxAttempts: 1, backoffBaseMs: 0 }
      )
      const byKey = Object.fromEntries(mixed.map((r) => [r.channelKey, r]))
      expect(byKey.github.status).toBe('ok')
      expect(byKey.triage.status).toBe('denied')
      expect(byKey.triage.error).toContain('Unsupported channel type 15')
      expect(byKey.releases.status).toBe('error')
      expect(byKey.releases.error).toContain('HTTP 503')
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
