'use client'

import Link from 'next/link'
import { Diamond, Menu, X } from 'lucide-react'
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
    <nav aria-label="Main" className="bg-canvas border-b border-line relative z-40">
      <div className="max-w-[90rem] mx-auto px-4 sm:px-6">
        <div className="flex items-center h-12 gap-4">
          <Link href="/" className="flex items-center gap-2 min-h-10 text-base min-[1366px]:text-sm font-bold text-fg tracking-tight shrink-0">
            <Diamond className="size-4 text-accent-fg" fill="currentColor" aria-hidden /> Fantasy Baseball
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
                  className={`px-2 py-2 rounded-sm text-sm font-medium whitespace-nowrap transition-colors shrink-0 ${
                    isActive
                      ? 'text-fg bg-raised'
                      : 'text-fg-muted hover:text-fg'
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
            className="min-[1366px]:hidden ml-auto flex items-center gap-2 min-h-10 px-3 rounded-md border border-line-strong text-sm text-fg hover:bg-raised"
          >
            <span className="max-w-[9rem] truncate">{current?.label ?? 'Menu'}</span>
            {open ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
            <span className="sr-only">{open ? 'Close menu' : 'Open menu'}</span>
          </button>
        </div>
      </div>

      {open && (
        <div id="nav-menu" className="min-[1366px]:hidden absolute inset-x-0 top-full border-b border-line-strong bg-canvas shadow-lg max-h-[calc(100dvh-3rem)] overflow-y-auto">
          <div className="px-4 py-3 grid grid-cols-1 sm:grid-cols-3 gap-x-6">
            {navGroups.map((group) => (
              <div key={group.label} className="py-2">
                <div className="px-3 pb-1 text-xs font-semibold uppercase tracking-wider text-fg-subtle">{group.label}</div>
                {group.items.map((item) => {
                  const isActive = item.href === active
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => setOpen(false)}
                      className={`flex items-center min-h-11 px-3 rounded-sm text-base ${
                        isActive ? 'text-white bg-hover font-medium' : 'text-fg-muted hover:bg-raised'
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
