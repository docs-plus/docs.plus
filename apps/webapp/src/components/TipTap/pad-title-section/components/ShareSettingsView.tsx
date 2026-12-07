import type { DocumentAgentAccessPolicy } from '@utils/fetchDocument'

import { AGENT_ACCESS_POLICY_OPTIONS, DEFAULT_AGENT_ACCESS_POLICY } from '../utils/shareConfig'
import { ShareRadioGroup } from './ShareRadioGroup'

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

      <ShareRadioGroup
        label="Connected AI apps"
        value={policy}
        disabled={disabled}
        onChange={onChange}
        options={AGENT_ACCESS_POLICY_OPTIONS}
      />
    </div>
  )
}
