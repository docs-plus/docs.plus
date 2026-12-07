import { isUsableTocId } from './canonical'
import { isRecord, readHeadingLevel } from './internal'
import type { PmJsonNode } from './sections'

/** Structural document shape accepted by `headingIdPlan` and `carryHeadingIds` (matches `PmJsonDoc` and TipTap `JSONContent`). */
export interface HeadingDocLike {
  type?: string
  content?: Array<{ type?: string; attrs?: Record<string, unknown> }>
}

/** One top-level heading in the shape `pickHeadingIds` compares. */
export interface HeadingRecord {
  level: number
  text: string
  /** Ancestor heading texts in flat document order. */
  path: string
  /** Plain text up to the next heading, whitespace collapsed. */
  body: string
  id: string | null
}

export interface PickHeadingIdsOptions {
  /** IDs that must never be handed out (for example `documentId` or table IDs). */
  reservedIds?: ReadonlySet<string>
  /** Explicit incoming heading IDs locked per index; locked entries stay verbatim. */
  lockedIncoming?: ReadonlyArray<string | null>
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Iterative plain text walk so deep stored snapshots cannot overflow the stack. */
const plainText = (root: PmJsonNode): string => {
  const out: string[] = []
  const stack: Array<PmJsonNode | ' '> = [root]

  while (stack.length > 0) {
    const item = stack.pop()
    if (item === undefined) continue
    if (item === ' ') {
      out.push(' ')
      continue
    }
    if (item.type === 'hardBreak') {
      out.push(' ')
      continue
    }
    if (typeof item.text === 'string') {
      out.push(item.text)
      continue
    }
    const children = item.content
    if (!Array.isArray(children) || children.length === 0) continue
    const inline = children.some((child) => isRecord(child) && child.type === 'text')
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i]
      if (!isRecord(child)) continue
      if (!inline && i < children.length - 1) stack.push(' ')
      stack.push(child)
    }
  }

  return out.join('')
}

/** Extracts top-level headings with ancestor path and collapsed body text. */
export const headingRecords = (
  doc: { content?: readonly unknown[] } | null | undefined
): HeadingRecord[] => {
  const records: HeadingRecord[] = []
  const bodies: string[][] = []
  const stack: HeadingRecord[] = []
  const content = doc && Array.isArray(doc.content) ? doc.content : []

  for (const node of content) {
    if (!isRecord(node)) continue
    if (node.type !== 'heading') {
      bodies.at(-1)?.push(plainText(node as PmJsonNode))
      continue
    }
    const attrs = isRecord(node.attrs) ? node.attrs : {}
    const level = readHeadingLevel(attrs.level)
    while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop()
    const rawId = attrs['toc-id']
    const record: HeadingRecord = {
      level,
      text: collapse(plainText(node as PmJsonNode)),
      path: JSON.stringify(stack.map((h) => h.text)),
      body: '',
      id: isUsableTocId(rawId) ? rawId : null
    }
    records.push(record)
    bodies.push([])
    stack.push(record)
  }

  records.forEach((record, i) => {
    record.body = collapse(bodies[i].join(' '))
  })
  return records
}

const countBy = (
  records: readonly HeadingRecord[],
  key: (h: HeadingRecord) => string
): Map<string, number> => {
  const counts = new Map<string, number>()
  for (const h of records) counts.set(key(h), (counts.get(key(h)) ?? 0) + 1)
  return counts
}

type IdHeading = HeadingRecord & { id: string }

/** Only the first copy of a repeated id owns it, so no id goes out twice. */
const firstCopies = (old: readonly HeadingRecord[]): IdHeading[] => {
  const seen = new Set<string>()
  return old.filter((h): h is IdHeading => {
    if (h.id === null || seen.has(h.id)) return false
    seen.add(h.id)
    return true
  })
}

const pushBucket = <T>(buckets: Map<string, T[]>, key: string, item: T): void => {
  const list = buckets.get(key)
  if (list) list.push(item)
  else buckets.set(key, [item])
}

/**
 * Picks the old `toc-id` for each incoming heading, or `null` for a fresh id.
 * Runs strict tiers in order so weak matches never steal from strong matches.
 */
