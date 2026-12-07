import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'

import { createInFlightRoutes } from '../inFlightRoutes'

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('createInFlightRoutes', () => {
  it('tracks matched route pattern while in flight and removes key when done', async () => {
    const inFlight = createInFlightRoutes()
    const gate = deferred()
    const app = new Hono()
    app.use('*', inFlight.middleware)

    const docs = new Hono()
    docs.get('/:docId/content', async (c) => {
      await gate.promise
      return c.text('ok')
    })
    app.route('/api/documents', docs)

    const pending = app.request('http://localhost/api/documents/secret-pad-id/content?token=abc')
    await Promise.resolve()

    expect(inFlight.snapshot()).toEqual({ 'GET /api/documents/:docId/content': 1 })
    expect(JSON.stringify(inFlight.snapshot())).not.toContain('secret-pad-id')
    expect(JSON.stringify(inFlight.snapshot())).not.toContain('token')

    gate.resolve()
    const res = await pending
    expect(res.status).toBe(200)
    expect(inFlight.snapshot()).toEqual({})
  })

  it('counts concurrent requests across routes without leaking keys', async () => {
    const inFlight = createInFlightRoutes()
    const gateA1 = deferred()
    const gateA2 = deferred()
    const gateB = deferred()
    let callsA = 0

    const app = new Hono()
    app.use('*', inFlight.middleware)
    app.get('/api/items/:id', async (c) => {
      callsA += 1
      await (callsA === 1 ? gateA1.promise : gateA2.promise)
      return c.text('item')
    })
    app.post('/api/upload/:id', async (c) => {
      await gateB.promise
      return c.text('uploaded')
    })

    const reqA1 = app.request('http://localhost/api/items/first')
    const reqA2 = app.request('http://localhost/api/items/second')
    const reqB = app.request('http://localhost/api/upload/file-1', { method: 'POST' })
    await Promise.resolve()

    expect(inFlight.snapshot()).toEqual({
      'GET /api/items/:id': 2,
      'POST /api/upload/:id': 1
    })

    gateA1.resolve()
    await reqA1
    expect(inFlight.snapshot()).toEqual({
      'GET /api/items/:id': 1,
      'POST /api/upload/:id': 1
    })

    gateB.resolve()
    await reqB
    expect(inFlight.snapshot()).toEqual({ 'GET /api/items/:id': 1 })

    gateA2.resolve()
    await reqA2
    expect(inFlight.snapshot()).toEqual({})
  })

  it('clears unmatched 404 routes without exposing raw paths', async () => {
    const inFlight = createInFlightRoutes()
    const seenDuring404: Array<Record<string, number>> = []
    const app = new Hono()
    app.use('*', inFlight.middleware)
    app.notFound((c) => {
      seenDuring404.push(inFlight.snapshot())
      return c.json({ error: 'Not found' }, 404)
    })

    const res = await app.request('http://localhost/missing/private-slug?secret=1')
    expect(res.status).toBe(404)
    expect(seenDuring404).toEqual([{ 'GET /*': 1 }])
    expect(inFlight.snapshot()).toEqual({})
  })

  it('clears the key when a handler or middleware throws', async () => {
    const inFlight = createInFlightRoutes()
    const app = new Hono()
    app.use('*', inFlight.middleware)
    app.get('/api/fail/:id', () => {
      throw new Error('boom')
    })
    app.onError((_err, c) => c.json({ error: 'failed' }, 500))

    const res = await app.request('http://localhost/api/fail/abc')
    expect(res.status).toBe(500)
    expect(inFlight.snapshot()).toEqual({})

    // Also prove direct rejection through the middleware decrements in finally.
    const middlewareApp = new Hono()
    middlewareApp.use('*', inFlight.middleware)
    middlewareApp.use('/api/reject', async () => {
      throw new Error('middleware boom')
    })
    middlewareApp.onError((_err, c) => c.text('err', 500))

    const res2 = await middlewareApp.request('http://localhost/api/reject')
    expect(res2.status).toBe(500)
    expect(inFlight.snapshot()).toEqual({})
  })
})
