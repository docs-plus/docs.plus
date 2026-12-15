import type { QueryClient } from '@tanstack/react-query'

import type { DocumentsScope } from './constants'
import type { DocumentSortKey } from './types'
import type { Pages } from './utils/documentsPageCache'

/** The facts that pick one documents list. One value, so the surfaces that patch that
 *  list cannot rebuild a key from loose parts and miss the live query. */
export type DocumentsListScope = {
  userId: string
  scope: DocumentsScope
  searchQuery: string
  sortKey: DocumentSortKey
}

// The key carries every scope field. A key that drops one never matches the live query,
// so the optimistic patch would silently no-op under that scope, search or sort.
export const makeDocumentsKey = ({ userId, scope, searchQuery, sortKey }: DocumentsListScope) =>
  ['documents', userId, scope, searchQuery, sortKey] as const

/** Every documents list one user holds, across scopes, search terms and sort keys. */
export const ownerDocumentsPrefix = (uid: string) => ['documents', uid] as const

// Distinct prefix from makeDocumentsKey, so invalidating ['documents', uid] on
// restore refreshes the live list without touching the Trash view (and vice versa).
export const makeTrashKey = (uid: string) => ['documents-trash', uid] as const

/** Direct per-document favorite cache key kept in sync alongside `ownerDocumentsPrefix`. */
export const documentFavoriteKey = (userId: string, documentId: string) =>
  ['document-favorite', userId, documentId] as const

/** Reads cached favorite state without importing Supabase/mutation modules. */
export function readCachedDocumentFavorite(
  queryClient: QueryClient | undefined,
  userId: string | undefined,
  documentId: string | undefined
): boolean | undefined {
  if (!queryClient || !userId || !documentId) return undefined
  const direct = queryClient.getQueryData<boolean>(documentFavoriteKey(userId, documentId))
  if (typeof direct === 'boolean') return direct

  const lists = queryClient.getQueriesData<Pages>({ queryKey: ownerDocumentsPrefix(userId) })
  for (const [, data] of lists) {
    if (!data?.pages) continue
    for (const page of data.pages) {
      const match = page.docs.find((doc) => doc.documentId === documentId)
      if (match && typeof match.isFavorite === 'boolean') return match.isFavorite
    }
  }
  return undefined
}

/** Direct per-document follow cache key shared with `services/documentFollow.ts`. */
export const documentFollowKey = (userId: string, documentId: string) =>
  ['document-follow', userId, documentId] as const

/** Reads cached follow state for one document without importing Supabase/RPC modules. */
export function readCachedDocumentFollow(
  queryClient: QueryClient | undefined,
  args: { documentId?: string; userId?: string | null }
): boolean | undefined {
  if (!queryClient || !args.documentId || !args.userId) return undefined
  const cached = queryClient.getQueryData<boolean | null>(
    documentFollowKey(args.userId, args.documentId)
  )
  return typeof cached === 'boolean' ? cached : undefined
}
