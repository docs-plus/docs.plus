import type { TMsgRow } from '@types'

import {
  ARCHIVE_LINK_AGE_MS,
  hasSubstantiveMessageText,
  type MessageActionSurfaceEnv,
  type MessageActionViewer,
  RECENT_EDIT_WINDOW_MS,
  resolveHoverDensityTier,
  resolveMessageActions
} from './messageActions'

const NOW = Date.parse('2026-12-08T12:00:00.000Z')

const makeMessage = (overrides: Partial<TMsgRow> = {}): TMsgRow =>
  ({
    id: 'msg-1',
    channel_id: 'ch-1',
    user_id: 'author-1',
    content: 'This decision should be captured in the spec.',
    html: '<p>This decision should be captured in the spec.</p>',
    created_at: new Date(NOW - 2 * 60 * 1000).toISOString(),
    deleted_at: null,
    medias: null,
    metadata: null,
    type: 'text',
    seq: 10,
    status: 'sent',
    is_bookmarked: false,
    ...overrides
  }) as unknown as TMsgRow

const makeViewer = (overrides: Partial<MessageActionViewer> = {}): MessageActionViewer => ({
  userId: 'viewer-1',
  isChannelMember: true,
  canComment: true,
  editingLocked: false,
  ...overrides
})

const makeEnv = (overrides: Partial<MessageActionSurfaceEnv> = {}): MessageActionSurfaceEnv => ({
  surface: 'docked',
  feedWidthPx: 720,
  isFullChat: true,
  canCopyToDoc: true,
  peerReadSeq: 0,
  nowMs: NOW,
  ...overrides
})

describe('resolveHoverDensityTier', () => {
  it('forces compact on floating cards regardless of width', () => {
    expect(resolveHoverDensityTier('floating', 600)).toBe('compact')
    expect(resolveHoverDensityTier('floating', 328)).toBe('compact')
  })

  it('classifies docked widths into compact, standard, and wide', () => {
    expect(resolveHoverDensityTier('docked', 360)).toBe('compact')
    expect(resolveHoverDensityTier('docked', 379)).toBe('compact')
    expect(resolveHoverDensityTier('docked', 380)).toBe('standard')
    expect(resolveHoverDensityTier('docked', 519)).toBe('standard')
    expect(resolveHoverDensityTier('docked', 520)).toBe('wide')
    expect(resolveHoverDensityTier('docked', null)).toBe('standard')
  })
})

describe('hasSubstantiveMessageText', () => {
  it('rejects short chatter and accepts long copy, URLs, or rich HTML', () => {
    expect(hasSubstantiveMessageText('ok')).toBe(false)
    expect(hasSubstantiveMessageText('thanks!')).toBe(false)
    expect(hasSubstantiveMessageText('This decision should be captured in the spec.')).toBe(true)
    expect(hasSubstantiveMessageText('https://docs.plus')).toBe(true)
    expect(hasSubstantiveMessageText('fix', '<p><code>foo()</code></p>')).toBe(true)
  })
})

