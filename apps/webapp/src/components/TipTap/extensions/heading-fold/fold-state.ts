import type { Node as PMNode } from '@tiptap/pm/model'
import { type EditorState, PluginKey, type Transaction } from '@tiptap/pm/state'

import { getTocId, setsDiffer } from '../shared'
import {
  estimateVisibleSectionHeight,
  isFoldReducedMotion,
  scanSectionInDoc
} from './helpers/fold-metrics'
import type {
  FoldAnimationPhase,
  FoldAnnouncement,
  FoldCoreState,
  FoldMetrics,
  FoldOverrideOwner,
  FoldOverridePatch,
  FoldSnapshot,
  HeadingFoldState,
  InternalFoldOp,
  ToggleFoldOptions,
  TransientRevealOwner
} from './types'

export const headingFoldPluginKey = new PluginKey<HeadingFoldState>('headingFold')

export const FOLD_CARET_LIFT_META = 'headingFoldCaretLift'

/** Highest-priority override wins: `'full-read' > 'history-section' > 'filter'`. */
const OVERRIDE_PRIORITY: readonly FoldOverrideOwner[] = ['full-read', 'history-section', 'filter']

export const EMPTY_SET: ReadonlySet<string> = new Set<string>()
export const EMPTY_METRICS: ReadonlyMap<string, FoldMetrics> = new Map()
export const EMPTY_ANIMATING: ReadonlyMap<string, FoldAnimationPhase> = new Map()
const EMPTY_OVERRIDES: ReadonlyMap<FoldOverrideOwner, ReadonlySet<string>> = new Map()
const EMPTY_TRANSIENT: ReadonlyMap<TransientRevealOwner, ReadonlySet<string>> = new Map()
const EMPTY_FOLD_SNAPSHOT: FoldSnapshot = { foldedIds: EMPTY_SET, animating: EMPTY_ANIMATING }

interface FoldLayers {
  baseFolded: ReadonlySet<string>
  sessionRevealed: ReadonlySet<string>
  overrides: ReadonlyMap<FoldOverrideOwner, ReadonlySet<string>>
  transientReveal: ReadonlyMap<TransientRevealOwner, ReadonlySet<string>>
}

interface WorkingFoldState extends FoldLayers {
  foldMetrics: ReadonlyMap<string, FoldMetrics>
  animating: ReadonlyMap<string, FoldAnimationPhase>
  announcement: FoldAnnouncement | null
  needsDecoRebuild: boolean
  changed: boolean
}

function activeOverrideOwner(
  overrides: ReadonlyMap<FoldOverrideOwner, ReadonlySet<string>>
): FoldOverrideOwner | null {
  for (const owner of OVERRIDE_PRIORITY) {
    if (overrides.has(owner)) return owner
  }
  return null
}

function deriveBaseline(layers: FoldLayers): ReadonlySet<string> {
  const owner = activeOverrideOwner(layers.overrides)
  if (owner !== null) {
    return layers.overrides.get(owner) ?? EMPTY_SET
  }
  const { baseFolded, sessionRevealed } = layers
  if (baseFolded.size === 0 || sessionRevealed.size === 0) return baseFolded

  let anyRemoved = false
  for (const id of sessionRevealed) {
    if (baseFolded.has(id)) {
      anyRemoved = true
      break
    }
  }
  if (!anyRemoved) return baseFolded

  const out = new Set<string>()
  for (const id of baseFolded) {
    if (!sessionRevealed.has(id)) out.add(id)
  }
  return out
}

function deriveFoldedIds(
  layers: FoldLayers,
  excludeTransientOwner?: TransientRevealOwner
): ReadonlySet<string> {
  const baseline = deriveBaseline(layers)
  if (baseline.size === 0 || layers.transientReveal.size === 0) return baseline

  let anySubtracted = false
  for (const [owner, revealed] of layers.transientReveal) {
    if (owner === excludeTransientOwner || revealed.size === 0) continue
    for (const id of revealed) {
      if (baseline.has(id)) {
        anySubtracted = true
        break
      }
    }
    if (anySubtracted) break
  }
  if (!anySubtracted) return baseline

  const out = new Set<string>()
  for (const id of baseline) {
    let hiddenByTransient = false
    for (const [owner, revealed] of layers.transientReveal) {
      if (owner === excludeTransientOwner) continue
      if (revealed.has(id)) {
        hiddenByTransient = true
        break
      }
    }
    if (!hiddenByTransient) out.add(id)
  }
  return out
}

