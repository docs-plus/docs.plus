import type { Prisma } from '../generated/prisma/client'

/** Public DocumentMetadata columns for REST responses. Omits preview, lastOpenedAt, cardData, email, and BigInt stat columns. */
export const PUBLIC_METADATA_SELECT = {
  id: true,
  slug: true,
  title: true,
  description: true,
  documentId: true,
  keywords: true,
  ownerId: true,
  generalAccess: true,
  agentAccessPolicy: true,
  disableViewerExport: true,
  allowVisitorCopy: true,
  readOnly: true,
  isPrivate: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true
} as const

export type PublicDocumentMetadata = Prisma.DocumentMetadataGetPayload<{
  select: typeof PUBLIC_METADATA_SELECT
}>
