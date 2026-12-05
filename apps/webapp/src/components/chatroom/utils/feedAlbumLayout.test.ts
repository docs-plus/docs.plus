import {
  CHAT_MEDIA_FEED_MAX_HEIGHT_DESKTOP_PX,
  CHAT_MEDIA_FEED_MAX_HEIGHT_MOBILE_PX,
  CHAT_MEDIA_FEED_MAX_HEIGHT_MOBILE_SINGLE_PX,
  CHAT_MEDIA_FEED_MAX_WIDTH_MOBILE_PX,
  CHAT_MEDIA_FEED_MAX_WIDTH_PX,
  clampFeedColumnWidth,
  resolveFeedColumnElement,
  resolveFeedLayoutOptions
} from './feedAlbumLayout'

describe('resolveFeedLayoutOptions', () => {
  it('uses desktop width/height caps', () => {
    expect(resolveFeedLayoutOptions('desktop', 9)).toMatchObject({
      widthCap: CHAT_MEDIA_FEED_MAX_WIDTH_PX,
      maxHeight: CHAT_MEDIA_FEED_MAX_HEIGHT_DESKTOP_PX
    })
  })

  it('uses a taller mobile height for a single visual', () => {
    expect(resolveFeedLayoutOptions('mobile', 1).maxHeight).toBe(
      CHAT_MEDIA_FEED_MAX_HEIGHT_MOBILE_SINGLE_PX
    )
    expect(resolveFeedLayoutOptions('mobile', 1).widthCap).toBe(CHAT_MEDIA_FEED_MAX_WIDTH_MOBILE_PX)
  })

  it('uses the mosaic mobile height for multi-visual albums', () => {
    expect(resolveFeedLayoutOptions('mobile', 5).maxHeight).toBe(
      CHAT_MEDIA_FEED_MAX_HEIGHT_MOBILE_PX
    )
  })
})

describe('clampFeedColumnWidth', () => {
  it('clamps to the width cap and floors at 160', () => {
    expect(clampFeedColumnWidth(900, 560)).toBe(560)
    expect(clampFeedColumnWidth(40, 560)).toBe(160)
    expect(clampFeedColumnWidth(351.7, 560)).toBe(351)
  })
})

describe('resolveFeedColumnElement', () => {
  it('prefers [data-feed-column] over .message-card so Right Dock mosaics exclude the 72px avatar rail', () => {
    const card = document.createElement('div')
    card.className = 'message-card'
    Object.defineProperty(card, 'clientWidth', { value: 360 })

    const column = document.createElement('div')
    column.setAttribute('data-feed-column', '')
    Object.defineProperty(column, 'clientWidth', { value: 288 })

    const host = document.createElement('div')
    column.appendChild(host)
    card.appendChild(column)

    expect(resolveFeedColumnElement(host)).toBe(column)
  })
})
