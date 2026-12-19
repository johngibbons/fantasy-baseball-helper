'use client'

import { useState, useEffect, useMemo } from 'react'
import Link from 'next/link'
import { getDraftBoard, type RankedPlayer } from '@/lib/valuations-api'
import {
  fetchLeagueTeams, teamDisplayName,
  keeperPickIndex, keeperPickIndexFromSchedule,
  type LeagueKeeperEntry,
} from '@/lib/league-teams'
import { roundForIndex, posInRound, buildUniformRoundStarts } from '@/lib/schedule-utils'
import { CURRENT_SEASON, seasonStorageKey } from '@/lib/season'
import {
  analyzeCategoryStandings,
  detectStrategy,
  expectedWeeklyWins,
  type CategoryAnalysis,
} from '@/lib/draft-optimizer'
import {
  ROSTER_SLOTS, SLOT_ORDER, STARTER_SLOT_COUNT,
  benchContribution,
  getPositions, optimizeRoster, type RosterResult,
} from '@/lib/roster-optimizer'
import {
  type CatDef, HITTING_CATS, PITCHING_CATS, ALL_CATS,
  posColor, getHeatColor, formatStat,
  computeTeamCategories, type TeamCategoriesResult,
} from '@/lib/draft-categories'
import { CategoryBar } from '@/components/CategoryBar'
import {
  computeDraftGrade, analyzeMyPicks, computeWaiverRecommendations,
  type PickAnalysis, type DraftGrade,
} from '@/lib/draft-results-engine'
import { PlayerPhoto } from '@/components/PlayerPhoto'

// ── Types (matching draft page) ──
interface DraftTeam { id: number; name: string }

interface DraftState {
  picks: [number, number][]
  myTeamId: number | null
  draftOrder: number[]
  currentPickIndex: number
  keeperMlbIds?: number[]
  pickSchedule?: number[]
  roundStarts?: number[]
  pickLog?: { pickIndex: number; mlbId: number; teamId: number }[]
  leagueKeepers?: LeagueKeeperEntry[]
}

const DEFAULT_NUM_TEAMS = 10

