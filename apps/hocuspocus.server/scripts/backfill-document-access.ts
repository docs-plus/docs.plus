/**
 * Mirrors every owned, Invite-only, or trashed document in Prisma into Supabase `document_access`.
 * Dry run by default; `--apply` upserts `general_access`, `is_private`, `owner_id`, and `is_deleted`.
 * Run: bun --env-file=../../.env.local scripts/backfill-document-access.ts [--apply]
 */
import { writeDocumentAccessMirror } from '../src/lib/documentAccessMirror'
import { prisma } from '../src/lib/prisma'

const APPLY = process.argv.includes('--apply')

const rows = await prisma.documentMetadata.findMany({
  where: {
    OR: [{ ownerId: { not: null } }, { isPrivate: true }, { deletedAt: { not: null } }]
  },
  select: {
    documentId: true,
    generalAccess: true,
    isPrivate: true,
    ownerId: true,
    deletedAt: true
  },
  orderBy: { documentId: 'asc' }
})

console.log(`Owned, Invite-only, or trashed documents in Prisma: ${rows.length}`)
for (const row of rows) {
  console.log(
    `  ${row.documentId} general=${row.generalAccess} private=${row.isPrivate} deleted=${row.deletedAt !== null} owner=${row.ownerId ?? 'none'}`
  )
}

if (!APPLY) {
  console.log('\nDry run. Pass --apply to write the mirror rows.')
  await prisma.$disconnect()
  process.exit(0)
}

let failed = 0
for (const row of rows) {
  try {
    await writeDocumentAccessMirror({
      documentId: row.documentId,
      generalAccess: row.generalAccess,
      isPrivate: row.isPrivate,
      ownerId: row.ownerId,
      isDeleted: row.deletedAt !== null
    })
  } catch (error) {
    failed++
    console.error(`  failed ${row.documentId}: ${(error as Error).message}`)
  }
}

console.log(`\nWrote ${rows.length - failed} of ${rows.length} mirror rows.`)
await prisma.$disconnect()
process.exit(failed > 0 ? 1 : 0)
