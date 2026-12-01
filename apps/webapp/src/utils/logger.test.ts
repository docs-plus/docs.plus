/**
 * @jest-environment node
 */
import { logger } from './logger'

describe('webapp server JSON logger (#711)', () => {
  const originalEnv = process.env.NODE_ENV
  let errorSpy: jest.SpyInstance
  let warnSpy: jest.SpyInstance

  beforeEach(() => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'production'
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = originalEnv
    errorSpy.mockRestore()
    warnSpy.mockRestore()
  })

  it('emits single-line Pino JSON with numeric level=50 and serialized Error fields', () => {
    const err = Object.assign(new Error('upstream 502'), { status: 502, surface: 'gssp-document' })
    logger.error('[getServerSideProps error]', err, { documentSlug: 'demo' })

    expect(errorSpy).toHaveBeenCalledTimes(1)
    expect(errorSpy.mock.calls[0]).toHaveLength(1)
    const line = errorSpy.mock.calls[0][0] as string
    expect(line).not.toContain('\n')

    const parsed = JSON.parse(line)
    expect(parsed.level).toBe(50)
    expect(parsed.msg).toBe('[getServerSideProps error]')
    expect(parsed.documentSlug).toBe('demo')
    expect(parsed.err).toMatchObject({
      name: 'Error',
      message: 'upstream 502',
      status: 502,
      surface: 'gssp-document'
    })
    expect(parsed.err.stack).toBeUndefined()
  })

  it('emits numeric level=40 for warn and serializes nested Error objects in context', () => {
    logger.warn('Auth check failed', { error: new Error('timeout') })

    expect(warnSpy).toHaveBeenCalledTimes(1)
    const parsed = JSON.parse(warnSpy.mock.calls[0][0] as string)
    expect(parsed.level).toBe(40)
    expect(parsed.msg).toBe('Auth check failed')
    expect(parsed.error).toMatchObject({ name: 'Error', message: 'timeout' })
  })

  it('survives circular references and prevents context keys from overwriting level', () => {
    const circular: Record<string, unknown> = { level: 'bogus', msg: 'wrong' }
    circular.self = circular

    logger.error('circular failure', circular, { level: 10, circular })

    expect(errorSpy).toHaveBeenCalledTimes(1)
    const line = errorSpy.mock.calls[0][0] as string
    expect(line).not.toContain('\n')

    const parsed = JSON.parse(line)
    expect(parsed.level).toBe(50)
    expect(parsed.msg).toBe('circular failure')
    expect(parsed.err.self).toBe('[Circular]')
  })

  it('emits Pino numeric level from structured() as well', () => {
    logger.structured('error', 'Structured failure', { route: '/demo' })

    expect(errorSpy).toHaveBeenCalledTimes(1)
    const parsed = JSON.parse(errorSpy.mock.calls[0][0] as string)
    expect(parsed.level).toBe(50)
    expect(parsed.msg).toBe('Structured failure')
    expect(parsed.environment).toBe('server')
    expect(parsed.route).toBe('/demo')
  })

  it('keeps human-readable output in local development', () => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'development'
    logger.warn('Dev warning', { slug: 'demo' })

    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy.mock.calls[0][0]).toContain('[SERVER] [WARN]')
  })
})
