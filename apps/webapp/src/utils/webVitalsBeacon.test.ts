import {
  classifyRouteGroup,
  lockWebVitalsRouteGroup,
  reportWebVital,
  resetWebVitalsBeacon
} from './webVitalsBeacon'

const REST_URL = 'https://api.docs.plus/api'

function defineNavigatorProp<K extends keyof Navigator>(key: K, value: Navigator[K]) {
  Object.defineProperty(navigator, key, {
    value,
    configurable: true,
    writable: true
  })
}

describe('webVitalsBeacon', () => {
  const originalRestUrl = process.env.NEXT_PUBLIC_RESTAPI_URL
  const originalUserAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
  const originalMaxTouchPoints = Object.getOwnPropertyDescriptor(navigator, 'maxTouchPoints')
  const originalWebdriver = Object.getOwnPropertyDescriptor(navigator, 'webdriver')
  const originalSendBeacon = Object.getOwnPropertyDescriptor(navigator, 'sendBeacon')

  let sendBeaconMock: jest.Mock

  beforeEach(() => {
    resetWebVitalsBeacon()
    process.env.NEXT_PUBLIC_RESTAPI_URL = `${REST_URL}/`
    sendBeaconMock = jest.fn(() => true)
    defineNavigatorProp('sendBeacon', sendBeaconMock as unknown as Navigator['sendBeacon'])
    defineNavigatorProp('webdriver', false)
    defineNavigatorProp(
      'userAgent',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36'
    )
    defineNavigatorProp('maxTouchPoints', 0)
  })

  afterEach(() => {
    if (originalRestUrl === undefined) {
      delete process.env.NEXT_PUBLIC_RESTAPI_URL
    } else {
      process.env.NEXT_PUBLIC_RESTAPI_URL = originalRestUrl
    }

    const restore = (key: keyof Navigator, desc: PropertyDescriptor | undefined) => {
      if (desc) {
        Object.defineProperty(navigator, key, desc)
      } else {
        delete (navigator as unknown as Record<string, unknown>)[key]
      }
    }

    restore('userAgent', originalUserAgent)
    restore('maxTouchPoints', originalMaxTouchPoints)
    restore('webdriver', originalWebdriver)
    restore('sendBeacon', originalSendBeacon)
  })

  it('classifies home, pad, and other route groups', () => {
    expect(classifyRouteGroup('/')).toBe('home')
    expect(classifyRouteGroup('/[...slugs]')).toBe('pad')
    expect(classifyRouteGroup('/privacy')).toBe('other')
    expect(classifyRouteGroup('/editor')).toBe('other')
  })

  it('sends a plain-string JSON payload with exactly four non-PII keys', () => {
    lockWebVitalsRouteGroup('/')
    reportWebVital({ name: 'LCP', value: 1420.5 })

    expect(sendBeaconMock).toHaveBeenCalledTimes(1)
    const [url, body] = sendBeaconMock.mock.calls[0]
    expect(url).toBe(`${REST_URL}/web-vitals`)
    expect(typeof body).toBe('string')

    const parsed = JSON.parse(body as string) as Record<string, unknown>
    expect(Object.keys(parsed).sort()).toEqual(['device', 'name', 'route_group', 'value'])
    expect(parsed).toEqual({
      name: 'LCP',
      value: 1420.5,
      route_group: 'home',
      device: 'desktop'
    })
    expect(parsed.url).toBeUndefined()
    expect(parsed.id).toBeUndefined()
    expect(parsed.userId).toBeUndefined()
    expect(parsed.documentId).toBeUndefined()
  })

  it('suppresses all beacons when navigator.webdriver is true', () => {
    defineNavigatorProp('webdriver', true)
    lockWebVitalsRouteGroup('/')

    reportWebVital({ name: 'LCP', value: 1200 })
    reportWebVital({ name: 'FCP', value: 500 })
    reportWebVital({ name: 'CLS', value: 0.02 })

    expect(sendBeaconMock).not.toHaveBeenCalled()
  })

  it('drops FID and unknown or invalid metrics while sending all five allowed Web Vitals', () => {
    lockWebVitalsRouteGroup('/[...slugs]')

    reportWebVital({ name: 'FID', value: 12 })
    reportWebVital({ name: 'Next.js-hydration', value: 45 })
    reportWebVital({ name: 'LCP', value: Number.NaN })
    reportWebVital({ name: 'LCP', value: -1 })
    expect(sendBeaconMock).not.toHaveBeenCalled()

    for (const metric of [
      { name: 'TTFB', value: 110 },
      { name: 'FCP', value: 420 },
      { name: 'LCP', value: 1350 },
      { name: 'CLS', value: 0.04 },
      { name: 'INP', value: 88 }
    ]) {
      reportWebVital(metric)
    }

    expect(sendBeaconMock).toHaveBeenCalledTimes(5)
    const names = sendBeaconMock.mock.calls.map(
      ([, body]) => (JSON.parse(body as string) as { name: string }).name
    )
    expect(names).toEqual(['TTFB', 'FCP', 'LCP', 'CLS', 'INP'])
  })

  it('locks route_group to the landing route and deduplicates metrics across client navigations', () => {
    lockWebVitalsRouteGroup('/')
    reportWebVital({ name: 'TTFB', value: 90 })

    // Simulate three client-side navigations before late CLS and INP fire at page hide.
    lockWebVitalsRouteGroup('/[...slugs]')
    lockWebVitalsRouteGroup('/privacy')
    lockWebVitalsRouteGroup('/[...slugs]')

    reportWebVital({ name: 'TTFB', value: 105 })
    reportWebVital({ name: 'CLS', value: 0.01 })
    reportWebVital({ name: 'CLS', value: 0.05 })
    reportWebVital({ name: 'INP', value: 64 })
    reportWebVital({ name: 'INP', value: 120 })

    expect(sendBeaconMock).toHaveBeenCalledTimes(3)
    for (const [, body] of sendBeaconMock.mock.calls) {
      const parsed = JSON.parse(body as string) as { route_group: string }
      expect(parsed.route_group).toBe('home')
    }
  })

  it('maps mobile platforms via getDevicePlatform including iPhone, iPadOS, and Android', () => {
    const cases: Array<{ ua: string; touch: number; expected: 'mobile' | 'desktop' }> = [
      {
        ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
        touch: 5,
        expected: 'mobile'
      },
      {
        ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        touch: 5,
        expected: 'mobile'
      },
      {
        ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36',
        touch: 5,
        expected: 'mobile'
      },
      {
        ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        touch: 0,
        expected: 'desktop'
      }
    ]

    for (const testCase of cases) {
      resetWebVitalsBeacon()
      sendBeaconMock.mockClear()
      defineNavigatorProp('userAgent', testCase.ua)
      defineNavigatorProp('maxTouchPoints', testCase.touch)
      lockWebVitalsRouteGroup('/[...slugs]')

      reportWebVital({ name: 'FCP', value: 300 })

      expect(sendBeaconMock).toHaveBeenCalledTimes(1)
      const parsed = JSON.parse(sendBeaconMock.mock.calls[0][1] as string) as {
        device: string
        route_group: string
      }
      expect(parsed.device).toBe(testCase.expected)
      expect(parsed.route_group).toBe('pad')
    }
  })

  it('sends nothing when NEXT_PUBLIC_RESTAPI_URL is unset or sendBeacon is unavailable', () => {
    delete process.env.NEXT_PUBLIC_RESTAPI_URL
    lockWebVitalsRouteGroup('/')
    reportWebVital({ name: 'LCP', value: 900 })
    expect(sendBeaconMock).not.toHaveBeenCalled()

    process.env.NEXT_PUBLIC_RESTAPI_URL = REST_URL
    defineNavigatorProp('sendBeacon', undefined as unknown as Navigator['sendBeacon'])
    reportWebVital({ name: 'LCP', value: 900 })
    expect(sendBeaconMock).not.toHaveBeenCalled()
  })
})
