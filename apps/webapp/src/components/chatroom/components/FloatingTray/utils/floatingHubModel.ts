import { resolveHeadingBreadcrumbs } from '@components/chatroom/utils/buildHeadingPath'
import { headingLabel } from '@components/TipTap/placeholders'
import type { ChatWindow, ChatWindowBreadcrumb } from '@stores'
import type { Editor } from '@tiptap/core'

export type HubHeadingInput = {
  id: string
  text: string
  level: number
}

export type HubSectionOption = {
  id: string
  title: string
  isDocumentChat: boolean
  windowState: 'open' | 'shaded' | null
}

/** Resolve live breadcrumbs for a floating room, falling back to stored window path. */
export function resolveFloatingHeadingBreadcrumbs(
  editor: Editor | null | undefined,
  headingId: string,
  fallbackPath: readonly ChatWindowBreadcrumb[],
  isWorkspaceChat: boolean
): readonly ChatWindowBreadcrumb[] | null {
  if (isWorkspaceChat) return null
  if (editor && !editor.isDestroyed) {
    const live = resolveHeadingBreadcrumbs(editor, headingId)
    if (live && live.length > 0) return live
  }
  return fallbackPath.length > 0 ? fallbackPath : null
}

/** Resolve the display title for a floating card, shaded bar, or hub row. */
export function resolveFloatingHeadingTitle({
  editor,
  headingId,
  fallbackPath,
  workspaceId,
  docTitle
}: {
  editor: Editor | null | undefined
  headingId: string
  fallbackPath: readonly ChatWindowBreadcrumb[]
  workspaceId: string
  docTitle: string
}): string {
  if (headingId && workspaceId && headingId === workspaceId) return docTitle
  const crumbs = resolveFloatingHeadingBreadcrumbs(editor, headingId, fallbackPath, false)
  return crumbs?.at(-1)?.text?.trim() || 'Section chat'
}

/** Project document chat + TOC headings into hub options annotated with current tray state. */
export function buildHubSectionOptions({
  workspaceId,
  docTitle,
  headings,
  allRooms
}: {
  workspaceId: string
  docTitle: string
  headings: readonly HubHeadingInput[]
  allRooms: readonly Pick<ChatWindow, 'headingId' | 'shaded'>[]
}): HubSectionOption[] {
  const windowStateByHeading = new Map<string, 'open' | 'shaded'>()
  for (const win of allRooms) {
    windowStateByHeading.set(win.headingId, win.shaded ? 'shaded' : 'open')
  }

  const out: HubSectionOption[] = []
  if (workspaceId) {
    out.push({
      id: workspaceId,
      title: docTitle,
      isDocumentChat: true,
      windowState: windowStateByHeading.get(workspaceId) ?? null
    })
  }

  for (const node of headings) {
    if (!node.id || node.id === workspaceId) continue
    out.push({
      id: node.id,
      title: headingLabel({ text: node.text, level: node.level }),
      isDocumentChat: false,
      windowState: windowStateByHeading.get(node.id) ?? null
    })
  }

  return out
}

export function filterHubSectionOptions(
  options: readonly HubSectionOption[],
  query: string
): HubSectionOption[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...options]
  return options.filter(
    (item) =>
      item.title.toLowerCase().includes(needle) ||
      (item.isDocumentChat && 'document chat'.includes(needle))
  )
}

/** Compute next highlighted combobox index (`ArrowDown`/`ArrowUp` wrap; `Home`/`End` jump). */
export function stepHubOptionIndex(
  currentIndex: number,
  key: string,
  count: number
): number | null {
  if (count <= 0) return null
  switch (key) {
    case 'ArrowDown':
      return (currentIndex + 1) % count
    case 'ArrowUp':
      return currentIndex <= 0 ? count - 1 : currentIndex - 1
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}
