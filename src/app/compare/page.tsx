'use client'
import { useState } from 'react'
import PlayerPicker, { PlayerResult } from './_components/PlayerPicker'
import ComparisonTable, { PlayerCompare } from './_components/ComparisonTable'
import { CURRENT_SEASON } from '@/lib/season'
import { PlayerPhoto } from '@/components/PlayerPhoto'

export default function ComparePage() {
  const [selected, setSelected] = useState<PlayerResult[]>([])
  const [stats, setStats] = useState<PlayerCompare[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function refresh(players: PlayerResult[]) {
    if (!players.length) { setStats([]); return }
    setLoading(true)
    setError(null)
    try {
      const resp = await fetch('/api/compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mlb_ids: players.map((p) => p.id), season: CURRENT_SEASON }),
      })
      if (!resp.ok) {
        const d = await resp.json().catch(() => ({}))
        throw new Error(d.error || `Error ${resp.status}`)
      }
      const d = await resp.json()
      setStats(d.players || [])
    } catch (e: any) {
      setError(e.message || 'Failed to load comparison')
    } finally {
      setLoading(false)
    }
  }

  function add(p: PlayerResult) {
    if (selected.some((s) => s.id === p.id)) return
    const next = [...selected, p]
    setSelected(next)
    refresh(next)
  }

  function remove(id: number) {
    const next = selected.filter((p) => p.id !== id)
    setSelected(next)
    refresh(next)
  }

  return (
    <div className="p-6">
      <h1 className="page-title mb-4">Player Comparison</h1>
      <div className="flex gap-2 mb-4 items-center flex-wrap">
        <PlayerPicker onAdd={add} />
        {selected.map((p) => (
          <span key={p.id} className="bg-raised px-2 py-1 rounded-sm text-sm text-white flex items-center gap-2">
            <PlayerPhoto player={{ name: p.fullName, position: p.primaryPosition?.abbreviation }} size="xs" />
            {p.fullName}
            <button
              onClick={() => remove(p.id)}
              className="text-negative hover:text-red-300 font-bold"
              aria-label={`Remove ${p.fullName}`}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      {loading && <div className="text-sm text-fg-muted mb-2">Loading...</div>}
      {error && <div className="text-sm text-negative mb-2">{error}</div>}
      <ComparisonTable players={stats} />
    </div>
  )
}
