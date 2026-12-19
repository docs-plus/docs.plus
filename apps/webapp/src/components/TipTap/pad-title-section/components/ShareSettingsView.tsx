import { ToggleRow } from '@components/ui/ToggleRow'
import type { DocumentAgentAccessPolicy } from '@utils/fetchDocument'

import { AGENT_ACCESS_POLICY_OPTIONS, DEFAULT_AGENT_ACCESS_POLICY } from '../utils/shareConfig'
import {
  type OwnershipTransferSettingsProps,
  OwnershipTransferSettingsSection
} from './OwnershipTransferSection'
import { ShareRadioGroup } from './ShareRadioGroup'

interface ShareSettingsViewProps {
  policy: DocumentAgentAccessPolicy | undefined
  disableViewerExport?: boolean
  disabled?: boolean
  onChange: (policy: DocumentAgentAccessPolicy) => void
  onToggleDisableViewerExport?: (disableViewerExport: boolean) => void
  transfer?: OwnershipTransferSettingsProps
}

/** Owner-only Sharing settings view hosting Connected AI apps, export limits, and ownership transfer. */
export function ShareSettingsView({
  policy = DEFAULT_AGENT_ACCESS_POLICY,
  disableViewerExport = false,
  disabled = false,
  onChange,
  onToggleDisableViewerExport,
  transfer
}: ShareSettingsViewProps) {
  return (
    <div className="flex flex-col gap-4">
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

      {onToggleDisableViewerExport ? (
        <div className="border-base-300 flex flex-col gap-1 border-t pt-4">
          <h3 className="text-base-content text-sm font-semibold">Export, print, and copy</h3>
          <ToggleRow
            label="Block export, print, and copy for Can view and Can comment"
            description="Hides export, print, and copy buttons. People can still take screenshots."
            checked={disableViewerExport}
            disabled={disabled}
            onChange={onToggleDisableViewerExport}
            className="py-2"
          />
        </div>
      ) : null}

      {transfer ? <OwnershipTransferSettingsSection {...transfer} /> : null}
    </div>
  )
}
