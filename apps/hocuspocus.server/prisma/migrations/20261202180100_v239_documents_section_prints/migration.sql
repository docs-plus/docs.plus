-- Per-section canonical SHA-256 prints for #865 TOC change indicators, Section change line,
-- and zero-decode phantom-notice gating. NULL = not computed or capped.
-- No backfill and no index on sectionPrints; fillfactor = 85 leaves heap page room for HOT updates.
ALTER TABLE "Documents" ADD COLUMN IF NOT EXISTS "sectionPrints" JSONB;
ALTER TABLE "Documents" ALTER COLUMN "sectionPrints" SET COMPRESSION lz4;
ALTER TABLE "Documents" SET (fillfactor = 85);
