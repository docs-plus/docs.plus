-- Owner-controlled viewer export limits and visitor copy toggle (#832).
ALTER TABLE "DocumentMetadata"
    ADD COLUMN "disableViewerExport" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "allowVisitorCopy" BOOLEAN NOT NULL DEFAULT true;
