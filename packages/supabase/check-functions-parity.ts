#!/usr/bin/env bun
/**
 * Script–migration function & view parity. Fails when an object in both trees drifts, or when
 * the Private clauses, write-gate clauses, or shared notification/email seams fall out of sync.
 */

import { readdir, readFile } from 'fs/promises'
import { join } from 'path'

import { seedScriptFiles } from './generate-seed.ts'

type Definition = { sql: string; alters: string[]; file: string }
/** `schema.name` → its last definition in tree order, or null after a DROP. Overloads share a key. */
type Tree = Map<string, Definition | null>

const DOLLAR_TAG = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/
/** The function body: the first dollar-quoted string, closed by the same tag. */
const DOLLAR_BODY = /(\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$)[\s\S]*?\1/

/** Splits SQL into statements, drops comments, folds whitespace and keyword case. */
function statements(sql: string): string[] {
  const out: string[] = []
  let cur = ''
  let gap = false
  let dollar: string | null = null
  // A space survives only between two word characters, so `f(a, b)` equals `f(a,b)`.
  const push = (text: string) => {
    if (gap && /[\w"'$]$/.test(cur) && /^[\w"'$]/.test(text)) cur += ' '
    cur += text
    gap = false
  }
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]
    const next = sql[i + 1]
    const tag = ch === '$' ? DOLLAR_TAG.exec(sql.slice(i, i + 64))?.[0] : undefined
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i)
      i = end === -1 ? sql.length : end - 1
      gap = true
    } else if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? sql.length : end + 1
      gap = true
    } else if (ch === "'" || ch === '"') {
      const escaped = ch === "'" && /[eE]/.test(sql[i - 1] ?? '') && !/\w/.test(sql[i - 2] ?? '')
      let j = i + 1
      while (j < sql.length) {
        if (escaped && sql[j] === '\\') j += 2
        else if (sql[j] === ch && sql[j + 1] === ch) j += 2
        else if (sql[j] === ch) break
        else j++
      }
      push(sql.slice(i, j + 1))
      i = j
    } else if (tag) {
      if (dollar === null) dollar = tag
      else if (dollar === tag) dollar = null
      push(tag)
      i += tag.length - 1
    } else if (ch === ';' && dollar === null) {
      if (cur) out.push(cur)
      cur = ''
      gap = false
    } else if (/\s/.test(ch)) {
      gap = true
    } else {
      push(ch.toLowerCase())
    }
  }
  if (cur) out.push(cur)
  return out
}

const NAME = String.raw`((?:"?\w+"?\.)?"?\w+"?)`
const CREATE_RE = new RegExp(String.raw`^create(?: or replace)? function ${NAME}`)
const ALTER_RE = new RegExp(String.raw`^alter function ${NAME}\s?\(`)
const DROP_RE = /^drop function(?: if exists)? (.+)$/
const CREATE_VIEW_RE = new RegExp(String.raw`^create(?: or replace)? view ${NAME}`)
const DROP_VIEW_RE = /^drop view(?: if exists)? (.+)$/

function keyOf(name: string): string {
  const bare = name.replaceAll('"', '')
  return bare.includes('.') ? bare : `public.${bare}`
}

/** Index of the parenthesis that closes the one opening at `from`, or -1. */
function closeParen(stmt: string, from: number): number {
  let depth = 0
  for (let i = from; i < stmt.length; i++) {
    if (stmt[i] === '(') depth++
    else if (stmt[i] === ')' && --depth === 0) return i
  }
  return -1
}

/** Replays statements in order; CREATE OR REPLACE resets attributes, as Postgres does. */
function replay(tree: Tree, views: Tree, file: string, sql: string): void {
  for (const stmt of statements(sql)) {
    const create = CREATE_RE.exec(stmt)
    if (create) {
      const key = keyOf(create[1])
      const normalised = `create function ${key}${stmt.slice(create[0].length)}`
      tree.set(key, { sql: normalised, alters: [], file })
      continue
    }
    const alter = ALTER_RE.exec(stmt)
    if (alter) {
      const def = tree.get(keyOf(alter[1]))
      const close = closeParen(stmt, alter[0].length - 1)
      if (def) def.alters.push(close === -1 ? '' : stmt.slice(close + 1).trim())
      continue
    }
    const drop = DROP_RE.exec(stmt)
    if (drop) {
      for (const target of drop[1].split(/,(?![^(]*\))/)) {
        const name = /^"?[\w."]+/.exec(target.trim())?.[0]
        if (name) tree.set(keyOf(name), null)
      }
      continue
    }
    const createView = CREATE_VIEW_RE.exec(stmt)
    if (createView) {
      const key = keyOf(createView[1])
      const normalised = `create view ${key}${stmt.slice(createView[0].length)}`
      views.set(key, { sql: normalised, alters: [], file })
      continue
    }
    const dropView = DROP_VIEW_RE.exec(stmt)
    if (dropView) {
      for (const target of dropView[1].split(',')) {
        const name = /^"?[\w."]+/.exec(target.trim())?.[0]
        if (name) views.set(keyOf(name), null)
      }
    }
  }
}

