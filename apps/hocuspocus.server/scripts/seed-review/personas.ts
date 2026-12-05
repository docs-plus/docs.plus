/**
 * Reviewer resolution, synthetic teammate provisioning, PNG avatar uploads, and
 * hash-fragment magic-link generation for `make seed-local`.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import { synthesizeAvatarPng } from './media-assets'
import { mustData, mustMaybeData, mustOk } from './supabase-ops'
import type { PersonaUser, SeedMagicLinks, SeedPersonas, TeammateKey } from './types'

interface ProfileLink {
  url: string
  type: 'social' | 'simple' | 'email'
}

interface SyntheticSpec {
  email: string
  preferredUsername: string
  fallbackUsername: string
  fullName: string
  bio: string
  /** RGB palette for the 128×128 PNG avatar; `null` leaves DiceBear fallback visible. */
  avatarColors: {
    bg: readonly [number, number, number]
    accent: readonly [number, number, number]
  } | null
  linkTree: readonly ProfileLink[]
}

const SYNTHETIC_TEAMMATES: Record<TeammateKey, SyntheticSpec> = {
  maya: {
    email: 'seed-maya@docs.plus.local',
    preferredUsername: 'maya',
    fallbackUsername: 'seed_maya',
    fullName: 'Maya Chen',
    bio: 'Staff Platform Engineer · Release captain for v2.4.1',
    avatarColors: { bg: [37, 99, 235], accent: [191, 219, 254] },
    linkTree: [
      { url: 'https://github.com/docs-plus', type: 'social' },
      { url: 'https://x.com/docsplus', type: 'social' },
      { url: 'https://docs.plus', type: 'simple' }
    ]
  },
  devon: {
    email: 'seed-devon@docs.plus.local',
    preferredUsername: 'devon',
    fallbackUsername: 'seed_devon',
    fullName: 'Devon Brooks',
    bio: 'Principal Backend Engineer · Sync, Yjs & Postgres',
    avatarColors: { bg: [16, 185, 129], accent: [209, 250, 229] },
    linkTree: [
      { url: 'https://github.com/docs-plus/docs.plus', type: 'social' },
      { url: 'https://linkedin.com/company/docs-plus', type: 'social' }
    ]
  },
  priya: {
    email: 'seed-priya@docs.plus.local',
    preferredUsername: 'priya',
    fallbackUsername: 'seed_priya',
    fullName: 'Priya Nair',
    bio: 'Design Systems & Webapp Lead · Desktop chatroom layouts',
    avatarColors: { bg: [219, 39, 119], accent: [252, 231, 243] },
    linkTree: [
      { url: 'https://github.com/docs-plus', type: 'social' },
      { url: 'https://docs.plus/demo', type: 'simple' },
      { url: 'mailto:priya@docs.plus.local', type: 'email' }
    ]
  },
  samir: {
    email: 'seed-samir@docs.plus.local',
    preferredUsername: 'samir',
    fallbackUsername: 'seed_samir',
    fullName: 'Samir Haddad',
    bio: 'Site Reliability Engineer · Observability & rollback ops',
    avatarColors: { bg: [217, 119, 6], accent: [254, 243, 199] },
    linkTree: [
      { url: 'https://status.docs.plus', type: 'simple' },
      { url: 'mailto:oncall@docs.plus.local', type: 'email' }
    ]
  },
  clara: {
    email: 'seed-clara@docs.plus.local',
    preferredUsername: 'clara',
    fallbackUsername: 'seed_clara',
    fullName: 'Clara Novak',
    bio: 'Product Manager · Launch operations (DiceBear avatar fallback)',
    avatarColors: null,
    linkTree: [
      { url: 'https://linkedin.com/company/docs-plus', type: 'social' },
      { url: 'https://docs.plus', type: 'simple' }
    ]
  },
  omar: {
    email: 'seed-omar@docs.plus.local',
    preferredUsername: 'omar',
    fallbackUsername: 'seed_omar',
    fullName: 'Omar Farouk',
    bio: 'Security Observer · Passive workspace member (follow_state = none)',
    avatarColors: { bg: [109, 40, 217], accent: [237, 233, 254] },
    linkTree: [{ url: 'https://github.com/docs-plus', type: 'social' }]
  }
}

const SYNTHETIC_REVIEWER: SyntheticSpec = {
  email: 'seed-reviewer@docs.plus.local',
  preferredUsername: 'alex',
  fallbackUsername: 'seed_alex',
  fullName: 'Alex Rivera',
  bio: 'Engineering Reviewer · Local review account',
  avatarColors: { bg: [15, 118, 110], accent: [204, 251, 241] },
  linkTree: [
    { url: 'https://github.com/docs-plus/docs.plus', type: 'social' },
    { url: 'https://docs.plus', type: 'simple' }
  ]
}

