/**
 * Hardcoded sample fixtures for `GET /api/email/preview/:type` visual testing.
 */

import { buildDigestEmail, renderNotificationEmail } from '@docs.plus/email-templates'

import type { DigestDocument } from '../types/email.types'

export interface EmailPreviewOptions {
  supabaseUrl?: string
  recipientAvatarUrl?: string
  senderAvatars?: Record<string, string>
}

/**
 * Typed as `DigestDocument` so the one surface built for eyeballing the mail
 * cannot drift from the payload it stands for.
 */
function digestPreviewDocuments(
  appUrl: string,
  senderAvatars?: Record<string, string>
): DigestDocument[] {
  const apiSince = new Date(Date.now() - 7200000).toISOString()
  const roadmapSince = new Date(Date.now() - 14400000).toISOString()
  const avatarOf = (name: string) =>
    senderAvatars?.[name] ? { sender_avatar_url: senderAvatars[name] } : {}
  return [
    {
      name: 'API Documentation',
      slug: 'api-documentation',
      url: `${appUrl}/api-documentation`,
      workspace_id: 'Zrl8S6a5609d4ViFEf5',
      reviewChangesUrl: `${appUrl}/api-documentation#history?compare=since&since=${encodeURIComponent(apiSince)}`,
      notificationsUrl: `${appUrl}/api-documentation#notifications`,
      channels: [
        {
          name: 'general',
          id: 'ch-001',
          url: `${appUrl}/api-documentation?chatroom=ch-001`,
          notifications: [
            {
              type: 'mention',
              sender_name: 'John Doe',
              ...avatarOf('John Doe'),
              message_preview: 'Hey @Jane, can you review the auth section?',
              action_url: `${appUrl}/api-documentation?chatroom=ch-001`,
              created_at: new Date(Date.now() - 3600000).toISOString()
            },
            {
              type: 'reply',
              sender_name: 'Alice Chen',
              ...avatarOf('Alice Chen'),
              message_preview: "I've added the rate limiting docs as discussed.",
              action_url: `${appUrl}/api-documentation?chatroom=ch-001`,
              created_at: new Date(Date.now() - 7200000).toISOString()
            }
          ]
        }
      ],
      content_changes: {
        document_id: 'Zrl8S6a5609d4ViFEf5',
        since: apiSince,
        fromLastLeft: true,
        contributorCount: 3,
        sections: [
          {
            text: 'Rate limiting',
            url: `${appUrl}/api-documentation?id=rate-limiting`,
            status: 'modified',
            tocId: 'rate-limiting',
            runs: [
              { kind: 'same', text: 'Requests over the cap ' },
              { kind: 'removed', text: 'fail' },
              { kind: 'added', text: 'wait' },
              {
                kind: 'same',
                text: '. Later retries use the same key until a slot opens.'
              },
              { kind: 'gap', text: '' },
              { kind: 'same', text: 'Burst allowance raised from ' },
              { kind: 'removed', text: '60' },
              { kind: 'added', text: '120' },
              { kind: 'same', text: ' requests per minute.' }
            ],
            chats: [
              {
                type: 'message',
                sender_name: 'Lena',
                ...avatarOf('Lena'),
                message_preview: 'The cap should wait, not fail.',
                action_url: `${appUrl}/api-documentation?chatroom=rate-limiting`,
                created_at: new Date(Date.now() - 5400000).toISOString()
              }
            ]
          },
          {
            text: 'Access tokens',
            previousText: 'API keys',
            url: `${appUrl}/api-documentation?id=access-tokens`,
            status: 'modified',
            tocId: 'access-tokens',
            runs: [
              { kind: 'same', text: 'Rotate bearer tokens every ' },
              { kind: 'removed', text: '90' },
              { kind: 'added', text: '30' },
              { kind: 'same', text: ' days.' }
            ]
          },
          {
            text: 'Error codes',
            url: `${appUrl}/api-documentation?id=error-codes`,
            status: 'modified',
            tocId: 'error-codes'
          },
          {
            text: 'Webhooks',
            url: `${appUrl}/api-documentation?id=webhooks`,
            status: 'added',
            tocId: 'webhooks',
            magnitude: { wordsAdded: 42, wordsRemoved: 0 },
            runs: [
              {
                kind: 'added',
                text: 'We send a signed POST request to your endpoint for each event. Retries use exponential backoff up to six attempts before moving failed deliveries to the dead-letter queue…'
              }
            ]
          },
          {
            text: 'Legacy tokens',
            url: `${appUrl}/api-documentation`,
            status: 'removed',
            magnitude: { wordsAdded: 0, wordsRemoved: 20 },
            runs: [
              {
                kind: 'removed',
                text: 'Legacy static tokens stop working on 1 March. Switch every integration to short-lived scoped tokens before the cutoff.'
              }
            ]
          },
          {
            text: 'Pagination',
            url: `${appUrl}/api-documentation?id=pagination`,
            status: 'moved',
            tocId: 'pagination'
          },
          {
            text: 'Authentication',
            url: `${appUrl}/api-documentation?id=authentication`,
            status: 'modified',
            previousLevel: 2,
            tocId: 'authentication'
          },
          {
            text: '',
            url: `${appUrl}/api-documentation`,
            status: 'added',
            runs: [{ kind: 'added', text: 'A paragraph under a heading with no name.' }]
          }
        ]
      }
    },
    {
      name: 'Product Roadmap',
      slug: 'product-roadmap',
      url: `${appUrl}/product-roadmap`,
      workspace_id: 'Kp2Rt9x4471b8QaWLm3',
      reviewChangesUrl: `${appUrl}/product-roadmap#history?compare=since&since=${encodeURIComponent(roadmapSince)}`,
      docUnreadCount: 2,
      notificationsUrl: `${appUrl}/product-roadmap#notifications`,
      // No sections means no detail could be computed or placed, so the mail shows the note line.
      content_changes: {
        document_id: 'Kp2Rt9x4471b8QaWLm3',
        since: roadmapSince,
        fromLastLeft: false
      },
      channels: [
        {
          name: 'q1-planning',
          id: 'ch-002',
          url: `${appUrl}/product-roadmap?chatroom=ch-002`,
          notifications: [
            {
              type: 'reaction',
              sender_name: 'Bob Wilson',
              ...avatarOf('Bob Wilson'),
              message_preview: '👍 Can we move the mobile launch gate?',
              action_url: `${appUrl}/product-roadmap?chatroom=ch-002`,
              created_at: new Date(Date.now() - 14400000).toISOString()
            }
          ]
        }
      ]
    }
  ]
}

/** Renders HTML for a known preview template type (`notification` or `digest`), or null. */
export function renderEmailPreview(
  type: string,
  appUrl: string,
  options?: EmailPreviewOptions
): string | null {
  if (type === 'notification') {
    return renderNotificationEmail({
      recipientName: 'Jane Smith',
      senderName: 'John Doe',
      senderAvatarUrl: options?.senderAvatars?.['John Doe'],
      notificationType: 'mention',
      messagePreview:
        "Hey @Jane, can you review the latest changes to the API docs? I've updated the authentication section.",
      actionUrl: `${appUrl}/api-documentation?chatroom=general`,
      documentName: 'API Documentation',
      channelName: 'general',
      appUrl,
      supabaseUrl: options?.supabaseUrl
    })
  }

  if (type === 'digest') {
    return buildDigestEmail({
      recipientName: 'Jane Smith',
      recipientAvatarUrl: options?.recipientAvatarUrl,
      frequency: 'daily',
      documents: digestPreviewDocuments(appUrl, options?.senderAvatars),
      periodEnd: new Date().toISOString(),
      appUrl,
      supabaseUrl: options?.supabaseUrl
    }).html
  }

  return null
}
