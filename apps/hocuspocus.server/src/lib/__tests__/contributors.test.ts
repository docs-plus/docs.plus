import { describe, expect, test } from 'bun:test'

import type { RedisClient } from '../../types'
import {
  contributorsKey,
  drainContributors,
  drainContributorsAcrossReplicas,
  recordContributor
} from '../contributors'

const room = () => ({ name: 'doc' })

describe('contributors', () => {
  test('collects distinct ids per document and resets on drain', () => {
    const doc = room()
    recordContributor(doc, { user: { sub: 'alice' } })
    recordContributor(doc, { user: { sub: 'bob' } })
    recordContributor(doc, { user: { sub: 'alice' } })

    expect(drainContributors(doc)).toEqual(['alice', 'bob'])
    expect(drainContributors(doc)).toEqual([])
  })

  test('keeps documents isolated', () => {
    const first = room()
    const second = room()
    recordContributor(first, { user: { sub: 'alice' } })
    recordContributor(second, { user: { sub: 'bob' } })

    expect(drainContributors(first)).toEqual(['alice'])
    expect(drainContributors(second)).toEqual(['bob'])
  })

  test('ignores contexts with no user without throwing', () => {
    const doc = room()
    recordContributor(doc, null)
    recordContributor(doc, undefined)
    recordContributor(doc, {})
    recordContributor(doc, { user: null } as never)
    recordContributor(doc, { user: {} })
    recordContributor(doc, { user: { sub: '' } })
    recordContributor(null, { user: { sub: 'alice' } })

    expect(drainContributors(doc)).toEqual([])
  })

  test('replicates contributors through Redis and merges across replicas on drain', async () => {
    const sets = new Map<string, Set<string>>()
    const fakeRedis = {
      multi: () => {
        const ops: (() => unknown)[] = []
        interface FakeMultiChain {
          sadd: (key: string, member: string) => FakeMultiChain
          expire: () => FakeMultiChain
          smembers: (key: string) => FakeMultiChain
          del: (key: string) => FakeMultiChain
          exec: () => Promise<[null, unknown][]>
        }
        const chain: FakeMultiChain = {
          sadd: (key: string, member: string) => {
            ops.push(() => {
              let s = sets.get(key)
              if (!s) {
                s = new Set()
                sets.set(key, s)
              }
              s.add(member)
              return 1
            })
            return chain
          },
          expire: () => {
            ops.push(() => 1)
            return chain
          },
          smembers: (key: string) => {
            ops.push(() => [...(sets.get(key) ?? [])])
            return chain
          },
          del: (key: string) => {
            ops.push(() => {
              sets.delete(key)
              return 1
            })
            return chain
          },
          exec: async () => ops.map((fn) => [null, fn()])
        }
        return chain
      }
    } as unknown as RedisClient

    const replicaA = room()
    const replicaB = room()
    recordContributor(
      replicaA,
      { user: { sub: 'alice' } },
      { documentId: 'DocMix', redis: fakeRedis }
    )
    recordContributor(
      replicaB,
      { user: { sub: 'bob' } },
      { documentId: 'DocMix', redis: fakeRedis }
    )
    await Promise.resolve()

    expect(sets.get(contributorsKey('DocMix'))).toEqual(new Set(['alice', 'bob']))
    const drained = await drainContributorsAcrossReplicas(replicaB, 'DocMix', fakeRedis)
    expect(drained.sort()).toEqual(['alice', 'bob'])
    expect(sets.has(contributorsKey('DocMix'))).toBe(false)
  })

  test('fails open to local contributors when Redis errors during drain', async () => {
    const brokenRedis = {
      multi: () => ({
        smembers: function () {
          return this
        },
        del: function () {
          return this
        },
        exec: async () => {
          throw new Error('redis down')
        }
      })
    } as unknown as RedisClient

    const doc = room()
    recordContributor(doc, { user: { sub: 'alice' } })
    expect(await drainContributorsAcrossReplicas(doc, 'DocMix', brokenRedis)).toEqual(['alice'])
  })
})
