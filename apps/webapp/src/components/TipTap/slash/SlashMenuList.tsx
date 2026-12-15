import { ContextMenuRow } from '@components/ui/ContextMenu'
import type { Editor } from '@tiptap/core'
import { twMerge } from '@utils/twMerge'
import { useEffect, useRef } from 'react'

import {
  isSlashPhone,
  isTopLevelParagraph,
  pickSlashIndex,
  selectSlashIndex,
  SLASH_LISTBOX_ID,
  slashOptionId,
  useSlashSession
} from './slashMenuCore'

/** One listbox for the desktop caret popover and the phone sheet. Focus stays in the editor. */
export default function SlashMenuList({
  editor,
  className
}: {
  editor: Editor
  className?: string
}) {
  const session = useSlashSession()
  const listRef = useRef<HTMLDivElement>(null)
  const activeItem = session?.items[session.selectedIndex]
  const activeId = activeItem ? slashOptionId(activeItem.id) : undefined
  const isEmpty = session !== null && session.items.length === 0
  const showHints = !isSlashPhone() && !editor.isDestroyed && isTopLevelParagraph(editor)

  // Written on the element directly: editorProps.attributes would drop Tiptap's role="textbox".
  useEffect(() => {
    if (editor.isDestroyed) return
    const dom = editor.view.dom
    if (activeId) dom.setAttribute('aria-activedescendant', activeId)
    else dom.removeAttribute('aria-activedescendant')
  }, [editor, activeId])

  useEffect(() => {
    if (!activeId) return
    listRef.current?.querySelector(`#${activeId}`)?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  return (
    <div
      data-testid={session ? 'slash-menu' : undefined}
      className={session ? twMerge('p-1.5', className) : undefined}>
      {session && (
        <div
          ref={listRef}
          id={SLASH_LISTBOX_ID}
          role="listbox"
          aria-label="Insert block"
          hidden={isEmpty}>
          {session.items.map((item, index) => {
            const Icon = item.icon
            const selected = index === session.selectedIndex
            return (
              <div
                key={item.id}
                id={slashOptionId(item.id)}
                role="option"
                aria-selected={selected}
                tabIndex={-1}
                data-testid="slash-menu-option"
                data-slash-item={item.id}
                onMouseEnter={() => selectSlashIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pickSlashIndex(index)}
                className="block w-full text-left">
                <ContextMenuRow
                  active={selected}
                  icon={<Icon size={16} aria-hidden />}
                  trailing={
                    showHints && item.hint ? (
                      <kbd aria-hidden="true" className="text-base-content/70 font-mono text-xs">
                        {item.hint}
                      </kbd>
                    ) : undefined
                  }
                  className="pointer-coarse:min-h-11">
                  <span data-testid="slash-menu-option-label" className="block truncate">
                    {item.label}
                  </span>
                </ContextMenuRow>
              </div>
            )
          })}
        </div>
      )}
      <div
        role="status"
        aria-live="polite"
        className={isEmpty ? 'text-base-content/60 px-2.5 py-2 text-sm' : undefined}>
        {isEmpty ? 'No matching blocks.' : ''}
      </div>
    </div>
  )
}
