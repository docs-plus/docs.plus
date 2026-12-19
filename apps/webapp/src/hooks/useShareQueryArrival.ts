import { selectIsSignedIn, useAuthStore } from '@stores'
import { useRouter } from 'next/router'
import { useEffect, useRef } from 'react'

export type ShareArrivalMode = 'requests' | 'open'

/** Pure parser for `?share` and `?share=requests` URL query parameters. */
export function parseShareArrivalQuery(search: string): ShareArrivalMode | null {
  const params = new URLSearchParams(search)
  if (!params.has('share')) return null
  return params.get('share') === 'requests' ? 'requests' : 'open'
}

/**
 * Handles `?share` and `?share=requests` arrival on desktop and mobile pads.
 * For `?share=requests`: holds the query intact while auth hydrates and prompts inline
 * sign-in (with `returnTo`) when signed out, opening Share and stripping `share` once signed in.
 */
export function useShareQueryArrival(onOpenShare: () => void): void {
  const { asPath } = useRouter()
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const authLoading = useAuthStore((state) => state.loading)
  const promptedHrefRef = useRef<string | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const mode = parseShareArrivalQuery(window.location.search)
    if (!mode) {
      promptedHrefRef.current = null
      return
    }

    if (mode === 'requests') {
      if (authLoading && !isSignedIn) return
      if (!isSignedIn) {
        const href = window.location.href
        if (promptedHrefRef.current !== href) {
          promptedHrefRef.current = href
          const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`
          void import('@utils/openInlineSignInDialog').then((m) =>
            m.openInlineSignInDialog({ returnTo })
          )
        }
        return
      }
    }

    promptedHrefRef.current = null
    const url = new URL(window.location.href)
    url.searchParams.delete('share')
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    onOpenShare()
  }, [asPath, authLoading, isSignedIn, onOpenShare])
}
