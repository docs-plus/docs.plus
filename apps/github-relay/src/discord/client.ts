import type { DiscordTransport, DiscordV2Payload } from '../types.ts'
import { IS_COMPONENTS_V2_FLAG } from './renderer.ts'

export const DISCORD_API_BASE = 'https://discord.com/api/v10'
const MAX_ATTEMPTS = 4
const FETCH_TIMEOUT_MS = 15_000
const DISCORD_USER_AGENT = 'docsplus-github-relay (https://docs.plus, 1.0)'

export class DiscordApiError extends Error {
  readonly status: number
  readonly body: string
  readonly retryable: boolean

  constructor(method: string, status: number, body: string) {
    super(`Discord ${method} failed (${status}): ${body}`)
    this.name = 'DiscordApiError'
    this.status = status
    this.body = body
    this.retryable = status === 429 || status >= 500
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function clampRetryMs(seconds: number): number {
  const safeSec = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 30) : 5
  const jitter = Math.floor(Math.random() * 150) + 50
  return Math.round(safeSec * 1000) + jitter
}

export async function discordRequestWithRetry(params: {
  botToken: string
  method: 'GET' | 'POST' | 'PATCH'
  url: string
  body?: DiscordV2Payload
  maxAttempts?: number
  backoffBaseMs?: number
}): Promise<{ ok: boolean; status: number; body: string }> {
  const maxAttempts = params.maxAttempts ?? MAX_ATTEMPTS
  const backoffBaseMs = params.backoffBaseMs ?? 500
  const jsonBody = params.body ? JSON.stringify(params.body) : undefined

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let resp: Response
    try {
      const headers: Record<string, string> = {
        Authorization: `Bot ${params.botToken}`,
        'User-Agent': DISCORD_USER_AGENT
      }
      if (jsonBody !== undefined) {
        headers['Content-Type'] = 'application/json'
      }
      resp = await fetch(params.url, {
        method: params.method,
        headers,
        ...(jsonBody !== undefined ? { body: jsonBody } : {}),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      })
    } catch (err) {
      if (attempt === maxAttempts) throw err
      if (backoffBaseMs > 0) await sleep(backoffBaseMs * Math.pow(3, attempt - 1))
      continue
    }

    const text = await resp.text()
    if (resp.ok) {
      return { ok: true, status: resp.status, body: text }
    }

    if (resp.status === 404) {
      return { ok: false, status: 404, body: text }
    }

    if (resp.status === 429 && attempt < maxAttempts) {
      let retryAfterSec = 5
      try {
        const data = JSON.parse(text) as { retry_after?: number }
        if (typeof data.retry_after === 'number') retryAfterSec = data.retry_after
      } catch {
        const headerVal = Number(resp.headers.get('retry-after'))
        if (Number.isFinite(headerVal) && headerVal > 0) retryAfterSec = headerVal
      }
      if (backoffBaseMs > 0) await sleep(clampRetryMs(retryAfterSec))
      continue
    }

    if (resp.status >= 500 && attempt < maxAttempts) {
      if (backoffBaseMs > 0) await sleep(backoffBaseMs * Math.pow(3, attempt - 1))
      continue
    }

    return { ok: false, status: resp.status, body: text }
  }

  throw new Error('Exhausted Discord retry attempts')
}

export class DiscordHttpClient implements DiscordTransport {
  private readonly botToken: string

  constructor(botToken: string) {
    this.botToken = botToken
  }

  async sendMessage(channelId: string, payload: DiscordV2Payload): Promise<{ id: string }> {
    const res = await discordRequestWithRetry({
      botToken: this.botToken,
      method: 'POST',
      url: `${DISCORD_API_BASE}/channels/${channelId}/messages`,
      body: payload
    })
    if (!res.ok) {
      throw new DiscordApiError('POST', res.status, res.body)
    }
    const parsed = JSON.parse(res.body) as { id?: string }
    if (!parsed.id) {
      throw new Error('Discord POST returned 2xx without message id')
    }
    return { id: parsed.id }
  }

  async editMessage(
    channelId: string,
    messageId: string,
    payload: DiscordV2Payload
  ): Promise<{ id: string } | { notFound: true }> {
    // Discord PATCH rejects message_reference and toggling SUPPRESS_NOTIFICATIONS.
    const editPayload: DiscordV2Payload = {
      flags: IS_COMPONENTS_V2_FLAG,
      components: payload.components,
      allowed_mentions: payload.allowed_mentions
    }
    const res = await discordRequestWithRetry({
      botToken: this.botToken,
      method: 'PATCH',
      url: `${DISCORD_API_BASE}/channels/${channelId}/messages/${messageId}`,
      body: editPayload
    })
    if (res.status === 404) {
      return { notFound: true }
    }
    if (!res.ok) {
      throw new DiscordApiError('PATCH', res.status, res.body)
    }
    const parsed = JSON.parse(res.body) as { id?: string }
    return { id: parsed.id || messageId }
  }
}
