import Head from 'next/head'
import Link from 'next/link'
import { LuShieldX } from 'react-icons/lu'

import { adminSession } from '@/services/adminSession'

export default function UnauthorizedPage() {
  const handleSignOut = async () => {
    await adminSession.signOut()
  }

  return (
    <>
      <Head>
        <title>Access Denied | docs.plus Admin</title>
      </Head>

      <div className="bg-base-200 flex min-h-screen items-center justify-center">
        <div className="max-w-md px-4 text-center">
          <LuShieldX className="mx-auto mb-6 h-16 w-16 text-[var(--error-ink)]" aria-hidden />
          <h1 className="mb-3 text-2xl font-bold">Access Denied</h1>
          <p className="text-base-content/70 mb-6 text-sm">
            Your account does not have administrator access. Sign out or switch accounts.
          </p>
          <div className="flex justify-center gap-3">
            <button type="button" onClick={handleSignOut} className="btn btn-outline">
              Sign out
            </button>
            <Link href="/login" className="btn btn-primary">
              Try another account
            </Link>
          </div>
        </div>
      </div>
    </>
  )
}
