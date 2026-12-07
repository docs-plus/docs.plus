-- Per-person last edit timestamp. Survives autosave retention thinning.
-- documentId leads the primary key so reads by documentId and FK cascade deletes use it.
CREATE TABLE "DocumentEditor" (
    "documentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastEditAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentEditor_pkey" PRIMARY KEY ("documentId","userId")
);

ALTER TABLE "DocumentEditor"
    ADD CONSTRAINT "DocumentEditor_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "DocumentMetadata"("documentId")
    ON DELETE CASCADE ON UPDATE CASCADE;
