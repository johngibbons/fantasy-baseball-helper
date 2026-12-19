'use client'

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import Link from 'next/link'
import { getDraftBoard, recalculateDraftValues, RankedPlayer } from '@/lib/valuations-api'
import {
  fetchLeagueTeams,
  saveTeamsToStorage,
  teamDisplayName,
  keeperPickIndex,
  generateSnakeSchedule,
  keeperPickIndexFromSchedule,
  tradePickInSchedule,
  type LeagueKeeperEntry,
  type PickSchedule,
  type PickTrade,
} from '@/lib/league-teams'
import { roundForIndex, posInRound, buildUniformRoundStarts } from '@/lib/schedule-utils'
import { CURRENT_SEASON, seasonStorageKey } from '@/lib/season'
import { defaultDraftOrder } from '@/lib/draft-order'
import {
  analyzeCategoryStandings,
  detectStrategy,
  computeMCW,
  computeDraftScore,
  computeDesperationBonus,
  standingsConfidence,
  generateExplanation,
  expectedWeeklyWins,
  type CategoryAnalysis,
  type CategoryGain,
  type PlayerDraftScore,
  type DraftRecommendation,
} from '@/lib/draft-optimizer'
import { computeTiers } from '@/lib/tier-engine'
import { computeAvailability } from '@/lib/pick-predictor'
import { projectStandings, type ProjectedStanding, type PoolPlayer } from '@/lib/projected-standings'
import {
  ROSTER_SLOTS, POSITION_TO_SLOTS, SLOT_ORDER, STARTER_SLOT_COUNT,
  HITTER_STARTER_SLOT_COUNT, PITCHER_STARTER_SLOT_COUNT,
  benchContribution,
  pitcherRole, getPositions, getEligibleSlots, optimizeRoster, type RosterResult,
} from '@/lib/roster-optimizer'
import { getManagerProfile, getManagerName, getLeaguePosADP, LEAGUE_POS_ADP, getDraftHistory } from '@/lib/draft-history'
import {
  type CatDef, HITTING_CATS, PITCHING_CATS, ALL_CATS,
  posColor, getHeatColor, formatStat, computeTeamCategories,
} from '@/lib/draft-categories'
import { CategoryBar } from '@/components/CategoryBar'
import { ScoreDetailModal, type ScoreDetailData } from '@/components/ScoreDetailModal'
import { PlayerPhoto } from '@/components/PlayerPhoto'

// ── Position filter buttons ──
const POSITIONS = ['All', 'C', '1B', '2B', '3B', 'SS', 'OF', 'SP', 'RP']

// ── Default teams fallback ──
const DEFAULT_NUM_TEAMS = 10

// ── Default draft order (see src/lib/draft-order.ts) ──
const DEFAULT_DRAFT_ORDER: number[] = defaultDraftOrder(CURRENT_SEASON, DEFAULT_NUM_TEAMS)

// ── Snake order helper ──
function getActiveTeamId(pickIndex: number, order: number[]): number {
  if (order.length === 0) return -1
  const numTeams = order.length
  const round = Math.floor(pickIndex / numTeams)
  const posInRound = pickIndex % numTeams
  // Snake: even rounds go forward, odd rounds go backward
  return round % 2 === 0 ? order[posInRound] : order[numTeams - 1 - posInRound]
}

// ── Picks until a team's next turn (schedule-based) ──
function getPicksUntilNextTurn(currentPickIndex: number, schedule: number[], teamId: number, skipIndices?: Set<number>): number {
  if (schedule.length === 0) return 999
  for (let i = currentPickIndex + 1; i < schedule.length; i++) {
    if (schedule[i] === teamId && !(skipIndices?.has(i))) return i - currentPickIndex
  }
  return 999
}

// ── Types ──
interface DraftTeam { id: number; name: string }

// localStorage keys carry the season, so a finished draft (or last season's
// keeper export) is never restored as the current season's board and then
// saved to the server under the current season.
const DRAFT_STATE_KEY = seasonStorageKey('draftState')
const LEAGUE_KEEPERS_KEY = seasonStorageKey('leagueKeepers')

/** Load keeper entries from localStorage */
function loadKeepersFromStorage(): LeagueKeeperEntry[] {
  try {
    const raw = localStorage.getItem(LEAGUE_KEEPERS_KEY)
    if (raw) return JSON.parse(raw)
  } catch { /* ignore */ }
  return []
}

interface DraftState {
  picks: [number, number][]  // [mlbId, teamId][]
  myTeamId: number | null
  draftOrder: number[]
  currentPickIndex: number
  keeperMlbIds?: number[]
  pickSchedule?: number[]
  pickTrades?: PickTrade[]
  pickLog?: { pickIndex: number; mlbId: number; teamId: number }[]
  leagueKeepers?: LeagueKeeperEntry[]
  roundStarts?: number[]
}

