import Redis, { type RedisOptions } from 'ioredis'

import { config } from '../config/env'
import type { RedisClient } from '../types'
import { redisLogger } from './logger'
import { wsRedisSubscriberReconnectsTotal } from './metrics'

// Shared BullMQ connection options (identical across the queue/email/push producers).
export const bullmqConnectionOptions = {
  maxRetriesPerRequest: null, // BullMQ requirement — allows unlimited retries
  enableReadyCheck: true,
  enableOfflineQueue: true,
  commandTimeout: config.redis.commandTimeout,
  connectTimeout: config.redis.connectTimeout,
  keepAlive: config.redis.keepAlive
}

// Worker (blocking bzpopmin) connections: commandTimeout races the block. A
// retryStrategy that ever returns null permanently kills the consumer while
// BullMQ parks its fetch loop silently and /health keeps reporting healthy
// (2026-07-14 sleep-wake incident). The fix is to retry forever, even in dev.
export const bullmqWorkerConnectionOptions = {
  ...bullmqConnectionOptions,
  commandTimeout: undefined,
  retryStrategy: (times: number) => {
    const delay = Math.min(times * 200, 5000)
    redisLogger.warn(
      { times, delay: `${delay}ms`, redis: 'bullmq-worker' },
      'Redis reconnecting...'
    )
    return delay
  }
}

const globalForRedis = globalThis as unknown as {
  redis: RedisClient | null
  redisSubscriber: RedisClient | null
  redisPublisher: RedisClient | null
}

const buildRedisConfig = (host: string, port: number, label = 'main') => {
  return {
    host,
    port,
    db: config.redis.db, // logical DB (0 default; lets tests isolate)
    password: config.redis.password,

    lazyConnect: false,
    connectTimeout: config.redis.connectTimeout,
    keepAlive: config.redis.keepAlive,

    // Production retries forever with a capped delay (Redis may restart);
    // development stops after maxRetries so a misconfigured host fails fast.
    retryStrategy: (times: number) => {
      const isProduction = config.app.env === 'production'
      const maxRetries = config.redis.maxRetries

      if (!isProduction && times > maxRetries) {
        redisLogger.error({ times, redis: label }, 'Redis max retries exceeded (dev mode)')
        return null
      }

      if (times > maxRetries) {
        redisLogger.warn(
          { times, redis: label },
          'Redis reconnecting (exceeded initial retries, will keep trying)'
        )
      }

      const maxDelay = isProduction ? 10000 : 5000
      const delay = Math.min(times * 200, maxDelay)
      redisLogger.warn({ times, delay: `${delay}ms`, redis: label }, 'Redis reconnecting...')
      return delay
    },

    enableAutoPipelining: true,
    autoPipeliningIgnoredCommands: ['ping'],

    commandTimeout: config.redis.commandTimeout,

    // On in dev and prod alike: without it, commands time out during reconnection.
    enableOfflineQueue: true,

    tls: config.redis.tls ? {} : undefined,

    reconnectOnError: (err: Error) => {
      const targetErrors = [
        'READONLY',
        'ETIMEDOUT',
        'ECONNRESET',
        'ECONNREFUSED',
        'ENOTFOUND',
        'Connection is closed'
      ]
      if (targetErrors.some((targetError) => err.message.includes(targetError))) {
        redisLogger.warn({ err: err.message, redis: label }, 'Reconnecting on error')
        return true
      }
      return false
    }
  }
}

/** Config for the SYNC Redis: Hocuspocus Y.js sync, pub/sub, and awareness. */
const getRedisConfig = () => {
  const host = process.env.REDIS_HOST
  const port = process.env.REDIS_PORT

  if (!host || !port) {
    return null
  }

  return buildRedisConfig(host, parseInt(port, 10), 'sync')
}

let redis: RedisClient | null = globalForRedis.redis ?? null

export const getRedisClient = (): RedisClient | null => {
  const config = getRedisConfig()

  if (!config) {
    if (!redis) {
      redisLogger.warn('Redis configuration not found. Redis features will be disabled.')
    }
    return null
  }

  if (!redis) {
    redisLogger.info(
      {
        host: config.host,
        port: config.port,
        lazyConnect: config.lazyConnect,
        connectTimeout: config.connectTimeout
      },
      'Creating new Redis client...'
    )

    redis = new Redis(config)

    redis.on('connect', () => {
      redisLogger.info({ host: config.host, port: config.port }, 'Redis connecting...')
    })

    redis.on('ready', () => {
      redisLogger.info({ host: config.host, port: config.port }, 'Redis ready')
    })

    redis.on('error', (err: Error) => {
      redisLogger.error({ err }, 'Redis error')
    })

    redis.on('close', () => {
      redisLogger.warn('Redis connection closed')
    })

    redis.on('reconnecting', (delay: number) => {
      redisLogger.info({ delay: `${delay}ms` }, 'Redis reconnecting...')
    })

    redis.on('end', () => {
      redisLogger.info('Redis connection ended')
    })

    // Store in global for development hot-reload
    if (process.env.NODE_ENV !== 'production') {
      globalForRedis.redis = redis
    }
  }

  return redis
}

