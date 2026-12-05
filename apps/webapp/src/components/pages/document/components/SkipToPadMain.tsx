import { skipLinkClassName } from '@components/pages/home/SkipLink'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { useStore } from '@stores'
import { PAD_CHAT_REGION_ID, PAD_MAIN_ID } from '@utils/resolveDesktopPadGeometry'

export { PAD_CHAT_REGION_ID, PAD_MAIN_ID }

/**
 * A button, not a `#pad-main` link: Share copies `location.href`, and a hash would
 * leak into that link and add a Back entry. Retargets `#pad-chat-region` while Full Chat Mode
 * marks `.padPane` inert.
 */
const SkipToPadMain = () => {
  const isMobile = useStore((state) => state.settings.editor.isMobile)
  const isDesktopFullChat = useDesktopPadGeometry((g) => g.effectiveLayout === 'full')
  const isFullChat = !isMobile && isDesktopFullChat

  return (
    <button
      type="button"
      onClick={() =>
        document
          .getElementById(isFullChat ? PAD_CHAT_REGION_ID : PAD_MAIN_ID)
          ?.focus({ preventScroll: true })
      }
      className={skipLinkClassName}>
      {isFullChat ? 'Skip to chat' : 'Skip to main content'}
    </button>
  )
}

export default SkipToPadMain
