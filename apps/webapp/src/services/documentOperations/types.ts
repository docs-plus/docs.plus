import type { ExportFormat } from '@api'
import type { OwnedDocument } from '@components/settings/types'
import type { QueryClient } from '@tanstack/react-query'
import type { IconType } from 'react-icons'

/** Puts every list back exactly as it stood before one optimistic write. */
export type Rollback = () => void

export type RemovedDocument = {
  removed: OwnedDocument
  rollback: Rollback
  /** Undo: splice the row back at its slot in whatever the list holds now, not in the
   *  snapshot. The person can search, sort or load more inside the Undo window. */
  reinsert: () => void
}

/**
 * The patch-versus-invalidate rule lives here. A remove or an in-place patch keeps the
 * loaded rows equal to a server prefix, so it patches. An insert of a row whose server
 * position this list cannot know refetches instead, and never patches.
 */
export interface DocumentsCache {
  removeDocument(documentId: string): Promise<RemovedDocument | null>
  removeDocuments(documentIds: string[]): Promise<Rollback | null>
  patchDocument(documentId: string, fields: Partial<OwnedDocument>): Promise<Rollback | null>
  setFavorite(documentId: string, isFavorite: boolean): Promise<Rollback | null>
  /** Refetch all lists under this prefix when the server owns row order (duplicates, membership). */
  invalidate(): void
}

export interface OwnerDocumentsCache extends DocumentsCache {
  /**
   * Optimistically writes both the direct per-document favorite key and every loaded
   * owner list, returning one rollback that restores both on error.
   */
  applyFavorite(documentId: string, isFavorite: boolean): Promise<Rollback>
  /** Writes the server-confirmed favorite value to the direct per-document key. */
  setDirectFavorite(documentId: string, isFavorite: boolean): void
}

export interface TrashCache extends DocumentsCache {
  /** Optimistically empties every page (including unloaded pages) and zeroes `total`
   *  for async Empty Trash (202), returning a full snapshot rollback on failure. */
  clear(): Promise<Rollback | null>
  /** Refetch Trash when only the server knows the result: a soft delete or restore
   *  from the live list moves a row into or out of Trash at a place this list cannot know. */
  resync(): Promise<void>
  /** A restore moves a row out of Trash and into the Owner live list, which never saw it. */
  resyncOwnerList(): void
}

export interface FavoriteToggleResult {
  documentId: string
  isFavorite: boolean
}

// The backend resets isPrivate and readOnly, and returns only these three fields.
export interface DuplicatedDocument {
  documentId: string
  slug: string
  title: string
}

export interface PurgeTrashResult {
  queued: true
}

export interface BulkRestoreTrashResult {
  restored: number
}

/**
 * Port seam for document lifecycle REST operations.
 * Two adapters satisfy this interface: production `restDocumentTransport` and
 * in-memory test adapters.
 */
export interface DocumentOperationsPort {
  toggleFavorite(documentId: string, favorite: boolean): Promise<FavoriteToggleResult>
  duplicate(documentId: string): Promise<DuplicatedDocument>
  softDelete(documentId: string): Promise<void>
  restore(documentId: string): Promise<void>
  permanentDelete(documentId: string): Promise<void>
  purgeTrash(ids?: string[]): Promise<PurgeTrashResult>
  bulkRestoreTrash(ids: string[]): Promise<BulkRestoreTrashResult>
}

export interface ToggleFavoriteInput {
  queryClient?: QueryClient
  userId: string
  documentId: string
  favorite: boolean
}

export interface DuplicateDocumentInput {
  documentId: string
  name: string
  userId?: string
  queryClient?: QueryClient
  /** Opens the new copy immediately in a new tab with `noopener`. Defaults to `false`. */
  openInNewTab?: boolean
}

export interface SoftDeleteDocumentInput {
  documentId: string
  userId?: string
  queryClient?: QueryClient
  /** Fired right after the optimistic owner-list removal, before the network request settles. */
  onOptimisticRemove?: (outcome: RemovedDocument) => void
  /** Fired after cache rollback when the network request fails. */
  onRollback?: () => void
}

export interface RestoreDocumentInput {
  documentId: string
  userId: string
  queryClient: QueryClient
  /**
   * `true` (default): Trash view restore — optimistically removes from Trash, resyncs both
   * Owner and Trash lists, and toasts `'Document restored'`.
   * `false`: Owner-list Undo — row was already reinserted via `pending.reinsert()`, so skip
   * Trash optimistic removal and success toast; invalidate the Owner list on failure.
   */
  fromTrash?: boolean
  onOptimisticRemove?: () => void
}

export interface PermanentDeleteDocumentInput {
  documentId: string
  userId: string
  queryClient: QueryClient
  onOptimisticRemove?: () => void
}

export interface BulkRestoreTrashInput {
  ids: string[]
  userId: string
  queryClient: QueryClient
  onOptimisticRemove?: () => void
}

export interface PurgeTrashInput {
  /** Omit to empty the entire Trash across all pages; pass ids to purge a selection. */
  ids?: string[]
  userId: string
  queryClient: QueryClient
  onOptimisticRemove?: () => void
}

export interface ExportFormatDescriptor {
  readonly format: ExportFormat
  readonly label: string
  readonly hint: string
  readonly icon: IconType
  readonly keywords: readonly string[]
}

export type ExportFeedbackMode = 'toast' | 'inline'

export interface ExportDocumentInput {
  documentId: string
  documentTitle: string
  format: ExportFormat
  /**
   * `'toast'` (default): shows Loading/Success/Error toasts (`documentActions` / `Title ▾`).
   * `'inline'`: lets the caller render inline progress/saved/error state (`ImportExportSection`),
   * still toasting `'Shared'` on iOS share sheet completion.
   */
  feedback?: ExportFeedbackMode
  /** Fired right after the save target is chosen, before the export fetch starts. */
  onStart?: () => void
}

export type ExportOperationOutcome =
  | { status: 'blocked' }
  | { status: 'cancelled' }
  | { status: 'saved'; filename: string }
  | { status: 'shared'; filename: string }
  | { status: 'error'; message: string }

export interface DocumentOperations {
  toggleFavorite(input: ToggleFavoriteInput): Promise<boolean>
  duplicate(input: DuplicateDocumentInput): Promise<DuplicatedDocument | null>
  softDelete(input: SoftDeleteDocumentInput): Promise<boolean>
  restore(input: RestoreDocumentInput): Promise<boolean>
  permanentDelete(input: PermanentDeleteDocumentInput): Promise<boolean>
  purgeTrash(input: PurgeTrashInput): Promise<boolean>
  bulkRestoreTrash(input: BulkRestoreTrashInput): Promise<number | null>
  exportDocument(input: ExportDocumentInput): Promise<ExportOperationOutcome>
}
