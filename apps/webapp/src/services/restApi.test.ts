import {
  createRestApiClient,
  documentRestPath,
  getRestApiBaseUrl,
  getRestApiToken,
  OFFLINE_ERROR_MESSAGE,
  type RestApiAdapter,
  RestApiError,
  restApiRequest
} from './restApi'

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: {
      getSession: jest.fn(async () => ({ data: { session: { access_token: 'session-tok' } } }))
    }
  }
}))

function createMockAdapter(overrides: Partial<RestApiAdapter> = {}) {
  const fetchMock = jest.fn()
  const getAccessToken = jest.fn(async () => 'tok-1')
  const isOnline = jest.fn(() => true)
  const getBaseUrl = jest.fn(() => 'http://rest.test/api')

  const adapter: RestApiAdapter = {
    fetch: fetchMock as unknown as typeof globalThis.fetch,
    getAccessToken,
    isOnline,
    getBaseUrl,
    ...overrides
  }

  return { adapter, fetchMock, getAccessToken, isOnline, getBaseUrl }
}

describe('getRestApiBaseUrl', () => {
  const realRestApiUrl = process.env.NEXT_PUBLIC_RESTAPI_URL

  afterEach(() => {
    if (realRestApiUrl === undefined) delete process.env.NEXT_PUBLIC_RESTAPI_URL
    else process.env.NEXT_PUBLIC_RESTAPI_URL = realRestApiUrl
  })

  it('strips trailing slashes and returns empty string when unset', () => {
    delete process.env.NEXT_PUBLIC_RESTAPI_URL
    expect(getRestApiBaseUrl()).toBe('')

    process.env.NEXT_PUBLIC_RESTAPI_URL = 'http://rest.test/api///'
    expect(getRestApiBaseUrl()).toBe('http://rest.test/api')

    process.env.NEXT_PUBLIC_RESTAPI_URL = 'http://rest.test/api/'
    expect(getRestApiBaseUrl()).toBe('http://rest.test/api')
  })
})

describe('documentRestPath', () => {
  it('encodes reserved characters in documentId and appends optional suffix', () => {
    expect(documentRestPath('doc/a?b#c space')).toBe('/documents/doc%2Fa%3Fb%23c%20space')
    expect(documentRestPath('doc/a?b#c', '/opened')).toBe('/documents/doc%2Fa%3Fb%23c/opened')
  })
})

