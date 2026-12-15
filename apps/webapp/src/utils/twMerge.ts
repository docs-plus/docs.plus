import { extendTailwindMerge } from 'tailwind-merge'

/**
 * The only twMerge in the webapp. It knows `--text-meta` and `--radius-floating` (plus daisyUI
 * radii) in `globals.scss` `@theme`. Stock tailwind-merge reads `text-meta` as a colour and does
 * not deduplicate custom `rounded-*` tokens. ESLint blocks stock `twMerge`; use this one.
 */
export const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['meta'],
      radius: ['floating', 'box', 'field', 'selector']
    }
  }
})
