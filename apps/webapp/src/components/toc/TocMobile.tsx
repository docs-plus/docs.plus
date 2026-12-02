import AppendHeadingButton from '@components/pages/document/components/AppendHeadingButton'
import React from 'react'

import { useSectionChangesSync, useToc, useTocAutoScroll } from './hooks'
import { TOC_CLASSES } from './tocClasses'
import { TocEmptyState } from './TocEmptyState'
import { TocItemBody } from './TocItemBody'

interface TocMobileProps {
  className?: string
}

function TocMobileComponent({ className = '' }: TocMobileProps) {
  const { items, nested: nestedItems, toggleSection } = useToc()
  useTocAutoScroll()
  useSectionChangesSync()

  return (
    <div className={className}>
      {!items.length ? (
        <TocEmptyState />
      ) : (
        <>
          <ul className={`${TOC_CLASSES.list} menu my-2 w-full p-0`}>
            {nestedItems.map(({ item, nodes }) => (
              <TocItemBody
                key={item.id}
                item={item}
                nestedNodes={nodes}
                onToggle={toggleSection}
                variant="mobile"
              />
            ))}
          </ul>
          <AppendHeadingButton className="mt-4" />
        </>
      )}
    </div>
  )
}

export const TocMobile = React.memo(TocMobileComponent)
