import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'

import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import {
  type AdminPadAccessField,
  type AdminPadAccessTarget,
  projectAdminFlagDialog
} from '@/lib/adminDocumentAccess'
import { afterDocumentFlagChanged, afterDocumentPurged } from '@/services/adminCache'
import { deleteDocument, getDocumentDeletionImpact, updateDocumentFlags } from '@/services/api'
import { formatBytes, formatDate } from '@/utils/format'

interface DocumentFlagDialogProps {
  target: { doc: AdminPadAccessTarget; field: AdminPadAccessField } | null
  onClose: () => void
  onSuccess?: () => void
}

export function DocumentFlagDialog({ target, onClose, onSuccess }: DocumentFlagDialogProps) {
  const queryClient = useQueryClient()

  const mutation = useMutation({
    mutationFn: ({
      doc,
      field,
      reason
    }: {
      doc: AdminPadAccessTarget
      field: AdminPadAccessField
      reason?: string
    }) => updateDocumentFlags(doc.id, { [field]: !doc[field], reason }),
    onSuccess: (_res, vars) => {
      toast.success('Pad access updated.')
      afterDocumentFlagChanged(queryClient, vars.doc.slug)
      onSuccess?.()
      onClose()
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const dialog = target ? projectAdminFlagDialog(target.doc, target.field) : null

  return (
    <ConfirmDialog
      isOpen={Boolean(target)}
      onClose={onClose}
      onConfirm={(reason) => {
        if (target) mutation.mutate({ doc: target.doc, field: target.field, reason })
      }}
      title={dialog?.title ?? ''}
      description={dialog?.description}
      confirmLabel={dialog?.title ?? ''}
      confirmTone="warning"
      showReasonInput
      isPending={mutation.isPending}
    />
  )
}

interface DocumentPurgeDialogProps {
  target: Pick<AdminPadAccessTarget, 'id' | 'slug' | 'title'> | null
  onClose: () => void
  onPurged?: () => void
}

export function DocumentPurgeDialog({ target, onClose, onPurged }: DocumentPurgeDialogProps) {
  const queryClient = useQueryClient()

  const impactQuery = useQuery({
    queryKey: ['admin', 'documents', 'impact', target?.id],
    queryFn: () => getDocumentDeletionImpact(target!.id),
    enabled: Boolean(target?.id)
  })

  const mutation = useMutation({
    mutationFn: ({
      doc,
      reason
    }: {
      doc: Pick<AdminPadAccessTarget, 'id' | 'slug' | 'title'>
      reason?: string
    }) => deleteDocument(doc.id, doc.slug, reason),
    onSuccess: (res, vars) => {
      toast.success(`Purged ${res.deleted.slug}.`)
      onPurged?.()
      onClose()
      afterDocumentPurged(queryClient, vars.doc.slug)
    },
    onError: (err: Error) => toast.error(err.message)
  })

  return (
    <ConfirmDialog
      isOpen={Boolean(target)}
      onClose={onClose}
      onConfirm={(reason) => {
        if (target) mutation.mutate({ doc: target, reason })
      }}
      title="Purge pad permanently"
      description={
        target
          ? `Permanently deletes "${target.title || target.slug}" and its chat workspace across both databases.`
          : undefined
      }
      impact={
        impactQuery.isLoading ? (
          <div className="skeleton h-14 w-full" />
        ) : impactQuery.data ? (
          <ul className="space-y-1 text-xs tabular-nums">
            <li>
              Versions: <strong>{impactQuery.data.document.versionCount.toLocaleString()}</strong> (
              {formatBytes(impactQuery.data.document.totalVersionBytes)})
            </li>
            <li>Created: {formatDate(impactQuery.data.document.createdAt)}</li>
            {impactQuery.data.workspace ? (
              <li>
                Chat: <strong>{impactQuery.data.workspace.channelCount}</strong> channels,{' '}
                <strong>{impactQuery.data.workspace.messageCount.toLocaleString()}</strong>{' '}
                messages, <strong>{formatBytes(impactQuery.data.workspace.mediaBytes)}</strong>{' '}
                media
              </li>
            ) : (
              <li>Chat workspace: none</li>
            )}
          </ul>
        ) : null
      }
      confirmLabel="Purge pad"
      confirmTone="error"
      requireTypedText={target?.slug}
      showReasonInput
      isPending={mutation.isPending}
    />
  )
}
