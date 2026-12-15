import { isVisitor } from '@components/auth/isVisitor'
import { documentFavoriteKey, makeDocumentsKey } from '@components/settings/documentsQueryKey'
import type { DocumentsPage, OwnedDocument } from '@components/settings/types'
import * as toast from '@components/toast'
import { QueryClient } from '@tanstack/react-query'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'

import {
  exportDocument as apiExportDocument,
  pickExportTarget
} from '../../api/documents/exportDocument'
import {
  createDocumentOperations,
  type DocumentOperationsPort,
  DuplicateError,
  duplicateErrorMessage,
  restDocumentTransport
} from './index'

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: {
      getSession: jest.fn(async () => ({ data: { session: { access_token: 'tok-1' } } }))
    }
  }
}))

jest.mock('@components/toast', () => ({
  Loading: jest.fn(() => 'toast-1'),
  Success: jest.fn(),
  Error: jest.fn()
}))

jest.mock('@components/auth/isVisitor', () => ({
  isVisitor: jest.fn(() => false)
}))

jest.mock('@utils/openInlineSignInDialog', () => ({
  openInlineSignInDialog: jest.fn()
}))

jest.mock('../../api/documents/exportDocument', () => ({
  pickExportTarget: jest.fn(),
  exportDocument: jest.fn()
}))

const doc = (id: string, isFavorite = false): OwnedDocument => ({
  documentId: id,
  slug: id,
  title: id,
  readOnly: false,
  isPrivate: false,
  isFavorite,
  updatedAt: '2026-09-01T00:00:00.000Z',
  createdAt: '2026-09-01T00:00:00.000Z'
})

const scopeKey = makeDocumentsKey({
  userId: 'u1',
  scope: 'all',
  searchQuery: '',
  sortKey: 'lastOpenedAt_desc'
})

const seedPages = (docs: OwnedDocument[]): { pages: DocumentsPage[]; pageParams: number[] } => ({
  pages: [{ total: docs.length, docs }],
  pageParams: [0]
})

function createInMemoryPort(
  overrides: Partial<DocumentOperationsPort> = {}
): jest.Mocked<DocumentOperationsPort> {
  return {
    toggleFavorite: jest.fn(async (documentId, favorite) => ({ documentId, isFavorite: favorite })),
    duplicate: jest.fn(async () => ({
      documentId: 'copy-1',
      slug: 'copy-1',
      title: 'Doc (copy)'
    })),
    softDelete: jest.fn(async () => undefined),
    restore: jest.fn(async () => undefined),
    permanentDelete: jest.fn(async () => undefined),
    purgeTrash: jest.fn(async () => ({ purged: 1 })),
    bulkRestoreTrash: jest.fn(async (ids) => ({ restored: ids.length })),
    ...overrides
  } as jest.Mocked<DocumentOperationsPort>
}

describe('duplicateErrorMessage', () => {
  it('formats 429 rate-limit messages with and without Retry-After', () => {
    expect(duplicateErrorMessage(429, 'RATE_LIMIT_EXCEEDED', '120')).toBe(
      'You’ve duplicated too many documents. Try again in 2 minutes.'
    )
    expect(duplicateErrorMessage(429, 'RATE_LIMIT_EXCEEDED', '45')).toBe(
      'You’ve duplicated too many documents. Try again in 45 seconds.'
    )
    expect(duplicateErrorMessage(429, 'RATE_LIMIT_EXCEEDED', null)).toBe(
      'You’ve duplicated too many documents. Try again in a few minutes.'
    )
    expect(duplicateErrorMessage(429, 'RATE_LIMIT_EXCEEDED', 'not-a-number')).toBe(
      'You’ve duplicated too many documents. Try again in a few minutes.'
    )
  })

  it('formats 503 busy messages with and without Retry-After', () => {
    expect(duplicateErrorMessage(503, 'SERVICE_UNAVAILABLE', '10')).toBe(
      'The server is busy right now. Try again in 10 seconds.'
    )
    expect(duplicateErrorMessage(503, 'SERVICE_UNAVAILABLE', null)).toBe(
      'The server is busy right now. Try again in a moment.'
    )
  })

  it('maps 401, 403, 404, 413, and unexpected statuses', () => {
    expect(duplicateErrorMessage(401)).toBe(
      'Your session has expired. Reload the page and sign in again.'
    )
    expect(duplicateErrorMessage(403)).toBe('You don’t have permission to duplicate this document.')
    expect(duplicateErrorMessage(404)).toBe('This document is no longer available.')
    expect(duplicateErrorMessage(413)).toBe('This document has too many media files to duplicate.')
    expect(duplicateErrorMessage(500)).toBe('Couldn’t duplicate document')
  })
})