const VALUE = String.raw`(?:'[^']*'|[\w"$]+)`
const ATTR_RE = new RegExp(
  String.raw`\b(?:security (definer|invoker)|set (\w+)(?:=| to )(${VALUE}(?:,${VALUE})*)|language (\w+))`,
  'g'
)

/**
 * Inline `security definer` / `set k=v` / `language x` and the same clauses in a later
 * ALTER FUNCTION are one attribute set, so `create ... security definer` equals
 * `create ...; alter function ... security definer`.
 */
function fingerprint(def: Definition): string {
  const attrs = new Map([['security', 'invoker']])
  const take = (text: string) =>
    text.replace(ATTR_RE, (_, security, key, value, language) => {
      if (security) attrs.set('security', security)
      else if (key) attrs.set(`set ${key}`, value)
      else attrs.set('language', language)
      return ' '
    })
  const open = DOLLAR_BODY.exec(def.sql)
  const head = open
    ? def.sql.slice(0, open.index) + def.sql.slice(open.index + open[0].length)
    : def.sql
  const rest = take(head).replace(/ +/g, ' ').trim()
  // An ALTER clause the regex does not know (`stable`, `cost`, `owner to`) stays in, so it fails loudly.
  const unknown = def.alters
    .map((clause) => take(clause).replace(/ +/g, ' ').trim())
    .filter(Boolean)
  const sorted = [...attrs].sort(([a], [b]) => a.localeCompare(b))
  return [rest, open?.[0] ?? '', ...sorted.map(([k, v]) => `${k}=${v}`), ...unknown].join('\n')
}

const PRIVATE_OPEN = 'not exists(select 1 from public.document_access da where'

/** Copied SQL clauses that must stay identical across helpers (drift opens Private/read-only/banned chat). */
const CLAUSE_GROUPS: {
  tag: string
  label: string
  passLabel: string
  hint: string
  open: string
  openPrefix: string
  copies: [string, string, string][]
}[] = [
  {
    tag: 'private-clause',
    label: 'Private',
    passLabel: 'Private',
    hint: 'Keep all 5 Private clauses in 10-0-func-helpers.sql identical.',
    open: PRIVATE_OPEN,
    openPrefix: 'not exists',
    copies: [
      ['internal.can_open_document', 'p_document_id', 'p_user_id'],
      ['internal.is_workspace_member', 'p_workspace_id', 'auth.uid()'],
      ['internal.is_channel_member', 'c.workspace_id', 'auth.uid()'],
      ['internal.can_read_channel', 'c.workspace_id', 'auth.uid()'],
      ['internal.can_read_message_agent_provenance', 'c.workspace_id', '(select auth.uid())']
    ]
  },
  {
    tag: 'post-clause',
    label: 'post-gate',
    passLabel: 'write-gate',
    hint: 'Keep the three write-gate clauses in 10-0-func-helpers.sql identical.',
    open: PRIVATE_OPEN,
    openPrefix: 'not exists',
    copies: [
      ['internal.can_post_in_document', 'p_document_id', 'p_user_id'],
      ['internal.can_post_in_channel', 'c.workspace_id', 'auth.uid()'],
      ['internal.can_post_as_channel_member', 'c.workspace_id', 'auth.uid()']
    ]
  },
  {
    tag: 'ban-clause',
    label: 'chat-ban',
    passLabel: 'chat-ban',
    hint: 'Keep all four chat-ban clauses (10-0-func-helpers.sql + join_workspace) identical.',
    open: 'exists(select 1 from public.document_chat_bans b where',
    openPrefix: 'exists',
    copies: [
      ['internal.can_post_in_document', 'p_document_id', 'p_user_id'],
      ['internal.can_post_in_channel', 'c.workspace_id', 'auth.uid()'],
      ['internal.can_post_as_channel_member', 'c.workspace_id', 'auth.uid()'],
      ['public.join_workspace', '_workspace_id', 'v_user_id']
    ]
  }
]

