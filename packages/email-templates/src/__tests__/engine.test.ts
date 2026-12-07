import { describe, expect, it } from 'bun:test'

import type { DigestChangedSection, DigestDocument } from '../types'
import {
  buildDigestEmail,
  buildDocumentInviteEmail,
  buildListUnsubscribeHeaders,
  buildNotificationEmailText,
  DIGEST_FIT_MAX_RENDERS,
  DIGEST_QP_HEADROOM_RATIO,
  fitDigestDocuments,
  getEmailSubject,
  renderNewDocumentEmail,
  renderNotificationEmail,
  renderTestEmail,
  renderUnsubscribePage
} from '../../index'
import { fitDigestDocumentsCore } from '../digestFit'
// Internal helpers tested directly inside the package.
import {
  avatar,
  button,
  changeWindowLine,
  contributorLine,
  escapeHtml,
  safeAvatarSrc,
  truncate
} from '../helpers'
import { prepareDigest } from '../templates'

const NOTIFICATION_PARAMS = {
  recipientName: 'Jane Smith',
  senderName: 'John Doe',
  notificationType: 'mention' as const,
  messagePreview: 'Hey @Jane, can you review the API docs?',
  actionUrl: 'https://docs.plus/api-docs?chatroom=general',
  documentName: 'API Documentation',
  channelName: 'general'
}

const DIGEST_PARAMS = {
  recipientName: 'Jane Smith',
  frequency: 'daily' as const,
  documents: [
    {
      name: 'API Documentation',
      slug: 'api-docs',
      workspace_id: 'api-docs-id',
      url: 'https://docs.plus/api-docs',
      channels: [
        {
          name: 'general',
          id: 'ch-001',
          url: 'https://docs.plus/api-docs?chatroom=ch-001',
          notifications: [
            {
              type: 'mention',
              sender_name: 'John Doe',
              message_preview: 'Hey @Jane, review the auth section?',
              action_url: 'https://docs.plus/api-docs?chatroom=ch-001',
              created_at: '2026-02-17T10:00:00Z'
            },
            {
              type: 'reply',
              sender_name: 'Alice Chen',
              message_preview: 'Added rate limiting docs.',
              action_url: 'https://docs.plus/api-docs?chatroom=ch-001',
              created_at: '2026-02-17T08:00:00Z'
            }
          ]
        }
      ]
    }
  ] satisfies DigestDocument[],
  periodEnd: '2026-02-17T00:00:00Z'
}

const DIGEST_CHANGES_PARAMS = {
  ...DIGEST_PARAMS,
  documents: [
    {
      ...DIGEST_PARAMS.documents[0],
      content_changes: {
        document_id: 'Zrl8S6a5609d4ViFEf5',
        // Older than seven days for good, so the rendered line stays the date
        // shape and this snapshot cannot drift with the clock.
        since: '2026-02-16T00:00:00Z',
        fromLastLeft: true,
        sections: [
          {
            text: 'Rate limiting',
            url: 'https://docs.plus/api-docs?id=rate-limiting',
            status: 'modified'
          },
          {
            text: 'Retries',
            url: 'https://docs.plus/api-docs?id=retries',
            status: 'modified',
            tocId: 'retries',
            runs: [
              { kind: 'same', text: 'Retries use ' },
              { kind: 'removed', text: 'a new' },
              { kind: 'added', text: 'the same' },
              { kind: 'same', text: ' key.' }
            ]
          },
          {
            text: 'Old limits',
            url: 'https://docs.plus/api-docs',
            status: 'removed',
            runs: [{ kind: 'removed', text: 'Each key allows ten calls a minute.' }]
          }
        ]
      }
    }
  ] satisfies DigestDocument[]
}

const NEW_DOC_PARAMS = {
  documentName: 'Product Roadmap Q1',
  documentUrl: 'https://docs.plus/product-roadmap-q1',
  creatorName: 'Alice Chen',
  creatorEmail: 'alice@example.com',
  createdAt: '2026-02-17T12:00:00Z',
  slug: 'product-roadmap-q1',
  documentId: 'doc-abc-123'
}

describe('renderNotificationEmail', () => {
  it('renders a valid HTML document', () => {
    const html = renderNotificationEmail(NOTIFICATION_PARAMS)
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('</html>')
  })

  it('includes recipient name', () => {
    const html = renderNotificationEmail(NOTIFICATION_PARAMS)
    expect(html).toContain('Jane Smith')
  })

  it('includes sender name', () => {
    const html = renderNotificationEmail(NOTIFICATION_PARAMS)
    expect(html).toContain('John Doe')
  })

  it('includes message preview', () => {
    const html = renderNotificationEmail(NOTIFICATION_PARAMS)
    expect(html).toContain('Hey @Jane, can you review the API docs?')
  })

  it('includes action URL', () => {
    const html = renderNotificationEmail(NOTIFICATION_PARAMS)
    expect(html).toContain('https://docs.plus/api-docs?chatroom=general')
  })

  it('includes document and channel context', () => {
    const html = renderNotificationEmail(NOTIFICATION_PARAMS)
    expect(html).toContain('API Documentation')
    expect(html).toContain('#general')
  })

  it('uses fallback greeting when recipientName is empty', () => {
    const html = renderNotificationEmail({ ...NOTIFICATION_PARAMS, recipientName: '' })
    expect(html).toContain('Hi there')
  })

  it('renders correct subject in body', () => {
    const html = renderNotificationEmail(NOTIFICATION_PARAMS)
    expect(html).toContain('John Doe mentioned you')
  })

  it('snapshot', () => {
    const html = renderNotificationEmail({ ...NOTIFICATION_PARAMS, year: 2026 })
    expect(html).toMatchSnapshot()
  })
})

