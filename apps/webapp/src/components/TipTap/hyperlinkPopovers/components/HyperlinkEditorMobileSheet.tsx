import { Icons } from '@components/icons/registry'
import { SheetActionFooter } from '@components/SheetActionFooter'
import { SheetLayout } from '@components/SheetLayout'
import { ContextMenuRowButton } from '@components/ui/ContextMenuRowButton'
import type { ReactNode } from 'react'

import type { HyperlinkEditorForm } from '../types'
import { HyperlinkEditorFields } from './HyperlinkEditorFields'

type Props = {
  form: HyperlinkEditorForm
  onBack?: () => void
  onClose?: () => void
  onSubmit: (event: React.FormEvent) => void
}

export function HyperlinkEditorMobileSheet({ form, onBack, onClose, onSubmit }: Props): ReactNode {
  const { remove } = form

  return (
    <form noValidate onSubmit={onSubmit} className="contents">
      <SheetLayout
        title="Link"
        onClose={onClose}
        body="stack"
        footer={
          <SheetActionFooter
            onBack={onBack}
            backTestId="hyperlink-editor-back"
            submitTestId="hyperlink-editor-submit"
          />
        }>
        <HyperlinkEditorFields form={form} />
        {remove && (
          <div className="-mx-2">
            <ContextMenuRowButton
              variant="danger"
              icon={<Icons.unlink size={16} aria-hidden />}
              rowClassName="min-h-12"
              data-testid="hyperlink-editor-remove"
              onClick={remove}>
              Remove link
            </ContextMenuRowButton>
          </div>
        )}
      </SheetLayout>
    </form>
  )
}
