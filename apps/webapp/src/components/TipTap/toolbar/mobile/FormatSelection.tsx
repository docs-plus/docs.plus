import { Icons } from '@icons'
import { Editor } from '@tiptap/core'
import { RefObject } from 'react'

import { isCodeBlockActive, MARK_BUTTONS, toggleCodeBlock } from '../formatCommands'
import ToolbarButton from '../ToolbarButton'

/** Every format control is 44px to meet the mobile touch target. */
const FORMAT_BTN = 'min-h-11 min-w-11 touch-manipulation'
const FORMAT_ROW = 'border-base-300 flex items-center justify-between border-b px-4 py-1.5'
/** Icon plus name. Below 390px the icon goes above the name, or four names do not fit. */
const NAMED_BTN =
  'text-meta h-11 min-h-11 min-w-11 touch-manipulation gap-1.5 px-1 font-medium [--btn-rest-fg:var(--color-base-content)] max-[389px]:flex-col max-[389px]:gap-0'

const FormatSelection = ({
  isVisible,
  editor,
  id,
  rootRef
}: {
  isVisible: boolean
  editor: Editor
  /** Required: the format toggle points `aria-controls` at this id. */
  id: string
  /** Parent reads this node's height on demand for the caret-scroll math. */
  rootRef: RefObject<HTMLDivElement | null>
}) => {
  const canOutdent = editor.can().outdentListItems()
  const canIndent = editor.can().indentListItems()
  // Hidden, not removed, so the other buttons do not move under a finger.
  const listKeysHidden = !canOutdent && !canIndent
  const listKeyClass = listKeysHidden ? `${FORMAT_BTN} invisible` : FORMAT_BTN
  const isCodeBlock = isCodeBlockActive(editor)

  return (
    <div
      ref={rootRef}
      id={id}
      inert={!isVisible ? true : undefined}
      className={`tiptap-toolbar-mobile__format-selection bg-base-100 rounded-t-box absolute top-0 left-0 z-0 w-full -translate-y-full motion-safe:transition-opacity motion-safe:duration-200 motion-safe:ease-out ${
        isVisible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
      }`}>
      <div className={FORMAT_ROW}>
        {MARK_BUTTONS.map(({ type, label, icon: Icon, run }) => (
          <ToolbarButton
            key={type}
            onPress={() => run(editor)}
            editor={editor}
            type={type}
            aria-label={label}
            aria-pressed={editor.isActive(type)}
            className={FORMAT_BTN}>
            <Icon size={20} className="stroke-[1.75]" />
          </ToolbarButton>
        ))}
      </div>
      <div className={FORMAT_ROW}>
        <ToolbarButton
          onPress={() => editor.chain().focus().toggleBulletList().run()}
          editor={editor}
          type="bulletList"
          aria-label="Bullet list"
          aria-pressed={editor.isActive('bulletList')}
          className={FORMAT_BTN}>
          <Icons.bulletList size={20} className="stroke-[1.75]" />
        </ToolbarButton>
        <ToolbarButton
          onPress={() => editor.chain().focus().toggleOrderedList().run()}
          editor={editor}
          type="orderedList"
          aria-label="Numbered list"
          aria-pressed={editor.isActive('orderedList')}
          className={FORMAT_BTN}>
          <Icons.orderedList size={20} className="stroke-[1.75]" />
        </ToolbarButton>
        <ToolbarButton
          onPress={() => editor.chain().focus().toggleTaskList().run()}
          editor={editor}
          type="taskList"
          aria-label="Task list"
          aria-pressed={editor.isActive('taskList')}
          className={FORMAT_BTN}>
          <Icons.taskList size={20} className="stroke-[1.75]" />
        </ToolbarButton>
        <ToolbarButton
          onPress={() => editor.chain().focus().outdentListItems().run()}
          disabled={!canOutdent}
          aria-label="Outdent"
          aria-hidden={listKeysHidden || undefined}
          className={listKeyClass}>
          <Icons.outdent size={20} className="stroke-[1.75]" />
        </ToolbarButton>
        <ToolbarButton
          onPress={() => editor.chain().focus().indentListItems().run()}
          disabled={!canIndent}
          aria-label="Indent"
          aria-hidden={listKeysHidden || undefined}
          className={listKeyClass}>
          <Icons.indent size={20} className="stroke-[1.75]" />
        </ToolbarButton>
      </div>
      <div className={FORMAT_ROW}>
        <ToolbarButton
          shape={null}
          onPress={() => editor.chain().focus().toggleBlockquote().run()}
          editor={editor}
          type="blockquote"
          aria-pressed={editor.isActive('blockquote')}
          className={NAMED_BTN}>
          <Icons.blockquote size={20} className="stroke-[1.75]" />
          Quote
        </ToolbarButton>
        <ToolbarButton
          shape={null}
          onPress={() => editor.chain().focus().toggleInlineCode().run()}
          editor={editor}
          type="inlineCode"
          aria-pressed={editor.isActive('inlineCode')}
          className={NAMED_BTN}>
          <Icons.code size={20} className="stroke-[1.75]" />
          Inline code
        </ToolbarButton>
        <ToolbarButton
          shape={null}
          onPress={() => toggleCodeBlock(editor)}
          isActive={isCodeBlock}
          aria-pressed={isCodeBlock}
          className={NAMED_BTN}>
          <Icons.codeBlock size={20} className="stroke-[1.75]" />
          Code block
        </ToolbarButton>
        <ToolbarButton
          shape={null}
          onPress={() => editor.chain().focus().clearFormatting().run()}
          disabled={!editor.can().clearFormatting()}
          aria-label="Clear formatting"
          className={NAMED_BTN}>
          <Icons.clearFormatting size={20} className="stroke-[1.75]" />
          Clear
        </ToolbarButton>
      </div>
    </div>
  )
}

export default FormatSelection
