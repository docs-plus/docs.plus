import { describe, expect, test } from 'bun:test'

import { buildContentChangeRpcParams } from '../contentChangeFanout'

const EDITOR_A = '11111111-1111-4111-8111-111111111111'
const ACTOR_B = '22222222-2222-4222-8222-222222222222'
const OCCUPANT_C = '33333333-3333-4333-8333-333333333333'
const OWNER_D = '44444444-4444-4444-8444-444444444444'

describe('buildContentChangeRpcParams (#863 + #864 R7)', () => {
  test('splits UUID-validated p_editor_ids from p_occupant_ids and emits #history?compare=since', () => {
    const params = buildContentChangeRpcParams({
      documentId: 'Doc1234567890123456',
      slug: 'team-roadmap',
      appUrl: 'https://docs.plus',
      audience: { kind: 'all' },
      contributors: [EDITOR_A, 'not-a-uuid', EDITOR_A],
      actorId: ACTOR_B,
      occupantUserIds: [OCCUPANT_C, 'bad-occupant', OCCUPANT_C]
    })

    expect(params).toEqual({
      p_document_id: 'Doc1234567890123456',
      p_editor_ids: [EDITOR_A, ACTOR_B],
      p_only_user: null,
      p_actor_id: ACTOR_B,
      p_action_url: 'https://docs.plus/team-roadmap#history?compare=since',
      p_occupant_ids: [OCCUPANT_C]
    })
    // Passive occupants must never leak into p_editor_ids (which promotes follow_state).
    expect(params.p_editor_ids).not.toContain(OCCUPANT_C)
  })

  test('passes p_only_user for private documents and nulls malformed actorId', () => {
    const params = buildContentChangeRpcParams({
      documentId: 'DocPrivate123456789',
      slug: 'private-notes',
      appUrl: 'https://docs.plus',
      audience: { kind: 'owner', onlyUser: OWNER_D },
      contributors: null,
      actorId: 'service-bot',
      occupantUserIds: []
    })

    expect(params).toEqual({
      p_document_id: 'DocPrivate123456789',
      p_editor_ids: [],
      p_only_user: OWNER_D,
      p_actor_id: null,
      p_action_url: 'https://docs.plus/private-notes#history?compare=since',
      p_occupant_ids: []
    })
  })
})
