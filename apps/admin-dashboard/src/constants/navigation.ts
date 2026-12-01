import type { IconType } from 'react-icons'
import { LuBell, LuFileText, LuLayoutDashboard, LuPlug, LuUsers } from 'react-icons/lu'

export interface NavItem {
  href: string
  label: string
  icon: IconType
}

/** Five flat domains matching the core product entities. */
export const navItems: NavItem[] = [
  { href: '/', label: 'Overview', icon: LuLayoutDashboard },
  { href: '/users', label: 'Users', icon: LuUsers },
  { href: '/documents', label: 'Documents', icon: LuFileText },
  { href: '/delivery', label: 'Delivery', icon: LuBell },
  { href: '/mcp', label: 'MCP', icon: LuPlug }
]
