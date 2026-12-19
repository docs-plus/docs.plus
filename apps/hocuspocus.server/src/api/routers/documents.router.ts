import { zValidator } from '@hono/zod-validator'
import { Hono, type MiddlewareHandler } from 'hono'

import { houseEnvelopeHook } from '../../http/envelope'
import {
  createDuplicateRateLimiter,
  createSlugCheckRateLimiter,
  createSlugRenameRateLimiter
} from '../../middleware'
import { contentBodyLimit } from '../../modules/document-content'
import {
  checkSlugQuerySchema,
  createDocumentSchema,
  docIdParamSchema,
  documentIdParamSchema,
  documentQuerySchema,
  documentTitlesQuerySchema,
  renameSlugBodySchema,
  setDocumentFavoriteSchema,
  trashPurgeSchema,
  trashRestoreSchema,
  updateDocumentMetadataSchema,
  userIdQuerySchema
} from '../../schemas/document.schema'
import {
  defaultDocumentsController,
  type DocumentsHandlers
} from '../controllers/documents.controller'
import {
  optionalPadReader,
  optionalUser,
  requireNonAnonymousUser,
  requireServiceRoleOrUser,
  requireUser
} from '../middleware/auth'

export interface DocumentsRouterDeps {
  controller: DocumentsHandlers
  /** Auth binds statically to Supabase over the network, so a test hands its own. */
  optionalUser: MiddlewareHandler
  /** optionalUser with the #596 Auth deadline, for the GET pad read only. */
  optionalPadReader: MiddlewareHandler
  requireUser: MiddlewareHandler
  requireServiceRoleOrUser: MiddlewareHandler
  /** Per-user duplicate limiter (10 / 15 min). Optional so seam tests can omit or override it. */
  duplicateRateLimit?: MiddlewareHandler
  /** Per-user slug check limiter (60 / min). Optional so seam tests can omit or override it. */
  slugCheckRateLimit?: MiddlewareHandler
  /** Per-user slug rename limiter (10 / hr). Optional so seam tests can omit or override it. */
  slugRenameRateLimit?: MiddlewareHandler
}

export const createDocumentsRouter = (deps: DocumentsRouterDeps): Hono => {
  const documents = new Hono()
  const { controller } = deps

  // Registered before `/:docName` so Hono never captures `titles` as a document slug.
  documents.get(
    '/titles',
    deps.requireUser,
    zValidator('query', documentTitlesQuerySchema, houseEnvelopeHook),
    controller.getDocumentTitles
  )

  // Get single document by slug — optionalPadReader attaches the caller so the controller
  // can owner-gate private docs (public stays open; anon/non-owner get a 403 hint).
  documents.get(
    '/:docName',
    deps.optionalPadReader,
    zValidator('query', userIdQuerySchema, houseEnvelopeHook),
    controller.getDocumentBySlug
  )

  documents.get(
    '/',
    deps.optionalUser,
    zValidator('query', documentQuerySchema, houseEnvelopeHook),
    controller.listDocuments
  )

  documents.post(
    '/',
    deps.requireServiceRoleOrUser,
    contentBodyLimit(),
    zValidator('json', createDocumentSchema, houseEnvelopeHook),
    controller.createDocument
  )

  documents.put(
    '/:docId',
    deps.optionalUser,
    zValidator('param', docIdParamSchema, houseEnvelopeHook),
    zValidator('json', updateDocumentMetadataSchema, houseEnvelopeHook),
    controller.updateDocument
  )

  // Bulk Trash routes — registered before the `/:documentId/*` params so the static
  // `trash` segment can never be captured as a documentId (e.g. /trash/restore vs
  // /:documentId/restore). Owner-scoped in the controller off the token subject.
  documents.post(
    '/trash/purge',
    deps.requireUser,
    zValidator('json', trashPurgeSchema, houseEnvelopeHook),
    controller.purgeTrash
  )
  documents.post(
    '/trash/restore',
    deps.requireUser,
    zValidator('json', trashRestoreSchema, houseEnvelopeHook),
    controller.restoreTrash
  )

  // Permanently purge a soft-deleted document — owner-only (requireUser). Refuses a
  // live doc (400) so it can never hard-delete an active one; runs the same footprint
  // purge as the retention reaper. Idempotent (already-gone → success).
  documents.delete('/:documentId/permanent', deps.requireUser, controller.permanentDeleteDocument)

  // Soft-delete a document — owner-only (requireUser); sets deletedAt. Idempotent
  // on retry (a missing row is treated as already deleted).
  documents.delete('/:documentId', deps.requireUser, controller.deleteDocument)

  documents.post('/:documentId/restore', deps.requireUser, controller.restoreDocument)

  const passThrough: MiddlewareHandler = async (_c, next) => next()
  const duplicateRateLimit = deps.duplicateRateLimit ?? passThrough
  const slugCheckRateLimit = deps.slugCheckRateLimit ?? passThrough
  const slugRenameRateLimit = deps.slugRenameRateLimit ?? passThrough

  documents.get(
    '/:documentId/slug/check',
    deps.requireUser,
    requireNonAnonymousUser('Sign in to check link names'),
    slugCheckRateLimit,
    zValidator('param', documentIdParamSchema, houseEnvelopeHook),
    zValidator('query', checkSlugQuerySchema, houseEnvelopeHook),
    controller.checkDocumentSlug
  )

  documents.put(
    '/:documentId/slug',
    deps.requireUser,
    requireNonAnonymousUser('Sign in to rename this link'),
    slugRenameRateLimit,
    zValidator('param', documentIdParamSchema, houseEnvelopeHook),
    zValidator('json', renameSlugBodySchema, houseEnvelopeHook),
    controller.renameDocumentSlug
  )

  documents.post(
    '/:documentId/duplicate',
    deps.requireUser,
    requireNonAnonymousUser('Sign in to duplicate this document'),
    duplicateRateLimit,
    controller.duplicateDocument
  )

  documents.post('/:documentId/opened', deps.requireUser, controller.touchDocumentOpened)

  documents.put(
    '/:documentId/favorite',
    deps.requireUser,
    zValidator('json', setDocumentFavoriteSchema, houseEnvelopeHook),
    controller.setDocumentFavorite
  )

  return documents
}

export default createDocumentsRouter({
  controller: defaultDocumentsController,
  optionalUser,
  optionalPadReader,
  requireUser,
  requireServiceRoleOrUser,
  duplicateRateLimit: createDuplicateRateLimiter(),
  slugCheckRateLimit: createSlugCheckRateLimiter(),
  slugRenameRateLimit: createSlugRenameRateLimiter()
})
