import {
  MAX_SLUG_LENGTH,
  normalizeLinkNameInput,
  sanitizeDocumentSlug,
  suggestAlternativeLinkName,
  validateLinkNameDraft
} from './sanitizeDocumentSlug'

describe('sanitizeDocumentSlug and Link name validation (#619)', () => {
  it('allows up to 60 characters in both sanitizeDocumentSlug and normalizeLinkNameInput', () => {
    expect(MAX_SLUG_LENGTH).toBe(60)
    const longName = 'a'.repeat(75)
    expect(sanitizeDocumentSlug(longName)).toHaveLength(60)
    expect(normalizeLinkNameInput(longName)).toHaveLength(60)
  })

  it('normalizes case, spaces, underscores, and repeated dashes while keeping a trailing dash during typing', () => {
    expect(normalizeLinkNameInput('Team_Handbook 2026')).toBe('team-handbook-2026')
    expect(normalizeLinkNameInput('---lead__and  double--dash')).toBe('lead-and-double-dash')
    expect(normalizeLinkNameInput('team-')).toBe('team-')
    expect(normalizeLinkNameInput('Hello! World?')).toBe('hello-world')
  })

  it('produces exact #619 local validation states before server check', () => {
    expect(validateLinkNameDraft('', 'current')).toEqual({
      status: 'empty',
      message: 'Type a name for the link.'
    })
    expect(validateLinkNameDraft('ab', 'current')).toEqual({
      status: 'too-short',
      message: 'Use at least 3 characters.'
    })
    expect(validateLinkNameDraft('team-', 'current')).toEqual({
      status: 'trailing-dash',
      message: 'A link name cannot end with a dash.'
    })
    expect(validateLinkNameDraft('current', 'current')).toEqual({
      status: 'same',
      message: 'This is the current name.'
    })
    expect(validateLinkNameDraft('team-handbook', 'current')).toEqual({
      status: 'checkable'
    })
  })

  it('suggests -2 alternative bounded to MAX_SLUG_LENGTH', () => {
    expect(suggestAlternativeLinkName('team-handbook')).toBe('team-handbook-2')
    const maxSlug = 'a'.repeat(60)
    const suggested = suggestAlternativeLinkName(maxSlug)
    expect(suggested).toHaveLength(60)
    expect(suggested.endsWith('-2')).toBe(true)
  })
})
