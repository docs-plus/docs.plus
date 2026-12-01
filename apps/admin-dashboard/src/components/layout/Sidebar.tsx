import { NavBrand, NavFooter, NavLinks } from './NavRow'

export function Sidebar() {
  return (
    <aside className="bg-base-100 border-base-300 sticky top-0 flex h-screen w-56 flex-col border-r">
      <div className="border-base-300 border-b px-4 py-4">
        <NavBrand />
      </div>

      <NavLinks />

      <NavFooter />
    </aside>
  )
}
