import type { Context } from 'hono'

import type { PrismaClient } from '../generated/prisma/client'
import type { SupabaseUser } from '../lib/auth'
import type { RedisClient } from './redis.types'

export interface AdminAuditMeta {
  action: string
  targetType?: string
  targetId?: string
  count?: number
  diff?: Record<string, unknown>
  reason?: string
}

declare module 'hono' {
  interface ContextVariableMap {
    prisma: PrismaClient
    redis: RedisClient | null
    /** Verified Supabase subject. Set by requireUser/adminAuth; absent on optionalUser routes. */
    userId?: string
    /** Verified Supabase user. Set by requireUser/adminAuth; absent on optionalUser routes. */
    user?: SupabaseUser
    /** Set by requireServiceRoleOrUser when the caller presented the service-role key. */
    serviceRole?: boolean
    /** Set by hono's requestId middleware. Hono 4.13 types this as always present. */
    requestId: string
    /** Set by optionalUser when a token was present but Supabase Auth was unreachable. */
    authUnavailable?: boolean
    /** Structured audit context attached by mutating admin handlers for Loki logging. */
    adminAudit?: AdminAuditMeta
  }
}

export type AppContext = Context<{
  Variables: {
    prisma: PrismaClient
    redis: RedisClient | null
    userId?: string
    user?: SupabaseUser
    serviceRole?: boolean
    authUnavailable?: boolean
    adminAudit?: AdminAuditMeta
  }
}>
