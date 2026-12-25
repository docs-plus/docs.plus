import { GlobalDialog } from '@components/ui/GlobalDialog'
import { FloatingTree } from '@floating-ui/react'
import { useAuthStore, useStore } from '@stores'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import type { DocumentMetadata } from '@utils/fetchDocument'
import type { ReactElement } from 'react'

import type { DocumentInviteLink, DocumentSharingData, PendingEmailInvite } from '../types'

export const OWNER_ID = '11111111-1111-4111-8111-111111111111'
export const COLLAB_ID = '22222222-2222-4222-8222-222222222222'
export const FULL_MEMBER_ID = '33333333-3333-4333-8333-333333333333'

let shimsInstalled = false

export function installShareTestDomShims() {
  if (shimsInstalled) return
  shimsInstalled = true

  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }

  // jsdom has no scrollIntoView. Select calls it one animation frame after a list opens,
  // so only a slow run reaches the call while the list is still open.
  Element.prototype.scrollIntoView = () => {}

  const realMatches = Element.prototype.matches
  Element.prototype.matches = function patchedMatches(selector: string) {
    if (
      selector === ':fullscreen' ||
      selector === ':modal' ||
      selector === ':popover-open' ||
      selector === ':open'
    ) {
      return false
    }
    return realMatches.call(this, selector)
  }
}

export function futureIso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString()
}

export function seedDoc(overrides: Partial<DocumentMetadata> = {}) {
  useStore.setState((state) => ({
    settings: {
      ...state.settings,
      isAuthServiceAvailable: true,
      metadata: {
        documentId: 'doc-invite-1',
        slug: 'test-doc',
        title: 'Design Spec',
        description: 'Specs',
        keywords: [],
        isPrivate: true,
        readOnly: false,
        generalAccess: 'invite',
        effectiveRole: 'owner',
        ownerId: OWNER_ID,
        ownerProfile: { id: OWNER_ID, display_name: 'Alice Owner', full_name: 'Alice Owner' },
        docClientId: 'public.doc-invite-1',
        ...overrides
      }
    }
  }))
}

export function seedUser(userId: string | null) {
  useAuthStore.setState({
    loading: false,
    profileError: false,
    profile: userId ? ({ id: userId, display_name: 'Current User' } as never) : null,
    session: userId ? ({ id: userId } as never) : null
  })
}

export function makeInviteLink(overrides: Partial<DocumentInviteLink> = {}): DocumentInviteLink {
  return {
    id: 'link-edit-1',
    role: 'edit',
    expiresAt: futureIso(7),
    url: 'https://docs.plus/invite#dpi_link-edit-1.sig',
    useCount: 0,
    ...overrides
  }
}

export function makePendingInvite(overrides: Partial<PendingEmailInvite> = {}): PendingEmailInvite {
  return {
    id: 'inv-1',
    email: 'carol@example.com',
    role: 'edit',
    note: null,
    expiresAt: futureIso(14),
    createdAt: new Date().toISOString(),
    ...overrides
  }
}

export function makePeoplePayload(
  overrides: Partial<DocumentSharingData> = {}
): DocumentSharingData {
  return {
    lastEdit: null,
    editors: [],
    visitorCount: 0,
    grants: [
      {
        userId: COLLAB_ID,
        role: 'comment',
        email: 'bob@example.com',
        profile: { id: COLLAB_ID, display_name: 'Bob Collab' },
        grantedBy: OWNER_ID,
        createdAt: '2026-12-01T12:00:00.000Z',
        effectiveRole: 'comment'
      }
    ],
    generalAccess: 'invite',
    effectiveRole: 'owner',
    agentAccessPolicy: 'owner_only',
    inviteLinks: [],
    pendingEmailInvites: [],
    ...overrides
  }
}

export function renderWithProviders(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <FloatingTree>
        {ui}
        <GlobalDialog />
      </FloatingTree>
    </QueryClientProvider>
  )
  return { ...utils, queryClient }
}
