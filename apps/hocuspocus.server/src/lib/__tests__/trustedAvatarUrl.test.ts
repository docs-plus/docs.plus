import { describe, expect, it } from 'bun:test'

import { buildEmailMessage } from '../email/delivery'
import { buildDigestDocuments, type DigestRawNotification } from '../email/digest'
import { buildPushPayload, MAX_PUSH_PAYLOAD_BYTES } from '../push/sender'
import { trustedAvatarUrl } from '../trustedAvatarUrl'

const PROD_SUPABASE = 'https://tglymsfloxmouzjuoycu.supabase.co'
const LOCAL_SUPABASE = 'http://localhost:54321'
const LOOPBACK_SUPABASE = 'http://127.0.0.1:54321'
const GOOGLE_AVATAR = 'https://lh3.googleusercontent.com/a/foo'
const STORAGE_AVATAR = `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`
const LOCAL_AVATAR = `${LOCAL_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`

describe('trustedAvatarUrl', () => {
  it('allows Google OAuth and configured Supabase user_avatars URLs', () => {
    expect(trustedAvatarUrl(GOOGLE_AVATAR, PROD_SUPABASE)).toBe(GOOGLE_AVATAR)
    expect(trustedAvatarUrl(STORAGE_AVATAR, PROD_SUPABASE)).toBe(STORAGE_AVATAR)
    expect(trustedAvatarUrl(LOCAL_AVATAR, LOCAL_SUPABASE)).toBe(LOCAL_AVATAR)
    expect(
      trustedAvatarUrl(
        `${LOOPBACK_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`,
        LOOPBACK_SUPABASE
      )
    ).toBe(`${LOOPBACK_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`)
  })

  it('rejects dev localhost origins when configured Supabase URL is production', () => {
    expect(trustedAvatarUrl(LOCAL_AVATAR, PROD_SUPABASE)).toBeNull()
    expect(
      trustedAvatarUrl(
        `${LOOPBACK_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`,
        PROD_SUPABASE
      )
    ).toBeNull()
    expect(
      trustedAvatarUrl(
        'http://remote.supabase.co/storage/v1/object/public/user_avatars/abc.png',
        'http://remote.supabase.co'
      )
    ).toBeNull()
  })

  it('rejects subdomain spoofs, userinfo, custom ports, HTTP downgrades, traversal, and smuggled schemes', () => {
    const blocked: unknown[] = [
      null,
      undefined,
      42,
      '',
      '   ',
      'https://lh3.googleusercontent.com.evil.test/x.png',
      'https://evil-lh3.googleusercontent.com/x.png',
      'https://lh3.googleusercontent.com@evil.test/x.png',
      'https://evil.test@lh3.googleusercontent.com/x.png',
      'https://@lh3.googleusercontent.com/x.png',
      'https://lh3.googleusercontent.com:8443/x.png',
      'http://lh3.googleusercontent.com/x.png',
      `${PROD_SUPABASE}/storage/v1/object/public/media/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/../media/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/%2e%2e/media/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/a%2f..%2fmedia/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/..%5cmedia%5cx.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/..\\media\\x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars//abc.png`,
      'javascript:alert(1)',
      'javascript://lh3.googleusercontent.com/x.png',
      'ftp://lh3.googleusercontent.com/x.png',
      'data:image/svg+xml,<svg/>',
      'data:text/plain,https://lh3.googleusercontent.com/x.png',
      'blob:https://lh3.googleusercontent.com/abc',
      'vbscript:msgbox(1)',
      'https://tracker.evil.test/pixel.png'
    ]

    for (const candidate of blocked) {
      expect(trustedAvatarUrl(candidate, PROD_SUPABASE)).toBeNull()
    }
  })
})

