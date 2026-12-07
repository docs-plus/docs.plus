-- Role-scoped invite links, direct email invites, and per-document MCP AI access policy.
CREATE TYPE "AgentAccessPolicy" AS ENUM ('owner_only', 'collaborators_edit', 'read_only', 'disabled');

ALTER TABLE "DocumentMetadata"
    ADD COLUMN "agentAccessPolicy" "AgentAccessPolicy" NOT NULL DEFAULT 'owner_only';

CREATE TABLE "DocumentInviteLink" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "role" "DocumentRole" NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "useCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DocumentInviteLink_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DocumentInviteLink_role_not_full_check" CHECK ("role" <> 'full')
);

CREATE INDEX "DocumentInviteLink_documentId_idx" ON "DocumentInviteLink"("documentId");

CREATE UNIQUE INDEX "DocumentInviteLink_documentId_role_active_key"
    ON "DocumentInviteLink"("documentId", "role")
    WHERE "revokedAt" IS NULL;

CREATE TABLE "DocumentEmailInvite" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "DocumentRole" NOT NULL,
    "invitedBy" TEXT NOT NULL,
    "note" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedByUserId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentEmailInvite_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DocumentEmailInvite_documentId_idx" ON "DocumentEmailInvite"("documentId");
CREATE INDEX "DocumentEmailInvite_email_idx" ON "DocumentEmailInvite"("email");

CREATE UNIQUE INDEX "DocumentEmailInvite_documentId_email_pending_key"
    ON "DocumentEmailInvite"("documentId", "email")
    WHERE "acceptedAt" IS NULL AND "revokedAt" IS NULL;

ALTER TABLE "DocumentGrant"
    ADD COLUMN "inviteLinkId" TEXT,
    ADD COLUMN "emailInviteId" TEXT;

ALTER TABLE "DocumentInviteLink"
    ADD CONSTRAINT "DocumentInviteLink_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "DocumentMetadata"("documentId")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DocumentEmailInvite"
    ADD CONSTRAINT "DocumentEmailInvite_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "DocumentMetadata"("documentId")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DocumentGrant"
    ADD CONSTRAINT "DocumentGrant_inviteLinkId_fkey"
    FOREIGN KEY ("inviteLinkId") REFERENCES "DocumentInviteLink"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "DocumentGrant"
    ADD CONSTRAINT "DocumentGrant_emailInviteId_fkey"
    FOREIGN KEY ("emailInviteId") REFERENCES "DocumentEmailInvite"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
