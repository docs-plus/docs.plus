import { getRestApiBaseUrl, getRestApiToken, restApiRequest } from '@services/restApi'

export interface DocumentTitleEntry {
  title: string | null
  slug: string
}

const MAX_TITLES_BATCH = 50

/**
 * Fetches `{ title, slug }` for up to 50 live documents accessible to the signed-in caller
 * via `GET /api/documents/titles?ids=<csv>` in one batched REST round-trip (zero N+1).
 */
export async function getDocumentTitles(
  documentIds: readonly string[],
  signal?: AbortSignal
): Promise<Record<string, DocumentTitleEntry>> {
  const uniqueIds = Array.from(new Set(documentIds.map((id) => id.trim()).filter(Boolean)))
  if (uniqueIds.length === 0) return {}

  if (!getRestApiBaseUrl()) return {}

  const token = await getRestApiToken()
  const result: Record<string, DocumentTitleEntry> = {}

  for (let i = 0; i < uniqueIds.length; i += MAX_TITLES_BATCH) {
    const batch = uniqueIds.slice(i, i + MAX_TITLES_BATCH)
    const params = new URLSearchParams({ ids: batch.join(',') })
    const batchData = await restApiRequest<Record<string, DocumentTitleEntry>>(
      `/documents/titles?${params}`,
      {
        token,
        signal,
        envelope: 'data',
        fallbackError: (status) => `Failed to fetch document titles: ${status}`
      }
    )
    Object.assign(result, batchData)
  }

  return result
}
