import '@testing-library/jest-dom'

import { notificationPreferencesKey } from '@hooks/useNotificationPreferences'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { resetNotificationPreferencesQueue } from '../hooks/useUpdateNotificationPreferences'
import ConnectedAppsSection from './ConnectedAppsSection'

const updateNotificationPreferences = jest.fn(async () => ({ data: {}, error: null }))

jest.mock('../../../api/rpc/getNotificationPreferences', () => ({
  getNotificationPreferences: async () => ({ data: {}, error: null })
}))

jest.mock('@api', () => ({
  updateNotificationPreferences: (patch: Record<string, unknown>) =>
    updateNotificationPreferences(patch)
}))

jest.mock('../hooks/useConnectedApps', () => ({
  useConnectedApps: () => ({ data: [], isError: false, isFetching: false, refetch: jest.fn() })
}))

jest.mock('../hooks/useDisconnectApp', () => ({
  useDisconnectApp: () => ({ mutateAsync: jest.fn(), isPending: false })
}))

jest.mock('./AgentSetupGrid', () => () => null)
jest.mock('./ConnectCard', () => () => null)
jest.mock('./McpIntroCard', () => () => null)

jest.mock('@components/toast', () => ({
  Error: jest.fn(),
  Success: jest.fn()
}))

jest.mock('@hooks/useProfileSync', () => ({
  broadcastProfileSync: jest.fn()
}))

const USER_ID = 'user-1'

jest.mock('@stores', () => ({
  useAuthStore: Object.assign(
    (select: (state: unknown) => unknown) => select({ profile: { id: USER_ID } }),
    { getState: () => ({ profile: { id: USER_ID } }) }
  ),
  useStore: {
    getState: () => ({ settings: { editor: { isMobile: false } } })
  }
}))

function renderSection(initialPrefs: Record<string, unknown> = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  })
  queryClient.setQueryData(notificationPreferencesKey(USER_ID), initialPrefs)
  return render(
    <QueryClientProvider client={queryClient}>
      <ConnectedAppsSection />
    </QueryClientProvider>
  )
}

function getPreviewColumn(heading: 'What you see' | 'What others see') {
  const label = screen.getByText(heading)
  return label.parentElement as HTMLElement
}

describe('<ConnectedAppsSection> AI label controls', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    resetNotificationPreferencesQueue()
    updateNotificationPreferences.mockClear()
  })

  afterEach(() => {
    cleanup()
    resetNotificationPreferencesQueue()
    jest.useRealTimers()
  })

  it('updates the live dual preview across all four toggle states and flushes pending patches on unmount', () => {
    const { unmount } = renderSection()

    const showToggle = screen.getByLabelText('Show AI labels in History & Chat')
    const maskToggle = screen.getByLabelText('Hide my AI app name from others')
    expect(showToggle).toBeChecked()
    expect(maskToggle).not.toBeChecked()

    // Default: both self and others see via Claude.
    expect(within(getPreviewColumn('What you see')).getByText('via Claude')).toBeInTheDocument()
    expect(within(getPreviewColumn('What others see')).getByText('via Claude')).toBeInTheDocument()

    // Mask ON: self still sees via Claude; others see via AI.
    fireEvent.click(maskToggle)
    expect(within(getPreviewColumn('What you see')).getByText('via Claude')).toBeInTheDocument()
    expect(within(getPreviewColumn('What others see')).getByText('via AI')).toBeInTheDocument()

    // Show labels OFF + Mask ON: self hides label; others still see via AI.
    fireEvent.click(showToggle)
    expect(within(getPreviewColumn('What you see')).queryByText(/via /)).not.toBeInTheDocument()
    expect(within(getPreviewColumn('What others see')).getByText('via AI')).toBeInTheDocument()

    // Show labels OFF + Mask OFF: self hides label; others see via Claude.
    fireEvent.click(maskToggle)
    expect(within(getPreviewColumn('What you see')).queryByText(/via /)).not.toBeInTheDocument()
    expect(within(getPreviewColumn('What others see')).getByText('via Claude')).toBeInTheDocument()

    expect(updateNotificationPreferences).not.toHaveBeenCalled()
    unmount()

    expect(updateNotificationPreferences).toHaveBeenCalledTimes(1)
    expect(updateNotificationPreferences).toHaveBeenCalledWith({
      mask_ai_app_name: false,
      show_ai_labels: false
    })
  })
})