describe('Web Push and email server sinks filter untrusted avatar URLs', () => {
  it('strips untrusted sender_avatar from buildPushPayload while keeping trusted hosts', () => {
    const base = {
      user_id: 'u1',
      notification_id: 'n1',
      type: 'mention',
      sender_name: 'Ada',
      message_preview: 'hello',
      action_url: '/doc',
      channel_id: 'c1'
    }

    const trustedGoogle = JSON.parse(
      buildPushPayload(
        { ...base, sender_avatar: GOOGLE_AVATAR },
        MAX_PUSH_PAYLOAD_BYTES,
        PROD_SUPABASE
      )
    )
    expect(trustedGoogle.sender_avatar).toBe(GOOGLE_AVATAR)

    const trustedStorage = JSON.parse(
      buildPushPayload(
        { ...base, sender_avatar: STORAGE_AVATAR },
        MAX_PUSH_PAYLOAD_BYTES,
        PROD_SUPABASE
      )
    )
    expect(trustedStorage.sender_avatar).toBe(STORAGE_AVATAR)

    const untrusted = JSON.parse(
      buildPushPayload(
        { ...base, sender_avatar: 'https://tracker.evil.test/pixel.png' },
        MAX_PUSH_PAYLOAD_BYTES,
        PROD_SUPABASE
      )
    )
    expect(untrusted.sender_avatar).toBeUndefined()

    const localAgainstProd = JSON.parse(
      buildPushPayload(
        { ...base, sender_avatar: LOCAL_AVATAR },
        MAX_PUSH_PAYLOAD_BYTES,
        PROD_SUPABASE
      )
    )
    expect(localAgainstProd.sender_avatar).toBeUndefined()
  })

  it('strips untrusted sender_avatar_url in buildDigestDocuments and buildEmailMessage', () => {
    const visible = new Map([['Doc1', { title: 'Spec', slug: 'spec' }]])
    const rawNotice = (sender_avatar_url: string | null): DigestRawNotification => ({
      notification_type: 'mention',
      sender_name: 'Ada',
      sender_avatar_url,
      message_preview: 'hi',
      channel_id: 'ch-1',
      channel_name: 'General',
      workspace_id: 'Doc1',
      created_at: '2026-10-01T10:00:00Z'
    })

    const built = buildDigestDocuments(
      [
        rawNotice('https://tracker.evil.test/pixel.png'),
        rawNotice(GOOGLE_AVATAR),
        rawNotice(STORAGE_AVATAR)
      ],
      visible,
      'https://docs.plus',
      PROD_SUPABASE
    )
    const notices = built.documents[0]!.channels[0]!.notifications
    expect(notices[0]!.sender_avatar_url).toBeUndefined()
    expect(notices[1]!.sender_avatar_url).toBe(GOOGLE_AVATAR)
    expect(notices[2]!.sender_avatar_url).toBe(STORAGE_AVATAR)

    const notifMsg = buildEmailMessage(
      {
        type: 'notification',
        created_at: '2026-10-01T10:00:00Z',
        payload: {
          queue_id: 'q-1',
          to: 'reader@example.com',
          recipient_id: 'u-1',
          recipient_name: 'Reader',
          sender_name: 'Mallory',
          sender_avatar_url: 'https://tracker.evil.test/pixel.png',
          notification_type: 'mention',
          message_preview: 'Ping',
          action_url: 'https://docs.plus/spec?chatroom=ch-1'
        }
      },
      { from: 'noreply@docs.plus', appUrl: 'https://docs.plus', supabaseUrl: PROD_SUPABASE }
    )
    expect(notifMsg.html).not.toContain('tracker.evil.test')

    const trustedNotifMsg = buildEmailMessage(
      {
        type: 'notification',
        created_at: '2026-10-01T10:00:00Z',
        payload: {
          queue_id: 'q-2',
          to: 'reader@example.com',
          recipient_id: 'u-1',
          recipient_name: 'Reader',
          sender_name: 'Ada',
          sender_avatar_url: STORAGE_AVATAR,
          notification_type: 'mention',
          message_preview: 'Ping',
          action_url: 'https://docs.plus/spec?chatroom=ch-1'
        }
      },
      { from: 'noreply@docs.plus', appUrl: 'https://docs.plus', supabaseUrl: PROD_SUPABASE }
    )
    expect(trustedNotifMsg.html).toContain(`src="${STORAGE_AVATAR}"`)

    const digestMsg = buildEmailMessage(
      {
        type: 'digest',
        created_at: '2026-10-01T10:00:00Z',
        payload: {
          to: 'reader@example.com',
          recipient_id: 'u-1',
          recipient_name: 'Reader',
          frequency: 'daily',
          period_end: '2026-10-01T10:00:00Z',
          documents: [
            {
              name: 'Spec',
              slug: 'spec',
              url: 'https://docs.plus/spec',
              workspace_id: 'Doc1',
              channels: [
                {
                  name: 'general',
                  id: 'ch-1',
                  url: 'https://docs.plus/spec?chatroom=ch-1',
                  notifications: [
                    {
                      type: 'mention',
                      sender_name: 'Mallory',
                      sender_avatar_url: 'https://tracker.evil.test/pixel.png',
                      message_preview: 'Channel ping',
                      action_url: 'https://docs.plus/spec?chatroom=ch-1',
                      created_at: '2026-10-01T09:00:00Z'
                    }
                  ]
                }
              ],
              content_changes: {
                document_id: 'Doc1',
                since: '2026-09-30T10:00:00Z',
                fromLastLeft: true,
                sections: [
                  {
                    text: 'Overview',
                    url: 'https://docs.plus/spec?id=overview',
                    status: 'modified',
                    chats: [
                      {
                        type: 'reply',
                        sender_name: 'Mallory',
                        sender_avatar_url: 'https://lh3.googleusercontent.com.evil.test/x.png',
                        message_preview: 'Section ping',
                        action_url: 'https://docs.plus/spec?chatroom=ch-1',
                        created_at: '2026-10-01T09:30:00Z'
                      },
                      {
                        type: 'reply',
                        sender_name: 'Ada',
                        sender_avatar_url: GOOGLE_AVATAR,
                        message_preview: 'Trusted ping',
                        action_url: 'https://docs.plus/spec?chatroom=ch-1',
                        created_at: '2026-10-01T09:45:00Z'
                      }
                    ]
                  }
                ]
              }
            }
          ]
        }
      },
      { from: 'noreply@docs.plus', appUrl: 'https://docs.plus', supabaseUrl: PROD_SUPABASE }
    )
    expect(digestMsg.html).not.toContain('tracker.evil.test')
    expect(digestMsg.html).not.toContain('googleusercontent.com.evil.test')
    expect(digestMsg.html).toContain(`src="${GOOGLE_AVATAR}"`)
  })
})