/** Required security-invoker views and the normalized SQL fragments each must retain. */
const REQUIRED_VIEWS: [string, [string, string][]][] = [
  [
    'internal.accessible_channels',
    [
      ['security_invoker=true', 'must declare with (security_invoker = true)'],
      ['(select auth.uid())is not null', 'must require (select auth.uid()) is not null'],
      ['public.document_access_grants', 'is missing public.document_access_grants'],
      ['dag.expires_at', 'is missing dag.expires_at'],
      ['not da.is_deleted', 'is missing not da.is_deleted']
    ]
  ],
  [
    'internal.hydrated_messages',
    [
      ['security_invoker=true', 'must declare with (security_invoker = true)'],
      ['public.message_agent_provenance', 'is missing public.message_agent_provenance'],
      ['(select auth.uid())', 'must initplan-wrap (select auth.uid())']
    ]
  ]
]

/** Consolidated SQL seams: expected reference counts per caller and forbidden inline fallbacks. */
const SEAM_REF_CHECKS: {
  needle: string
  summary: string
  callers: [string, number][]
  forbidden?: [string, string]
}[] = [
  {
    needle: 'internal.accessible_channels',
    summary: 'notification view refs',
    callers: [
      ['public.notifications_summary', 3],
      ['public.get_unread_notifications_paginated', 1],
      ['public.get_unread_notif_counts', 1],
      ['public.get_unread_counts_by_workspace', 1],
      ['public.get_workspace_notifications', 1],
      ['public.mark_workspace_notifications_as_read', 1]
    ],
    forbidden: ['public.document_access', 'inline public.document_access']
  },
  {
    needle: 'internal.hydrated_messages',
    summary: 'hydrated_messages refs',
    callers: [
      ['public.get_channel_aggregate_data', 3],
      ['public.fetch_message_window', 3],
      ['public.fetch_messages_since', 1],
      ['public.fetch_media_message_window', 1],
      ['public.fetch_media_messages_since', 1]
    ],
    forbidden: ['public.message_agent_provenance', 'inline public.message_agent_provenance']
  },
  {
    needle: 'internal.notification_salience(',
    summary: 'salience refs',
    callers: [
      ['public.get_unread_notif_counts', 2],
      ['public.get_unread_counts_by_workspace', 2]
    ],
    forbidden: ["'content_change'", 'inline salience category list']
  },
  {
    needle: 'internal.can_access_notification_target(',
    summary: 'target checks',
    callers: [
      ['public.process_email_queue', 1],
      ['public.compile_digest_emails', 1],
      ['internal.skip_unopenable_notification', 1]
    ]
  },
  {
    needle: 'internal.is_email_category_enabled(',
    summary: 'email category checks',
    callers: [
      ['public.queue_email_notification', 1],
      ['public.process_email_queue', 1],
      ['public.compile_digest_emails', 1]
    ],
    forbidden: ['email_content_changes', 'inline category CASE']
  }
]

/** Every matching clause in a normalized body, with its document and user expressions masked. */
function extractClauses(
  sql: string,
  doc: string,
  user: string,
  open: string,
  openPrefix: string
): string[] {
  const out: string[] = []
  for (let i = sql.indexOf(open); i !== -1; i = sql.indexOf(open, i + 1)) {
    const close = closeParen(sql, i + openPrefix.length)
    const block = close === -1 ? sql.slice(i) : sql.slice(i, close + 1)
    // `statements()` keeps a space after an identifier (`p_user_id and`) but not after `)` (`auth.uid()and`).
    out.push(
      block
        .replaceAll(doc, '<doc>')
        .replaceAll(user, '<user>')
        .replaceAll('<doc> ', '<doc>')
        .replaceAll('<user> ', '<user>')
    )
  }
  return out
}

/** Count non-overlapping occurrences of `needle` in `haystack`. */
function countOccurrences(haystack: string, needle: string): number {
  let count = 0
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length))
    count++
  return count
}

/** Failure lines when copied clauses are not identical. */
function clauseGroupDrift(
  scripts: Tree,
  copies: [string, string, string][],
  label: string,
  open: string,
  openPrefix: string
): string[] {
  const failures: string[] = []
  const [reference] = copies[0]
  let expected: string | undefined
  for (const [key, doc, user] of copies) {
    const def = scripts.get(key)
    if (!def) {
      failures.push(`${key} is missing from scripts/`)
      continue
    }
    const blocks = extractClauses(def.sql, doc, user, open, openPrefix)
    if (blocks.length !== 1) failures.push(`${key} has ${blocks.length} ${label} clauses, not 1`)
    else if (key === reference) expected = blocks[0]
    else if (expected !== undefined && blocks[0] !== expected)
      failures.push(`${key} differs from ${reference}`)
  }
  return failures
}

