import { LuMoon, LuSun } from 'react-icons/lu'

import { useAdminTheme } from '@/lib/adminTheme'

export function ThemeToggle() {
  const { theme, hydrated, toggleTheme } = useAdminTheme()
  const isDark = theme === 'docsplus-dark'

  return (
    <button
      type="button"
      onClick={toggleTheme}
      disabled={!hydrated}
      className="btn btn-ghost btn-sm btn-square"
      aria-label={
        hydrated ? (isDark ? 'Switch to light mode' : 'Switch to dark mode') : 'Toggle color theme'
      }>
      {!hydrated ? (
        <span className="h-5 w-5" aria-hidden />
      ) : isDark ? (
        <LuSun className="h-5 w-5" aria-hidden />
      ) : (
        <LuMoon className="h-5 w-5" aria-hidden />
      )}
    </button>
  )
}
