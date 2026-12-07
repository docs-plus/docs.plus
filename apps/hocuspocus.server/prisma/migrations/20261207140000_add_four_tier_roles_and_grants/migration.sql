-- Four-tier general access and per-user document grants.
CREATE TYPE "DocumentGeneralAccess" AS ENUM ('edit', 'comment', 'view', 'invite');

CREATE TYPE "DocumentRole" AS ENUM ('full', 'edit', 'comment', 'view');

ALTER TABLE "DocumentMetadata"
    ADD COLUMN "generalAccess" "DocumentGeneralAccess" NOT NULL DEFAULT 'edit';

-- Backfill existing rows atomically and clear readOnly on Invite only rows.
UPDATE "DocumentMetadata"
SET
    "generalAccess" = CASE
        WHEN "isPrivate" = true THEN 'invite'::"DocumentGeneralAccess"
        WHEN "readOnly" = true THEN 'comment'::"DocumentGeneralAccess"
        ELSE 'edit'::"DocumentGeneralAccess"
    END,
    "readOnly" = CASE
        WHEN "isPrivate" = true THEN false
        ELSE "readOnly"
    END;

CREATE TABLE "DocumentGrant" (
    "documentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "DocumentRole" NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentGrant_pkey" PRIMARY KEY ("documentId","userId")
);

CREATE INDEX "DocumentGrant_userId_idx" ON "DocumentGrant"("userId");

ALTER TABLE "DocumentGrant"
    ADD CONSTRAINT "DocumentGrant_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "DocumentMetadata"("documentId")
    ON DELETE CASCADE ON UPDATE CASCADE;