export default function DraftResultsPage() {
  const [allPlayers, setAllPlayers] = useState<RankedPlayer[]>([])
  const [leagueTeams, setLeagueTeams] = useState<DraftTeam[]>([])
  const [draftState, setDraftState] = useState<DraftState | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // ── Load data ──
  useEffect(() => {
    const loadAll = async () => {
      try {
        const [boardData, teams] = await Promise.all([
          getDraftBoard(),
          fetchLeagueTeams(),
        ])
        setAllPlayers(boardData.players)
        setLeagueTeams(teams)

        // Load draft state — server first, localStorage fallback
        let state: DraftState | null = null
        try {
          const res = await fetch(`/api/v2/draft/state?season=${CURRENT_SEASON}`)
          if (res.ok) {
            const data = await res.json()
            if (data.state) state = data.state as DraftState
          }
        } catch { /* fall through */ }

        if (!state) {
          try {
            const saved = localStorage.getItem(seasonStorageKey('draftState'))
            if (saved) state = JSON.parse(saved) as DraftState
          } catch { /* ignore */ }
        }

        setDraftState(state)
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setLoading(false)
      }
    }
    loadAll()
  }, [])

  // ── Derived data ──
  const draftPicks = useMemo(() => new Map(draftState?.picks ?? []), [draftState])
  const myTeamId = draftState?.myTeamId ?? null
  const draftOrder = draftState?.draftOrder ?? []
  const pickSchedule = draftState?.pickSchedule ?? []
  const pickLog = draftState?.pickLog ?? []
  const numTeams = draftOrder.length || DEFAULT_NUM_TEAMS
  const roundStarts = useMemo(() => {
    if (draftState?.roundStarts && draftState.roundStarts.length > 0) return draftState.roundStarts
    return buildUniformRoundStarts(pickSchedule.length || numTeams * 25, numTeams)
  }, [draftState, pickSchedule.length, numTeams])

  const keeperMlbIds = useMemo(() => new Set(draftState?.keeperMlbIds ?? []), [draftState])
  const leagueKeepers = draftState?.leagueKeepers ?? []

  // Build complete pickLog including keepers
  const fullPickLog = useMemo(() => {
    if (leagueKeepers.length === 0) return pickLog
    const keeperEntries: typeof pickLog = []
    const usedIndices = new Set<number>()
    for (const k of leagueKeepers) {
      const idx = pickSchedule.length > 0 && roundStarts.length > 0
        ? keeperPickIndexFromSchedule(k.teamId, k.roundCost, pickSchedule, roundStarts, usedIndices)
        : keeperPickIndex(k.teamId, k.roundCost, draftOrder)
      if (idx >= 0) {
        keeperEntries.push({ pickIndex: idx, mlbId: k.mlb_id, teamId: k.teamId })
        usedIndices.add(idx)
      }
    }
    return [...keeperEntries, ...pickLog].sort((a, b) => a.pickIndex - b.pickIndex)
  }, [leagueKeepers, pickLog, pickSchedule, draftOrder, roundStarts])

  const isDraftComplete = pickSchedule.length > 0 && (draftState?.currentPickIndex ?? 0) >= pickSchedule.length

  const teamNameMap = useMemo(() => {
    const m = new Map<number, string>()
    for (const t of leagueTeams) m.set(t.id, t.name)
    m.set(-1, 'Unknown')
    return m
  }, [leagueTeams])

  const teamDisplayMap = useMemo(() => {
    const m = new Map<number, string>()
    for (const t of leagueTeams) m.set(t.id, teamDisplayName(t))
    return m
  }, [leagueTeams])

  const getTeamAbbrev = (teamId: number) => {
    const name = teamNameMap.get(teamId) ?? `T${teamId}`
    if (name.startsWith('Team ')) return name.slice(5)
    return name.slice(0, 4).toUpperCase()
  }

  // ── Per-team rosters ──
  const teamRosters = useMemo(() => {
    const playerMap = new Map(allPlayers.map(p => [p.mlb_id, p]))
    const grouped = new Map<number, RankedPlayer[]>()
    for (const [mlbId, teamId] of draftPicks) {
      const p = playerMap.get(mlbId)
      if (!p) continue
      if (!grouped.has(teamId)) grouped.set(teamId, [])
      grouped.get(teamId)!.push(p)
    }
    const result = new Map<number, RosterResult>()
    for (const [teamId, players] of grouped) {
      result.set(teamId, optimizeRoster(players))
    }
    return result
  }, [allPlayers, draftPicks])

  const rosterState = useMemo(
    () => teamRosters.get(myTeamId!) ?? optimizeRoster([]),
    [teamRosters, myTeamId],
  )

  // ── Team categories ──
  const teamCategories = useMemo(
    () => computeTeamCategories(teamRosters, teamNameMap),
    [teamRosters, teamNameMap],
  )

  // ── My team category balance ──
  const categoryBalance = useMemo(() => {
    const totals: Record<string, number> = {}
    for (const cat of ALL_CATS) totals[cat.key] = 0
    for (const p of rosterState.starters) {
      for (const cat of ALL_CATS) {
        totals[cat.key] += ((p as unknown as Record<string, number>)[cat.key] ?? 0)
      }
    }
    for (const p of rosterState.bench) {
      const bc = benchContribution(p)
      for (const cat of ALL_CATS) {
        totals[cat.key] += ((p as unknown as Record<string, number>)[cat.key] ?? 0) * bc
      }
    }
    return totals
  }, [rosterState])

  // ── Category standings analysis ──
  const categoryStandings = useMemo((): CategoryAnalysis[] => {
    if (!myTeamId || teamCategories.rows.length < 2) return []
    const analysis = analyzeCategoryStandings(
      myTeamId,
      categoryBalance,
      teamCategories.rows,
      ALL_CATS,
      numTeams,
    )
    return detectStrategy(analysis, rosterState.starters.length + rosterState.bench.length, numTeams)
  }, [myTeamId, teamCategories, categoryBalance, numTeams, rosterState])

  const expectedWins = useMemo(
    () => categoryStandings.length > 0 ? expectedWeeklyWins(categoryStandings) : null,
    [categoryStandings],
  )

  // ── My team rank ──
  const myTeamRank = useMemo(() => {
    if (!myTeamId) return numTeams
    const idx = teamCategories.rows.findIndex(r => r.teamId === myTeamId)
    return idx >= 0 ? idx + 1 : numTeams
  }, [myTeamId, teamCategories, numTeams])

  // ── Draft grade ──
  const grade = useMemo(
    () => computeDraftGrade(myTeamRank, teamCategories.teamCount || numTeams),
    [myTeamRank, teamCategories.teamCount, numTeams],
  )

  // ── Pick analysis ──
  const pickAnalysis = useMemo(
    () => myTeamId ? analyzeMyPicks(fullPickLog, myTeamId, allPlayers, roundStarts, keeperMlbIds) : [],
    [fullPickLog, myTeamId, allPlayers, roundStarts, keeperMlbIds],
  )

  // ── Undrafted players ──
  const undraftedPlayers = useMemo(
    () => allPlayers.filter(p => !draftPicks.has(p.mlb_id)).sort((a, b) => a.overall_rank - b.overall_rank),
    [allPlayers, draftPicks],
  )

  // ── Waiver recommendations ──
  const waiverRecs = useMemo(
    () => computeWaiverRecommendations(undraftedPlayers, categoryStandings, rosterState),
    [undraftedPlayers, categoryStandings, rosterState],
  )

  // ── My team z-score total ──
  const myTeamZScore = useMemo(() => {
    const myRow = teamCategories.rows.find(r => r.teamId === myTeamId)
    return myRow?.total ?? 0
  }, [teamCategories, myTeamId])

  // ── Loading & error states ──
  if (loading) {
    return (
      <main className="min-h-screen bg-canvas flex items-center justify-center">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-line-strong border-t-blue-400 rounded-full animate-spin mx-auto mb-3" />
          <p className="text-fg-muted text-sm">Loading draft results...</p>
        </div>
      </main>
    )
  }

  if (error) {
    return (
      <main className="min-h-screen bg-canvas flex items-center justify-center">
        <div className="text-center">
          <p className="text-negative text-sm mb-3">Error: {error}</p>
          <Link href="/draft" className="text-accent-fg hover:underline text-sm">Back to Draft</Link>
        </div>
      </main>
    )
  }

  if (!draftState || !myTeamId) {
    return (
      <main className="min-h-screen bg-canvas flex items-center justify-center">
        <div className="text-center">
          <p className="text-fg-muted text-sm mb-3">No draft data found or no team selected.</p>
          <Link href="/draft" className="text-accent-fg hover:underline text-sm">Back to Draft</Link>
        </div>
      </main>
    )
  }

  if (!isDraftComplete) {
    return (
      <main className="min-h-screen bg-canvas flex items-center justify-center">
        <div className="text-center">
          <p className="text-warning text-sm mb-1">Draft is not yet complete.</p>
          <p className="text-fg-subtle text-xs mb-4">
            {draftState.currentPickIndex} of {pickSchedule.length} picks made
          </p>
          <Link href="/draft" className="text-accent-fg hover:underline text-sm">Back to Draft</Link>
        </div>
      </main>
    )
  }

  const bestValues = [...pickAnalysis].sort((a, b) => b.valueDiff - a.valueDiff).slice(0, 3)
  const biggestReaches = [...pickAnalysis].sort((a, b) => a.valueDiff - b.valueDiff).slice(0, 3)

  return (
    <main className="min-h-screen bg-canvas">
      <div className="max-w-6xl mx-auto px-6 py-6">
        {/* Header */}
        <div className="flex items-end justify-between mb-6">
          <div>
            <h1 className="page-title">Draft Results</h1>
            <p className="text-sm text-fg-subtle mt-1">
              {teamDisplayMap.get(myTeamId) ?? `Team ${myTeamId}`} &middot; {pickSchedule.length} picks &middot; {leagueTeams.length} teams
            </p>
          </div>
          <Link
            href="/draft"
            className="px-4 py-2 text-xs font-semibold bg-raised text-fg-muted border border-line-strong rounded-md hover:bg-hover transition-colors"
          >
            &larr; Back to Draft
          </Link>
        </div>

        {/* Section 1: Draft Grade */}
        <div className="bg-surface rounded-lg border border-line p-6 mb-4">
          <div className="flex items-center gap-6">
            <div className={`w-20 h-20 rounded-lg flex items-center justify-center text-2xl font-black ${
              grade.letter.startsWith('A') ? 'bg-emerald-900/50 text-emerald-300 border-2 border-emerald-700' :
              grade.letter.startsWith('B') ? 'bg-blue-900/50 text-accent-fg border-2 border-blue-700' :
              grade.letter.startsWith('C') ? 'bg-yellow-900/50 text-yellow-300 border-2 border-yellow-700' :
              'bg-red-900/50 text-red-300 border-2 border-red-700'
            }`}>
              {grade.letter}
            </div>
            <div className="flex-1">
              <h2 className="section-title">{grade.description}</h2>
              <div className="flex gap-6 mt-2 text-sm">
                <div>
                  <span className="text-fg-subtle">Rank: </span>
                  <span className="font-bold text-white">{myTeamRank}/{teamCategories.teamCount}</span>
                </div>
                <div>
                  <span className="text-fg-subtle">E(W): </span>
                  <span className={`font-bold ${(expectedWins ?? 0) >= 5.5 ? 'text-positive' : (expectedWins ?? 0) >= 4.5 ? 'text-warning' : 'text-negative'}`}>
                    {expectedWins?.toFixed(1) ?? '—'} wins/week
                  </span>
                </div>
                <div>
                  <span className="text-fg-subtle">Total Z: </span>
                  <span className={`font-bold ${myTeamZScore >= 0 ? 'text-positive' : 'text-negative'}`}>
                    {myTeamZScore > 0 ? '+' : ''}{myTeamZScore.toFixed(1)}
                  </span>
                </div>
              </div>
              <p className="text-fg-muted text-xs mt-2">
                Your team projects to finish <span className="font-bold text-white">#{myTeamRank}</span> with{' '}
                <span className="font-bold text-white">{expectedWins?.toFixed(1) ?? '—'}</span> expected weekly wins.
              </p>
            </div>
          </div>
        </div>

        {/* Section 2: Predicted Standings */}
        {teamCategories.rows.length > 0 && (
          <div className="bg-surface rounded-lg border border-line mb-4">
            <div className="px-4 py-3 border-b border-line">
              <h2 className="font-bold text-white text-sm">Predicted Standings</h2>
              <div className="text-xs text-fg-subtle mt-1">{teamCategories.rows.length} teams</div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-line">
                    <th className="px-2 py-2 text-left text-fg-subtle font-semibold w-8">#</th>
                    <th className="px-2 py-2 text-left text-fg-subtle font-semibold">Team</th>
                    {ALL_CATS.map((cat) => (
                      <th key={cat.key} className="px-1 py-2 text-center text-fg-subtle font-semibold">{cat.label}</th>
                    ))}
                    <th className="px-2 py-2 text-right text-fg-subtle font-semibold" title="Expected weekly wins">E(W)</th>
                  </tr>
                </thead>
                <tbody>
                  {teamCategories.rows.map((row, idx) => {
                    const isMyRow = row.teamId === myTeamId
                    return (
                      <tr
                        key={row.teamId}
                        className={`border-b border-line/50 ${isMyRow ? 'bg-blue-950/30' : ''}`}
                      >
                        <td className="px-2 py-1 text-fg-subtle font-bold tabular-nums">{idx + 1}</td>
                        <td className={`px-2 py-1 font-semibold truncate max-w-[100px] ${isMyRow ? 'text-accent-fg border-l-2 border-l-blue-500' : 'text-fg-muted'}`}>
                          {row.teamName.length > 12 ? getTeamAbbrev(row.teamId) : row.teamName}
                        </td>
                        {ALL_CATS.map((cat) => {
                          const val = row.statTotals[cat.projKey] ?? 0
                          const rank = teamCategories.catRanks.get(cat.key)?.get(row.teamId) ?? teamCategories.teamCount
                          const heatColor = getHeatColor(rank, teamCategories.teamCount)
                          return (
                            <td
                              key={cat.key}
                              className="px-1 py-1 text-center font-bold tabular-nums"
                              style={{ color: heatColor }}
                            >
                              {formatStat(cat, val)}
                            </td>
                          )
                        })}
                        <td className="px-2 py-1 text-right font-bold tabular-nums text-fg">
                          {row.expectedWins.toFixed(1)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Section 3: My Roster */}
        <div className="bg-surface rounded-lg border border-line mb-4">
          <div className="px-4 py-3 border-b border-line">
            <h2 className="font-bold text-white text-sm">My Roster</h2>
            <div className="text-xs text-fg-subtle mt-1">
              {rosterState.starters.length} starters &middot; {rosterState.bench.length} bench
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-line">
                  <th className="px-2 py-2 text-left text-fg-subtle font-semibold w-12">Slot</th>
                  <th className="px-2 py-2 text-left text-fg-subtle font-semibold w-8">Pos</th>
                  <th className="px-2 py-2 text-left text-fg-subtle font-semibold">Player</th>
                  <th className="px-2 py-2 text-right text-fg-subtle font-semibold w-10">Rank</th>
                  <th className="px-2 py-2 text-right text-fg-subtle font-semibold w-12">Z-Score</th>
                  {ALL_CATS.map(cat => (
                    <th key={cat.key} className="px-1 py-2 text-center text-fg-subtle font-semibold w-8">{cat.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {/* Starters */}
                {rosterState.assignments
                  .filter(a => a.slot !== 'BE')
                  .sort((a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot))
                  .map((a, i) => {
                    const pos = getPositions(a.player)[0]
                    return (
                      <tr key={`s-${i}`} className="border-b border-line/50">
                        <td className="px-2 py-1 text-fg-subtle font-mono text-xs">{a.slot}</td>
                        <td className="px-2 py-1">
                          <span className={`px-1 py-1 rounded-sm text-xs font-bold text-white ${posColor[pos] ?? 'bg-line-strong'}`}>
                            {pos}
                          </span>
                        </td>
                        <td className="px-2 py-1 text-white font-medium max-w-[140px]"><span className="flex items-center gap-2"><PlayerPhoto player={{ name: a.player.full_name, team: a.player.team, position: a.player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" /><span className="truncate">{a.player.full_name}</span></span></td>
                        <td className="px-2 py-1 text-right text-fg-muted tabular-nums">#{a.player.overall_rank}</td>
                        <td className={`px-2 py-1 text-right font-bold tabular-nums ${a.player.total_zscore >= 0 ? 'text-positive' : 'text-negative'}`}>
                          {a.player.total_zscore > 0 ? '+' : ''}{a.player.total_zscore.toFixed(1)}
                        </td>
                        {ALL_CATS.map(cat => {
                          const val = (a.player as unknown as Record<string, number>)[cat.key] ?? 0
                          return (
                            <td key={cat.key} className={`px-1 py-1 text-center text-xs tabular-nums ${val > 0.5 ? 'text-positive' : val < -0.5 ? 'text-negative' : 'text-fg-subtle'}`}>
                              {val !== 0 ? (val > 0 ? '+' : '') + val.toFixed(1) : '—'}
                            </td>
                          )
                        })}
                      </tr>
                    )
                  })}
                {/* Bench divider */}
                <tr>
                  <td colSpan={5 + ALL_CATS.length} className="px-2 py-2 text-xs font-bold text-fg-subtle bg-raised/50 uppercase tracking-wider">
                    Bench
                  </td>
                </tr>
                {/* Bench */}
                {rosterState.assignments
                  .filter(a => a.slot === 'BE')
                  .map((a, i) => {
                    const pos = getPositions(a.player)[0]
                    return (
                      <tr key={`b-${i}`} className="border-b border-line/50 opacity-70">
                        <td className="px-2 py-1 text-fg-subtle font-mono text-xs">BE</td>
                        <td className="px-2 py-1">
                          <span className={`px-1 py-1 rounded-sm text-xs font-bold text-white ${posColor[pos] ?? 'bg-line-strong'}`}>
                            {pos}
                          </span>
                        </td>
                        <td className="px-2 py-1 text-fg-muted font-medium max-w-[140px]"><span className="flex items-center gap-2"><PlayerPhoto player={{ name: a.player.full_name, team: a.player.team, position: a.player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" /><span className="truncate">{a.player.full_name}</span></span></td>
                        <td className="px-2 py-1 text-right text-fg-subtle tabular-nums">#{a.player.overall_rank}</td>
                        <td className={`px-2 py-1 text-right font-bold tabular-nums ${a.player.total_zscore >= 0 ? 'text-positive' : 'text-negative'}`}>
                          {a.player.total_zscore > 0 ? '+' : ''}{a.player.total_zscore.toFixed(1)}
                        </td>
                        {ALL_CATS.map(cat => {
                          const val = (a.player as unknown as Record<string, number>)[cat.key] ?? 0
                          return (
                            <td key={cat.key} className={`px-1 py-1 text-center text-xs tabular-nums ${val > 0.5 ? 'text-positive' : val < -0.5 ? 'text-negative' : 'text-fg-subtle'}`}>
                              {val !== 0 ? (val > 0 ? '+' : '') + val.toFixed(1) : '—'}
                            </td>
                          )
                        })}
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Section 4: Pick Analysis */}
        {pickAnalysis.length > 0 && (
          <div className="bg-surface rounded-lg border border-line mb-4">
            <div className="px-4 py-3 border-b border-line">
              <h2 className="font-bold text-white text-sm">Pick Analysis</h2>
              <div className="text-xs text-fg-subtle mt-1">
                {(() => {
                  const keeperCount = pickAnalysis.filter(pa => pa.isKeeper).length
                  if (keeperCount > 0) return `${keeperCount} keepers + ${pickAnalysis.length - keeperCount} picks`
                  return `Value vs. reach on ${pickAnalysis.length} picks`
                })()}
              </div>
            </div>

            {/* Highlight cards */}
            <div className="grid grid-cols-2 gap-3 px-4 py-3">
              <div className="bg-emerald-950/30 border border-emerald-800/50 rounded-md p-3">
                <h3 className="text-xs font-bold text-positive mb-2">Best Value Picks</h3>
                {bestValues.map((pa, i) => (
                  <div key={i} className="flex items-center gap-2 py-1 text-xs">
                    <span className="text-positive font-bold tabular-nums w-8">+{pa.valueDiff}</span>
                    <span className={`px-1 py-1 rounded-sm text-xs font-bold text-white ${posColor[getPositions(pa.player)[0]] ?? 'bg-line-strong'}`}>
                      {getPositions(pa.player)[0]}
                    </span>
                    <PlayerPhoto player={{ name: pa.player.full_name, team: pa.player.team, position: pa.player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                    <span className="text-fg truncate">{pa.player.full_name}</span>
                    {pa.isKeeper && (
                      <span className="px-1 py-1 rounded-sm text-xs font-bold bg-amber-900/60 text-amber-400 border border-amber-700/50 leading-none">K</span>
                    )}
                    <span className="text-fg-subtle ml-auto text-xs">Rd {pa.round}</span>
                  </div>
                ))}
              </div>
              <div className="bg-red-950/30 border border-red-800/50 rounded-md p-3">
                <h3 className="text-xs font-bold text-negative mb-2">Biggest Reaches</h3>
                {biggestReaches.map((pa, i) => (
                  <div key={i} className="flex items-center gap-2 py-1 text-xs">
                    <span className="text-negative font-bold tabular-nums w-8">{pa.valueDiff}</span>
                    <span className={`px-1 py-1 rounded-sm text-xs font-bold text-white ${posColor[getPositions(pa.player)[0]] ?? 'bg-line-strong'}`}>
                      {getPositions(pa.player)[0]}
                    </span>
                    <PlayerPhoto player={{ name: pa.player.full_name, team: pa.player.team, position: pa.player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                    <span className="text-fg truncate">{pa.player.full_name}</span>
                    {pa.isKeeper && (
                      <span className="px-1 py-1 rounded-sm text-xs font-bold bg-amber-900/60 text-amber-400 border border-amber-700/50 leading-none">K</span>
                    )}
                    <span className="text-fg-subtle ml-auto text-xs">Rd {pa.round}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Full pick table */}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-line">
                    <th className="px-2 py-2 text-left text-fg-subtle font-semibold">Pick</th>
                    <th className="px-2 py-2 text-left text-fg-subtle font-semibold">Player</th>
                    <th className="px-2 py-2 text-center text-fg-subtle font-semibold">Pos</th>
                    <th className="px-2 py-2 text-right text-fg-subtle font-semibold">Rank</th>
                    <th className="px-2 py-2 text-right text-fg-subtle font-semibold">ADP</th>
                    <th className="px-2 py-2 text-right text-fg-subtle font-semibold">NFBC</th>
                    <th className="px-2 py-2 text-right text-fg-subtle font-semibold">Value</th>
                    <th className="px-2 py-2 text-right text-fg-subtle font-semibold">Z-Score</th>
                  </tr>
                </thead>
                <tbody>
                  {pickAnalysis.map((pa, i) => {
                    const pos = getPositions(pa.player)[0]
                    return (
                      <tr key={i} className="border-b border-line/50">
                        <td className="px-2 py-1 text-fg-muted font-mono tabular-nums">
                          {pa.round}.{String(pa.pickInRound).padStart(2, '0')}
                        </td>
                        <td className="px-2 py-1 text-white font-medium truncate max-w-[160px]">
                          <span className="flex items-center gap-1">
                            <PlayerPhoto player={{ name: pa.player.full_name, team: pa.player.team, position: pa.player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" className="mr-1" />
                            {pa.player.full_name}
                            {pa.isKeeper && (
                              <span className="px-1 py-1 rounded-sm text-xs font-bold bg-amber-900/60 text-amber-400 border border-amber-700/50 leading-none">K</span>
                            )}
                          </span>
                        </td>
                        <td className="px-2 py-1 text-center">
                          <span className={`px-1 py-1 rounded-sm text-xs font-bold text-white ${posColor[pos] ?? 'bg-line-strong'}`}>
                            {pos}
                          </span>
                        </td>
                        <td className="px-2 py-1 text-right text-fg-muted tabular-nums">#{pa.playerRank}</td>
                        <td className="px-2 py-1 text-right text-fg-subtle tabular-nums">
                          {pa.adp ? `#${Math.round(pa.adp)}` : '—'}
                        </td>
                        <td className="px-2 py-1 text-right text-fg-subtle tabular-nums">
                          {pa.player.fangraphs_adp != null ? `#${Math.round(pa.player.fangraphs_adp)}` : '—'}
                        </td>
                        <td className={`px-2 py-1 text-right font-bold tabular-nums ${pa.valueDiff > 0 ? 'text-positive' : pa.valueDiff < -5 ? 'text-negative' : 'text-warning'}`}>
                          {pa.valueDiff > 0 ? '+' : ''}{pa.valueDiff}
                        </td>
                        <td className={`px-2 py-1 text-right font-bold tabular-nums ${pa.zScore >= 0 ? 'text-positive' : 'text-negative'}`}>
                          {pa.zScore > 0 ? '+' : ''}{pa.zScore.toFixed(1)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Section 5: Category Strengths & Weaknesses */}
        {categoryStandings.length > 0 && (
          <div className="bg-surface rounded-lg border border-line mb-4">
            <div className="px-4 py-3 border-b border-line">
              <h2 className="font-bold text-white text-sm">Category Analysis</h2>
              <div className="text-xs text-fg-subtle mt-1">
                Expected: <span className={`font-bold ${(expectedWins ?? 0) >= 5.5 ? 'text-positive' : (expectedWins ?? 0) >= 4.5 ? 'text-warning' : 'text-negative'}`}>
                  {expectedWins?.toFixed(1) ?? '—'}
                </span> wins/week
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4 p-4">
              {/* Hitting */}
              <div>
                <h3 className="eyebrow mb-2">Hitting</h3>
                <div className="space-y-1">
                  {categoryStandings.filter(c => HITTING_CATS.some(h => h.key === c.catKey)).map(cat => {
                    const pct = Math.round(cat.winProb * 100)
                    const strategyBadge = {
                      target: { label: 'TARGET', cls: 'bg-emerald-900/60 text-emerald-300 border-emerald-700/50' },
                      lock: { label: 'LOCK', cls: 'bg-blue-900/60 text-accent-fg border-blue-700/50' },
                      punt: { label: 'PUNT', cls: 'bg-red-900/60 text-red-300 border-red-700/50' },
                      neutral: null,
                    }[cat.strategy]
                    return (
                      <div key={cat.catKey} className="space-y-1">
                        <div className="flex items-center gap-2">
                          <CategoryBar label={cat.label} value={cat.myTotal} isWeakest={cat.strategy === 'punt'} />
                        </div>
                        <div className="flex items-center gap-2 pl-12 text-xs">
                          <span className="text-fg-subtle">Rank: <span className="font-bold text-fg-muted">{cat.myRank}/{numTeams}</span></span>
                          <span className={`font-bold ${pct >= 60 ? 'text-positive' : pct >= 40 ? 'text-warning' : 'text-negative'}`}>{pct}% win</span>
                          {cat.gapAbove > 0 && <span className="text-fg-subtle">gap above: {cat.gapAbove.toFixed(1)}</span>}
                          {strategyBadge && (
                            <span className={`px-1 py-1 rounded-sm text-xs font-bold border leading-none ${strategyBadge.cls}`}>
                              {strategyBadge.label}
                            </span>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
              {/* Pitching */}
              <div>
                <h3 className="eyebrow mb-2">Pitching</h3>
                <div className="space-y-1">
                  {categoryStandings.filter(c => PITCHING_CATS.some(h => h.key === c.catKey)).map(cat => {
                    const pct = Math.round(cat.winProb * 100)
                    const strategyBadge = {
                      target: { label: 'TARGET', cls: 'bg-emerald-900/60 text-emerald-300 border-emerald-700/50' },
                      lock: { label: 'LOCK', cls: 'bg-blue-900/60 text-accent-fg border-blue-700/50' },
                      punt: { label: 'PUNT', cls: 'bg-red-900/60 text-red-300 border-red-700/50' },
                      neutral: null,
                    }[cat.strategy]
                    return (
                      <div key={cat.catKey} className="space-y-1">
                        <div className="flex items-center gap-2">
                          <CategoryBar label={cat.label} value={cat.myTotal} isWeakest={cat.strategy === 'punt'} />
                        </div>
                        <div className="flex items-center gap-2 pl-12 text-xs">
                          <span className="text-fg-subtle">Rank: <span className="font-bold text-fg-muted">{cat.myRank}/{numTeams}</span></span>
                          <span className={`font-bold ${pct >= 60 ? 'text-positive' : pct >= 40 ? 'text-warning' : 'text-negative'}`}>{pct}% win</span>
                          {cat.gapAbove > 0 && <span className="text-fg-subtle">gap above: {cat.gapAbove.toFixed(1)}</span>}
                          {strategyBadge && (
                            <span className={`px-1 py-1 rounded-sm text-xs font-bold border leading-none ${strategyBadge.cls}`}>
                              {strategyBadge.label}
                            </span>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Section 6: Waiver Wire Recommendations */}
        <div className="bg-surface rounded-lg border border-line mb-4">
          <div className="px-4 py-3 border-b border-line">
            <h2 className="font-bold text-white text-sm">Waiver Wire Recommendations</h2>
            <div className="text-xs text-fg-subtle mt-1">{undraftedPlayers.length} undrafted players</div>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 p-4">
            {/* Best Available */}
            <div>
              <h3 className="eyebrow mb-2">Best Available Overall</h3>
              <div className="space-y-1">
                {waiverRecs.bestAvailable.map((rec, i) => {
                  const pos = getPositions(rec.player)[0]
                  return (
                    <div key={i} className="flex items-center gap-2 py-1 text-xs">
                      <span className="text-fg-subtle w-4 text-right tabular-nums">{i + 1}.</span>
                      <span className={`px-1 py-1 rounded-sm text-xs font-bold text-white ${posColor[pos] ?? 'bg-line-strong'}`}>
                        {pos}
                      </span>
                      <PlayerPhoto player={{ name: rec.player.full_name, team: rec.player.team, position: rec.player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                      <span className="text-fg truncate flex-1">{rec.player.full_name}</span>
                      <span className="text-fg-subtle text-xs">#{rec.player.overall_rank}</span>
                      <span className={`text-xs font-bold tabular-nums ${rec.player.total_zscore >= 0 ? 'text-positive' : 'text-negative'}`}>
                        {rec.player.total_zscore > 0 ? '+' : ''}{rec.player.total_zscore.toFixed(1)}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Category Targets */}
            <div>
              <h3 className="eyebrow mb-2">Target Category Upgrades</h3>
              {waiverRecs.categoryTargets.size > 0 ? (
                <div className="space-y-2">
                  {[...waiverRecs.categoryTargets.entries()].map(([catLabel, recs]) => (
                    <div key={catLabel}>
                      <span className="text-xs font-bold text-positive">{catLabel}</span>
                      <div className="space-y-1 mt-1">
                        {recs.map((rec, i) => {
                          const pos = getPositions(rec.player)[0]
                          return (
                            <div key={i} className="flex items-center gap-2 py-1 text-xs">
                              <span className={`px-1 py-1 rounded-sm text-xs font-bold text-white ${posColor[pos] ?? 'bg-line-strong'}`}>
                                {pos}
                              </span>
                              <PlayerPhoto player={{ name: rec.player.full_name, team: rec.player.team, position: rec.player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                              <span className="text-fg truncate flex-1">{rec.player.full_name}</span>
                              <span className="text-fg-subtle text-xs truncate">{rec.reason}</span>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-fg-subtle text-xs">No target categories identified</p>
              )}
            </div>

            {/* Position Needs */}
            <div>
              <h3 className="eyebrow mb-2">Position Needs</h3>
              {waiverRecs.positionNeeds.length > 0 ? (
                <div className="space-y-1">
                  {waiverRecs.positionNeeds.map((rec, i) => {
                    const pos = getPositions(rec.player)[0]
                    return (
                      <div key={i} className="flex items-center gap-2 py-1 text-xs">
                        <span className="text-warning text-xs font-bold w-6">{rec.positionNeed}</span>
                        <span className={`px-1 py-1 rounded-sm text-xs font-bold text-white ${posColor[pos] ?? 'bg-line-strong'}`}>
                          {pos}
                        </span>
                        <PlayerPhoto player={{ name: rec.player.full_name, team: rec.player.team, position: rec.player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                        <span className="text-fg truncate flex-1">{rec.player.full_name}</span>
                        <span className="text-fg-subtle text-xs">#{rec.player.overall_rank}</span>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="text-positive text-xs">All starter slots filled</p>
              )}
            </div>
          </div>
        </div>

        {/* Section 7: Round-by-Round Draft Recap */}
        {fullPickLog.length > 0 && (
          <div className="bg-surface rounded-lg border border-line mb-4">
            <div className="px-4 py-3 border-b border-line">
              <h2 className="font-bold text-white text-sm">Draft Recap</h2>
              <div className="text-xs text-fg-subtle mt-1">{fullPickLog.length} picks &middot; {numTeams} teams &middot; {roundStarts.length} rounds</div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-line">
                    <th className="px-2 py-1 text-left text-fg-subtle font-semibold w-10">Rd</th>
                    {(() => {
                      const maxSize = roundStarts.reduce((max, start, r) => {
                        const end = r + 1 < roundStarts.length ? roundStarts[r + 1] : (pickSchedule.length || fullPickLog.length)
                        return Math.max(max, end - start)
                      }, numTeams)
                      return Array.from({ length: maxSize }, (_, i) => (
                        <th key={i} className="px-1 py-1 text-center text-fg-subtle font-semibold">
                          Pick {i + 1}
                        </th>
                      ))
                    })()}
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const totalRounds = roundStarts.length
                    const schedLen = pickSchedule.length || fullPickLog.length
                    const playerMap = new Map(allPlayers.map(p => [p.mlb_id, p]))
                    // Build pick grid from fullPickLog using roundStarts
                    const pickGrid: (typeof fullPickLog[0] | null)[][] = []
                    for (let r = 0; r < totalRounds; r++) {
                      const rStart = roundStarts[r]
                      const rEnd = r + 1 < roundStarts.length ? roundStarts[r + 1] : schedLen
                      const row: (typeof fullPickLog[0] | null)[] = []
                      for (let idx = rStart; idx < rEnd; idx++) {
                        row.push(fullPickLog.find(e => e.pickIndex === idx) ?? null)
                      }
                      pickGrid.push(row)
                    }
                    return pickGrid.map((row, r) => (
                      <tr key={r} className="border-b border-line/30">
                        <td className="px-2 py-1 text-fg-subtle font-bold tabular-nums">{r + 1}</td>
                        {row.map((pick, c) => {
                          if (!pick) return <td key={c} className="px-1 py-1 text-fg-subtle text-center">—</td>
                          const player = playerMap.get(pick.mlbId)
                          if (!player) return <td key={c} className="px-1 py-1 text-fg-subtle text-center">?</td>
                          const pos = getPositions(player)[0]
                          const isMyPick = pick.teamId === myTeamId
                          const isKeeper = keeperMlbIds.has(pick.mlbId)
                          return (
                            <td
                              key={c}
                              className={`px-1 py-1 text-center ${isMyPick ? 'bg-blue-950/40' : ''}`}
                            >
                              <div className="flex items-center justify-center gap-1">
                                <span className={`px-1 py-0 rounded-sm text-xs font-bold text-white ${posColor[pos] ?? 'bg-line-strong'}`}>
                                  {pos}
                                </span>
                                <span className={`truncate max-w-[60px] ${isMyPick ? 'text-accent-fg font-bold' : 'text-fg-muted'}`}>
                                  {(() => {
                                    const parts = player.full_name.split(' ')
                                    const suffixes = new Set(['Jr.', 'Jr', 'Sr.', 'Sr', 'II', 'III', 'IV', 'V'])
                                    while (parts.length > 1 && suffixes.has(parts[parts.length - 1])) parts.pop()
                                    return parts.length > 1 ? parts[parts.length - 1] : parts[0]
                                  })()}
                                </span>
                                {isKeeper && <span className="text-xs text-amber-400 font-bold">K</span>}
                              </div>
                            </td>
                          )
                        })}
                      </tr>
                    ))
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