export default function DraftBoardPage() {
  const [allPlayers, setAllPlayers] = useState<RankedPlayer[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [searchText, setSearchText] = useState('')
  const [posFilter, setPosFilter] = useState('All')
  const [showDrafted, setShowDrafted] = useState(false)
  const [recalcData, setRecalcData] = useState<Map<number, RankedPlayer> | null>(null)
  const [recalculating, setRecalculating] = useState(false)
  const PAGE_SIZE = 100
  const [sortKey, setSortKey] = useState<'rank' | 'espn' | 'adp' | 'nfbc' | 'avail' | 'name' | 'pos' | 'team' | 'value' | 'score'>('rank')
  const [sortAsc, setSortAsc] = useState(true)
  const [page, setPage] = useState(0)
  const [mobileTab, setMobileTab] = useState<'board' | 'info'>('board')

  // ── Team-aware draft state ──
  const [leagueTeams, setLeagueTeams] = useState<DraftTeam[]>([])
  const [draftPicks, setDraftPicks] = useState<Map<number, number>>(new Map()) // mlb_id → teamId
  const [myTeamId, setMyTeamId] = useState<number | null>(null)
  const [draftOrder, setDraftOrder] = useState<number[]>([])
  const [currentPickIndex, setCurrentPickIndex] = useState(0)
  const [showDraftOrder, setShowDraftOrder] = useState(false)
  const [overrideTeam, setOverrideTeam] = useState<number | null>(null)
  const [pickSchedule, setPickSchedule] = useState<PickSchedule>([])
  const [roundStarts, setRoundStarts] = useState<number[]>([])
  const [pickTrades, setPickTrades] = useState<PickTrade[]>([])
  const [showPickTrader, setShowPickTrader] = useState(false)
  const [pickLog, setPickLog] = useState<{ pickIndex: number; mlbId: number; teamId: number }[]>([])
  const [showProjected, setShowProjected] = useState(false)
  const [scoreDetailPlayer, setScoreDetailPlayer] = useState<number | null>(null)

  // ── Keeper state ──
  const [leagueKeepersData, setLeagueKeepersData] = useState<LeagueKeeperEntry[]>([])
  const [keeperMlbIds, setKeeperMlbIds] = useState<Set<number>>(new Set())

  // ── Server sync state ──
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stateRestoredRef = useRef(false)

  // ── Derived state (backward-compatible) ──
  const draftedIds = useMemo(() => new Set(draftPicks.keys()), [draftPicks])
  const myPickIds = useMemo(() => {
    if (!myTeamId) return new Set<number>()
    return new Set([...draftPicks].filter(([, tid]) => tid === myTeamId).map(([id]) => id))
  }, [draftPicks, myTeamId])

  // ── Active team on the clock ──
  const activeTeamId = useMemo(
    () => overrideTeam ?? (pickSchedule.length > 0 ? pickSchedule[currentPickIndex] : getActiveTeamId(currentPickIndex, draftOrder)),
    [currentPickIndex, draftOrder, overrideTeam, pickSchedule]
  )
  const activeTeam = useMemo(
    () => leagueTeams.find((t) => t.id === activeTeamId),
    [leagueTeams, activeTeamId]
  )
  // ── Keeper pick indices (snake draft positions occupied by keepers) ──
  const keeperPickIndices = useMemo(() => {
    if (leagueKeepersData.length === 0 || draftOrder.length === 0) return new Set<number>()
    const indices = new Set<number>()
    for (const k of leagueKeepersData) {
      const idx = pickSchedule.length > 0 && roundStarts.length > 0
        ? keeperPickIndexFromSchedule(k.teamId, k.roundCost, pickSchedule, roundStarts, indices)
        : keeperPickIndex(k.teamId, k.roundCost, draftOrder)
      if (idx >= 0) indices.add(idx)
    }
    return indices
  }, [leagueKeepersData, draftOrder, pickSchedule, roundStarts])

  // ── Lookup maps for draft log ──
  const keeperByIndex = useMemo(() => {
    const m = new Map<number, LeagueKeeperEntry>()
    if (leagueKeepersData.length === 0 || draftOrder.length === 0) return m
    const usedIndices = new Set<number>()
    for (const k of leagueKeepersData) {
      const idx = pickSchedule.length > 0 && roundStarts.length > 0
        ? keeperPickIndexFromSchedule(k.teamId, k.roundCost, pickSchedule, roundStarts, usedIndices)
        : keeperPickIndex(k.teamId, k.roundCost, draftOrder)
      if (idx >= 0) {
        m.set(idx, k)
        usedIndices.add(idx)
      }
    }
    return m
  }, [leagueKeepersData, draftOrder, pickSchedule, roundStarts])

  const pickLogByIndex = useMemo(() => {
    const m = new Map<number, { mlbId: number; teamId: number }>()
    for (const entry of pickLog) m.set(entry.pickIndex, entry)
    return m
  }, [pickLog])

  const tradeByIndex = useMemo(() => {
    const m = new Map<number, PickTrade>()
    for (const t of pickTrades) m.set(t.pickIndex, t)
    return m
  }, [pickTrades])

  // ── Draft log: round-grouped schedule ──
  type DraftSlot = {
    pickIndex: number
    round: number
    pickInRound: number
    teamId: number
    status: 'keeper' | 'drafted' | 'current' | 'upcoming'
    keeper?: LeagueKeeperEntry
    player?: RankedPlayer
    trade?: PickTrade
  }
  const draftRounds = useMemo(() => {
    if (pickSchedule.length === 0 || roundStarts.length === 0) return []
    const rounds: { round: number; label: string; slots: DraftSlot[] }[] = []
    let currentRoundSlots: DraftSlot[] = []
    let currentRoundNum = 0
    for (let i = 0; i < pickSchedule.length; i++) {
      const roundNum = roundForIndex(i, roundStarts)
      if (roundNum !== currentRoundNum || i === 0) {
        if (currentRoundSlots.length > 0) {
          rounds.push({
            round: currentRoundNum,
            label: currentRoundNum >= 25 ? `Supplemental ${currentRoundNum - 24}` : `Round ${currentRoundNum + 1}`,
            slots: currentRoundSlots,
          })
        }
        currentRoundNum = roundNum
        currentRoundSlots = []
      }
      const keeper = keeperByIndex.get(i)
      const logEntry = pickLogByIndex.get(i)
      const trade = tradeByIndex.get(i)
      let status: DraftSlot['status'] = 'upcoming'
      let player: RankedPlayer | undefined
      if (keeper) {
        status = 'keeper'
        player = allPlayers.find(p => p.mlb_id === keeper.mlb_id)
      } else if (logEntry) {
        status = 'drafted'
        player = allPlayers.find(p => p.mlb_id === logEntry.mlbId)
      } else if (i === currentPickIndex) {
        status = 'current'
      }
      currentRoundSlots.push({
        pickIndex: i,
        round: roundNum + 1,
        pickInRound: posInRound(i, roundStarts) + 1,
        teamId: pickSchedule[i],
        status,
        keeper,
        player,
        trade: trade || undefined,
      })
    }
    if (currentRoundSlots.length > 0) {
      rounds.push({
        round: currentRoundNum,
        label: currentRoundNum >= 25 ? `Supplemental ${currentRoundNum - 24}` : `Round ${currentRoundNum + 1}`,
        slots: currentRoundSlots,
      })
    }
    return rounds
  }, [pickSchedule, roundStarts, keeperByIndex, pickLogByIndex, tradeByIndex, allPlayers, currentPickIndex])

  const draftLogCurrentPickRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (draftLogCurrentPickRef.current) {
      draftLogCurrentPickRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [currentPickIndex])

  const currentRound = roundStarts.length > 0 ? roundForIndex(currentPickIndex, roundStarts) + 1 : 1
  const currentPickInRound = roundStarts.length > 0 ? posInRound(currentPickIndex, roundStarts) + 1 : currentPickIndex + 1

  // ── Team name lookup ──
  const teamNameMap = useMemo(() => {
    const m = new Map<number, string>()
    for (const t of leagueTeams) m.set(t.id, t.name)
    m.set(-1, 'Unknown')
    return m
  }, [leagueTeams])

  const getTeamAbbrev = useCallback((teamId: number) => {
    const name = teamNameMap.get(teamId) ?? `T${teamId}`
    // Use first 3 chars or abbreviation
    if (name.startsWith('Team ')) return name.slice(5)
    return name.slice(0, 4).toUpperCase()
  }, [teamNameMap])

  // ── Load players + restore state ──
  useEffect(() => {
    getDraftBoard()
      .then((data) => setAllPlayers(data.players))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))

    // Restore saved state — try server first, fall back to localStorage
    const restoreFromState = (state: DraftState, loadLocalKeepers: boolean) => {
      if (state.picks) {
        setDraftPicks(new Map(state.picks))
        setMyTeamId(state.myTeamId ?? null)
        setDraftOrder(state.draftOrder ?? [])
        setCurrentPickIndex(state.currentPickIndex ?? 0)
        if (state.keeperMlbIds) {
          setKeeperMlbIds(new Set(state.keeperMlbIds))
        }
        if (state.pickSchedule && state.pickSchedule.length > 0) {
          setPickSchedule(state.pickSchedule)
        }
        if (state.pickTrades && state.pickTrades.length > 0) {
          setPickTrades(state.pickTrades)
        }
        if (state.pickLog && state.pickLog.length > 0) {
          setPickLog(state.pickLog)
        }
        if (state.roundStarts && state.roundStarts.length > 0) {
          setRoundStarts(state.roundStarts)
        } else if (state.pickSchedule && state.pickSchedule.length > 0) {
          // Backwards compat: build uniform roundStarts if not in state
          const numTeams = (state.draftOrder ?? []).length || 10
          setRoundStarts(buildUniformRoundStarts(state.pickSchedule.length, numTeams))
        }
        if (state.leagueKeepers && state.leagueKeepers.length > 0) {
          setLeagueKeepersData(state.leagueKeepers)
        } else if (loadLocalKeepers) {
          // Only fall back to localStorage keepers if the state doesn't include them
          const keepers = loadKeepersFromStorage()
          if (keepers.length > 0) {
            setLeagueKeepersData(keepers)
          }
        }
      }
    }

    const restoreFromLocalStorage = () => {
      try {
        const saved = localStorage.getItem(DRAFT_STATE_KEY)
        if (saved) {
          const state: DraftState = JSON.parse(saved)
          if (state.picks) {
            restoreFromState(state, true)
          }
          // Old format migration
          else if ((saved as unknown as { drafted?: number[]; myPicks?: number[] }).drafted) {
            const oldState = JSON.parse(saved) as { drafted?: number[]; myPicks?: number[] }
            const picks = new Map<number, number>()
            const oldMyPicks = new Set<number>(oldState.myPicks || [])
            for (const id of (oldState.drafted || [])) {
              if (oldMyPicks.has(id)) {
                picks.set(id, 0)
              } else {
                picks.set(id, -1)
              }
            }
            setDraftPicks(picks)
          }
        }
      } catch {}
    }

    fetch(`/api/v2/draft/state?season=${CURRENT_SEASON}`)
      .then((res) => {
        if (!res.ok) throw new Error('Server error')
        return res.json()
      })
      .then((data) => {
        if (data.state) {
          restoreFromState(data.state as DraftState, false)
        } else {
          restoreFromLocalStorage()
        }
        stateRestoredRef.current = true
      })
      .catch(() => {
        restoreFromLocalStorage()
        stateRestoredRef.current = true
      })
  }, [])

  // ── Auto-generate schedule from draftOrder (only if no trades) ──
  useEffect(() => {
    if (draftOrder.length === 0) return
    if (pickTrades.length === 0) {
      setPickSchedule(generateSnakeSchedule(draftOrder))
    }
  }, [draftOrder, pickTrades.length])

  // ── Load teams (shared logic) ──
  useEffect(() => {
    fetchLeagueTeams().then((teams) => {
      setLeagueTeams(teams)
      saveTeamsToStorage(teams)
      setDraftOrder(prev => prev.length > 0 ? prev : DEFAULT_DRAFT_ORDER)
    })
  }, [])

  // ── Migrate old myPicks to use actual myTeamId once set ──
  useEffect(() => {
    if (myTeamId == null) return
    setDraftPicks(prev => {
      let changed = false
      const next = new Map(prev)
      for (const [mlbId, tid] of next) {
        if (tid === 0) {
          next.set(mlbId, myTeamId)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [myTeamId])

  // ── Pre-fill keepers into draft picks ──
  useEffect(() => {
    if (leagueKeepersData.length === 0 || draftOrder.length === 0) return
    // Only pre-fill if no non-keeper picks exist yet (fresh draft)
    const nonKeeperPicks = [...draftPicks.entries()].filter(([id]) => !keeperMlbIds.has(id))
    if (nonKeeperPicks.length > 0) return

    const newPicks = new Map(draftPicks)
    const newKeeperIds = new Set(keeperMlbIds)
    let changed = false

    for (const k of leagueKeepersData) {
      if (!newPicks.has(k.mlb_id)) {
        newPicks.set(k.mlb_id, k.teamId)
        newKeeperIds.add(k.mlb_id)
        changed = true
      }
    }

    if (changed) {
      setDraftPicks(newPicks)
      setKeeperMlbIds(newKeeperIds)

      // Set currentPickIndex to first non-keeper slot
      let startIdx = 0
      const keeperIndices = new Set<number>()
      for (const k of leagueKeepersData) {
        const idx = keeperPickIndex(k.teamId, k.roundCost, draftOrder)
        if (idx >= 0) keeperIndices.add(idx)
      }
      while (keeperIndices.has(startIdx)) startIdx++
      setCurrentPickIndex(startIdx)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueKeepersData, draftOrder])

  // ── Load/reload keepers from localStorage ──
  const handleLoadKeepers = useCallback(() => {
    const keepers = loadKeepersFromStorage()
    if (keepers.length === 0) return

    setLeagueKeepersData(keepers)
    const newPicks = new Map(draftPicks)
    const newKeeperIds = new Set<number>()

    // Remove old keeper picks first
    for (const id of keeperMlbIds) {
      newPicks.delete(id)
    }

    // Add new keeper picks
    for (const k of keepers) {
      newPicks.set(k.mlb_id, k.teamId)
      newKeeperIds.add(k.mlb_id)
    }

    setDraftPicks(newPicks)
    setKeeperMlbIds(newKeeperIds)
  }, [draftPicks, keeperMlbIds])

  // ── Save state to localStorage + server (debounced) ──
  useEffect(() => {
    if (allPlayers.length > 0 && stateRestoredRef.current) {
      const state: DraftState = {
        picks: [...draftPicks.entries()],
        myTeamId,
        draftOrder,
        currentPickIndex,
        keeperMlbIds: [...keeperMlbIds],
        pickSchedule,
        pickTrades,
        pickLog,
        leagueKeepers: leagueKeepersData,
        roundStarts,
      }
      localStorage.setItem(DRAFT_STATE_KEY, JSON.stringify(state))

      // Debounced server save (2s)
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        setSaveStatus('saving')
        fetch('/api/v2/draft/state', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ season: CURRENT_SEASON, state }),
        })
          .then((res) => {
            if (!res.ok) throw new Error('Save failed')
            setSaveStatus('saved')
            fadeTimerRef.current = setTimeout(() => setSaveStatus('idle'), 3000)
          })
          .catch(() => {
            setSaveStatus('error')
          })
      }, 2000)
    }
  }, [draftPicks, myTeamId, draftOrder, currentPickIndex, allPlayers.length, keeperMlbIds, pickSchedule, roundStarts, pickTrades, pickLog, leagueKeepersData])

  // ── Draft actions ──
  const draftPlayer = useCallback((mlbId: number) => {
    const teamId = overrideTeam ?? (pickSchedule.length > 0 ? pickSchedule[currentPickIndex] : getActiveTeamId(currentPickIndex, draftOrder))
    setDraftPicks(prev => new Map(prev).set(mlbId, teamId))
    setPickLog(prev => [...prev, { pickIndex: currentPickIndex, mlbId, teamId }])
    // Advance past keeper-occupied slots
    let nextIdx = currentPickIndex + 1
    while (keeperPickIndices.has(nextIdx)) nextIdx++
    setCurrentPickIndex(nextIdx)
    setOverrideTeam(null)
  }, [currentPickIndex, draftOrder, overrideTeam, keeperPickIndices, pickSchedule])

  const undoLastPick = useCallback(() => {
    if (currentPickIndex <= 0 && draftPicks.size === 0) return
    // Find the last non-keeper pick (by insertion order)
    const entries = [...draftPicks.entries()]
    if (entries.length === 0) return
    // Walk backwards to find last non-keeper entry
    let lastNonKeeper: number | null = null
    for (let i = entries.length - 1; i >= 0; i--) {
      if (!keeperMlbIds.has(entries[i][0])) {
        lastNonKeeper = entries[i][0]
        break
      }
    }
    if (lastNonKeeper == null) return // all remaining picks are keepers
    setDraftPicks(prev => {
      const next = new Map(prev)
      next.delete(lastNonKeeper)
      return next
    })
    // Remove last non-keeper entry from pickLog
    setPickLog(prev => {
      const copy = [...prev]
      for (let i = copy.length - 1; i >= 0; i--) {
        if (!keeperMlbIds.has(copy[i].mlbId)) {
          copy.splice(i, 1)
          break
        }
      }
      return copy
    })
    // Move pick index backward, skipping keeper slots
    let prevIdx = currentPickIndex - 1
    while (prevIdx >= 0 && keeperPickIndices.has(prevIdx)) prevIdx--
    setCurrentPickIndex(Math.max(0, prevIdx))
  }, [currentPickIndex, draftPicks, keeperMlbIds, keeperPickIndices])

  const undoPick = useCallback((mlbId: number) => {
    if (keeperMlbIds.has(mlbId)) return // cannot undo keeper picks
    setDraftPicks(prev => {
      const next = new Map(prev)
      next.delete(mlbId)
      return next
    })
    setPickLog(prev => prev.filter(e => e.mlbId !== mlbId))
    // Don't change currentPickIndex for individual undo — only last pick undo adjusts it
  }, [keeperMlbIds])

  const resetDraft = () => {
    if (confirm('Reset all draft picks? (Draft order, keepers, and pick trades will be preserved)')) {
      setRecalcData(null)
      setOverrideTeam(null)
      setPickLog([])

      // Re-apply keepers from localStorage
      const keepers = loadKeepersFromStorage()
      const newPicks = new Map<number, number>()
      const newKeeperIds = new Set<number>()
      const keeperIndicesSet = new Set<number>()

      for (const k of keepers) {
        newPicks.set(k.mlb_id, k.teamId)
        newKeeperIds.add(k.mlb_id)
        const idx = pickSchedule.length > 0 && roundStarts.length > 0
          ? keeperPickIndexFromSchedule(k.teamId, k.roundCost, pickSchedule, roundStarts, keeperIndicesSet)
          : keeperPickIndex(k.teamId, k.roundCost, draftOrder)
        if (idx >= 0) keeperIndicesSet.add(idx)
      }

      setLeagueKeepersData(keepers)
      setDraftPicks(newPicks)
      setKeeperMlbIds(newKeeperIds)

      // Find first non-keeper slot
      let startIdx = 0
      while (keeperIndicesSet.has(startIdx)) startIdx++
      setCurrentPickIndex(startIdx)
    }
  }

  // ── Auto-recalculate values after every pick ──
  useEffect(() => {
    if (draftedIds.size === 0) {
      setRecalcData(null)
      return
    }
    setRecalculating(true)
    const timeout = setTimeout(async () => {
      try {
        const { players } = await recalculateDraftValues([...draftedIds])
        const map = new Map<number, RankedPlayer>()
        for (const p of players) map.set(p.mlb_id, p)
        setRecalcData(map)
      } catch (e) {
        console.error('Recalculation failed:', e)
      } finally {
        setRecalculating(false)
      }
    }, 300)
    return () => { clearTimeout(timeout); setRecalculating(false) }
  }, [draftedIds.size]) // eslint-disable-line react-hooks/exhaustive-deps

  // Reset pagination when filters or sort change
  useEffect(() => { setPage(0) }, [posFilter, searchText, showDrafted, sortKey, sortAsc])

  /** Get the effective value for a player — uses recalculated data if available */
  const getPlayerValue = (p: RankedPlayer): number => {
    if (recalcData) {
      const recalc = recalcData.get(p.mlb_id)
      if (recalc) return recalc.total_zscore
    }
    return p.total_zscore
  }

  // ── Filtered available players (multi-eligibility aware) ──
  const available = useMemo(() => {
    let list = showDrafted
      ? [...allPlayers]
      : allPlayers.filter((p) => !draftedIds.has(p.mlb_id))
    if (posFilter !== 'All') {
      list = list.filter((p) => {
        const positions = getPositions(p)
        // Map filter positions: OF filter should match LF/CF/RF too
        if (posFilter === 'OF') {
          return positions.some((pos) => ['OF', 'LF', 'CF', 'RF'].includes(pos))
        }
        return positions.includes(posFilter) || p.primary_position === posFilter
      })
    }
    if (searchText) {
      const q = searchText.toLowerCase()
      list = list.filter((p) => p.full_name.toLowerCase().includes(q))
    }
    return list
  }, [allPlayers, draftedIds, posFilter, searchText, showDrafted])

  const drafted = useMemo(() => {
    return allPlayers.filter((p) => draftedIds.has(p.mlb_id)).sort((a, b) => a.overall_rank - b.overall_rank)
  }, [allPlayers, draftedIds])

  const myTeam = useMemo(() => {
    return allPlayers.filter((p) => myPickIds.has(p.mlb_id)).sort((a, b) => a.overall_rank - b.overall_rank)
  }, [allPlayers, myPickIds])

  const myTeamZScore = useMemo(() => myTeam.reduce((s, p) => s + (p.total_zscore || 0), 0), [myTeam])

  // ── Per-team roster optimization (shared across memos) ──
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

  // ── My team roster assignment (derived from teamRosters) ──
  const rosterState = useMemo(
    () => teamRosters.get(myTeamId!) ?? optimizeRoster([]),
    [teamRosters, myTeamId]
  )

  // ── Category balance (my team: starters at full weight, bench weighted by player type) ──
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

  // ── Draft comparison: all teams' category totals (starters full, bench discounted) ──
  const teamCategories = useMemo(
    () => computeTeamCategories(teamRosters, teamNameMap),
    [teamRosters, teamNameMap],
  )

  // ── Category standings analysis (MCW model) ──
  const categoryStandings = useMemo((): CategoryAnalysis[] => {
    if (!myTeamId || teamCategories.rows.length < 2) return []
    const numTeams = leagueTeams.length || DEFAULT_NUM_TEAMS
    const myRow = teamCategories.rows.find(r => r.teamId === myTeamId)
    if (!myRow) return []

    const raw = analyzeCategoryStandings(
      myTeamId,
      myRow.totals,
      teamCategories.rows,
      ALL_CATS.map(c => ({ key: c.key, label: c.label })),
      numTeams
    )
    return detectStrategy(raw, myTeam.length, numTeams)
  }, [myTeamId, teamCategories, leagueTeams.length, myTeam.length])

  // ── Other teams' totals per category (sorted desc, for MCW computation) ──
  const otherTeamTotals = useMemo((): Record<string, number[]> => {
    if (!myTeamId) return {}
    const result: Record<string, number[]> = {}
    const otherRows = teamCategories.rows.filter(r => r.teamId !== myTeamId)
    for (const cat of ALL_CATS) {
      result[cat.key] = otherRows
        .map(r => r.totals[cat.key] ?? 0)
        .sort((a, b) => b - a)
    }
    return result
  }, [myTeamId, teamCategories])

  // ── Strategy map (catKey → strategy string) ──
  const strategyMap = useMemo((): Record<string, CategoryAnalysis['strategy']> => {
    const map: Record<string, CategoryAnalysis['strategy']> = {}
    for (const s of categoryStandings) {
      map[s.catKey] = s.strategy
    }
    return map
  }, [categoryStandings])

  // ── Expected weekly wins ──
  const expectedWins = useMemo(() => {
    if (categoryStandings.length === 0) return null
    return expectedWeeklyWins(categoryStandings)
  }, [categoryStandings])

  // ── Best available by need ──
  const bestByNeed = useMemo(() => {
    const results: { slot: string; player: RankedPlayer }[] = []
    const availablePlayers = allPlayers.filter((p) => !draftedIds.has(p.mlb_id))
    for (const slot of SLOT_ORDER) {
      if (slot === 'BE') continue // skip bench for best-available suggestions
      if ((rosterState.remainingCapacity[slot] || 0) <= 0) continue
      const best = availablePlayers.find((p) => getEligibleSlots(p).includes(slot))
      if (best) results.push({ slot, player: best })
    }
    return results
  }, [allPlayers, draftedIds, rosterState.remainingCapacity])

  // ── ADP value picks ──
  const adpSteals = useMemo(() => {
    const availablePlayers = allPlayers.filter((p) => !draftedIds.has(p.mlb_id))
    return availablePlayers
      .filter((p) => p.adp_diff != null && p.adp_diff < -10)
      .sort((a, b) => (a.adp_diff ?? 0) - (b.adp_diff ?? 0))
      .slice(0, 3)
  }, [allPlayers, draftedIds])

  // ── Per-category standardization stats for z-score normalization ──
  // Full standardization (subtract mean, divide by stdev) equalizes hitter/pitcher
  // contributions. Without centering, hitter counting stats have much higher means
  // than pitcher rate stats, creating a ~12-point inherent offset in raw sums.
  const catStats = useMemo(() => {
    const availablePlayers = allPlayers.filter((p) => !draftedIds.has(p.mlb_id))
    const numTeams = leagueTeams.length || DEFAULT_NUM_TEAMS
    const draftableLimit = pickSchedule.length > 0 ? pickSchedule.length : numTeams * 25
    const normPool = [...availablePlayers].sort((a, b) => a.overall_rank - b.overall_rank).slice(0, draftableLimit)
    const stats: Record<string, { mean: number; stdev: number }> = {}
    for (const cat of ALL_CATS) {
      const isHitterCat = HITTING_CATS.some(c => c.key === cat.key)
      const relevant = normPool.filter(p =>
        isHitterCat ? p.player_type === 'hitter' : p.player_type === 'pitcher'
      )
      const values = relevant.map(p => (p[cat.key as keyof RankedPlayer] as number) ?? 0)
      const mean = values.reduce((s, v) => s + v, 0) / (values.length || 1)
      const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length || 1)
      stats[cat.key] = { mean, stdev: Math.sqrt(variance) || 1 }
    }
    return stats
  }, [allPlayers, draftedIds, leagueTeams.length, pickSchedule.length])

  // Sum of standardized z-scores (centered + scaled) — used for VONA and BPA scoring
  const getNormalizedValue = useCallback((p: RankedPlayer): number => {
    const cats = p.player_type === 'pitcher' ? PITCHING_CATS : HITTING_CATS
    let total = 0
    for (const cat of cats) {
      const recalc = recalcData?.get(p.mlb_id)
      const raw = recalc
        ? (recalc[cat.key as keyof RankedPlayer] as number) ?? 0
        : (p[cat.key as keyof RankedPlayer] as number) ?? 0
      const { mean, stdev } = catStats[cat.key]
      total += (raw - mean) / stdev
    }
    return total
  }, [catStats, recalcData])

  // ── Replacement levels for surplus value (VORP) ──
  const POSITION_DEMAND_SLOTS: Record<string, number> = { C: 1, '1B': 1, '2B': 1, '3B': 1, SS: 1, OF: 3, SP: 3, RP: 2 }
  const OF_ALIASES: Record<string, string> = { LF: 'OF', CF: 'OF', RF: 'OF' }
  const normalizePos = (pos: string) => OF_ALIASES[pos] ?? pos

  const replacementLevels = useMemo(() => {
    const availablePlayers = allPlayers.filter((p) => !draftedIds.has(p.mlb_id))
    const numTeams = leagueTeams.length || DEFAULT_NUM_TEAMS
    const byPos: Record<string, number[]> = {}
    for (const p of availablePlayers) {
      const nv = getNormalizedValue(p)
      if (p.player_type === 'pitcher') {
        const pos = pitcherRole(p)
        if (POSITION_DEMAND_SLOTS[pos] != null) {
          if (!byPos[pos]) byPos[pos] = []
          byPos[pos].push(nv)
        }
      } else {
        for (const rawPos of getPositions(p)) {
          const pos = normalizePos(rawPos)
          if (POSITION_DEMAND_SLOTS[pos] != null) {
            if (!byPos[pos]) byPos[pos] = []
            byPos[pos].push(nv)
          }
        }
      }
    }
    const levels: Record<string, number> = {}
    for (const [pos, slots] of Object.entries(POSITION_DEMAND_SLOTS)) {
      const nvs = (byPos[pos] || []).sort((a, b) => b - a)
      const depth = slots * numTeams
      const idx = Math.min(depth - 1, nvs.length - 1)
      levels[pos] = idx >= 0 ? nvs[idx] : 0
    }
    return levels
  }, [allPlayers, draftedIds, catStats, leagueTeams.length]) // eslint-disable-line react-hooks/exhaustive-deps

  const getSurplusValue = useCallback((p: RankedPlayer, nv: number): number => {
    const positions = p.player_type === 'pitcher'
      ? [pitcherRole(p)]
      : [...new Set(getPositions(p).map(normalizePos))]
    let best: number | null = null
    for (const pos of positions) {
      const repl = replacementLevels[pos]
      if (repl != null) {
        const surplus = nv - repl
        if (best === null || surplus > best) best = surplus
      }
    }
    return best ?? nv
  }, [replacementLevels])

  // ── Picks until my next turn (needed by window VONA and availability) ──
  const picksUntilMine = useMemo(
    () => myTeamId != null ? getPicksUntilNextTurn(currentPickIndex, pickSchedule.length > 0 ? pickSchedule : draftOrder, myTeamId, keeperPickIndices) : 999,
    [currentPickIndex, draftOrder, myTeamId, pickSchedule, keeperPickIndices]
  )

  // ── Keeper-adjusted availability helpers ──
  // Count non-keeper picks made so far (competitive picks before currentPickIndex)
  const competitivePicksSoFar = useMemo(() => {
    let count = 0
    for (let i = 0; i < currentPickIndex; i++) {
      if (!keeperPickIndices.has(i)) count++
    }
    return count
  }, [currentPickIndex, keeperPickIndices])

  // Count non-keeper picks between current and my next turn
  const competitivePicksUntilMine = useMemo(() => {
    if (picksUntilMine >= 999) return 999
    const myNextPick = currentPickIndex + picksUntilMine
    let count = 0
    for (let i = currentPickIndex + 1; i < myNextPick; i++) {
      if (!keeperPickIndices.has(i)) count++
    }
    return count
  }, [currentPickIndex, picksUntilMine, keeperPickIndices])

  // Sorted ADPs of kept players (for binary-search counting how many are below a given ADP)
  const keptAdpsSorted = useMemo(() => {
    const adps: number[] = []
    for (const k of leagueKeepersData) {
      const player = allPlayers.find(p => p.mlb_id === k.mlb_id)
      if (player?.blended_adp != null) adps.push(player.blended_adp)
    }
    return adps.sort((a, b) => a - b)
  }, [leagueKeepersData, allPlayers])

  const countKeptBelowAdp = useCallback((adp: number): number => {
    // Binary search for count of kept ADPs <= adp
    let lo = 0, hi = keptAdpsSorted.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (keptAdpsSorted[mid] <= adp) lo = mid + 1
      else hi = mid
    }
    return lo
  }, [keptAdpsSorted])

  // ── VONA (Value Over Next Available) — window-based ──
  // Uses availability-weighted expected replacement value instead of literal next-best.
  // For each position, computes what you'd realistically get if you wait until your
  // next pick, accounting for the probability each alternative gets taken.
  const vonaMap = useMemo(() => {
    const availablePlayers = allPlayers.filter((p) => !draftedIds.has(p.mlb_id))
    const byPosition: Record<string, { player: RankedPlayer; nv: number; adp: number }[]> = {}
    for (const p of availablePlayers) {
      const nv = getNormalizedValue(p)
      const adp = p.blended_adp ?? 999
      for (const pos of getPositions(p)) {
        if (!byPosition[pos]) byPosition[pos] = []
        byPosition[pos].push({ player: p, nv, adp })
      }
    }
    for (const pos of Object.keys(byPosition)) {
      byPosition[pos].sort((a, b) => b.nv - a.nv)
    }
    // Compute window VONA at a single position for a given player
    const windowVonaAtPosition = (mlbId: number, myValue: number, pos: string): number => {
      const posPlayers = byPosition[pos] || []
      const alternatives: { nv: number; adp: number }[] = []
      for (const entry of posPlayers) {
        if (entry.player.mlb_id !== mlbId) {
          alternatives.push(entry)
        }
      }
      if (alternatives.length === 0) return myValue
      let expectedReplacement = 0
      let pAllGoneSoFar = 1.0
      for (const alt of alternatives) {
        const pAvail = computeAvailability(alt.adp, competitivePicksSoFar, competitivePicksUntilMine, countKeptBelowAdp(alt.adp))
        const pIsBest = pAllGoneSoFar * pAvail
        expectedReplacement += alt.nv * pIsBest
        pAllGoneSoFar *= (1 - pAvail)
      }
      return myValue - expectedReplacement
    }

    const vona = new Map<number, number>()
    for (const p of availablePlayers) {
      const myValue = getNormalizedValue(p)
      const positions = p.player_type === 'pitcher' ? [pitcherRole(p)] : getPositions(p)
      let bestVona = -Infinity
      for (const pos of positions) {
        bestVona = Math.max(bestVona, windowVonaAtPosition(p.mlb_id, myValue, pos))
      }
      vona.set(p.mlb_id, bestVona === -Infinity ? 0 : bestVona)
    }
    return vona
  }, [allPlayers, draftedIds, recalcData, catStats, competitivePicksSoFar, competitivePicksUntilMine, countKeptBelowAdp])

  const hasAdpData = allPlayers.some((p) => p.blended_adp != null)
  const hasNfbcData = allPlayers.some((p) => p.fangraphs_adp != null)
  const isMyTeamOnClock = myTeamId != null && activeTeamId === myTeamId

  // ── Pick availability predictor ──
  const availabilityMap = useMemo(() => {
    if (myTeamId == null || !hasAdpData) return new Map<number, number>()
    const map = new Map<number, number>()
    for (const p of available) {
      if (p.blended_adp != null) {
        map.set(p.mlb_id, computeAvailability(
          p.blended_adp, competitivePicksSoFar, competitivePicksUntilMine, countKeptBelowAdp(p.blended_adp)
        ))
      }
    }
    return map
  }, [myTeamId, hasAdpData, available, competitivePicksSoFar, competitivePicksUntilMine, countKeptBelowAdp])

  const draftScoreMap = useMemo(() => {
    const map = new Map<number, PlayerDraftScore>()
    const availablePlayers = allPlayers.filter((p) => !draftedIds.has(p.mlb_id))
    const numTeams = leagueTeams.length || DEFAULT_NUM_TEAMS
    const totalSlots = Object.values(ROSTER_SLOTS).reduce((a, b) => a + b, 0)
    const totalPicksMade = draftPicks.size
    const confidence = standingsConfidence(totalPicksMade)
    const draftProgress = Math.min(1, myTeam.length / totalSlots)
    const hasMCW = categoryStandings.length > 0 && Object.keys(otherTeamTotals).length > 0
    const myRow = myTeamId ? teamCategories.rows.find(r => r.teamId === myTeamId) : null

    for (const p of availablePlayers) {
      const value = getPlayerValue(p)
      const vona = vonaMap.get(p.mlb_id) ?? 0
      let urgency = 0
      let badge: 'NOW' | 'WAIT' | null = null

      if (myTeamId != null && p.blended_adp != null) {
        const effectiveAdp = p.blended_adp - countKeptBelowAdp(p.blended_adp)
        const effectiveTarget = competitivePicksSoFar + competitivePicksUntilMine
        const adpGap = effectiveAdp - competitivePicksSoFar
        urgency = Math.max(0, Math.min(15, competitivePicksUntilMine - adpGap))

        if (effectiveAdp <= effectiveTarget) {
          badge = 'NOW'
        } else if (effectiveAdp > effectiveTarget + competitivePicksUntilMine) {
          badge = 'WAIT'
        }
      }

      // Compute MCW if we have standings data
      let mcw = 0
      let categoryGains: CategoryGain[] = []

      if (hasMCW && myRow) {
        const playerZscores: Record<string, number> = {}
        for (const cat of ALL_CATS) {
          playerZscores[cat.key] = (p as unknown as Record<string, number>)[cat.key] ?? 0
        }
        const mcwResult = computeMCW(
          playerZscores,
          myRow.totals,
          otherTeamTotals,
          strategyMap,
          ALL_CATS.map(c => ({ key: c.key, label: c.label })),
          numTeams
        )
        mcw = mcwResult.mcw
        categoryGains = mcwResult.categoryGains
      }

      // Roster fit: 1 if fills a starting roster need, 0 otherwise (bench doesn't count)
      const needSlots = getEligibleSlots(p).filter(s => s !== 'BE' && (rosterState.remainingCapacity[s] || 0) > 0)
      const rosterFit = needSlots.length > 0 ? 1 : 0

      let score: number
      const normalizedValue = getNormalizedValue(p)
      const surplusValue = getSurplusValue(p, normalizedValue)
      if (hasMCW && confidence > 0) {
        score = computeDraftScore(mcw, vona, urgency, rosterFit, confidence, draftProgress)
        // Category desperation bonus
        if (categoryStandings.length > 0) {
          const playerZscores: Record<string, number> = {}
          for (const cat of ALL_CATS) {
            playerZscores[cat.key] = (p as unknown as Record<string, number>)[cat.key] ?? 0
          }
          score += computeDesperationBonus(playerZscores, categoryStandings) * confidence
        }
        // Blend with BPA (using surplus value) when confidence is low
        const rawScore = surplusValue + vona * 1.00 + urgency * 0.44
        score = score * confidence + rawScore * (1 - confidence)
      } else {
        // Fallback: BPA formula using surplus value
        score = surplusValue + vona * 1.00 + urgency * 0.44
      }

      // ── Multiplicative adjustments so #1 score = "pick this player now" ──

      // Availability discount: penalize players likely to still be available later
      const avail = availabilityMap.get(p.mlb_id)
      if (avail != null) {
        score *= 1 - avail * 0.12
      }

      // Bench penalty — pitcher-aware with streaming economics.
      // Bench pitchers contribute ~95% of stats, so first few get minimal penalty.
      // Beyond 3 bench pitchers, the slot is more valuable for streaming.
      if (rosterFit === 0 && draftProgress > 0.15) {
        if (p.player_type === 'pitcher') {
          const benchPitcherCount = rosterState.bench.filter(bp => bp.player_type === 'pitcher').length
          if (benchPitcherCount < 3) {
            // First 3 bench pitchers: light penalty (high contribution rate)
            score *= Math.max(0.80, 1 - draftProgress * 0.15)
          } else {
            // Beyond 3: steep penalty (streaming slot is more valuable)
            score *= Math.max(0.15, 1 - draftProgress * 0.85)
          }
        } else {
          // Bench hitters lose ~75% of value
          score *= Math.max(0.25, 1 - draftProgress * 0.95)
        }
      }

      map.set(p.mlb_id, { mlbId: p.mlb_id, score, mcw, vona, urgency, badge, categoryGains })
    }
    return map
  }, [allPlayers, draftedIds, vonaMap, myTeamId, competitivePicksSoFar, competitivePicksUntilMine, countKeptBelowAdp, recalcData,
      categoryStandings, otherTeamTotals, strategyMap, teamCategories, leagueTeams.length,
      myTeam.length, draftPicks.size, rosterState.remainingCapacity, catStats,
      replacementLevels, getSurplusValue, availabilityMap])

  // ── Score rank + recommendation zone ──
  // Zone uses stddev of top scores to adapt to score distribution.
  // Tight clusters → narrow zone; spread out scores → wider zone.
  // Clamped to [3, 8] players to avoid degenerate cases.
  const scoreRankMap = useMemo(() => {
    const entries = [...draftScoreMap.entries()]
      .sort((a, b) => b[1].score - a[1].score)
    const topScore = entries[0]?.[1].score ?? 0

    // Compute stddev of top ~15 scores for distribution-aware threshold
    const topN = entries.slice(0, Math.min(15, entries.length))
    const scores = topN.map(([, ds]) => ds.score)
    const mean = scores.reduce((a, b) => a + b, 0) / (scores.length || 1)
    const std = Math.sqrt(scores.reduce((a, s) => a + (s - mean) ** 2, 0) / (scores.length || 1))
    const rawThreshold = topScore - std

    // Count how many are above the raw threshold, then clamp to [3, 8]
    let zoneCount = 0
    for (const [, ds] of entries) {
      if (ds.score >= rawThreshold && ds.score > 0) zoneCount++
      else break
    }
    zoneCount = Math.max(3, Math.min(8, zoneCount))
    const threshold = entries[Math.min(zoneCount - 1, entries.length - 1)]?.[1].score ?? 0

    const map = new Map<number, { rank: number; inZone: boolean }>()
    entries.forEach(([mlbId, ds], i) => {
      map.set(mlbId, { rank: i + 1, inZone: ds.score >= threshold && ds.score > 0 })
    })
    return { map, threshold }
  }, [draftScoreMap])

  // ── "On the board" — drop top X by ADP (likely gone), show best remaining ──
  const onTheBoard = useMemo(() => {
    if (myTeamId == null || !hasAdpData || competitivePicksUntilMine >= 999) return []
    const withAdp = available.filter((p) => p.blended_adp != null)
    // Sort by ADP to find who'll get picked before our turn
    const byAdp = [...withAdp].sort((a, b) => a.blended_adp! - b.blended_adp!)
    // Drop the top competitivePicksUntilMine players — they'll likely be taken
    const remaining = new Set(byAdp.slice(competitivePicksUntilMine).map((p) => p.mlb_id))
    return withAdp
      .filter((p) => remaining.has(p.mlb_id))
      .map((p) => ({
        player: p,
        score: draftScoreMap.get(p.mlb_id)?.score ?? 0,
        badge: draftScoreMap.get(p.mlb_id)?.badge ?? null,
        availability: availabilityMap.get(p.mlb_id)!,
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
  }, [available, draftScoreMap, availabilityMap, myTeamId, hasAdpData, competitivePicksUntilMine])

  // ── Top recommendation with explanation ──
  const topRecommendation = useMemo((): DraftRecommendation | null => {
    if (!myTeamId) return null
    const entries = [...draftScoreMap.entries()]
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, 3)
      .map(([mlbId, ds]) => {
        const p = allPlayers.find(x => x.mlb_id === mlbId)
        if (!p) return null
        return { ...ds, fullName: p.full_name, position: getPositions(p)[0] }
      })
      .filter((x): x is PlayerDraftScore & { fullName: string; position: string } => x !== null)

    if (entries.length === 0) return null

    const primary = entries[0]
    const explanation = generateExplanation(
      primary,
      primary.categoryGains,
      primary.vona,
      primary.urgency,
      getEligibleSlots(allPlayers.find(p => p.mlb_id === primary.mlbId)!).some(s => (rosterState.remainingCapacity[s] || 0) > 0) ? 1 : 0,
      strategyMap
    )

    return {
      primary,
      explanation,
      runnersUp: entries.slice(1),
    }
  }, [draftScoreMap, allPlayers, myTeamId, strategyMap, rosterState.remainingCapacity])

  // ── Score detail modal data (computed only for clicked player) ──
  const scoreDetailData = useMemo((): ScoreDetailData | null => {
    if (scoreDetailPlayer == null) return null
    const p = allPlayers.find(x => x.mlb_id === scoreDetailPlayer)
    if (!p) return null

    const ds = draftScoreMap.get(scoreDetailPlayer)
    const vona = ds?.vona ?? vonaMap.get(scoreDetailPlayer) ?? 0
    const mcw = ds?.mcw ?? 0
    const urgency = ds?.urgency ?? 0
    const badge = ds?.badge ?? null
    const categoryGains = ds?.categoryGains ?? []

    const totalSlots = Object.values(ROSTER_SLOTS).reduce((a, b) => a + b, 0)
    const totalPicksMade = draftPicks.size
    const confidence = standingsConfidence(totalPicksMade)
    const draftProgress = Math.min(1, myTeam.length / totalSlots)
    const hasMCW = categoryStandings.length > 0 && Object.keys(otherTeamTotals).length > 0

    const normalizedValue = getNormalizedValue(p)
    const surplusValue = getSurplusValue(p, normalizedValue)
    const positions = getPositions(p)
    const needSlots = getEligibleSlots(p).filter(s => s !== 'BE' && (rosterState.remainingCapacity[s] || 0) > 0)
    const rosterFit = needSlots.length > 0 ? 1 : 0

    // Compute desperation bonus for detail modal
    let desperationBonus = 0
    if (hasMCW && confidence > 0 && categoryStandings.length > 0) {
      const playerZscores: Record<string, number> = {}
      for (const cat of ALL_CATS) {
        playerZscores[cat.key] = (p as unknown as Record<string, number>)[cat.key] ?? 0
      }
      desperationBonus = computeDesperationBonus(playerZscores, categoryStandings)
    }

    // Decomposed formula terms
    const mcwComponent = mcw * 7.47 * confidence
    const vonaComponentHigh = vona * 0.24
    const urgencyComponentHigh = urgency * 0.65
    const rosterFitComponent = rosterFit * draftProgress
    const desperationComponent = desperationBonus * confidence
    const highConfidenceTotal = mcwComponent + vonaComponentHigh + urgencyComponentHigh + rosterFitComponent + desperationComponent
    const lowConfidenceTotal = surplusValue + vona * 1.00 + urgency * 0.44
    const blendedScore = hasMCW && confidence > 0
      ? highConfidenceTotal * confidence + lowConfidenceTotal * (1 - confidence)
      : lowConfidenceTotal

    // Bench penalty — streaming economics
    let benchPenalty = 1.0
    let benchPenaltyReason: string | null = null
    if (rosterFit === 0 && draftProgress > 0.15) {
      if (p.player_type === 'pitcher') {
        const benchPitcherCount = rosterState.bench.filter(bp => bp.player_type === 'pitcher').length
        if (benchPitcherCount < 3) {
          benchPenalty = Math.max(0.80, 1 - draftProgress * 0.15)
          benchPenaltyReason = `Pitcher bench (${benchPitcherCount}/3, light penalty)`
        } else {
          benchPenalty = Math.max(0.15, 1 - draftProgress * 0.85)
          benchPenaltyReason = `Pitcher bench (${benchPitcherCount} on bench, streaming preferred)`
        }
      } else {
        benchPenalty = Math.max(0.25, 1 - draftProgress * 0.95)
        benchPenaltyReason = `Hitter bench penalty`
      }
    }

    // Availability discount
    let availDiscount = 1.0
    const avail = availabilityMap.get(scoreDetailPlayer!)
    if (avail != null) {
      availDiscount = 1 - avail * 0.12
    }

    const finalScore = blendedScore * benchPenalty * availDiscount

    // Per-category z-scores
    const rawZScores: Record<string, number> = {}
    const standardizedZScores: Record<string, number> = {}
    for (const cat of ALL_CATS) {
      const recalc = recalcData?.get(p.mlb_id)
      const raw = recalc
        ? (recalc[cat.key as keyof RankedPlayer] as number) ?? 0
        : (p[cat.key as keyof RankedPlayer] as number) ?? 0
      rawZScores[cat.key] = raw
      if (catStats[cat.key]) {
        const { mean, stdev } = catStats[cat.key]
        standardizedZScores[cat.key] = (raw - mean) / stdev
      } else {
        standardizedZScores[cat.key] = 0
      }
    }

    return {
      mlbId: p.mlb_id,
      fullName: p.full_name,
      positions,
      team: p.team ?? '',
      playerType: p.player_type as 'hitter' | 'pitcher',
      overallRank: p.overall_rank,
      espnAdp: p.blended_adp ?? null,
      finalScore,
      mcw,
      vona,
      urgency,
      badge,
      rawValue: getPlayerValue(p),
      normalizedValue,
      surplusValue,
      rosterFit,
      filledSlots: needSlots,
      confidence,
      draftProgress,
      hasMCW,
      benchPenalty,
      benchPenaltyReason,
      availDiscount,
      mcwComponent,
      vonaComponentHigh,
      urgencyComponentHigh,
      rosterFitComponent,
      desperationComponent,
      highConfidenceTotal,
      lowConfidenceTotal,
      blendedScore,
      categoryGains,
      categoryStandings,
      rawZScores,
      standardizedZScores,
      catStats,
      availability: availabilityMap.get(scoreDetailPlayer) ?? null,
      picksUntilMine,
      replacementLevels,
    }
  }, [scoreDetailPlayer, allPlayers, draftScoreMap, vonaMap, draftPicks.size,
      categoryStandings, otherTeamTotals, myTeam.length, rosterState,
      getNormalizedValue, getSurplusValue, catStats, recalcData, availabilityMap,
      picksUntilMine, replacementLevels])

  // ── Tier-based drafting ──
  const playerTiers = useMemo(
    () => computeTiers(available.map(p => ({ mlb_id: p.mlb_id, value: getPlayerValue(p) }))),
    [available, recalcData] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const tierUrgency = useMemo(() => {
    // Tiers with <=2 remaining players
    const tierCounts = new Map<number, number>()
    for (const [, tier] of playerTiers) {
      tierCounts.set(tier, (tierCounts.get(tier) ?? 0) + 1)
    }
    const urgent = new Set<number>()
    for (const [tier, count] of tierCounts) {
      if (count <= 2) urgent.add(tier)
    }
    return urgent
  }, [playerTiers])

  // ── Opponent needs ──
  const opponentNeeds = useMemo(() => {
    if (!myTeamId || leagueTeams.length < 2) return []

    return leagueTeams
      .filter(t => t.id !== myTeamId)
      .map(team => {
        const roster = teamRosters.get(team.id)
        const capacity = roster ? { ...roster.remainingCapacity } : { ...ROSTER_SLOTS }

        // Compute open roster slots (remaining capacity per slot, excluding bench)
        const openSlots: { slot: string; remaining: number }[] = []
        for (const slot of SLOT_ORDER) {
          if (slot === 'BE') continue
          if ((capacity[slot] || 0) > 0) {
            openSlots.push({ slot, remaining: capacity[slot] })
          }
        }

        // Compute weakest 3 categories (starters full, bench weighted by player type)
        const totals: Record<string, number> = {}
        for (const cat of ALL_CATS) totals[cat.key] = 0
        if (roster) {
          for (const p of roster.starters) {
            for (const cat of ALL_CATS) {
              totals[cat.key] += ((p as unknown as Record<string, number>)[cat.key] ?? 0)
            }
          }
          for (const p of roster.bench) {
            const bc = benchContribution(p)
            for (const cat of ALL_CATS) {
              totals[cat.key] += ((p as unknown as Record<string, number>)[cat.key] ?? 0) * bc
            }
          }
        }
        const weakCats = ALL_CATS
          .map(c => ({ key: c.key, label: c.label, value: totals[c.key] }))
          .sort((a, b) => a.value - b.value)
          .slice(0, 3)

        // Picks until their next turn
        const nextPickIn = getPicksUntilNextTurn(currentPickIndex, pickSchedule.length > 0 ? pickSchedule : draftOrder, team.id, keeperPickIndices)

        return {
          teamId: team.id,
          teamName: team.name,
          pickCount: roster ? roster.starters.length + roster.bench.length : 0,
          openSlots,
          weakCats,
          nextPickIn,
        }
      })
      .sort((a, b) => a.nextPickIn - b.nextPickIn)
  }, [myTeamId, leagueTeams, teamRosters, currentPickIndex, pickSchedule, draftOrder, keeperPickIndices])

  // ── Projected standings ──
  const projectedStandingsData = useMemo((): ProjectedStanding[] => {
    if (teamCategories.rows.length < 2 || pickSchedule.length === 0) return []

    // Build pool players with ADP and eligible slots
    const poolPlayers: PoolPlayer[] = allPlayers
      .filter(p => !draftedIds.has(p.mlb_id))
      .map(p => {
        const pd = p as unknown as Record<string, number>
        const zscores: Record<string, number> = {}
        const stats: Record<string, number> = {}
        for (const cat of ALL_CATS) {
          zscores[cat.key] = pd[cat.key] ?? 0
          stats[cat.projKey] = pd[cat.projKey] ?? 0
        }
        stats['proj_pa'] = pd.proj_pa ?? 0
        stats['proj_ip'] = pd.proj_ip ?? 0
        return {
          mlb_id: p.mlb_id,
          player_type: p.player_type as 'hitter' | 'pitcher',
          zscores,
          stats,
          blended_adp: p.blended_adp ?? 999,
          eligible_slots: getEligibleSlots(p),
        }
      })

    // Build remaining pick schedule (skip already-made picks and keeper slots)
    const remainingPicks: number[] = []
    for (let i = currentPickIndex; i < pickSchedule.length; i++) {
      if (!keeperPickIndices.has(i)) {
        remainingPicks.push(pickSchedule[i])
      }
    }

    // Build per-team remaining slot capacity from roster optimizer results
    const teamCapacities = new Map<number, Record<string, number>>()
    for (const team of leagueTeams) {
      const roster = teamRosters.get(team.id)
      teamCapacities.set(team.id, roster
        ? { ...roster.remainingCapacity }
        : { ...ROSTER_SLOTS }
      )
    }

    return projectStandings(
      teamCategories.rows,
      poolPlayers,
      ALL_CATS,
      remainingPicks,
      teamCapacities
    )
  }, [teamCategories, allPlayers, draftedIds, leagueTeams, teamRosters, pickSchedule, currentPickIndex, keeperPickIndices])

  const handleSort = useCallback((key: typeof sortKey) => {
    if (sortKey === key) {
      setSortAsc(prev => !prev)
    } else {
      setSortKey(key)
      // Sensible defaults: descending for value/score, ascending for others
      setSortAsc(key !== 'value' && key !== 'score' && key !== 'avail')
    }
  }, [sortKey])

  const sortedAvailable = useMemo(() => {
    const list = [...available]
    const dir = sortAsc ? 1 : -1

    list.sort((a, b) => {
      let cmp = 0
      switch (sortKey) {
        case 'rank':
          cmp = a.overall_rank - b.overall_rank
          break
        case 'adp': {
          const aVal = a.blended_adp, bVal = b.blended_adp
          if (aVal == null && bVal == null) { cmp = 0; break }
          if (aVal == null) return 1
          if (bVal == null) return -1
          cmp = aVal - bVal
          break
        }
        case 'espn': {
          const aVal = a.espn_adp, bVal = b.espn_adp
          if (aVal == null && bVal == null) { cmp = 0; break }
          if (aVal == null) return 1
          if (bVal == null) return -1
          cmp = aVal - bVal
          break
        }
        case 'nfbc': {
          const aVal = a.fangraphs_adp, bVal = b.fangraphs_adp
          if (aVal == null && bVal == null) { cmp = 0; break }
          if (aVal == null) return 1
          if (bVal == null) return -1
          cmp = aVal - bVal
          break
        }
        case 'avail': {
          const aVal = availabilityMap.get(a.mlb_id), bVal = availabilityMap.get(b.mlb_id)
          if (aVal == null && bVal == null) { cmp = 0; break }
          if (aVal == null) return 1
          if (bVal == null) return -1
          cmp = aVal - bVal
          break
        }
        case 'name':
          cmp = a.full_name.localeCompare(b.full_name)
          break
        case 'pos':
          cmp = getPositions(a)[0].localeCompare(getPositions(b)[0])
          break
        case 'team':
          cmp = (a.team ?? '').localeCompare(b.team ?? '')
          break
        case 'value':
          cmp = getPlayerValue(a) - getPlayerValue(b)
          break
        case 'score': {
          const aScore = draftScoreMap.get(a.mlb_id)?.score ?? vonaMap.get(a.mlb_id) ?? 0
          const bScore = draftScoreMap.get(b.mlb_id)?.score ?? vonaMap.get(b.mlb_id) ?? 0
          cmp = aScore - bScore
          break
        }
      }
      return cmp * dir
    })
    return list
  }, [available, sortKey, sortAsc, draftScoreMap, vonaMap, recalcData, availabilityMap])

  if (loading) {
    return (
      <main className="min-h-screen bg-canvas">
        <div className="max-w-7xl mx-auto px-6 py-16 text-center text-fg-subtle">
          <div className="inline-block w-6 h-6 border-2 border-line-strong border-t-blue-500 rounded-full animate-spin mb-3" />
          <div>Loading draft board...</div>
        </div>
      </main>
    )
  }

  if (error) {
    return (
      <main className="min-h-screen bg-canvas">
        <div className="max-w-7xl mx-auto px-6 py-8">
          <div className="bg-red-950 border border-red-800 rounded-lg p-6 text-red-300">{error}</div>
        </div>
      </main>
    )
  }

  const displayList = sortedAvailable
  const totalPages = Math.ceil(displayList.length / PAGE_SIZE)
  const paginatedList = displayList.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)

  // Build a set of assigned player IDs by slot for the roster grid
  const slotAssignments: Record<string, RankedPlayer[]> = {}
  for (const slot of SLOT_ORDER) {
    slotAssignments[slot] = rosterState.assignments
      .filter((a) => a.slot === slot)
      .map((a) => a.player)
  }

  // Find weakest category
  const allCatEntries = ALL_CATS.map((c) => ({
    ...c,
    value: categoryBalance[c.key] ?? 0,
  }))
  const weakestCat = myTeam.length > 0
    ? allCatEntries.reduce((min, c) => (c.value < min.value ? c : min), allCatEntries[0])
    : null

  // Find the single highest-value suggestion
  const topSuggestion = bestByNeed.length > 0
    ? bestByNeed.reduce((best, cur) => cur.player.total_zscore > best.player.total_zscore ? cur : best)
    : null

  return (
    <main className="min-h-screen bg-canvas">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 py-6">
        <div className="flex flex-wrap items-end justify-between gap-3 mb-6">
          <div>
            <h1 className="page-title">Draft Board</h1>
            <p className="text-sm text-fg-subtle mt-1">
              <span className="text-fg font-semibold tabular">{available.length.toLocaleString('en-US')}</span> available
              <span className="text-fg-subtle mx-2">/</span>
              <span className="text-fg font-semibold tabular">{draftedIds.size}</span> drafted
              <span className="text-fg-subtle mx-2">/</span>
              <span className="text-fg font-semibold tabular">{myPickIds.size}</span> my picks
              {keeperMlbIds.size > 0 && (
                <>
                  <span className="text-fg-subtle mx-2">/</span>
                  <span className="text-fg font-semibold tabular">{keeperMlbIds.size}</span> keepers
                </>
              )}
              {recalculating && (
                <>
                  <span className="text-fg-subtle mx-2">/</span>
                  <span className="inline-block w-2.5 h-2.5 border-[1.5px] border-indigo-800 border-t-indigo-400 rounded-full animate-spin align-middle" />
                  <span className="text-indigo-400 ml-1">updating values</span>
                </>
              )}
              {saveStatus !== 'idle' && (
                <>
                  <span className="text-fg-subtle mx-2">/</span>
                  {saveStatus === 'saving' && <span className="text-fg-muted">Saving…</span>}
                  {saveStatus === 'saved' && <span className="text-positive">Saved</span>}
                  {saveStatus === 'error' && <span className="text-amber-400">Save failed</span>}
                </>
              )}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={resetDraft}
              className="btn btn-danger"
            >
              Reset Picks
            </button>
          </div>
        </div>

        {/* Draft Toolbar */}
        <div className={`bg-surface rounded-lg border mb-4 p-3 flex flex-wrap items-center gap-2 lg:gap-4 ${isMyTeamOnClock ? 'border-accent' : 'border-line'}`}>
          <div className="flex items-center gap-3 text-sm">
            <span className="text-fg-subtle">Round</span>
            <span className="font-bold text-white tabular-nums">{currentRound}</span>
            <span className="text-fg-subtle">|</span>
            <span className="text-fg-subtle">Pick</span>
            <span className="font-bold text-white tabular-nums">{currentPickInRound}</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-fg-subtle text-sm">On the clock:</span>
            <span className={`font-bold text-sm ${isMyTeamOnClock ? 'text-accent-fg' : 'text-white'}`}>
              {activeTeam ? teamDisplayName(activeTeam) : `Team ${activeTeamId}`}
            </span>
          </div>

          <div className="flex items-center gap-2 lg:ml-auto">
            <label className="text-fg-subtle text-xs">My team:</label>
            <select
              value={myTeamId ?? ''}
              onChange={(e) => setMyTeamId(e.target.value ? parseInt(e.target.value) : null)}
              className="bg-raised border border-line-strong rounded-md px-2 py-1 min-h-10 max-w-[12rem] text-base sm:text-xs text-white focus:outline-none focus:ring-2 focus:ring-accent-fg"
            >
              <option value="">Select...</option>
              {leagueTeams.map((t) => (
                <option key={t.id} value={t.id}>{teamDisplayName(t)}</option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-fg-subtle text-xs">Override:</label>
            <select
              value={overrideTeam ?? ''}
              onChange={(e) => setOverrideTeam(e.target.value ? parseInt(e.target.value) : null)}
              className="bg-raised border border-line-strong rounded-md px-2 py-1 min-h-10 max-w-[12rem] text-base sm:text-xs text-white focus:outline-none focus:ring-2 focus:ring-accent-fg"
            >
              <option value="">Auto</option>
              {leagueTeams.map((t) => (
                <option key={t.id} value={t.id}>{teamDisplayName(t)}</option>
              ))}
            </select>
          </div>

          <button
            onClick={undoLastPick}
            disabled={draftPicks.size === 0}
            className="btn btn-secondary"
          >
            Undo Last
          </button>

          <button
            onClick={handleLoadKeepers}
            className="btn btn-secondary"
          >
            Load Keepers
          </button>

          <button
            onClick={() => setShowDraftOrder(!showDraftOrder)}
            className="btn btn-secondary"
          >
            Draft Order
          </button>

          <button
            onClick={() => setShowPickTrader(!showPickTrader)}
            className={`min-h-10 px-3 py-2 text-sm sm:text-xs font-semibold border rounded-md transition-colors ${
              pickTrades.length > 0
                ? 'bg-amber-950 text-amber-400 border-amber-800 hover:bg-amber-900'
                : 'bg-raised text-fg-muted border-line-strong hover:bg-hover hover:text-fg'
            }`}
          >
            Pick Trades{pickTrades.length > 0 && (
              <span className="ml-1 px-2 py-1 rounded-full text-xs font-bold bg-amber-800 text-amber-200">{pickTrades.length}</span>
            )}
          </button>
        </div>

        {/* Manager Tendencies + League Position Timing */}
        {(() => {
          const profile = getManagerProfile(activeTeamId)
          const managerName = getManagerName(activeTeamId)
          if (!profile) return null
          // Position run alerts for current round
          const posAlerts = LEAGUE_POS_ADP.filter(
            p => p.peakRange[0] >= 4 && currentRound >= p.peakRange[0] && currentRound <= p.peakRange[0] + 1
          )
          return (
            <div className="bg-surface/60 rounded-lg border border-line mb-4 p-3 flex flex-wrap items-start gap-4 text-xs">
              <div className="flex flex-col gap-2 min-w-0">
                <span className="text-fg-subtle font-semibold uppercase tracking-wider text-xs">
                  {managerName} &mdash; Draft Tendencies
                </span>
                <div className="flex flex-wrap gap-2">
                  {profile.labels.map((label) => (
                    <span key={label} className="px-2 py-1 rounded-sm bg-raised text-fg-muted text-xs">
                      {label}
                    </span>
                  ))}
                </div>
                <div className="flex gap-3 text-fg-subtle text-xs mt-1">
                  <span>1st SP: <span className="text-fg-muted">~Rd {profile.firstSP}</span></span>
                  <span>1st RP: <span className="text-fg-muted">~Rd {profile.firstRP}</span></span>
                  <span>1st C: <span className="text-fg-muted">~Rd {profile.firstC}</span></span>
                </div>
              </div>
              <div className="flex flex-col gap-2 ml-auto min-w-0">
                <span className="text-fg-subtle font-semibold uppercase tracking-wider text-xs">
                  Early Rounds (1–8)
                </span>
                <div className="flex gap-2">
                  {(['SP', 'RP', 'C', 'IF', 'OF'] as const).map((grp) => (
                    <div key={grp} className="flex flex-col items-center">
                      <div className="w-8 bg-raised rounded-sm overflow-hidden flex items-end" style={{ height: 28 }}>
                        <div
                          className={`w-full rounded-sm ${
                            grp === 'SP' ? 'bg-blue-500/60' :
                            grp === 'RP' ? 'bg-purple-500/60' :
                            grp === 'C'  ? 'bg-yellow-500/60' :
                            grp === 'IF' ? 'bg-emerald-500/60' :
                                           'bg-orange-500/60'
                          }`}
                          style={{ height: `${Math.max(profile.earlyPct[grp], 4)}%` }}
                        />
                      </div>
                      <span className="text-xs text-fg-subtle mt-1">{grp}</span>
                      <span className="text-xs text-fg-muted">{profile.earlyPct[grp]}%</span>
                    </div>
                  ))}
                </div>
              </div>
              {posAlerts.length > 0 && (
                <div className="flex flex-col gap-1 border-l border-line pl-4">
                  <span className="text-fg-subtle font-semibold uppercase tracking-wider text-xs">
                    Position Runs
                  </span>
                  {posAlerts.map((a) => (
                    <span key={a.position} className="text-amber-400/80 text-xs">
                      {a.position} run typically Rds {a.peakRange[0]}–{a.peakRange[1]}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )
        })()}

        {/* Draft Complete Banner */}
        {pickSchedule.length > 0 && currentPickIndex >= pickSchedule.length && (
          <div className="bg-emerald-950/50 border border-emerald-700 rounded-lg mb-4 p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="text-2xl">&#9989;</span>
              <div>
                <h3 className="text-emerald-300 font-bold text-sm">Draft Complete!</h3>
                <p className="text-positive/70 text-xs mt-1">All {pickSchedule.length} picks have been made.</p>
              </div>
            </div>
            <Link
              href="/draft/results"
              className="btn btn-primary"
            >
              View Results &rarr;
            </Link>
          </div>
        )}

        {/* Draft Order Editor */}
        {showDraftOrder && (
          <div className="bg-surface rounded-lg border border-line mb-4 p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-white">Draft Order</h3>
              <button
                onClick={() => {
                  if (confirm('Reset draft order to default? This will also clear pick trades.')) {
                    setDraftOrder(DEFAULT_DRAFT_ORDER)
                    setPickTrades([])
                  }
                }}
                className="btn btn-secondary btn-sm"
              >
                Reset Order
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {draftOrder.map((teamId, idx) => {
                const team = leagueTeams.find(t => t.id === teamId)
                return (
                  <div key={teamId} className="flex items-center gap-2 bg-raised rounded-md px-3 py-2">
                    <span className="text-xs text-fg-subtle font-bold tabular-nums w-4">{idx + 1}.</span>
                    <span className="text-xs text-white">{team ? teamDisplayName(team) : `Team ${teamId}`}</span>
                    <div className="flex flex-col gap-1 ml-1">
                      <button
                        onClick={() => {
                          if (idx === 0) return
                          if (pickTrades.length > 0 && !confirm('This will reset all pick trades. Continue?')) return
                          if (pickTrades.length > 0) setPickTrades([])
                          setDraftOrder(prev => {
                            const next = [...prev]
                            ;[next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]
                            return next
                          })
                        }}
                        disabled={idx === 0}
                        className="text-xs text-fg-subtle hover:text-white disabled:opacity-20 leading-none"
                      >
                        &#9650;
                      </button>
                      <button
                        onClick={() => {
                          if (idx === draftOrder.length - 1) return
                          if (pickTrades.length > 0 && !confirm('This will reset all pick trades. Continue?')) return
                          if (pickTrades.length > 0) setPickTrades([])
                          setDraftOrder(prev => {
                            const next = [...prev]
                            ;[next[idx], next[idx + 1]] = [next[idx + 1], next[idx]]
                            return next
                          })
                        }}
                        disabled={idx === draftOrder.length - 1}
                        className="text-xs text-fg-subtle hover:text-white disabled:opacity-20 leading-none"
                      >
                        &#9660;
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Pick Trade Grid */}
        {showPickTrader && pickSchedule.length > 0 && (
          <div className="bg-surface rounded-lg border border-line mb-4 p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-white">Pick Trades</h3>
              {pickTrades.length > 0 && (
                <button
                  onClick={() => {
                    if (confirm('Reset all pick trades?')) {
                      setPickTrades([])
                      setPickSchedule(generateSnakeSchedule(draftOrder))
                    }
                  }}
                  className="btn btn-danger btn-sm"
                >
                  Reset Trades
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-line">
                    <th className="px-2 py-1 text-left text-fg-subtle font-semibold w-16">Round</th>
                    {Array.from({ length: draftOrder.length }, (_, i) => (
                      <th key={i} className="px-1 py-1 text-center text-fg-subtle font-semibold">{i + 1}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const totalPicks = pickSchedule.length
                    const numRounds = roundStarts.length
                    // Build set of traded pick indices
                    const tradedIndices = new Set(pickTrades.map(t => t.pickIndex))
                    // Build keeper pick index → keeper info map
                    const keeperAtIndex = new Map<number, LeagueKeeperEntry>()
                    const usedKeeperIndices = new Set<number>()
                    for (const k of leagueKeepersData) {
                      const idx = keeperPickIndexFromSchedule(k.teamId, k.roundCost, pickSchedule, roundStarts, usedKeeperIndices)
                      if (idx >= 0) {
                        keeperAtIndex.set(idx, k)
                        usedKeeperIndices.add(idx)
                      }
                    }
                    // Find max picks in any round (for column count)
                    const maxRoundSize = roundStarts.reduce((max, start, r) => {
                      const end = r + 1 < roundStarts.length ? roundStarts[r + 1] : totalPicks
                      return Math.max(max, end - start)
                    }, 0)

                    return Array.from({ length: numRounds }, (_, round) => {
                      const isSupplemental = round >= 25
                      const rStart = roundStarts[round]
                      const rEnd = round + 1 < roundStarts.length ? roundStarts[round + 1] : totalPicks
                      const rSize = rEnd - rStart
                      return (
                        <tr key={round} className="border-b border-line/50">
                          <td className="px-2 py-1 font-semibold text-fg-muted">
                            {isSupplemental ? `S${round - 24}` : round + 1}
                          </td>
                          {Array.from({ length: maxRoundSize }, (_, pos) => {
                            if (pos >= rSize) return <td key={pos} />
                            const pickIdx = rStart + pos
                            const teamId = pickSchedule[pickIdx]
                            const isPast = pickIdx < currentPickIndex
                            const isKeeper = keeperAtIndex.has(pickIdx)
                            const isTraded = tradedIndices.has(pickIdx)
                            const canTrade = !isPast && !isKeeper && pickIdx >= currentPickIndex

                            return (
                              <td key={pos} className="px-1 py-1 text-center">
                                {canTrade ? (
                                  <select
                                    value={teamId}
                                    onChange={(e) => {
                                      const newTeamId = parseInt(e.target.value)
                                      if (newTeamId === teamId) return
                                      const allTeamIds = leagueTeams.map(t => t.id)
                                      const { schedule, roundStarts: newRoundStarts, trade } = tradePickInSchedule(pickSchedule, pickIdx, newTeamId, allTeamIds, roundStarts)
                                      setPickSchedule(schedule)
                                      setRoundStarts(newRoundStarts)
                                      setPickTrades(prev => [...prev, trade])
                                    }}
                                    className={`w-full text-xs font-bold rounded-sm px-1 py-1 border cursor-pointer focus:outline-none focus:ring-1 focus:ring-accent-fg ${
                                      isTraded
                                        ? 'bg-amber-950 text-amber-300 border-amber-700'
                                        : 'bg-raised text-fg-muted border-line-strong hover:border-control'
                                    }`}
                                  >
                                    {leagueTeams.map(t => (
                                      <option key={t.id} value={t.id}>{getTeamAbbrev(t.id)}</option>
                                    ))}
                                  </select>
                                ) : (
                                  <span className={`inline-block w-full rounded-sm px-1 py-1 text-xs font-bold ${
                                    isPast ? 'text-fg-subtle bg-raised/30' :
                                    isKeeper ? 'text-amber-400 bg-amber-950/40 border border-amber-800/30' :
                                    isTraded ? 'text-amber-300 bg-amber-950' :
                                    'text-fg-muted bg-raised/50'
                                  }`}>
                                    {getTeamAbbrev(teamId)}
                                    {isKeeper && <span className="text-xs ml-1">K</span>}
                                  </span>
                                )}
                              </td>
                            )
                          })}
                        </tr>
                      )
                    })
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          {/* Mobile tab switcher */}
          <div className="col-span-full lg:hidden sticky top-0 z-20 bg-canvas pb-2 -mt-1">
            <div className="flex rounded-md bg-surface border border-line p-1">
              <button
                onClick={() => setMobileTab('board')}
                className={`flex-1 min-h-10 py-2 text-sm font-semibold rounded-sm transition-colors ${
                  mobileTab === 'board'
                    ? 'bg-accent-soft text-accent-fg'
                    : 'text-fg-muted hover:text-fg'
                }`}
              >
                Board
              </button>
              <button
                onClick={() => setMobileTab('info')}
                className={`flex-1 min-h-10 py-2 text-sm font-semibold rounded-sm transition-colors ${
                  mobileTab === 'info'
                    ? 'bg-accent-soft text-accent-fg'
                    : 'text-fg-muted hover:text-fg'
                }`}
              >
                Info
              </button>
            </div>
          </div>

          {/* Main board */}
          <div className={`lg:col-span-3 ${mobileTab === 'board' ? '' : 'hidden'} lg:!block`}>
            {/* Filters */}
            <div className="bg-surface rounded-lg border border-line p-3 mb-4 flex flex-wrap gap-3 items-center">
              <div className="flex flex-wrap gap-1">
                {POSITIONS.map((p) => (
                  <button
                    key={p}
                    onClick={() => setPosFilter(p)}
                    className={`min-h-9 px-3 py-2 rounded-md text-sm sm:text-xs font-semibold transition-all ${
                      posFilter === p
                        ? 'bg-accent-soft text-accent-fg'
                        : 'bg-raised text-fg-muted hover:bg-hover hover:text-fg'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Search players..."
                className="flex-1 min-w-0 sm:min-w-48 min-h-10 bg-raised border border-line-strong rounded-md px-3 py-2 text-base sm:text-sm text-white placeholder-fg-subtle focus:outline-none focus:ring-2 focus:ring-accent-fg focus:border-transparent"
              />
              <label className="flex items-center gap-2 min-h-10 text-sm sm:text-xs text-fg-muted cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showDrafted}
                  onChange={(e) => setShowDrafted(e.target.checked)}
                  className="rounded-sm bg-raised border-line-strong text-accent-fg focus:ring-accent-fg focus:ring-offset-0"
                />
                Show drafted
              </label>
            </div>

            <div className="bg-surface rounded-lg border border-line overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-line bg-surface/80">
                      <th className="px-2 lg:px-3 py-3 text-left text-xs font-semibold text-fg-muted uppercase tracking-wider w-16 sm:w-20 lg:w-28">Draft</th>
                      <DraftTh label="#" field="rank" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} align="left" className="w-8 sm:w-14" />
                      {hasAdpData && (
                        <DraftTh label="bADP" field="adp" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} align="right" className="w-16 hidden sm:table-cell" />
                      )}
                      {hasAdpData && (
                        <DraftTh label="ESPN" field="espn" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} align="right" className="w-16 hidden sm:table-cell" />
                      )}
                      {hasNfbcData && (
                        <DraftTh label="NFBC" field="nfbc" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} align="right" className="w-16 hidden sm:table-cell" />
                      )}
                      {myTeamId != null && hasAdpData && (
                        <DraftTh label="Avl%" field="avail" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} align="right" className="w-14 hidden sm:table-cell" />
                      )}
                      <DraftTh label="Player" field="name" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} align="left" />
                      <DraftTh label="Pos" field="pos" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} align="left" className="w-24 hidden sm:table-cell" />
                      <DraftTh label="Team" field="team" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} align="left" className="hidden lg:table-cell" />
                      <DraftTh label="Value" field="value" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} align="right" className="w-14 sm:w-20" title="Raw SGP: sum of z-scores across categories. A general talent measure.">
                        {recalcData && (
                          <span className="text-xs px-1 py-1 rounded-sm bg-indigo-900 text-indigo-300 font-bold normal-case tracking-normal">Dyn</span>
                        )}
                      </DraftTh>
                      <DraftTh
                        label={hasAdpData && myTeamId != null ? 'Score' : 'VONA'}
                        field="score"
                        sortKey={sortKey}
                        sortAsc={sortAsc}
                        onSort={handleSort}
                        align="right"
                        className="w-16 sm:w-20 lg:w-28"
                        title="Draft recommendation using normalized values, positional scarcity (VONA), category wins (MCW), and urgency. Click a score to see the full breakdown."
                      />
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedList.flatMap((p, idx) => {
                      const isDrafted = draftedIds.has(p.mlb_id)
                      const isMyPick = myPickIds.has(p.mlb_id)
                      const draftedByTeam = draftPicks.get(p.mlb_id)
                      const stripe = 'bg-surface'
                      const rowBg = isMyPick
                        ? 'bg-blue-950/50 border-l-2 border-l-blue-500'
                        : isDrafted
                        ? 'opacity-40'
                        : stripe

                      const positions = getPositions(p)
                      const displayPos = positions[0]
                      const extraPositions = positions.slice(1)
                      const needSlots = isDrafted ? [] : getEligibleSlots(p).filter((s) => s !== 'BE' && (rosterState.remainingCapacity[s] || 0) > 0)
                      const fillsNeed = needSlots.length > 0

                      // Tier separator: only when sorted by value (the ordering where tiers are contiguous)
                      const rows: React.ReactNode[] = []
                      if (!isDrafted && idx > 0 && !showDrafted && sortKey === 'value') {
                        const prevPlayer = paginatedList[idx - 1]
                        const prevTier = playerTiers.get(prevPlayer?.mlb_id)
                        const curTier = playerTiers.get(p.mlb_id)
                        if (prevTier != null && curTier != null && curTier !== prevTier) {
                          const colSpan = 7 + (hasAdpData ? 1 : 0) + (hasNfbcData ? 1 : 0) + (myTeamId != null && hasAdpData ? 1 : 0)
                          rows.push(
                            <tr key={`tier-${curTier}`} className="bg-indigo-950/30 border-y border-indigo-800/40">
                              <td colSpan={colSpan} className="px-3 py-1 text-center">
                                <span className="px-2 py-1 rounded-sm text-xs font-bold bg-indigo-900/60 text-indigo-300 border border-indigo-700/50">
                                  TIER {curTier}
                                </span>
                                {tierUrgency.has(curTier) && (
                                  <span className="ml-2 px-2 py-1 rounded-sm text-xs font-bold bg-red-900/60 text-red-300 border border-red-700/50 animate-pulse">
                                    END OF TIER
                                  </span>
                                )}
                              </td>
                            </tr>
                          )
                        }
                      }

                      // Recommendation zone divider: when sorted by score, separate in-zone from out-of-zone
                      if (!isDrafted && idx > 0 && !showDrafted && sortKey === 'score') {
                        const prevPlayer = paginatedList[idx - 1]
                        const prevInZone = !draftedIds.has(prevPlayer?.mlb_id) && (scoreRankMap.map.get(prevPlayer?.mlb_id)?.inZone ?? false)
                        const curInZone = scoreRankMap.map.get(p.mlb_id)?.inZone ?? false
                        if (prevInZone && !curInZone) {
                          const colSpan = 7 + (hasAdpData ? 1 : 0) + (hasNfbcData ? 1 : 0) + (myTeamId != null && hasAdpData ? 1 : 0)
                          rows.push(
                            <tr key="zone-divider" className="bg-raised/30 border-y border-line-strong">
                              <td colSpan={colSpan} className="px-3 py-1 text-center">
                                <span className="text-xs font-medium text-fg-subtle tracking-wider">
                                  — below recommendation line —
                                </span>
                              </td>
                            </tr>
                          )
                        }
                      }

                      rows.push(
                        <tr key={p.mlb_id} className={`${rowBg} hover:bg-raised/80 transition-colors border-b border-line/50`}>
                          <td className="px-2 lg:px-3 py-2">
                            {isDrafted ? (
                              <div className="flex items-center gap-1">
                                <span className={`inline-flex items-center px-2 py-1 rounded-sm text-xs font-bold ${
                                  isMyPick ? 'bg-blue-900 text-accent-fg' : 'bg-hover text-fg-muted'
                                }`}>
                                  {getTeamAbbrev(draftedByTeam ?? -1)}
                                </span>
                                {keeperMlbIds.has(p.mlb_id) ? (
                                  <span className="px-2 py-1 rounded-sm text-xs font-bold bg-amber-900/60 text-amber-400 border border-amber-700/50 leading-none">
                                    KEEPER
                                  </span>
                                ) : (
                                  <button
                                    onClick={() => undoPick(p.mlb_id)}
                                    className="size-8 sm:size-auto inline-flex items-center justify-center text-fg-subtle hover:text-fg-muted text-xs transition-colors"
                                    title="Undo pick"
                                    aria-label="Undo pick"
                                  >
                                    &#10005;
                                  </button>
                                )}
                              </div>
                            ) : (
                              <button
                                onClick={() => draftPlayer(p.mlb_id)}
                                className={`min-h-9 sm:min-h-0 px-2 lg:px-3 py-1 text-xs rounded-sm font-bold uppercase tracking-wide transition-all ${
                                  isMyTeamOnClock
                                    ? 'bg-accent text-white hover:bg-accent-hover'
                                    : 'bg-raised text-fg-muted border border-line-strong hover:bg-hover'
                                }`}
                              >
                                Draft
                              </button>
                            )}
                          </td>
                          <td className="px-2 lg:px-3 py-2 text-fg-subtle font-mono text-xs tabular-nums">{p.overall_rank}</td>
                          {hasAdpData && (
                            <td className="hidden sm:table-cell px-2 lg:px-3 py-2 text-right">
                              {p.blended_adp != null ? (
                                <div className="flex items-center justify-end gap-1">
                                  <span className="text-xs text-fg-subtle tabular-nums">{Math.round(p.blended_adp)}</span>
                                  {(() => {
                                    const diff = p.overall_rank - p.blended_adp!
                                    return Math.abs(diff) > 5 ? (
                                      <span className={`text-xs font-bold tabular-nums ${diff < 0 ? 'text-positive' : 'text-negative'}`}>
                                        {diff > 0 ? '+' : ''}{Math.round(diff)}
                                      </span>
                                    ) : null
                                  })()}
                                </div>
                              ) : (
                                <span className="text-xs text-fg-subtle">--</span>
                              )}
                            </td>
                          )}
                          {hasAdpData && (
                            <td className="hidden sm:table-cell px-2 lg:px-3 py-2 text-right">
                              {p.espn_adp != null ? (
                                <span className="text-xs text-fg-subtle tabular-nums">{Math.round(p.espn_adp)}</span>
                              ) : (
                                <span className="text-xs text-fg-subtle">--</span>
                              )}
                            </td>
                          )}
                          {hasNfbcData && (
                            <td className="hidden sm:table-cell px-2 lg:px-3 py-2 text-right">
                              {p.fangraphs_adp != null ? (
                                <span className="text-xs text-fg-subtle tabular-nums">{Math.round(p.fangraphs_adp)}</span>
                              ) : (
                                <span className="text-xs text-fg-subtle">--</span>
                              )}
                            </td>
                          )}
                          {myTeamId != null && hasAdpData && (
                            <td className="hidden sm:table-cell px-2 lg:px-3 py-2 text-right">
                              {!isDrafted && (() => {
                                const avail = availabilityMap.get(p.mlb_id)
                                if (avail == null) return <span className="text-xs text-fg-subtle">--</span>
                                const pct = Math.round(avail * 100)
                                const color = pct >= 80 ? 'text-positive' : pct >= 50 ? 'text-warning' : pct >= 20 ? 'text-orange-400' : 'text-negative'
                                return <span className={`text-xs font-bold tabular-nums ${color}`}>{pct}%</span>
                              })()}
                            </td>
                          )}
                          <td className="px-2 lg:px-3 py-2">
                            <Link href={`/player/${p.mlb_id}`} className="inline-flex items-center gap-2 font-medium text-white hover:text-accent-fg transition-colors text-sm">
                              <PlayerPhoto player={{ name: p.full_name, team: p.team, position: p.player_type === 'pitcher' ? 'P' : 'H' }} size="sm" />
                              {p.full_name}
                            </Link>
                            {(() => {
                              const dh = getDraftHistory(p.full_name)
                              if (!dh) return null
                              return (
                                <div className="text-xs text-fg-subtle leading-tight">
                                  Rd {dh.round} &rsquo;{String(dh.year).slice(2)}
                                </div>
                              )
                            })()}
                            <div className="sm:hidden mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
                              <span className={`inline-flex items-center justify-center min-w-7 px-1 h-5 rounded-sm font-bold text-white ${posColor[displayPos] || 'bg-line-strong'}`}>{displayPos}</span>
                              {extraPositions.length > 0 && <span>{extraPositions.join(' ')}</span>}
                              {fillsNeed && (
                                <span className="px-1 py-1 rounded-sm font-bold bg-amber-900/60 text-amber-400 border border-amber-700/50 leading-none">NEED</span>
                              )}
                              {p.espn_adp != null && <span className="tabular-nums">ADP {Math.round(p.espn_adp)}</span>}
                              {myTeamId != null && hasAdpData && !isDrafted && (() => {
                                const avail = availabilityMap.get(p.mlb_id)
                                if (avail == null) return null
                                const pct = Math.round(avail * 100)
                                const color = pct >= 80 ? 'text-positive' : pct >= 50 ? 'text-warning' : pct >= 20 ? 'text-orange-400' : 'text-negative'
                                return <span className={`font-bold tabular-nums ${color}`}>{pct}% avl</span>
                              })()}
                            </div>
                          </td>
                          <td className="hidden sm:table-cell px-2 lg:px-3 py-2">
                            <div className="flex items-center gap-1">
                              {(() => {
                                const ladp = getLeaguePosADP(displayPos)
                                const tip = ladp
                                  ? `${displayPos} — League: first off board Rd ${ladp.firstOffBoard}, peak Rds ${ladp.peakRange[0]}–${ladp.peakRange[1]}, ~${ladp.perDraft}/draft`
                                  : displayPos
                                return (
                                  <span
                                    className={`inline-flex items-center justify-center w-8 h-5 rounded-sm text-xs font-bold text-white ${posColor[displayPos] || 'bg-line-strong'}`}
                                    title={tip}
                                  >
                                    {displayPos}
                                  </span>
                                )
                              })()}
                              {extraPositions.length > 0 && (
                                <span className="text-xs text-fg-subtle">
                                  {extraPositions.join(' ')}
                                </span>
                              )}
                              {fillsNeed && (
                                <span className="px-1 py-1 rounded-sm text-xs font-bold bg-amber-900/60 text-amber-400 border border-amber-700/50 leading-none">
                                  NEED
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-2 lg:px-3 py-2 text-fg-muted text-sm hidden lg:table-cell">{p.team}</td>
                          <td className="px-2 lg:px-3 py-2 text-right">
                            {(() => {
                              const value = getPlayerValue(p)
                              return (
                                <span className={`inline-block font-bold tabular-nums text-sm sm:text-xs ${value > 0 ? 'text-positive' : 'text-negative'}`}>
                                  {value > 0 ? '+' : ''}{value.toFixed(1)}
                                </span>
                              )
                            })()}
                          </td>
                          <td className="px-2 lg:px-3 py-2 text-right">
                            {!isDrafted && (() => {
                              const ds = draftScoreMap.get(p.mlb_id)
                              const vona = vonaMap.get(p.mlb_id)
                              const showScore = hasAdpData && myTeamId != null

                              if (showScore && ds) {
                                const rankInfo = scoreRankMap.map.get(p.mlb_id)
                                const inZone = rankInfo?.inZone ?? false
                                return (
                                  <div className="flex items-center justify-end gap-2">
                                    {inZone && rankInfo && (
                                      <span className="border-l-2 border-emerald-500 pl-2 text-xs font-bold text-white tabular-nums">
                                        #{rankInfo.rank}
                                      </span>
                                    )}
                                    <button
                                      onClick={(e) => { e.stopPropagation(); setScoreDetailPlayer(p.mlb_id) }}
                                      className={`min-h-9 sm:min-h-0 font-bold tabular-nums text-sm sm:text-xs cursor-pointer hover:underline ${inZone ? 'text-purple-400' : 'text-fg-subtle'}`}
                                    >
                                      {ds.score.toFixed(1)}
                                    </button>
                                  </div>
                                )
                              }

                              // Fallback: VONA display
                              if (vona == null) return <span className="text-xs text-fg-subtle">--</span>
                              return (
                                <span
                                  className={`inline-block tabular-nums text-sm sm:text-xs ${vona >= 1 ? 'font-bold text-positive' : vona > 0 ? 'text-fg-muted' : 'text-fg-subtle'}`}
                                >
                                  {vona.toFixed(1)}
                                </span>
                              )
                            })()}
                          </td>
                        </tr>
                      )
                      return rows
                    })}
                  </tbody>
                </table>
              </div>
              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex items-center justify-between px-3 py-2 border-t border-line text-sm">
                  <button
                    onClick={() => setPage(p => Math.max(0, p - 1))}
                    disabled={page === 0}
                    className="min-h-10 px-3 py-1 rounded-sm text-sm font-semibold border border-line-strong text-fg-muted hover:bg-raised disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                  >
                    &larr; Prev
                  </button>
                  <span className="text-fg-muted text-xs tabular-nums">
                    Page {page + 1} of {totalPages}
                    <span className="text-fg-subtle mx-2">&middot;</span>
                    {displayList.length} players
                  </span>
                  <button
                    onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                    disabled={page >= totalPages - 1}
                    className="min-h-10 px-3 py-1 rounded-sm text-sm font-semibold border border-line-strong text-fg-muted hover:bg-raised disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                  >
                    Next &rarr;
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Sidebar */}
          <div className={`lg:col-span-1 ${mobileTab === 'info' ? '' : 'hidden'} lg:!block`}>
            <div className="lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] overflow-y-auto space-y-4">

              {/* Suggestions */}
              <div className="bg-surface rounded-lg border border-line">
                <div className="px-4 py-3 border-b border-line">
                  <h2 className="font-bold text-white text-sm">Suggestions</h2>
                </div>
                <div className="px-3 py-2 space-y-2">
                  {/* Recommendation Card */}
                  {topRecommendation && (() => {
                    const { primary, explanation, runnersUp } = topRecommendation
                    const topGains = primary.categoryGains
                      .filter(g => g.winProbAfter - g.winProbBefore > 0.02)
                      .sort((a, b) => (b.winProbAfter - b.winProbBefore) - (a.winProbAfter - a.winProbBefore))
                      .slice(0, 3)
                    return (
                      <div>
                        <div className="text-xs text-purple-400 font-semibold uppercase tracking-wider mb-1">Recommended pick</div>
                        {/* Primary recommendation */}
                        <div className="py-2 px-3 rounded-md bg-purple-950/30 border border-purple-800/30 mb-2">
                          <div className="flex items-center gap-2 mb-2">
                            <span className={`inline-flex items-center justify-center w-8 h-5 rounded-sm text-xs font-bold text-white shrink-0 ${posColor[primary.position] || 'bg-line-strong'}`}>
                              {primary.position}
                            </span>
                            <PlayerPhoto player={{ name: primary.fullName, position: primary.position }} size="sm" />
                            <span className="text-sm font-bold text-white truncate">{primary.fullName}</span>
                            <div className="flex items-center gap-1 ml-auto shrink-0">
                              {primary.badge === 'NOW' && (
                                <span className="px-1 py-1 rounded-sm text-xs font-bold bg-red-900/60 text-red-300 border border-red-700/50 leading-none">NOW</span>
                              )}
                              {primary.badge === 'WAIT' && (
                                <span className="px-1 py-1 rounded-sm text-xs font-bold bg-raised text-fg-subtle border border-line-strong/50 leading-none">WAIT</span>
                              )}
                              <button
                                onClick={(e) => { e.stopPropagation(); setScoreDetailPlayer(primary.mlbId) }}
                                className="text-xs font-bold tabular-nums text-purple-400 cursor-pointer hover:underline"
                              >{primary.score.toFixed(1)}</button>
                            </div>
                          </div>
                          {/* Category win probability shifts */}
                          {topGains.length > 0 && (
                            <div className="flex flex-wrap gap-x-3 gap-y-1 mb-2">
                              {topGains.map(g => (
                                <span key={g.catKey} className="text-xs tabular-nums">
                                  <span className="text-fg-subtle">{g.label}:</span>{' '}
                                  <span className="text-fg-muted">{Math.round(g.winProbBefore * 100)}%</span>
                                  <span className="text-fg-subtle mx-1">&rarr;</span>
                                  <span className="text-positive font-bold">{Math.round(g.winProbAfter * 100)}%</span>
                                </span>
                              ))}
                            </div>
                          )}
                          {/* Score breakdown */}
                          <div className="flex gap-3 text-xs text-fg-subtle mb-1">
                            {primary.mcw > 0 && <span>MCW <span className="text-purple-400 font-bold">{primary.mcw.toFixed(2)}</span></span>}
                            <span>VONA <span className="text-positive font-bold">{primary.vona.toFixed(1)}</span></span>
                            {primary.urgency > 0 && <span>URG <span className="text-warning font-bold">{primary.urgency.toFixed(0)}</span></span>}
                          </div>
                          {/* Explanation */}
                          <div className="text-xs text-fg-muted leading-snug">{explanation}</div>
                        </div>
                        {/* Runners up */}
                        {runnersUp.map((ru) => (
                          <div
                            key={ru.mlbId}
                            className="flex items-center gap-2 py-2 px-2 rounded-md bg-raised/30 mb-1"
                          >
                            <span className={`inline-flex items-center justify-center w-8 h-5 rounded-sm text-xs font-bold text-white shrink-0 ${posColor[ru.position] || 'bg-line-strong'}`}>
                              {ru.position}
                            </span>
                            <PlayerPhoto player={{ name: ru.fullName, position: ru.position }} size="xs" />
                            <div className="flex-1 min-w-0">
                              <div className="text-xs text-white truncate">{ru.fullName}</div>
                              {ru.categoryGains.filter(g => g.winProbAfter - g.winProbBefore > 0.02).length > 0 && (
                                <div className="text-xs text-fg-subtle">
                                  {ru.categoryGains
                                    .filter(g => g.winProbAfter - g.winProbBefore > 0.02)
                                    .sort((a, b) => (b.winProbAfter - b.winProbBefore) - (a.winProbAfter - a.winProbBefore))
                                    .slice(0, 2)
                                    .map(g => `${g.label}: ${Math.round(g.winProbBefore * 100)}%\u2192${Math.round(g.winProbAfter * 100)}%`)
                                    .join(' ')}
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {ru.badge === 'NOW' && (
                                <span className="px-1 py-1 rounded-sm text-xs font-bold bg-red-900/60 text-red-300 border border-red-700/50 leading-none">NOW</span>
                              )}
                              <button
                                onClick={(e) => { e.stopPropagation(); setScoreDetailPlayer(ru.mlbId) }}
                                className="text-xs font-bold tabular-nums text-purple-400 cursor-pointer hover:underline"
                              >{ru.score.toFixed(1)}</button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  })()}
                  {/* Fallback: simple top scores when no recommendation card */}
                  {!topRecommendation && hasAdpData && myTeamId != null && (() => {
                    const topScores = [...draftScoreMap.entries()]
                      .sort((a, b) => b[1].score - a[1].score)
                      .slice(0, 3)
                      .map(([mlbId, ds]) => ({ player: allPlayers.find(p => p.mlb_id === mlbId)!, ...ds }))
                      .filter(x => x.player)
                    if (topScores.length === 0) return null
                    return (
                      <div>
                        <div className="text-xs text-purple-400 font-semibold uppercase tracking-wider mb-1">Top scores</div>
                        {topScores.map(({ player, score, badge }) => (
                          <div
                            key={player.mlb_id}
                            className="flex items-center gap-2 py-2 px-2 rounded-md bg-purple-950/30 border border-purple-800/30 mb-1"
                          >
                            <span className={`inline-flex items-center justify-center w-8 h-5 rounded-sm text-xs font-bold text-white shrink-0 ${posColor[getPositions(player)[0]] || 'bg-line-strong'}`}>
                              {getPositions(player)[0]}
                            </span>
                            <PlayerPhoto player={{ name: player.full_name, team: player.team, position: player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                            <div className="flex-1 min-w-0">
                              <div className="text-xs text-white truncate">{player.full_name}</div>
                              <div className="text-xs text-fg-subtle">
                                #{player.overall_rank}
                                {player.espn_adp != null && <> &middot; ADP {Math.round(player.espn_adp)}</>}
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {badge === 'NOW' && (
                                <span className="px-1 py-1 rounded-sm text-xs font-bold bg-red-900/60 text-red-300 border border-red-700/50 leading-none">NOW</span>
                              )}
                              {badge === 'WAIT' && (
                                <span className="px-1 py-1 rounded-sm text-xs font-bold bg-raised text-fg-subtle border border-line-strong/50 leading-none">WAIT</span>
                              )}
                              <button
                                onClick={(e) => { e.stopPropagation(); setScoreDetailPlayer(player.mlb_id) }}
                                className="text-xs font-bold tabular-nums text-purple-400 cursor-pointer hover:underline"
                              >{score.toFixed(1)}</button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  })()}

                  {/* On the board — best available at next pick */}
                  {onTheBoard.length > 0 && (
                    <div>
                      <div className="text-xs text-amber-400 font-semibold uppercase tracking-wider mb-1">On the board</div>
                      <div className="text-xs text-fg-subtle mb-1">Top picks projected at your next turn</div>
                      {onTheBoard.map(({ player, score, badge, availability }) => {
                        const pos = getPositions(player)[0]
                        const pct = Math.round(availability * 100)
                        const availColor = pct >= 80 ? 'text-positive' : pct >= 50 ? 'text-warning' : pct >= 20 ? 'text-orange-400' : 'text-negative'
                        return (
                          <div
                            key={player.mlb_id}
                            className="flex items-center gap-2 py-2 px-2 rounded-md bg-raised/30 mb-1"
                          >
                            <span className={`inline-flex items-center justify-center w-8 h-5 rounded-sm text-xs font-bold text-white shrink-0 ${posColor[pos] || 'bg-line-strong'}`}>
                              {pos}
                            </span>
                            <PlayerPhoto player={{ name: player.full_name, team: player.team, position: player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                            <div className="flex-1 min-w-0">
                              <div className="text-xs text-white truncate">{player.full_name}</div>
                            </div>
                            <span className={`text-xs font-bold tabular-nums shrink-0 ${availColor}`}>{pct}%</span>
                            <div className="flex items-center gap-1 shrink-0">
                              {badge === 'NOW' && (
                                <span className="px-1 py-1 rounded-sm text-xs font-bold bg-red-900/60 text-red-300 border border-red-700/50 leading-none">NOW</span>
                              )}
                              {badge === 'WAIT' && (
                                <span className="px-1 py-1 rounded-sm text-xs font-bold bg-raised text-fg-subtle border border-line-strong/50 leading-none">WAIT</span>
                              )}
                              <button
                                onClick={(e) => { e.stopPropagation(); setScoreDetailPlayer(player.mlb_id) }}
                                className="text-xs font-bold tabular-nums text-purple-400 cursor-pointer hover:underline"
                              >{score.toFixed(1)}</button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* Best by need */}
                  {bestByNeed.length > 0 && (
                    <div>
                      <div className="text-xs text-fg-subtle font-semibold uppercase tracking-wider mb-1">Best by need</div>
                      {bestByNeed.map(({ slot, player }) => {
                        const isTop = topSuggestion?.player.mlb_id === player.mlb_id
                        return (
                          <div
                            key={`${slot}-${player.mlb_id}`}
                            className={`flex items-center gap-2 py-2 px-2 rounded-md ${
                              isTop ? 'bg-emerald-950/50 border border-emerald-800/50' : ''
                            }`}
                          >
                            <span className={`inline-flex items-center justify-center w-8 h-5 rounded-sm text-xs font-bold text-white shrink-0 ${posColor[slot] || 'bg-line-strong'}`}>
                              {slot}
                            </span>
                            <PlayerPhoto player={{ name: player.full_name, team: player.team, position: player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                            <div className="flex-1 min-w-0">
                              <div className="text-xs text-white truncate">{player.full_name}</div>
                              <div className="text-xs text-fg-subtle">#{player.overall_rank}</div>
                            </div>
                            <span className={`text-xs font-bold tabular-nums shrink-0 ${isTop ? 'text-emerald-300' : 'text-positive'}`}>
                              +{player.total_zscore.toFixed(1)}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* ADP Steals */}
                  {hasAdpData && adpSteals.length > 0 && (
                    <div>
                      <div className="text-xs text-fg-subtle font-semibold uppercase tracking-wider mb-1 mt-1">ADP steals</div>
                      {adpSteals.map((p) => (
                        <div key={p.mlb_id} className="flex items-center gap-2 py-2 px-2">
                          <span className={`inline-flex items-center justify-center w-8 h-5 rounded-sm text-xs font-bold text-white shrink-0 ${posColor[p.primary_position] || 'bg-line-strong'}`}>
                            {p.primary_position}
                          </span>
                          <PlayerPhoto player={{ name: p.full_name, team: p.team, position: p.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                          <div className="flex-1 min-w-0">
                            <div className="text-xs text-white truncate">{p.full_name}</div>
                            <div className="text-xs text-fg-subtle">
                              #{p.overall_rank} <span className="text-fg-subtle">&middot;</span> ADP {Math.round(p.espn_adp!)}
                            </div>
                          </div>
                          <span className="text-xs font-bold text-positive shrink-0">
                            +{Math.abs(Math.round(p.adp_diff!))}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* League Position Timing */}
                  <div>
                    <div className="text-xs text-fg-subtle font-semibold uppercase tracking-wider mb-1 mt-1">League Position Timing</div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                      {LEAGUE_POS_ADP.map((p) => {
                        const inPeak = currentRound >= p.peakRange[0] && currentRound <= p.peakRange[1]
                        return (
                          <div key={p.position} className="flex items-center justify-between text-xs py-1">
                            <span className={inPeak ? 'text-amber-400 font-semibold' : 'text-fg-subtle'}>
                              {p.position}
                            </span>
                            <span className={inPeak ? 'text-amber-400/70' : 'text-fg-subtle'}>
                              Rds {p.peakRange[0]}–{p.peakRange[1]}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  </div>

                  {bestByNeed.length === 0 && adpSteals.length === 0 && (
                    <div className="py-4 text-center text-xs text-fg-subtle">
                      Pick players to see suggestions
                    </div>
                  )}
                </div>
              </div>

              {/* Section 1: Roster Grid */}
              <div className="bg-surface rounded-lg border border-line">
                <div className="px-4 py-3 border-b border-line">
                  <h2 className="font-bold text-white text-sm">Roster</h2>
                  <div className="text-xs text-fg-subtle mt-1">
                    {myTeam.length} / {Object.values(ROSTER_SLOTS).reduce((a, b) => a + b, 0)} slots
                    <span className="text-fg-subtle mx-1">&middot;</span>
                    Total Z: <span className="text-positive font-bold">{myTeamZScore > 0 ? '+' : ''}{myTeamZScore.toFixed(1)}</span>
                  </div>
                </div>
                <div className="px-3 py-2 space-y-1 max-h-[280px] overflow-y-auto">
                  {SLOT_ORDER.map((slot) => {
                    const count = ROSTER_SLOTS[slot]
                    const assigned = slotAssignments[slot] || []
                    return Array.from({ length: count }, (_, i) => {
                      const player = assigned[i]
                      const label = count > 1 ? `${slot}${i + 1}` : slot
                      return (
                        <div
                          key={`${slot}-${i}`}
                          className={`flex items-center gap-2 py-2 px-2 rounded-md ${
                            player ? 'bg-raised/50' : 'border border-dashed border-line-strong/50'
                          }`}
                        >
                          <span className={`inline-flex items-center justify-center w-9 h-5 rounded-sm text-xs font-bold text-white shrink-0 ${posColor[slot] || 'bg-line-strong'}`}>
                            {label}
                          </span>
                          {player ? (
                            <div className="flex-1 min-w-0 flex items-center justify-between gap-1">
                              <PlayerPhoto player={{ name: player.full_name, team: player.team, position: player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                              <span className="text-xs text-white truncate">{player.full_name}</span>
                              <span className="text-xs font-bold tabular-nums text-positive shrink-0">
                                +{player.total_zscore.toFixed(1)}
                              </span>
                            </div>
                          ) : (
                            <span className="text-xs text-fg-subtle italic">empty</span>
                          )}
                        </div>
                      )
                    })
                  })}
                  {rosterState.unassigned.length > 0 && (
                    <div className="pt-1 mt-1 border-t border-line">
                      <div className="text-xs text-yellow-500 font-semibold uppercase tracking-wider mb-1">Extra</div>
                      {rosterState.unassigned.map((p) => (
                        <div key={p.mlb_id} className="flex items-center justify-between gap-2 py-1 px-2">
                          <PlayerPhoto player={{ name: p.full_name, team: p.team, position: p.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                          <span className="min-w-0 flex-1 text-xs text-warning truncate">{p.full_name}</span>
                          <span className="text-xs tabular-nums text-fg-subtle">+{p.total_zscore.toFixed(1)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Section 2: Category Balance */}
              {myTeam.length > 0 && (
                <div className="bg-surface rounded-lg border border-line">
                  <div className="px-4 py-3 border-b border-line">
                    <h2 className="font-bold text-white text-sm">Category Balance</h2>
                    {weakestCat && (
                      <div className="text-xs text-negative mt-1">
                        Weakest: {weakestCat.label} ({weakestCat.value > 0 ? '+' : ''}{weakestCat.value.toFixed(1)})
                      </div>
                    )}
                  </div>
                  <div className="px-4 py-3 space-y-1">
                    <div className="text-xs text-fg-subtle font-semibold uppercase tracking-wider mb-1">Hitting</div>
                    {HITTING_CATS.map((cat) => (
                      <CategoryBar
                        key={cat.key}
                        label={cat.label}
                        value={categoryBalance[cat.key]}
                        isWeakest={weakestCat?.key === cat.key}
                      />
                    ))}
                    <div className="text-xs text-fg-subtle font-semibold uppercase tracking-wider mt-2 mb-1">Pitching</div>
                    {PITCHING_CATS.map((cat) => (
                      <CategoryBar
                        key={cat.key}
                        label={cat.label}
                        value={categoryBalance[cat.key]}
                        isWeakest={weakestCat?.key === cat.key}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Section 2.5: Strategy Panel (MCW model) */}
              {categoryStandings.length > 0 && myTeam.length >= 3 && (
                <div className="bg-surface rounded-lg border border-line">
                  <div className="px-4 py-3 border-b border-line">
                    <h2 className="font-bold text-white text-sm">H2H Strategy</h2>
                    <div className="text-xs text-fg-subtle mt-1">
                      {expectedWins != null ? (
                        <>Expected: <span className={`font-bold ${expectedWins >= 5.5 ? 'text-positive' : expectedWins >= 4.5 ? 'text-warning' : 'text-negative'}`}>{expectedWins.toFixed(1)}</span> wins/week</>
                      ) : 'Win probability by category'}
                    </div>
                  </div>
                  <div className="px-3 py-2 space-y-1">
                    {categoryStandings.map((cat) => {
                      const pct = Math.round(cat.winProb * 100)
                      const strategyBadge = {
                        target: { label: 'TARGET', cls: 'bg-emerald-900/60 text-emerald-300 border-emerald-700/50' },
                        lock: { label: 'LOCK', cls: 'bg-blue-900/60 text-accent-fg border-blue-700/50' },
                        punt: { label: 'PUNT', cls: 'bg-red-900/60 text-red-300 border-red-700/50' },
                        neutral: null,
                      }[cat.strategy]
                      return (
                        <div key={cat.catKey} className="flex items-center gap-2 py-1">
                          <span className="w-9 text-xs font-bold text-fg-muted text-right shrink-0">{cat.label}</span>
                          <div className="flex-1 h-3 bg-raised rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all ${
                                cat.strategy === 'punt' ? 'bg-red-500/40' :
                                cat.strategy === 'lock' ? 'bg-blue-500/60' :
                                cat.strategy === 'target' ? 'bg-emerald-500/60' :
                                'bg-line-strong/60'
                              }`}
                              style={{ width: `${Math.max(pct, 3)}%` }}
                            />
                          </div>
                          <span className="w-5 text-xs font-bold tabular-nums text-fg-muted text-right shrink-0">{cat.myRank}</span>
                          <span className={`w-8 text-xs font-bold tabular-nums text-right shrink-0 ${
                            pct >= 60 ? 'text-positive' : pct >= 40 ? 'text-warning' : 'text-negative'
                          }`}>{pct}%</span>
                          {strategyBadge && (
                            <span className={`px-1 py-1 rounded-sm text-xs font-bold border leading-none shrink-0 ${strategyBadge.cls}`}>
                              {strategyBadge.label}
                            </span>
                          )}
                        </div>
                      )
                    })}
                    {/* Summary line */}
                    {(() => {
                      const punts = categoryStandings.filter(c => c.strategy === 'punt')
                      const targets = categoryStandings.filter(c => c.strategy === 'target')
                      if (punts.length === 0 && targets.length === 0) return null
                      return (
                        <div className="pt-2 mt-1 border-t border-line text-xs text-fg-subtle">
                          {punts.length > 0 && (
                            <span>Punting <span className="text-negative font-semibold">{punts.map(c => c.label).join(', ')}</span></span>
                          )}
                          {punts.length > 0 && targets.length > 0 && <span className="mx-1">&middot;</span>}
                          {targets.length > 0 && (
                            <span>Targeting <span className="text-positive font-semibold">{targets.map(c => c.label).join(', ')}</span></span>
                          )}
                        </div>
                      )
                    })()}
                  </div>
                </div>
              )}
              {myTeamId && myTeam.length > 0 && myTeam.length < 3 && (
                <div className="bg-surface rounded-lg border border-line p-4">
                  <div className="text-xs text-fg-subtle text-center">Draft more players to enable H2H strategy analysis</div>
                </div>
              )}

              {/* Draft Log */}
              {draftRounds.length > 0 && (
                <div className="bg-surface rounded-lg border border-line">
                  <div className="px-4 py-3 border-b border-line">
                    <h2 className="font-bold text-white text-sm">Draft Log</h2>
                    <div className="text-xs text-fg-subtle mt-1">
                      Pick {currentPickIndex + 1} of {pickSchedule.length}
                    </div>
                  </div>
                  <div className="px-2 py-2 max-h-[400px] overflow-y-auto">
                    {draftRounds.map((round) => (
                      <div key={round.round}>
                        <div className="sticky top-0 bg-surface z-10 text-xs font-bold text-fg-muted px-2 py-1 border-b border-line">
                          {round.label}
                        </div>
                        <div className="space-y-1 py-1">
                          {round.slots.map((slot) => {
                            const isMyTeam = slot.teamId === myTeamId
                            const tradeAnnotation = slot.trade ? ` (via ${getTeamAbbrev(slot.trade.fromTeamId)})` : ''

                            if (slot.status === 'keeper') {
                              const pos = slot.keeper?.primaryPosition ?? (slot.player ? getPositions(slot.player)[0] : '?')
                              return (
                                <div
                                  key={slot.pickIndex}
                                  className={`flex items-center gap-2 py-1 px-2 rounded-sm text-xs ${
                                    isMyTeam ? 'bg-blue-950/30 text-accent-fg' : 'bg-amber-950/20 text-amber-400'
                                  }`}
                                >
                                  <span className="font-mono text-xs text-fg-subtle w-8 shrink-0 tabular-nums">{slot.round}.{String(slot.pickInRound).padStart(2, '0')}</span>
                                  <span className={`font-bold text-xs w-9 shrink-0 ${isMyTeam ? 'text-accent-fg' : 'text-amber-500'}`}>{getTeamAbbrev(slot.teamId)}</span>
                                  <PlayerPhoto player={{ name: slot.keeper?.playerName ?? slot.player?.full_name ?? '?', team: slot.player?.team }} size="xs" />
                                  <span className="truncate flex-1">{slot.keeper?.playerName ?? slot.player?.full_name ?? '?'}</span>
                                  <span className="text-xs font-bold text-warning">KEEPER</span>
                                  <span className="text-xs font-bold text-fg-subtle">({pos})</span>
                                </div>
                              )
                            }

                            if (slot.status === 'drafted' && slot.player) {
                              const value = getPlayerValue(slot.player)
                              const pos = getPositions(slot.player)[0]
                              return (
                                <div
                                  key={slot.pickIndex}
                                  className={`flex items-center gap-2 py-1 px-2 rounded-sm text-xs ${
                                    isMyTeam ? 'text-accent-fg' : 'text-fg-muted'
                                  }`}
                                >
                                  <span className="font-mono text-xs text-fg-subtle w-8 shrink-0 tabular-nums">{slot.round}.{String(slot.pickInRound).padStart(2, '0')}</span>
                                  <span className={`font-bold text-xs w-9 shrink-0 ${isMyTeam ? 'text-accent-fg' : 'text-fg-subtle'}`}>{getTeamAbbrev(slot.teamId)}</span>
                                  <PlayerPhoto player={{ name: slot.player.full_name, team: slot.player.team, position: slot.player.player_type === 'pitcher' ? 'P' : 'H' }} size="xs" />
                                  <span className="truncate flex-1">{slot.player.full_name}</span>
                                  <span className="text-xs font-bold text-fg-subtle">({pos})</span>
                                  <span className={`text-xs font-bold tabular-nums shrink-0 ${value > 0 ? 'text-positive' : 'text-negative'}`}>
                                    {value > 0 ? '+' : ''}{value.toFixed(1)}
                                  </span>
                                </div>
                              )
                            }

                            if (slot.status === 'current') {
                              return (
                                <div
                                  key={slot.pickIndex}
                                  ref={draftLogCurrentPickRef}
                                  className={`flex items-center gap-2 py-1 px-2 rounded-sm text-xs bg-raised ring-1 ring-accent-fg ${
                                    isMyTeam ? 'text-accent-fg' : 'text-fg-muted'
                                  }`}
                                >
                                  <span className="font-mono text-xs text-fg-subtle w-8 shrink-0 tabular-nums">{slot.round}.{String(slot.pickInRound).padStart(2, '0')}</span>
                                  <span className={`font-bold text-xs w-9 shrink-0 ${isMyTeam ? 'text-accent-fg' : 'text-fg-muted'}`}>
                                    {getTeamAbbrev(slot.teamId)}
                                    {tradeAnnotation && <span className="text-fg-subtle font-normal">{tradeAnnotation}</span>}
                                  </span>
                                  <span className="flex-1 italic text-fg-muted">On the clock...</span>
                                </div>
                              )
                            }

                            // upcoming
                            return (
                              <div
                                key={slot.pickIndex}
                                className={`flex items-center gap-2 py-1 px-2 rounded-sm text-xs ${
                                  isMyTeam ? 'text-accent-fg' : 'text-fg-subtle'
                                }`}
                              >
                                <span className="font-mono text-xs w-8 shrink-0 tabular-nums">{slot.round}.{String(slot.pickInRound).padStart(2, '0')}</span>
                                <span className={`font-bold text-xs w-9 shrink-0 ${isMyTeam ? 'text-accent-fg' : ''}`}>
                                  {getTeamAbbrev(slot.teamId)}
                                </span>
                                {tradeAnnotation && <span className="text-xs text-fg-subtle">{tradeAnnotation}</span>}
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Section 3: Draft Comparison Heatmap */}
              {teamCategories.rows.length > 0 && (
                <div className="bg-surface rounded-lg border border-line">
                  <div className="px-4 py-3 border-b border-line flex items-center justify-between">
                    <div>
                      <h2 className="font-bold text-white text-sm">Draft Comparison</h2>
                      <div className="text-xs text-fg-subtle mt-1">
                        {teamCategories.rows.length} teams &middot; {showProjected ? 'Projected' : 'Current'} stats
                      </div>
                    </div>
                    {projectedStandingsData.length > 0 && (
                      <div className="flex rounded-md border border-line-strong overflow-hidden">
                        <button
                          onClick={() => setShowProjected(false)}
                          className={`px-2 py-1 text-xs font-semibold transition-colors ${!showProjected ? 'bg-accent-soft text-accent-fg' : 'bg-raised text-fg-muted hover:text-fg'}`}
                        >
                          Current
                        </button>
                        <button
                          onClick={() => setShowProjected(true)}
                          className={`px-2 py-1 text-xs font-semibold transition-colors ${showProjected ? 'bg-accent-soft text-accent-fg' : 'bg-raised text-fg-muted hover:text-fg'}`}
                        >
                          Projected
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-line">
                          <th className="px-2 py-2 text-left text-fg-subtle font-semibold">Team</th>
                          {ALL_CATS.map((cat) => (
                            <th key={cat.key} className="px-1 py-2 text-center text-fg-subtle font-semibold">{cat.label}</th>
                          ))}
                          <th className="px-2 py-2 text-right text-fg-subtle font-semibold" title="Expected weekly wins">E(W)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(() => {
                          if (showProjected && projectedStandingsData.length > 0) {
                            // Use pre-computed projected ranks from projectedStandingsData
                            const projN = projectedStandingsData.length

                            return [...projectedStandingsData]
                              .sort((a, b) => b.projectedWins - a.projectedWins)
                              .map(standing => {
                                const isMyRow = standing.teamId === myTeamId
                                return (
                                  <tr
                                    key={standing.teamId}
                                    className={`border-b border-line/50 ${isMyRow ? 'bg-blue-950/30' : ''}`}
                                  >
                                    <td className={`px-2 py-1 font-semibold truncate max-w-[80px] ${isMyRow ? 'text-accent-fg border-l-2 border-l-blue-500' : 'text-fg-muted'}`}>
                                      {standing.teamName.length > 12 ? getTeamAbbrev(standing.teamId) : standing.teamName}
                                      {isMyRow && standing.overallRank > 0 && (
                                        <span className="ml-1 text-xs text-accent-fg">#{standing.overallRank}</span>
                                      )}
                                    </td>
                                    {ALL_CATS.map((cat) => {
                                      const val = standing.projectedStatTotals[cat.projKey] ?? 0
                                      const rank = standing.projectedRanks[cat.key] ?? projN
                                      const heatColor = getHeatColor(rank, projN)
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
                                      {standing.projectedWins.toFixed(1)}
                                    </td>
                                  </tr>
                                )
                              })
                          }

                          // Current view — projected stats sorted by expected wins
                          return teamCategories.rows.map((row) => {
                            const isMyRow = row.teamId === myTeamId
                            return (
                              <tr
                                key={row.teamId}
                                className={`border-b border-line/50 ${isMyRow ? 'bg-blue-950/30' : ''}`}
                              >
                                <td className={`px-2 py-1 font-semibold truncate max-w-[80px] ${isMyRow ? 'text-accent-fg border-l-2 border-l-blue-500' : 'text-fg-muted'}`}>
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
                          })
                        })()}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Opponent Needs */}
              {opponentNeeds.length > 0 && (
                <div className="bg-surface rounded-lg border border-line">
                  <div className="px-4 py-3 border-b border-line">
                    <h2 className="font-bold text-white text-sm">Opponent Needs</h2>
                    <div className="text-xs text-fg-subtle mt-1">Teams picking soonest</div>
                  </div>
                  <div className="px-3 py-2 space-y-2">
                    {opponentNeeds.slice(0, 4).map((opp, i) => (
                      <div key={opp.teamId} className="py-2 px-2 rounded-md bg-raised/30">
                        <div className="flex items-center gap-2 mb-1">
                          {opp.nextPickIn <= 1 && (
                            <span className="px-1 py-1 rounded-sm text-xs font-bold bg-orange-900/60 text-orange-300 border border-orange-700/50 leading-none">
                              NEXT
                            </span>
                          )}
                          <span className="text-xs font-bold text-white">{opp.teamName}</span>
                          <span className="text-xs text-fg-subtle ml-auto">({opp.pickCount}/25 picks)</span>
                        </div>
                        {opp.openSlots.length > 0 && (
                          <div className="flex flex-wrap gap-1 mb-1">
                            <span className="text-xs text-fg-subtle">Need:</span>
                            {opp.openSlots.map(s => (
                              <span key={s.slot} className="px-1 py-1 rounded-sm text-xs font-bold bg-hover/60 text-fg-muted">
                                {s.slot}{s.remaining > 1 ? ` x${s.remaining}` : ''}
                              </span>
                            ))}
                          </div>
                        )}
                        {opp.weakCats.length > 0 && (
                          <div className="text-xs text-fg-subtle">
                            Weak: {opp.weakCats.map(c => (
                              <span key={c.key} className="mr-2">
                                <span className="text-fg-muted">{c.label}</span>{' '}
                                <span className={`font-bold ${c.value >= 0 ? 'text-positive' : 'text-negative'}`}>
                                  {c.value > 0 ? '+' : ''}{c.value.toFixed(1)}
                                </span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

            </div>
          </div>
        </div>
      </div>
      <ScoreDetailModal data={scoreDetailData} onClose={() => setScoreDetailPlayer(null)} />
    </main>
  )
}

// ── Sortable table header for draft board ──
type DraftSortKey = 'rank' | 'espn' | 'adp' | 'nfbc' | 'avail' | 'name' | 'pos' | 'team' | 'value' | 'score'

function DraftTh({ label, field, sortKey, sortAsc, onSort, align = 'left', className = '', title, children }: {
  label: string; field: DraftSortKey; sortKey: DraftSortKey; sortAsc: boolean;
  onSort: (k: DraftSortKey) => void; align?: 'left' | 'right'; className?: string; title?: string; children?: React.ReactNode
}) {
  const active = sortKey === field
  return (
    <th
      className={`px-2 lg:px-3 py-3 ${align === 'right' ? 'text-right' : 'text-left'} text-xs font-semibold uppercase tracking-wider cursor-pointer select-none transition-colors whitespace-nowrap ${
        active ? 'text-accent-fg' : 'text-fg-muted hover:text-fg'
      } ${className}`}
      onClick={() => onSort(field)}
      title={title}
    >
      <div className={`flex items-center gap-1 ${align === 'right' ? 'justify-end' : ''}`}>
        {label}
        {active && <span className="text-xs">{sortAsc ? '\u25B2' : '\u25BC'}</span>}
        {children}
      </div>
    </th>
  )
}

