import { PanelSurfaceSkeleton } from '@components/PanelSurfaceSkeleton'
import { TextLine } from '@components/ui/TextLine'
import { Icons } from '@icons'
import { useAuthStore, useStore } from '@stores'
import { selectCallerUserId } from '@utils/documentAccessPolicy'

import { DocumentAccessWell } from './DocumentAccessWell'
import { documentSettingsRows } from './documentSettingsRows'

export const DocumentSettingsSkeleton = () => {
  const callerUserId = useAuthStore(selectCallerUserId)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const metadata = useStore((state) => state.settings.metadata)

  const rows = documentSettingsRows({ userId: callerUserId, isAuthServiceAvailable, metadata })

  return (
    <PanelSurfaceSkeleton titleWidthClassName="w-20">
      <DocumentAccessWell rows={rows} />

      <div className="flex flex-col gap-4 p-4">
        <div className="rounded-box border-base-300 bg-base-100 flex flex-col gap-3 border p-4">
          <div className="flex items-center gap-2">
            <Icons.info size={16} aria-hidden className="text-base-content/50 shrink-0" />
            <TextLine bone="h-4 w-14" />
          </div>
          <div className="flex flex-col gap-1.5">
            <TextLine bone="h-3.5 w-full" />
            <TextLine bone="h-3.5 w-2/3" />
          </div>
        </div>

        <div className="rounded-box border-base-300 bg-base-100 flex flex-col gap-3 border p-4">
          <div className="flex items-center gap-2">
            <Icons.share size={16} aria-hidden className="text-base-content/50 shrink-0" />
            <TextLine bone="h-4 w-20" />
          </div>
          <div className="flex flex-col">
            {Array.from({ length: 3 }, (_, idx) => (
              <div key={idx} className="flex items-center gap-2.5 py-1.5">
                <div className="skeleton size-8 shrink-0 rounded-full" />
                <div className="min-w-0 flex-1">
                  <TextLine bone="h-3.5 w-2/3" />
                  <TextLine bone="h-3 w-1/2" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </PanelSurfaceSkeleton>
  )
}

export default DocumentSettingsSkeleton
