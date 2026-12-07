import {
  scrubInviteFragmentString,
  scrubSentryBreadcrumb,
  scrubSentryEvent
} from './scrubInviteFragments'

describe('scrubInviteFragments', () => {
  it('strips #dpi_, #dpe_, and #dpt_ fragments (raw and percent-encoded)', () => {
    expect(scrubInviteFragmentString('https://docs.plus/invite#dpi_link-1.abcDef123')).toBe(
      'https://docs.plus/invite'
    )
    expect(scrubInviteFragmentString('https://docs.plus/invite#dpe_mail-2.xyz_789')).toBe(
      'https://docs.plus/invite'
    )
    expect(scrubInviteFragmentString('https://docs.plus/invite#dpt_xfer-3.qrs-456')).toBe(
      'https://docs.plus/invite'
    )
    expect(
      scrubInviteFragmentString('https://docs.plus/auth?next=%2Finvite%23dpi_link-1.secretSig')
    ).toBe('https://docs.plus/auth?next=%2Finvite')
  })

  it('leaves unrelated URLs, hashes, and query strings untouched', () => {
    const samples = [
      'https://docs.plus/team-pad#history?version=12',
      'https://docs.plus/#settings?tab=documents',
      'https://docs.plus/team-pad?h=intro#section-2',
      'https://docs.plus/invite?code=pkce-123'
    ]
    for (const url of samples) {
      expect(scrubInviteFragmentString(url)).toBe(url)
    }
  })

  it('scrubs request URL, Referer headers, contexts, extra, exception values, and embedded breadcrumbs on Sentry events', () => {
    const event = {
      message: 'Failed on https://docs.plus/invite#dpi_msg-1.secretA',
      request: {
        url: 'https://docs.plus/invite#dpe_req-2.secretB',
        headers: {
          Referer: 'https://docs.plus/invite#dpt_ref-3.secretC',
          referer: 'https://docs.plus/invite#dpi_ref-4.secretD',
          'User-Agent': 'Mozilla/5.0'
        }
      },
      contexts: {
        page: {
          location: 'https://docs.plus/invite#dpe_ctx-5.secretE',
          safeHash: 'https://docs.plus/doc#heading-1'
        }
      },
      extra: {
        returnTo: '/invite#dpt_extra-6.secretF'
      },
      exception: {
        values: [{ value: 'Error at https://docs.plus/invite#dpi_exc-7.secretG' }]
      },
      breadcrumbs: [
        {
          message: 'Navigated to /invite#dpe_bc-8.secretH',
          data: { from: '/invite#dpi_from-9.secretI', to: '/team-pad' }
        }
      ]
    }

    const scrubbed = scrubSentryEvent(event)

    expect(scrubbed.message).toBe('Failed on https://docs.plus/invite')
    expect(scrubbed.request.url).toBe('https://docs.plus/invite')
    expect(scrubbed.request.headers.Referer).toBe('https://docs.plus/invite')
    expect(scrubbed.request.headers.referer).toBe('https://docs.plus/invite')
    expect(scrubbed.request.headers['User-Agent']).toBe('Mozilla/5.0')
    expect(scrubbed.contexts.page.location).toBe('https://docs.plus/invite')
    expect(scrubbed.contexts.page.safeHash).toBe('https://docs.plus/doc#heading-1')
    expect(scrubbed.extra.returnTo).toBe('/invite')
    expect(scrubbed.exception.values[0].value).toBe('Error at https://docs.plus/invite')
    expect(scrubbed.breadcrumbs[0].message).toBe('Navigated to /invite')
    expect(scrubbed.breadcrumbs[0].data.from).toBe('/invite')
    expect(scrubbed.breadcrumbs[0].data.to).toBe('/team-pad')
  })

  it('scrubs navigation and fetch breadcrumbs without altering safe breadcrumbs', () => {
    const inviteCrumb = {
      category: 'navigation',
      message: 'Visited https://docs.plus/invite#dpe_1.secret1',
      data: {
        url: 'https://docs.plus/invite#dpi_2.secret2',
        from: 'https://docs.plus/invite#dpt_3.secret3',
        to: 'https://docs.plus/invite#dpe_4.secret4'
      }
    }
    const scrubbed = scrubSentryBreadcrumb(inviteCrumb)
    expect(scrubbed).toEqual({
      category: 'navigation',
      message: 'Visited https://docs.plus/invite',
      data: {
        url: 'https://docs.plus/invite',
        from: 'https://docs.plus/invite',
        to: 'https://docs.plus/invite'
      }
    })

    const safeCrumb = {
      category: 'navigation',
      data: { from: '/doc-a#history?version=2', to: '/doc-b' }
    }
    expect(scrubSentryBreadcrumb(safeCrumb)).toBe(safeCrumb)
  })

  it('handles circular references safely without throwing', () => {
    const cyclic: Record<string, unknown> = {
      url: 'https://docs.plus/invite#dpi_cycle.secretZ'
    }
    cyclic.self = cyclic

    const scrubbed = scrubSentryEvent(cyclic)
    expect(scrubbed.url).toBe('https://docs.plus/invite')
  })
})