function appendFoldOp(tr: Transaction, op: InternalFoldOp): Transaction {
  const existing = tr.getMeta(headingFoldPluginKey) as readonly InternalFoldOp[] | undefined
  tr.setMeta(headingFoldPluginKey, existing ? [...existing, op] : [op])
  return tr
}

export function getFoldOps(tr: Transaction): readonly InternalFoldOp[] | undefined {
  return tr.getMeta(headingFoldPluginKey) as readonly InternalFoldOp[] | undefined
}

export function endFoldAnimation(
  tr: Transaction,
  id: string,
  expectedPhase?: FoldAnimationPhase
): Transaction {
  return appendFoldOp(tr, { type: 'endAnimation', id, expectedPhase })
}

export function toggleFold(tr: Transaction, id: string, options?: ToggleFoldOptions): Transaction {
  return appendFoldOp(tr, { type: 'toggle', id, ...options })
}

export function foldAllSections(tr: Transaction, ids?: Iterable<string>): Transaction {
  return appendFoldOp(tr, {
    type: 'foldAll',
    ids: ids !== undefined ? new Set(ids) : undefined
  })
}

export function unfoldAllSections(tr: Transaction): Transaction {
  return appendFoldOp(tr, { type: 'unfoldAll' })
}

export function revealFoldIds(tr: Transaction, ids: Iterable<string>): Transaction {
  return appendFoldOp(tr, { type: 'reveal', ids: new Set(ids) })
}

export function setFoldOverride(
  tr: Transaction,
  owner: FoldOverrideOwner,
  ids: Iterable<string>
): Transaction {
  return appendFoldOp(tr, { type: 'setOverride', owner, ids: new Set(ids) })
}

export function patchFoldOverride(
  tr: Transaction,
  owner: FoldOverrideOwner,
  patch: FoldOverridePatch
): Transaction {
  return appendFoldOp(tr, {
    type: 'patchOverride',
    owner,
    add: patch.add ? new Set(patch.add) : undefined,
    remove: patch.remove ? new Set(patch.remove) : undefined
  })
}

export function clearFoldOverride(tr: Transaction, owner: FoldOverrideOwner): Transaction {
  return appendFoldOp(tr, { type: 'clearOverride', owner })
}

export function setTransientReveal(
  tr: Transaction,
  owner: TransientRevealOwner,
  ids: Iterable<string>
): Transaction {
  return appendFoldOp(tr, { type: 'setTransientReveal', owner, ids: new Set(ids) })
}

export function clearTransientReveal(tr: Transaction, owner: TransientRevealOwner): Transaction {
  return appendFoldOp(tr, { type: 'clearTransientReveal', owner })
}

export function getFoldedIds(state: EditorState): ReadonlySet<string> {
  return headingFoldPluginKey.getState(state)?.foldedIds ?? EMPTY_SET
}

export function getFoldedIdsWithoutTransient(
  state: EditorState,
  owner: TransientRevealOwner
): ReadonlySet<string> {
  const fold = headingFoldPluginKey.getState(state)
  if (!fold) return EMPTY_SET
  if (!fold.transientReveal.has(owner)) return fold.foldedIds
  return deriveFoldedIds(fold, owner)
}

export function getFoldOverrideIds(
  state: EditorState,
  owner: FoldOverrideOwner
): ReadonlySet<string> | undefined {
  return headingFoldPluginKey.getState(state)?.overrides.get(owner)
}

export function getFoldSnapshot(state?: EditorState | null): FoldSnapshot {
  if (!state) return EMPTY_FOLD_SNAPSHOT
  const fold = headingFoldPluginKey.getState(state)
  return fold ? { foldedIds: fold.foldedIds, animating: fold.animating } : EMPTY_FOLD_SNAPSHOT
}

export function isHeadingFolded(state: EditorState, id: string): boolean {
  const fold = headingFoldPluginKey.getState(state)
  return Boolean(fold && fold.foldedIds.has(id) && fold.animating.get(id) !== 'unfolding')
}

