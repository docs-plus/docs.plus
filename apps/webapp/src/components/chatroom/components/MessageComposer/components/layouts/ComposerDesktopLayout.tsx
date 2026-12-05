import MsgComposer from '../../MessageComposer'
import { ComposerBar } from './ComposerBar'

export const ComposerDesktopLayout = () => (
  <MsgComposer className="chat_editor_container m-auto flex w-[98%] flex-col group-data-[chat-layout=full]/chat:w-full group-data-[chat-layout=full]/chat:max-w-[52rem] group-data-[chat-layout=full]/chat:px-3">
    <ComposerBar variant="desktop" />
  </MsgComposer>
)
