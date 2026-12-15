'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'

/** The pages, grouped for the phone menu. The desktop bar lists them in this order. */
const navGroups = [
  { label: 'Draft', items: [
    { href: '/', label: 'Dashboard' },
    { href: '/rankings', label: 'Rankings' },
    { href: '/draft', label: 'Draft Board' },
    { href: '/keepers', label: 'Keepers' },
    { href: '/keepers/lab', label: 'Keeper Lab' },
  ] },
  { label: 'Season', items: [
    { href: '/waivers', label: 'Waivers' },
    { href: '/trades', label: 'Trades' },
    { href: '/start-sit', label: 'Start/Sit' },
    { href: '/matchup', label: 'Matchup' },
    { href: '/playoff-odds', label: 'Playoff Odds' },
    { href: '/performance', label: 'Performance' },
  ] },
  { label: 'More', items: [
    { href: '/players', label: 'Player Search' },
    { href: '/leagues', label: 'Leagues' },
    { href: '/settings', label: 'Settings' },
  ] },
]

const navItems = navGroups.flatMap((g) => g.items)

/** The nav item for a path: the longest href that is the path or a parent of it. */
export function activeHref(pathname: string): string | null {
  let best: string | null = null
  for (const { href } of navItems) {
    const matches = href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(href + '/')
    if (matches && (best === null || href.length > best.length)) best = href
  }
  return best
}

export default function Navigation() {
  const pathname = usePathname()
  const active = activeHref(pathname ?? '')
  const [open, setOpen] = useState(false)
  const current = navItems.find((item) => item.href === active)

  // Close the phone menu on navigation, and with Escape.
  useEffect(() => setOpen(false), [pathname])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <nav className="bg-[#0d1117] border-b border-white/[0.06] relative z-40">
      <div className="max-w-[90rem] mx-auto px-4 sm:px-6">
        <div className="flex items-center h-12 gap-4">
          <Link href="/" className="flex items-center gap-1.5 min-h-10 text-base min-[1366px]:text-sm font-bold text-white tracking-tight shrink-0">
            <span className="text-blue-500">&#9670;</span> Fantasy Baseball
          </Link>

          {/* Desktop: every page in one row. */}
          <div className="hidden min-[1366px]:flex min-w-0 items-center gap-0 overflow-x-auto [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
            {navItems.map((item) => {
              const isActive = item.href === active
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={isActive ? 'page' : undefined}
                  className={`px-2 py-1.5 rounded-md text-sm font-medium whitespace-nowrap transition-colors shrink-0 ${
                    isActive
                      ? 'text-white bg-white/10'
                      : 'text-gray-400 hover:text-gray-200'
                  }`}
                >
                  {item.label}
                </Link>
              )
            })}
          </div>

          {/* Phones and tablets: the current page and a menu button. */}
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls="nav-menu"
            className="min-[1366px]:hidden ml-auto flex items-center gap-2 min-h-10 px-3 rounded-md border border-white/15 text-sm text-gray-200"
          >
            <span className="max-w-[9rem] truncate">{current?.label ?? 'Menu'}</span>
            <svg aria-hidden viewBox="0 0 20 20" className="size-5" fill="currentColor">
              {open
                ? <path d="M5.3 4.3 10 9l4.7-4.7 1 1L11 10l4.7 4.7-1 1L10 11l-4.7 4.7-1-1L9 10 4.3 5.3z" />
                : <path d="M3 5h14v1.5H3zm0 4.25h14v1.5H3zM3 13.5h14V15H3z" />}
            </svg>
            <span className="sr-only">{open ? 'Close menu' : 'Open menu'}</span>
          </button>
        </div>
      </div>

      {open && (
        <div id="nav-menu" className="min-[1366px]:hidden absolute inset-x-0 top-full border-b border-white/10 bg-[#0d1117] shadow-2xl max-h-[calc(100dvh-3rem)] overflow-y-auto">
          <div className="px-4 py-3 grid grid-cols-1 sm:grid-cols-3 gap-x-6">
            {navGroups.map((group) => (
              <div key={group.label} className="py-2">
                <div className="px-3 pb-1 text-xs font-semibold uppercase tracking-wider text-gray-500">{group.label}</div>
                {group.items.map((item) => {
                  const isActive = item.href === active
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => setOpen(false)}
                      className={`flex items-center min-h-11 px-3 rounded-md text-base ${
                        isActive ? 'text-white bg-white/10 font-medium' : 'text-gray-300 hover:bg-white/5'
                      }`}
                    >
                      {item.label}
                    </Link>
                  )
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </nav>
  )
}