export const pickHeadingIds = (
  old: readonly HeadingRecord[],
  incoming: readonly HeadingRecord[],
  options?: PickHeadingIdsOptions
): (string | null)[] => {
  const reserved = new Set<string>(options?.reservedIds ?? [])
  const lockedIncoming = options?.lockedIncoming ?? []
  const used = new Set<string>()
  const picked = incoming.map((_, i): string | null => {
    const locked = lockedIncoming[i]
    if (typeof locked === 'string' && locked.length > 0) {
      used.add(locked)
      reserved.add(locked)
      return locked
    }
    return null
  })

  const candidates = firstCopies(old).filter((h) => !reserved.has(h.id))

  const claimFrom = (
    buckets: Map<string, IdHeading[]>,
    cursors: Map<string, number>,
    key: string
  ): IdHeading | undefined => {
    const list = buckets.get(key)
    if (!list) return undefined
    let idx = cursors.get(key) ?? 0
    while (idx < list.length && used.has(list[idx].id)) idx += 1
    cursors.set(key, idx)
    if (idx >= list.length) return undefined
    cursors.set(key, idx + 1)
    return list[idx]
  }

  const tier = (key: (h: HeadingRecord) => string | null): void => {
    const freeByKey = new Map<string, IdHeading[]>()
    const freeByKeyBody = new Map<string, IdHeading[]>()
    for (const h of candidates) {
      if (used.has(h.id)) continue
      const k = key(h)
      if (k === null) continue
      pushBucket(freeByKey, k, h)
      pushBucket(freeByKeyBody, `${k}\0${h.body}`, h)
    }
    if (freeByKey.size === 0) return

    // A same-body old heading wins a tie, then document order — O(B) via per-bucket cursors.
    const bodyCursors = new Map<string, number>()
    for (let i = 0; i < incoming.length; i += 1) {
      if (picked[i] !== null) continue
      const h = incoming[i]
      const k = key(h)
      if (k === null) continue
      const match = claimFrom(freeByKeyBody, bodyCursors, `${k}\0${h.body}`)
      if (!match) continue
      picked[i] = match.id
      used.add(match.id)
    }

    const keyCursors = new Map<string, number>()
    for (let i = 0; i < incoming.length; i += 1) {
      if (picked[i] !== null) continue
      const h = incoming[i]
      const k = key(h)
      if (k === null) continue
      const match = claimFrom(freeByKey, keyCursors, k)
      if (!match) continue
      picked[i] = match.id
      used.add(match.id)
    }
  }

  tier((h) => (h.text ? JSON.stringify([h.level, h.text, h.path]) : null))
  tier((h) => (h.text ? JSON.stringify([h.level, h.text]) : null))
  tier((h) => h.text || null)

  // A rename: the section body appears once on each side.
  const oldBodies = countBy(old, (h) => h.body)
  const newBodies = countBy(incoming, (h) => h.body)
  tier((h) =>
    h.body && oldBodies.get(h.body) === 1 && newBodies.get(h.body) === 1 ? h.body : null
  )

  return picked
}

const singleReservedOption = (reservedId: string | null): PickHeadingIdsOptions | undefined =>
  reservedId ? { reservedIds: new Set([reservedId]) } : undefined

/** Reports which old heading IDs survive a replace and which drop. */
export const headingIdPlan = (
  current: HeadingDocLike,
  imported: HeadingDocLike,
  reservedId: string | null = null
): { kept: IdHeading[]; dropped: IdHeading[] } => {
  const old = headingRecords(current)
  const carried = new Set(
    pickHeadingIds(old, headingRecords(imported), singleReservedOption(reservedId))
  )
  const withId = firstCopies(old)
  return {
    kept: withId.filter((h) => carried.has(h.id)),
    dropped: withId.filter((h) => !carried.has(h.id))
  }
}

/** Carries matching old `toc-id`s onto imported top-level headings. */
export const carryHeadingIds = <TDoc extends HeadingDocLike>(
  current: HeadingDocLike,
  imported: TDoc,
  reservedId: string | null = null
): TDoc => {
  const picked = pickHeadingIds(
    headingRecords(current),
    headingRecords(imported),
    singleReservedOption(reservedId)
  )
  let index = 0
  return {
    ...imported,
    content: imported.content?.map((node) => {
      if (node.type !== 'heading') return node
      const id = picked[index++]
      const { 'toc-id': _incoming, ...attrs } = node.attrs ?? {}
      return { ...node, attrs: id ? { ...attrs, 'toc-id': id } : attrs }
    })
  }
}
