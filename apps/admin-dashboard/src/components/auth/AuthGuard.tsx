import { useRouter } from 'next/router'
import { useEffect } from 'react'
import { LuCircleAlert, LuRefreshCw } from 'react-icons/lu'

import { AdminLayout } from '@/components/layout/AdminLayout'
import { Loading } from '@/components/ui/Loading'
import { AdminAuthProvider, useAdminAuth } from '@/contexts/AdminAuthContext'
import { useUIStore } from '@/stores/uiStore'

const PUBLIC_PAGES = new Set(['/login', '/unauthorized', '/_error'])

interface AuthGuardProps {
  children: React.ReactNode
}

function AuthGate({ children }: AuthGuardProps) {
  const router = useRouter()
  const theme = useUIStore((state) => state.theme)
  const { loading, isAdmin, authError, retryAuth } = useAdminAuth()

  // Keep document theme synchronized even on /login and /unauthorized.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  if (PUBLIC_PAGES.has(router.pathname)) {
    return <>{children}</>
  }

  if (loading) {
    return <Loading className="bg-base-200 min-h-screen" />
  }

  if (authError) {
    return (
      <div className="bg-base-200 flex min-h-screen items-center justify-center p-6">
        <div className="bg-base-100 border-base-300 rounded-box w-full max-w-md space-y-4 border p-6">
          <div role="alert" className="alert alert-error alert-soft">
            <LuCircleAlert className="h-5 w-5 shrink-0" aria-hidden />
            <span className="text-sm">{authError}</span>
          </div>
          <div className="flex justify-end">
            <button type="button" onClick={retryAuth} className="btn btn-primary btn-sm gap-2">
              <LuRefreshCw className="h-4 w-4" aria-hidden />
              Retry
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (!isAdmin) {
    return null
  }

  // AdminLayout stays mounted here across page transitions so Sidebar never remounts.
  return <AdminLayout>{children}</AdminLayout>
}

export default function AuthGuard({ children }: AuthGuardProps) {
  return (
    <AdminAuthProvider>
      <AuthGate>{children}</AuthGate>
    </AdminAuthProvider>
  )
}
