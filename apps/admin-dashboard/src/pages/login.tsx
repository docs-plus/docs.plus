import Head from 'next/head'
import { useState } from 'react'
import { FcGoogle } from 'react-icons/fc'
import { LuCircleAlert, LuLayoutDashboard } from 'react-icons/lu'

import { supabase } from '@/lib/supabase'

export default function LoginPage() {
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleGoogleLogin = async () => {
    setLoading(true)
    setError('')

    try {
      const { error: authError } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/`
        }
      })

      if (authError) {
        setError(authError.message)
        setLoading(false)
      }
    } catch {
      setError('An unexpected error occurred.')
      setLoading(false)
    }
  }

  return (
    <>
      <Head>
        <title>Sign in | docs.plus Admin</title>
      </Head>

      <div className="bg-base-200 flex min-h-screen items-center justify-center px-4">
        <div className="card bg-base-100 border-base-300 w-full max-w-96 border">
          <div className="card-body">
            <div className="mb-2 flex items-center justify-center gap-2">
              <LuLayoutDashboard className="text-base-content/70 h-7 w-7" aria-hidden />
              <h1 className="text-2xl font-bold">docs.plus</h1>
            </div>
            <p className="text-base-content/60 text-meta mb-6 text-center">Admin Dashboard</p>

            {error && (
              <div role="alert" className="alert alert-error alert-soft mb-4 py-2 text-sm">
                <LuCircleAlert className="h-4 w-4 shrink-0" aria-hidden />
                <span>{error}</span>
              </div>
            )}

            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={loading}
              className="btn btn-outline w-full gap-3">
              {loading ? (
                <span className="loading loading-spinner loading-sm" />
              ) : (
                <>
                  <FcGoogle className="h-5 w-5" aria-hidden />
                  Sign in with Google
                </>
              )}
            </button>

            <p className="text-base-content/60 text-meta mt-6 text-center">
              Only authorized administrators can access this dashboard.
            </p>
          </div>
        </div>
      </div>
    </>
  )
}