describe('createDocumentOperations (in-memory port)', () => {
  const realOpen = window.open

  beforeEach(() => {
    jest.clearAllMocks()
    window.open = jest.fn()
  })

  afterEach(() => {
    window.open = realOpen
  })

  it('duplicates via unified toast copy, invalidates without patching, and passes noopener on every window.open', async () => {
    const port = createInMemoryPort()
    const ops = createDocumentOperations(port)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(scopeKey, seedPages([doc('d1')]))

    const copy = await ops.duplicate({
      documentId: 'd1',
      name: 'Doc',
      userId: 'u1',
      queryClient: client,
      openInNewTab: true
    })

    expect(copy).toEqual({ documentId: 'copy-1', slug: 'copy-1', title: 'Doc (copy)' })
    expect(toast.Loading).toHaveBeenCalledWith('Making a copy…')
    expect(client.getQueryState(scopeKey)?.isInvalidated).toBe(true)
    expect(
      client
        .getQueryData<{ pages: DocumentsPage[] }>(scopeKey)
        ?.pages[0].docs.map((d) => d.documentId)
    ).toEqual(['d1'])
    expect(window.open).toHaveBeenCalledWith('/copy-1', '_blank', 'noopener')

    expect(toast.Success).toHaveBeenCalledWith(
      'Copy of “Doc” created',
      expect.objectContaining({ id: 'toast-1', actionLabel: 'Open in new tab' })
    )
    const toastOptions = (toast.Success as jest.Mock).mock.calls[0][1] as {
      onAction: () => void
    }
    toastOptions.onAction()
    expect(window.open).toHaveBeenNthCalledWith(2, '/copy-1', '_blank', 'noopener')

    // Skips invalidation when userId is absent.
    const anonClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    anonClient.setQueryData(scopeKey, seedPages([doc('d1')]))
    await ops.duplicate({ documentId: 'd1', name: 'Doc', queryClient: anonClient })
    expect(anonClient.getQueryState(scopeKey)?.isInvalidated).toBe(false)
  })

  it('gates duplicate behind sign-in for visitors without calling the port or toasting', async () => {
    const port = createInMemoryPort()
    const ops = createDocumentOperations(port)

    ;(isVisitor as jest.Mock).mockReturnValueOnce(true)
    const copy = await ops.duplicate({ documentId: 'd1', name: 'Doc' })

    expect(copy).toBeNull()
    expect(openInlineSignInDialog).toHaveBeenCalledTimes(1)
    expect(port.duplicate).not.toHaveBeenCalled()
    expect(toast.Loading).not.toHaveBeenCalled()
  })

  it('surfaces mapped DuplicateError messages on 429 and 503 with Retry-After', async () => {
    const port = createInMemoryPort({
      duplicate: jest
        .fn()
        .mockRejectedValueOnce(new DuplicateError(429, 'RATE_LIMIT_EXCEEDED', 120))
        .mockRejectedValueOnce(new DuplicateError(503, 'SERVICE_UNAVAILABLE', 10))
    })
    const ops = createDocumentOperations(port)

    expect(await ops.duplicate({ documentId: 'd1', name: 'Doc' })).toBeNull()
    expect(toast.Error).toHaveBeenNthCalledWith(
      1,
      'You’ve duplicated too many documents. Try again in 2 minutes.',
      { id: 'toast-1' }
    )

    expect(await ops.duplicate({ documentId: 'd1', name: 'Doc' })).toBeNull()
    expect(toast.Error).toHaveBeenNthCalledWith(
      2,
      'The server is busy right now. Try again in 10 seconds.',
      { id: 'toast-1' }
    )
  })

  it('optimistically patches favorite across direct key + owner lists and rolls back both on failure', async () => {
    let rejectToggle!: (error: Error) => void
    let markRequestStarted!: () => void
    const requestStarted = new Promise<void>((resolve) => {
      markRequestStarted = resolve
    })
    const port = createInMemoryPort({
      toggleFavorite: jest.fn(
        () =>
          new Promise((_, reject) => {
            markRequestStarted()
            rejectToggle = reject
          })
      )
    })
    const ops = createDocumentOperations(port)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(scopeKey, seedPages([doc('a', false), doc('b', false)]))

    const pending = ops.toggleFavorite({
      queryClient: client,
      userId: 'u1',
      documentId: 'b',
      favorite: true
    })

    // Direct key updates immediately; once the port call starts, owner lists are patched too.
    expect(client.getQueryData(documentFavoriteKey('u1', 'b'))).toBe(true)
    await requestStarted
    expect(
      client
        .getQueryData<{ pages: DocumentsPage[] }>(scopeKey)
        ?.pages[0].docs.map((d) => [d.documentId, d.isFavorite])
    ).toEqual([
      ['b', true],
      ['a', false]
    ])

    rejectToggle(new Error('network down'))
    const settled = await pending

    expect(settled).toBe(false)
    expect(client.getQueryData(documentFavoriteKey('u1', 'b'))).toBeUndefined()
    expect(
      client
        .getQueryData<{ pages: DocumentsPage[] }>(scopeKey)
        ?.pages[0].docs.map((d) => [d.documentId, d.isFavorite])
    ).toEqual([
      ['a', false],
      ['b', false]
    ])
    expect(toast.Error).toHaveBeenCalledWith('Couldn’t update favorite')
  })

  it('preserves visitor gate and synchronous pickExportTarget before any await', async () => {
    const ops = createDocumentOperations(createInMemoryPort())

    ;(isVisitor as jest.Mock).mockReturnValueOnce(true)
    const blocked = await ops.exportDocument({
      documentId: 'd1',
      documentTitle: 'Spec',
      format: 'docx'
    })
    expect(blocked).toEqual({ status: 'blocked' })
    expect(openInlineSignInDialog).toHaveBeenCalledTimes(1)
    expect(pickExportTarget).not.toHaveBeenCalled()

    // Verify pickExportTarget is invoked synchronously before the first microtask yields.
    let pickerCalledSynchronously = false
    ;(pickExportTarget as jest.Mock).mockImplementationOnce(() => {
      pickerCalledSynchronously = true
      return Promise.resolve({ filename: 'spec.docx' })
    })
    ;(apiExportDocument as jest.Mock).mockResolvedValueOnce('saved')

    const onStart = jest.fn()
    const promise = ops.exportDocument({
      documentId: 'd1',
      documentTitle: 'Spec',
      format: 'docx',
      feedback: 'inline',
      onStart
    })
    expect(pickerCalledSynchronously).toBe(true)
    expect(await promise).toEqual({ status: 'saved', filename: 'spec.docx' })
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(toast.Loading).not.toHaveBeenCalled()
  })
})

