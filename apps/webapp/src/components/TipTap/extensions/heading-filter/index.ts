// Vendored from docs-plus/editor@b8e9a5d — locally trimmed to the live surface
// (dropped unused filterPreview/commitFilter/removeFilter/setFilterMode + previewQuery + onFilterChange).
export { HeadingFilter } from './heading-filter'
export type { HeadingFilterMeta, HeadingFilterState } from './heading-filter-plugin'
export {
  applyFilterTr,
  clearFilterTr,
  createHeadingFilterPlugin,
  headingFilterPluginKey
} from './heading-filter-plugin'
