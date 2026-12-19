'use client'

import { useState, useEffect, useMemo } from 'react'
import InfoTip from '@/components/InfoTip'
import { tipForDelta, type DeltaColor } from '@/lib/waiver-symbol-copy'
import { SortableTh, compareValues, type SortDir } from './_sortable'
import { PlayerPhoto } from '@/components/PlayerPhoto'

interface Props {
  selectedLeague: string
  selectedTeam: string
  credentialsOk: boolean | null
}

interface PlayerRef { id: number; name: string; team?: string; position: string; roster_status?: string }

interface MetricDelta { value: number; badge: 'green' | 'yellow' | 'red' | 'gray' }

interface StealthRecommendation {
  rank: number
  player: PlayerRef
  skill_change_zscore: number
  headline_delta: { metric: string; label: string } | null
  metric_deltas: Record<string, MetricDelta>
  current_vs_projection: Record<string, { current: number | null; projected: number | null }>
  baseline_source: string | null
}

interface StealthResults {
  view: 'stealth'
  recommendations: StealthRecommendation[]
}

const badgeColor: Record<string, string> = {
  green: 'bg-emerald-500/20 text-emerald-300',
  yellow: 'bg-amber-500/20 text-amber-300',
  red: 'bg-red-500/20 text-red-300',
  gray: 'bg-control/20 text-fg-muted',
}

const POSITIONS = ['All', 'C', '1B', '2B', '3B', 'SS', 'OF', 'DH', 'SP', 'RP']