describe('restDocumentTransport', () => {
  const realFetch = global.fetch
  const realRestApiUrl = process.env.NEXT_PUBLIC_RESTAPI_URL

  beforeEach(() => {
    process.env.NEXT_PUBLIC_RESTAPI_URL = 'http://rest.test/api'
    jest.clearAllMocks()
  })

  afterEach(() => {
    global.fetch = realFetch
    process.env.NEXT_PUBLIC_RESTAPI_URL = realRestApiUrl
  })

  it('sends Supabase token header and encodes documentId on restore, permanent, delete, and favorite', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, data: { documentId: 'doc/a?b#c', isFavorite: true } })
    }))
    global.fetch = fetchMock as unknown as typeof fetch

    const unsafeId = 'doc/a?b#c'
    const encoded = 'doc%2Fa%3Fb%23c'

    await restDocumentTransport.restore(unsafeId)
    await restDocumentTransport.permanentDelete(unsafeId)
    await restDocumentTransport.softDelete(unsafeId)
    await restDocumentTransport.toggleFavorite(unsafeId, true)

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `http://rest.test/api/documents/${encoded}/restore`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', token: 'tok-1' }
      }
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `http://rest.test/api/documents/${encoded}/permanent`,
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', token: 'tok-1' }
      }
    )
    expect(fetchMock).toHaveBeenNthCalledWith(3, `http://rest.test/api/documents/${encoded}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', token: 'tok-1' }
    })
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      `http://rest.test/api/documents/${encoded}/favorite`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', token: 'tok-1' },
        body: JSON.stringify({ favorite: true })
      }
    )
  })

  it('maps 429 duplicate responses with Retry-After and code into DuplicateError', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: new Headers({ 'Retry-After': '90' }),
      json: async () => ({ error: { code: 'RATE_LIMIT_EXCEEDED' } })
    })) as unknown as typeof fetch

    await expect(restDocumentTransport.duplicate('d1')).rejects.toMatchObject({
      name: 'DuplicateError',
      status: 429,
      code: 'RATE_LIMIT_EXCEEDED',
      retryAfterSeconds: 90,
      message: 'You’ve duplicated too many documents. Try again in 2 minutes.'
    })
  })
})
