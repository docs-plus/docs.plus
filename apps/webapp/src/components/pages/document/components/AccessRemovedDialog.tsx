import Button from '@components/ui/Button'
import {
  DialogActions,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalHeading,
  useModalRole
} from '@components/ui/Dialog'
import { waitForAccessRemovalCleanup } from '@utils/evictRemovedAccessDocument'
import { useState } from 'react'

const defaultNavigate = (to: string) => window.location.assign(to)

function AccessRemovedDialogBody({ navigate }: { navigate: (to: string) => void }) {
  useModalRole('alertdialog')
  const [leaving, setLeaving] = useState(false)

  const handleGoHome = async () => {
    if (leaving) return
    setLeaving(true)
    await waitForAccessRemovalCleanup()
    navigate('/')
  }

  return (
    <ModalBody>
      <div className="flex flex-col gap-1">
        <ModalHeading>Your access was removed</ModalHeading>
        <ModalDescription>Ask the document owner if you still need access.</ModalDescription>
      </div>
      <DialogActions>
        <Button variant="primary" loading={leaving} onClick={() => void handleGoHome()}>
          Go to my documents
        </Button>
      </DialogActions>
    </ModalBody>
  )
}

export function AccessRemovedDialog({
  open,
  navigate = defaultNavigate
}: {
  open: boolean
  navigate?: (to: string) => void
}) {
  return (
    <Modal open={open} onOpenChange={() => {}} dismissible={false}>
      <ModalContent size="sm">
        <AccessRemovedDialogBody navigate={navigate} />
      </ModalContent>
    </Modal>
  )
}
