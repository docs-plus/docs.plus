-- v2.3.9 Stage 2 (#859):
-- 1. Replace unused composite indexes on EmailSentLog and PushSentLog with single-column sentAt
--    indexes (serves pushSentLog 1-hour volume count and keeps HOT/write amplification lower).
-- 2. Rewrite trg_sync_document_metadata_size_counters as three FOR EACH STATEMENT transition-table
--    triggers (Postgres forbids REFERENCING on multi-event or column-list triggers) so retention
--    batches update each affected DocumentMetadata row once without bumping updatedAt.

DROP INDEX IF EXISTS "EmailSentLog_recipient_sentAt_idx";
CREATE INDEX IF NOT EXISTS "EmailSentLog_sentAt_idx" ON "EmailSentLog"("sentAt");

DROP INDEX IF EXISTS "PushSentLog_userId_sentAt_idx";
CREATE INDEX IF NOT EXISTS "PushSentLog_sentAt_idx" ON "PushSentLog"("sentAt");

DROP TRIGGER IF EXISTS trg_sync_document_metadata_size_counters ON "Documents";
DROP TRIGGER IF EXISTS trg_sync_document_metadata_size_counters_ins ON "Documents";
DROP TRIGGER IF EXISTS trg_sync_document_metadata_size_counters_upd ON "Documents";
DROP TRIGGER IF EXISTS trg_sync_document_metadata_size_counters_del ON "Documents";

CREATE OR REPLACE FUNCTION sync_document_metadata_size_counters()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    WITH ins AS (
      SELECT
        "documentId",
        COUNT(*)::INTEGER AS cnt,
        COALESCE(SUM(octet_length(data)), 0)::BIGINT AS bytes,
        MAX(version) AS max_ver,
        (ARRAY_AGG(octet_length(data) ORDER BY version DESC))[1]::INTEGER AS max_ver_bytes
      FROM new_rows
      GROUP BY "documentId"
    )
    UPDATE "DocumentMetadata" dm
    SET
      "versionCount" = dm."versionCount" + ins.cnt,
      "totalVersionBytes" = dm."totalVersionBytes" + ins.bytes,
      "headBytes" = CASE
        WHEN ins.max_ver >= COALESCE(
          (SELECT d.version FROM "Documents" d WHERE d."documentId" = ins."documentId" ORDER BY d.version DESC LIMIT 1),
          ins.max_ver
        ) THEN ins.max_ver_bytes
        ELSE dm."headBytes"
      END
    FROM ins
    WHERE dm."documentId" = ins."documentId";

  ELSIF TG_OP = 'DELETE' THEN
    WITH del AS (
      SELECT
        "documentId",
        COUNT(*)::INTEGER AS cnt,
        COALESCE(SUM(octet_length(data)), 0)::BIGINT AS bytes
      FROM old_rows
      GROUP BY "documentId"
    )
    UPDATE "DocumentMetadata" dm
    SET
      "versionCount" = GREATEST(0, dm."versionCount" - del.cnt),
      "totalVersionBytes" = GREATEST(0, dm."totalVersionBytes" - del.bytes),
      "headBytes" = COALESCE(
        (SELECT octet_length(d.data)::INTEGER FROM "Documents" d WHERE d."documentId" = del."documentId" ORDER BY d.version DESC LIMIT 1),
        0
      )
    FROM del
    WHERE dm."documentId" = del."documentId";

  ELSIF TG_OP = 'UPDATE' THEN
    -- Skip updates that touch only metadata columns (changeSummary, contributors, commitMessage).
    WITH affected AS (
      SELECT DISTINCT n."documentId"
      FROM new_rows n
      JOIN old_rows o ON o.id = n.id
      WHERE n.data IS DISTINCT FROM o.data
         OR n.version IS DISTINCT FROM o.version
         OR n."documentId" IS DISTINCT FROM o."documentId"
      UNION
      SELECT DISTINCT o."documentId"
      FROM new_rows n
      JOIN old_rows o ON o.id = n.id
      WHERE n."documentId" IS DISTINCT FROM o."documentId"
    ),
    stats AS (
      SELECT
        a."documentId",
        COUNT(d.id)::INTEGER AS version_count,
        COALESCE(SUM(octet_length(d.data)), 0)::BIGINT AS total_bytes,
        COALESCE((ARRAY_AGG(octet_length(d.data) ORDER BY d.version DESC))[1], 0)::INTEGER AS head_bytes
      FROM affected a
      LEFT JOIN "Documents" d ON d."documentId" = a."documentId"
      GROUP BY a."documentId"
    )
    UPDATE "DocumentMetadata" dm
    SET
      "versionCount" = s.version_count,
      "headBytes" = s.head_bytes,
      "totalVersionBytes" = s.total_bytes
    FROM stats s
    WHERE dm."documentId" = s."documentId"
      AND (
        dm."versionCount" IS DISTINCT FROM s.version_count
        OR dm."headBytes" IS DISTINCT FROM s.head_bytes
        OR dm."totalVersionBytes" IS DISTINCT FROM s.total_bytes
      );
  END IF;

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_sync_document_metadata_size_counters_ins
AFTER INSERT ON "Documents"
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT
EXECUTE FUNCTION sync_document_metadata_size_counters();

CREATE TRIGGER trg_sync_document_metadata_size_counters_upd
AFTER UPDATE ON "Documents"
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
FOR EACH STATEMENT
EXECUTE FUNCTION sync_document_metadata_size_counters();

CREATE TRIGGER trg_sync_document_metadata_size_counters_del
AFTER DELETE ON "Documents"
REFERENCING OLD TABLE AS old_rows
FOR EACH STATEMENT
EXECUTE FUNCTION sync_document_metadata_size_counters();
