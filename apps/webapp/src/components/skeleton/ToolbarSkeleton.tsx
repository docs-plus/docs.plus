import { SKELETON_FOLD } from '@components/TipTap/toolbar/desktop/toolbarStages'
import ToolbarDivider from '@components/TipTap/toolbar/ToolbarDivider'
import { twMerge } from '@utils/twMerge'

const ButtonBone = ({ className }: { className?: string }) => (
  <div className={twMerge('skeleton rounded-field size-8 shrink-0', className)} />
)
const SelectBone = ({ className }: { className?: string }) => (
  <div className={twMerge('skeleton rounded-field h-8 w-12 shrink-0', className)} />
)

// Mirrors EditorToolbar control for control and fold for fold, so the swap moves no pixel.
// Container queries fold the bones, so the server render does not shift.
const ToolbarSkeleton = ({
  isSignedIn,
  hasQr,
  showMenus = false,
  showModeSwitch = true
}: {
  isSignedIn: boolean
  hasQr: boolean
  showMenus?: boolean
  showModeSwitch?: boolean
}) => {
  const { 1: fold1, 2: fold2, 3: fold3, 4: fold4 } = SKELETON_FOLD

  return (
    <div className="@container/toolbar">
      <div className="tiptap__toolbar border-base-300 bg-base-100 flex min-w-0 flex-row items-center justify-between gap-0.5 border-b px-3 py-1.5 sm:justify-start">
        {/* Menus (Command jump) */}
        {showMenus && (
          <div
            className={twMerge('skeleton rounded-field mr-1 h-8 w-[82px] shrink-0', fold2.menus)}
          />
        )}
        {/* Undo, Redo */}
        <ButtonBone className={fold4.hidden} />
        <ButtonBone className={fold4.hidden} />
        <ToolbarDivider className={fold4.hidden} />
        {/* Block style */}
        <div className={twMerge('skeleton rounded-field h-8 w-40 shrink-0', fold3.blockStyle)} />
        <ToolbarDivider />
        {/* Bold, Italic, Underline, Strike, Highlight */}
        <ButtonBone className={fold4.hidden} />
        <ButtonBone className={fold4.hidden} />
        <ButtonBone className={fold4.hidden} />
        <ButtonBone className={fold2.hidden} />
        <ButtonBone className={fold2.hidden} />
        <ToolbarDivider className={fold4.hidden} />
        {/* Link, Comment, Insert */}
        <ButtonBone />
        <ButtonBone />
        <ButtonBone className={twMerge('w-[92px]', fold3.hidden)} />
        <ToolbarDivider />
        {/* Lists, Blockquote, Code */}
        <SelectBone className={fold2.hidden} />
        <ButtonBone className={fold1.hidden} />
        <SelectBone className={fold1.hidden} />
        <ToolbarDivider className={fold1.hidden} />
        {/* Clear formatting */}
        <ButtonBone className={fold1.hidden} />
        {/* More */}
        <ButtonBone className={fold1.shown} />

        <div className="!ml-auto flex items-center gap-0.5">
          {showModeSwitch && (
            <>
              {/* Mode switcher (icon + chevron) */}
              <SelectBone />
              <ToolbarDivider />
            </>
          )}
          {/* QR, Discord */}
          {hasQr && <ButtonBone />}
          <ButtonBone />
          <ToolbarDivider />
          {/* Documents, Bookmarks */}
          {isSignedIn && (
            <>
              <ButtonBone />
              <ButtonBone />
            </>
          )}
          {/* Filter */}
          <ButtonBone />
        </div>
      </div>
    </div>
  )
}

export default ToolbarSkeleton
