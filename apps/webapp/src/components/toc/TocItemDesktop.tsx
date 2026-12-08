import { useDraggable } from '@dnd-kit/core'
import type { TocItem as TocItemType } from '@types'
import { memo } from 'react'

import { TocItemBody } from './TocItemBody'
import { useTocSurface } from './TocSurfaceContext'
import type { NestedTocNode } from './utils/buildNestedToc'

interface TocItemDesktopProps {
  item: TocItemType
  nestedNodes: NestedTocNode<TocItemType>[]
}

function renderDesktopChild({ item, nodes }: NestedTocNode<TocItemType>) {
  return <TocItemDesktop key={item.id} item={item} nestedNodes={nodes} />
}

/** Desktop drag shell — the only adapter that may call `useDraggable`. */
function TocItemDesktopComponent({ item, nestedNodes }: TocItemDesktopProps) {
  const { dragLocked, isFullChat, collapsedDragIds } = useTocSurface()

  // R3: the Title never moves; a locked/offline pad or Full Chat channel sidebar starts no drag.
  const canDrag = !item.isTitle && !dragLocked && !isFullChat
  const draggable = useDraggable({
    id: item.id,
    disabled: !canDrag || collapsedDragIds.has(item.id)
  })

  return (
    <TocItemBody
      item={item}
      nestedNodes={nestedNodes}
      draggable={draggable}
      canDrag={canDrag}
      renderChild={renderDesktopChild}
    />
  )
}

export const TocItemDesktop = memo(TocItemDesktopComponent)