export function hasFoldOverride(state: EditorState, owner?: FoldOverrideOwner): boolean {
  const fold = headingFoldPluginKey.getState(state)
  if (!fold) return false
  return owner !== undefined ? fold.overrides.has(owner) : fold.overrides.size > 0
}

export function isFoldCaretLiftTransaction(tr: Transaction): boolean {
  return Boolean(tr.getMeta(FOLD_CARET_LIFT_META))
}

export function isFoldTransaction(tr: Transaction): boolean {
  return Boolean(tr.getMeta(headingFoldPluginKey))
}

function isEffectivelyFoldedInSnapshot(snap: FoldSnapshot, id: string): boolean {
  return snap.foldedIds.has(id) && snap.animating.get(id) !== 'unfolding'
}

function effectiveFoldedCount(snap: FoldSnapshot): number {
  let count = snap.foldedIds.size
  for (const [id, phase] of snap.animating) {
    if (phase === 'unfolding' && snap.foldedIds.has(id)) count--
  }
  return count
}

/** True when the effective open/closed fold state differs between two snapshots. */
export function hasFoldChange(prev: FoldSnapshot, next: FoldSnapshot): boolean {
  if (prev.foldedIds === next.foldedIds && prev.animating === next.animating) return false
  if (effectiveFoldedCount(prev) !== effectiveFoldedCount(next)) return true
  for (const id of prev.foldedIds) {
    if (prev.animating.get(id) === 'unfolding') continue
    if (!isEffectivelyFoldedInSnapshot(next, id)) return true
  }
  return false
}

export function createInitialFoldCore(initialFoldedIds: ReadonlySet<string>): FoldCoreState {
  const baseFolded: ReadonlySet<string> =
    initialFoldedIds.size > 0 ? new Set(initialFoldedIds) : EMPTY_SET
  return {
    baseFolded,
    sessionRevealed: EMPTY_SET,
    overrides: EMPTY_OVERRIDES,
    transientReveal: EMPTY_TRANSIENT,
    foldedIds: baseFolded,
    foldMetrics: EMPTY_METRICS,
    animating: EMPTY_ANIMATING
  }
}

function pruneSet(source: ReadonlySet<string>, stale: ReadonlySet<string>): ReadonlySet<string> {
  if (source.size === 0 || stale.size === 0) return source
  let next: Set<string> | null = null
  for (const id of stale) {
    if (source.has(id)) {
      next ??= new Set(source)
      next.delete(id)
    }
  }
  return next ?? source
}

function pruneOwnerMap<K extends string>(
  source: ReadonlyMap<K, ReadonlySet<string>>,
  stale: ReadonlySet<string>,
  deleteWhenEmpty: boolean
): ReadonlyMap<K, ReadonlySet<string>> {
  if (source.size === 0 || stale.size === 0) return source
  let next: Map<K, ReadonlySet<string>> | null = null
  for (const [owner, set] of source) {
    const pruned = pruneSet(set, stale)
    if (pruned !== set) {
      next ??= new Map(source)
      if (deleteWhenEmpty && pruned.size === 0) {
        next.delete(owner)
      } else {
        next.set(owner, pruned)
      }
    }
  }
  return next ?? source
}

function mutateActiveLayer(working: WorkingFoldState, id: string, add: boolean): void {
  const owner = activeOverrideOwner(working.overrides)
  if (owner !== null) {
    const current = working.overrides.get(owner) ?? EMPTY_SET
    if (current.has(id) === add) return
    const nextSet = new Set(current)
    if (add) nextSet.add(id)
    else nextSet.delete(id)
    const nextOverrides = new Map(working.overrides)
    nextOverrides.set(owner, nextSet)
    working.overrides = nextOverrides
    return
  }

  if (working.baseFolded.has(id) !== add) {
    const nextBase = new Set(working.baseFolded)
    if (add) nextBase.add(id)
    else nextBase.delete(id)
    working.baseFolded = nextBase
  }
  if (working.sessionRevealed.has(id)) {
    const nextRevealed = new Set(working.sessionRevealed)
    nextRevealed.delete(id)
    working.sessionRevealed = nextRevealed
  }
}