describe('resolveMessageActions', () => {
  it('disables menu and hover actions on pending, failed, and deleted rows', () => {
    for (const patch of [
      { status: 'pending' as const },
      { status: 'failed' as const },
      { deleted_at: new Date(NOW).toISOString() }
    ]) {
      const { capabilities, menuIds, hoverPlan } = resolveMessageActions(
        makeMessage(patch),
        makeViewer(),
        makeEnv()
      )
      expect(capabilities.actionable).toBe(false)
      expect(menuIds).toEqual([])
      expect(hoverPlan.enabled).toBe(false)
      expect(hoverPlan.primaryActions).toEqual([])
      expect(hoverPlan.contextualActions).toEqual([])
      expect(hoverPlan.overflowIds).toEqual([])
      expect(hoverPlan.showOverflowMenu).toBe(false)
    }
  })

  it('enforces one unified gate across menus and hover for signed-out readers and non-members', () => {
    const mediaMsg = makeMessage({
      medias: [{ url: 'img.png', type: 'image', name: 'img.png' }] as never
    })

    const signedOut = resolveMessageActions(
      mediaMsg,
      makeViewer({ userId: null, isChannelMember: false, canComment: false, editingLocked: true }),
      makeEnv({ canCopyToDoc: false })
    )
    expect(signedOut.menuIds).toEqual(['copy-link', 'download'])
    expect(signedOut.hoverPlan.primaryActions).toEqual([])
    expect(signedOut.hoverPlan.contextualActions).toEqual(['download', 'copy-link'])
    expect(signedOut.hoverPlan.overflowIds).toEqual([])
    expect(signedOut.hoverPlan.showOverflowMenu).toBe(false)

    const nonMember = resolveMessageActions(
      mediaMsg,
      makeViewer({
        userId: 'author-1',
        isChannelMember: false,
        canComment: true,
        editingLocked: true
      }),
      makeEnv({ canCopyToDoc: false })
    )
    expect(nonMember.capabilities.canEngage).toBe(false)
    expect(nonMember.capabilities.canEdit).toBe(false)
    expect(nonMember.capabilities.canDelete).toBe(false)
    expect(nonMember.menuIds).toEqual(['copy-link', 'download', 'bookmark'])
  })

  it('promotes Edit for owner messages within 15 minutes (with skew) and demotes after', () => {
    const owner = makeViewer({ userId: 'author-1' })

    const fresh = resolveMessageActions(makeMessage(), owner, makeEnv()).hoverPlan
    expect(fresh.contextualActions).toEqual(['edit', 'copy-to-doc'])
    expect(fresh.overflowIds).not.toContain('edit')
    expect(fresh.overflowIds).not.toContain('copy-to-doc')
    expect(fresh.overflowIds).toContain('delete')

    const skewed = resolveMessageActions(
      makeMessage({ created_at: new Date(NOW + 30_000).toISOString() }),
      owner,
      makeEnv()
    ).hoverPlan
    expect(skewed.contextualActions[0]).toBe('edit')

    const older = resolveMessageActions(
      makeMessage({ created_at: new Date(NOW - RECENT_EDIT_WINDOW_MS - 1_000).toISOString() }),
      owner,
      makeEnv()
    ).hoverPlan
    expect(older.contextualActions).toEqual(['copy-to-doc', 'bookmark'])
    expect(older.overflowIds).toContain('edit')
  })

  it('promotes Download on media and View in doc + Bookmark on bookmarked comments in Full Chat', () => {
    const media = resolveMessageActions(
      makeMessage({
        medias: [
          { url: 'a.png', type: 'image', name: 'a.png' },
          { url: 'b.png', type: 'image', name: 'b.png' }
        ] as never
      }),
      makeViewer(),
      makeEnv()
    ).hoverPlan
    expect(media.contextualActions).toEqual(['download', 'copy-to-doc'])
    expect(media.overflowIds).toEqual(['copy-link', 'bookmark', 'reply-in-thread'])

    const commentMsg = makeMessage({
      type: 'comment',
      is_bookmarked: true,
      metadata: {
        comment: {
          v: 1,
          kind: 'text',
          heading_id: 'h-1',
          content: 'hello'
        }
      }
    })
    const commentInFull = resolveMessageActions(
      commentMsg,
      makeViewer(),
      makeEnv({ isFullChat: true })
    ).hoverPlan
    expect(commentInFull.contextualActions).toEqual(['view-in-doc', 'bookmark'])
    expect(commentInFull.overflowIds).toEqual(['copy-link', 'copy-to-doc', 'reply-in-thread'])

    const commentInDock = resolveMessageActions(
      commentMsg,
      makeViewer(),
      makeEnv({ isFullChat: false })
    ).hoverPlan
    expect(commentInDock.contextualActions).toEqual(['bookmark'])
  })

  it('suppresses Copy to doc on short or emoji-only rows and promotes Copy link for archive messages', () => {
    const shortFresh = resolveMessageActions(
      makeMessage({ content: 'ok', html: '<p>ok</p>' }),
      makeViewer(),
      makeEnv()
    ).hoverPlan
    expect(shortFresh.contextualActions).toEqual(['bookmark'])

    const emojiOnly = resolveMessageActions(
      makeMessage({ content: '👍', html: '<p>👍</p>' }),
      makeViewer(),
      makeEnv()
    ).hoverPlan
    expect(emojiOnly.contextualActions).toEqual(['bookmark'])

    const archiveShort = resolveMessageActions(
      makeMessage({
        content: 'ok',
        html: '<p>ok</p>',
        created_at: new Date(NOW - ARCHIVE_LINK_AGE_MS - 10_000).toISOString()
      }),
      makeViewer(),
      makeEnv()
    ).hoverPlan
    expect(archiveShort.contextualActions).toEqual(['bookmark', 'copy-link'])
    expect(archiveShort.overflowIds).not.toContain('copy-link')
  })

  it('adapts contextual slot counts across wide, standard, and compact tiers', () => {
    const owner = makeViewer({ userId: 'author-1' })

    const wide = resolveMessageActions(
      makeMessage(),
      owner,
      makeEnv({ feedWidthPx: 720 })
    ).hoverPlan
    expect(wide.tier).toBe('wide')
    expect(wide.contextualActions).toEqual(['edit', 'copy-to-doc'])

    const standard = resolveMessageActions(
      makeMessage(),
      owner,
      makeEnv({ feedWidthPx: 420 })
    ).hoverPlan
    expect(standard.tier).toBe('standard')
    expect(standard.contextualActions).toEqual(['edit'])

    const compact = resolveMessageActions(
      makeMessage(),
      owner,
      makeEnv({ surface: 'floating', feedWidthPx: 328 })
    ).hoverPlan
    expect(compact.tier).toBe('compact')
    expect(compact.contextualActions).toEqual(['edit'])
    expect(compact.primaryActions).toEqual(['add-reaction', 'reply'])
  })

  it('keeps overflow menu when read receipts apply and guarantees exact partition with zero delete promotion', () => {
    const signedInReadOnlySeen = resolveMessageActions(
      makeMessage({ seq: 5 }),
      makeViewer({ canComment: false, editingLocked: true }),
      makeEnv({ canCopyToDoc: false, peerReadSeq: 10 })
    ).hoverPlan
    expect(signedInReadOnlySeen.contextualActions).toEqual(['bookmark', 'copy-link'])
    expect(signedInReadOnlySeen.overflowIds).toEqual([])
    expect(signedInReadOnlySeen.showOverflowMenu).toBe(true)

    const ownerMediaBookmarked = resolveMessageActions(
      makeMessage({
        is_bookmarked: true,
        medias: [{ url: 'a.png', type: 'image', name: 'a.png' }] as never
      }),
      makeViewer({ userId: 'author-1' }),
      makeEnv()
    ).hoverPlan
    const overlap = ownerMediaBookmarked.overflowIds.filter((id) =>
      (ownerMediaBookmarked.contextualActions as string[]).includes(id)
    )
    expect(overlap).toEqual([])
    expect(ownerMediaBookmarked.contextualActions).not.toContain('delete')
    expect(ownerMediaBookmarked.overflowIds).toContain('delete')
  })

  it('enforces #832 chat host moderation permissions for Owner and Full access without targeting the Owner', () => {
    const publicModerator = makeViewer({
      userId: 'mod-1',
      canModerate: true,
      documentOwnerId: 'doc-owner',
      generalAccess: 'edit'
    })

    // Non-owner message on public doc -> Delete message + Remove from chat in menu (never promoted to hover bar).
    const peerResult = resolveMessageActions(
      makeMessage({ user_id: 'chatter-1' }),
      publicModerator,
      makeEnv()
    )
    expect(peerResult.capabilities.canEdit).toBe(false)
    expect(peerResult.capabilities.canDelete).toBe(true)
    expect(peerResult.capabilities.canModerateDelete).toBe(true)
    expect(peerResult.capabilities.canBanFromChat).toBe(true)
    expect(peerResult.menuIds).toContain('delete')
    expect(peerResult.menuIds).toContain('remove-from-chat')
    expect(peerResult.hoverPlan.contextualActions).not.toContain('delete')
    expect(peerResult.hoverPlan.overflowIds).toContain('delete')
    expect(peerResult.hoverPlan.overflowIds).toContain('remove-from-chat')

    // On Invite only doc, moderator can delete message but ban-from-chat is omitted (grant removal is used).
    const inviteMod = resolveMessageActions(
      makeMessage({ user_id: 'chatter-1' }),
      { ...publicModerator, generalAccess: 'invite' },
      makeEnv()
    )
    expect(inviteMod.capabilities.canDelete).toBe(true)
    expect(inviteMod.capabilities.canBanFromChat).toBe(false)
    expect(inviteMod.menuIds).toContain('delete')
    expect(inviteMod.menuIds).not.toContain('remove-from-chat')

    // Full access cannot moderate the document Owner's messages.
    const ownerMsg = resolveMessageActions(
      makeMessage({ user_id: 'doc-owner' }),
      publicModerator,
      makeEnv()
    )
    expect(ownerMsg.capabilities.canDelete).toBe(false)
    expect(ownerMsg.capabilities.canModerateDelete).toBe(false)
    expect(ownerMsg.capabilities.canBanFromChat).toBe(false)

    // Notification rows and ownerless Open documents never expose host moderation.
    const notifMsg = resolveMessageActions(
      makeMessage({ user_id: 'chatter-1', type: 'notification' }),
      publicModerator,
      makeEnv()
    )
    expect(notifMsg.capabilities.canModerateDelete).toBe(false)
    expect(notifMsg.capabilities.canBanFromChat).toBe(false)

    const openDocMod = resolveMessageActions(
      makeMessage({ user_id: 'chatter-1' }),
      { ...publicModerator, documentOwnerId: null },
      makeEnv()
    )
    expect(openDocMod.capabilities.canModerateDelete).toBe(false)
    expect(openDocMod.capabilities.canBanFromChat).toBe(false)
  })
})