/** Failure lines when shared SQL views or notification/hydration/salience seams drift. */
function notifSeamDrift(scripts: Tree, views: Tree): string[] {
  const failures: string[] = []
  for (const [name, clauses] of REQUIRED_VIEWS) {
    const view = views.get(name)
    if (!view) {
      failures.push(`${name} view is missing from scripts/`)
      continue
    }
    for (const [needle, detail] of clauses) {
      if (!view.sql.includes(needle)) failures.push(`${name} ${detail}`)
    }
  }

  if (!scripts.get('internal.notification_salience')) {
    failures.push('internal.notification_salience is missing from scripts/')
  }

  for (const { callers, needle, forbidden } of SEAM_REF_CHECKS) {
    const label = needle.replace(/\($/, '')
    for (const [key, count] of callers) {
      const def = scripts.get(key)
      if (!def) {
        failures.push(`${key} is missing from scripts/`)
        continue
      }
      const refs = countOccurrences(def.sql, needle)
      if (refs !== count) failures.push(`${key} has ${refs} ${label} ref(s), expected ${count}`)
      if (forbidden && def.sql.includes(forbidden[0]))
        failures.push(`${key} must use ${label} instead of ${forbidden[1]}`)
    }
  }

  return failures
}

async function buildTrees(dir: string, files: string[]): Promise<{ functions: Tree; views: Tree }> {
  const functions: Tree = new Map()
  const views: Tree = new Map()
  for (const file of files) replay(functions, views, file, await readFile(join(dir, file), 'utf-8'))
  return { functions, views }
}

async function main(): Promise<void> {
  const root = import.meta.dir
  const migrationsDir = join(root, 'migrations')
  const migrationFiles = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort()
  const { functions: scripts, views: scriptViews } = await buildTrees(
    join(root, 'scripts'),
    await seedScriptFiles()
  )
  const { functions: migrations, views: migrationViews } = await buildTrees(
    migrationsDir,
    migrationFiles
  )

  const drift: string[] = []
  const migrationOnly: string[] = []
  const collectParity = (
    scriptTree: Tree,
    migTree: Tree,
    prefix: string,
    same: (a: Definition, b: Definition) => boolean
  ) => {
    for (const [key, mig] of migTree) {
      const script = scriptTree.get(key)
      if (!mig) continue
      if (!script) {
        const label = script === null ? 'dropped-in-scripts' : 'migration-only'
        migrationOnly.push(`${label}  ${prefix}${key}  (${mig.file})`)
        continue
      }
      if (!same(script, mig)) {
        drift.push(`${prefix}${key}\n    script     ${script.file}\n    migration  ${mig.file}`)
      }
    }
  }
  collectParity(scripts, migrations, '', (a, b) => fingerprint(a) === fingerprint(b))
  collectParity(scriptViews, migrationViews, 'view ', (a, b) => a.sql === b.sql)

  const shared = [...migrations].filter(([key, mig]) => mig && scripts.get(key)).length
  const sharedViews = [...migrationViews].filter(([key, mig]) => mig && scriptViews.get(key)).length
  const seamCounts = SEAM_REF_CHECKS.map(
    ({ callers, summary }) => `${callers.reduce((sum, [, n]) => sum + n, 0)} ${summary}`
  )
  const seamSummary = `${seamCounts.slice(0, -1).join(', ')}, and ${seamCounts.at(-1)}`

  const checkGroups = [
    {
      tag: 'drift',
      failures: drift.sort(),
      hint: `${drift.length} object(s) differ. Mirror the newest migration in scripts/.`,
      pass: `${shared} shared functions and ${sharedViews} shared view(s) match their newest migration.`
    },
    ...CLAUSE_GROUPS.map((g) => ({
      tag: g.tag,
      failures: clauseGroupDrift(scripts, g.copies, g.label, g.open, g.openPrefix),
      hint: g.hint,
      pass: `${g.copies.length} ${g.passLabel} clauses match.`
    })),
    {
      tag: 'notif-seam',
      failures: notifSeamDrift(scripts, scriptViews),
      hint: 'Keep internal.accessible_channels, internal.hydrated_messages, internal.notification_salience, internal.can_access_notification_target, and internal.is_email_category_enabled seams intact.',
      pass: `${seamSummary} verified.`
    }
  ]

  for (const line of migrationOnly.sort()) console.log(`info  ${line}`)
  let failed = false
  for (const { tag, failures, hint } of checkGroups) {
    if (failures.length === 0) continue
    failed = true
    for (const line of failures) console.error(`FAIL  ${tag}  ${line}`)
    console.error(`\n${hint}`)
  }
  if (failed) process.exit(1)
  for (const { pass } of checkGroups) console.log(`PASS  ${pass}`)
}

if (import.meta.main) await main()
