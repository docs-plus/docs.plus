import MsgComposer from '../../MessageComposer'
import { ComposerBar } from './ComposerBar'

export const ComposerDesktopLayout = () => (
  <MsgComposer className="chat_editor_container flex w-full flex-col">
    <ComposerBar variant="desktop" />
  </MsgComposer>
)