describe('buildDigestEmail', () => {
  it('renders a valid HTML document', () => {
    const { html } = buildDigestEmail(DIGEST_PARAMS)
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('</html>')
  })

  it('includes Pad title and message count in single-document subject', () => {
    const { subject } = buildDigestEmail(DIGEST_PARAMS)
    expect(subject).toBe('API Documentation — 2 messages')
  })

  it('counts edited sections separately from chat notices in subject', () => {
    const { subject } = buildDigestEmail(DIGEST_CHANGES_PARAMS)
    expect(subject).toBe('API Documentation — 3 sections changed, 2 messages')
  })

  it('includes document name', () => {
    const { html } = buildDigestEmail(DIGEST_PARAMS)
    expect(html).toContain('API Documentation')
  })

  it('includes channel name', () => {
    const { html } = buildDigestEmail(DIGEST_PARAMS)
    expect(html).toContain('# general')
  })

  it('includes sender names', () => {
    const { html } = buildDigestEmail(DIGEST_PARAMS)
    expect(html).toContain('John Doe')
    expect(html).toContain('Alice Chen')
  })

  it('snapshot', () => {
    const { html } = buildDigestEmail({ ...DIGEST_PARAMS, year: 2026 })
    expect(html).toMatchSnapshot()
  })

  it('paints the changed passage under the heading', () => {
    const { html, text } = buildDigestEmail({
      ...DIGEST_CHANGES_PARAMS,
      documents: [
        {
          ...DIGEST_CHANGES_PARAMS.documents[0],
          content_changes: {
            ...DIGEST_CHANGES_PARAMS.documents[0].content_changes,
            sections: [
              {
                ...DIGEST_CHANGES_PARAMS.documents[0].content_changes.sections[0],
                tocId: 'rate-limiting',
                chats: [
                  {
                    type: 'message' as const,
                    sender_name: 'Alice',
                    message_preview: 'The cap should wait, not fail.',
                    action_url: 'https://docs.plus/api-docs?chatroom=rate-limiting',
                    created_at: '2026-02-16T10:00:00.000Z'
                  }
                ],
                runs: [
                  { kind: 'same', text: 'Requests over the cap ' },
                  { kind: 'removed', text: 'fail' },
                  { kind: 'added', text: ' wait' },
                  {
                    kind: 'same',
                    text: '. Later retries use the same key and stay in the queue until a slot opens.'
                  }
                ]
              }
            ]
          }
        }
      ]
    })
    expect(html).toContain('Requests over the cap')
    expect(html).toContain('background-color:#fee2e2')
    expect(html).toContain('background-color:#d1fae5')
    expect(html).not.toContain('<details>')
    expect(html).toContain('Later retries use the same key')
    expect(html).toContain('https://docs.plus/api-docs?id=rate-limiting')
    expect(html).toContain('Alice')
    expect(html).toContain('The cap should wait, not fail.')
    expect(text).toContain('Requests over the cap [-fail-]{+ wait+}.')
    expect(text).toContain('Alice: The cap should wait, not fail.')
    expect(text).toContain('Later retries use the same key')
    expect(text).not.toContain('More:')
  })

  it('drops the oldest chat before it shortens a changed heading', () => {
    const documents = [
      {
        name: 'Pad',
        slug: 'pad',
        workspace_id: 'pad-id',
        url: 'https://docs.plus/pad',
        channels: [
          {
            name: 'general',
            id: 'room-general',
            url: 'https://docs.plus/pad?chatroom=room-general',
            notifications: [
              {
                type: 'message' as const,
                sender_name: 'Ann',
                message_preview: 'stay in the card',
                action_url: 'https://docs.plus/pad?chatroom=room-general',
                created_at: '2026-09-01T00:00:00.000Z'
              }
            ]
          }
        ],
        content_changes: {
          document_id: 'pad',
          since: '2026-09-01T00:00:00.000Z',
          fromLastLeft: false,
          sections: [
            {
              text: 'Bugs',
              url: 'https://docs.plus/pad?id=bugs',
              status: 'modified' as const,
              runs: [
                {
                  kind: 'same' as const,
                  text: `${'word '.repeat(800)}The edit stays. The rest of this passage is only context.`
                }
              ],
              chats: [
                {
                  type: 'message' as const,
                  sender_name: 'Old',
                  message_preview: 'oldest chat should go',
                  action_url: 'https://docs.plus/pad?chatroom=bugs',
                  created_at: '2026-09-01T01:00:00.000Z'
                },
                {
                  type: 'message' as const,
                  sender_name: 'New',
                  message_preview: 'newer chat stays if it fits',
                  action_url: 'https://docs.plus/pad?chatroom=bugs',
                  created_at: '2026-09-02T01:00:00.000Z'
                }
              ]
            }
          ]
        }
      }
    ] satisfies DigestDocument[]
    const params = {
      recipientName: 'Ada',
      frequency: 'daily' as const,
      documents,
      periodEnd: '2026-09-03T00:00:00.000Z'
    }
    const full = buildDigestEmail(params)
    const limit = Buffer.byteLength(full.html, 'utf8') - 1
    const fitted = fitDigestDocuments(params, limit)
    const { html } = buildDigestEmail({ ...params, documents: fitted })
    expect(html).toContain('Bugs')
    expect(html).not.toContain('oldest chat should go')
    expect(html).toContain('stay in the card')
    expect(Buffer.byteLength(html, 'utf8')).toBeLessThanOrEqual(limit)
  })

  it('keeps every later edit when the fit shortens a passage', () => {
    const documents = [
      {
        name: 'Pad',
        slug: 'pad',
        workspace_id: 'pad-id',
        url: 'https://docs.plus/pad',
        channels: [],
        content_changes: {
          document_id: 'pad',
          since: '2026-09-01T00:00:00.000Z',
          fromLastLeft: false,
          sections: [
            {
              text: 'Bugs',
              url: 'https://docs.plus/pad?id=bugs',
              status: 'modified' as const,
              runs: [
                { kind: 'added' as const, text: 'First edit' },
                { kind: 'same' as const, text: ` stays. ${'context '.repeat(400)}` },
                { kind: 'added' as const, text: 'Second edit' }
              ]
            }
          ]
        }
      }
    ] satisfies DigestDocument[]
    const params = {
      recipientName: 'Ada',
      frequency: 'daily' as const,
      documents,
      periodEnd: '2026-09-03T00:00:00.000Z'
    }
    const limit = Buffer.byteLength(buildDigestEmail(params).html, 'utf8') - 1
    const { html } = buildDigestEmail({ ...params, documents: fitDigestDocuments(params, limit) })
    expect(html).toContain('First edit')
    expect(html).toContain('Second edit')
    expect(html).not.toContain('context context context')
  })

  it('names Last left in the changed-document line', () => {
    const { html } = buildDigestEmail(DIGEST_CHANGES_PARAMS)
    // The fixture's `since` and `periodEnd` are one day apart, so this value is
    // fixed. It read "on 16 Feb 2026" while the render anchored on wall clock,
    // which made the assertion drift with the calendar.
    expect(html).toContain('Changed since you left, 1 day ago.')
  })

  it('names the resolved start when the window is wider than the frequency', () => {
    const { html } = buildDigestEmail({
      ...DIGEST_CHANGES_PARAMS,
      documents: [
        {
          ...DIGEST_CHANGES_PARAMS.documents[0],
          content_changes: {
            ...DIGEST_CHANGES_PARAMS.documents[0].content_changes,
            since: '2026-01-01T00:00:00Z',
            fromLastLeft: false
          }
        }
      ]
    })
    expect(html).toContain('Changed since 1 Jan 2026.')
    expect(html).not.toContain('since you left')
    expect(html).not.toContain('in the last day')
  })

  it('falls back to the frequency window when the reader never left', () => {
    const { html } = buildDigestEmail({
      ...DIGEST_CHANGES_PARAMS,
      documents: [
        {
          ...DIGEST_CHANGES_PARAMS.documents[0],
          content_changes: {
            ...DIGEST_CHANGES_PARAMS.documents[0].content_changes,
            fromLastLeft: false
          }
        }
      ]
    })
    expect(html).toContain('Changed in the last day.')
    expect(html).not.toContain('since you left')
  })

  // A digest renders from a queued payload, so wall clock at render sits past
  // the window the sections were computed for. Anchoring on `Date.now()` made
  // the phrase disagree with the `since` printed beside it.
  it('measures the window against periodEnd, not the clock at render', () => {
    const { html } = buildDigestEmail({
      ...DIGEST_CHANGES_PARAMS,
      periodEnd: '2026-02-16T02:00:00Z',
      documents: [
        {
          ...DIGEST_CHANGES_PARAMS.documents[0],
          content_changes: {
            ...DIGEST_CHANGES_PARAMS.documents[0].content_changes,
            since: '2026-02-16T00:00:00Z'
          }
        }
      ]
    })
    expect(html).toContain('Changed since you left, 2 hours ago.')
    // Wall clock is far past that window, so an unanchored render says this.
    expect(html).not.toContain('on 16 Feb 2026')
  })

  // The count is a floor and can legitimately be 0, so an ungated render would
  // print "0 people contributed." under a card that lists real changes.
  it('prints no contributor line when the count is 0', () => {
    const { html } = buildDigestEmail({
      ...DIGEST_CHANGES_PARAMS,
      documents: [
        {
          ...DIGEST_CHANGES_PARAMS.documents[0],
          content_changes: {
            ...DIGEST_CHANGES_PARAMS.documents[0].content_changes,
            contributorCount: 0
          }
        }
      ]
    })
    expect(html).not.toContain('contributed')
  })

  it('prints the contributor line when the count is 1 or more', () => {
    const { html } = buildDigestEmail({
      ...DIGEST_CHANGES_PARAMS,
      documents: [
        {
          ...DIGEST_CHANGES_PARAMS.documents[0],
          content_changes: {
            ...DIGEST_CHANGES_PARAMS.documents[0].content_changes,
            contributorCount: 3
          }
        }
      ]
    })
    expect(html).toContain('3 people contributed.')
  })

  // `${APP_URL}/notifications` is not a route: it opens a blank pad named
  // "notifications". The panel is user scoped, so the first document reaches it.
  it('points View All Notifications at the first document, after its query', () => {
    const { html } = buildDigestEmail({
      ...DIGEST_PARAMS,
      documents: [
        { ...DIGEST_PARAMS.documents[0], url: 'https://docs.plus/api-docs?chatroom=ch-001' }
      ]
    })
    expect(html).toContain('https://docs.plus/api-docs?chatroom=ch-001#notifications')
  })

  it('falls back to the app URL when the digest carries no document', () => {
    const { html } = buildDigestEmail({ ...DIGEST_PARAMS, documents: [] })
    expect(html).toContain('href="https://docs.plus" ')
    expect(html).not.toContain('#notifications')
  })

  it('snapshot — content changes', () => {
    const { html } = buildDigestEmail({ ...DIGEST_CHANGES_PARAMS, year: 2026 })
    expect(html).toMatchSnapshot()
  })

  describe('every changed heading shows what happened', () => {
    const base = DIGEST_CHANGES_PARAMS.documents[0]
    const withSections = (sections: DigestChangedSection[]) =>
      buildDigestEmail({
        ...DIGEST_CHANGES_PARAMS,
        documents: [{ ...base, content_changes: { ...base.content_changes, sections } }]
      })
    const row = (over: Partial<DigestChangedSection>): DigestChangedSection => ({
      text: 'Intro',
      url: 'https://docs.plus/api-docs?id=intro',
      status: 'modified',
      ...over
    })

    it('renders added and removed headings with status pills and left-accent callout bodies', () => {
      const removed = withSections([
        row({
          status: 'removed',
          text: 'Old part',
          magnitude: { wordsAdded: 0, wordsRemoved: 12 },
          runs: [{ kind: 'removed', text: 'Legacy paragraph.' }]
        })
      ])
      expect(removed.html).toContain(
        '<del class="dp-muted" style="color: #475569; text-decoration: line-through;"><bdi>Old part</bdi></del></a> <span class="dp-pill-removed"'
      )
      expect(removed.html).toContain('>Removed</span>')
      expect(removed.html).toContain('12 words')
      expect(removed.html).toContain('class="dp-callout-removed"')
      expect(removed.html).not.toContain('<del class="dp-removed"')
      expect(removed.text).toContain('    Old part (Removed, 12 words)\n')
      expect(removed.text).toContain('      - Legacy paragraph.')

      const added = withSections([
        row({
          status: 'added',
          text: 'New part',
          magnitude: { wordsAdded: 1, wordsRemoved: 0 },
          runs: [{ kind: 'added', text: 'Fresh paragraph.' }]
        })
      ])
      expect(added.html).toContain('<bdi>New part</bdi></a> <span class="dp-pill-added"')
      expect(added.html).toContain('>Added</span>')
      expect(added.html).toContain('1 word')
      expect(added.html).toContain('class="dp-callout-added"')
      expect(added.html).not.toContain('<ins class="dp-added"')
      expect(added.text).toContain('    New part (Added, 1 word)\n')
      expect(added.text).toContain('      + Fresh paragraph.')
    })

    it('labels a moved heading, an edit with no passage, and a level change with neutral pills', () => {
      const cases: [Partial<DigestChangedSection>, string][] = [
        [{ status: 'moved' }, 'Moved'],
        [{ status: 'modified' }, 'Edited'],
        // The level label wins over a passage.
        [{ previousLevel: 2, runs: [{ kind: 'added', text: 'more' }] }, 'Heading level changed']
      ]
      for (const [over, label] of cases) {
        const { html, text } = withSections([row(over)])
        expect(html).toContain(`<bdi>Intro</bdi></a> <span class="dp-pill-neutral"`)
        expect(html).toContain(`>${label}</span>`)
        expect(text).toContain(`    Intro (${label})\n`)
      }
    })

    it('names a heading with no text "Untitled heading"', () => {
      const { html, text } = withSections([row({ text: '', status: 'added' })])
      expect(html).toContain('<bdi>Untitled heading</bdi></a> <span class="dp-pill-added"')
      expect(text).toContain('Untitled heading (Added)')
    })

    it('says the document changed when the block has no sections', () => {
      const note = 'This document changed. Open it to see the edits.'
      const empty = withSections([])
      expect(empty.html).toContain(note)
      expect(empty.text).toContain(`      ${note}`)

      const plain = buildDigestEmail(DIGEST_PARAMS)
      expect(plain.html).not.toContain(note)
      expect(plain.text).not.toContain(note)
    })
  })

  // Gmail drops inline SVG, `position` and negative margins, which left a blank
  // mark and a loose badge dot in the live digest.
  it('draws the sheet header with images and tables only', () => {
    const { html } = buildDigestEmail(DIGEST_CHANGES_PARAMS)
    expect(html).not.toContain('<svg')
    expect(html).not.toContain('position:')
    expect(html).not.toMatch(/margin[a-z-]*:\s*-/)
    expect(html).toContain('https://docs.plus/email/mark.png')
    expect(html).toContain('https://docs.plus/email/bell.png')
  })
})

