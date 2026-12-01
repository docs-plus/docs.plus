import type { Session, User } from '@supabase/supabase-js'
import Router, { useRouter } from 'next/router'
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react'

import { supabase } from '@/lib/supabase'
import { logError } from '@/utils/logger'

export interface AdminAuthContextValue {
  user: User | null
  accessToken: string | null
  loading: boolean
  isAdmin: boolean
  authError: string | null
  retryAuth: () => void
}

const PUBLIC_PAGES = new Set(['/login', '/unauthorized', '/_error'])

let cachedAccessToken: string | null = null
let cachedTokenExpiresAt = 0

/** Fast token accessor for fetchApi; avoids calling supabase.auth.getSession() on every request. */
export async function getValidAccessToken(): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  if (cachedAccessToken && cachedTokenExpiresAt - nowSec > 30) {
    return cachedAccessToken
  }
  const {
    data: { session }
  } = await supabase.auth.getSession()

  if (!session?.access_token) {
    cachedAccessToken = null
    cachedTokenExpiresAt = 0
    throw new Error('Not authenticated')
  }

  cachedAccessToken = session.access_token
  cachedTokenExpiresAt = session.expires_at ?? nowSec + 300
  return session.access_token
}

function syncTokenCache(session: Session | null) {
  if (session?.access_token) {
    cachedAccessToken = session.access_token
    cachedTokenExpiresAt = session.expires_at ?? Math.floor(Date.now() / 1000) + 300
  } else {
    cachedAccessToken = null
    cachedTokenExpiresAt = 0
  }
}

const AdminAuthContext = createContext<AdminAuthContextValue>({
  user: null,
  accessToken: null,
  loading: true,
  isAdmin: false,
  authError: null,
  retryAuth: () => {}
})

export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter()
  const [user, setUser] = useState<User | null>(null)
  const [accessToken, setAccessToken] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [isAdmin, setIsAdmin] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [checkNonce, setCheckNonce] = useState(0)

  // Track which user id has already passed is_admin in this session so tab-refocus SIGNED_IN
  // events do not trigger duplicate RPCs or kick the admin on transient network blips.
  const verifiedAdminUserIdRef = useRef<string | null>(null)
  const inFlightRef = useRef(false)

  const verifyAdminUser = useCallback(async (session: Session | null, isInitialBoot: boolean) => {
    syncTokenCache(session)
    const authUser = session?.user ?? null

    if (!authUser) {
      verifiedAdminUserIdRef.current = null
      setUser(null)
      setAccessToken(null)
      setIsAdmin(false)
      setAuthError(null)
      setLoading(false)
      if (!PUBLIC_PAGES.has(Router.pathname)) {
        Router.replace('/login')
      }
      return
    }

    // Already verified this exact user id in this tab; just refresh the token.
    if (verifiedAdminUserIdRef.current === authUser.id) {
      setUser(authUser)
      setAccessToken(session?.access_token ?? null)
      setIsAdmin(true)
      setAuthError(null)
      setLoading(false)
      if (Router.pathname === '/login') Router.replace('/')
      return
    }

    if (inFlightRef.current) return
    inFlightRef.current = true
    setAuthError(null)

    try {
      // Background server check on initial boot confirms session was not revoked.
      if (isInitialBoot) {
        const {
          data: { user: freshUser },
          error: userErr
        } = await supabase.auth.getUser()
        if (userErr || !freshUser) {
          syncTokenCache(null)
          verifiedAdminUserIdRef.current = null
          setUser(null)
          setAccessToken(null)
          setIsAdmin(false)
          if (!PUBLIC_PAGES.has(Router.pathname)) Router.replace('/login')
          return
        }
      }

      const { data: isAdminResult, error } = await supabase.rpc('is_admin', {
        check_user_id: authUser.id
      })

      if (error) {
        logError('Failed to verify admin status:', error)
        setAuthError('Could not verify admin access right now. Check your connection and retry.')
        return
      }

      if (!isAdminResult) {
        verifiedAdminUserIdRef.current = null
        setUser(null)
        setAccessToken(null)
        setIsAdmin(false)
        Router.replace('/unauthorized')
        return
      }

      verifiedAdminUserIdRef.current = authUser.id
      setUser(authUser)
      setAccessToken(session?.access_token ?? null)
      setIsAdmin(true)
      setAuthError(null)
      if (Router.pathname === '/login') Router.replace('/')
    } catch (error) {
      logError('Auth verification failed:', error)
      setAuthError('Authentication check failed. Check your connection and retry.')
    } finally {
      inFlightRef.current = false
      setLoading(false)
    }
  }, [])

  // Initial check + retry trigger (skips public routes).
  useEffect(() => {
    if (!router.isReady) return
    if (PUBLIC_PAGES.has(router.pathname)) {
      setLoading(false)
      setAuthError(null)
      return
    }
    if (verifiedAdminUserIdRef.current) {
      setLoading(false)
      return
    }

    let cancelled = false
    setLoading(true)

    supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        if (!cancelled) void verifyAdminUser(session, true)
      })
      .catch((err) => {
        if (!cancelled) {
          logError('Failed to read session:', err)
          setAuthError('Could not read your session. Retry.')
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [router.isReady, router.pathname, checkNonce, verifyAdminUser])

  // Subscribe once to Supabase auth events.
  useEffect(() => {
    const {
      data: { subscription }
    } = supabase.auth.onAuthStateChange((event, session) => {
      syncTokenCache(session)

      if (event === 'SIGNED_OUT') {
        verifiedAdminUserIdRef.current = null
        setUser(null)
        setAccessToken(null)
        setIsAdmin(false)
        setAuthError(null)
        setLoading(false)
        Router.replace('/login')
        return
      }

      if (event === 'TOKEN_REFRESHED' && session) {
        setAccessToken(session.access_token)
        if (session.user) setUser(session.user)
        return
      }

      if (event === 'SIGNED_IN' && session?.user) {
        void verifyAdminUser(session, false)
      }
    })

    return () => subscription.unsubscribe()
  }, [verifyAdminUser])

  const retryAuth = useCallback(() => {
    verifiedAdminUserIdRef.current = null
    setCheckNonce((n) => n + 1)
  }, [])

  return (
    <AdminAuthContext.Provider
      value={{ user, accessToken, loading, isAdmin, authError, retryAuth }}>
      {children}
    </AdminAuthContext.Provider>
  )
}

export function useAdminAuth(): AdminAuthContextValue {
  return useContext(AdminAuthContext)
}
