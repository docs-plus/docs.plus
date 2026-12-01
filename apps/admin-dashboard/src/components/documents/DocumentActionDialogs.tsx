import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'

import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { deleteDocument, getDocumentDeletionImpact, updateDocumentFlags } from '@/services/api'
import { formatBytes, formatDate } from '@/utils/format'

export interface DocumentActionTarget {
  id: number
  slug: string
  title: string | null
  isPrivate: boolean
  readOnly: boolean
}

interface DocumentFlagDialogProps {
  target: { doc: DocumentActionTarget; field: 'isPrivate' | 'readOnly' } | null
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
      doc: DocumentActionTarget
      field: 'isPrivate' | 'readOnly'
      reason?: string
    }) => updateDocumentFlags(doc.id, { [field]: !doc[field], reason }),
    onSuccess: (_res, vars) => {
      toast.success('Pad access updated.')
      void queryClient.invalidateQueries({ queryKey: ['admin', 'documents'] })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'document', vars.doc.slug] })
      onSuccess?.()
      onClose()
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const label = target?.doc.title || target?.doc.slug
  const isPrivateToggle = target?.field === 'isPrivate'
  const title = isPrivateToggle
    ? target?.doc.isPrivate
      ? 'Make pad public'
      : 'Set pad to invite only'
    : target?.doc.readOnly
      ? 'Allow editing on pad'
      : 'Set pad to read-only'

  const description =
    isPrivateToggle && !target?.doc.isPrivate
      ? `Only invited members and the owner can open "${label}". Read-only will also be cleared.`
      : `Updates access on "${label}" without changing updatedAt.`

  return (
    <ConfirmDialog
      isOpen={Boolean(target)}
      onClose={onClose}
      onConfirm={(reason) => {
        if (target) mutation.mutate({ doc: target.doc, field: target.field, reason })
      }}
      title={title}
      description={description}
      confirmLabel={title}
      confirmTone="warning"
      showReasonInput
      isPending={mutation.isPending}
    />
  )
}

interface DocumentPurgeDialogProps {
  target: Pick<DocumentActionTarget, 'id' | 'slug' | 'title'> | null
  onClose: () => void
  onPurged?: () => void
}

export function DocumentPurgeDialog({ target, onClose, onPurged }: DocumentPurgeDialogProps) {
  const queryClient = useQueryClient()

  const impactQuery = useQuery({
    queryKey: ['admin', 'document', 'impact', target?.id],
    queryFn: () => getDocumentDeletionImpact(target!.id),
    enabled: Boolean(target?.id)
  })

  const mutation = useMutation({
    mutationFn: ({
      doc,
      reason
    }: {
      doc: Pick<DocumentActionTarget, 'id' | 'slug' | 'title'>
      reason?: string
    }) => deleteDocument(doc.id, doc.slug, reason),
    onSuccess: (res) => {
      toast.success(`Purged ${res.deleted.slug}.`)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'documents'] })
      onPurged?.()
      onClose()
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
