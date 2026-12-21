import { createSemanticMarkdownHooks } from '@docs.plus/doc-diff/inlineMarkdownTags'
import { Subscript as BaseSubscript } from '@tiptap/extension-subscript'

/**
 * docs.plus Subscript: adds `<sub>…</sub>` Markdown import/export and canonical priority
 * in lockstep with server `markdownExport.ts` via `createSemanticMarkdownHooks`.
 */
export const Subscript = BaseSubscript.extend({
  ...createSemanticMarkdownHooks('subscript')
})
