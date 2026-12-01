import { type ReactNode, useState } from 'react'
import { LuMenu } from 'react-icons/lu'

import { MobileMenu } from './MobileMenu'
import { Sidebar } from './Sidebar'
import { ThemeToggle } from './ThemeToggle'

interface AdminLayoutProps {
  children: ReactNode
}

export function AdminLayout({ children }: AdminLayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

  return (
    <div className="flex min-h-screen bg-[var(--pad-well)]">
      <div className="hidden lg:block">
        <Sidebar />
      </div>

      <MobileMenu isOpen={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)} />

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="border-base-300 bg-base-100 flex items-center justify-between border-b px-3 py-2 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="btn btn-ghost btn-square min-h-11 min-w-11"
            aria-label="Open navigation menu">
            <LuMenu className="h-5 w-5" aria-hidden />
          </button>
          <span className="text-sm font-bold">docs.plus Admin</span>
          <ThemeToggle />
        </div>

        <main className="flex-1 overflow-x-clip">{children}</main>
      </div>
    </div>
  )
}
