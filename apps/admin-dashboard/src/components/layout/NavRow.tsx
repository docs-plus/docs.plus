import { clsx } from 'clsx'
import Link from 'next/link'
import { useRouter } from 'next/router'
import type { IconType } from 'react-icons'
import { LuExternalLink, LuLayoutDashboard, LuLogOut } from 'react-icons/lu'

import { EXTERNAL_OPS_LINKS } from '@/constants/config'
import { type NavItem, navItems } from '@/constants/navigation'
import { adminSession } from '@/services/adminSession'

import { ThemeToggle } from './ThemeToggle'

interface NavRowProps {
  icon: IconType
  label: string
  href?: string
  active?: boolean
  onClick?: () => void
}

function isRouteActive(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/'
  return pathname === href || pathname.startsWith(`${href}/`)
}

export function NavRow({ icon: Icon, label, href, active = false, onClick }: NavRowProps) {
  const className = clsx(
    'rounded-field flex min-h-10 w-full items-center gap-2.5 px-3 py-2 text-left text-sm font-medium transition-colors',
    active
      ? 'bg-primary text-primary-content'
      : 'text-base-content/85 hover:bg-base-300/70 hover:text-base-content'
  )
  const content = (
    <>
      <Icon className="h-4 w-4 shrink-0" aria-hidden />
      <span>{label}</span>
    </>
  )

  if (href) {
    return (
      <Link
        href={href}
        onClick={onClick}
        className={className}
        aria-current={active ? 'page' : undefined}>
        {content}
      </Link>
    )
  }

  return (
    <button type="button" onClick={onClick} className={className}>
      {content}
    </button>
  )
}

export function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useRouter()

  return (
    <nav aria-label="Admin sections" className="flex-1 space-y-1 overflow-y-auto p-3">
      {navItems.map((item: NavItem) => (
        <NavRow
          key={item.href}
          href={item.href}
          icon={item.icon}
          label={item.label}
          active={isRouteActive(pathname, item.href)}
          onClick={onNavigate}
        />
      ))}
    </nav>
  )
}

export function NavBrand({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Link href="/" className="flex items-center gap-2" onClick={onNavigate}>
      <LuLayoutDashboard className="text-base-content/75 h-5 w-5" aria-hidden />
      <span className="text-base font-bold tracking-tight">docs.plus</span>
      <span className="badge badge-xs badge-primary font-medium">Admin</span>
    </Link>
  )
}

export function NavFooter({ hideThemeToggle = false }: { hideThemeToggle?: boolean }) {
  const router = useRouter()

  const handleSignOut = async () => {
    await adminSession.signOut()
    void router.push('/login')
  }

  return (
    <div className="border-base-300 space-y-2 border-t p-3">
      {EXTERNAL_OPS_LINKS.length > 0 && (
        <div className="space-y-0.5 pb-1">
          <div className="text-base-content/55 text-meta px-3 pb-1 text-xs font-medium">
            Telemetry
          </div>
          {EXTERNAL_OPS_LINKS.map((link) => (
            <a
              key={link.label}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-field text-base-content/75 hover:bg-base-300/70 hover:text-base-content flex items-center justify-between px-3 py-1.5 text-xs font-medium transition-colors">
              <span>{link.label}</span>
              <LuExternalLink className="h-3.5 w-3.5 opacity-60" aria-hidden />
            </a>
          ))}
        </div>
      )}

      {!hideThemeToggle && (
        <div className="flex items-center justify-between px-3 py-1">
          <span className="text-base-content/70 text-meta">Theme</span>
          <ThemeToggle />
        </div>
      )}

      <NavRow icon={LuLogOut} label="Sign out" onClick={handleSignOut} />
    </div>
  )
}
