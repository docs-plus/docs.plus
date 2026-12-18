-- Drop admin-only size-sort indexes on columns mutated on every Yjs save
-- so PostgreSQL HOT updates apply on "DocumentMetadata" saves.
-- Plain DDL (no CONCURRENTLY) because Prisma runs multi-statement migrations in a transaction.
DROP INDEX IF EXISTS "DocumentMetadata_live_versionCount_idx";
DROP INDEX IF EXISTS "DocumentMetadata_live_headBytes_idx";

ALTER TABLE "DocumentMetadata" SET (fillfactor = 85);
