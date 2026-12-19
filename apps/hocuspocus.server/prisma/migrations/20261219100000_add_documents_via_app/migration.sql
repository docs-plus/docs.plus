-- Brand-level AI provenance for MCP document saves (#899).
ALTER TABLE "Documents"
    ADD COLUMN "viaApp" TEXT;

ALTER TABLE "Documents"
    ADD CONSTRAINT "Documents_viaApp_check"
    CHECK ("viaApp" IS NULL OR "viaApp" IN ('Claude', 'ChatGPT', 'AI'));
