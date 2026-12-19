import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'

import {
  filterEditorUserIds,
  isUnchangedSave,
  persistSnapshot,
  type SaveFacts,
  unionContributors,
  upsertDocumentEditors
} from '../persistSnapshot'
import { stripSnapshotMetadata } from '../snapshotMetadata'

// The row-level cases (the lock, the guard, a real merge) need Postgres. They live in
// scripts/e2e-persist-snapshot.ts. These pin the decision the worker makes from them.
const bytes = Buffer.from([1, 2, 3])
const head = {
  data: new Uint8Array(bytes),
  commitMessage: '',
  trigger: 'websocket',
  hasOlder: true
}
const save: SaveFacts = {
  skipUnchanged: true,
  trigger: 'websocket',
  commitMessage: '',
  forced: false
}

describe('isUnchangedSave', () => {
  test('keeps the head for an unnamed websocket save with the same bytes', () => {
    expect(isUnchangedSave(save, head, Buffer.from(bytes))).toBe(true)
  })

  test('inserts when one byte differs', () => {
    expect(isUnchangedSave(save, head, Buffer.from([1, 2, 4]))).toBe(false)
  })

  test.each(['api', 'mcp', 'checkpoint', 'revert', 'revert-backup', 'schema-migration', null])(
    'never skips a %p save',
    (trigger) => {
      expect(isUnchangedSave({ ...save, trigger }, head, Buffer.from(bytes))).toBe(false)
    }
  )

  test('never skips a named or a forced save', () => {
    expect(isUnchangedSave({ ...save, commitMessage: 'v1' }, head, Buffer.from(bytes))).toBe(false)
    expect(isUnchangedSave({ ...save, forced: true }, head, Buffer.from(bytes))).toBe(false)
  })

  test('never skips onto a named, machine or first head, or with the flag off', () => {
    const merged = Buffer.from(bytes)
    expect(isUnchangedSave(save, { ...head, commitMessage: 'Restored version 3' }, merged)).toBe(
      false
    )
    expect(isUnchangedSave(save, { ...head, trigger: 'schema-migration' }, merged)).toBe(false)
    expect(isUnchangedSave(save, { ...head, hasOlder: false }, merged)).toBe(false)
    expect(isUnchangedSave(save, null, merged)).toBe(false)
    expect(isUnchangedSave({ ...save, skipUnchanged: false }, head, merged)).toBe(false)
  })
})

describe('unionContributors', () => {
  test('keeps first-seen order and drops duplicates on both sides', () => {
    expect(
      unionContributors(['alice', 'bob', 'alice'], ['bob', 'carol', 'alice', 'carol'])
    ).toEqual(['alice', 'bob', 'carol'])
  })
})

const UUID_ALICE = '11111111-1111-4111-8111-111111111111'
const UUID_BOB = '22222222-2222-4222-8222-222222222222'

describe('filterEditorUserIds', () => {
  test('keeps unique canonical UUIDs and drops empty, null, or non-UUID values', () => {
    expect(
      filterEditorUserIds([UUID_ALICE, 'alice', '', null, undefined, UUID_BOB, UUID_ALICE])
    ).toEqual([UUID_ALICE, UUID_BOB])
  })
})

describe('upsertDocumentEditors', () => {
  test('skips SQL when no valid UUID contributors exist', async () => {
    let calls = 0
    const tx = {
      $executeRaw: async () => {
        calls += 1
        return 1
      }
    } as never
    const written = await upsertDocumentEditors(tx, 'doc-1', ['', 'not-a-uuid'], new Date())
    expect(written).toBe(0)
    expect(calls).toBe(0)
  })

  test('executes one batched GREATEST upsert with deduplicated UUIDs', async () => {
    const executed: { sql: string; values: unknown[] }[] = []
    const tx = {
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        executed.push({ sql: strings.join('?'), values })
        return 2
      }
    } as never
    const editedAt = new Date('2026-12-07T10:00:00.000Z')
    const written = await upsertDocumentEditors(
      tx,
      'doc-1',
      [UUID_ALICE, 'anon', UUID_BOB, UUID_ALICE],
      editedAt
    )

    expect(written).toBe(2)
    expect(executed).toHaveLength(1)
    expect(executed[0]?.sql).toContain('INSERT INTO "DocumentEditor"')
    expect(executed[0]?.sql).toContain('GREATEST("DocumentEditor"."lastEditAt"')
    expect(executed[0]?.values).toContainEqual([UUID_ALICE, UUID_BOB])
    expect(executed[0]?.values).toContain(editedAt)
  })
})

