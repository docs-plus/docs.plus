import type { Session, User } from '@supabase/supabase-js'
import { useQueryClient } from '@tanstack/react-query'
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
import { adminSession, isTransientAuthError, PUBLIC_PAGES } from '@/services/adminSession'
import { logError } from '@/utils/logger'

export { PUBLIC_PAGES }

export interface AdminAuthContextValue {
  user: User | null
  accessToken: string | null
  loading: boolean
  isAdmin: boolean
  authError: string | null
  retryAuth: () => void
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
  const queryClient = useQueryClient()
  const [user, setUser] = useState<User | null>(null)
  const [accessToken, setAccessToken] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [isAdmin, setIsAdmin] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [checkNonce, setCheckNonce] = useState(0)

  const isVerifiedRef = useRef(false)
  const verifyRunIdRef = useRef(0)
  const pendingRedirectRef = useRef<string | null>(null)

  const clearAuthState = useCallback(() => {
    isVerifiedRef.current = false
    setUser(null)
    setAccessToken(null)
    setIsAdmin(false)
    setAuthError(null)
    setLoading(false)
  }, [])

  const verifyAdminUser = useCallback(
    async (session: Session | null, checkRevocation: boolean) => {
      const runId = ++verifyRunIdRef.current
      setAuthError(null)

      const outcome = await adminSession.verifyAdmin(session, { checkRevocation })
      if (verifyRunIdRef.current !== runId) return

      switch (outcome.kind) {
        case 'ok':
          isVerifiedRef.current = true
          setUser(outcome.user)
          setAccessToken(outcome.accessToken)
          setIsAdmin(true)
          setAuthError(null)
          setLoading(false)
          if (Router.pathname === '/login') void Router.replace('/')
          return
        case 'unauthenticated':
          clearAuthState()
          if (!PUBLIC_PAGES.has(Router.pathname)) void Router.replace('/login')
          return
        case 'unauthorized':
          clearAuthState()
          if (Router.pathname !== '/unauthorized') void Router.replace('/unauthorized')
          return
        case 'transient':
          setAuthError(outcome.message)
          setLoading(false)
          return
      }
    },
    [clearAuthState]
  )

  // Register global 401/403 auth-gate recovery handler.
  useEffect(() => {
    return adminSession.onAuthFailure((status) => {
      verifyRunIdRef.current += 1
      clearAuthState()
      queryClient.clear()
      const target = status === 401 ? '/login' : '/unauthorized'
      if (!PUBLIC_PAGES.has(Router.pathname) && pendingRedirectRef.current !== target) {
        pendingRedirectRef.current = target
        void Router.replace(target).finally(() => {
          pendingRedirectRef.current = null
        })
      }
    })
  }, [clearAuthState, queryClient])

  // Initial check + retry trigger (skips public routes).
  useEffect(() => {
    if (!router.isReady) return
    if (PUBLIC_PAGES.has(router.pathname)) {
      setLoading(false)
      setAuthError(null)
      return
    }
    if (isVerifiedRef.current) {
      setLoading(false)
      return
    }

    let cancelled = false
    setLoading(true)

    supabase.auth
      .getSession()
      .then(({ data: { session }, error }) => {
        if (cancelled) return
        if (error && isTransientAuthError(error)) {
          logError('Transient session load failure:', error)
          setAuthError('Could not verify your session right now. Check your connection and retry.')
          setLoading(false)
          return
        }
        void verifyAdminUser(session, true)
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
      adminSession.syncSession(session)

      if (event === 'SIGNED_OUT') {
        verifyRunIdRef.current += 1
        clearAuthState()
        queryClient.clear()
        if (Router.pathname !== '/login') {
          void Router.replace('/login')
        }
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
  }, [clearAuthState, queryClient, verifyAdminUser])

  const retryAuth = useCallback(() => {
    verifyRunIdRef.current += 1
    isVerifiedRef.current = false
    adminSession.resetVerification()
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
