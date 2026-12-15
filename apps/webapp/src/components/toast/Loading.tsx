import { twMerge } from '@utils/twMerge'
import toast from 'react-hot-toast'

export const Loading = (content: React.ReactNode) => {
  return toast.custom(
    (t) => (
      <div
        className={twMerge(
          'pointer-events-auto flex max-w-md items-center gap-3',
          'rounded-floating px-4 py-3',
          // Theme-aware inverse surface (light-dark via color-scheme, no dark: variant)
          'surface-inverse-raised',
          'shadow-xl',
          'motion-safe:transition-[opacity,transform] motion-safe:duration-200 motion-safe:ease-out',
          t.visible ? 'translate-y-0 opacity-100' : 'opacity-0 motion-safe:translate-y-2',
          // Functional 300ms delay, not motion: a fast job never flashes its spinner.
          // `backwards` fill hands opacity back to the exit transition afterwards.
          'motion-safe:animate-[doc-content-in_120ms_ease-out_300ms_backwards] motion-reduce:animate-[doc-content-in_0ms_step-end_300ms_backwards]'
        )}
        role="status"
        aria-live="polite">
        <span className="loading loading-spinner loading-sm shrink-0" aria-hidden="true" />

        <div className="flex-1 text-sm font-medium">{content}</div>
      </div>
    ),
    { duration: Infinity }
  )
}
