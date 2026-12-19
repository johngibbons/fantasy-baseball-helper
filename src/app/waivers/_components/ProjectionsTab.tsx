'use client'

import { useState, useEffect, useMemo, useRef } from 'react'
import Link from 'next/link'
import FormBadge from '@/components/FormBadge'
import InfoTip from '@/components/InfoTip'
import { SCORE_COMPONENT_COPY } from '@/lib/waiver-symbol-copy'
import { AlertTriangle } from 'lucide-react'
import { SortableTh, compareValues, type SortDir } from './_sortable'
import { CURRENT_SEASON } from '@/lib/season'
import { PlayerPhoto } from '@/components/PlayerPhoto'

interface Props {
  selectedLeague: string
  selectedTeam: string
  credentialsOk: boolean | null
}

interface PlayerRef {
  id: number
  name: string
  position: string
  form_level?: 'hot' | 'cool' | 'cold' | 'neutral' | null
}

interface Recommendation {
  rank: number
  add_player: PlayerRef
  drop_player: PlayerRef | null
  delta_expected_wins: number
  suggested_faab_bid: number
  is_trade_target?: boolean
  category_impact: Record<string, number>
  category_stat_delta: Record<string, number>
  blended_score?: number
  score_breakdown?: {
    projection_contribution: number
    production_contribution: number
    xwoba_contribution: number
    luck_contribution: number
  }
}

interface RosterPlayer {
  name: string
  position: string
  slot: string
  lineup_slot_id: number
  mlb_id: number | null
}

interface WaiverResults {
  baseline_expected_wins: number
  baseline_category_probs: Record<string, number>
  recommendations: Recommendation[]
  remaining_faab: number
  my_roster_count: number
  free_agent_count: number
  rostered_candidate_count?: number
  other_teams_count: number
  open_roster_slots: number
  my_roster_display: RosterPlayer[]
  stream_slot_player: { id: number; name: string; position: string } | null
  owner_by_mlb_id?: Record<number, string>
  candidate_counts?: { free_agents: number; trade_targets: number }
}

const CATS = ['R', 'TB', 'RBI', 'SB', 'OBP', 'K', 'QS', 'ERA', 'WHIP', 'SVHD']
const POSITIONS = ['All', 'C', '1B', '2B', '3B', 'SS', 'OF', 'DH', 'SP', 'RP']

const posColors: Record<string, string> = {
  C: 'text-blue-400', '1B': 'text-amber-400', '2B': 'text-orange-400', '3B': 'text-purple-400',
  SS: 'text-red-400', OF: 'text-emerald-400', LF: 'text-emerald-400', CF: 'text-teal-400',
  RF: 'text-emerald-400', DH: 'text-fg-muted', SP: 'text-sky-400', RP: 'text-pink-400',
  P: 'text-teal-400',
}

const slotOrder = ['C', '1B', '2B', '3B', 'SS', 'OF', 'UTIL', 'SP', 'RP', 'P', 'BE', 'IL']
const slotColors: Record<string, string> = {
  C: 'text-blue-500', '1B': 'text-amber-500', '2B': 'text-orange-500', '3B': 'text-purple-500',
  SS: 'text-red-500', OF: 'text-emerald-500', UTIL: 'text-fg-muted',
  SP: 'text-sky-500', RP: 'text-pink-500', P: 'text-teal-500',
  BE: 'text-fg-subtle', IL: 'text-negative',
}

/** First listed position, used for color lookup when eligibility is "2B/SS"-style. */
function primaryPos(p: string): string {
  return (p || '').split('/')[0] || ''
}

/** True if the player is eligible at the requested position. */
function isEligibleAt(p: string, pos: string): boolean {
  const parts = (p || '').split('/').filter(Boolean)
  if (pos === 'OF') return parts.some((x) => ['OF', 'LF', 'CF', 'RF'].includes(x))
  return parts.includes(pos)
}

