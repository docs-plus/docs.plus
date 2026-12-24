import { isImageUrl } from '@docs.plus/extension-hypermultimedia'
import JSZip from 'jszip'
import mammoth from 'mammoth'

import { type ConversionWarning, type ImportResult, MAX_IMPORT_IMAGES } from '../types'
import { parseDocumentHtml } from './documentHtml'
import { createListImport } from './docxListImport'
import { ensureTitleHeading, titleHeadingText, titleHeadingWarning } from './ensureTitleHeading'
import { clampColspans } from './portableJson'
import { WORD_PART } from './zipInflateSize'

export interface ImportDocxOptions {
  fallbackTitle: string
  /** Injected so the domain never learns about object storage; must not return a `data:` URI. */
  uploadImage: (data: Buffer, contentType: string) => Promise<string>
}

// mammoth's default map stops at Heading1-6 and Strong, so Word's own Title
// style arrives as a plain paragraph and every import opens without an h1. Both
// syntaxes are listed because `p.X` matches the style id and `[style-name]` the
// display name, and a document carries whichever its authoring tool wrote.
const DOCX_STYLE_MAP = [
  "p[style-name='Title'] => h1:fresh",
  'p.Title => h1:fresh',
  "p[style-name='Subtitle'] => p:fresh",
  'p.Subtitle => p:fresh',
  "p[style-name='Quote'] => blockquote:fresh",
  "p[style-name='Intense Quote'] => blockquote:fresh",
  'p.Quote => blockquote:fresh',
  'u => u',
  'strike => s'
]

// `error` has exactly one producer in mammoth: the image converter's recovery
// path. That path drops the element and records the throw, so an upload failure
// costs one image and never the document.
const toWarning = (message: { type: string; message: string }): ConversionWarning => ({
  code: message.type === 'error' ? 'media-placeholder-dropped' : 'unsupported-element',
  message: message.message
})

const TRACKED_CHANGE = /<w:(ins|del|moveFrom|moveTo)[\s/>]/

// mammoth keeps insertions as plain text and drops deletions, and reports neither.
// JSZip is mammoth's own zip reader, so both open the same archive. The pattern knows
// only Word's `w:` prefix, and it also matches parts that mammoth never reads.
const hasTrackedChanges = async (buffer: Buffer): Promise<boolean> => {
  const zip = await JSZip.loadAsync(buffer)
  for (const part of zip.file(WORD_PART)) {
    if (TRACKED_CHANGE.test(await part.async('string'))) return true
  }
  return false
}

/** mammoth turns a throw in `convertImage` into a warning, so the cap is read after the parse. */
export class TooManyImagesError extends Error {
  constructor(readonly images: number) {
    super(`The upload holds more than ${MAX_IMPORT_IMAGES} images`)
    this.name = 'TooManyImagesError'
  }
}

const TRACKED_CHANGES_WARNING: ConversionWarning = {
  code: 'tracked-changes-accepted',
  message:
    'Tracked changes were accepted: deletions are gone and insertions are now plain text. To review them, accept or reject them in Word first, then import again.'
}

/**
 * No database write and no content mutation: the caller applies the result.
 * Embedded images are the one side effect — `uploadImage` rehosts them to storage.
 */
export const importDocx = async (
  buffer: Buffer,
  { fallbackTitle, uploadImage }: ImportDocxOptions
): Promise<ImportResult> => {
  // mammoth dedupes messages by exact text, so the position is what stops ten
  // images failing the same way from being reported as one lost image.
  let position = 0
  const convertImage = mammoth.images.imgElement(async (image) => {
    const index = ++position
    // Past the cap the import is refused below, so skip the upload.
    if (index > MAX_IMPORT_IMAGES) throw new Error(`Image ${index} is over the image cap`)
    let src: string
    try {
      src = await uploadImage(await image.readAsBuffer(), image.contentType)
    } catch (err) {
      // mammoth reports the throw verbatim by `.message`, so a bare rejection
      // would surface as `undefined` and name neither the cause nor the image.
      const reason = err instanceof Error ? err.message : String(err)
      throw new Error(`Image ${index} (${image.contentType}) could not be uploaded: ${reason}`)
    }
    // Stricter than the image node on purpose: since #637 it keeps any absolute
    // http(s) <img>. Our own upload URLs always end in an image extension, so a URL
    // without one means the upload went wrong, and we say so instead of storing it.
    if (!isImageUrl(src)) {
      throw new Error(`Image ${index} was dropped: ${src} is not a readable image URL.`)
    }
    return { src }
  })

  // Two independent reads of one archive, so the scan need not wait out the image uploads.
  // `transformDocument` is missing from mammoth's types.
  const listImport = createListImport()
  const options = {
    styleMap: DOCX_STYLE_MAP,
    convertImage,
    transformDocument: listImport.mark
  }
  const [{ value: html, messages }, tracked] = await Promise.all([
    mammoth.convertToHtml({ buffer }, options),
    hasTrackedChanges(buffer)
  ])
  if (position > MAX_IMPORT_IMAGES) throw new TooManyImagesError(position)

  const lists = listImport.build(parseDocumentHtml(html))
  const { doc, branch } = ensureTitleHeading(clampColspans(lists.doc), fallbackTitle)
  const title = titleHeadingText(doc) || fallbackTitle.trim()
  const warnings = [...lists.warnings, ...messages.map(toWarning)]
  // First, because the panel lists only the first few warnings.
  if (tracked) warnings.unshift(TRACKED_CHANGES_WARNING)
  const titled = titleHeadingWarning(branch, title)
  if (titled) warnings.push(titled)

  return { content: doc, title, warnings }
}
