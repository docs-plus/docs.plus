import type { QueryClient, QueryKey } from '@tanstack/react-query'

function invalidateAll(qc: QueryClient, keys: readonly QueryKey[]): void {
  for (const queryKey of keys) {
    void qc.invalidateQueries({ queryKey })
  }
}

export function afterDocumentFlagChanged(qc: QueryClient, slug: string): void {
  invalidateAll(qc, [
    ['admin', 'documents', 'list'],
    ['admin', 'documents', 'detail', slug],
    ['admin', 'documents', 'stale-list'],
    ['admin', 'users', 'detail']
  ])
}

export function afterDocumentPurged(qc: QueryClient, slug: string): void {
  qc.removeQueries({ queryKey: ['admin', 'documents', 'detail', slug] })
  invalidateAll(qc, [
    ['admin', 'documents', 'list'],
    ['admin', 'documents', 'stale-summary'],
    ['admin', 'documents', 'stale-list'],
    ['admin', 'documents', 'media-storage'],
    ['admin', 'users', 'directory'],
    ['admin', 'users', 'detail'],
    ['admin', 'overview']
  ])
}

export function afterStaleDocumentsPurged(qc: QueryClient, purgedSlugs?: readonly string[]): void {
  if (purgedSlugs && purgedSlugs.length > 0) {
    for (const slug of purgedSlugs) {
      qc.removeQueries({ queryKey: ['admin', 'documents', 'detail', slug] })
    }
  } else {
    void qc.invalidateQueries({ queryKey: ['admin', 'documents', 'detail'] })
  }

  invalidateAll(qc, [
    ['admin', 'documents', 'stale-summary'],
    ['admin', 'documents', 'stale-list'],
    ['admin', 'documents', 'list'],
    ['admin', 'documents', 'media-storage'],
    ['admin', 'users', 'directory'],
    ['admin', 'users', 'detail'],
    ['admin', 'overview']
  ])
}

export function afterAdminRoleChanged(qc: QueryClient, userId: string): void {
  invalidateAll(qc, [
    ['admin', 'users', 'detail', userId],
    ['admin', 'users', 'directory']
  ])
}

export function afterUserErased(qc: QueryClient, userId?: string): void {
  invalidateAll(qc, [
    userId ? ['admin', 'users', 'detail', userId] : ['admin', 'users', 'detail'],
    ['admin', 'users', 'directory'],
    ['admin', 'users', 'connected-apps'],
    ['admin', 'users', 'ghost-summary'],
    ['admin', 'users', 'ghost-accounts'],
    ['admin', 'delivery', 'summary'],
    ['admin', 'delivery', 'failed-subs'],
    ['admin', 'delivery', 'bounces'],
    ['admin', 'overview']
  ])
}

export function afterAnonymousSessionsCleaned(qc: QueryClient): void {
  invalidateAll(qc, [
    ['admin', 'users', 'ghost-summary'],
    ['admin', 'users', 'anonymous-sessions'],
    ['admin', 'overview']
  ])
}

export function afterEmailUnsuppressed(qc: QueryClient, userId: string): void {
  invalidateAll(qc, [
    ['admin', 'delivery', 'bounces'],
    ['admin', 'delivery', 'summary'],
    ['admin', 'users', 'directory'],
    ['admin', 'users', 'detail', userId]
  ])
}

export function afterEmailDlqMutated(qc: QueryClient): void {
  invalidateAll(qc, [
    ['admin', 'delivery', 'dlq'],
    ['admin', 'delivery', 'summary'],
    ['admin', 'delivery', 'email-setup']
  ])
}

export function afterPushSubscriptionsMutated(qc: QueryClient): void {
  invalidateAll(qc, [
    ['admin', 'delivery', 'failed-subs'],
    ['admin', 'delivery', 'summary'],
    ['admin', 'delivery', 'push-recent']
  ])
}
