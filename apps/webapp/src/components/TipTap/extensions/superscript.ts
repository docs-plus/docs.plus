import { createSemanticMarkdownHooks } from '@docs.plus/doc-diff/inlineMarkdownTags'
import { Superscript as BaseSuperscript } from '@tiptap/extension-superscript'

/**
 * docs.plus Superscript: adds `<sup>…</sup>` Markdown import/export and canonical priority
 * in lockstep with server `markdownExport.ts` via `createSemanticMarkdownHooks`.
 */
export const Superscript = BaseSuperscript.extend({
  ...createSemanticMarkdownHooks('superscript')
})