export default function StealthTab({ selectedLeague, selectedTeam, credentialsOk }: Props) {
  const [scope, setScope] = useState<'FA' | 'rostered' | 'all'>('FA')
  const [posFilter, setPosFilter] = useState<string>('All')
  const [playerType, setPlayerType] = useState<'' | 'hitter' | 'pitcher'>('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<StealthResults | null>(null)
  const [sortCol, setSortCol] = useState<string | null>(null)
  const [sortDir, setSortDir] = useState<SortDir>('desc')

  const onSort = (col: string) => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))
    } else {
      setSortCol(col)
      setSortDir(col === 'rank' || col === 'player' || col === 'baseline' ? 'asc' : 'desc')
    }
  }

  const sortedRecs = useMemo(() => {
    const recs = results?.recommendations ?? []
    if (!sortCol) return recs
    const value = (r: StealthRecommendation): number | string | null => {
      switch (sortCol) {
        case 'rank': return r.rank
        case 'player': return r.player.name
        case 'z': return r.skill_change_zscore
        case 'baseline': return r.baseline_source
        default: return null
      }
    }
    return [...recs].sort((a, b) => compareValues(value(a), value(b), sortDir))
  }, [results, sortCol, sortDir])

  async function fetchRecommendations() {
    if (!selectedLeague || !selectedTeam) return
    setLoading(true); setError(null)
    try {
      const resp = await fetch('/api/breakouts/recommendations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leagueId: selectedLeague,
          teamId: selectedTeam,
          view: 'stealth',
          scope,
          position: posFilter === 'All' ? undefined : posFilter,
          playerType: playerType || undefined,
        }),
      })
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}))
        throw new Error(data.error || `Error ${resp.status}`)
      }
      setResults(await resp.json())
    } catch (e: any) {
      setError(e.message || 'Failed')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (selectedLeague && selectedTeam && credentialsOk) {
      fetchRecommendations()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLeague, selectedTeam, credentialsOk, scope, posFilter, playerType])

  if (!selectedLeague || !selectedTeam) {
    return <div className="text-fg-muted text-sm">Select a league and team above.</div>
  }
  if (credentialsOk === false) {
    return <div className="text-amber-400 text-sm">No ESPN credentials saved for this league.</div>
  }

  return (
    <div>
      <div className="flex flex-wrap gap-3 items-center mb-4">
        <label className="text-sm text-fg-muted">
          Scope:
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value as any)}
            className="ml-2 min-h-10 sm:min-h-0 bg-surface border border-line-strong rounded-sm px-2 py-1 text-base sm:text-sm"
          >
            <option value="FA">Free Agents</option>
            <option value="rostered">Rostered</option>
            <option value="all">All</option>
          </select>
        </label>
        <label className="text-sm text-fg-muted">
          Position:
          <select
            value={posFilter}
            onChange={(e) => setPosFilter(e.target.value)}
            className="ml-2 min-h-10 sm:min-h-0 bg-surface border border-line-strong rounded-sm px-2 py-1 text-base sm:text-sm"
          >
            {POSITIONS.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label className="text-sm text-fg-muted">
          Type:
          <select
            value={playerType}
            onChange={(e) => setPlayerType(e.target.value as any)}
            className="ml-2 min-h-10 sm:min-h-0 bg-surface border border-line-strong rounded-sm px-2 py-1 text-base sm:text-sm"
          >
            <option value="">All</option>
            <option value="hitter">Hitters</option>
            <option value="pitcher">Pitchers</option>
          </select>
        </label>
      </div>

      {loading && <div className="text-fg-muted text-sm">Loading...</div>}
      {error && <div className="text-negative text-sm">{error}</div>}

      {results && (
        <div className="overflow-x-auto overflow-y-clip">
          <table className="min-w-full text-sm">
            <thead className="text-fg-muted border-b border-line">
              <tr>
                <SortableTh col="rank" label="#" sortCol={sortCol} sortDir={sortDir} onSort={onSort} className="hidden sm:table-cell p-2" />
                <SortableTh col="player" label="Player" sortCol={sortCol} sortDir={sortDir} onSort={onSort} className="p-2" />
                <SortableTh col="z" label="Z" sortCol={sortCol} sortDir={sortDir} onSort={onSort} align="right" className="p-2" />
                <th className="text-left p-2">Headline</th>
                <th className="text-left p-2">Metric Deltas</th>
                <SortableTh col="baseline" label="Baseline" sortCol={sortCol} sortDir={sortDir} onSort={onSort} className="hidden sm:table-cell p-2" />
              </tr>
            </thead>
            <tbody>
              {sortedRecs.map((r) => (
                <tr key={r.rank} className="border-b border-line hover:bg-surface/50">
                  <td className="hidden sm:table-cell p-2 text-fg-subtle">{r.rank}</td>
                  <td className="p-2">
                    <div className="flex items-start gap-2">
                      <PlayerPhoto player={{ name: r.player.name, team: r.player.team, position: r.player.position }} />
                      <div className="min-w-0">
                        <div className="font-medium">{r.player.name}</div>
                        <div className="text-xs text-fg-subtle">
                          {r.player.team} · {r.player.position} · {r.player.roster_status}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="p-2 text-right text-emerald-300">
                    {r.skill_change_zscore.toFixed(2)}
                  </td>
                  <td className="p-2 text-positive whitespace-nowrap">{r.headline_delta?.label}</td>
                  <td className="p-2">
                    <div className="flex flex-wrap gap-1 min-w-[10rem]">
                      {Object.entries(r.metric_deltas).map(([k, m]) => {
                        const metricKey = k.replace('delta_', '')
                        return (
                          <InfoTip key={k} content={tipForDelta(metricKey, m.badge as DeltaColor)}>
                            <span className={`whitespace-nowrap px-2 py-1 rounded-sm text-xs ${badgeColor[m.badge]}`}>
                              {metricKey}: {m.value > 0 ? '+' : ''}{m.value}
                            </span>
                          </InfoTip>
                        )
                      })}
                    </div>
                  </td>
                  <td className="hidden sm:table-cell p-2 text-xs text-fg-subtle">{r.baseline_source}</td>
                </tr>
              ))}
              {sortedRecs.length === 0 && (
                <tr><td colSpan={6} className="p-4 text-center text-fg-subtle">No qualifying stealth breakouts.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
