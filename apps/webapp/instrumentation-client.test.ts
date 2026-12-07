type CapturedInitConfig = {
  beforeSend?: (event: Record<string, unknown>) => Record<string, unknown> | null
  beforeBreadcrumb?: (breadcrumb: Record<string, unknown>) => Record<string, unknown> | null
}

const initMock = jest.fn<void, [CapturedInitConfig]>()

jest.mock('@sentry/nextjs', () => ({
  init: (config: CapturedInitConfig) => initMock(config)
}))

describe('instrumentation-client', () => {
  const originalDsn = process.env.NEXT_PUBLIC_GLITCHTIP_DSN

  beforeEach(() => {
    jest.resetModules()
    initMock.mockClear()
    process.env.NEXT_PUBLIC_GLITCHTIP_DSN = 'https://public@glitchtip.test/1'
  })

  afterEach(() => {
    if (originalDsn === undefined) delete process.env.NEXT_PUBLIC_GLITCHTIP_DSN
    else process.env.NEXT_PUBLIC_GLITCHTIP_DSN = originalDsn
  })

  it('scrubs #dpi_, #dpe_, and #dpt_ fragments in both beforeSend and beforeBreadcrumb', async () => {
    await import('./instrumentation-client')
    expect(initMock).toHaveBeenCalledTimes(1)

    const config = initMock.mock.calls[0][0]
    expect(typeof config.beforeSend).toBe('function')
    expect(typeof config.beforeBreadcrumb).toBe('function')

    const event = config.beforeSend?.({
      request: {
        url: 'https://docs.plus/invite#dpi_link-1.secretValue',
        headers: { Referer: 'https://docs.plus/invite#dpe_email-2.secretValue' }
      },
      extra: { transfer: 'https://docs.plus/invite#dpt_owner-3.secretValue' },
      exception: { values: [{ value: 'Unexpected error' }] }
    })

    expect(event).toEqual({
      request: {
        url: 'https://docs.plus/invite',
        headers: { Referer: 'https://docs.plus/invite' }
      },
      extra: { transfer: 'https://docs.plus/invite' },
      exception: { values: [{ value: 'Unexpected error' }] }
    })

    const crumb = config.beforeBreadcrumb?.({
      category: 'navigation',
      message: 'Navigate /invite#dpt_owner-3.secretValue',
      data: {
        url: 'https://docs.plus/invite#dpi_link-1.secretValue',
        from: 'https://docs.plus/invite#dpe_email-2.secretValue',
        to: 'https://docs.plus/team-pad#heading-1'
      }
    })

    expect(crumb).toEqual({
      category: 'navigation',
      message: 'Navigate /invite',
      data: {
        url: 'https://docs.plus/invite',
        from: 'https://docs.plus/invite',
        to: 'https://docs.plus/team-pad#heading-1'
      }
    })
  })

  it('continues dropping non-actionable ServiceWorker lifecycle errors in beforeSend', async () => {
    await import('./instrumentation-client')
    const config = initMock.mock.calls[0][0]

    const result = config.beforeSend?.({
      exception: { values: [{ value: 'Failed to update a ServiceWorker' }] }
    })
    expect(result).toBeNull()
  })
})
