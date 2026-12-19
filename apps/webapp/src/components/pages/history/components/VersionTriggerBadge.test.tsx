import '@testing-library/jest-dom'

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    rpc: jest.fn(async () => ({ data: {}, error: null }))
  }
}))

import { notificationPreferencesKey } from '@hooks/useNotificationPreferences'
import { useAuthStore } from '@stores'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

import { timelineEntryToHistoryItem } from '../helpers'
import { parseHistorySectionTimelinePayload } from '../historyStatelessWire'
import { VersionTriggerBadge } from './HistorySidebarRowParts'

function renderWithPrefs(ui: ReactNode, seed?: { viewerId: string; showAiLabels: boolean }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  })
  if (seed) {
    useAuthStore.setState({ profile: { id: seed.viewerId } as never })
    queryClient.setQueryData(notificationPreferencesKey(seed.viewerId), {
      show_ai_labels: seed.showAiLabels
    })
  }
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>)
}

describe('<VersionTriggerBadge> and history viaApp plumbing', () => {
  beforeEach(() => {
    useAuthStore.setState({ profile: null })
  })

  afterEach(() => {
    cleanup()
    useAuthStore.setState({ profile: null })
  })

  it('renders via <brand> for mcp triggers and falls back to via AI when viaApp is null', () => {
    const { rerender } = renderWithPrefs(<VersionTriggerBadge trigger="mcp" viaApp="Claude" />)
    expect(screen.getByText('via Claude')).toBeInTheDocument()

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    rerender(
      <QueryClientProvider client={qc}>
        <VersionTriggerBadge trigger="mcp" viaApp="ChatGPT" />
      </QueryClientProvider>
    )
    expect(screen.getByText('via ChatGPT')).toBeInTheDocument()

    rerender(
      <QueryClientProvider client={qc}>
        <VersionTriggerBadge trigger="mcp" viaApp={null} />
      </QueryClientProvider>
    )
    expect(screen.getByText('via AI')).toBeInTheDocument()
  })

  it('hides mcp provenance pill when show_ai_labels is false while keeping non-mcp badges', () => {
    renderWithPrefs(
      <>
        <VersionTriggerBadge trigger="mcp" viaApp="Claude" />
        <VersionTriggerBadge trigger="revert" />
      </>,
      { viewerId: 'viewer-1', showAiLabels: false }
    )

    expect(screen.queryByText('via Claude')).not.toBeInTheDocument()
    expect(screen.getByText('Restored')).toBeInTheDocument()
  })

  it('preserves viaApp through section-timeline parsing and timelineEntryToHistoryItem', () => {
    const parsed = parseHistorySectionTimelinePayload({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      tocId: 'h-1',
      headVersion: 4,
      entries: [
        {
          version: 4,
          beforeVersion: 3,
          createdAt: '2026-12-19T12:00:00Z',
          trigger: 'mcp',
          viaApp: 'Claude',
          triggeredBy: 'user-1',
          contributors: ['user-1'],
          changeKind: 'edited'
        }
      ],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'complete',
      oldestTrackedVersion: 1,
      profiles: {}
    })

    expect(parsed && !('error' in parsed) && parsed.entries[0]?.viaApp).toBe('Claude')
    if (parsed && !('error' in parsed)) {
      expect(timelineEntryToHistoryItem(parsed.entries[0]).viaApp).toBe('Claude')
    }
  })
})
