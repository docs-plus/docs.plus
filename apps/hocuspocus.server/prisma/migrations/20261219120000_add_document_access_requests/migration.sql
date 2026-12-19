-- Access requests from locked Invite only gates and read-only documents (#830).
CREATE TYPE "AccessRequestStatus" AS ENUM ('pending', 'approved', 'declined');

CREATE TABLE "DocumentAccessRequest" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "requesterUserId" TEXT NOT NULL,
    "requestedRole" "DocumentRole" NOT NULL,
    "message" TEXT,
    "status" "AccessRequestStatus" NOT NULL DEFAULT 'pending',
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "cooldownUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentAccessRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DocumentAccessRequest_requestedRole_not_full_check" CHECK ("requestedRole" <> 'full')
);

CREATE INDEX "DocumentAccessRequest_documentId_status_createdAt_idx"
    ON "DocumentAccessRequest"("documentId", "status", "createdAt");

CREATE INDEX "DocumentAccessRequest_documentId_requesterUserId_status_idx"
    ON "DocumentAccessRequest"("documentId", "requesterUserId", "status");

CREATE UNIQUE INDEX "DocumentAccessRequest_documentId_requesterUserId_pending_key"
    ON "DocumentAccessRequest"("documentId", "requesterUserId")
    WHERE "status" = 'pending';

ALTER TABLE "DocumentAccessRequest"
    ADD CONSTRAINT "DocumentAccessRequest_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "DocumentMetadata"("documentId")
    ON DELETE CASCADE ON UPDATE CASCADE;