describe('changeWindowLine', () => {
  const NOW = Date.parse('2026-09-07T14:00:00Z')
  const MINUTE = 60_000
  const HOUR = 60 * MINUTE
  const DAY = 24 * HOUR
  const since = (elapsed: number) => new Date(NOW - elapsed).toISOString()

  it('reads "just now" under two minutes', () => {
    expect(changeWindowLine(since(90 * 1000), true, 'daily', NOW)).toBe(
      '✏️ Changed since you left, just now.'
    )
  })

  it('reads minutes from two minutes up', () => {
    expect(changeWindowLine(since(2 * MINUTE), true, 'daily', NOW)).toBe(
      '✏️ Changed since you left, 2 minutes ago.'
    )
    expect(changeWindowLine(since(30 * MINUTE), true, 'daily', NOW)).toBe(
      '✏️ Changed since you left, 30 minutes ago.'
    )
  })

  it('reads hours from one hour up, singular at one', () => {
    expect(changeWindowLine(since(HOUR), true, 'daily', NOW)).toBe(
      '✏️ Changed since you left, 1 hour ago.'
    )
    expect(changeWindowLine(since(5 * HOUR), true, 'daily', NOW)).toBe(
      '✏️ Changed since you left, 5 hours ago.'
    )
  })

  it('reads days from one day up, singular at one', () => {
    expect(changeWindowLine(since(DAY), true, 'daily', NOW)).toBe(
      '✏️ Changed since you left, 1 day ago.'
    )
    expect(changeWindowLine(since(3 * DAY), true, 'daily', NOW)).toBe(
      '✏️ Changed since you left, 3 days ago.'
    )
  })

  it('reads a date from seven days up', () => {
    expect(changeWindowLine(since(7 * DAY), true, 'weekly', NOW)).toBe(
      '✏️ Changed since you left, on 31 Aug 2026.'
    )
    expect(changeWindowLine(since(39 * DAY), true, 'weekly', NOW)).toBe(
      '✏️ Changed since you left, on 30 Jul 2026.'
    )
  })

  it('reads the frequency window when the reader never left', () => {
    expect(changeWindowLine(since(30 * MINUTE), false, 'daily', NOW)).toBe(
      '✏️ Changed in the last day.'
    )
    expect(changeWindowLine(since(30 * MINUTE), false, 'weekly', NOW)).toBe(
      '✏️ Changed in the last week.'
    )
  })

  it('falls back to the frequency window on an unparseable since', () => {
    expect(changeWindowLine('not a date', true, 'daily', NOW)).toBe('✏️ Changed in the last day.')
  })

  it('reads "just now" when a skewed clock puts since in the future', () => {
    expect(changeWindowLine(since(-5 * MINUTE), true, 'daily', NOW)).toBe(
      '✏️ Changed since you left, just now.'
    )
  })
})

describe('contributorLine', () => {
  it('renders nothing when the count is absent or under 1', () => {
    expect(contributorLine(undefined)).toBe('')
    expect(contributorLine(0)).toBe('')
  })

  it('reads singular at one and plural above it', () => {
    expect(contributorLine(1)).toBe('👤 1 person contributed.')
    expect(contributorLine(2)).toBe('👥 2 people contributed.')
  })
})

describe('renderNewDocumentEmail', () => {
  it('renders a valid HTML document', () => {
    const html = renderNewDocumentEmail(NEW_DOC_PARAMS)
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('</html>')
  })

  it('includes document name', () => {
    const html = renderNewDocumentEmail(NEW_DOC_PARAMS)
    expect(html).toContain('Product Roadmap Q1')
  })

  it('includes creator info', () => {
    const html = renderNewDocumentEmail(NEW_DOC_PARAMS)
    expect(html).toContain('Alice Chen')
    expect(html).toContain('alice@example.com')
  })

  it('includes slug and document ID', () => {
    const html = renderNewDocumentEmail(NEW_DOC_PARAMS)
    expect(html).toContain('product-roadmap-q1')
    expect(html).toContain('doc-abc-123')
  })

  it('includes CTA button with document URL', () => {
    const html = renderNewDocumentEmail(NEW_DOC_PARAMS)
    expect(html).toContain('https://docs.plus/product-roadmap-q1')
    expect(html).toContain('Open document')
  })

  it('snapshot', () => {
    const html = renderNewDocumentEmail({ ...NEW_DOC_PARAMS, year: 2026 })
    expect(html).toMatchSnapshot()
  })
})

describe('renderUnsubscribePage', () => {
  it('renders success state', () => {
    const html = renderUnsubscribePage({ title: 'Unsubscribed', message: 'Done.' })
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('Unsubscribed')
    expect(html).toContain('Done.')
  })

  it('renders error state', () => {
    const html = renderUnsubscribePage({ title: 'Error', message: 'Expired.' })
    expect(html).toContain('Error')
    expect(html).toContain('Expired.')
  })

  it('always shows the manage preferences link', () => {
    const html = renderUnsubscribePage({ title: 'OK', message: 'OK' })
    expect(html).toContain('Manage preferences')
    expect(html).toContain('/#settings?tab=notifications')
  })

  it('shows the home link when requested', () => {
    const html = renderUnsubscribePage({ title: 'OK', message: 'OK', showHomeLink: true })
    expect(html).toContain('Go to docs.plus')
  })

  it('hides email when not provided', () => {
    const html = renderUnsubscribePage({ title: 'OK', message: 'OK' })
    expect(html).not.toContain('class="email"')
  })

  it('shows email when provided', () => {
    const html = renderUnsubscribePage({
      title: 'OK',
      message: 'OK',
      email: 'jane@example.com'
    })
    expect(html).toContain('jane@example.com')
  })

  it('snapshot — success', () => {
    const html = renderUnsubscribePage({
      title: 'Unsubscribed',
      message: 'You have been unsubscribed.',
      email: 'jane@example.com',
      showHomeLink: true
    })
    expect(html).toMatchSnapshot()
  })

  it('snapshot — error', () => {
    const html = renderUnsubscribePage({
      title: 'Invalid Link',
      message: 'The link is expired.'
    })
    expect(html).toMatchSnapshot()
  })
})