function impactColor(v: number): string {
  if (v > 0.05) return 'text-emerald-300 bg-emerald-500/20'
  if (v > 0.01) return 'text-positive'
  if (v > -0.01) return 'text-fg-subtle'
  if (v > -0.05) return 'text-negative'
  return 'text-red-300 bg-red-500/20'
}

function fmtDelta(v: number): string {
  const s = v.toFixed(3)
  return v > 0 ? `+${s}` : s
}

function fmtCatImpact(v: number): string {
  const pct = (v * 100).toFixed(1)
  return v > 0 ? `+${pct}` : pct
}

const RATE_CATS = new Set(['OBP', 'ERA', 'WHIP'])

function fmtStatDelta(cat: string, v: number): string {
  if (RATE_CATS.has(cat)) {
    const s = v.toFixed(3)
    return v > 0 ? `+${s}` : s
  }
  const rounded = Math.round(v)
  if (rounded === 0 && Math.abs(v) > 0.05) {
    // Show fractional for small non-zero (bench-weighted)
    const s = v.toFixed(1)
    return v > 0 ? `+${s}` : s
  }
  return rounded > 0 ? `+${rounded}` : `${rounded}`
}

export default function ProjectionsTab({ selectedLeague, selectedTeam, credentialsOk }: Props) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<WaiverResults | null>(null)
  const [posFilter, setPosFilter] = useState('All')
  const [refreshing, setRefreshing] = useState(false)
  const [refreshStatus, setRefreshStatus] = useState<string | null>(null)
  const [excludeStreamSlot, setExcludeStreamSlot] = useState(true)
  const [includeCrossType, setIncludeCrossType] = useState(false)
  // 'available' = free agents only (waiver claims). 'all' additionally scores
  // players rostered by other teams, to size up trade targets.
  const [playerPool, setPlayerPool] = useState<'available' | 'all'>('available')
  type FormLevel = 'hot' | 'cool' | 'cold' | 'neutral'
  type RosterValueEntry = { z: number; form: FormLevel | null }
  const [rosterValue, setRosterValue] = useState<Record<number, RosterValueEntry>>({})

  const handleRefreshProjections = async () => {
    setRefreshing(true)
    setRefreshStatus(null)
    try {
      const resp = await fetch(`/api/waivers/refresh-projections?season=${CURRENT_SEASON}`, { method: 'POST' })
      if (!resp.ok) throw new Error(`Error ${resp.status}`)
      const data = await resp.json()
      const count = data.results?.batting_and_pitching ?? data.results?.batting ?? 0
      setRefreshStatus(`Updated: ${count} players`)
    } catch (err: any) {
      setRefreshStatus(`Failed: ${err.message}`)
    } finally {
      setRefreshing(false)
    }
  }

  const hasAllSettings = !!(selectedLeague && selectedTeam)

  const handleFetchRecommendations = async () => {
    if (!selectedLeague || !selectedTeam) {
      setError('Please select a league and team')
      return
    }

    setLoading(true)
    setError(null)
    setResults(null)

    try {
      const response = await fetch('/api/waivers/recommendations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leagueId: selectedLeague,
          teamId: selectedTeam,
          excludeStreamSlot,
          includeCrossType,
          includeRostered: playerPool === 'all',
        }),
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || `Error ${response.status}`)
      }

      const data = await response.json()
      console.log('Waiver diagnostics:', data.diagnostics, 'roster_names_debug:', data.roster_names_debug)
      setResults(data)

      // Optional enrichment: fetch roster-health to flag drop candidates who
      // are overperforming their projection (value_z > 0). Failures are
      // non-fatal — the recs table still renders without the warning icon.
      try {
        const rhResp = await fetch('/api/waivers/roster-health', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ leagueId: selectedLeague, teamId: selectedTeam, season: String(CURRENT_SEASON) }),
        })
        if (rhResp.ok) {
          const rhData = await rhResp.json()
          const map: Record<number, RosterValueEntry> = {}
          for (const r of rhData.roster_value || []) {
            if (r.mlb_id != null) map[r.mlb_id] = { z: r.value_z, form: r.form_level ?? null }
          }
          setRosterValue(map)
        }
      } catch {
        // Roster health is optional enrichment; ignore failures silently
      }
    } catch (err: any) {
      setError(err.message || 'Failed to fetch recommendations')
    } finally {
      setLoading(false)
    }
  }

  // Auto-fetch recommendations when all settings (league + team + creds) are
  // available. Runs once per league/team combo. Reset on selection change.
  const autoFetched = useRef<string>('')
  useEffect(() => {
    const key = `${selectedLeague}|${selectedTeam}`
    if (
      selectedLeague &&
      selectedTeam &&
      credentialsOk &&
      autoFetched.current !== key
    ) {
      autoFetched.current = key
      handleFetchRecommendations()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLeague, selectedTeam, credentialsOk])

  // Re-run the waiver query when a toggle flips, but only if we already have
  // data (avoids fetching on mount) and aren't already fetching (avoids
  // overlapping requests on rapid clicks). `results` and `loading` are used as
  // guards and intentionally omitted from deps — including them would cause a
  // re-fetch on every response arrival or loading transition.
  useEffect(() => {
    if (!results || loading) return
    handleFetchRecommendations()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [excludeStreamSlot, includeCrossType, playerPool])

  const rosterBySlot = useMemo(() => {
    if (!results?.my_roster_display) return []
    const groups: { slot: string; players: RosterPlayer[] }[] = []
    const slotGroups = new Map<string, RosterPlayer[]>()
    for (const p of results.my_roster_display) {
      const list = slotGroups.get(p.slot) || []
      list.push(p)
      slotGroups.set(p.slot, list)
    }
    for (const slot of slotOrder) {
      const players = slotGroups.get(slot)
      if (players) groups.push({ slot, players })
    }
    return groups
  }, [results])

  const filteredRecs = useMemo(() => {
    if (!results) return []
    if (posFilter === 'All') return results.recommendations
    return results.recommendations.filter((r) => isEligibleAt(r.add_player.position, posFilter))
  }, [results, posFilter])

  const [sortCol, setSortCol] = useState<string | null>(null)
  const [sortDir, setSortDir] = useState<SortDir>('desc')

  const onSort = (col: string) => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))
    } else {
      setSortCol(col)
      // Text columns default asc; numeric columns default desc.
      setSortDir(col === 'rank' || col === 'add' || col === 'drop' ? 'asc' : 'desc')
    }
  }

  const sortedRecs = useMemo(() => {
    if (!sortCol) return filteredRecs
    const value = (r: Recommendation): number | string | null => {
      switch (sortCol) {
        case 'rank': return r.rank
        case 'add': return r.add_player.name
        case 'drop': return r.drop_player?.name ?? null
        case 'wins': return r.delta_expected_wins
        case 'faab': return r.suggested_faab_bid
        default: return r.category_impact?.[sortCol] ?? 0
      }
    }
    return [...filteredRecs].sort((a, b) => compareValues(value(a), value(b), sortDir))
  }, [filteredRecs, sortCol, sortDir])

  return (
    <div>
      {/* Action bar */}
      <div className="bg-surface border border-line rounded-md p-4 mb-4">
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={handleFetchRecommendations}
            disabled={loading || !hasAllSettings || credentialsOk !== true}
            className="btn btn-primary"
          >
            {loading ? 'Analyzing...' : 'Get Recommendations'}
          </button>
          <button
            onClick={handleRefreshProjections}
            disabled={refreshing}
            className="btn btn-secondary"
          >
            {refreshing ? 'Refreshing...' : 'Refresh RoS Projections'}
          </button>
          {loading && <span className="text-xs text-fg-subtle">Fetching rosters & computing expected wins...</span>}
          {refreshStatus && (
            <span className={`text-xs ${refreshStatus.startsWith('Failed') ? 'text-negative' : 'text-positive'}`}>{refreshStatus}</span>
          )}
        </div>
        {selectedLeague && credentialsOk === false && (
          <div className="text-sm text-warning mt-3">
            ESPN credentials not configured.{' '}
            <Link href="/settings" className="underline hover:text-yellow-300">Set them up in Settings</Link>
            {' '}to use waiver recommendations.
          </div>
        )}
      </div>

      {error && (
        <div className="bg-red-900/30 border border-red-500/30 rounded-md p-3 mb-4 text-sm text-negative">
          {error}
        </div>
      )}

      {/* Results */}
      {results && (
        <>
          {/* Summary cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
            <div className="bg-surface border border-line rounded-md p-3">
              <div className="text-xs text-fg-subtle">Baseline Expected Wins</div>
              <div className="text-lg font-bold text-white">
                {results.baseline_expected_wins.toFixed(2)}
                <span className="text-xs text-fg-subtle font-normal"> / 10</span>
              </div>
            </div>
            <div className="bg-surface border border-line rounded-md p-3">
              <div className="text-xs text-fg-subtle">FAAB Remaining</div>
              <div className="text-lg font-bold text-white">${results.remaining_faab}</div>
            </div>
            <div className="bg-surface border border-line rounded-md p-3">
              <div className="text-xs text-fg-subtle">
                {playerPool === 'all' ? 'Players Analyzed' : 'Free Agents Analyzed'}
              </div>
              <div className="text-lg font-bold text-white">
                {playerPool === 'all'
                  ? results.free_agent_count + (results.rostered_candidate_count ?? 0)
                  : results.free_agent_count}
              </div>
              {playerPool === 'all' && (results.rostered_candidate_count ?? 0) > 0 && (
                <div className="text-xs text-fg-subtle mt-1">
                  {results.free_agent_count} FA + {results.rostered_candidate_count} rostered
                </div>
              )}
            </div>
            <div className="bg-surface border border-line rounded-md p-3">
              <div className="text-xs text-fg-subtle">Positive Pickups</div>
              <div className="text-lg font-bold text-positive">
                {results.recommendations.filter((r) => r.delta_expected_wins > 0).length}
              </div>
            </div>
          </div>

          {/* Category baseline */}
          <div className="bg-surface border border-line rounded-md p-3 mb-4">
            <div className="text-xs text-fg-subtle mb-2">Category Win Probabilities (Baseline)</div>
            <div className="flex gap-2 flex-wrap">
              {CATS.map((cat) => {
                const prob = results.baseline_category_probs[cat] ?? 0
                const pct = (prob * 100).toFixed(0)
                const color = prob >= 0.65 ? 'text-positive' : prob >= 0.45 ? 'text-warning' : 'text-negative'
                return (
                  <div key={cat} className="text-center min-w-[3rem]">
                    <div className="text-xs text-fg-subtle">{cat}</div>
                    <div className={`text-sm font-mono font-bold ${color}`}>{pct}%</div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* My Roster */}
          <div className="bg-surface border border-line rounded-md p-3 mb-4">
            <div className="flex items-center justify-between mb-2">
              <div className="text-xs text-fg-subtle">My Roster</div>
              {results.open_roster_slots > 0 && (
                <div className="text-xs text-positive font-medium">
                  {results.open_roster_slots} open slot{results.open_roster_slots > 1 ? 's' : ''} (IL)
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-x-8 gap-y-1 text-xs">
              {rosterBySlot.map(({ slot, players }) => (
                players.map((p, i) => {
                  const isStreamSlot = !!(
                    results.stream_slot_player &&
                    p.mlb_id === results.stream_slot_player.id &&
                    excludeStreamSlot
                  )
                  const rv = p.mlb_id != null ? rosterValue[p.mlb_id] : undefined
                  const zColor = rv === undefined
                    ? 'text-fg-subtle'
                    : rv.z > 0.5 ? 'text-positive'
                    : rv.z < -0.5 ? 'text-negative'
                    : 'text-fg-subtle'
                  return (
                    <div key={`${slot}-${i}`} className="flex items-center gap-2 px-1 py-1">
                      <span className={`shrink-0 text-xs font-mono ${posColors[primaryPos(p.position)] || 'text-fg-subtle'}`}>
                        {p.position}
                      </span>
                      <div className="flex-1 min-w-0 flex items-center gap-2">
                        <PlayerPhoto player={{ name: p.name, position: p.position }} size="xs" className={slot === 'IL' ? 'opacity-50 grayscale' : ''} />
                        {p.mlb_id ? (
                          <Link
                            href={`/player/${p.mlb_id}`}
                            className={`truncate hover:underline ${
                              slot === 'IL'
                                ? 'text-fg-subtle line-through'
                                : isStreamSlot
                                  ? 'text-fg-subtle hover:text-white'
                                  : 'text-fg-muted hover:text-white'
                            }`}
                          >
                            {p.name}
                          </Link>
                        ) : (
                          <span className={`truncate ${slot === 'IL' ? 'text-fg-subtle line-through' : 'text-fg-muted'}`}>{p.name}</span>
                        )}
                        {isStreamSlot && (
                          <span className="text-xs font-bold text-orange-400 bg-orange-500/10 px-1 rounded-sm shrink-0">STREAM</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 w-14 shrink-0 justify-end">
                        <span className="w-4 flex justify-center shrink-0">
                          {rv ? <FormBadge level={rv.form} /> : null}
                        </span>
                        <span className={`text-xs font-mono tabular-nums w-9 text-right ${rv ? zColor : 'text-fg-subtle'}`}>
                          {rv ? (rv.z > 0 ? `+${rv.z.toFixed(2)}` : rv.z.toFixed(2)) : '—'}
                        </span>
                      </div>
                      {slot === 'IL' && (
                        <span className="text-xs font-bold text-negative bg-red-500/10 px-1 rounded-sm shrink-0">IL</span>
                      )}
                    </div>
                  )
                })
              ))}
            </div>
          </div>

          {/* Recommendation filters */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-2 text-sm sm:text-xs">
            <div className="flex items-center gap-2">
              <span className="text-fg-subtle">Pool:</span>
              <div className="inline-flex rounded-sm border border-line-strong overflow-hidden">
                {([
                  { key: 'available', label: 'Available only' },
                  { key: 'all', label: 'All players' },
                ] as const).map(({ key, label }) => (
                  <button
                    key={key}
                    onClick={() => setPlayerPool(key)}
                    disabled={loading}
                    className={`min-h-10 sm:min-h-0 px-3 sm:px-2 py-1 font-medium transition-colors disabled:opacity-50 ${
                      playerPool === key
                        ? 'bg-accent-soft text-accent-fg'
                        : 'bg-canvas text-fg-muted hover:text-fg'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <InfoTip content="Available only: free agents you can claim off waivers. All players: also scores players rostered by other teams, so you can see what acquiring them by trade would do to your expected wins. Trade targets get no FAAB bid and are marked with their current team.">
                <span className="text-fg-subtle cursor-help">ⓘ</span>
              </InfoTip>
            </div>
            <label className="flex items-center gap-2 min-h-10 sm:min-h-0 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={excludeStreamSlot}
                onChange={(e) => setExcludeStreamSlot(e.target.checked)}
                className="accent-blue-500"
              />
              <span className="text-fg-muted">
                Exclude stream slot
                {results.stream_slot_player && (
                  <span className="text-fg-subtle"> ({results.stream_slot_player.name})</span>
                )}
              </span>
            </label>
            <label className="flex items-center gap-2 min-h-10 sm:min-h-0 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeCrossType}
                onChange={(e) => setIncludeCrossType(e.target.checked)}
                className="accent-blue-500"
              />
              <span className="text-fg-muted">Show cross-type swaps</span>
            </label>
          </div>

          {/* Position filter */}
          <div className="flex gap-1 mb-3 flex-wrap">
            {POSITIONS.map((pos) => (
              <button
                key={pos}
                onClick={() => setPosFilter(pos)}
                className={`min-h-9 sm:min-h-0 px-3 sm:px-2 py-1 rounded-sm text-sm sm:text-xs font-medium transition-colors ${
                  posFilter === pos
                    ? 'bg-hover text-white'
                    : 'text-fg-subtle hover:text-fg-muted'
                }`}
              >
                {pos}
              </button>
            ))}
          </div>

          {/* Recommendations table */}
          <div className="bg-surface border border-line rounded-md overflow-x-auto overflow-y-clip">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-xs text-fg-subtle">
                  <SortableTh col="rank" label="#" sortCol={sortCol} sortDir={sortDir} onSort={onSort} className="hidden sm:table-cell px-3 py-2 w-8" />
                  <SortableTh col="add" label="Add" sortCol={sortCol} sortDir={sortDir} onSort={onSort} className="px-3 py-2" />
                  <SortableTh col="drop" label="Drop" sortCol={sortCol} sortDir={sortDir} onSort={onSort} className="hidden sm:table-cell px-3 py-2" />
                  <SortableTh col="wins" label="+Wins" sortCol={sortCol} sortDir={sortDir} onSort={onSort} align="right" className="px-3 py-2" />
                  <SortableTh col="faab" label="FAAB" sortCol={sortCol} sortDir={sortDir} onSort={onSort} align="right" className="px-3 py-2" />
                  {CATS.map((cat) => (
                    <SortableTh key={cat} col={cat} label={cat} sortCol={sortCol} sortDir={sortDir} onSort={onSort} align="right" className="px-2 py-2 w-12" />
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedRecs.length === 0 ? (
                  <tr>
                    <td colSpan={5 + CATS.length} className="px-3 py-8 text-center text-fg-subtle">
                      No recommendations{posFilter !== 'All' ? ` for ${posFilter}` : ''}
                    </td>
                  </tr>
                ) : sortedRecs.map((rec) => (
                  <tr key={rec.rank} className="border-b border-line hover:bg-raised">
                    <td className="hidden sm:table-cell px-3 py-2 text-fg-subtle font-mono">{rec.rank}</td>
                    <td className="px-3 py-2 min-w-[13rem] sm:min-w-0">
                      <PlayerPhoto player={{ name: rec.add_player.name, position: rec.add_player.position }} size="sm" className="mr-2 align-middle" />
                      <Link href={`/player/${rec.add_player.id}`} className="text-white font-medium hover:underline hover:text-accent-fg">{rec.add_player.name}</Link>
                      <span className={`ml-2 text-xs ${posColors[primaryPos(rec.add_player.position)] || 'text-fg-muted'}`}>
                        {rec.add_player.position}
                      </span>
                      <span className="ml-2">
                        <FormBadge level={rec.add_player.form_level ?? null} />
                      </span>
                      {rec.is_trade_target && (
                        <span
                          className="ml-2 text-xs font-bold text-violet-300 bg-violet-500/15 border border-violet-500/30 px-1 py-px rounded-sm align-middle whitespace-nowrap"
                          title="Rostered by another team — acquire via trade"
                        >
                          {results.owner_by_mlb_id?.[rec.add_player.id] ?? 'ROSTERED'}
                        </span>
                      )}
                      {rec.score_breakdown && (
                        <div className="text-xs text-fg-muted mt-1 font-mono">
                          <InfoTip content={SCORE_COMPONENT_COPY.projection}>
                            <span><span className="text-fg-subtle">Proj</span> {rec.score_breakdown.projection_contribution.toFixed(2)}</span>
                          </InfoTip>{' '}
                          <InfoTip content={SCORE_COMPONENT_COPY.production}>
                            <span><span className="text-fg-subtle">Prod</span> {rec.score_breakdown.production_contribution.toFixed(2)}</span>
                          </InfoTip>{' '}
                          <InfoTip content={SCORE_COMPONENT_COPY.xwoba}>
                            <span><span className="text-fg-subtle">xwOBA</span> {rec.score_breakdown.xwoba_contribution.toFixed(2)}</span>
                          </InfoTip>{' '}
                          <InfoTip content={SCORE_COMPONENT_COPY.luck}>
                            <span className={rec.score_breakdown.luck_contribution < -0.001 ? 'text-negative' : ''}>
                              <span className="text-fg-subtle">Luck</span> {rec.score_breakdown.luck_contribution.toFixed(2)}
                            </span>
                          </InfoTip>
                        </div>
                      )}
                      <div className="sm:hidden mt-1 text-xs text-fg-muted">
                        {rec.drop_player?.name ? (
                          <>Drop <span className="text-fg-muted">{rec.drop_player.name}</span> <span className={posColors[primaryPos(rec.drop_player.position)] || 'text-fg-muted'}>{rec.drop_player.position}</span></>
                        ) : (
                          <span className="text-positive italic">No drop needed</span>
                        )}
                      </div>
                    </td>
                    <td className="hidden sm:table-cell px-3 py-2">
                      {rec.drop_player?.name ? (
                        <>
                          <PlayerPhoto player={{ name: rec.drop_player.name, position: rec.drop_player.position }} size="sm" className="mr-2 align-middle" />
                          <Link href={`/player/${rec.drop_player.id}`} className="text-fg-muted hover:underline hover:text-white">{rec.drop_player.name}</Link>
                          <span className={`ml-2 text-xs ${posColors[primaryPos(rec.drop_player.position)] || 'text-fg-muted'}`}>
                            {rec.drop_player.position}
                          </span>
                          {rosterValue[rec.drop_player.id] !== undefined && rosterValue[rec.drop_player.id].z > 0 && (
                            <InfoTip
                              className="ml-2 align-middle"
                              content={`Overperforming projection — roster value z = +${rosterValue[rec.drop_player.id].z.toFixed(2)}. This player is currently producing ABOVE their rest-of-season projection, so dropping them may be premature.`}
                            >
                              <AlertTriangle className="inline size-4 text-warning cursor-help" aria-label="Overperforming projection" />
                            </InfoTip>
                          )}
                        </>
                      ) : (
                        <span className="text-positive text-xs italic">No drop needed</span>
                      )}
                    </td>
                    <td className={`px-3 py-2 text-right font-mono font-bold ${
                      rec.delta_expected_wins > 0 ? 'text-positive' : rec.delta_expected_wins < 0 ? 'text-negative' : 'text-fg-subtle'
                    }`}>
                      {fmtDelta(rec.delta_expected_wins)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-warning">
                      {rec.is_trade_target ? (
                        <span className="text-violet-400 text-xs not-italic">trade</span>
                      ) : rec.suggested_faab_bid > 0 ? (
                        `$${rec.suggested_faab_bid}`
                      ) : (
                        '-'
                      )}
                    </td>
                    {CATS.map((cat) => {
                      const impact = rec.category_impact[cat] ?? 0
                      const stat = rec.category_stat_delta?.[cat] ?? 0
                      const hasStatChange = Math.abs(stat) > 0.05
                      const hasImpact = Math.abs(impact) >= 0.001
                      return (
                        <td key={cat} className={`px-2 py-2 text-right font-mono text-xs ${impactColor(impact)}`}>
                          {hasStatChange ? (
                            <div>
                              <div>{fmtStatDelta(cat, stat)}</div>
                              {hasImpact && (
                                <div className="text-xs text-fg-subtle">{fmtCatImpact(impact)}</div>
                              )}
                            </div>
                          ) : (
                            hasImpact ? fmtCatImpact(impact) : '-'
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {!results && !loading && !error && (
        <div className="bg-surface border border-line rounded-md p-8 text-center text-fg-subtle">
          <p className="mb-2">Select your league and team above to get started. Recommendations load automatically.</p>
          <p className="text-xs">Uses ATC RoS DC projections to find free agents that improve your expected wins.</p>
        </div>
      )}
    </div>
  )
}
