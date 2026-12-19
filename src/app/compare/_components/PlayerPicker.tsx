'use client'
import { useState, useEffect } from 'react'
import { PlayerPhoto } from '@/components/PlayerPhoto'

export interface PlayerResult {
  id: number
  fullName: string
  primaryPosition?: { name?: string; abbreviation?: string }
}

export default function PlayerPicker({
  onAdd,
}: { onAdd: (p: PlayerResult) => void }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState<PlayerResult[]>([])
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (q.length < 2) { setResults([]); return }
    const t = setTimeout(() => {
      fetch(`/api/players/search?name=${encodeURIComponent(q)}`)
        .then((r) => r.json())
        .then((d) => {
          setResults(d.players || [])
          setOpen(true)
        })
        .catch(() => {})
    }, 250)
    return () => clearTimeout(t)
  }, [q])

  return (
    <div className="relative">
      <input
        type="text"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onFocus={() => results.length && setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder="Add player..."
        className="bg-surface border border-line-strong rounded-sm px-3 py-2 w-64 text-sm text-white placeholder-fg-subtle"
      />
      {open && results.length > 0 && (
        <ul className="absolute mt-1 bg-raised border border-line-strong rounded-sm shadow-lg z-10 w-64 max-h-72 overflow-y-auto">
          {results.slice(0, 12).map((p) => (
            <li
              key={p.id}
              onMouseDown={() => { onAdd(p); setQ(''); setResults([]); setOpen(false) }}
              className="flex items-center gap-2 px-3 py-2 hover:bg-hover cursor-pointer text-sm"
            >
              <PlayerPhoto player={{ name: p.fullName, position: p.primaryPosition?.abbreviation }} size="sm" />
              <span className="text-white">{p.fullName}</span>
              <span className="text-xs text-fg-muted">
                {p.primaryPosition?.abbreviation ?? p.primaryPosition?.name ?? ''}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
