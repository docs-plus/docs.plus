-- Composite Anchor index for pad-mount and History Compare resolveDocumentAnchor lookups (#865).
-- CONCURRENTLY holds only SHARE UPDATE EXCLUSIVE, so saves keep running — but
-- it cannot run inside a transaction block, and Prisma's runner wraps the file in one
-- the moment it holds a second statement. Keep this file at exactly one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Documents_documentId_createdAt_version_idx" ON "Documents" ("documentId", "createdAt" DESC, "version" DESC);
