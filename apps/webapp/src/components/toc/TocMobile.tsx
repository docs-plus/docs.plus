import AppendHeadingButton from '@components/pages/document/components/AppendHeadingButton'
import React from 'react'

import { useToc, useTocAutoScroll } from './hooks'
import { TOC_CLASSES } from './tocClasses'
import { TocEmptyState } from './TocEmptyState'
import { TocItemBody } from './TocItemBody'
import { TocSurfaceProvider } from './TocSurfaceContext'

interface TocMobileProps {
  className?: string
}

function TocMobileComponent({ className = '' }: TocMobileProps) {
  const { items, nested: nestedItems, toggleSection } = useToc()
  useTocAutoScroll()

  return (
    <div className={className}>
      {!items.length ? (
        <TocEmptyState />
      ) : (
        <>
          <TocSurfaceProvider density="mobile" onToggle={toggleSection}>
            <ul className={`${TOC_CLASSES.list} menu my-2 w-full p-0`}>
              {nestedItems.map(({ item, nodes }) => (
                <TocItemBody key={item.id} item={item} nestedNodes={nodes} />
              ))}
            </ul>
          </TocSurfaceProvider>
          <AppendHeadingButton className="mt-4" />
        </>
      )}
    </div>
  )
}

export const TocMobile = React.memo(TocMobileComponent)
