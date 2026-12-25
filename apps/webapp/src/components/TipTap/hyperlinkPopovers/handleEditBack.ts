import {
  buildPreviewOptionsFromAnchor,
  type EditHyperlinkOptions,
  getDefaultController,
  openPreviewHyperlink
} from '@docs.plus/extension-hyperlink'

/**
 * Caller `onBack` wins; otherwise rebuild the preview from the live `<a>` and hand back.
 * Mirrors the prebuilt edit popover's Back, so `nodePos` and `markName` travel too.
 */
export const handleEditBack = (opts: EditHyperlinkOptions): void => {
  if (opts.onBack) {
    opts.onBack()
    return
  }
  const preview = buildPreviewOptionsFromAnchor({
    editor: opts.editor,
    link: opts.link,
    nodePos: opts.nodePos,
    markName: opts.markName,
    validate: opts.validate,
    isAllowedUri: opts.isAllowedUri
  })
  // A lost link has nothing to preview.
  if (preview.nodePos < 0) getDefaultController().close()
  else openPreviewHyperlink(preview)
}