function collectFoldableHeadingIds(doc: PMNode): Set<string> {
  const ids = new Set<string>()
  const count = doc.content.childCount
  for (let i = 0; i < count; i++) {
    const child = doc.content.child(i)
    if (child.type.name !== 'heading') continue
    const level = child.attrs.level as number
    // Keep child-0 H1 document title open so foldAll never hides the entire pad.
    if (i === 0 && level === 1) continue
    const id = getTocId(child.attrs)
    if (!id || i + 1 >= count) continue
    const next = doc.content.child(i + 1)
    if (next.type.name !== 'heading' || (next.attrs.level as number) > level) {
      ids.add(id)
    }
  }
  return ids
}

function pruneMap<V>(
  source: ReadonlyMap<string, V>,
  ids: Iterable<string>
): ReadonlyMap<string, V> {
  if (source.size === 0) return source
  let next: Map<string, V> | null = null
  for (const id of ids) {
    if (source.has(id)) {
      next ??= new Map(source)
      next.delete(id)
    }
  }
  return next ?? source
}

function dropTransitions(working: WorkingFoldState, ids: Iterable<string>): boolean {
  const nextMetrics = pruneMap(working.foldMetrics, ids)
  const nextAnimating = pruneMap(working.animating, ids)
  const mutated = nextMetrics !== working.foldMetrics || nextAnimating !== working.animating
  working.foldMetrics = nextMetrics
  working.animating = nextAnimating
  return mutated
}

function clearAllTransitions(working: WorkingFoldState): boolean {
  const hadAny = working.foldMetrics.size > 0 || working.animating.size > 0
  if (working.foldMetrics.size > 0) working.foldMetrics = EMPTY_METRICS
  if (working.animating.size > 0) working.animating = EMPTY_ANIMATING
  return hadAny
}

function clearTransitionStateForDiff(
  working: WorkingFoldState,
  prevFolded: ReadonlySet<string>,
  nextFolded: ReadonlySet<string>
): void {
  if (working.foldMetrics.size === 0 && working.animating.size === 0) return
  const diff: string[] = []
  for (const id of prevFolded) if (!nextFolded.has(id)) diff.push(id)
  for (const id of nextFolded) if (!prevFolded.has(id)) diff.push(id)
  if (diff.length > 0) dropTransitions(working, diff)
}

function completeUnfold(working: WorkingFoldState, id: string): void {
  mutateActiveLayer(working, id, false)
  dropTransitions(working, [id])
  working.needsDecoRebuild = true
}