describe('persistSnapshot editor upserts', () => {
  const makeSnapshot = (text: string) => {
    const doc = new Y.Doc()
    doc.clientID = 1
    doc.getText('t').insert(0, text)
    return Y.encodeStateAsUpdate(doc)
  }

  test('upserts DocumentEditor in the create branch with the new row timestamp', async () => {
    const createdAt = new Date('2026-12-07T09:00:00.000Z')
    const editorCalls: unknown[][] = []
    const fakeTx = {
      $queryRaw: async () => [],
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        if (strings.join('').includes('INSERT INTO "DocumentEditor"')) {
          editorCalls.push(values)
        }
        return 1
      },
      documentPurgeTombstone: {
        findUnique: async () => null
      },
      documents: {
        create: async () => ({ version: 1, createdAt })
      }
    }
    const fakePrisma = {
      $transaction: async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)
    } as never

    const res = await persistSnapshot(fakePrisma, {
      documentId: 'doc-create-1',
      incoming: makeSnapshot('hello'),
      commitMessage: '',
      trigger: 'websocket',
      triggeredBy: UUID_ALICE,
      contributors: [UUID_ALICE],
      forced: false,
      skipUnchanged: true
    })

    expect(res.outcome).toBe('inserted')
    expect(editorCalls).toHaveLength(1)
    expect(editorCalls[0]).toContainEqual([UUID_ALICE])
    expect(editorCalls[0]).toContain(createdAt)
  })

  test('upserts DocumentEditor for merged contributors in the keepHead branch', async () => {
    const raw = makeSnapshot('hello')
    const stripped = stripSnapshotMetadata(raw)
    const headCreatedAt = new Date('2026-12-07T08:00:00.000Z')
    const editorCalls: unknown[][] = []
    const fakeTx = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        if (strings.join('').includes('FROM "Documents" d')) {
          return [
            {
              id: 2,
              version: 2,
              data: stripped,
              contributors: [UUID_ALICE],
              commitMessage: '',
              trigger: 'websocket',
              createdAt: headCreatedAt,
              hasOlder: true
            }
          ]
        }
        return []
      },
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        if (strings.join('').includes('INSERT INTO "DocumentEditor"')) {
          editorCalls.push(values)
        }
        return 1
      },
      documents: {
        create: async () => {
          throw new Error('should not insert a new version on unchanged head')
        }
      }
    }
    const fakePrisma = {
      $transaction: async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)
    } as never

    const res = await persistSnapshot(fakePrisma, {
      documentId: 'doc-keep-1',
      incoming: raw,
      commitMessage: '',
      trigger: 'websocket',
      triggeredBy: UUID_BOB,
      contributors: [UUID_BOB],
      forced: false,
      skipUnchanged: true
    })

    expect(res.outcome).toBe('unchanged')
    expect(editorCalls).toHaveLength(1)
    expect(editorCalls[0]).toContainEqual([UUID_ALICE, UUID_BOB])
    expect(editorCalls[0]).toContain(headCreatedAt)
  })

  test('credits triggeredBy in DocumentEditor even when contributors is empty (MCP/revert saves)', async () => {
    const createdAt = new Date('2026-12-07T09:30:00.000Z')
    const editorCalls: unknown[][] = []
    const fakeTx = {
      $queryRaw: async () => [],
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        if (strings.join('').includes('INSERT INTO "DocumentEditor"')) {
          editorCalls.push(values)
        }
        return 1
      },
      documentPurgeTombstone: {
        findUnique: async () => null
      },
      documents: {
        create: async () => ({ version: 1, createdAt })
      }
    }
    const fakePrisma = {
      $transaction: async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)
    } as never

    const res = await persistSnapshot(fakePrisma, {
      documentId: 'doc-mcp-1',
      incoming: makeSnapshot('from mcp'),
      commitMessage: '',
      trigger: 'mcp',
      triggeredBy: UUID_BOB,
      contributors: [],
      forced: false,
      skipUnchanged: true
    })

    expect(res.outcome).toBe('inserted')
    expect(editorCalls).toHaveLength(1)
    expect(editorCalls[0]).toContainEqual([UUID_BOB])
    expect(editorCalls[0]).toContain(createdAt)
  })
})

