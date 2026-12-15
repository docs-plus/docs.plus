import { Banner } from '@components/ui/Banner'

import type { PadTitleChangeNotice } from './types'

type HistoryEditorVariant = 'desktop' | 'mobile'

const WRAP: Record<HistoryEditorVariant, string> = {
  desktop: 'mt-4 mb-2 w-full max-w-[var(--pad-sheet-max-width)]',
  mobile: 'mt-3 mb-2 w-full px-3'
}

export function HistoryPadTitleNotice({
  notice,
  variant
}: {
  notice: PadTitleChangeNotice
  variant: HistoryEditorVariant
}) {
  return (
    <div className={WRAP[variant]}>
      <Banner tone="info" className="leading-snug">
        <p>
          <span className="font-semibold">
            {notice.userName === 'someone' ? 'someone' : `@${notice.userName}`}
          </span>
          <span className="text-base-content/70"> renamed this document</span>
        </p>
        <p className="min-w-0 break-words">
          <span className="font-medium">&ldquo;{notice.titleFrom}&rdquo;</span>
          <span aria-hidden className="text-base-content/50 mx-1.5">
            →
          </span>
          <span className="font-medium">&ldquo;{notice.titleTo}&rdquo;</span>
        </p>
      </Banner>
    </div>
  )
}
