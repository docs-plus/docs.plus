export type PanelSurfaceVariant = 'popover' | 'sheet'

/**
 * Chat pane resting positions. Never "full" — the pane cannot cover the document,
 * which always keeps its floor so its last section stays reachable.
 */
export type ChatPaneMode = 'closed' | 'half' | 'expanded'

/** Persisted desktop chatroom dock side (`docsy:chat-dock`). Mobile never reads this. */
export type DesktopChatDockSide = 'bottom' | 'right'

/** Active desktop chatroom layout mode. `'full'` is session-only and never persisted. */
export type DesktopChatLayout = DesktopChatDockSide | 'full'
