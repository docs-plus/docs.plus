import type { PrismaClient } from '../../generated/prisma/client'
import { AppError } from '../../lib/errors'
import { type GetOwnerProfiles, getOwnerProfiles, type ProfileLite } from '../../lib/profiles'
import { getServiceRoleClient } from '../../lib/supabase'
import { isUuid } from '../../lib/uuid'

// PostgREST caps a single response at max_rows and rejects long query strings.
const MEMBERS_PAGE_SIZE = 1000
const PROFILE_CHUNK_SIZE = 100

export interface WorkspaceMemberVisitRow {
  member_id: string
  created_at: string
  updated_at: string | null
}

export interface DocumentLastEdit {
  userId: string
  profile: ProfileLite | null
  lastEditAt: string
}

export interface DocumentEditorPerson {
  userId: string
  profile: ProfileLite | null
  lastEditAt: string | null
  isOwner: boolean
}

export interface DocumentVisitorPerson {
  userId: string
  profile: ProfileLite | null
  lastSeenAt: string
}

export interface DocumentPeopleResult {
  lastEdit: DocumentLastEdit | null
  editors: DocumentEditorPerson[]
  visitorCount: number
  visitors?: DocumentVisitorPerson[]
}

export type GetWorkspaceMembers = (documentId: string) => Promise<WorkspaceMemberVisitRow[]>

export interface DocumentPeopleDeps {
  getOwnerProfiles: GetOwnerProfiles
  getWorkspaceMembers: GetWorkspaceMembers
}

const unavailable = () =>
  new AppError('Document people are unavailable', 503, 'SERVICE_UNAVAILABLE')

/** Reads active workspace members by exact-case `workspace_id` through the service role. */
export const getWorkspaceMembers: GetWorkspaceMembers = async (documentId) => {
  const client = getServiceRoleClient()
  if (!client) throw unavailable()

  const rows: WorkspaceMemberVisitRow[] = []
  for (let from = 0; ; from += MEMBERS_PAGE_SIZE) {
    const { data, error } = await client
      .from('workspace_members')
      .select('member_id, created_at, updated_at')
      .eq('workspace_id', documentId)
      .is('left_at', null)
      .order('member_id')
      .range(from, from + MEMBERS_PAGE_SIZE - 1)
    if (error) throw unavailable()

    const page = (data ?? []) as WorkspaceMemberVisitRow[]
    rows.push(...page)
    if (page.length < MEMBERS_PAGE_SIZE) return rows
  }
}

const loadProfilesMap = async (
  userIds: string[],
  lookup: GetOwnerProfiles
): Promise<Map<string, ProfileLite>> => {
  const validIds = [...new Set(userIds.filter(isUuid))]
  if (validIds.length === 0) return new Map()

  const map = new Map<string, ProfileLite>()
  for (let i = 0; i < validIds.length; i += PROFILE_CHUNK_SIZE) {
    const chunk = validIds.slice(i, i + PROFILE_CHUNK_SIZE)
    const profiles = await lookup(chunk)
    for (const profile of profiles) {
      map.set(profile.id, profile)
    }
  }
  return map
}

const parseTimestampMs = (iso: string): number => {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? 0 : ms
}

/**
 * Builds the canonical Editors and Visitors lists for one document. Shared with
 * Invite-only migration flows so every surface uses one definition of each list.
 */
export async function loadEditorsAndVisitors(
  prisma: Pick<PrismaClient, 'documentEditor'>,
  args: {
    documentId: string
    ownerId: string | null
    includeVisitors: boolean
  },
  deps: Partial<DocumentPeopleDeps> = {}
): Promise<DocumentPeopleResult> {
  const fetchMembers = deps.getWorkspaceMembers ?? getWorkspaceMembers
  const fetchProfiles = deps.getOwnerProfiles ?? getOwnerProfiles

  const [editorRows, memberRows] = await Promise.all([
    prisma.documentEditor.findMany({
      where: { documentId: args.documentId },
      select: { userId: true, lastEditAt: true },
      orderBy: [{ lastEditAt: 'desc' }, { userId: 'asc' }]
    }),
    fetchMembers(args.documentId)
  ])

  // Re-sort defensively in case a caller or test mock returns rows unsorted.
  const sortedEditors = [...editorRows].sort(
    (a, b) => b.lastEditAt.getTime() - a.lastEditAt.getTime() || a.userId.localeCompare(b.userId)
  )

  const editorTimeById = new Map<string, Date>()
  for (const row of sortedEditors) {
    const existing = editorTimeById.get(row.userId)
    if (!existing || row.lastEditAt.getTime() > existing.getTime()) {
      editorTimeById.set(row.userId, row.lastEditAt)
    }
  }

  const editorIdSet = new Set<string>()
  const editorEntries: { userId: string; lastEditAt: Date | null; isOwner: boolean }[] = []

  if (args.ownerId) {
    editorIdSet.add(args.ownerId)
    editorEntries.push({
      userId: args.ownerId,
      lastEditAt: editorTimeById.get(args.ownerId) ?? null,
      isOwner: true
    })
  }

  for (const row of sortedEditors) {
    if (editorIdSet.has(row.userId)) continue
    editorIdSet.add(row.userId)
    editorEntries.push({
      userId: row.userId,
      lastEditAt: row.lastEditAt,
      isOwner: false
    })
  }

  const visitorSeenById = new Map<string, string>()
  for (const member of memberRows) {
    if (!member.member_id || editorIdSet.has(member.member_id)) continue
    const lastSeenAt = member.updated_at ?? member.created_at
    const prev = visitorSeenById.get(member.member_id)
    if (!prev || parseTimestampMs(lastSeenAt) > parseTimestampMs(prev)) {
      visitorSeenById.set(member.member_id, lastSeenAt)
    }
  }

  const visitorEntries = [...visitorSeenById.entries()]
    .map(([userId, lastSeenAt]) => ({ userId, lastSeenAt }))
    .sort(
      (a, b) =>
        parseTimestampMs(b.lastSeenAt) - parseTimestampMs(a.lastSeenAt) ||
        a.userId.localeCompare(b.userId)
    )

  const profileIds = editorEntries.map((entry) => entry.userId)
  if (args.includeVisitors) {
    for (const visitor of visitorEntries) profileIds.push(visitor.userId)
  }

  const profileById = await loadProfilesMap(profileIds, fetchProfiles)
  const newestEdit = sortedEditors[0] ?? null

  const lastEdit: DocumentLastEdit | null = newestEdit
    ? {
        userId: newestEdit.userId,
        profile: profileById.get(newestEdit.userId) ?? null,
        lastEditAt: newestEdit.lastEditAt.toISOString()
      }
    : null

  const editors: DocumentEditorPerson[] = editorEntries.map((entry) => ({
    userId: entry.userId,
    profile: profileById.get(entry.userId) ?? null,
    lastEditAt: entry.lastEditAt ? entry.lastEditAt.toISOString() : null,
    isOwner: entry.isOwner
  }))

  const base: DocumentPeopleResult = {
    lastEdit,
    editors,
    visitorCount: visitorEntries.length
  }

  if (!args.includeVisitors) return base

  return {
    ...base,
    visitors: visitorEntries.map((visitor) => ({
      userId: visitor.userId,
      profile: profileById.get(visitor.userId) ?? null,
      lastSeenAt: visitor.lastSeenAt
    }))
  }
}
