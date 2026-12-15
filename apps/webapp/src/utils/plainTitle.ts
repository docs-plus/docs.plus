/** Strips HTML tags defensively so titles render as plain text. */
export function plainTitle(value: string): string {
  let out = value
  let prev: string
  do {
    prev = out
    out = out.replace(/<[^>]*>/g, '')
  } while (out !== prev)
  return out
}
