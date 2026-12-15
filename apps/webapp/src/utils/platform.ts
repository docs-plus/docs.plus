/**
 * iPadOS 13+ spoofs as Mac. Macs have maxTouchPoints === 0; iPads have 5+.
 */
export function isIPadDevice(): boolean {
  if (typeof window === 'undefined') return false

  const ua = navigator.userAgent

  // Classic iPad (pre-iPadOS 13)
  if (/iPad/.test(ua)) return true

  // iPadOS 13+: reports as Macintosh but has touch support
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return true

  return false
}

export function isIOSDevice(): boolean {
  if (typeof window === 'undefined') return false

  const ua = navigator.userAgent

  if (/iPhone|iPod/.test(ua) && !(window as any).MSStream) return true
  if (isIPadDevice()) return true

  return false
}

/**
 * null on non-iOS devices. iPadOS 13+ reports a macOS version, so it is mapped
 * back: macOS 10.15 → iPadOS 13, macOS 11 → iPadOS 14, and so on.
 */
export function getIOSVersion(): number | null {
  if (typeof window === 'undefined') return null

  const ua = navigator.userAgent

  const match = ua.match(/OS (\d+)_(\d+)/)
  if (match) {
    return parseFloat(`${match[1]}.${match[2]}`)
  }

  // iPadOS 13+ — derive from macOS version
  if (isIPadDevice()) {
    const macMatch = ua.match(/Mac OS X (\d+)[._](\d+)/)
    if (macMatch) {
      const major = parseInt(macMatch[1], 10)
      const minor = parseInt(macMatch[2], 10)
      if (major === 10 && minor >= 15) return 13 + (minor - 15)
      if (major >= 11) return major + 2
    }
    // Can't parse, but only iPadOS 13+ spoofs desktop UA — assume modern
    return 16.4
  }

  return null
}

export type DevicePlatform = 'ios' | 'android' | 'web'

/** "web" means a desktop browser — Mac, Windows, or Linux. */
export function getDevicePlatform(): DevicePlatform {
  if (typeof window === 'undefined') return 'web'

  if (isIOSDevice()) return 'ios'

  if (/Android/.test(navigator.userAgent)) return 'android'

  return 'web'
}

export type ShortcutPlatform = 'apple' | 'windows' | 'other'

// On Apple, Ctrl-F is the emacs forward-char key in text fields, so only Meta is Mod.
export function isApplePlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)
}

export function isWindowsPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
}

export function getShortcutPlatform(): ShortcutPlatform {
  if (isApplePlatform()) return 'apple'
  if (isWindowsPlatform()) return 'windows'
  return 'other'
}