function applyToggleOp(
  working: WorkingFoldState,
  op: Extract<InternalFoldOp, { type: 'toggle' }>,
  doc: PMNode
): void {
  const { id } = op
  if (!id) return
  const currentFolded = deriveFoldedIds(working)
  const prevPhase = working.animating.get(id)
  const isFolded = currentFolded.has(id)

  // Crinkle click is unfold-only; ignore if already unfolding or already open.
  if (op.unfoldOnly && (prevPhase === 'unfolding' || !isFolded)) return

  const instant = op.instant ?? isFoldReducedMotion()

  // Mid-animation reversal: flip phase smoothly without rebuilding DecorationSet.
  if (prevPhase) {
    const becomingFolded = prevPhase === 'unfolding'
    if (op.announce) working.announcement = { id, folded: becomingFolded }

    if (instant) {
      if (!becomingFolded) {
        completeUnfold(working, id)
      } else {
        const animating = new Map(working.animating)
        animating.delete(id)
        working.animating = animating
      }
      working.changed = true
      return
    }

    const animating = new Map(working.animating)
    animating.set(id, becomingFolded ? 'folding' : 'unfolding')
    working.animating = animating
    working.changed = true
    return
  }

  if (isFolded) {
    if (op.announce) working.announcement = { id, folded: false }

    if (instant) {
      completeUnfold(working, id)
      working.changed = true
      return
    }

    // Populate metrics for cold-loaded / filter-folded sections without DOM reads.
    if (!working.foldMetrics.has(id)) {
      const scan = scanSectionInDoc(doc, id)
      if (scan) {
        const visibleEst = estimateVisibleSectionHeight(doc, id, currentFolded)
        const foldMetrics = new Map(working.foldMetrics)
        foldMetrics.set(id, {
          height: visibleEst || scan.estimatedHeight,
          trailingBlocks: scan.trailingBlocks,
          estimated: true
        })
        working.foldMetrics = foldMetrics
      }
    }

    const animating = new Map(working.animating)
    animating.set(id, 'unfolding')
    working.animating = animating
    // Hidden blocks and widget position stay identical during unfold — reuse decos!
    working.changed = true
    return
  }

  let height = op.contentHeight
  let trailingBlocks = op.trailingBlocks
  const isEstimated = height === undefined
  if (height === undefined || trailingBlocks === undefined) {
    const scan = scanSectionInDoc(doc, id)
    if (!scan || scan.bodyCount === 0) return
    height =
      height ?? (estimateVisibleSectionHeight(doc, id, currentFolded) || scan.estimatedHeight)
    trailingBlocks = trailingBlocks ?? scan.trailingBlocks
  }

  mutateActiveLayer(working, id, true)
  working.transientReveal = pruneOwnerMap(working.transientReveal, new Set([id]), true)

  const foldMetrics = new Map(working.foldMetrics)
  foldMetrics.set(id, {
    height,
    trailingBlocks,
    topGap: op.topGap,
    ...(isEstimated ? { estimated: true } : {})
  })
  working.foldMetrics = foldMetrics

  if (!instant) {
    const animating = new Map(working.animating)
    animating.set(id, 'folding')
    working.animating = animating
  }

  working.needsDecoRebuild = true
  if (op.announce) working.announcement = { id, folded: true }
  working.changed = true
}

function applyEndAnimationOp(
  working: WorkingFoldState,
  op: Extract<InternalFoldOp, { type: 'endAnimation' }>
): void {
  if (!op.id) return
  const phase = working.animating.get(op.id)
  if (!phase || (op.expectedPhase && phase !== op.expectedPhase)) return

  working.changed = true
  if (phase === 'folding') {
    const animating = new Map(working.animating)
    animating.delete(op.id)
    working.animating = animating
    // Widget stays mounted with stable key; hidden nodes unchanged — skip DecorationSet rebuild!
    return
  }

  completeUnfold(working, op.id)
}

function updateTransientReveal(
  working: WorkingFoldState,
  owner: TransientRevealOwner,
  nextIds: ReadonlySet<string> | null
): void {
  const existing = working.transientReveal.get(owner)
  if (nextIds === null) {
    if (!existing) return
  } else if (existing && !setsDiffer(existing, nextIds)) {
    return
  }

  const prevFolded =
    working.foldMetrics.size > 0 || working.animating.size > 0 ? deriveFoldedIds(working) : null
  const nextTransient = new Map(working.transientReveal)
  if (nextIds === null) nextTransient.delete(owner)
  else nextTransient.set(owner, new Set(nextIds))
  working.transientReveal = nextTransient

  if (prevFolded) clearTransitionStateForDiff(working, prevFolded, deriveFoldedIds(working))
  working.changed = true
}