export const waitForRedisReady = async (
  client: RedisClient,
  timeoutMs = 10000
): Promise<boolean> => {
  if (client.status === 'ready') {
    return true
  }

  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      client.off('ready', onReady)
      client.off('error', onError)
      resolve(ok)
    }

    const onReady = () => finish(true)
    const onError = (err: Error) => {
      redisLogger.error({ err }, 'Redis connection error during startup')
      finish(false)
    }

    const timeout = setTimeout(() => {
      redisLogger.error({ status: client.status }, 'Redis ready timeout - connection failed')
      finish(false)
    }, timeoutMs)

    client.once('ready', onReady)
    client.once('error', onError)
  })
}

// Dedicated subscriber client (required for pub/sub pattern)
let redisSubscriber: RedisClient | null = globalForRedis.redisSubscriber ?? null

export const getRedisSubscriber = (): RedisClient | null => {
  const config = getRedisConfig()

  if (!config) {
    return null
  }

  if (!redisSubscriber) {
    redisSubscriber = new Redis(config)

    // The first ready is the startup connect, not a reconnect. A drop logs the shared
    // 'Redis reconnecting...' warn from retryStrategy, beside 'Redis subscriber error'.
    let readyBefore = false
    redisSubscriber.on('ready', () => {
      if (readyBefore) wsRedisSubscriberReconnectsTotal.inc()
      readyBefore = true
      redisLogger.info('Redis subscriber ready')
    })

    redisSubscriber.on('error', (err: Error) => {
      redisLogger.error({ err }, 'Redis subscriber error')
    })

    // Store in global for development hot-reload
    if (process.env.NODE_ENV !== 'production') {
      globalForRedis.redisSubscriber = redisSubscriber
    }
  }

  return redisSubscriber
}

// Dedicated publisher client (recommended for pub/sub pattern)
let redisPublisher: RedisClient | null = globalForRedis.redisPublisher ?? null

export const getRedisPublisher = (): RedisClient | null => {
  const config = getRedisConfig()

  if (!config) {
    return null
  }

  if (!redisPublisher) {
    redisPublisher = new Redis(config)

    redisPublisher.on('ready', () => {
      redisLogger.info('Redis publisher ready')
    })

    redisPublisher.on('error', (err: Error) => {
      redisLogger.error({ err }, 'Redis publisher error')
    })

    // Store in global for development hot-reload
    if (process.env.NODE_ENV !== 'production') {
      globalForRedis.redisPublisher = redisPublisher
    }
  }

  return redisPublisher
}

// Track every dedicated connection (BullMQ queues/workers) so disconnectRedis()
// quits them all on SIGTERM instead of leaving sockets open until process.exit().
const trackedConnections = new Set<RedisClient>()

export const createRedisConnection = (options: Partial<RedisOptions> = {}): RedisClient | null => {
  const config = getRedisConfig()

  if (!config) {
    redisLogger.warn('Cannot create Redis sync connection: config not found')
    return null
  }

  // An explicit `commandTimeout: undefined` (worker blocking clients) must
  // disable the timeout, not fall back to the shared default.
  const commandTimeout =
    'commandTimeout' in options ? options.commandTimeout : config.commandTimeout

  const client = new Redis({
    ...config,
    ...options,
    commandTimeout
  })
  trackedConnections.add(client)
  client.once('end', () => {
    trackedConnections.delete(client)
  })
  return client
}

export const getRedisStats = () => {
  if (!redis) {
    return null
  }

  return {
    status: redis.status,
    connected: redis.status === 'ready',
    // @ts-ignore - accessing internal property for monitoring
    commandQueueLength: redis.commandQueue?.length || 0,
    // @ts-ignore
    offlineQueue: redis.offlineQueue?.length || 0
  }
}

export const checkRedisHealth = async (): Promise<boolean> => {
  const client = getRedisClient()

  if (!client) {
    return false
  }

  try {
    const result = await client.ping()
    return result === 'PONG'
  } catch (error) {
    redisLogger.error({ err: error }, 'Redis health check failed')
    return false
  }
}

/** Graceful shutdown helper; call from entry points only. */
export const disconnectRedis = async () => {
  redisLogger.info('Shutting down Redis connections...')

  const clients = [
    { name: 'main', client: redis },
    { name: 'subscriber', client: redisSubscriber },
    { name: 'publisher', client: redisPublisher }
  ]

  for (const { name, client } of clients) {
    if (client) {
      try {
        await client.quit()
        redisLogger.info({ client: name }, 'Redis client disconnected')
      } catch (error) {
        redisLogger.error({ err: error, client: name }, 'Error disconnecting Redis client')
        client.disconnect()
      }
    }
  }

  const extra = [...trackedConnections]
  trackedConnections.clear()
  await Promise.allSettled(
    extra.map(async (client) => {
      if (client.status === 'end') return
      try {
        await client.quit()
      } catch {
        client.disconnect()
      }
    })
  )

  redis = null
  redisSubscriber = null
  redisPublisher = null

  redisLogger.info('✅ Redis shutdown complete')
}

export { Redis }
