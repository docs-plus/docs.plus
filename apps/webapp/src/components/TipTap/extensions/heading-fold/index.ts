// Vendored from docs-plus/editor@b8e9a5d
export {
  clearFoldOverride,
  clearTransientReveal,
  foldAllSections,
  getFoldedIds,
  getFoldedIdsWithoutTransient,
  getFoldOverrideIds,
  getFoldSnapshot,
  hasFoldChange,
  hasFoldOverride,
  headingFoldPluginKey,
  isFoldCaretLiftTransaction,
  isFoldTransaction,
  isHeadingFolded,
  patchFoldOverride,
  revealFoldIds,
  setFoldOverride,
  setTransientReveal,
  toggleFold,
  unfoldAllSections
} from './fold-state'
export { HeadingFold } from './heading-fold'
export { createHeadingFoldPlugin } from './heading-fold-plugin'
export { foldedSectionsAt } from './helpers/folded-sections'
export type {
  FoldOverrideOwner,
  FoldOverridePatch,
  FoldSnapshot,
  HeadingFoldMeta,
  HeadingFoldOp,
  HeadingFoldOptions,
  HeadingFoldPluginOptions,
  HeadingFoldState,
  ToggleFoldOptions,
  TransientRevealOwner
} from './types'
