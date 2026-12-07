import { Icons } from '@icons'
import { twMerge } from '@utils/twMerge'

import type { ShareRadioOption } from '../types'

interface ShareRadioGroupProps<T extends string> {
  label: string
  options: readonly ShareRadioOption<T>[]
  value: T
  onChange: (value: T) => void
  disabled?: boolean
  /** When true, clicking the already-selected option still invokes `onChange` (e.g. sheet drill-ins). */
  allowReselect?: boolean
  className?: string
}

/** Single radio-card selector shared across Share settings, compose, invite link, and mobile drill-ins. */
export function ShareRadioGroup<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled = false,
  allowReselect = false,
  className
}: ShareRadioGroupProps<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={twMerge('flex flex-col gap-1.5', className)}>
      {options.map((option) => {
        const selected = option.value === value
        const OptionIcon = option.icon
        const hasDescription = Boolean(option.description)

        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => {
              if (!selected || allowReselect) onChange(option.value)
            }}
            className={twMerge(
              'rounded-field flex min-h-11 w-full justify-between border px-3 text-left transition-colors',
              hasDescription ? 'items-start gap-3 py-2.5' : 'items-center gap-2 py-2 text-sm',
              'focus-visible:ring-primary focus-visible:ring-2 focus-visible:outline-none',
              'disabled:cursor-not-allowed disabled:opacity-60',
              selected
                ? 'border-primary/40 bg-primary/10 font-medium text-[var(--primary-ink)]'
                : 'border-base-300 bg-base-100 text-base-content hover:bg-base-200'
            )}>
            {OptionIcon ? (
              <OptionIcon size={18} className="mt-0.5 shrink-0 opacity-70" aria-hidden />
            ) : null}
            <span
              className={twMerge(
                'flex min-w-0 flex-1',
                hasDescription ? 'flex-col gap-0.5' : 'items-center gap-2'
              )}>
              <span className={hasDescription ? 'text-sm font-medium' : 'truncate'}>
                {option.label}
              </span>
              {option.hint ? (
                <span className="text-meta text-base-content/60 shrink-0 font-normal">
                  {option.hint}
                </span>
              ) : null}
              {option.description ? (
                <span className="text-meta text-base-content/60 font-normal">
                  {option.description}
                </span>
              ) : null}
            </span>
            {selected ? (
              <Icons.check
                size={16}
                className={twMerge('text-primary shrink-0', hasDescription && 'mt-0.5')}
                aria-hidden
              />
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
