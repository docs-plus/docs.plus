import { describe, expect, test } from 'bun:test'

import {
  createLargeDecodeGate,
  LARGE_DECODE_BYTES,
  type LargeDecodeOutcome,
  type LargeDecodeRoute
} from '../largeDecodeGate'

describe('createLargeDecodeGate (#754)', () => {
  test('bypasses the gate below threshold without recording an outcome', async () => {
    const outcomes: LargeDecodeOutcome[] = []
    const gate = createLargeDecodeGate({
      onOutcome: (_route, o) => outcomes.push(o)
    })

    let releaseHolder!: () => void
    let holderDone!: Promise<unknown>
    const holderReady = new Promise<void>((resolve) => {
      holderDone = gate.runAsync({ bytes: LARGE_DECODE_BYTES, route: 'export', waitMs: 0 }, () => {
        resolve()
        return new Promise<void>((done) => {
          releaseHolder = done
        })
      })
    })
    await holderReady

    try {
      const small = await gate.runSync(
        { bytes: LARGE_DECODE_BYTES - 1, route: 'content-read', waitMs: 0 },
        () => 'fast'
      )
      expect(small).toEqual({ ok: true, value: 'fast' })
      expect(outcomes).toEqual(['run'])
    } finally {
      releaseHolder()
      await holderDone
    }
  })

  test('isolates separate gate instances from one another', async () => {
    const gateA = createLargeDecodeGate()
    const gateB = createLargeDecodeGate()

    let releaseA!: () => void
    let doneA!: Promise<unknown>
    const readyA = new Promise<void>((resolve) => {
      doneA = gateA.runAsync({ bytes: LARGE_DECODE_BYTES, route: 'export', waitMs: 0 }, () => {
        resolve()
        return new Promise<void>((done) => {
          releaseA = done
        })
      })
    })
    await readyA

    try {
      expect(
        await gateA.runSync(
          { bytes: LARGE_DECODE_BYTES, route: 'content-read', waitMs: 0 },
          () => 1
        )
      ).toEqual({ ok: false, reason: 'busy' })
      expect(
        await gateB.runSync(
          { bytes: LARGE_DECODE_BYTES, route: 'content-read', waitMs: 0 },
          () => 2
        )
      ).toEqual({ ok: true, value: 2 })
    } finally {
      releaseA()
      await doneA
    }
  })

  test('grants high-priority waiters ahead of normal waiters while keeping FIFO within each tier', async () => {
    const order: string[] = []
    const recorded: { route: LargeDecodeRoute; outcome: LargeDecodeOutcome }[] = []
    const gate = createLargeDecodeGate({
      onOutcome: (route, outcome) => recorded.push({ route, outcome })
    })

    let releaseHolder!: () => void
    const holderReady = new Promise<void>((resolve) => {
      void gate.runAsync({ bytes: LARGE_DECODE_BYTES, route: 'export', waitMs: 50 }, () => {
        order.push('holder')
        resolve()
        return new Promise<void>((done) => {
          releaseHolder = done
        })
      })
    })
    await holderReady

    const normal1 = gate.runSync(
      { bytes: LARGE_DECODE_BYTES, route: 'worker-digest-changes', waitMs: 500 },
      () => {
        order.push('normal-1')
        return 'n1'
      }
    )
    const normal2 = gate.runSync(
      { bytes: LARGE_DECODE_BYTES, route: 'worker-change-summary', waitMs: 500 },
      () => {
        order.push('normal-2')
        return 'n2'
      }
    )
    const high1 = gate.runAsync(
      { bytes: LARGE_DECODE_BYTES, route: 'worker-store', priority: 'high', waitMs: 500 },
      async () => {
        order.push('high-1')
        return 'h1'
      }
    )
    const high2 = gate.runSync(
      { bytes: LARGE_DECODE_BYTES, route: 'worker-projection', priority: 'high', waitMs: 500 },
      () => {
        order.push('high-2')
        return 'h2'
      }
    )

    await Bun.sleep(10)
    expect(order).toEqual(['holder'])

    releaseHolder()
    const results = await Promise.all([normal1, normal2, high1, high2])
    expect(results).toEqual([
      { ok: true, value: 'n1' },
      { ok: true, value: 'n2' },
      { ok: true, value: 'h1' },
      { ok: true, value: 'h2' }
    ])
    expect(order).toEqual(['holder', 'high-1', 'high-2', 'normal-1', 'normal-2'])
    expect(recorded.map((entry) => entry.outcome)).toEqual([
      'run',
      'waited',
      'waited',
      'waited',
      'waited'
    ])
  })

  test('returns busy and splices timed-out waiter after waitMs expires', async () => {
    const outcomes: LargeDecodeOutcome[] = []
    const gate = createLargeDecodeGate({ onOutcome: (_r, o) => outcomes.push(o) })

    let releaseHolder!: () => void
    let holderDone!: Promise<unknown>
    const holderReady = new Promise<void>((resolve) => {
      holderDone = gate.runAsync({ bytes: LARGE_DECODE_BYTES, route: 'export', waitMs: 50 }, () => {
        resolve()
        return new Promise<void>((done) => {
          releaseHolder = done
        })
      })
    })
    await holderReady

    try {
      const timedOut = await gate.runSync(
        { bytes: LARGE_DECODE_BYTES, route: 'version-read', waitMs: 25 },
        () => 'never'
      )
      expect(timedOut).toEqual({ ok: false, reason: 'busy' })
      expect(outcomes).toEqual(['run', 'refused'])
    } finally {
      releaseHolder()
      await holderDone
    }

    const next = await gate.runSync(
      { bytes: LARGE_DECODE_BYTES, route: 'version-read', waitMs: 0 },
      () => 'ok'
    )
    expect(next).toEqual({ ok: true, value: 'ok' })
  })

  test('releases the slot when runSync throws or runAsync rejects', async () => {
    const gate = createLargeDecodeGate()

    await expect(
      gate.runSync({ bytes: LARGE_DECODE_BYTES, route: 'version-diff', waitMs: 0 }, () => {
        throw new Error('sync boom')
      })
    ).rejects.toThrow('sync boom')

    expect(
      await gate.runSync({ bytes: LARGE_DECODE_BYTES, route: 'version-diff', waitMs: 0 }, () => 1)
    ).toEqual({ ok: true, value: 1 })

    await expect(
      gate.runAsync({ bytes: LARGE_DECODE_BYTES, route: 'import', waitMs: 0 }, async () => {
        throw new Error('async boom')
      })
    ).rejects.toThrow('async boom')

    expect(
      await gate.runSync({ bytes: LARGE_DECODE_BYTES, route: 'content-read', waitMs: 0 }, () => 2)
    ).toEqual({ ok: true, value: 2 })
  })
})
