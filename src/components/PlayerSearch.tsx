'use client'

import { useState } from 'react'
import { MLBPlayer } from '@/lib/mlb-api'
import { PlayerPhoto } from '@/components/PlayerPhoto'

interface PlayerSearchProps {
  onPlayerSelect: (player: MLBPlayer) => void
}

export default function PlayerSearch({ onPlayerSelect }: PlayerSearchProps) {
  const [searchTerm, setSearchTerm] = useState('')
  const [players, setPlayers] = useState<MLBPlayer[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!searchTerm.trim()) return

    setLoading(true)
    setError(null)

    try {
      const response = await fetch(`/api/players/search?name=${encodeURIComponent(searchTerm)}`)
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to search players')
      }

      setPlayers(data.players)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="w-full max-w-2xl mx-auto">
      <form onSubmit={handleSearch} className="mb-6">
        <div className="flex gap-2">
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search for a player (e.g., Mike Trout)"
            className="flex-1 min-w-0 px-4 py-2 text-base border border-line-strong rounded-md focus:outline-none focus:ring-2 focus:ring-accent-fg"
          />
          <button
            type="submit"
            disabled={loading}
            className="btn btn-primary shrink-0"
          >
            {loading ? 'Searching...' : 'Search'}
          </button>
        </div>
      </form>

      {error && (
        <div className="mb-4 p-4 bg-negative-soft border border-negative/40 rounded-md">
          <p className="text-negative">{error}</p>
        </div>
      )}

      {players.length > 0 && (
        <div className="space-y-2">
          <h3 className="section-title">Search Results:</h3>
          <div className="grid gap-2">
            {players.map((player) => (
              <button
                key={player.id}
                onClick={() => onPlayerSelect(player)}
                className="p-4 bg-surface border border-line rounded-md hover:bg-raised text-left transition-colors"
              >
                <div className="flex justify-between items-start gap-3">
                  <PlayerPhoto player={{ name: player.fullName, position: player.primaryPosition?.abbreviation }} size="lg" />
                  <div className="min-w-0 flex-1">
                    <h4 className="font-semibold text-fg">{player.fullName}</h4>
                    <p className="text-sm text-fg-subtle">
                      {player.primaryPosition?.name} • #{player.primaryNumber}
                    </p>
                    <p className="text-xs text-fg-subtle">
                      {player.birthCity}, {player.birthStateProvince} • Age {player.currentAge}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-medium text-fg-subtle">
                      {player.batSide?.code}/{player.pitchHand?.code}
                    </p>
                    <p className="text-xs text-fg-subtle">
                      {player.height} • {player.weight} lbs
                    </p>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}