'use client'

import { useState, useEffect } from 'react'
import { MLBPlayer } from '@/lib/mlb-api'
import { PlayerPhoto } from '@/components/PlayerPhoto'

interface PlayerStatsProps {
  player: MLBPlayer
}

interface PlayerStats {
  id: number
  playerId: number
  season: string
  gamesPlayed: number | null
  atBats: number | null
  runs: number | null
  hits: number | null
  doubles: number | null
  triples: number | null
  homeRuns: number | null
  rbi: number | null
  stolenBases: number | null
  caughtStealing: number | null
  baseOnBalls: number | null
  strikeOuts: number | null
  battingAverage: number | null
  onBasePercentage: number | null
  sluggingPercentage: number | null
  onBasePlusSlugging: number | null
  totalBases: number | null
  hitByPitch: number | null
  intentionalWalks: number | null
  groundIntoDoublePlay: number | null
  leftOnBase: number | null
  plateAppearances: number | null
  babip: number | null
}

export default function PlayerStats({ player }: PlayerStatsProps) {
  const [stats, setStats] = useState<PlayerStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [season, setSeason] = useState('2024')

  useEffect(() => {
    const fetchStats = async () => {
      setLoading(true)
      setError(null)

      try {
        const response = await fetch(`/api/players/${player.id}/stats?season=${season}`)
        const data = await response.json()

        if (!response.ok) {
          throw new Error(data.error || 'Failed to fetch stats')
        }

        setStats(data.stats)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'An error occurred')
      } finally {
        setLoading(false)
      }
    }

    fetchStats()
  }, [player.id, season])

  if (loading) {
    return (
      <div className="bg-surface rounded-lg border border-line p-6">
        <div className="animate-pulse">
          <div className="h-6 bg-hover rounded-sm w-3/4 mb-4"></div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[...Array(8)].map((_, i) => (
              <div key={i} className="h-16 bg-hover rounded-sm"></div>
            ))}
          </div>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="bg-surface rounded-lg border border-line p-6">
        <div className="text-center">
          <p className="text-negative mb-4">{error}</p>
          <button
            onClick={() => window.location.reload()}
            className="btn btn-primary"
          >
            Try Again
          </button>
        </div>
      </div>
    )
  }

  if (!stats) {
    return (
      <div className="bg-surface rounded-lg border border-line p-6">
        <p className="text-center text-fg-subtle">No stats available for {player.fullName} in {season}</p>
      </div>
    )
  }

  const formatStat = (value: number | null, decimals: number = 0): string => {
    if (value === null || value === undefined) return 'N/A'
    return decimals > 0 ? value.toFixed(decimals) : value.toString()
  }

  return (
    <div className="bg-surface rounded-lg border border-line p-6">
      <div className="flex justify-between items-start mb-6">
        <div className="flex items-center gap-4">
          <PlayerPhoto player={{ name: player.fullName, position: player.primaryPosition?.abbreviation }} size="lg" />
          <div>
            <h2 className="section-title">{player.fullName}</h2>
            <p className="text-fg-subtle">{player.primaryPosition?.name} • #{player.primaryNumber}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="season" className="text-sm font-medium text-fg-subtle">
            Season:
          </label>
          <select
            id="season"
            value={season}
            onChange={(e) => setSeason(e.target.value)}
            className="px-3 py-1 border border-line-strong rounded-sm focus:outline-none focus:ring-2 focus:ring-accent-fg"
          >
            <option value="2024">2024</option>
            <option value="2023">2023</option>
            <option value="2022">2022</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.gamesPlayed)}</p>
          <p className="text-sm text-fg-subtle">Games</p>
        </div>
        
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.battingAverage, 3)}</p>
          <p className="text-sm text-fg-subtle">AVG</p>
        </div>
        
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.homeRuns)}</p>
          <p className="text-sm text-fg-subtle">HR</p>
        </div>
        
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.rbi)}</p>
          <p className="text-sm text-fg-subtle">RBI</p>
        </div>
        
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.runs)}</p>
          <p className="text-sm text-fg-subtle">Runs</p>
        </div>
        
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.stolenBases)}</p>
          <p className="text-sm text-fg-subtle">SB</p>
        </div>
        
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.onBasePercentage, 3)}</p>
          <p className="text-sm text-fg-subtle">OBP</p>
        </div>
        
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.sluggingPercentage, 3)}</p>
          <p className="text-sm text-fg-subtle">SLG</p>
        </div>
        
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.onBasePlusSlugging, 3)}</p>
          <p className="text-sm text-fg-subtle">OPS</p>
        </div>
        
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.hits)}</p>
          <p className="text-sm text-fg-subtle">Hits</p>
        </div>
        
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.doubles)}</p>
          <p className="text-sm text-fg-subtle">2B</p>
        </div>
        
        <div className="bg-raised p-4 rounded-md text-center">
          <p className="text-2xl font-bold text-fg">{formatStat(stats.triples)}</p>
          <p className="text-sm text-fg-subtle">3B</p>
        </div>
      </div>

      <div className="mt-6 pt-4 border-t border-line">
        <h3 className="section-title mb-2">Additional Stats</h3>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
          <div>
            <span className="text-fg-subtle">At Bats:</span>
            <span className="ml-2 font-medium">{formatStat(stats.atBats)}</span>
          </div>
          <div>
            <span className="text-fg-subtle">Strikeouts:</span>
            <span className="ml-2 font-medium">{formatStat(stats.strikeOuts)}</span>
          </div>
          <div>
            <span className="text-fg-subtle">Walks:</span>
            <span className="ml-2 font-medium">{formatStat(stats.baseOnBalls)}</span>
          </div>
          <div>
            <span className="text-fg-subtle">BABIP:</span>
            <span className="ml-2 font-medium">{formatStat(stats.babip, 3)}</span>
          </div>
        </div>
      </div>
    </div>
  )
}