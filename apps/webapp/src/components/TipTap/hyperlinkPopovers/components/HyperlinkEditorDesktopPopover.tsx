import { Icons } from '@components/icons/registry'
import type { ReactNode } from 'react'

import type { HyperlinkEditorForm } from '../types'
import {
  HyperlinkEditorError,
  HyperlinkEditorSuggestionList,
  HyperlinkEditorTextField,
  HyperlinkEditorUrlField
} from './HyperlinkEditorFields'

type Props = {
  form: HyperlinkEditorForm
  onBack?: () => void
  onSubmit: (event: React.FormEvent) => void
}

export function HyperlinkEditorDesktopPopover({ form, onBack, onSubmit }: Props): ReactNode {
  const { isCreate, href, remove } = form

  return (
    <form
      noValidate
      onSubmit={onSubmit}
      className="hyperlink-link-popover-shell flex w-[26rem] max-w-[calc(100vw-2rem)] flex-col gap-2 p-2">
      {isCreate ? (
        <HyperlinkEditorTextField form={form} />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)_5rem] items-start gap-2">
          <HyperlinkEditorTextField form={form} />
          {onBack ? (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back"
              data-testid="hyperlink-editor-back"
              className="btn btn-ghost min-h-10 w-20 shrink-0 justify-center self-start">
              <Icons.back size={18} aria-hidden />
            </button>
          ) : (
            <span className="w-20 shrink-0" aria-hidden />
          )}
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)_5rem] items-start gap-2">
        <HyperlinkEditorUrlField form={form} />
        <button
          type="submit"
          disabled={!href.trim()}
          data-testid="hyperlink-editor-submit"
          className="btn btn-ghost min-h-10 w-20 shrink-0 justify-center self-start">
          Apply
        </button>
      </div>
      <HyperlinkEditorError form={form} />
      <HyperlinkEditorSuggestionList form={form} />
      <div className="border-base-300/60 text-base-content/60 -mx-2 -mb-2 flex min-h-8 items-center justify-between gap-3 border-t px-4 py-1 text-xs">
        {remove ? (
          <button
            type="button"
            onClick={remove}
            data-testid="hyperlink-editor-remove"
            className="text-error hover:bg-base-200 rounded-field -ml-1.5 flex cursor-pointer items-center gap-1.5 px-1.5 py-1 font-semibold">
            <Icons.unlink size={14} aria-hidden />
            Remove link
          </button>
        ) : (
          <span>↑↓ Move</span>
        )}
        <span>↵ Apply · Esc Close</span>
      </div>
    </form>
  )
}