describe('persistSnapshot purge tombstone guard (#362)', () => {
  const makeSnapshot = (text: string) => {
    const doc = new Y.Doc()
    doc.clientID = 1
    doc.getText('t').insert(0, text)
    return Y.encodeStateAsUpdate(doc)
  }

  test('drops a first-save when a DocumentPurgeTombstone exists without calling onFirstSave or creating rows', async () => {
    let onFirstSaveCalls = 0
    let documentCreateCalls = 0
    let editorUpsertCalls = 0
    const tombstoneLookups: unknown[] = []
    const phases: string[] = []

    const fakeTx = {
      $queryRaw: async () => [],
      $executeRaw: async (strings: TemplateStringsArray) => {
        if (strings.join('').includes('INSERT INTO "DocumentEditor"')) {
          editorUpsertCalls += 1
        }
        return 1
      },
      documentPurgeTombstone: {
        findUnique: async (args: unknown) => {
          tombstoneLookups.push(args)
          return { documentId: 'doc-purged-1' }
        }
      },
      documents: {
        create: async () => {
          documentCreateCalls += 1
          return { version: 1, createdAt: new Date() }
        }
      }
    }
    const fakePrisma = {
      $transaction: async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)
    } as never

    const res = await persistSnapshot(fakePrisma, {
      documentId: 'doc-purged-1',
      incoming: makeSnapshot('erased text'),
      commitMessage: '',
      trigger: 'websocket',
      triggeredBy: UUID_ALICE,
      contributors: [UUID_ALICE],
      forced: false,
      skipUnchanged: true,
      addPhase: (phase) => phases.push(phase),
      onFirstSave: async () => {
        onFirstSaveCalls += 1
        return 'resurrected-slug'
      }
    })

    expect(res).toEqual({
      outcome: 'purged',
      version: null,
      versionData: null,
      previousBytes: 0,
      isFirst: false
    })
    expect(tombstoneLookups).toEqual([
      {
        where: { documentId: 'doc-purged-1' },
        select: { documentId: true }
      }
    ])
    expect(onFirstSaveCalls).toBe(0)
    expect(documentCreateCalls).toBe(0)
    expect(editorUpsertCalls).toBe(0)
    expect(phases).toContain('head_read')
    expect(phases).toContain('lock_wait')
    expect(phases).toContain('commit')
    expect(phases).not.toContain('merge_strip')
    expect(phases).not.toContain('insert')
  })

  test('skips the tombstone lookup when a Documents head row already exists', async () => {
    const raw = makeSnapshot('live doc')
    const stripped = stripSnapshotMetadata(raw)
    let tombstoneLookups = 0
    const fakeTx = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        if (strings.join('').includes('FROM "Documents" d')) {
          return [
            {
              id: 1,
              version: 1,
              data: stripped,
              contributors: [UUID_ALICE],
              commitMessage: '',
              trigger: 'websocket',
              createdAt: new Date('2026-12-07T08:00:00.000Z'),
              hasOlder: false
            }
          ]
        }
        return []
      },
      $executeRaw: async () => 1,
      documentPurgeTombstone: {
        findUnique: async () => {
          tombstoneLookups += 1
          return null
        }
      },
      documents: {
        create: async () => ({ version: 2, createdAt: new Date() })
      }
    }
    const fakePrisma = {
      $transaction: async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)
    } as never

    const res = await persistSnapshot(fakePrisma, {
      documentId: 'doc-live-1',
      incoming: raw,
      commitMessage: '',
      trigger: 'websocket',
      triggeredBy: UUID_ALICE,
      contributors: [UUID_ALICE],
      forced: false,
      skipUnchanged: true
    })

    expect(res.outcome).toBe('inserted')
    expect(tombstoneLookups).toBe(0)
  })
})

describe('persistSnapshot viaApp provenance (#899)', () => {
  const makeSnapshot = (text: string) => {
    const doc = new Y.Doc()
    doc.clientID = 1
    doc.getText('t').insert(0, text)
    return Y.encodeStateAsUpdate(doc)
  }

  test('persists verified viaApp on MCP saves and clamps non-MCP or invalid values to null', async () => {
    const createdRows: Array<Record<string, unknown>> = []
    const fakeTx = {
      $queryRaw: async () => [],
      $executeRaw: async () => 1,
      documentPurgeTombstone: {
        findUnique: async () => null
      },
      documents: {
        create: async (args: { data: Record<string, unknown> }) => {
          createdRows.push(args.data)
          return { version: createdRows.length, createdAt: new Date() }
        }
      }
    }
    const fakePrisma = {
      $transaction: async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)
    } as never

    await persistSnapshot(fakePrisma, {
      documentId: 'doc-mcp-claude',
      incoming: makeSnapshot('claude edit'),
      commitMessage: '',
      trigger: 'mcp',
      triggeredBy: UUID_ALICE,
      viaApp: 'Claude',
      contributors: [],
      forced: false,
      skipUnchanged: true
    })

    await persistSnapshot(fakePrisma, {
      documentId: 'doc-ws-clamp',
      incoming: makeSnapshot('human edit'),
      commitMessage: '',
      trigger: 'websocket',
      triggeredBy: UUID_ALICE,
      viaApp: 'Claude',
      contributors: [UUID_ALICE],
      forced: false,
      skipUnchanged: true
    })

    await persistSnapshot(fakePrisma, {
      documentId: 'doc-invalid-clamp',
      incoming: makeSnapshot('corrupt job'),
      commitMessage: '',
      trigger: 'mcp',
      triggeredBy: UUID_ALICE,
      viaApp: 'Cursor' as never,
      contributors: [],
      forced: false,
      skipUnchanged: true
    })

    expect(createdRows.map((row) => ({ trigger: row.trigger, viaApp: row.viaApp }))).toEqual([
      { trigger: 'mcp', viaApp: 'Claude' },
      { trigger: 'websocket', viaApp: null },
      { trigger: 'mcp', viaApp: null }
    ])
  })
})
