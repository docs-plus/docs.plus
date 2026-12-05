# Panel feed seams

Toolbar panels (bookmarks, notifications) share the panel shell but split persistent state by domain.

## UI stack (shared)

`PanelSurfaceShell` → `TabbedPanelBody` → `PanelFeedItem` row shell. Popover header via `PanelPopoverHeader`; dismiss via `useDismissPanel`.

## Feed modules (per panel)

| Panel         | Feed hook                                     | State home                                  | Initial load policy                                                    |
| ------------- | --------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------- |
| Bookmarks     | `bookmarkPanel/feed/useBookmarkPanelFeed`     | `useChatStore` bookmark slice               | Stats RPC + first page per tab in parallel                             |
| Notifications | `services/notifications/useNotificationInbox` | TanStack Query via `services/notifications` | Summary + scoped infinite query (`This doc \| All docs`) per tab visit |

Tab→RPC mapping for bookmarks lives in `bookmarkPanel/utils/bookmarkTabQuery.ts` (consumed only by the feed module).

## Row exit animation

`hooks/useFeedItemExit` owns timer + reduced-motion exit. Panel action hooks supply domain `onStart` / `onComplete`:

- Bookmarks: `useBookmarkPanelActions` → `commitBookmark*` store intents
- Notifications: `useNotificationInbox` mutations (`services/notifications.ts`) → optimistic badge/feed patch + expiry dedupe, then remove from list

## Bookmark mutations (intent-shaped store)

`useChatStore` bookmark slice exposes `commitBookmarkRemoved`, `commitBookmarkMarkedRead`, `commitBookmarkArchived`, `commitBookmarkRestored` — each updates in-memory lists and tab badge counts (±1 vs server stats, not loaded list length).

## Notification state & read dedupe

`services/notifications.ts` (backed by `services/notifications/kinds.ts`, `services/notifications/keys.ts`, `services/notifications/cache.ts`, `services/notifications/realtime.ts`, `services/notifications/titleCache.ts`, and `utils/crossTabSync.ts`) owns notification queries, optimistic read/unread/mark-all mutations, ephemeral read-dedupe tracking across Realtime and polling events, and `BULK_READ` reconciliation. The legacy Zustand notification slice, `readDedupe.ts`, and `useNotificationCount.ts` are removed.

## Do not unify

Bookmark and notification stores stay separate (chat-adjacent vs workspace-wide). Do not add a generic panel registry unless a third tabbed feed panel ships.
