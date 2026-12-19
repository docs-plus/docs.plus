-- Accept-required ownership transfers with single-pending partial uniqueness (#834).
CREATE TABLE "DocumentOwnershipTransfer" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "fromOwnerId" TEXT NOT NULL,
    "toUserId" TEXT,
    "toEmail" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentOwnershipTransfer_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DocumentOwnershipTransfer_documentId_idx" ON "DocumentOwnershipTransfer"("documentId");
CREATE INDEX "DocumentOwnershipTransfer_toUserId_idx" ON "DocumentOwnershipTransfer"("toUserId");
CREATE INDEX "DocumentOwnershipTransfer_toEmail_idx" ON "DocumentOwnershipTransfer"("toEmail");
CREATE INDEX "DocumentOwnershipTransfer_expiresAt_idx" ON "DocumentOwnershipTransfer"("expiresAt");

CREATE UNIQUE INDEX "DocumentOwnershipTransfer_documentId_pending_key"
    ON "DocumentOwnershipTransfer"("documentId")
    WHERE "acceptedAt" IS NULL AND "cancelledAt" IS NULL AND "declinedAt" IS NULL;

ALTER TABLE "DocumentOwnershipTransfer"
    ADD CONSTRAINT "DocumentOwnershipTransfer_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "DocumentMetadata"("documentId")
    ON DELETE CASCADE ON UPDATE CASCADE;
