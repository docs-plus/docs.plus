-- Denormalized version count and byte counters on DocumentMetadata, plus admin read indexes.
-- Maintained by a trigger on "Documents" so every write path (persistSnapshot, appendBackupRow,
-- deleteVersionRow, pruneAutosaveVersions, schema-migration) stays exact without bumping updatedAt.

ALTER TABLE "DocumentMetadata"
  ADD COLUMN IF NOT EXISTS "versionCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "headBytes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "totalVersionBytes" BIGINT NOT NULL DEFAULT 0;

-- Backfill existing documents atomically without touching updatedAt.
WITH stats AS (
  SELECT
    d."documentId",
    COUNT(*)::INTEGER AS version_count,
    COALESCE(SUM(octet_length(d.data)), 0)::BIGINT AS total_bytes,
    (ARRAY_AGG(octet_length(d.data) ORDER BY d.version DESC))[1]::INTEGER AS head_bytes
  FROM "Documents" d
  GROUP BY d."documentId"
)
UPDATE "DocumentMetadata" dm
SET
  "versionCount" = COALESCE(s.version_count, 0),
  "headBytes" = COALESCE(s.head_bytes, 0),
  "totalVersionBytes" = COALESCE(s.total_bytes, 0)
FROM stats s
WHERE dm."documentId" = s."documentId";

-- Functional index for case-insensitive documentId joins (admin view analytics).
CREATE INDEX IF NOT EXISTS "DocumentMetadata_lower_documentId_idx"
  ON "DocumentMetadata" (lower("documentId"));

-- Partial live-corpus indexes for admin listing and sorting without full-table scans.
CREATE INDEX IF NOT EXISTS "DocumentMetadata_live_updatedAt_idx"
  ON "DocumentMetadata" ("updatedAt" DESC)
  WHERE "deletedAt" IS NULL;

CREATE INDEX IF NOT EXISTS "DocumentMetadata_live_versionCount_idx"
  ON "DocumentMetadata" ("versionCount" DESC)
  WHERE "deletedAt" IS NULL;

CREATE INDEX IF NOT EXISTS "DocumentMetadata_live_headBytes_idx"
  ON "DocumentMetadata" ("headBytes" DESC)
  WHERE "deletedAt" IS NULL;

CREATE OR REPLACE FUNCTION sync_document_metadata_size_counters()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_doc_id TEXT;
  v_new_bytes INTEGER;
  v_old_bytes INTEGER;
  v_head_version INTEGER;
  v_head_bytes INTEGER;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_doc_id := NEW."documentId";
    v_new_bytes := COALESCE(octet_length(NEW.data), 0);

    SELECT MAX(version) INTO v_head_version
    FROM "Documents"
    WHERE "documentId" = v_doc_id;

    UPDATE "DocumentMetadata"
    SET
      "versionCount" = "versionCount" + 1,
      "totalVersionBytes" = "totalVersionBytes" + v_new_bytes,
      "headBytes" = CASE WHEN NEW.version >= COALESCE(v_head_version, NEW.version) THEN v_new_bytes ELSE "headBytes" END
    WHERE "documentId" = v_doc_id;
    RETURN NEW;

  ELSIF TG_OP = 'DELETE' THEN
    v_doc_id := OLD."documentId";
    v_old_bytes := COALESCE(octet_length(OLD.data), 0);

    SELECT COALESCE(octet_length(data), 0) INTO v_head_bytes
    FROM "Documents"
    WHERE "documentId" = v_doc_id
    ORDER BY version DESC
    LIMIT 1;

    UPDATE "DocumentMetadata"
    SET
      "versionCount" = GREATEST(0, "versionCount" - 1),
      "totalVersionBytes" = GREATEST(0, "totalVersionBytes" - v_old_bytes),
      "headBytes" = COALESCE(v_head_bytes, 0)
    WHERE "documentId" = v_doc_id;
    RETURN OLD;

  ELSIF TG_OP = 'UPDATE' THEN
    v_doc_id := NEW."documentId";
    v_old_bytes := COALESCE(octet_length(OLD.data), 0);
    v_new_bytes := COALESCE(octet_length(NEW.data), 0);

    SELECT MAX(version) INTO v_head_version
    FROM "Documents"
    WHERE "documentId" = v_doc_id;

    UPDATE "DocumentMetadata"
    SET
      "totalVersionBytes" = GREATEST(0, "totalVersionBytes" - v_old_bytes + v_new_bytes),
      "headBytes" = CASE WHEN NEW.version >= COALESCE(v_head_version, NEW.version) THEN v_new_bytes ELSE "headBytes" END
    WHERE "documentId" = v_doc_id;
    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_document_metadata_size_counters ON "Documents";
CREATE TRIGGER trg_sync_document_metadata_size_counters
AFTER INSERT OR UPDATE OF data OR DELETE ON "Documents"
FOR EACH ROW
EXECUTE FUNCTION sync_document_metadata_size_counters();
