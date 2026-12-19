import type { DocumentSharingOperations, DocumentSharingPorts } from '../types'
import { createAccessOperations } from './accessOperations'
import { createAccessRequestOperations } from './accessRequestOperations'
import { createInviteOperations } from './inviteOperations'
import { createOwnershipTransferOperations } from './ownershipTransferOperations'
import { createSharingContext } from './sharingContext'

export const createDocumentSharingOperations = (
  ports: DocumentSharingPorts
): DocumentSharingOperations => {
  const ctx = createSharingContext(ports)
  return {
    ...createAccessOperations(ctx),
    ...createInviteOperations(ctx),
    ...createAccessRequestOperations(ctx),
    ...createOwnershipTransferOperations(ctx)
  }
}