function applyFoldOp(working: WorkingFoldState, op: InternalFoldOp, doc: PMNode): void {
  switch (op.type) {
    case 'toggle':
      applyToggleOp(working, op, doc)
      return

    case 'endAnimation':
      applyEndAnimationOp(working, op)
      return

    case 'foldAll': {
      const targetIds = op.ids ?? collectFoldableHeadingIds(doc)
      const owner = activeOverrideOwner(working.overrides)
      let layerMutated = false
      if (owner !== null) {
        const current = working.overrides.get(owner)
        if (!current || setsDiffer(current, targetIds)) {
          const nextOverrides = new Map(working.overrides)
          nextOverrides.set(owner, new Set(targetIds))
          working.overrides = nextOverrides
          layerMutated = true
        }
      } else {
        if (setsDiffer(working.baseFolded, targetIds)) {
          working.baseFolded = new Set(targetIds)
          layerMutated = true
        }
        if (working.sessionRevealed.size > 0) {
          working.sessionRevealed = EMPTY_SET
          layerMutated = true
        }
      }
      const nextTransient = pruneOwnerMap(working.transientReveal, targetIds, true)
      if (nextTransient !== working.transientReveal) {
        working.transientReveal = nextTransient
        layerMutated = true
      }
      const transitionMutated = clearAllTransitions(working)
      if (layerMutated || transitionMutated) working.changed = true
      return
    }

    case 'unfoldAll': {
      const owner = activeOverrideOwner(working.overrides)
      let layerMutated = false
      if (owner !== null) {
        const current = working.overrides.get(owner)
        if (current && current.size > 0) {
          const nextOverrides = new Map(working.overrides)
          nextOverrides.set(owner, EMPTY_SET)
          working.overrides = nextOverrides
          layerMutated = true
        }
      } else {
        if (working.baseFolded.size > 0) {
          working.baseFolded = EMPTY_SET
          layerMutated = true
        }
        if (working.sessionRevealed.size > 0) {
          working.sessionRevealed = EMPTY_SET
          layerMutated = true
        }
      }
      const transitionMutated = clearAllTransitions(working)
      if (layerMutated || transitionMutated) working.changed = true
      return
    }

    case 'reveal': {
      if (op.ids.size === 0) return
      const owner = activeOverrideOwner(working.overrides)
      let layerMutated = false

      if (owner !== null) {
        const current = working.overrides.get(owner)
        const pruned = current ? pruneSet(current, op.ids) : current
        if (pruned && pruned !== current) {
          const nextOverrides = new Map(working.overrides)
          nextOverrides.set(owner, pruned)
          working.overrides = nextOverrides
          layerMutated = true
        }
      } else {
        let nextRevealed: Set<string> | null = null
        for (const id of op.ids) {
          if (working.baseFolded.has(id) && !working.sessionRevealed.has(id)) {
            nextRevealed ??= new Set(working.sessionRevealed)
            nextRevealed.add(id)
          }
        }
        if (nextRevealed) {
          working.sessionRevealed = nextRevealed
          layerMutated = true
        }
      }

      const transitionMutated = dropTransitions(working, op.ids)
      if (layerMutated || transitionMutated) working.changed = true
      return
    }

    case 'setOverride': {
      const existing = working.overrides.get(op.owner)
      const layerMutated = existing === undefined || setsDiffer(existing, op.ids)
      if (layerMutated) {
        const nextOverrides = new Map(working.overrides)
        nextOverrides.set(op.owner, new Set(op.ids))
        working.overrides = nextOverrides
      }

      const transitionMutated =
        activeOverrideOwner(working.overrides) === op.owner && clearAllTransitions(working)
      if (layerMutated || transitionMutated) working.changed = true
      return
    }

    case 'patchOverride': {
      const existing = working.overrides.get(op.owner)
      if (!existing) return

      const nextSet = new Set(existing)
      const touched = new Set<string>()
      if (op.remove) {
        for (const id of op.remove) {
          if (nextSet.delete(id)) touched.add(id)
        }
      }
      if (op.add) {
        for (const id of op.add) {
          if (!nextSet.has(id)) {
            nextSet.add(id)
            touched.add(id)
          }
        }
      }
      if (touched.size === 0) return

      const nextOverrides = new Map(working.overrides)
      nextOverrides.set(op.owner, nextSet)
      working.overrides = nextOverrides

      if (activeOverrideOwner(working.overrides) === op.owner) {
        dropTransitions(working, touched)
      }
      working.changed = true
      return
    }

    case 'clearOverride': {
      if (!working.overrides.has(op.owner)) return
      const wasActive = activeOverrideOwner(working.overrides) === op.owner
      const nextOverrides = new Map(working.overrides)
      nextOverrides.delete(op.owner)
      working.overrides = nextOverrides

      if (wasActive) clearAllTransitions(working)
      working.changed = true
      return
    }

    case 'setTransientReveal':
      updateTransientReveal(working, op.owner, op.ids.size > 0 ? op.ids : null)
      return

    case 'clearTransientReveal':
      updateTransientReveal(working, op.owner, null)
      return
  }
}

