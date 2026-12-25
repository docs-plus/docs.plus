import { Icons } from '@components/icons/registry'
import { FieldHelp, fieldLabelClassName as uiFieldLabelClassName } from '@components/ui/FieldHelp'
import TextInput from '@components/ui/TextInput'
import type { ReactNode } from 'react'

import type { HyperlinkEditorForm, LinkApplyError } from '../types'
import { NOT_A_LINK_TEXT } from '../utils/urlFieldInput'
import { HyperlinkSuggestions } from './HyperlinkSuggestions'
import { HyperlinkUrlTextarea } from './HyperlinkUrlTextarea'

type FieldProps = { form: HyperlinkEditorForm }

const APPLY_ERROR_TEXT: Record<LinkApplyError, string> = {
  'not-a-link': NOT_A_LINK_TEXT,
  refused: 'Could not apply the link here.',
  'remove-refused': 'Could not remove the link here.'
}

// The desktop popover is a compact anchored toolbar, so its labels are visually hidden.
const fieldLabelClassName = (isDesktop: boolean) => (isDesktop ? 'sr-only' : uiFieldLabelClassName)

export function HyperlinkEditorTextField({ form }: FieldProps): ReactNode {
  const { isDesktop, text, textInputId, setText } = form

  return (
    <TextInput
      id={textInputId}
      label="Link text"
      labelPosition="above"
      labelClassName={fieldLabelClassName(isDesktop)}
      placeholder={isDesktop ? 'Link text' : undefined}
      value={text}
      startIcon={Icons.textFormat}
      iconSize={18}
      data-testid="hyperlink-editor-text"
      onChange={(event) => setText(event.target.value)}
    />
  )
}

export function HyperlinkEditorUrlField({ form }: FieldProps): ReactNode {
  const {
    href,
    isDesktop,
    error,
    errorId,
    inputRef,
    listboxId,
    activeRowId,
    commitHref,
    handleKeyDown
  } = form
  // A refused apply is not the address's fault, so the field stays valid.
  const invalid = error === 'not-a-link'

  return (
    <label className="flex w-full min-w-0 flex-col gap-1.5">
      <span className={fieldLabelClassName(isDesktop)}>URL</span>
      <div
        className={`input h-auto w-full min-w-0 items-start gap-2 py-1.5 ${invalid ? 'input-error' : ''}`}>
        <span className="mt-0.5 flex size-[18px] shrink-0 items-center justify-center opacity-60">
          <Icons.link size={18} aria-hidden />
        </span>
        <HyperlinkUrlTextarea
          inputRef={inputRef}
          value={href}
          onCommit={commitHref}
          testId="hyperlink-editor-url"
          placeholder="Paste a link or search"
          className="max-h-24 grow overflow-y-auto outline-none"
          onKeyDown={handleKeyDown}
          aria-invalid={invalid || undefined}
          aria-describedby={error ? errorId : undefined}
          combobox={{ expanded: true, controls: listboxId, activedescendant: activeRowId }}
        />
      </div>
    </label>
  )
}

export function HyperlinkEditorError({ form }: FieldProps): ReactNode {
  if (!form.error) return null
  return (
    <FieldHelp id={form.errorId} role="alert" data-testid="hyperlink-editor-error" error>
      {APPLY_ERROR_TEXT[form.error]}
    </FieldHelp>
  )
}

export function HyperlinkEditorSuggestionList({ form }: FieldProps): ReactNode {
  return (
    <HyperlinkSuggestions
      variant={form.variant}
      groups={form.groups}
      highlightIndex={form.highlightIndex}
      isBookmarksLoading={form.isBookmarksLoading}
      isDocumentsLoading={form.isDocumentsLoading}
      isBookmarksError={form.isBookmarksError}
      isDocumentsError={form.isDocumentsError}
      onRetryBookmarks={form.retryBookmarks}
      onRetryDocuments={form.retryDocuments}
      onPick={form.applyRow}
      onRowHover={form.setHighlight}
      rowIdPrefix={form.rowIdPrefix}
    />
  )
}

export function HyperlinkEditorFields({ form }: FieldProps): ReactNode {
  return (
    <>
      <HyperlinkEditorTextField form={form} />
      <HyperlinkEditorUrlField form={form} />
      <HyperlinkEditorError form={form} />
      <HyperlinkEditorSuggestionList form={form} />
    </>
  )
}