const QUIET_NOTIFICATION_PREFS = {
  email_enabled: false,
  email_mentions: false,
  email_replies: false,
  email_reactions: false,
  email_content_changes: false,
  push_enabled: false,
  push_mentions: false,
  push_replies: false,
  push_reactions: false,
  push_content_changes: false
}

const uploadSyntheticAvatar = async (
  supabase: SupabaseClient,
  supabaseUrl: string,
  userId: string,
  colors: NonNullable<SyntheticSpec['avatarColors']>
): Promise<{ avatarUrl: string; updatedAt: string }> => {
  const png = synthesizeAvatarPng(colors.bg, colors.accent)
  const objectPath = `${userId}/avatar.png`
  await mustOk(
    `Failed to upload avatar for ${userId}`,
    supabase.storage.from('user_avatars').upload(objectPath, png, {
      contentType: 'image/png',
      upsert: true
    })
  )
  return {
    avatarUrl: `${supabaseUrl}/storage/v1/object/public/user_avatars/${objectPath}`,
    updatedAt: new Date().toISOString()
  }
}

interface PublicUserRow {
  id: string
  email: string
  username: string
  full_name: string | null
}

const toPersona = (row: PublicUserRow, isSynthetic: boolean): PersonaUser => ({
  id: row.id,
  email: row.email,
  username: row.username,
  fullName: row.full_name || row.username,
  isSynthetic
})

const pickAvailableUsername = async (
  supabase: SupabaseClient,
  userId: string,
  preferred: string,
  fallback: string
): Promise<string> => {
  const taken = await mustMaybeData<{ id: string }>(
    `Failed to check username "${preferred}"`,
    supabase.from('users').select('id').eq('username', preferred).maybeSingle<{ id: string }>()
  )
  if (!taken || taken.id === userId) return preferred

  const fallbackTaken = await mustMaybeData<{ id: string }>(
    `Failed to check fallback username "${fallback}"`,
    supabase.from('users').select('id').eq('username', fallback).maybeSingle<{ id: string }>()
  )
  if (!fallbackTaken || fallbackTaken.id === userId) return fallback
  return `${fallback}_${userId.slice(0, 6)}`
}

const ensureSyntheticUser = async (
  supabase: SupabaseClient,
  supabaseUrl: string,
  spec: SyntheticSpec
): Promise<PersonaUser> => {
  const existing = await mustMaybeData<PublicUserRow>(
    `Failed to look up synthetic user ${spec.email}`,
    supabase
      .from('users')
      .select('id, email, username, full_name')
      .eq('email', spec.email)
      .is('deleted_at', null)
      .maybeSingle<PublicUserRow>()
  )

  let userId = existing?.id

  if (!userId) {
    const { data: created, error: createError } = await supabase.auth.admin.createUser({
      email: spec.email,
      email_confirm: true,
      user_metadata: { full_name: spec.fullName }
    })

    if (createError) {
      const listed = await mustData(
        `Failed to list auth users after createUser error (${createError.message})`,
        supabase.auth.admin.listUsers({ page: 1, perPage: 200 })
      )
      const match = listed.users.find((u) => u.email?.toLowerCase() === spec.email.toLowerCase())
      if (!match) {
        throw new Error(`Failed to create synthetic user ${spec.email}: ${createError.message}`)
      }
      userId = match.id
    } else if (created.user) {
      userId = created.user.id
    }
  }

  if (!userId) {
    throw new Error(`Synthetic user ${spec.email} did not yield a user id.`)
  }

  const [username, avatar] = await Promise.all([
    pickAvailableUsername(supabase, userId, spec.preferredUsername, spec.fallbackUsername),
    spec.avatarColors
      ? uploadSyntheticAvatar(supabase, supabaseUrl, userId, spec.avatarColors)
      : Promise.resolve(null)
  ])

  const updated = await mustData<PublicUserRow>(
    `Failed to update synthetic profile ${spec.email}`,
    supabase
      .from('users')
      .update({
        username,
        full_name: spec.fullName,
        avatar_url: avatar?.avatarUrl ?? null,
        avatar_updated_at: avatar?.updatedAt ?? null,
        profile_data: { bio: spec.bio, linkTree: spec.linkTree },
        notification_preferences: QUIET_NOTIFICATION_PREFS,
        status: 'OFFLINE'
      })
      .eq('id', userId)
      .select('id, email, username, full_name')
      .single<PublicUserRow>()
  )

  return toPersona(updated, true)
}

