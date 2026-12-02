/**
 * Hardcoded sample fixtures for `GET /api/email/preview/:type` visual testing.
 */

import { buildDigestEmail, renderNotificationEmail } from '@docs.plus/email-templates'

import type { DigestDocument } from '../types/email.types'

/**
 * Typed as `DigestDocument` so the one surface built for eyeballing the mail
 * cannot drift from the payload it stands for.
 */
function digestPreviewDocuments(appUrl: string): DigestDocument[] {
  return [
    {
      name: 'API Documentation',
      slug: 'api-documentation',
      url: `${appUrl}/api-documentation`,
      workspace_id: 'Zrl8S6a5609d4ViFEf5',
      reviewChangesUrl: `${appUrl}/api-documentation#history?compare=since`,
      docUnreadCount: 3,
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
              message_preview: 'Hey @Jane, can you review the auth section?',
              action_url: `${appUrl}/api-documentation?chatroom=ch-001`,
              created_at: new Date(Date.now() - 3600000).toISOString()
            },
            {
              type: 'reply',
              sender_name: 'Alice Chen',
              message_preview: "I've added the rate limiting docs as discussed.",
              action_url: `${appUrl}/api-documentation?chatroom=ch-001`,
              created_at: new Date(Date.now() - 7200000).toISOString()
            }
          ]
        }
      ],
      content_changes: {
        document_id: 'Zrl8S6a5609d4ViFEf5',
        since: new Date(Date.now() - 7200000).toISOString(),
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
              { kind: 'added', text: ' wait' },
              {
                kind: 'same',
                text: '. Later retries use the same key and stay in the queue until a slot opens.'
              }
            ],
            chats: [
              {
                type: 'message',
                sender_name: 'Lena',
                message_preview: 'The cap should wait, not fail.',
                action_url: `${appUrl}/api-documentation?chatroom=rate-limiting`,
                created_at: '2026-09-21T09:14:00.000Z'
              }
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
            runs: [{ kind: 'added', text: 'We send a POST to your URL for each event.' }]
          },
          {
            text: 'Legacy tokens',
            url: `${appUrl}/api-documentation`,
            status: 'removed',
            runs: [{ kind: 'removed', text: 'Legacy tokens stop working on 1 March.' }]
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
      reviewChangesUrl: `${appUrl}/product-roadmap#history?compare=since`,
      docUnreadCount: 2,
      notificationsUrl: `${appUrl}/product-roadmap#notifications`,
      // No sections means no detail could be computed or placed, so the mail shows the note line.
      content_changes: {
        document_id: 'Kp2Rt9x4471b8QaWLm3',
        since: new Date(Date.now() - 14400000).toISOString(),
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
export function renderEmailPreview(type: string, appUrl: string): string | null {
  if (type === 'notification') {
    return renderNotificationEmail({
      recipientName: 'Jane Smith',
      senderName: 'John Doe',
      notificationType: 'mention',
      messagePreview:
        "Hey @Jane, can you review the latest changes to the API docs? I've updated the authentication section.",
      actionUrl: `${appUrl}/api-documentation?chatroom=general`,
      documentName: 'API Documentation',
      channelName: 'general',
      appUrl
    })
  }

  if (type === 'digest') {
    return buildDigestEmail({
      recipientName: 'Jane Smith',
      frequency: 'daily',
      documents: digestPreviewDocuments(appUrl),
      periodEnd: new Date().toISOString(),
      appUrl
    }).html
  }

  return null
}
