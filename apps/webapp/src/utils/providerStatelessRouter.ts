import type { HocuspocusProvider } from '@hocuspocus/provider'

export interface ProviderStatelessPort {
  sendStateless(payload: string): void
  onMessage(handler: (data: Record<string, unknown>) => void): () => void
  onLifecycle(handlers: {
    onConnect?: () => void
    onDisconnect?: () => void
    onDestroy?: () => void
  }): () => void
}

type StatelessMessageHandler = (data: Record<string, unknown>) => void

type StatelessRouter = {
  /** True when `useYdocAndProvider`'s `onStateless` calls `dispatchProviderStateless` directly. */
  hookedByOwner: boolean
  fallbackBound: boolean
  messageListeners: Set<StatelessMessageHandler>
  onFallbackStateless: ((event: { payload: string }) => void) | null
}

const routers = new WeakMap<HocuspocusProvider, StatelessRouter>()

export function parseStatelessObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function getOrCreateRouter(provider: HocuspocusProvider): StatelessRouter {
  let router = routers.get(provider)
  if (!router) {
    router = {
      hookedByOwner: false,
      fallbackBound: false,
      messageListeners: new Set(),
      onFallbackStateless: null
    }
    routers.set(provider, router)
  }
  return router
}

function emitParsed(router: StatelessRouter, data: Record<string, unknown>): void {
  for (const listener of Array.from(router.messageListeners)) {
    listener(data)
  }
}

/**
 * Marks a `HocuspocusProvider` whose `onStateless` callback feeds frames through
 * `dispatchProviderStateless`, so downstream `ProviderStatelessPort` adapters never
 * attach a duplicate `provider.on('stateless')` or run a second `JSON.parse()`.
 */
export function registerProviderStatelessRouter(provider: HocuspocusProvider): void {
  const router = getOrCreateRouter(provider)
  router.hookedByOwner = true
  if (router.fallbackBound && router.onFallbackStateless) {
    provider.off('stateless', router.onFallbackStateless)
    router.fallbackBound = false
    router.onFallbackStateless = null
  }
}

/**
 * Parses an incoming Hocuspocus stateless payload ONCE, fans the parsed object out to
 * every `ProviderStatelessPort` subscriber on `provider`, and returns the parsed object
 * to the caller (`useYdocAndProvider`) for core document/access handling.
 */
export function dispatchProviderStateless(
  provider: HocuspocusProvider,
  rawPayload: string
): Record<string, unknown> | null {
  const data = parseStatelessObject(rawPayload)
  if (!data) return null
  const router = routers.get(provider)
  if (router && router.messageListeners.size > 0) {
    emitParsed(router, data)
  }
  return data
}

/**
 * Adapts a live `HocuspocusProvider` to `ProviderStatelessPort` backed by the single-parse
 * `WeakMap` router. If the provider was not registered by `useYdocAndProvider`, attaches
 * one shared `provider.on('stateless')` listener on demand and detaches it at zero listeners.
 */
export function adaptHocuspocusProvider(provider: HocuspocusProvider): ProviderStatelessPort {
  return {
    sendStateless(payload: string) {
      provider.sendStateless(payload)
    },

    onMessage(handler: StatelessMessageHandler) {
      const router = getOrCreateRouter(provider)
      router.messageListeners.add(handler)

      if (!router.hookedByOwner && !router.fallbackBound) {
        const onStateless = ({ payload }: { payload: string }) => {
          const data = parseStatelessObject(payload)
          if (data) emitParsed(router, data)
        }
        router.onFallbackStateless = onStateless
        router.fallbackBound = true
        provider.on('stateless', onStateless)
      }

      let active = true
      return () => {
        if (!active) return
        active = false
        router.messageListeners.delete(handler)
        if (
          router.messageListeners.size === 0 &&
          router.fallbackBound &&
          router.onFallbackStateless
        ) {
          provider.off('stateless', router.onFallbackStateless)
          router.fallbackBound = false
          router.onFallbackStateless = null
        }
      }
    },

    onLifecycle(handlers) {
      const { onConnect, onDisconnect, onDestroy } = handlers
      if (onConnect) provider.on('connect', onConnect)
      if (onDisconnect) provider.on('disconnect', onDisconnect)
      if (onDestroy) provider.on('destroy', onDestroy)

      let active = true
      return () => {
        if (!active) return
        active = false
        if (onConnect) provider.off('connect', onConnect)
        if (onDisconnect) provider.off('disconnect', onDisconnect)
        if (onDestroy) provider.off('destroy', onDestroy)
      }
    }
  }
}