describe('XSS protection (autoEscape)', () => {
  it('escapes HTML in recipient name', () => {
    const html = renderNotificationEmail({
      ...NOTIFICATION_PARAMS,
      recipientName: '<script>alert("xss")</script>'
    })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('escapes HTML in sender name', () => {
    const html = renderNotificationEmail({
      ...NOTIFICATION_PARAMS,
      senderName: '<img src=x onerror=alert(1)>'
    })
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img')
  })

  it('escapes HTML in message preview', () => {
    const html = renderNotificationEmail({
      ...NOTIFICATION_PARAMS,
      messagePreview: '<b onmouseover=alert(1)>hover</b>'
    })
    expect(html).not.toContain('<b onmouseover')
    expect(html).toContain('&lt;b onmouseover')
  })

  it('escapes HTML in document name', () => {
    const html = renderNotificationEmail({
      ...NOTIFICATION_PARAMS,
      documentName: '"><script>alert(1)</script>'
    })
    expect(html).not.toContain('<script>alert')
  })

  it('escapes HTML in unsubscribe page title', () => {
    const html = renderUnsubscribePage({
      title: '<script>alert("xss")</script>',
      message: 'test'
    })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('escapes HTML in unsubscribe page message', () => {
    const html = renderUnsubscribePage({
      title: 'Test',
      message: '<img src=x onerror=alert(1)>'
    })
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img')
  })

  it('escapes HTML in digest sender names', () => {
    const { html } = buildDigestEmail({
      ...DIGEST_PARAMS,
      documents: [
        {
          ...DIGEST_PARAMS.documents[0],
          channels: [
            {
              ...DIGEST_PARAMS.documents[0].channels[0],
              notifications: [
                {
                  ...DIGEST_PARAMS.documents[0].channels[0].notifications[0],
                  sender_name: '<script>evil</script>'
                }
              ]
            }
          ]
        }
      ]
    })
    expect(html).not.toContain('<script>evil')
    expect(html).toContain('&lt;script&gt;')
  })
})

describe('getEmailSubject', () => {
  it('returns correct subject for mention', () => {
    expect(getEmailSubject('mention', 'John')).toBe('John mentioned you')
  })

  it('returns correct subject for reply', () => {
    expect(getEmailSubject('reply', 'Alice')).toBe('Alice replied to your message')
  })

  it('returns correct subject for reaction', () => {
    expect(getEmailSubject('reaction', 'Bob')).toBe('Bob reacted to your message')
  })

  it('returns correct subject for thread_message', () => {
    expect(getEmailSubject('thread_message', 'Eve')).toBe('Eve replied in a thread')
  })

  it('returns correct subject for message', () => {
    expect(getEmailSubject('message', 'Frank')).toBe('Frank sent a message')
  })

  it('returns correct subject for channel_event', () => {
    expect(getEmailSubject('channel_event', 'Grace')).toBe('Grace made an announcement')
  })

  it('returns fallback for unknown type', () => {
    expect(getEmailSubject('unknown', 'X')).toBe('New notification')
  })

  it('falls back to "Someone" when senderName is empty', () => {
    expect(getEmailSubject('mention', '')).toBe('Someone mentioned you')
  })
})

describe('buildListUnsubscribeHeaders', () => {
  it('returns RFC 8058 compliant headers', () => {
    const headers = buildListUnsubscribeHeaders('https://example.com/unsub?token=abc')
    expect(headers).toEqual({
      'List-Unsubscribe': '<https://example.com/unsub?token=abc>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
    })
  })
})

describe('design tokens', () => {
  it('uses FONT_STACK from tokens in base layout', () => {
    const html = renderNotificationEmail(NOTIFICATION_PARAMS)
    expect(html).toContain('font-family: Helvetica, Arial, sans-serif;')
  })

  it('uses COLORS.primary in header', () => {
    const html = renderNotificationEmail(NOTIFICATION_PARAMS)
    expect(html).toContain('#1a73e8')
  })

  it('includes copyright with current year', () => {
    const html = renderNotificationEmail(NOTIFICATION_PARAMS)
    const year = new Date().getFullYear().toString()
    expect(html).toContain(`&copy; ${year}`)
  })
})

/**
 * A past bug left the HTML part working while the plain-text part shipped a
 * tokenless link, inside one message. Mail clients pick one part, so both must
 * offer the same link, with the same label.
 */
describe('both parts of one mail carry the same footer', () => {
  const footer = {
    unsubscribeUrl: 'https://docs.plus/unsubscribe?token=REPLIES',
    unsubscribeText: 'Unsubscribe from replies',
    preferencesUrl: 'https://docs.plus/#settings?tab=notifications'
  }

  it('renders the same URL and the same label in both parts', () => {
    const params = {
      recipientName: 'Jane',
      senderName: 'Sam',
      notificationType: 'reply' as const,
      messagePreview: 'hi',
      actionUrl: 'https://docs.plus/doc',
      footer
    }
    for (const body of [renderNotificationEmail(params), buildNotificationEmailText(params)]) {
      expect(body).toContain(footer.unsubscribeUrl)
      expect(body).toContain(footer.unsubscribeText)
    }
  })

  it('carries the digest footer through both parts of a digest', () => {
    const digestFooter = { ...footer, unsubscribeText: 'Unsubscribe from digests' }
    const digest = buildDigestEmail({
      recipientName: 'Jane',
      frequency: 'daily' as const,
      documents: [],
      periodEnd: new Date(0).toISOString(),
      footer: digestFooter
    })
    for (const body of [digest.html, digest.text]) {
      expect(body).toContain(digestFooter.unsubscribeText)
    }
  })

  // The label and the URL come from one object, so they cannot describe
  // different scopes. That mismatch was a real defect: a link labelled
  // "Unsubscribe from replies" once carried the all-mail token.
  it('never shows a narrow label over a broad link', () => {
    const html = renderNotificationEmail({
      recipientName: 'Jane',
      senderName: 'Sam',
      notificationType: 'reply' as const,
      messagePreview: 'hi',
      actionUrl: 'https://docs.plus/doc',
      footer: { ...footer, unsubscribeUrl: 'https://docs.plus/unsubscribe?token=ALL' }
    })
    // Whatever the caller passed is what renders. No hidden widening.
    expect(html).toContain('token=ALL')
    expect(html).toContain('Unsubscribe from replies')
  })

  // Without a secret the sender passes no footer. The link is then tokenless,
  // and the label must not claim a scope the link does not carry.
  it('offers a plain, unscoped label when no footer is supplied', () => {
    const text = buildNotificationEmailText({
      recipientName: 'Jane',
      senderName: 'Sam',
      notificationType: 'mention' as const,
      messagePreview: 'hi',
      actionUrl: 'https://docs.plus/doc'
    })
    expect(text).toContain('/unsubscribe')
    expect(text).not.toContain('token=')
    expect(text).not.toContain('Unsubscribe from')
  })
})

describe('runtime appUrl override', () => {
  const RAW_CUSTOM_URL = '  https://self.example.com///  '
  const CUSTOM_URL = 'https://self.example.com'

  it('rewrites unsigned footer links in notification HTML and text', () => {
    const html = renderNotificationEmail({ ...NOTIFICATION_PARAMS, appUrl: RAW_CUSTOM_URL })
    const text = buildNotificationEmailText({ ...NOTIFICATION_PARAMS, appUrl: RAW_CUSTOM_URL })

    for (const body of [html, text]) {
      expect(body).toContain(`${CUSTOM_URL}/#settings?tab=notifications`)
      expect(body).toContain(`${CUSTOM_URL}/unsubscribe`)
      expect(body).not.toContain('https://docs.plus/unsubscribe')
      expect(body).not.toContain('https://docs.plus/#settings')
    }
  })

  it('rewrites digest header assets, unsigned footer, and empty-document home link', () => {
    const digest = buildDigestEmail({ ...DIGEST_PARAMS, appUrl: RAW_CUSTOM_URL })
    expect(digest.html).toContain(`${CUSTOM_URL}/email/mark.png`)
    expect(digest.html).toContain(`${CUSTOM_URL}/email/bell.png`)
    expect(digest.html).toContain(`${CUSTOM_URL}/unsubscribe`)
    expect(digest.text).toContain(`${CUSTOM_URL}/#settings?tab=notifications`)
    expect(digest.html).not.toContain('https://docs.plus/email/')

    const empty = buildDigestEmail({ ...DIGEST_PARAMS, documents: [], appUrl: RAW_CUSTOM_URL })
    expect(empty.html).toContain(`href="${CUSTOM_URL}"`)
    expect(empty.text).toContain(CUSTOM_URL)
    expect(empty.html).not.toContain('https://docs.plus')
  })

  it('rewrites new-document footer and unsubscribe page links/assets', () => {
    const newDocHtml = renderNewDocumentEmail({ ...NEW_DOC_PARAMS, appUrl: RAW_CUSTOM_URL })
    expect(newDocHtml).toContain(`href="${CUSTOM_URL}"`)
    expect(newDocHtml).not.toContain('href="https://docs.plus"')

    const unsubHtml = renderUnsubscribePage({
      title: 'Unsubscribed',
      message: 'Done.',
      showHomeLink: true,
      appUrl: RAW_CUSTOM_URL
    })
    expect(unsubHtml).toContain(`href="${CUSTOM_URL}"`)
    expect(unsubHtml).toContain(`src="${CUSTOM_URL}/icons/logo.svg"`)
    expect(unsubHtml).toContain(`href="${CUSTOM_URL}/#settings?tab=notifications"`)
    expect(unsubHtml).not.toContain('https://docs.plus')
  })

  it('forwards appUrl when fitting digest HTML against a byte limit', () => {
    const longOrigin = `https://${'self-hosted-subdomain.'.repeat(6)}example.com`
    const documents: DigestDocument[] = [
      {
        ...DIGEST_CHANGES_PARAMS.documents[0],
        content_changes: {
          ...DIGEST_CHANGES_PARAMS.documents[0].content_changes,
          sections: [
            {
              text: 'Rate limiting',
              url: 'https://docs.plus/api-docs?id=rate-limiting',
              status: 'modified',
              chats: [
                {
                  type: 'message',
                  sender_name: 'Alice',
                  message_preview: 'This chat line gets trimmed only when appUrl grows the HTML.',
                  action_url: 'https://docs.plus/api-docs?chatroom=rate-limiting',
                  created_at: '2026-02-16T10:00:00Z'
                }
              ]
            }
          ]
        }
      }
    ]
    const baseParams = {
      recipientName: 'Jane Smith',
      frequency: 'daily' as const,
      documents,
      periodEnd: '2026-02-17T00:00:00Z'
    }
    const baseSize = Buffer.byteLength(buildDigestEmail(baseParams).html, 'utf8')
    const customParams = { ...baseParams, appUrl: longOrigin }
    const customSize = Buffer.byteLength(buildDigestEmail(customParams).html, 'utf8')
    expect(customSize).toBeGreaterThan(baseSize)

    const fitted = fitDigestDocuments(customParams, baseSize)
    const { html } = buildDigestEmail({ ...customParams, documents: fitted })
    expect(html).toContain(`${longOrigin}/email/mark.png`)
    expect(html).not.toContain('This chat line gets trimmed only when appUrl grows the HTML.')
    expect(Buffer.byteLength(html, 'utf8')).toBeLessThanOrEqual(baseSize)
  })

  it('falls back to default APP_URL when appUrl is omitted or blank', () => {
    const omitted = renderUnsubscribePage({
      title: 'OK',
      message: 'OK',
      showHomeLink: true
    })
    const blank = renderUnsubscribePage({
      title: 'OK',
      message: 'OK',
      showHomeLink: true,
      appUrl: '   '
    })
    expect(blank).toBe(omitted)
    expect(blank).toContain('https://docs.plus/icons/logo.svg')
    expect(blank).toContain('https://docs.plus/#settings?tab=notifications')
  })
})

describe('safety, formatting, aggregate walk, and O(log N) digest fit', () => {
  it('keeps all email templates Gmail-safe (no <svg, no position:, no negative margins)', () => {
    const htmlBodies = [
      renderNotificationEmail(NOTIFICATION_PARAMS),
      buildDigestEmail(DIGEST_CHANGES_PARAMS).html,
      renderNewDocumentEmail(NEW_DOC_PARAMS),
      renderTestEmail()
    ]
    for (const html of htmlBodies) {
      expect(html).not.toContain('<svg')
      expect(html).not.toContain('position:')
      expect(html).not.toMatch(/margin[a-z-]*:\s*-/)
      expect(html).toContain('color-scheme')
      expect(html).toContain('Newspeak House')
      expect(html).toContain('/privacy')
    }
    expect(buildDigestEmail(DIGEST_CHANGES_PARAMS).html).toContain(
      'You participated in this document'
    )
    expect(renderNotificationEmail(NOTIFICATION_PARAMS)).toContain(
      'You participated in this document'
    )
  })

  it('escapes HTML entities, blocks non-http(s) button URLs, and handles emoji/HTML avatar initials', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;')
    const badBtn = button('Click', 'javascript:alert(1)')
    expect(badBtn).not.toContain('javascript:')
    expect(badBtn).toContain('Click')

    const emojiAvatar = avatar('🚀 Launch', undefined, 32)
    expect(emojiAvatar).toContain('>🚀</td>')
    expect(emojiAvatar).toContain('bgcolor="#1a73e8"')

    const xssAvatar = avatar('<script>', undefined, 32)
    expect(xssAvatar).toContain('>&lt;</td>')
    expect(xssAvatar).not.toContain('<script>')

    expect(truncate('😀😁😂😃😄', 3)).toBe('😀😁😂...')

    const html = renderNotificationEmail({
      ...NOTIFICATION_PARAMS,
      footer: {
        preferencesUrl: 'https://docs.plus/#settings?tab=notifications',
        unfollowDocUrl: 'https://docs.plus/unsubscribe?token=UNFOLLOW',
        weeklyUrl: 'https://docs.plus/unsubscribe?token=WEEKLY',
        unsubscribeUrl: 'https://docs.plus/unsubscribe?token=ALL',
        unsubscribeText: '<img src=x onerror=alert(1)>'
      }
    })
    expect(html).toContain('Unfollow doc')
    expect(html).toContain('Switch to weekly')
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('blocks javascript: and malformed URLs in digest HTML and plain text', () => {
    const evilUrl = 'javascript:alert(1)'
    const malformedUrl = 'not a url'
    const digest = buildDigestEmail({
      recipientName: 'Jane',
      frequency: 'daily',
      periodEnd: '2026-02-17T00:00:00Z',
      appUrl: 'https://docs.plus',
      footer: {
        preferencesUrl: evilUrl,
        unfollowDocUrl: evilUrl,
        weeklyUrl: malformedUrl,
        unsubscribeUrl: evilUrl,
        unsubscribeText: 'Unsubscribe'
      },
      documents: [
        {
          name: 'Evil Pad',
          slug: 'evil-pad',
          workspace_id: 'evil-1',
          url: evilUrl,
          notificationsUrl: evilUrl,
          reviewChangesUrl: evilUrl,
          channels: [
            {
              name: 'general',
              id: 'ch-1',
              url: evilUrl,
              notifications: [
                {
                  type: 'mention',
                  sender_name: 'Mallory',
                  sender_avatar_url: evilUrl,
                  message_preview: 'Click this',
                  action_url: evilUrl,
                  created_at: '2026-02-17T09:00:00Z'
                }
              ]
            }
          ],
          content_changes: {
            document_id: 'evil-1',
            since: '2026-02-16T00:00:00Z',
            fromLastLeft: true,
            sections: [
              {
                text: 'Intro',
                url: malformedUrl,
                status: 'modified',
                chats: [
                  {
                    type: 'reply',
                    sender_name: 'Mallory',
                    message_preview: 'Section ping',
                    action_url: evilUrl,
                    created_at: '2026-02-17T08:00:00Z'
                  }
                ]
              }
            ]
          }
        }
      ]
    })

    for (const body of [digest.html, digest.text]) {
      expect(body).not.toContain('javascript:')
      expect(body).not.toContain(malformedUrl)
      expect(body).toContain('https://docs.plus')
    }
    expect(digest.html).not.toContain('Review changes')
    expect(digest.text).not.toContain('Review changes:')

    const notifText = buildNotificationEmailText({
      ...NOTIFICATION_PARAMS,
      actionUrl: evilUrl,
      footer: {
        preferencesUrl: evilUrl,
        unsubscribeUrl: evilUrl,
        unsubscribeText: 'Unsubscribe'
      }
    })
    expect(notifText).not.toContain('javascript:')
    expect(notifText).toContain('View message: https://docs.plus')
  })

  it('drops duplicate heart on reaction digest notices, shows "media" on empty notification preview, and fixes plain-text runs/truncation', () => {
    const emptyNotifHtml = renderNotificationEmail({
      ...NOTIFICATION_PARAMS,
      messagePreview: '   '
    })
    const emptyNotifText = buildNotificationEmailText({
      ...NOTIFICATION_PARAMS,
      messagePreview: '   '
    })
    expect(emptyNotifHtml).toContain('media')
    expect(emptyNotifText).toContain('\nmedia\n')

    const longPreview = 'x'.repeat(120)
    const digest = buildDigestEmail({
      ...DIGEST_CHANGES_PARAMS,
      documents: [
        {
          ...DIGEST_CHANGES_PARAMS.documents[0]!,
          channels: [
            {
              name: 'general',
              id: 'ch-1',
              url: 'https://docs.plus/api-docs?chatroom=ch-1',
              notifications: [
                {
                  type: 'reaction',
                  sender_name: 'Samira',
                  message_preview: `👍 ${longPreview}`,
                  action_url: 'https://docs.plus/api-docs?chatroom=ch-1',
                  created_at: '2026-02-17T09:00:00Z'
                }
              ]
            }
          ]
        }
      ]
    })
    expect(digest.html).not.toContain('❤')
    expect(digest.html).toContain('👍')
    // Adjacent removed/added runs ("a new" + "the same") get a space separator.
    expect(digest.html).toContain('</del> <ins ')
    expect(digest.text).toContain('[-a new-] {+the same+}')
    // Plain-text notice preview truncates to 80 code points and runs have no double-indent blank line.
    expect(digest.text).toContain(`Samira: 👍 ${'x'.repeat(78)}...`)
    expect(digest.text).not.toContain('      \n      Retries use')
    expect(digest.text).toContain('      Retries use [-a new-] {+the same+} key.')
  })

  it('renders per-document unread counts/bell URLs, Review changes, and a single final footer in aggregate mode', () => {
    const docs: DigestDocument[] = [
      {
        name: 'Doc Alpha',
        slug: 'alpha',
        workspace_id: 'doc-a',
        url: 'https://docs.plus/alpha',
        docUnreadCount: 4,
        notificationsUrl: 'https://docs.plus/alpha#notifications',
        reviewChangesUrl: 'https://docs.plus/alpha#history?compare=since',
        channels: [],
        content_changes: {
          document_id: 'doc-a',
          since: '2026-02-16T00:00:00Z',
          fromLastLeft: true,
          sections: [{ text: 'Intro', url: 'https://docs.plus/alpha?id=intro', status: 'modified' }]
        }
      },
      {
        name: 'Doc Beta',
        slug: 'beta',
        workspace_id: 'doc-b',
        url: 'https://docs.plus/beta',
        docUnreadCount: 7,
        notificationsUrl: 'https://docs.plus/beta#notifications',
        channels: [
          {
            name: 'general',
            id: 'ch-b',
            url: 'https://docs.plus/beta?chatroom=ch-b',
            notifications: [
              {
                type: 'mention',
                sender_name: 'Sam',
                message_preview: 'Ping on beta',
                action_url: 'https://docs.plus/beta?chatroom=ch-b',
                created_at: '2026-02-17T08:00:00Z'
              }
            ]
          }
        ]
      }
    ]

    const digest = buildDigestEmail({
      recipientName: 'Alex',
      frequency: 'daily',
      documents: docs,
      periodEnd: '2026-02-17T00:00:00Z'
    })

    expect(digest.subject).toBe('Your daily digest — 2 documents (1 section changed, 1 message)')
    expect(digest.html).toContain('https://docs.plus/alpha#notifications')
    expect(digest.html).toContain('https://docs.plus/beta#notifications')
    expect(digest.html).toContain('>4</a>')
    expect(digest.html).toContain('>7</a>')
    expect(digest.html).toContain('https://docs.plus/alpha#history?compare=since')
    expect(digest.html).toContain('Review changes')
    expect(digest.html.match(/Manage preferences/g)?.length).toBe(1)
    expect(digest.text).toContain('Review changes: https://docs.plus/alpha#history?compare=since')
  })

  it('fits both section-heavy and channel-only digests under 90 KB in <= 9 HTML-only renders while keeping changed headings', () => {
    const capBytes = 90 * 1024
    const effectiveCap = Math.floor(capBytes * DIGEST_QP_HEADROOM_RATIO)

    // 1. Section-heavy digest (~140 KB raw): 20 changed sections with 8 chats each + long context runs
    const sectionHeavyDocs: DigestDocument[] = [
      {
        name: 'Large Spec',
        slug: 'large-spec',
        workspace_id: 'large-1',
        url: 'https://docs.plus/large-spec',
        channels: [],
        content_changes: {
          document_id: 'large-1',
          since: '2026-02-16T00:00:00Z',
          fromLastLeft: true,
          sections: Array.from({ length: 20 }, (_, sIdx) => ({
            text: `Changed Section ${sIdx + 1}`,
            url: `https://docs.plus/large-spec?id=s${sIdx + 1}`,
            status: 'modified' as const,
            tocId: `s${sIdx + 1}`,
            runs: [
              { kind: 'added' as const, text: `Edit ${sIdx + 1}` },
              {
                kind: 'same' as const,
                text: ` stays. ${'extra trailing context words '.repeat(80)}`
              }
            ],
            chats: Array.from({ length: 8 }, (_, cIdx) => ({
              type: 'message' as const,
              sender_name: `User ${cIdx}`,
              message_preview: `Discussion message ${sIdx}-${cIdx} about rollout details and checks.`,
              action_url: `https://docs.plus/large-spec?chatroom=s${sIdx + 1}`,
              created_at: new Date(Date.UTC(2026, 1, 16, sIdx, cIdx, 0)).toISOString()
            }))
          }))
        }
      }
    ]

    let sectionRenders = 0
    const sectionParams = {
      recipientName: 'Alex',
      frequency: 'daily' as const,
      documents: sectionHeavyDocs,
      periodEnd: '2026-02-17T00:00:00Z'
    }
    const fittedSections = fitDigestDocumentsCore(sectionParams, capBytes, (docs) => {
      sectionRenders++
      return prepareDigest({ ...sectionParams, documents: docs })
    })
    const sectionOut = buildDigestEmail({ ...sectionParams, maxBytes: capBytes })
    const sectionParity = buildDigestEmail({
      ...sectionParams,
      documents: fittedSections.documents
    })
    expect(sectionRenders).toBeLessThanOrEqual(DIGEST_FIT_MAX_RENDERS)
    expect(fittedSections.prepared.html).toBe(sectionOut.html)
    expect(fittedSections.prepared.subject).toBe(sectionOut.subject)
    expect(sectionOut).toEqual(sectionParity)
    expect(Buffer.byteLength(sectionOut.html, 'utf8')).toBeLessThanOrEqual(effectiveCap)
    // Every changed heading survives
    for (let i = 1; i <= 20; i++) {
      expect(sectionOut.html).toContain(`Changed Section ${i}`)
    }

    // 2. Channel-only digest (~140 KB raw): 50 channels x 6 notices each, zero content_changes
    const channelOnlyDocs: DigestDocument[] = [
      {
        name: 'Busy Chat Pad',
        slug: 'busy-chat',
        workspace_id: 'busy-1',
        url: 'https://docs.plus/busy-chat',
        channels: Array.from({ length: 50 }, (_, chIdx) => ({
          name: `channel-${chIdx + 1}`,
          id: `ch-${chIdx + 1}`,
          url: `https://docs.plus/busy-chat?chatroom=ch-${chIdx + 1}`,
          notifications: Array.from({ length: 6 }, (_, nIdx) => ({
            type: 'mention' as const,
            sender_name: `Member ${nIdx + 1}`,
            message_preview: `Notice ${chIdx}-${nIdx}: reviewing deployment checklist item carefully.`,
            action_url: `https://docs.plus/busy-chat?chatroom=ch-${chIdx + 1}`,
            created_at: new Date(
              Date.UTC(2026, 1, 16, Math.floor(chIdx / 3), nIdx, 0)
            ).toISOString()
          }))
        }))
      }
    ]

    let channelRenders = 0
    const channelParams = {
      recipientName: 'Alex',
      frequency: 'daily' as const,
      documents: channelOnlyDocs,
      periodEnd: '2026-02-17T00:00:00Z'
    }
    const fittedChannels = fitDigestDocumentsCore(channelParams, capBytes, (docs) => {
      channelRenders++
      return prepareDigest({ ...channelParams, documents: docs })
    })
    const channelOut = buildDigestEmail({ ...channelParams, maxBytes: capBytes })
    const channelParity = buildDigestEmail({
      ...channelParams,
      documents: fittedChannels.documents
    })
    expect(channelRenders).toBeLessThanOrEqual(DIGEST_FIT_MAX_RENDERS)
    expect(fittedChannels.prepared.html).toBe(channelOut.html)
    expect(channelOut).toEqual(channelParity)
    expect(Buffer.byteLength(channelOut.html, 'utf8')).toBeLessThanOrEqual(effectiveCap)

    // 3. Within-budget digest runs exactly 1 render; un-fittable 1-byte cap stays <= 9 renders with 0 trailing re-render.
    let smallRenders = 0
    const fittedSmall = fitDigestDocumentsCore(DIGEST_PARAMS, capBytes, (docs) => {
      smallRenders++
      return prepareDigest({ ...DIGEST_PARAMS, documents: docs })
    })
    expect(smallRenders).toBe(1)
    expect(buildDigestEmail({ ...DIGEST_PARAMS, maxBytes: capBytes }).html).toBe(
      fittedSmall.prepared.html
    )

    let unfittableRenders = 0
    const fittedUnfittable = fitDigestDocumentsCore(channelParams, 1, (docs) => {
      unfittableRenders++
      return prepareDigest({ ...channelParams, documents: docs })
    })
    expect(unfittableRenders).toBeLessThanOrEqual(DIGEST_FIT_MAX_RENDERS)
    expect(buildDigestEmail({ ...channelParams, maxBytes: 1 }).html).toBe(
      fittedUnfittable.prepared.html
    )
  })

  it('supports Pad title in getEmailSubject, explicit year override, and unsubscribe.eta noindex/dark well/undo form', () => {
    expect(getEmailSubject('mention', 'Maya', 'Roadmap')).toBe('Maya mentioned you in Roadmap')
    expect(getEmailSubject('content_change', '', 'Roadmap')).toBe('Roadmap changed')

    const pinnedYear = renderNotificationEmail({ ...NOTIFICATION_PARAMS, year: 2024 })
    expect(pinnedYear).toContain('&copy; 2024 docs.plus')

    const unsubDone = renderUnsubscribePage({
      title: 'Unfollowed document',
      message: 'Digests stopped for this document.',
      email: 'a***@example.com',
      undoToken: 'abc.def',
      showHomeLink: true
    })
    expect(unsubDone).toContain('<meta name="robots" content="noindex, nofollow">')
    expect(unsubDone).toContain('background: #070d18;')
    expect(unsubDone).toContain('action="?token=abc.def"')
    expect(unsubDone).toContain('>Undo</button>')

    const unsubConfirm = renderUnsubscribePage({
      title: 'Switch to weekly digests?',
      message: 'Change your email digest schedule to weekly.',
      confirm: true,
      confirmLabel: 'Switch to weekly',
      warning: 'Weekly mode also batches chat notification emails into your weekly digest.'
    })
    expect(unsubConfirm).toContain('>Switch to weekly</button>')
    expect(unsubConfirm).toContain('Weekly mode also batches chat notification emails')
  })

  it('enforces trusted avatar hosts in safeAvatarSrc and rendered email templates', () => {
    const prodSupabase = 'https://tglymsfloxmouzjuoycu.supabase.co'
    const localSupabase = 'http://localhost:54321'
    const googleAvatar = 'https://lh3.googleusercontent.com/a/foo'
    const storageAvatar = `${prodSupabase}/storage/v1/object/public/user_avatars/abc.png`
    const localAvatar = `${localSupabase}/storage/v1/object/public/user_avatars/abc.png`

    expect(safeAvatarSrc(googleAvatar, prodSupabase)).toBe(googleAvatar)
    expect(safeAvatarSrc(storageAvatar, prodSupabase)).toBe(storageAvatar)
    expect(safeAvatarSrc(localAvatar, localSupabase)).toBe(localAvatar)
    expect(safeAvatarSrc(localAvatar, prodSupabase)).toBeUndefined()
    expect(safeAvatarSrc(storageAvatar, undefined)).toBeUndefined()

    const blocked: unknown[] = [
      null,
      undefined,
      '',
      'https://lh3.googleusercontent.com.evil.test/x.png',
      'https://evil-lh3.googleusercontent.com/x.png',
      'https://lh3.googleusercontent.com@evil.test/x.png',
      'https://evil.test@lh3.googleusercontent.com/x.png',
      'https://lh3.googleusercontent.com:8443/x.png',
      'http://lh3.googleusercontent.com/x.png',
      `${prodSupabase}/storage/v1/object/public/media/x.png`,
      `${prodSupabase}/storage/v1/object/public/user_avatars/`,
      `${prodSupabase}/storage/v1/object/public/user_avatars/../media/x.png`,
      `${prodSupabase}/storage/v1/object/public/user_avatars/%2e%2e/media/x.png`,
      `${prodSupabase}/storage/v1/object/public/user_avatars/a%2f..%2fmedia/x.png`,
      `${prodSupabase}/storage/v1/object/public/user_avatars/..%5cmedia%5cx.png`,
      `${prodSupabase}/storage/v1/object/public/user_avatars/..\\media\\x.png`,
      `${prodSupabase}/storage/v1/object/public/user_avatars//abc.png`,
      'javascript:alert(1)',
      'javascript://lh3.googleusercontent.com/x.png',
      'ftp://lh3.googleusercontent.com/x.png',
      'data:image/svg+xml,<svg/>',
      'data:text/plain,https://lh3.googleusercontent.com/x.png',
      'https://tracker.evil.test/pixel.png'
    ]
    for (const candidate of blocked) {
      expect(safeAvatarSrc(candidate, prodSupabase)).toBeUndefined()
    }

    expect(avatar('Ada', googleAvatar, 36, prodSupabase)).toContain(`src="${googleAvatar}"`)
    expect(avatar('Ada', storageAvatar, 36, prodSupabase)).toContain(`src="${storageAvatar}"`)
    expect(avatar('Ada', 'https://tracker.evil.test/pixel.png', 36, prodSupabase)).not.toContain(
      '<img'
    )

    const notifUntrusted = renderNotificationEmail({
      ...NOTIFICATION_PARAMS,
      senderAvatarUrl: 'https://tracker.evil.test/pixel.png',
      supabaseUrl: prodSupabase
    })
    expect(notifUntrusted).not.toContain('tracker.evil.test')

    const notifTrusted = renderNotificationEmail({
      ...NOTIFICATION_PARAMS,
      senderAvatarUrl: storageAvatar,
      supabaseUrl: prodSupabase
    })
    expect(notifTrusted).toContain(`src="${storageAvatar}"`)

    const newDocUntrusted = renderNewDocumentEmail({
      ...NEW_DOC_PARAMS,
      creatorAvatarUrl: 'https://tracker.evil.test/pixel.png',
      supabaseUrl: prodSupabase
    })
    expect(newDocUntrusted).not.toContain('tracker.evil.test')

    const newDocTrusted = renderNewDocumentEmail({
      ...NEW_DOC_PARAMS,
      creatorAvatarUrl: googleAvatar,
      supabaseUrl: prodSupabase
    })
    expect(newDocTrusted).toContain(`src="${googleAvatar}"`)

    const digest = buildDigestEmail({
      ...DIGEST_PARAMS,
      recipientAvatarUrl: googleAvatar,
      supabaseUrl: prodSupabase,
      documents: [
        {
          ...DIGEST_PARAMS.documents[0]!,
          channels: [
            {
              ...DIGEST_PARAMS.documents[0]!.channels[0]!,
              notifications: [
                {
                  ...DIGEST_PARAMS.documents[0]!.channels[0]!.notifications[0]!,
                  sender_avatar_url: 'https://tracker.evil.test/pixel.png'
                },
                {
                  ...DIGEST_PARAMS.documents[0]!.channels[0]!.notifications[1]!,
                  sender_avatar_url: storageAvatar
                }
              ]
            }
          ]
        }
      ]
    })
    expect(digest.html).not.toContain('tracker.evil.test')
    expect(digest.html).toContain(`src="${storageAvatar}"`)
    expect(digest.html).toContain(`class="dp-reader-avatar"><img src="${googleAvatar}"`)

    const untrustedRecipient = buildDigestEmail({
      ...DIGEST_PARAMS,
      recipientAvatarUrl: 'https://tracker.evil.test/reader.png',
      supabaseUrl: prodSupabase
    })
    expect(untrustedRecipient.html).not.toContain('tracker.evil.test')
    expect(untrustedRecipient.html).toContain('class="dp-reader-avatar"><table role="presentation"')
  })
})

describe('buildDocumentInviteEmail', () => {
  it('renders pending invitation HTML, plain text, role label, note, and expiry', () => {
    const email = buildDocumentInviteEmail({
      inviterName: 'Ada Lovelace',
      documentTitle: 'Launch Plan',
      role: 'edit',
      actionUrl: 'https://docs.plus/invite#dpe_sample-id.signature',
      note: 'Please review the rollout section.',
      isDirectGrant: false,
      appUrl: 'https://docs.plus',
      year: 2026
    })

    expect(email.subject).toBe('Ada Lovelace invited you to "Launch Plan"')
    expect(email.html).toContain('<!DOCTYPE html>')
    expect(email.html).toContain('Accept invitation')
    expect(email.html).toContain('Can edit')
    expect(email.html).toContain('Please review the rollout section.')
    expect(email.html).toContain('This invitation expires in 14 days.')
    expect(email.html).toContain('https://docs.plus/invite#dpe_sample-id.signature')
    expect(email.text).toContain('Access level: Can edit')
    expect(email.text).toContain(
      'Accept invitation: https://docs.plus/invite#dpe_sample-id.signature'
    )
    expect(email.text).toContain('This invitation expires in 14 days.')
    const expectedFooter =
      'You received this email because Ada Lovelace shared "Launch Plan" with you on docs.plus.'
    expect(email.html).toContain(
      'You received this email because Ada Lovelace shared &quot;Launch Plan&quot; with you on docs.plus.'
    )
    expect(email.text).toContain(expectedFooter)
  })

  it('renders direct grant share email without expiry line', () => {
    const email = buildDocumentInviteEmail({
      inviterName: 'Ada Lovelace',
      documentTitle: 'Launch Plan',
      role: 'full',
      actionUrl: 'https://docs.plus/launch-plan',
      isDirectGrant: true,
      appUrl: 'https://docs.plus',
      year: 2026
    })

    expect(email.subject).toBe('Ada Lovelace shared "Launch Plan" with you')
    expect(email.html).toContain('Open document')
    expect(email.html).toContain('Full access')
    expect(email.html).not.toContain('This invitation expires')
    expect(email.text).toContain('Open document: https://docs.plus/launch-plan')
    expect(email.text).not.toContain('This invitation expires')
  })

  it('escapes HTML in inviter name, title, and note, and filters untrusted avatars and URLs', () => {
    const prodSupabase = 'https://abc.supabase.co'
    const email = buildDocumentInviteEmail({
      inviterName: '<script>alert(1)</script>',
      inviterAvatarUrl: 'https://tracker.evil.test/pixel.png',
      documentTitle: '"><img src=x onerror=alert(1)>',
      role: 'comment',
      actionUrl: 'javascript:alert(1)',
      note: '<b>hello</b>',
      supabaseUrl: prodSupabase,
      appUrl: 'https://docs.plus',
      year: 2026
    })

    expect(email.html).not.toContain('<script>')
    expect(email.html).not.toContain('<img src=x')
    expect(email.html).not.toContain('tracker.evil.test')
    expect(email.html).not.toContain('javascript:')
    expect(email.html).toContain('href="https://docs.plus"')
    expect(email.html).toContain('&lt;b&gt;hello&lt;/b&gt;')
    expect(email.text).not.toContain('javascript:')
    expect(email.text).toContain('Accept invitation: https://docs.plus')
  })
})

describe('digest layout improvements — snippet rows, renames, Outlook dark mode, and whole-section fit', () => {
  it('splits gap-separated modified runs into distinct snippet rows in HTML and plain text', () => {
    const base = DIGEST_CHANGES_PARAMS.documents[0]!
    const digest = buildDigestEmail({
      ...DIGEST_CHANGES_PARAMS,
      documents: [
        {
          ...base,
          content_changes: {
            ...base.content_changes!,
            sections: [
              {
                text: 'Rate limiting',
                url: 'https://docs.plus/api-docs?id=rate-limiting',
                status: 'modified',
                runs: [
                  { kind: 'same', text: 'First ' },
                  { kind: 'removed', text: 'old' },
                  { kind: 'added', text: 'new' },
                  { kind: 'gap', text: '' },
                  { kind: 'same', text: 'Second ' },
                  { kind: 'added', text: 'line' }
                ]
              }
            ]
          }
        }
      ]
    })

    expect(digest.html).toContain('class="dp-text dp-snippet-sep"')
    expect(digest.html).toContain('border-top:1px dashed')
    expect(digest.html).not.toContain('border-bottom:2px solid')
    expect(digest.text).toContain('      First [-old-] {+new+}\n      …\n      Second {+line+}')
  })

  it('renders heading renames with escaped previousText and skips redundant Edited pill', () => {
    const base = DIGEST_CHANGES_PARAMS.documents[0]!
    const digest = buildDigestEmail({
      ...DIGEST_CHANGES_PARAMS,
      documents: [
        {
          ...base,
          content_changes: {
            ...base.content_changes!,
            sections: [
              {
                text: 'Access tokens',
                previousText: '<script>API keys</script>',
                url: 'https://docs.plus/api-docs?id=access-tokens',
                status: 'modified'
              },
              {
                text: 'Unchanged title',
                previousText: 'Unchanged title',
                url: 'https://docs.plus/api-docs?id=same',
                status: 'modified'
              }
            ]
          }
        }
      ]
    })

    expect(digest.html).not.toContain('<script>')
    expect(digest.html).toContain('&lt;script&gt;API keys&lt;/script&gt;</bdi></del>')
    expect(digest.html).toContain('&rarr;')
    expect(digest.html).toContain('<bdi>Access tokens</bdi></ins></a>')
    expect(digest.text).toContain('    [-<script>API keys</script>-] → {+Access tokens+}\n')
    // Equal previousText is ignored and falls back to the Edited pill.
    expect(digest.text).toContain('    Unchanged title (Edited)\n')
  })

  it('isolates Outlook [data-ogsc]/[data-ogsb] rules in a separate <style> block and gates frame CSS', () => {
    const digest = buildDigestEmail(DIGEST_CHANGES_PARAMS)
    const styleBlocks = digest.html.match(/<style type="text\/css">[\s\S]*?<\/style>/g) ?? []
    expect(styleBlocks.length).toBeGreaterThanOrEqual(2)
    expect(styleBlocks[0]).toContain('@media (prefers-color-scheme: dark)')
    expect(styleBlocks[0]).not.toContain('[data-ogsc]')
    expect(styleBlocks[0]).not.toContain('.dp-subcard')
    expect(styleBlocks[0]).not.toContain('.dp-btn')
    expect(styleBlocks[1]).toContain('body[data-ogsb]')
    expect(styleBlocks[1]).toContain('[data-ogsc] .dp-callout-added')
    expect(styleBlocks[1]).toContain('[data-ogsb] .dp-sheet')

    const notif = renderNotificationEmail(NOTIFICATION_PARAMS)
    expect(notif).not.toContain('.dp-callout-added')
    expect(notif).not.toContain('.dp-pill-added')
    expect(notif).not.toContain('.dp-status-table')
  })

  it('shrinks a >100 KB added/removed digest under 90 KB in <= 9 renders while keeping every heading', () => {
    const sections: DigestChangedSection[] = Array.from({ length: 60 }, (_, i) => ({
      text: `Section ${i + 1}`,
      url: `https://docs.plus/spec?id=s${i + 1}`,
      status: i % 2 === 0 ? 'added' : 'removed',
      runs: [
        {
          kind: i % 2 === 0 ? 'added' : 'removed',
          text: `Section ${i + 1} detailed preview 🚀 ` + 'word '.repeat(220)
        }
      ]
    }))
    const doc: DigestDocument = {
      name: 'Large Spec',
      slug: 'spec',
      url: 'https://docs.plus/spec',
      workspace_id: 'spec-1',
      channels: [],
      content_changes: {
        document_id: 'spec-1',
        since: '2026-12-01T00:00:00Z',
        fromLastLeft: true,
        sections
      }
    }

    const baseParams = {
      recipientName: 'Alex',
      frequency: 'daily' as const,
      documents: [doc],
      periodEnd: '2026-12-02T09:00:00Z',
      appUrl: 'https://docs.plus',
      year: 2026
    }
    const unfitted = buildDigestEmail(baseParams)
    expect(Buffer.byteLength(unfitted.html, 'utf8')).toBeGreaterThan(100 * 1024)

    const maxBytes = 90 * 1024
    let renders = 0
    const { prepared } = fitDigestDocumentsCore(baseParams, maxBytes, (docs) => {
      renders++
      return prepareDigest({ ...baseParams, documents: docs })
    })

    expect(renders).toBeLessThanOrEqual(DIGEST_FIT_MAX_RENDERS)
    expect(Buffer.byteLength(prepared.html, 'utf8')).toBeLessThanOrEqual(
      Math.floor(maxBytes * DIGEST_QP_HEADROOM_RATIO)
    )
    expect(prepared.html).not.toContain('\ufffd')
    for (let i = 1; i <= 60; i++) {
      expect(prepared.html).toContain(`Section ${i}`)
    }
  })

  it('keeps binary search monotonic when firstSentence would split a 1-row paragraph into a larger table, resets per gap, and ignores whitespace-only runs', () => {
    const sections: DigestChangedSection[] = Array.from({ length: 15 }, (_, i) => ({
      text: `Rule ${i + 1}`,
      url: `https://docs.plus/rules?id=r${i + 1}`,
      status: 'modified',
      runs: [
        { kind: 'added', text: `A${i}` },
        { kind: 'same', text: '. Extra.' },
        { kind: 'added', text: `B${i}` }
      ]
    }))
    const chats = Array.from({ length: 5 }, (_, i) => ({
      type: 'mention' as const,
      sender_name: `User ${i}`,
      message_preview: `Check rule ${i} `.repeat(6),
      action_url: 'https://docs.plus/rules?chatroom=general',
      created_at: new Date(Date.UTC(2026, 11, 1, 8, i)).toISOString()
    }))
    const baseDoc: DigestDocument = {
      name: 'Rules',
      slug: 'rules',
      url: 'https://docs.plus/rules',
      workspace_id: 'rules-1',
      channels: [
        {
          name: 'general',
          id: 'general',
          url: 'https://docs.plus/rules?chatroom=general',
          notifications: chats
        }
      ],
      content_changes: {
        document_id: 'rules-1',
        since: '2026-12-01T00:00:00Z',
        fromLastLeft: true,
        sections
      }
    }
    const baseParams = {
      recipientName: 'Alex',
      frequency: 'daily' as const,
      documents: [baseDoc],
      periodEnd: '2026-12-02T09:00:00Z',
      appUrl: 'https://docs.plus',
      year: 2026
    }

    const noChatsHtml = prepareDigest({
      ...baseParams,
      documents: [{ ...baseDoc, channels: [] }]
    }).html
    const noChatsBytes = Buffer.byteLength(noChatsHtml, 'utf8')
    const maxBytes = Math.ceil((noChatsBytes + 400) / DIGEST_QP_HEADROOM_RATIO)

    const fitted = fitDigestDocuments(baseParams, maxBytes)
    // Dropping chats fits cleanly without destroying any of the 15 section diffs.
    expect(fitted[0]!.channels).toHaveLength(0)
    expect(fitted[0]!.content_changes?.sections?.every((s) => (s.runs?.length ?? 0) > 0)).toBe(true)

    // Whitespace-only runs collapse to empty (Edited pill shown) and emptied heading drops rename arrow.
    const edgeMail = buildDigestEmail({
      ...baseParams,
      documents: [
        {
          ...baseDoc,
          channels: [],
          content_changes: {
            document_id: 'rules-1',
            since: '2026-12-01T00:00:00Z',
            fromLastLeft: true,
            sections: [
              {
                text: 'Blank runs',
                url: 'https://docs.plus/rules?id=blank',
                status: 'modified',
                runs: [{ kind: 'same', text: '   ' }]
              },
              {
                text: '   ',
                previousText: 'Cleared title',
                url: 'https://docs.plus/rules?id=cleared',
                status: 'modified'
              }
            ]
          }
        }
      ]
    })
    expect(edgeMail.html).toContain('<bdi>Blank runs</bdi></a> <span class="dp-pill-neutral"')
    expect(edgeMail.html).not.toContain('Cleared title</bdi></del>')
    expect(edgeMail.html).toContain('<bdi>Untitled heading</bdi></a>')

    // Invalid maxBytes returns documents untouched instead of stripping the whole digest.
    expect(fitDigestDocuments(baseParams, Number.NaN)).toHaveLength(1)
    expect(fitDigestDocuments(baseParams, 0)).toHaveLength(1)
  })
})
