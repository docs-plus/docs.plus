import {
  getDevicePlatform,
  getIOSVersion,
  getShortcutPlatform,
  isApplePlatform,
  isIOSDevice,
  isIPadDevice,
  isWindowsPlatform
} from './platform'

const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')
const originalMaxTouchPoints = Object.getOwnPropertyDescriptor(window.navigator, 'maxTouchPoints')

function mockNavigator(userAgent: string, maxTouchPoints = 0): void {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: userAgent
  })
  Object.defineProperty(window.navigator, 'maxTouchPoints', {
    configurable: true,
    value: maxTouchPoints
  })
}

afterEach(() => {
  if (originalUserAgent) {
    Object.defineProperty(window.navigator, 'userAgent', originalUserAgent)
  }
  if (originalMaxTouchPoints) {
    Object.defineProperty(window.navigator, 'maxTouchPoints', originalMaxTouchPoints)
  }
})

describe('platform device & OS detection', () => {
  it('distinguishes iPadOS 13+ desktop-spoofed Safari from macOS via maxTouchPoints and maps iOS version', () => {
    mockNavigator(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
      0
    )
    expect(isIPadDevice()).toBe(false)
    expect(isIOSDevice()).toBe(false)
    expect(getIOSVersion()).toBeNull()
    expect(getDevicePlatform()).toBe('web')
    expect(isApplePlatform()).toBe(true)
    expect(getShortcutPlatform()).toBe('apple')

    // iPadOS 13+ reports Macintosh UA with touch points > 1.
    mockNavigator(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
      5
    )
    expect(isIPadDevice()).toBe(true)
    expect(isIOSDevice()).toBe(true)
    expect(getIOSVersion()).toBe(13)
    expect(getDevicePlatform()).toBe('ios')
    expect(getShortcutPlatform()).toBe('apple')

    // macOS 14 UA on spoofed iPad maps to iPadOS 16.
    mockNavigator(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_2) AppleWebKit/605.1.15 (KHTML, like Gecko)',
      5
    )
    expect(getIOSVersion()).toBe(16)
  })

  it('parses iPhone OS versions and classifies Android, Windows, and Linux platforms', () => {
    mockNavigator('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15', 5)
    expect(isIOSDevice()).toBe(true)
    expect(isIPadDevice()).toBe(false)
    expect(getIOSVersion()).toBe(17.4)
    expect(getDevicePlatform()).toBe('ios')
    expect(getShortcutPlatform()).toBe('apple')

    mockNavigator('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36', 5)
    expect(isIOSDevice()).toBe(false)
    expect(getDevicePlatform()).toBe('android')
    expect(getShortcutPlatform()).toBe('other')

    mockNavigator('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 0)
    expect(isWindowsPlatform()).toBe(true)
    expect(isApplePlatform()).toBe(false)
    expect(getDevicePlatform()).toBe('web')
    expect(getShortcutPlatform()).toBe('windows')
  })
})
