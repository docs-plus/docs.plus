import { describe, expect, it } from 'bun:test'

import {
  buildAccessRequestEmail,
  buildAccessRequestOutcomeEmail,
  buildOwnershipTransferEmail,
  buildOwnershipTransferStatusEmail,
  LEGAL_OPERATOR,
  LEGAL_POSTAL_ADDRESS
} from '../../index'

describe('access request email templates', () => {
  it('renders manager request email with escaped note, role, safe URL, and legal footer', () => {
    const email = buildAccessRequestEmail({
      requesterName: 'Ada Lovelace',
      requesterEmail: 'ada@example.com',
      documentTitle: 'Q4 <Roadmap>',
      requestedRole: 'edit',
      actionUrl: 'https://docs.plus/q4-roadmap#share',
      note: 'Need to update <milestone> dates',
      appUrl: 'https://docs.plus',
      year: 2026
    })

    expect(email.subject).toBe('Ada Lovelace requested edit access to "Q4 <Roadmap>"')
    expect(email.html).toContain('Requested access:')
    expect(email.html).toContain('Can edit')
    expect(email.html).toContain('ada@example.com')
    expect(email.html).toContain('Need to update &lt;milestone&gt; dates')
    expect(email.html).toContain('href="https://docs.plus/q4-roadmap#share"')
    expect(email.html).toContain(LEGAL_POSTAL_ADDRESS)
    expect(email.text).toContain('Requested access: Can edit')
    expect(email.text).toContain('Review request: https://docs.plus/q4-roadmap#share')
    expect(email.text).toContain(`${LEGAL_OPERATOR}, ${LEGAL_POSTAL_ADDRESS}`)
  })

  it('falls back to appUrl when actionUrl is not http(s)', () => {
    const email = buildAccessRequestEmail({
      requesterName: 'Ada',
      documentTitle: 'Spec',
      requestedRole: 'comment',
      actionUrl: 'javascript:alert(1)',
      appUrl: 'https://docs.plus'
    })

    expect(email.html).not.toContain('javascript:')
    expect(email.html).toContain('href="https://docs.plus"')
    expect(email.text).toContain('Review request: https://docs.plus')
  })

  it('renders approved and declined outcome emails cleanly', () => {
    const approved = buildAccessRequestOutcomeEmail({
      outcome: 'approved',
      documentTitle: 'Design Notes',
      grantedRole: 'edit',
      responderName: 'Grace',
      actionUrl: 'https://docs.plus/design-notes',
      appUrl: 'https://docs.plus',
      year: 2026
    })

    expect(approved.subject).toBe('Grace approved your access to "Design Notes"')
    expect(approved.html).toContain('Access level:')
    expect(approved.html).toContain('Can edit')
    expect(approved.html).toContain('Open document')
    expect(approved.html).toContain('href="https://docs.plus/design-notes"')
    expect(approved.text).toContain('Access level: Can edit')
    expect(approved.text).toContain('Open document: https://docs.plus/design-notes')

    const declined = buildAccessRequestOutcomeEmail({
      outcome: 'declined',
      documentTitle: 'Private Plan',
      cooldownDays: 7,
      appUrl: 'https://docs.plus',
      year: 2026
    })

    expect(declined.subject).toBe('Your access request for "Private Plan" was declined')
    expect(declined.html).toContain('You can request access again in 7 days.')
    expect(declined.html).not.toContain('Open document')
    expect(declined.text).toContain('You can request access again in 7 days.')
    expect(declined.text).not.toContain('Open document:')
  })
})

describe('ownership transfer email templates', () => {
  it('preserves the /invite#dpt_ fragment in both HTML and plain text and defaults to 7 days', () => {
    const transferUrl = 'https://docs.plus/invite#dpt_12345.sig_abcDEF-123'
    const email = buildOwnershipTransferEmail({
      fromOwnerName: 'Grace Hopper',
      documentTitle: 'Compiler Spec',
      actionUrl: transferUrl,
      recipientEmail: 'ada@example.com',
      appUrl: 'https://docs.plus',
      year: 2026
    })

    expect(email.subject).toBe('Grace Hopper wants to transfer ownership of "Compiler Spec" to you')
    expect(email.html).toContain(`href="${transferUrl}"`)
    expect(email.html).toContain('Sign in with')
    expect(email.html).toContain('ada@example.com')
    expect(email.html).toContain('This transfer offer expires in 7 days.')
    expect(email.html).toContain(LEGAL_POSTAL_ADDRESS)
    expect(email.text).toContain(`Review transfer: ${transferUrl}`)
    expect(email.text).toContain('Sign in with ada@example.com to accept or decline.')
    expect(email.text).toContain('This transfer offer expires in 7 days.')
  })

  it('renders accepted, declined, and cancelled ownership transfer status emails', () => {
    const accepted = buildOwnershipTransferStatusEmail({
      status: 'accepted',
      actorName: 'Ada',
      documentTitle: 'Compiler Spec',
      actionUrl: 'https://docs.plus/compiler-spec',
      appUrl: 'https://docs.plus',
      year: 2026
    })
    expect(accepted.subject).toBe('Ada accepted ownership of "Compiler Spec"')
    expect(accepted.html).toContain('You now have Full access to &quot;Compiler Spec&quot;.')
    expect(accepted.html).toContain('href="https://docs.plus/compiler-spec"')
    expect(accepted.text).toContain('You now have Full access to "Compiler Spec".')

    const declined = buildOwnershipTransferStatusEmail({
      status: 'declined',
      actorName: 'Ada',
      documentTitle: 'Compiler Spec',
      actionUrl: 'https://docs.plus/compiler-spec',
      appUrl: 'https://docs.plus',
      year: 2026
    })
    expect(declined.subject).toBe('Ada declined ownership of "Compiler Spec"')
    expect(declined.html).toContain('You remain the owner of &quot;Compiler Spec&quot;.')
    expect(declined.text).toContain('You remain the owner of "Compiler Spec".')

    const cancelled = buildOwnershipTransferStatusEmail({
      status: 'cancelled',
      actorName: 'Grace',
      documentTitle: 'Compiler Spec',
      appUrl: 'https://docs.plus',
      year: 2026
    })
    expect(cancelled.subject).toBe('Grace cancelled the ownership transfer for "Compiler Spec"')
    expect(cancelled.html).toContain(
      'This transfer offer is no longer active. No action is needed.'
    )
    expect(cancelled.html).not.toContain('Open document')
    expect(cancelled.text).not.toContain('Open document:')
  })
})
