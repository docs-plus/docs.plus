import { headingRecords, pickHeadingIds } from '@docs.plus/doc-diff'
import type * as Y from 'yjs'

import type { ReplaceHeadingCarry, TiptapDocJson } from '../types'
import { TOC_ID_ATTR } from '../types'
import { generateTocId } from './encodeContent'
import { liveDocJson } from './readContent'

const isTopLevelHeading = (node: unknown): node is Y.XmlElement =>
  typeof node === 'object' && node !== null && 'nodeName' in node && node.nodeName === 'heading'

/**
 * Carries live `toc-id`s onto unstamped top-level headings in `scratch` before a replace.
 * Runs in O(H) via an `ownerById` index so `connection.transact` stays linear on large docs.
 */
export const carryReplaceHeadingIds = (
  liveDoc: Y.Doc,
  scratch: Y.Doc,
  incomingContent: TiptapDocJson,
  carry: ReplaceHeadingCarry
): void => {
  const { explicitIds, reservedIds } = carry
  if (liveDoc.getXmlFragment('default').length === 0) return
  if (explicitIds.every((id) => id !== null)) return

  const scratchHeadings = scratch.getXmlFragment('default').toArray().filter(isTopLevelHeading)
  if (scratchHeadings.length !== explicitIds.length) return

  const oldRecords = headingRecords(liveDocJson(liveDoc))
  if (oldRecords.length === 0) return

  const incomingRecords = headingRecords(incomingContent)
  if (incomingRecords.length !== scratchHeadings.length) return

  const picked = pickHeadingIds(oldRecords, incomingRecords, {
    reservedIds,
    lockedIncoming: explicitIds
  })

  const activeIds = new Set<string>(reservedIds)
  const ownerById = new Map<string, number>()
  const currentIdAt: (string | null)[] = new Array(scratchHeadings.length).fill(null)
  for (let i = 0; i < scratchHeadings.length; i += 1) {
    const id = scratchHeadings[i].getAttribute(TOC_ID_ATTR)
    if (typeof id === 'string' && id.length > 0) {
      activeIds.add(id)
      ownerById.set(id, i)
      currentIdAt[i] = id
    }
  }

  for (let i = 0; i < scratchHeadings.length; i += 1) {
    if (explicitIds[i] !== null) continue
    const carried = picked[i]
    if (!carried || currentIdAt[i] === carried) continue

    const holder = ownerById.get(carried)
    if (holder !== undefined && holder !== i && explicitIds[holder] === null) {
      let fresh = generateTocId()
      while (activeIds.has(fresh)) fresh = generateTocId()
      scratchHeadings[holder].setAttribute(TOC_ID_ATTR, fresh)
      activeIds.add(fresh)
      ownerById.set(fresh, holder)
      currentIdAt[holder] = fresh
    }

    const previous = currentIdAt[i]
    if (previous && ownerById.get(previous) === i) ownerById.delete(previous)
    scratchHeadings[i].setAttribute(TOC_ID_ATTR, carried)
    activeIds.add(carried)
    ownerById.set(carried, i)
    currentIdAt[i] = carried
  }
}
