import { describe, expect, test } from 'bun:test'
import type { SupabaseClient } from '@supabase/supabase-js'

import { createChatStore } from '../../infra/chatStore'

describe('createChatStore', () => {
  test('readThread selects only metadata->comment->>kind and ->>content (never raw metadata)', async () => {
    let selected = ''
    const stubQuery = {
      select: (cols: string) => {
        selected = cols
        return stubQuery
      },
      eq: () => stubQuery,
      is: () => stubQuery,
      lt: () => stubQuery,
      order: () => stubQuery,
      limit: async () => ({
        data: [
          {
            seq: 10,
            content: 'too high',
            type: 'comment',
            created_at: '2026-11-01T00:00:00Z',
            reply_to_message_id: null,
            medias: null,
            comment_kind: 'text',
            comment_content: 'venue\nbudget',
            author: { username: 'ada' }
          }
        ],
        error: null
      })
    }
    const store = createChatStore({
      from: () => stubQuery
    } as unknown as SupabaseClient)

    const page = await store.readThread('doc-1', 'ch-1', { limit: 10 })
    expect(selected).toContain('comment_kind:metadata->comment->>kind')
    expect(selected).toContain('comment_content:metadata->comment->>content')
    expect(selected).not.toMatch(/(^|,\s*)metadata(\s*,|$)/)
    expect(page.messages[0]?.comment).toEqual({ kind: 'text', content: 'venue budget' })
  })

  test('postMessage stamps server-only metadata.via_agent = true', async () => {
    const insertedRows: Array<Record<string, unknown>> = []
    const stubQuery = {
      insert: (row: Record<string, unknown>) => {
        insertedRows.push(row)
        return stubQuery
      },
      select: () => stubQuery,
      single: async () => ({ data: { seq: 42 }, error: null })
    }
    const store = createChatStore({
      from: () => stubQuery
    } as unknown as SupabaseClient)

    const result = await store.postMessage({
      id: 'msg-1',
      channelId: 'ch-1',
      userId: 'user-1',
      content: 'Hello from AI',
      html: '<p>Hello from AI</p>'
    })

    expect(result).toEqual({ seq: 42 })
    expect(insertedRows).toEqual([
      {
        id: 'msg-1',
        channel_id: 'ch-1',
        user_id: 'user-1',
        content: 'Hello from AI',
        html: '<p>Hello from AI</p>',
        reply_to_message_id: null,
        metadata: { via_agent: true }
      }
    ])
  })
})
