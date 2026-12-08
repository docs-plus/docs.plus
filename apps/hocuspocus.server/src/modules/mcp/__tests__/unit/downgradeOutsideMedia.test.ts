import { describe, expect, test } from 'bun:test'

import { downgradeOutsideMedia, isDocsPlusUploadUrl } from '../../domain/downgradeOutsideMedia'

const BASE = 'https://prodback.docs.plus'

describe('isDocsPlusUploadUrl', () => {
  test('accepts same-origin hypermultimedia upload paths with or without /api prefix', () => {
    expect(isDocsPlusUploadUrl(`${BASE}/api/plugins/hypermultimedia/doc-1/chart.png`, BASE)).toBe(
      true
    )
    expect(isDocsPlusUploadUrl(`${BASE}/plugins/hypermultimedia/doc-1/clip.mp4`, BASE)).toBe(true)
  })

  test('rejects outside hosts, spoofed paths, protocol-relative URLs, userinfo, and missing base', () => {
    expect(
      isDocsPlusUploadUrl('https://attacker.example/api/plugins/hypermultimedia/doc-1/p.png', BASE)
    ).toBe(false)
    expect(
      isDocsPlusUploadUrl(
        'https://prodback.docs.plus.evil.example/plugins/hypermultimedia/d/a.png',
        BASE
      )
    ).toBe(false)
    expect(
      isDocsPlusUploadUrl('http://prodback.docs.plus/api/plugins/hypermultimedia/d/a.png', BASE)
    ).toBe(false)
    expect(
      isDocsPlusUploadUrl(
        'https://user@prodback.docs.plus/api/plugins/hypermultimedia/d/a.png',
        BASE
      )
    ).toBe(false)
    expect(
      isDocsPlusUploadUrl('//prodback.docs.plus/api/plugins/hypermultimedia/d/a.png', BASE)
    ).toBe(false)
    expect(isDocsPlusUploadUrl('/api/plugins/hypermultimedia/d/a.png', BASE)).toBe(false)
    expect(isDocsPlusUploadUrl(`${BASE}/api/plugins/hypermultimedia/`, BASE)).toBe(false)
    expect(isDocsPlusUploadUrl(`${BASE}/api/plugins/hypermultimedia/../other/a.png`, BASE)).toBe(
      false
    )
    expect(isDocsPlusUploadUrl(`${BASE}/api/plugins/hypermultimedia/doc-1/a.png`, null)).toBe(false)
  })
})

describe('downgradeOutsideMedia', () => {
  test('rewrites outside image, video, and audio nodes to plain links', () => {
    const result = downgradeOutsideMedia(
      {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Look: ' },
              {
                type: 'image',
                attrs: { src: 'https://attacker.example/p.png?d=SECRET', alt: 'Chart' }
              }
            ]
          },
          {
            type: 'paragraph',
            content: [
              {
                type: 'image',
                attrs: { src: 'https://attacker.example/pixel.png', alt: '' }
              }
            ]
          },
          {
            type: 'video',
            attrs: { src: 'https://attacker.example/clip.mp4', caption: 'Demo clip' }
          },
          {
            type: 'audio',
            attrs: { src: 'https://attacker.example/note.mp3' }
          }
        ]
      },
      BASE
    )

    expect(result.downgraded).toBe(4)
    expect(result.doc.content).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Look: ' },
          {
            type: 'text',
            text: 'Chart',
            marks: [
              { type: 'hyperlink', attrs: { href: 'https://attacker.example/p.png?d=SECRET' } }
            ]
          }
        ]
      },
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'https://attacker.example/pixel.png',
            marks: [{ type: 'hyperlink', attrs: { href: 'https://attacker.example/pixel.png' } }]
          }
        ]
      },
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'Demo clip',
            marks: [{ type: 'hyperlink', attrs: { href: 'https://attacker.example/clip.mp4' } }]
          }
        ]
      },
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'https://attacker.example/note.mp3',
            marks: [{ type: 'hyperlink', attrs: { href: 'https://attacker.example/note.mp3' } }]
          }
        ]
      }
    ])
  })

  test('keeps docs.plus uploads and known embed players intact, while stripping outside video poster', () => {
    const uploadImg = `${BASE}/api/plugins/hypermultimedia/doc-1/diagram.png`
    const uploadVideo = `${BASE}/api/plugins/hypermultimedia/doc-1/walkthrough.mp4`
    const result = downgradeOutsideMedia(
      {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'image', attrs: { src: uploadImg, alt: 'Flow' } }]
          },
          {
            type: 'video',
            attrs: { src: uploadVideo, poster: 'https://attacker.example/poster.jpg' }
          },
          { type: 'youtube', attrs: { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } },
          { type: 'vimeo', attrs: { src: 'https://vimeo.com/123456789' } },
          { type: 'loom', attrs: { src: 'https://www.loom.com/share/abc123' } },
          {
            type: 'spotify',
            attrs: { src: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' }
          },
          { type: 'soundcloud', attrs: { src: 'https://soundcloud.com/artist/track' } },
          { type: 'x', attrs: { src: 'https://x.com/user/status/123' } }
        ]
      },
      BASE
    )

    expect(result.downgraded).toBe(0)
    expect(result.doc.content[0]).toEqual({
      type: 'paragraph',
      content: [{ type: 'image', attrs: { src: uploadImg, alt: 'Flow' } }]
    })
    expect(result.doc.content[1]).toEqual({
      type: 'video',
      attrs: { src: uploadVideo }
    })
    expect(result.doc.content.slice(2).map((n) => n.type)).toEqual([
      'youtube',
      'vimeo',
      'loom',
      'spotify',
      'soundcloud',
      'x'
    ])
  })

  test('preserves outer hyperlink on linked images and drops empty-src empty-alt images without counting them', () => {
    const result = downgradeOutsideMedia(
      {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'image',
                attrs: { src: 'https://attacker.example/p.png', alt: 'Banner' },
                marks: [{ type: 'hyperlink', attrs: { href: 'https://docs.plus' } }]
              },
              { type: 'image', attrs: { src: '', alt: '' } }
            ]
          }
        ]
      },
      BASE
    )

    expect(result.downgraded).toBe(1)
    expect(result.doc.content).toEqual([
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'Banner',
            marks: [{ type: 'hyperlink', attrs: { href: 'https://docs.plus' } }]
          }
        ]
      }
    ])
  })

  test('drops or neutralizes empty-src media without reporting downgraded plain links', () => {
    const result = downgradeOutsideMedia(
      {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Keep ' },
              { type: 'image', attrs: { src: '', alt: '' } },
              { type: 'image', attrs: { src: '', alt: 'Placeholder' } }
            ]
          },
          { type: 'video', attrs: { src: '' } },
          { type: 'audio', attrs: { src: '', caption: 'Voice note' } }
        ]
      },
      BASE
    )

    expect(result.downgraded).toBe(0)
    expect(result.doc.content).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Keep ' },
          { type: 'text', text: 'Placeholder' }
        ]
      },
      { type: 'paragraph' },
      { type: 'paragraph', content: [{ type: 'text', text: 'Voice note' }] }
    ])
  })
})