function finalizeFoldedIds(
  working: WorkingFoldState,
  prev: FoldCoreState
): { core: FoldCoreState; needsDecoRebuild: boolean } {
  const baseFolded = setsDiffer(working.baseFolded, prev.baseFolded)
    ? working.baseFolded
    : prev.baseFolded
  const derived = deriveFoldedIds(working)
  const foldedIds = setsDiffer(derived, prev.foldedIds) ? derived : prev.foldedIds
  return {
    core: {
      baseFolded,
      sessionRevealed: working.sessionRevealed,
      overrides: working.overrides,
      transientReveal: working.transientReveal,
      foldedIds,
      foldMetrics: working.foldMetrics,
      animating: working.animating
    },
    needsDecoRebuild: working.needsDecoRebuild || foldedIds !== prev.foldedIds
  }
}

export function applyFoldOps(
  prev: FoldCoreState,
  docBase: FoldCoreState,
  ops: readonly InternalFoldOp[],
  doc: PMNode
): {
  core: FoldCoreState
  announcement: FoldAnnouncement | null
  needsDecoRebuild: boolean
  changed: boolean
} {
  const working: WorkingFoldState = {
    baseFolded: docBase.baseFolded,
    sessionRevealed: docBase.sessionRevealed,
    overrides: docBase.overrides,
    transientReveal: docBase.transientReveal,
    foldMetrics: docBase.foldMetrics,
    animating: docBase.animating,
    announcement: null,
    needsDecoRebuild: false,
    changed: docBase !== prev
  }

  for (const op of ops) {
    applyFoldOp(working, op, doc)
  }

  if (!working.changed) {
    return { core: prev, announcement: null, needsDecoRebuild: false, changed: false }
  }

  const { core, needsDecoRebuild } = finalizeFoldedIds(working, prev)
  return { core, announcement: working.announcement, needsDecoRebuild, changed: true }
}

/**
 * Drops folds of headings this edit removed across all layers. Other folds stay, even when
 * their heading is missing (on a cold load saved folds arrive before synced content).
 * Early-exits on `doc` when all tracked IDs still exist, avoiding a scan of `before`.
 */
export function pruneStaleIds(state: FoldCoreState, doc: PMNode, before: PMNode): FoldCoreState {
  const missing = new Set<string>()
  for (const id of state.baseFolded) missing.add(id)
  for (const id of state.sessionRevealed) missing.add(id)
  for (const set of state.overrides.values()) {
    for (const id of set) missing.add(id)
  }
  for (const set of state.transientReveal.values()) {
    for (const id of set) missing.add(id)
  }
  if (missing.size === 0) return state

  for (let i = 0; i < doc.content.childCount; i++) {
    const node = doc.content.child(i)
    if (node.type.name === 'heading') {
      const id = getTocId(node.attrs)
      if (id && missing.delete(id) && missing.size === 0) return state
    }
  }

  // Only inspect `before` for the subset of tracked IDs not found in `doc`.
  const stale = new Set<string>()
  for (let i = 0; i < before.content.childCount; i++) {
    const node = before.content.child(i)
    if (node.type.name === 'heading') {
      const id = getTocId(node.attrs)
      if (id && missing.has(id)) {
        stale.add(id)
        if (stale.size === missing.size) break
      }
    }
  }
  if (stale.size === 0) return state

  const baseFolded = pruneSet(state.baseFolded, stale)
  const sessionRevealed = pruneSet(state.sessionRevealed, stale)
  const overrides = pruneOwnerMap(state.overrides, stale, false)
  const transientReveal = pruneOwnerMap(state.transientReveal, stale, true)
  const foldMetrics = pruneMap(state.foldMetrics, stale)
  const animating = pruneMap(state.animating, stale)

  const layers: FoldLayers = { baseFolded, sessionRevealed, overrides, transientReveal }
  const derived = deriveFoldedIds(layers)
  const foldedIds = setsDiffer(derived, state.foldedIds) ? derived : state.foldedIds

  return {
    ...layers,
    foldedIds,
    foldMetrics,
    animating
  }
}

export function resetMetricsForDocSwap(state: FoldCoreState): FoldCoreState {
  if (state.foldMetrics.size === 0 && state.animating.size === 0) return state
  return {
    ...state,
    foldMetrics: EMPTY_METRICS,
    animating: EMPTY_ANIMATING
  }
}
