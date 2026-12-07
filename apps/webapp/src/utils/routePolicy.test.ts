import { getRoutePolicy, isDocumentAsPath } from './routePolicy'

describe('routePolicy', () => {
  it('treats /invite as a utility path with analytics and document shell disabled', () => {
    expect(getRoutePolicy('/invite')).toEqual({
      documentShell: false,
      analytics: false,
      viewportMode: 'off'
    })
  })

  it('never treats /invite links or fragments as document paths', () => {
    expect(isDocumentAsPath('/invite')).toBe(false)
    expect(isDocumentAsPath('/invite#dpi_link1.sigToken123')).toBe(false)
    expect(isDocumentAsPath('/invite#dpe_email1.sigToken123')).toBe(false)
    expect(isDocumentAsPath('/invite?code=pkce-123')).toBe(false)
  })

  it('keeps document routes and homepage policies intact', () => {
    expect(isDocumentAsPath('/team-notes')).toBe(true)
    expect(getRoutePolicy('/[...slugs]')).toEqual({
      documentShell: true,
      analytics: true,
      viewportMode: 'document'
    })
    expect(getRoutePolicy('/')).toEqual({
      documentShell: false,
      analytics: true,
      viewportMode: 'landing'
    })
  })
})
