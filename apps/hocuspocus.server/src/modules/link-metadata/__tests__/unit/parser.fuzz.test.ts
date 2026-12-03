import { describe, expect, it } from 'bun:test'
import fc from 'fast-check'

import { pickIconHref } from '../../domain/iconLinks'
import { readHead } from '../../domain/readHead'

const NUM_RUNS = Number(process.env.FUZZ_RUNS ?? 200)

const streamFromChunks = (chunks: Uint8Array[]): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          if (chunk.byteLength > 0) controller.enqueue(chunk)
        }
        controller.close()
      }
    })
  )

const splitBytes = (data: Uint8Array, cuts: number[]): Uint8Array[] => {
  if (data.byteLength === 0) return []
  const points = [...new Set(cuts.map((c) => Math.abs(c) % data.byteLength))].sort((a, b) => a - b)
  const out: Uint8Array[] = []
  let start = 0
  for (const point of points) {
    if (point > start) out.push(data.subarray(start, point))
    start = point
  }
  out.push(data.subarray(start))
  return out
}

describe('link-metadata parser fuzz', () => {
  it('readHead returns identical bytes regardless of chunk split points', async () => {
    const markerArb = fc.constantFrom('', '</head>', '</HEAD>', '<body class="x">', '<BODY>')
    await fc.assert(
      fc.asyncProperty(
        fc.string({ maxLength: 120 }),
        markerArb,
        fc.string({ maxLength: 120 }),
        fc.array(fc.integer({ min: 0, max: 300 }), { minLength: 1, maxLength: 16 }),
        fc.integer({ min: 8, max: 256 }),
        async (prefix, marker, suffix, cuts, cap) => {
          const payload = new TextEncoder().encode(`${prefix}${marker}${suffix}`)
          const single = await readHead(streamFromChunks([payload]), new AbortController(), cap)
          const split = await readHead(
            streamFromChunks(splitBytes(payload, cuts)),
            new AbortController(),
            cap
          )
          expect(split.byteLength).toBeLessThanOrEqual(cap)
          expect(Buffer.from(split).equals(Buffer.from(single))).toBe(true)
        }
      ),
      { numRuns: NUM_RUNS }
    )
  })

  it('pickIconHref never throws and never returns SVG or non-http(s) URLs', () => {
    const attrValueArb = fc.oneof(
      fc.string({ maxLength: 80 }),
      fc.constantFrom(
        'javascript:alert(1)',
        'data:image/svg+xml,<svg/>',
        'data:text/html,<h1>x</h1>',
        '/favicon.svg',
        '/icon.SVG?v=1',
        'https://cdn.example.com/icon.png'
      )
    )
    const linkTagArb = fc
      .tuple(
        fc.constantFrom('icon', 'shortcut icon', 'apple-touch-icon', 'stylesheet'),
        attrValueArb,
        fc.constantFrom('', 'image/svg+xml', 'image/png', 'image/x-icon'),
        fc.constantFrom('', '32x32', '180x180', 'invalid')
      )
      .map(
        ([rel, href, type, sizes]) =>
          `<link rel="${rel}" href="${href.replace(/"/g, '')}" type="${type}" sizes="${sizes}">`
      )

    fc.assert(
      fc.property(
        fc.array(fc.oneof(linkTagArb, fc.string({ maxLength: 60 })), { maxLength: 20 }),
        (parts) => {
          const out = pickIconHref(parts.join('\n'), 'https://example.com/page')
          if (out === null) return
          const parsed = new URL(out)
          expect(parsed.protocol === 'http:' || parsed.protocol === 'https:').toBe(true)
          expect(parsed.pathname.toLowerCase().endsWith('.svg')).toBe(false)
        }
      ),
      { numRuns: NUM_RUNS }
    )
  })
})
