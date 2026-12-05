import { outlineOf } from '@components/toc/utils/outline'
import type { Editor } from '@tiptap/core'
import { relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap'
import * as Y from 'yjs'

export interface SectionEditor {
  id: string
  name: string
  color: string
}

export interface SectionRange {
  id: string
  pos: number
  sectionTo: number
}

interface AwarenessCursorUser {
  id?: unknown
  name?: unknown
  color?: unknown
}

interface AwarenessCursorState {
  cursor?: {
    head?: unknown
    anchor?: unknown
  } | null
  user?: AwarenessCursorUser | null
}

export interface AwarenessLike {
  clientID?: number
  getStates: () => Map<number, AwarenessCursorState>
  on?: (event: string, fn: () => void) => void
  off?: (event: string, fn: () => void) => void
}

interface ProviderLike {
  awareness?: AwarenessLike | null
}

/**
 * Maps a ProseMirror document position to its innermost owning heading id.
 * Expects `sections` ordered by ascending `pos` (as returned by `outlineOf`).
 */
export function findHeadingIdForPos(sections: readonly SectionRange[], pos: number): string | null {
  if (!Number.isFinite(pos) || pos < 0) return null

  let ownerId: string | null = null
  for (const section of sections) {
    if (section.pos > pos) break
    if (pos <= section.sectionTo) {
      ownerId = section.id
    }
  }
  return ownerId
}

/**
 * Resolves remote collaborators whose active document caret currently sits inside `headingId`.
 * Read-only against Hocuspocus awareness: adds zero network frames and ignores malformed states.
 */
export function collectSectionEditors(
  editor: Editor | null | undefined,
  provider: ProviderLike | null | undefined,
  headingId: string | null | undefined,
  selfUserId?: string | null
): SectionEditor[] {
  if (!editor || editor.isDestroyed || !headingId) return []
  const awareness = provider?.awareness
  if (!awareness) return []

  const syncState = ySyncPluginKey.getState(editor.state)
  if (!syncState?.doc || !syncState.type || !syncState.binding?.mapping) return []

  const outline = outlineOf(editor.state.doc)
  if (outline.length === 0) return []

  const localClientId = awareness.clientID
  const seen = new Map<string, SectionEditor>()

  awareness.getStates().forEach((state, clientId) => {
    if (localClientId != null && clientId === localClientId) return
    const headJson = state?.cursor?.head
    const user = state?.user
    if (!headJson || typeof headJson !== 'object' || !user) return

    const rawName = typeof user.name === 'string' ? user.name.trim() : ''
    if (!rawName) return

    const rawId = typeof user.id === 'string' && user.id.trim() ? user.id.trim() : ''
    if (selfUserId && rawId && rawId === selfUserId) return

    let absPos: number | null = null
    try {
      const relPos = Y.createRelativePositionFromJSON(headJson)
      absPos = relativePositionToAbsolutePosition(
        syncState.doc,
        syncState.type,
        relPos,
        syncState.binding.mapping
      )
    } catch {
      return
    }
    if (absPos == null) return

    const ownerHeadingId = findHeadingIdForPos(outline, absPos)
    if (ownerHeadingId !== headingId) return

    const dedupeKey = rawId || `client:${clientId}`
    if (seen.has(dedupeKey)) return

    const color =
      typeof user.color === 'string' && user.color.trim()
        ? user.color.trim()
        : 'var(--color-primary)'
    seen.set(dedupeKey, { id: dedupeKey, name: rawName, color })
  })

  return Array.from(seen.values()).sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  )
}

export function formatSectionEditorsLabel(editors: readonly SectionEditor[]): string {
  if (editors.length === 0) return ''
  if (editors.length === 1) return `${editors[0].name} editing`
  if (editors.length === 2) return `${editors[0].name}, ${editors[1].name} editing`
  return `${editors[0].name} +${editors.length - 1} editing`
}

export function formatSectionEditorsTooltip(editors: readonly SectionEditor[]): string {
  if (editors.length === 0) return ''
  if (editors.length === 1) return `${editors[0].name} is editing this section`
  if (editors.length === 2) {
    return `${editors[0].name} and ${editors[1].name} are editing this section`
  }
  const names = editors.map((e) => e.name).join(', ')
  return `${names} are editing this section`
}