describe('createRestApiClient', () => {
  it('fails fast offline before reading auth or calling fetch when requireOnline is true', async () => {
    const { adapter, fetchMock, getAccessToken } = createMockAdapter({
      isOnline: jest.fn(() => false)
    })
    const client = createRestApiClient(adapter)

    await expect(
      client.request('/documents/d1', {
        method: 'POST',
        requireOnline: true,
        fallbackError: 'Request failed'
      })
    ).rejects.toThrow(OFFLINE_ERROR_MESSAGE)

    expect(getAccessToken).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects before fetch when requireAuth is true and token is absent', async () => {
    const { adapter, fetchMock } = createMockAdapter({
      getAccessToken: jest.fn(async () => null)
    })
    const client = createRestApiClient(adapter)

    await expect(
      client.request('/documents/d1/people', {
        requireAuth: true,
        fallbackError: 'Failed to load'
      })
    ).rejects.toThrow('Authentication required')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('builds exact RequestInit without undefined body/signal keys and respects pre-resolved token', async () => {
    const { adapter, fetchMock, getAccessToken } = createMockAdapter()
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { ok: true } })
    })
    const client = createRestApiClient(adapter)

    await client.request('/documents/d1', { fallbackError: 'fail' })
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'http://rest.test/api/documents/d1', {
      method: 'GET',
      headers: { token: 'tok-1' }
    })

    const controller = new AbortController()
    await client.request('/documents/d1', {
      method: 'PUT',
      body: { title: 'Spec' },
      signal: controller.signal,
      token: 'custom-tok',
      fallbackError: 'fail'
    })
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'http://rest.test/api/documents/d1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', token: 'custom-tok' },
      body: JSON.stringify({ title: 'Spec' }),
      signal: controller.signal
    })
    expect(getAccessToken).toHaveBeenCalledTimes(1)

    await client.request('/documents/d1/restore', {
      method: 'POST',
      token: null,
      envelope: 'void',
      fallbackError: 'fail'
    })
    expect(fetchMock).toHaveBeenNthCalledWith(3, 'http://rest.test/api/documents/d1/restore', {
      method: 'POST',
      headers: {}
    })
  })

  it('throws RestApiError with status, code, Retry-After, and optional server error message', async () => {
    const { adapter, fetchMock } = createMockAdapter()
    const client = createRestApiClient(adapter)

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: new Headers({ 'Retry-After': '90' }),
      json: async () => ({ error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Slow down' } })
    })

    await expect(
      client.request('/documents/d1/duplicate', {
        method: 'POST',
        fallbackError: 'Fallback copy'
      })
    ).rejects.toMatchObject({
      name: 'RestApiError',
      message: 'Fallback copy',
      status: 429,
      code: 'RATE_LIMIT_EXCEEDED',
      retryAfter: '90'
    })

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 403,
      headers: new Headers(),
      json: async () => ({ error: { code: 'FORBIDDEN', message: 'Owner only' } })
    })

    await expect(
      client.request('/documents/d1/people', {
        useServerErrorMessage: true,
        fallbackError: 'Fallback copy'
      })
    ).rejects.toMatchObject({
      name: 'RestApiError',
      message: 'Owner only',
      status: 403,
      code: 'FORBIDDEN',
      retryAfter: null
    })

    // Missing headers and json on synthetic error response, plus function fallbackError.
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503
    })

    let caught: unknown
    try {
      await client.request('/documents', {
        useServerErrorMessage: true,
        fallbackError: (status) => `Failed: ${status}`
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(RestApiError)
    expect(caught).toMatchObject({
      message: 'Failed: 503',
      status: 503,
      code: undefined,
      retryAfter: null
    })
  })

  it('enforces strict envelope mode by default', async () => {
    const { adapter, fetchMock } = createMockAdapter()
    const client = createRestApiClient(adapter)

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { id: 'd1' } })
    })
    expect(await client.request('/documents/d1', { fallbackError: 'fail' })).toEqual({ id: 'd1' })

    // Missing success flag fails strict mode.
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ data: { id: 'd1' } })
    })
    await expect(
      client.request('/documents/d1', {
        fallbackError: 'fail',
        invalidResponseError: 'Bad envelope'
      })
    ).rejects.toThrow('Bad envelope')

    // Null data fails strict mode.
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: null })
    })
    await expect(client.request('/documents/d1', { fallbackError: 'fail' })).rejects.toThrow('fail')

    // Malformed JSON fails strict mode without leaking SyntaxError.
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token <')
      }
    })
    await expect(
      client.request('/documents/d1', {
        fallbackError: 'fail',
        invalidResponseError: 'Invalid update response'
      })
    ).rejects.toThrow('Invalid update response')
  })

  it('supports data envelope mode for bare { data } payloads while rejecting { success: false }', async () => {
    const { adapter, fetchMock } = createMockAdapter()
    const client = createRestApiClient(adapter)

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ data: { total: 2, docs: [] } })
    })
    expect(await client.request('/documents', { envelope: 'data', fallbackError: 'fail' })).toEqual(
      { total: 2, docs: [] }
    )

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: false, data: { total: 2, docs: [] } })
    })
    await expect(
      client.request('/documents', {
        envelope: 'data',
        fallbackError: 'fail',
        invalidResponseError: 'Rejected payload'
      })
    ).rejects.toThrow('Rejected payload')
  })

  it('supports optional envelope mode for { data }, bare payloads, and empty 204 bodies', async () => {
    const { adapter, fetchMock } = createMockAdapter()
    const client = createRestApiClient(adapter)

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { generalAccess: 'view' } })
    })
    expect(
      await client.request('/documents/d1/general-access', {
        envelope: 'optional',
        fallbackError: 'fail'
      })
    ).toEqual({ generalAccess: 'view' })

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ generalAccess: 'comment' })
    })
    expect(
      await client.request('/documents/d1/general-access', {
        envelope: 'optional',
        fallbackError: 'fail'
      })
    ).toEqual({ generalAccess: 'comment' })

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 204,
      json: async () => {
        throw new SyntaxError('No body')
      }
    })
    expect(
      await client.request('/documents/d1/grants/me', {
        method: 'DELETE',
        envelope: 'optional',
        fallbackError: 'fail'
      })
    ).toEqual({ success: true })
  })

  it('skips JSON parsing in void envelope mode', async () => {
    const { adapter, fetchMock } = createMockAdapter()
    const jsonSpy = jest.fn()
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 204,
      json: jsonSpy
    })
    const client = createRestApiClient(adapter)

    expect(
      await client.request('/documents/d1/opened', {
        method: 'POST',
        envelope: 'void',
        fallbackError: 'fail'
      })
    ).toBeUndefined()
    expect(jsonSpy).not.toHaveBeenCalled()
  })
})

describe('default restApiRequest and getRestApiToken', () => {
  const realFetch = global.fetch
  const realRestApiUrl = process.env.NEXT_PUBLIC_RESTAPI_URL

  beforeEach(() => {
    process.env.NEXT_PUBLIC_RESTAPI_URL = 'http://rest.test/api/'
  })

  afterEach(() => {
    global.fetch = realFetch
    if (realRestApiUrl === undefined) delete process.env.NEXT_PUBLIC_RESTAPI_URL
    else process.env.NEXT_PUBLIC_RESTAPI_URL = realRestApiUrl
  })

  it('reads session access_token and delegates dynamically to global.fetch', async () => {
    expect(await getRestApiToken()).toBe('session-tok')

    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { ok: true } })
    }))
    global.fetch = fetchMock as unknown as typeof fetch

    expect(await restApiRequest('/documents/d1', { fallbackError: 'fail' })).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledWith('http://rest.test/api/documents/d1', {
      method: 'GET',
      headers: { token: 'session-tok' }
    })
  })
})
