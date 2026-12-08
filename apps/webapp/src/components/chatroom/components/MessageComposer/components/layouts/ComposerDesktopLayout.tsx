import MsgComposer from '../../MessageComposer'
import { ComposerBar } from './ComposerBar'

export const ComposerDesktopLayout = () => (
  <MsgComposer className="chat_editor_container m-auto flex w-[98%] flex-col group-data-[chat-layout=full]/chat:mx-0 group-data-[chat-layout=full]/chat:w-full group-data-[chat-layout=full]/chat:px-6">
    <ComposerBar variant="desktop" />
  </MsgComposer>
)
