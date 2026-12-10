import { Extension } from '@tiptap/core'

import { applyFilterTr, clearFilterTr, createHeadingFilterPlugin } from './heading-filter-plugin'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    headingFilter: {
      clearFilter: () => ReturnType
      applyFilter: (slugs: string[], mode: 'or' | 'and') => ReturnType
    }
  }
}

export const HeadingFilter = Extension.create({
  name: 'headingFilter',

  addCommands() {
    return {
      clearFilter:
        () =>
        ({ tr, dispatch }) => {
          if (dispatch) clearFilterTr(tr)
          return true
        },

      applyFilter:
        (slugs: string[], mode: 'or' | 'and') =>
        ({ tr, dispatch }) => {
          if (dispatch) applyFilterTr(tr, slugs, mode)
          return true
        }
    }
  },

  addProseMirrorPlugins() {
    return [createHeadingFilterPlugin()]
  }
})