const isSyntheticEmail = (email: string): boolean => {
  const lower = email.toLowerCase()
  return lower.endsWith('@docs.plus.local') || lower.startsWith('swarm-')
}

const resolveReviewer = async (
  supabase: SupabaseClient,
  supabaseUrl: string,
  options: { user?: string; freshReviewer: boolean }
): Promise<{
  reviewer: PersonaUser
  source: SeedPersonas['reviewerSource']
  humanCandidatesNote?: string
}> => {
  if (options.user) {
    const query = options.user.trim().toLowerCase()
    const isEmail = query.includes('@')
    const data = await mustMaybeData<PublicUserRow>(
      `Failed to look up --user "${options.user}"`,
      supabase
        .from('users')
        .select('id, email, username, full_name')
        .is('deleted_at', null)
        .eq(isEmail ? 'email' : 'username', query)
        .maybeSingle<PublicUserRow>()
    )
    if (!data) {
      throw new Error(
        `User "${options.user}" not found in local public.users. Sign in once locally or omit --user to use ${SYNTHETIC_REVIEWER.email}.`
      )
    }
    return { reviewer: toPersona(data, isSyntheticEmail(data.email)), source: 'flag' }
  }

  if (!options.freshReviewer) {
    const allUsers =
      (await mustMaybeData<PublicUserRow[]>(
        'Failed to inspect local users',
        supabase
          .from('users')
          .select('id, email, username, full_name')
          .is('deleted_at', null)
          .limit(50)
      )) ?? []

    const humans = allUsers.filter((u) => !isSyntheticEmail(u.email))
    if (humans.length === 1 && humans[0]) {
      return { reviewer: toPersona(humans[0], false), source: 'auto-human' }
    }

    const reviewer = await ensureSyntheticUser(supabase, supabaseUrl, SYNTHETIC_REVIEWER)
    const humanCandidatesNote =
      humans.length > 1
        ? `${humans.length} local human accounts exist; pass REVIEWER=<email|username> to adopt yours instead of ${reviewer.email}.`
        : undefined
    return { reviewer, source: 'synthetic-default', humanCandidatesNote }
  }

  const reviewer = await ensureSyntheticUser(supabase, supabaseUrl, SYNTHETIC_REVIEWER)
  return { reviewer, source: 'synthetic-default' }
}

export const provisionPersonas = async (
  supabase: SupabaseClient,
  options: { user?: string; freshReviewer: boolean; supabaseUrl: string }
): Promise<SeedPersonas> => {
  const [{ reviewer, source, humanCandidatesNote }, maya, devon, priya, samir, clara, omar] =
    await Promise.all([
      resolveReviewer(supabase, options.supabaseUrl, options),
      ensureSyntheticUser(supabase, options.supabaseUrl, SYNTHETIC_TEAMMATES.maya),
      ensureSyntheticUser(supabase, options.supabaseUrl, SYNTHETIC_TEAMMATES.devon),
      ensureSyntheticUser(supabase, options.supabaseUrl, SYNTHETIC_TEAMMATES.priya),
      ensureSyntheticUser(supabase, options.supabaseUrl, SYNTHETIC_TEAMMATES.samir),
      ensureSyntheticUser(supabase, options.supabaseUrl, SYNTHETIC_TEAMMATES.clara),
      ensureSyntheticUser(supabase, options.supabaseUrl, SYNTHETIC_TEAMMATES.omar)
    ])

  return {
    reviewer,
    reviewerSource: source,
    ...(humanCandidatesNote ? { humanCandidatesNote } : {}),
    maya,
    devon,
    priya,
    samir,
    clara,
    omar
  }
}

const buildHashMagicLink = async (
  supabase: SupabaseClient,
  email: string,
  webUrl: string,
  slug: string
): Promise<string> => {
  const data = await mustData(
    `Failed to generate magic link for ${email}`,
    supabase.auth.admin.generateLink({ type: 'magiclink', email })
  )
  const hashedToken = data.properties?.hashed_token
  if (!hashedToken) {
    throw new Error(`Failed to generate magic link for ${email}: no token`)
  }
  return `${webUrl}/${slug}#token_hash=${encodeURIComponent(hashedToken)}`
}

export const generateMagicLinks = async (
  supabase: SupabaseClient,
  webUrl: string,
  slug: string,
  personas: SeedPersonas
): Promise<SeedMagicLinks> => {
  const [reviewer, maya] = await Promise.all([
    buildHashMagicLink(supabase, personas.reviewer.email, webUrl, slug),
    buildHashMagicLink(supabase, personas.maya.email, webUrl, slug)
  ])
  return { reviewer, maya }
}
