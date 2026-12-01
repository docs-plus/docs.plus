type LogLevel = 'debug' | 'info' | 'warn' | 'error'

interface LogContext {
  [key: string]: unknown
}

const PINO_LEVEL: Record<LogLevel, number> = {
  debug: 20,
  info: 30,
  warn: 40,
  error: 50
}

const MAX_SERIALIZE_DEPTH = 6

function serializeRecord(
  record: Record<string, unknown>,
  seen: WeakSet<object>,
  includeStack: boolean,
  depth: number
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, prop] of Object.entries(record)) {
    if (prop === undefined || typeof prop === 'function' || typeof prop === 'symbol') continue
    out[key] = serializeValue(prop, seen, includeStack, depth + 1)
  }
  return out
}

function serializeValue(
  value: unknown,
  seen: WeakSet<object>,
  includeStack: boolean,
  depth = 0
): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'bigint') return value.toString()
  if (typeof value !== 'object') return value
  if (depth >= MAX_SERIALIZE_DEPTH) return '[MaxDepth]'
  if (seen.has(value)) return '[Circular]'

  seen.add(value)
  try {
    if (value instanceof Error) {
      const out: Record<string, unknown> = {
        name: value.name,
        message: value.message
      }
      if (includeStack && value.stack) out.stack = value.stack
      if ('cause' in value && value.cause !== undefined) {
        out.cause = serializeValue(value.cause, seen, includeStack, depth + 1)
      }
      for (const [key, prop] of Object.entries(value)) {
        if (key in out) continue
        out[key] = serializeValue(prop, seen, includeStack, depth + 1)
      }
      return out
    }

    if (Array.isArray(value)) {
      return value.map((item) => serializeValue(item, seen, includeStack, depth + 1))
    }

    return serializeRecord(value as Record<string, unknown>, seen, includeStack, depth)
  } finally {
    seen.delete(value)
  }
}

function formatJsonLog(
  level: LogLevel,
  message: string,
  includeStack: boolean,
  context?: LogContext,
  error?: unknown,
  indent?: number
): string {
  const time = new Date().toISOString()
  const pinoLevel = PINO_LEVEL[level]
  try {
    const seen = new WeakSet<object>()
    const safeContext = context ? serializeRecord(context, seen, includeStack, 0) : {}
    // Core Pino fields come after context so a caller key named `level` or `msg`
    // cannot overwrite the numeric level Alloy extracts for Loki alerts (#711).
    const entry: Record<string, unknown> = {
      ...safeContext,
      level: pinoLevel,
      time,
      msg: message
    }
    if (error !== undefined) {
      entry.err = serializeValue(error, seen, includeStack)
    }
    return JSON.stringify(entry, null, indent)
  } catch {
    return JSON.stringify({ level: pinoLevel, time, msg: message }, null, indent)
  }
}

class Logger {
  private get isDevelopment(): boolean {
    return process.env.NODE_ENV === 'development'
  }

  private get isClient(): boolean {
    return typeof window !== 'undefined'
  }

  private get useServerJson(): boolean {
    return !this.isClient && !this.isDevelopment
  }

  private formatMessage(level: LogLevel, message: string): string {
    const timestamp = new Date().toISOString()
    const prefix = this.isClient ? '[CLIENT]' : '[SERVER]'
    return `${prefix} [${level.toUpperCase()}] ${timestamp} - ${message}`
  }

  private shouldLog(level: LogLevel): boolean {
    return this.isDevelopment || (level !== 'debug' && level !== 'info')
  }

  private writeServerJson(
    level: LogLevel,
    message: string,
    context?: LogContext,
    error?: unknown
  ): void {
    console[level](formatJsonLog(level, message, this.isDevelopment, context, error))
  }

  private emit(level: Exclude<LogLevel, 'error'>, message: string, context?: LogContext): void {
    if (!this.shouldLog(level)) return
    if (this.useServerJson) {
      this.writeServerJson(level, message, context)
      return
    }
    console[level](this.formatMessage(level, message), context || '')
  }

  debug(message: string, context?: LogContext): void {
    this.emit('debug', message, context)
  }

  info(message: string, context?: LogContext): void {
    this.emit('info', message, context)
  }

  warn(message: string, context?: LogContext): void {
    this.emit('warn', message, context)
  }

  error(message: string, error?: Error | unknown, context?: LogContext): void {
    if (this.useServerJson) {
      this.writeServerJson('error', message, context, error)
      return
    }

    const formatted = this.formatMessage('error', message)
    if (error instanceof Error) {
      console.error(formatted, {
        error: {
          name: error.name,
          message: error.message,
          stack: this.isDevelopment ? error.stack : undefined
        },
        ...context
      })
    } else {
      console.error(formatted, error, context || '')
    }
  }

  structured(level: LogLevel, message: string, context?: LogContext): void {
    if (!this.shouldLog(level)) return

    const line = formatJsonLog(
      level,
      message,
      this.isDevelopment,
      { ...context, environment: this.isClient ? 'client' : 'server' },
      undefined,
      this.isDevelopment ? 2 : undefined
    )
    const sink = level === 'error' || level === 'warn' ? console[level] : console.log
    sink(line)
  }
}

export const logger = new Logger()

export type { LogContext, LogLevel }
