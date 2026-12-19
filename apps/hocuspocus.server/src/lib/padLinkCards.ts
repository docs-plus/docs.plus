import { normalizeSlug } from './slug'

type ForgetPad = (slugKey: string) => Promise<void>

let forgetPad: ForgetPad | null = null

/**
 * Hides a pad's cached link cards when its access narrows. `src/index.ts` binds it to
 * link-metadata's `forgetPad`. Unbound, as in the worker, it does nothing.
 */
export const setPadCardForgetter = (fn: ForgetPad | null): void => {
  forgetPad = fn
}

/** Best-effort. A write calls it after its commit and never awaits it; it never rejects. */
export const forgetPadCards = async (slug: string): Promise<void> => {
  if (!forgetPad) return
  try {
    await forgetPad(normalizeSlug(slug))
  } catch {
    // The bound function may reject; callers never await this.
  }
}

/** Deduplicates non-empty slugs and forgets every cached link card best-effort. */
export const forgetPadCardsForSlugs = async (
  slugs: Iterable<string | null | undefined>,
  forget: (slug: string) => Promise<void> = forgetPadCards
): Promise<void> => {
  const unique = new Set<string>()
  for (const raw of slugs) {
    const trimmed = raw?.trim()
    if (trimmed) unique.add(trimmed)
  }
  if (unique.size === 0) return
  await Promise.allSettled([...unique].map((slug) => forget(slug)))
}
