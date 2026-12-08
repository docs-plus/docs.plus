import { useEffect, useState } from 'react'

/** Tracks `(pointer: coarse)` media query changes for touch-sized desktop controls. */
export function useCoarsePointer(): boolean {
  const [isCoarse, setIsCoarse] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia('(pointer: coarse)')
    const sync = () => setIsCoarse(mql.matches)
    sync()
    mql.addEventListener('change', sync)
    return () => mql.removeEventListener('change', sync)
  }, [])

  return isCoarse
}
