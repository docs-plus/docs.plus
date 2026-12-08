import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import { QuickReactionMenu } from '@components/chatroom/components/MessageCard/components/MessageLongPressMenu/components/QuickReactionMenu'
import { isMessageActionable } from '@components/chatroom/utils/messageActions'
import { addMessageReaction } from '@components/chatroom/utils/messageReactionWrite'
import { modalBackdropClassName } from '@components/ui/Dialog'
import { useAuthStore, useChatStore, useStore } from '@stores'
import { TMsgRow } from '@types'
import { selectCallerUserId, selectCanComment } from '@utils/documentAccessPolicy'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'

import {
  useLongPressInteraction,
  useMenuPositioning,
  useMenuVisibility,
  useMessageHighlighting
} from '../../hooks'
import { ContextActionsMenu } from './components/ContextActionsMenu'
import { HighlightedMessageCard } from './components/HighlightedMessageCard'

const MessageLongPressMenuContext = createContext<{ hideMenu: () => void } | null>(null)

export const useMessageLongPressMenu = () => {
  const context = useContext(MessageLongPressMenuContext)
  if (!context) {
    throw new Error('useMessageLongPressMenu must be used within MessageLongPressMenuProvider')
  }
  return context
}

type Props = {
  children: React.ReactNode
  message: TMsgRow
}

export const MessageLongPressMenu = ({ children, message }: Props) => {
  const chatroomCtx = useOptionalChatroomContext()
  const profile = useAuthStore((state) => state.profile)
  const callerUserId = useAuthStore(selectCallerUserId)
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))
  const channelId = chatroomCtx?.channelId ?? message.channel_id
  const channelSettings = useChatStore((state) =>
    channelId ? (state.workspaceSettings.channels.get(channelId) ?? null) : null
  )
  const isSignedIn = Boolean(profile)
  const isChannelMember = channelSettings
    ? Boolean(channelSettings.isUserChannelMember)
    : isSignedIn
  const actionable = isMessageActionable(message)
  const canReact = actionable && isSignedIn && isChannelMember && canComment
  const { isLongPressMenuVisible, isMenuEnterAnimationActive, menuOverlayRef, showMenu, hideMenu } =
    useMenuVisibility()

  const {
    isMessagePressed,
    isLongPressCompleted,
    longPressBindings,
    setOnActivation,
    setLongPressCompleted,
    messageCardElement
  } = useLongPressInteraction()

  const {
    highlightedMessageElement,
    originalMessageBounds,
    createHighlightedMessage,
    clearHighlighting
  } = useMessageHighlighting(isMessagePressed, messageCardElement)

  const {
    quickReactionMenuPosition,
    contextMenuPosition,
    quickReactionMenuRef,
    contextActionsMenuRef,
    setInitialPositions,
    setFallbackPositions,
    adjustedMessageBounds
  } = useMenuPositioning(isLongPressMenuVisible, originalMessageBounds)

  // The menu takes focus on open, so close hands it back to where it was.
  const returnFocusRef = useRef<HTMLElement | null>(null)

  const handleLongPressActivation = useCallback(
    (event: any) => {
      if (!actionable) return
      const active = document.activeElement
      returnFocusRef.current =
        active instanceof HTMLElement && active !== document.body ? active : null

      const result = createHighlightedMessage(event)

      if (result) {
        const { rect, cardEl } = result
        setInitialPositions(rect)

        const chatBubble = cardEl?.querySelector('.chat-bubble') as HTMLElement
        if (cardEl && chatBubble) {
          chatBubble.style.transform = 'scale(1)'
        }
      } else {
        clearHighlighting()
        const targetRect = event.target.getBoundingClientRect()
        setFallbackPositions(targetRect)
      }

      showMenu()
    },
    [
      actionable,
      createHighlightedMessage,
      setInitialPositions,
      clearHighlighting,
      setFallbackPositions,
      showMenu
    ]
  )

  setOnActivation(handleLongPressActivation)

  const closeLongPressMenu = useCallback(() => {
    // A row that moved focus (a dialog, the composer) keeps it.
    const active = document.activeElement
    if (!active || active === document.body || menuOverlayRef.current?.contains(active)) {
      returnFocusRef.current?.focus({ preventScroll: true })
    }
    returnFocusRef.current = null
    hideMenu()
    clearHighlighting()
    setLongPressCompleted(false)
  }, [hideMenu, clearHighlighting, setLongPressCompleted, menuOverlayRef])

  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null)

  useEffect(() => {
    const element = document.createElement('div')
    element.setAttribute('data-message-long-press-menu-portal', '')
    document.body.appendChild(element)
    setPortalContainer(element)

    return () => {
      document.body.removeChild(element)
    }
  }, [])

  const onEscapeKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    closeLongPressMenu()
  })

  // Capture phase, and stop it there, so the composer's Escape does not also clear reply mode.
  useEffect(() => {
    if (!isLongPressMenuVisible) return
    const onKeyDown = (event: KeyboardEvent) => onEscapeKey(event)
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [isLongPressMenuVisible])

  useEffect(() => {
    if (isMenuEnterAnimationActive) setLongPressCompleted(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMenuEnterAnimationActive])

  const handleEmojiReaction = (nativeEmoji: string) => {
    addMessageReaction(message, nativeEmoji)
  }

  return (
    <MessageLongPressMenuContext.Provider value={{ hideMenu: closeLongPressMenu }}>
      <>
        <div
          {...longPressBindings()}
          className="pointer-events-auto select-none"
          style={{
            WebkitTouchCallout: 'none',
            WebkitTapHighlightColor: 'transparent',
            MozUserSelect: 'none',
            msUserSelect: 'none',
            touchAction: 'manipulation'
          }}>
          {children}
        </div>

        {portalContainer &&
          isLongPressMenuVisible &&
          createPortal(
            <div
              ref={menuOverlayRef}
              className={`fixed inset-0 z-50 overflow-auto transition-opacity duration-200 ease-out ${modalBackdropClassName}`}
              style={{
                opacity: isMenuEnterAnimationActive ? 1 : 0
              }}
              onClick={closeLongPressMenu}>
              <HighlightedMessageCard
                messageElement={highlightedMessageElement}
                messageBounds={adjustedMessageBounds || originalMessageBounds}
                isVisible={isMenuEnterAnimationActive}
              />
              {canReact && (
                <QuickReactionMenu
                  ref={quickReactionMenuRef}
                  position={quickReactionMenuPosition}
                  isVisible={isMenuEnterAnimationActive}
                  isInteractive={isLongPressCompleted}
                  onReactionSelect={handleEmojiReaction}
                  message={message}
                />
              )}
              <ContextActionsMenu
                ref={contextActionsMenuRef}
                position={contextMenuPosition}
                isVisible={isMenuEnterAnimationActive}
                isInteractive={isLongPressCompleted}
                message={message}
              />
            </div>,
            portalContainer
          )}
      </>
    </MessageLongPressMenuContext.Provider>
  )
}
