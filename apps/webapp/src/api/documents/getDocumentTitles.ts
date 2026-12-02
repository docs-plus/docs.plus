import { supabaseClient } from '@utils/supabase'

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

  const restApiUrl = process.env.NEXT_PUBLIC_RESTAPI_URL
  if (!restApiUrl) return {}

  const {
    data: { session }
  } = await supabaseClient.auth.getSession()
  const headers: Record<string, string> = {}
  if (session?.access_token) headers.token = session.access_token

  const result: Record<string, DocumentTitleEntry> = {}

  for (let i = 0; i < uniqueIds.length; i += MAX_TITLES_BATCH) {
    const batch = uniqueIds.slice(i, i + MAX_TITLES_BATCH)
    const params = new URLSearchParams({ ids: batch.join(',') })
    const response = await fetch(`${restApiUrl}/documents/titles?${params}`, {
      headers,
      signal
    })
    if (!response.ok) {
      throw new Error(`Failed to fetch document titles: ${response.status}`)
    }
    const json = (await response.json()) as { data?: Record<string, DocumentTitleEntry> }
    if (json.data) {
      Object.assign(result, json.data)
    }
  }

  return result
}
