-- Historical link names redirecting 307 to the current DocumentMetadata.slug (#619).
CREATE TABLE "DocumentSlugAlias" (
    "slug" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentSlugAlias_pkey" PRIMARY KEY ("slug")
);

CREATE INDEX "DocumentSlugAlias_documentId_idx" ON "DocumentSlugAlias"("documentId");

ALTER TABLE "DocumentSlugAlias"
    ADD CONSTRAINT "DocumentSlugAlias_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "DocumentMetadata"("documentId")
    ON DELETE CASCADE ON UPDATE CASCADE;
