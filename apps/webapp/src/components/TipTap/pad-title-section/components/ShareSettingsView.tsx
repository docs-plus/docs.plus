import { Icons } from '@icons'
import type { DocumentAgentAccessPolicy } from '@utils/fetchDocument'
import { twMerge } from '@utils/twMerge'

import { AGENT_ACCESS_POLICY_OPTIONS, DEFAULT_AGENT_ACCESS_POLICY } from '../utils/shareConfig'

interface ShareSettingsViewProps {
  policy: DocumentAgentAccessPolicy | undefined
  disabled?: boolean
  onChange: (policy: DocumentAgentAccessPolicy) => void
}

/** Owner-only Sharing settings view hosting the 4-tier Connected AI apps policy selector. */
export function ShareSettingsView({
  policy = DEFAULT_AGENT_ACCESS_POLICY,
  disabled = false,
  onChange
}: ShareSettingsViewProps) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-base-content text-sm font-semibold">Connected AI apps</h3>
        <p className="text-base-content/60 text-meta">
          Choose what connected AI apps can do with this document.
        </p>
      </div>

      <div role="radiogroup" aria-label="Connected AI apps" className="flex flex-col gap-1.5">
        {AGENT_ACCESS_POLICY_OPTIONS.map((option) => {
          const isSelected = option.value === policy
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={disabled}
              onClick={() => {
                if (!isSelected) onChange(option.value)
              }}
              className={twMerge(
                'rounded-field flex min-h-11 w-full items-start justify-between gap-3 border px-3 py-2.5 text-left transition-colors',
                'focus-visible:ring-primary focus-visible:ring-2 focus-visible:outline-none',
                'disabled:cursor-not-allowed disabled:opacity-60',
                isSelected
                  ? 'border-primary/40 bg-primary/10 text-[var(--primary-ink)]'
                  : 'border-base-300 bg-base-100 text-base-content hover:bg-base-200'
              )}>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium">{option.label}</span>
                <span className="text-meta text-base-content/60 font-normal">
                  {option.description}
                </span>
              </span>
              {isSelected ? (
                <Icons.check size={16} className="text-primary mt-0.5 shrink-0" aria-hidden />
              ) : null}
            </button>
          )
        })}
      </div>
    </div>
  )
}
