'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  tradeTargets,
  type LabCandidate,
  type LabKeeper,
  type LabPick,
  type LabResponse,
  type LabTeam,
  type LabTradeProposal,
  type LabTradeResult,
} from '@/lib/keeper-lab'

interface League { id: string; name: string; season: string }
interface Team { id: string; externalId: string; name: string; ownerName?: string }

const STORAGE_KEY = 'keeper_lab_settings'
const FALLBACK_KEY = 'trade_settings'

interface LabSettings { leagueId: string; teamId: string; futureWeight: number }

function loadSettings(): LabSettings | null {
  for (const key of [STORAGE_KEY, FALLBACK_KEY]) {
    try {
      const raw = localStorage.getItem(key)
      if (!raw) continue
      const s = JSON.parse(raw)
      if (s.leagueId && s.teamId) {
        return { leagueId: s.leagueId, teamId: String(s.teamId), futureWeight: s.futureWeight ?? 1 }
      }
    } catch { /* ignore */ }
  }
  return null
}

function fmt(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined) return '—'
  return v.toFixed(digits)
}

/** "Sun, Aug 30": a day of the season, in Eastern time like ESPN's schedule. */
function seasonDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/New_York' })
}

function fmtSigned(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined) return '—'
  const s = v.toFixed(digits)
  return v > 0 ? `+${s}` : s
}

function signColor(v: number | null | undefined): string {
  if (v === null || v === undefined || Math.abs(v) < 0.05) return 'text-gray-500'
  return v > 0 ? 'text-emerald-400' : 'text-red-400'
}

const pickKey = (p: { original_team: number; round: number }) => `${p.original_team}-${p.round}`

function SeasonBadge({ season }: { season: number }) {
  const color = season >= 3 ? 'text-amber-400 bg-amber-500/10' : season === 2 ? 'text-sky-400 bg-sky-500/10' : 'text-gray-400 bg-white/5'
  return <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${color}`}>yr {season}/3</span>
}

function CostCell({ cost, nominal }: { cost: number | null; nominal: number | null }) {
  if (cost === null) return <span className="text-gray-600">—</span>
  const moved = nominal !== null && cost !== nominal
  return (
    <span className="font-mono">
      R{cost}
      {moved && <span className="text-[10px] text-amber-400/80 ml-1" title={`Nominal round ${nominal} is used or traded away`}>(R{nominal})</span>}
    </span>
  )
}

function KeeperTable({ keepers, teamName }: { keepers: LabKeeper[]; teamName?: string }) {
  if (keepers.length === 0) {
    return <div className="text-xs text-gray-500">{teamName ? `${teamName} keeps nobody.` : 'Nobody is worth keeping.'}</div>
  }
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="text-[10px] text-gray-500 uppercase tracking-wider">
          <th className="text-left font-medium py-1">Player</th>
          <th className="text-right font-medium">Cost</th>
          <th className="text-right font-medium">Pick</th>
          <th className="text-right font-medium">Value</th>
          <th className="text-right font-medium">Surplus</th>
          <th className="text-right font-medium">Future</th>
          <th className="text-right font-medium">Total</th>
        </tr>
      </thead>
      <tbody>
        {keepers.map((k) => (
          <tr key={k.mlb_id} className="border-t border-white/[0.04]">
            <td className="py-1 text-white">{k.name}</td>
            <td className="text-right"><CostCell cost={k.cost} nominal={k.nominal_cost} /></td>
            <td className="text-right font-mono text-gray-400">#{k.pick_number}</td>
            <td className="text-right font-mono">{fmt(k.value)}</td>
            <td className={`text-right font-mono ${signColor(k.surplus)}`}>{fmtSigned(k.surplus)}</td>
            <td className="text-right font-mono text-gray-400">{fmtSigned(k.future)}</td>
            <td className={`text-right font-mono font-semibold ${signColor(k.total)}`}>{fmtSigned(k.total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const COLLAPSED_ROWS = 10

function CandidateTable({ candidates }: { candidates: LabCandidate[] }) {
  const [showAll, setShowAll] = useState(false)
  const rows = showAll ? candidates : candidates.slice(0, COLLAPSED_ROWS)
  return (
    <>
    <table className="w-full text-xs">
      <thead>
        <tr className="text-[10px] text-gray-500 uppercase tracking-wider">
          <th className="text-left font-medium py-1">Player</th>
          <th className="text-left font-medium">Pos</th>
          <th className="text-left font-medium">Status</th>
          <th className="text-right font-medium">Cost</th>
          <th className="text-right font-medium">Value</th>
          <th className="text-right font-medium">Surplus</th>
          <th className="text-right font-medium">Future</th>
          <th className="text-right font-medium">Total</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((c) => (
          <tr key={c.mlb_id} className={`border-t border-white/[0.04] ${c.kept ? 'bg-emerald-500/[0.04]' : ''}`}>
            <td className="py-1">
              <span className={c.kept ? 'text-emerald-300' : 'text-gray-300'}>{c.name}</span>
              {c.kept && <span className="ml-1.5 text-[10px] text-emerald-400/70">KEEP</span>}
            </td>
            <td className="text-gray-500">{c.position ?? ''}</td>
            <td title={c.reason}><SeasonBadge season={c.season} /></td>
            <td className="text-right"><CostCell cost={c.cost} nominal={c.nominal_cost} /></td>
            <td className="text-right font-mono">{fmt(c.value)}</td>
            <td className={`text-right font-mono ${signColor(c.surplus)}`}>{fmtSigned(c.surplus)}</td>
            <td className="text-right font-mono text-gray-400">{fmtSigned(c.future)}</td>
            <td className={`text-right font-mono font-semibold ${signColor(c.total)}`}>{fmtSigned(c.total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
    {candidates.length > COLLAPSED_ROWS && (
      <button onClick={() => setShowAll(!showAll)} className="mt-1 text-[11px] text-gray-500 hover:text-gray-300">
        {showAll ? 'Show fewer' : `Show all ${candidates.length}`}
      </button>
    )}
    </>
  )
}

function TeamNotes({ team }: { team: LabTeam }) {
  const notes: string[] = []
  if (team.lost_picks.length) notes.push(`over the 25-pick cap: loses round${team.lost_picks.length > 1 ? 's' : ''} ${team.lost_picks.join(', ')}`)
  if (team.supplemental_picks) notes.push(`${team.supplemental_picks} supplemental pick${team.supplemental_picks > 1 ? 's' : ''} after round 25`)
  if (team.last_round !== null) notes.push(`last pick in round ${team.last_round} (undrafted keepers cost this)`)
  return notes.length ? <div className="text-[11px] text-gray-500">{notes.join(' · ')}</div> : null
}

function Unresolved({ team }: { team: LabTeam }) {
  if (!team.ineligible.length && !team.unmatched.length) return null
  return (
    <div className="mt-2 space-y-1 text-[11px] text-gray-500">
      {team.ineligible.length > 0 && (
        <div>
          <span className="text-gray-400">Not keepable: </span>
          {team.ineligible.map((p) => `${p.name} (${p.reason})`).join(', ')}
        </div>
      )}
      {team.unmatched.length > 0 && (
        <div>
          <span className="text-gray-400">Not on the board: </span>
          {team.unmatched.join(', ')}
        </div>
      )}
    </div>
  )
}

function PickChips({
  picks, selected, onToggle, teamNames,
}: {
  picks: LabPick[]
  selected: Set<string>
  onToggle: (key: string) => void
  teamNames: Map<number, string>
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {picks.map((p) => {
        const key = pickKey(p)
        const on = selected.has(key)
        const via = teamNames.get(p.original_team)
        return (
          <button
            key={key}
            onClick={() => onToggle(key)}
            title={`Pick #${p.pick_number}${via ? `, originally ${via}'s` : ''}${p.used_by_keeper ? ' (spent on a keeper)' : ''}`}
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
              on ? 'border-blue-400 bg-blue-500/20 text-white'
                : p.used_by_keeper ? 'border-white/5 text-gray-600'
                  : 'border-white/10 text-gray-400 hover:text-white'
            }`}
          >
            R{p.round}
          </button>
        )
      })}
    </div>
  )
}

function PlayerChecklist({
  candidates, selected, onToggle,
}: {
  candidates: LabCandidate[]
  selected: Set<number>
  onToggle: (id: number) => void
}) {
  if (!candidates.length) return <div className="text-xs text-gray-600">No keepable players.</div>
  return (
    <div className="max-h-56 overflow-y-auto space-y-0.5 pr-1">
      {candidates.map((c) => (
        <label key={c.mlb_id} className="flex items-center gap-2 text-xs cursor-pointer hover:bg-white/[0.02] px-1 rounded">
          <input type="checkbox" checked={selected.has(c.mlb_id)} onChange={() => onToggle(c.mlb_id)} className="accent-blue-500" />
          <span className={c.kept ? 'text-emerald-300' : 'text-gray-300'}>{c.name}</span>
          <span className="text-gray-600 text-[10px]">{c.position ?? ''}</span>
          <span className="ml-auto font-mono text-gray-500 text-[10px]">
            {c.cost !== null ? `R${c.cost}` : ''} {fmtSigned(c.total)}
          </span>
        </label>
      ))}
    </div>
  )
}

function toggle<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set)
  if (next.has(value)) next.delete(value)
  else next.add(value)
  return next
}

export default function KeeperLabPage() {
  const [leagues, setLeagues] = useState<League[]>([])
  const [teams, setTeams] = useState<Team[]>([])
  const [selectedLeague, setSelectedLeague] = useState('')
  const [selectedTeam, setSelectedTeam] = useState('')
  const [hasCredentials, setHasCredentials] = useState<boolean | null>(null)
  const [futureWeight, setFutureWeight] = useState(1)
  const [editing, setEditing] = useState(false)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<LabResponse | null>(null)

  const [partner, setPartner] = useState<number | null>(null)
  const [givePlayers, setGivePlayers] = useState<Set<number>>(new Set())
  const [getPlayers, setGetPlayers] = useState<Set<number>>(new Set())
  const [givePicks, setGivePicks] = useState<Set<string>>(new Set())
  const [getPicks, setGetPicks] = useState<Set<string>>(new Set())
  const [tradeLoading, setTradeLoading] = useState(false)
  const [tradeError, setTradeError] = useState<string | null>(null)
  const [tradeResult, setTradeResult] = useState<LabTradeResult | null>(null)

  useEffect(() => {
    fetch('/api/leagues')
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => {
        setLeagues(list)
        const saved = loadSettings()
        if (saved) {
          setSelectedLeague(saved.leagueId)
          setSelectedTeam(saved.teamId)
          setFutureWeight(saved.futureWeight)
          setSettingsLoaded(true)
        } else {
          setEditing(true)
        }
      })
      .catch(() => setEditing(true))
  }, [])

  useEffect(() => {
    if (!selectedLeague) return
    fetch(`/api/leagues/${selectedLeague}/teams`)
      .then((r) => (r.ok ? r.json() : { teams: [] }))
      .then((d) => setTeams(d.teams || []))
      .catch(() => {})
  }, [selectedLeague])

  useEffect(() => {
    if (!selectedLeague) { setHasCredentials(null); return }
    fetch(`/api/leagues/${selectedLeague}/credentials`)
      .then((r) => (r.ok ? r.json() : { has_credentials: false }))
      .then((d) => setHasCredentials(!!d.has_credentials))
      .catch(() => setHasCredentials(false))
  }, [selectedLeague])

  /** Run the lab. With `fresh`, fetch rosters from ESPN again; otherwise
   * reuse the inputs of the last run (e.g. when only the weight changed). */
  const runLab = async ({ weight = futureWeight, fresh = false }: { weight?: number; fresh?: boolean } = {}) => {
    if (!selectedLeague || !selectedTeam) { setError('Select a league and team'); return }
    setLoading(true)
    setError(null)
    setTradeResult(null)
    try {
      const res = await fetch('/api/keepers/lab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leagueId: selectedLeague,
          teamId: selectedTeam,
          futureWeight: weight,
          inputs: fresh ? undefined : data?.inputs,
        }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error || `Error ${res.status}`)
      setData(body)
    } catch (err: any) {
      setError(err.message || 'Keeper lab failed')
    } finally {
      setLoading(false)
    }
  }

  const autoRan = useRef(false)
  useEffect(() => {
    if (settingsLoaded && !autoRan.current && selectedLeague && selectedTeam && hasCredentials) {
      autoRan.current = true
      runLab({ fresh: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsLoaded, selectedLeague, selectedTeam, hasCredentials])

  const saveAndRun = () => {
    if (!selectedLeague || !selectedTeam) return
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ leagueId: selectedLeague, teamId: selectedTeam, futureWeight }))
    setEditing(false)
    setSettingsLoaded(true)
    resetTrade(null)
    runLab({ fresh: true })
  }

  const changeWeight = (w: number) => {
    setFutureWeight(w)
    if (selectedLeague && selectedTeam) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ leagueId: selectedLeague, teamId: selectedTeam, futureWeight: w }))
    }
    if (data) runLab({ weight: w })
  }

  const myTeam = data?.teams.find((t) => t.team_id === data.my_team) ?? null
  const rivals = useMemo(
    () => (data ? data.teams.filter((t) => t.team_id !== data.my_team) : []),
    [data],
  )
  const teamNames = useMemo(
    () => new Map((data?.teams ?? []).map((t) => [t.team_id, t.name])),
    [data],
  )
  const targets = useMemo(() => (data ? tradeTargets(data).slice(0, 15) : []), [data])
  const partnerTeam = rivals.find((t) => t.team_id === partner) ?? null

  const resetTrade = (next: number | null) => {
    setPartner(next)
    setGivePlayers(new Set())
    setGetPlayers(new Set())
    setGivePicks(new Set())
    setGetPicks(new Set())
    setTradeResult(null)
    setTradeError(null)
  }

  const tradeIsEmpty = givePlayers.size + givePicks.size === 0 && getPlayers.size + getPicks.size === 0

  const evaluateTrade = async () => {
    if (!data || !myTeam || !partnerTeam) return
    const parse = (k: string): [number, number] => {
      const [orig, round] = k.split('-').map(Number)
      return [orig, round]
    }
    const proposal: LabTradeProposal = {
      team_a: myTeam.team_id,
      team_b: partnerTeam.team_id,
      a_players: Array.from(givePlayers),
      b_players: Array.from(getPlayers),
      a_picks: Array.from(givePicks).map(parse),
      b_picks: Array.from(getPicks).map(parse),
    }
    setTradeLoading(true)
    setTradeError(null)
    try {
      const res = await fetch('/api/keepers/lab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leagueId: selectedLeague,
          teamId: selectedTeam,
          futureWeight,
          inputs: data.inputs,
          trades: [proposal],
        }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error || `Error ${res.status}`)
      setTradeResult(body.trades?.[0] ?? null)
    } catch (err: any) {
      setTradeError(err.message || 'Trade evaluation failed')
    } finally {
      setTradeLoading(false)
    }
  }

  const leagueName = leagues.find((l) => l.id === selectedLeague)?.name
  const teamName = teams.find((t) => t.externalId === selectedTeam)?.name

  return (
    <main className="min-h-screen bg-[#0d1117] text-gray-300">
      <div className="max-w-[90rem] mx-auto px-4 sm:px-6 py-6">
        <div className="flex items-baseline gap-3 mb-1">
          <h1 className="text-xl font-bold text-white">Keeper Lab</h1>
          {data && (
            <span className="text-xs text-gray-500">{data.season} draft</span>
          )}
        </div>
        <p className="text-xs text-gray-500 mb-4">
          Which four keepers win the most draft value, what every rival is likely to keep, and which trades
          for players or picks move the needle. Values are SGP above replacement on the projected board;
          a keeper&apos;s surplus is its value less what its pick would draft, and future is the option to keep
          the player again next season.
        </p>

        {/* Settings */}
        <div className="bg-[#161b22] border border-white/[0.06] rounded-lg p-4 mb-4">
          {settingsLoaded && !editing ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4 text-sm">
                <span className="text-gray-500">League:</span>
                <span className="text-white">{leagueName || selectedLeague}</span>
                <span className="text-gray-500">Team:</span>
                <span className="text-white">{teamName || `#${selectedTeam}`}</span>
                <span className="text-gray-500">ESPN:</span>
                {hasCredentials
                  ? <span className="text-emerald-400 text-xs">Connected</span>
                  : <Link href="/settings" className="text-yellow-400 text-xs hover:underline">Not configured — set up in Settings</Link>}
              </div>
              <div className="flex items-center gap-3">
                <div className="flex gap-1 text-xs" title="Count the value of keeping players again in later seasons">
                  <button
                    onClick={() => changeWeight(1)}
                    disabled={loading}
                    className={`px-2.5 py-1 rounded ${futureWeight === 1 ? 'bg-white/10 text-white' : 'text-gray-500 hover:text-gray-300'}`}
                  >
                    With future seasons
                  </button>
                  <button
                    onClick={() => changeWeight(0)}
                    disabled={loading}
                    className={`px-2.5 py-1 rounded ${futureWeight === 0 ? 'bg-white/10 text-white' : 'text-gray-500 hover:text-gray-300'}`}
                  >
                    This season only
                  </button>
                </div>
                <button
                  onClick={() => setEditing(true)}
                  className="px-3 py-1 text-xs text-gray-400 hover:text-white border border-white/10 rounded hover:border-white/20"
                >
                  Edit
                </button>
                <button
                  onClick={() => runLab({ fresh: true })}
                  disabled={loading}
                  className="px-4 py-1.5 bg-blue-600 text-white text-sm font-medium rounded hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed"
                  title="Fetch rosters from ESPN again and re-run"
                >
                  {loading ? 'Running...' : 'Refresh'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-gray-500 mb-1">League</label>
                  <select
                    value={selectedLeague}
                    onChange={(e) => { setSelectedLeague(e.target.value); setSelectedTeam('') }}
                    className="w-full bg-[#0d1117] border border-white/10 rounded px-2 py-1.5 text-sm text-white"
                  >
                    <option value="">Select league...</option>
                    {leagues.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.season})</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">My Team</label>
                  <select
                    value={selectedTeam}
                    onChange={(e) => setSelectedTeam(e.target.value)}
                    className="w-full bg-[#0d1117] border border-white/10 rounded px-2 py-1.5 text-sm text-white"
                  >
                    <option value="">Select team...</option>
                    {teams.map((t) => (
                      <option key={t.externalId} value={t.externalId}>
                        {t.name}{t.ownerName ? ` (${t.ownerName})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {selectedLeague && hasCredentials === false && (
                <div className="mt-2 text-xs text-yellow-400">
                  ESPN credentials not configured for this league.{' '}
                  <Link href="/settings" className="underline hover:text-yellow-300">Set them up in Settings.</Link>
                </div>
              )}
              <div className="mt-3 flex items-center gap-3">
                <button
                  onClick={saveAndRun}
                  disabled={loading || !selectedLeague || !selectedTeam || !hasCredentials}
                  className="px-4 py-1.5 bg-blue-600 text-white text-sm font-medium rounded hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {loading ? 'Running...' : 'Save & Run'}
                </button>
                {settingsLoaded && (
                  <button onClick={() => setEditing(false)} className="px-3 py-1.5 text-sm text-gray-400 hover:text-white">
                    Cancel
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-3 mb-4 text-sm text-red-300">{error}</div>
        )}
        {loading && !data && (
          <div className="text-sm text-gray-500 mb-4">Loading rosters and valuing every team&apos;s keeper options...</div>
        )}

        {data && (
          <>
            {/* Inputs */}
            <div className="flex flex-wrap items-center gap-2 mb-4 text-[11px]">
              <span className={`px-2 py-0.5 rounded border ${data.interim_board ? 'border-amber-500/30 text-amber-300 bg-amber-500/10' : 'border-white/10 text-gray-400'}`}>
                Board: {data.board_source?.toUpperCase() ?? 'unknown'}
                {data.interim_board && ' (interim until ATC publishes)'}
              </span>
              <span
                className="px-2 py-0.5 rounded border border-white/10 text-gray-400"
                title={data.inputs.regular_season_end ? 'Only players on a roster when the regular season ended can be kept: playoff pickups and drops don’t count.' : undefined}
              >
                {data.inputs.regular_season_end
                  ? <>Rosters: end of the {data.inputs.roster_season} regular season{data.inputs.roster_as_of && ` (${seasonDay(data.inputs.roster_as_of)})`}</>
                  : <>Rosters: {data.inputs.roster_season} ESPN</>}
              </span>
              <span className={`px-2 py-0.5 rounded border ${data.inputs.draft_order_source === 'default' ? 'border-white/10 text-gray-500' : 'border-white/10 text-gray-400'}`}>
                Draft order: {data.inputs.draft_order_source === 'draft board' ? 'from the draft board' : 'default (reverse standings)'}
                {data.inputs.pick_trades.length > 0 && `, ${data.inputs.pick_trades.length} traded pick${data.inputs.pick_trades.length > 1 ? 's' : ''}`}
              </span>
              <span className="px-2 py-0.5 rounded border border-white/10 text-gray-500" title="What our pick is expected to draft, from simulated drafts">
                Our R1 pick ≈ {fmt(data.curves.ours.by_round['1'])}, R10 ≈ {fmt(data.curves.ours.by_round['10'])}, R20 ≈ {fmt(data.curves.ours.by_round['20'])}
              </span>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-5 gap-4 mb-4">
              {/* Our keepers */}
              <section className="xl:col-span-3 bg-[#161b22] border border-white/[0.06] rounded-lg p-4">
                <div className="flex items-baseline justify-between mb-2">
                  <h2 className="text-sm font-semibold text-white">Our best keepers</h2>
                  {myTeam && (
                    <span className="text-xs text-gray-500">
                      Total <span className={`font-mono ${signColor(myTeam.keepers_total)}`}>{fmtSigned(myTeam.keepers_total)}</span>
                    </span>
                  )}
                </div>
                {myTeam ? (
                  <>
                    <TeamNotes team={myTeam} />
                    <div className="mt-2"><KeeperTable keepers={myTeam.keepers} /></div>
                    <h3 className="text-[11px] text-gray-500 uppercase tracking-wider mt-5 mb-1">Every option</h3>
                    <CandidateTable candidates={myTeam.candidates} />
                    <Unresolved team={myTeam} />
                  </>
                ) : (
                  <div className="text-xs text-gray-500">Our team isn&apos;t in the league data.</div>
                )}
              </section>

              {/* Trade targets */}
              <section className="xl:col-span-2 bg-[#161b22] border border-white/[0.06] rounded-lg p-4">
                <h2 className="text-sm font-semibold text-white mb-1">Trade targets</h2>
                <p className="text-[11px] text-gray-500 mb-2">
                  Rivals&apos; players who would improve our keeper set. <em>Gain</em> is what our position gains with
                  the player; <em>their loss</em> is what their position drops without them. A player their team
                  won&apos;t keep costs them nothing.
                </p>
                {targets.length === 0 ? (
                  <div className="text-xs text-gray-500">No rival player would beat our current keepers.</div>
                ) : (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-[10px] text-gray-500 uppercase tracking-wider">
                        <th className="text-left font-medium py-1">Player</th>
                        <th className="text-left font-medium">Team</th>
                        <th className="text-right font-medium">Cost</th>
                        <th className="text-right font-medium">Gain</th>
                        <th className="text-right font-medium">Their loss</th>
                      </tr>
                    </thead>
                    <tbody>
                      {targets.map((t) => (
                        <tr
                          key={t.mlb_id}
                          className="border-t border-white/[0.04] hover:bg-white/[0.02] cursor-pointer"
                          onClick={() => { resetTrade(t.team_id); setGetPlayers(new Set([t.mlb_id])) }}
                          title="Open in the trade calculator"
                        >
                          <td className="py-1">
                            <span className="text-white">{t.name}</span>
                            <span className="text-gray-600 text-[10px] ml-1">{t.position ?? ''}</span>
                            {!t.kept && <span className="ml-1.5 px-1 rounded text-[9px] text-sky-300 bg-sky-500/10">extra</span>}
                          </td>
                          <td className="text-gray-500 truncate max-w-[8rem]">{t.team_name}</td>
                          <td className="text-right"><CostCell cost={t.cost} nominal={t.nominal_cost} /></td>
                          <td className="text-right font-mono text-emerald-400">{fmtSigned(t.value_to_us)}</td>
                          <td className={`text-right font-mono ${signColor(t.cost_to_team)}`}>{fmtSigned(t.cost_to_team)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </div>

            {/* Trade calculator */}
            <section className="bg-[#161b22] border border-white/[0.06] rounded-lg p-4 mb-4">
              <div className="flex flex-wrap items-center gap-3 mb-3">
                <h2 className="text-sm font-semibold text-white">Trade calculator</h2>
                <select
                  value={partner ?? ''}
                  onChange={(e) => resetTrade(e.target.value ? Number(e.target.value) : null)}
                  className="bg-[#0d1117] border border-white/10 rounded px-2 py-1 text-xs text-white"
                >
                  <option value="">Choose a partner...</option>
                  {rivals.map((t) => <option key={t.team_id} value={t.team_id}>{t.name}</option>)}
                </select>
                <span className="text-[11px] text-gray-500">
                  Players keep their keeper status when traded; picks follow the 25-pick cap.
                </span>
              </div>
              {myTeam && partnerTeam && (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <div className="text-[10px] text-red-400/70 uppercase tracking-wider mb-1">We send</div>
                      <PlayerChecklist candidates={myTeam.candidates} selected={givePlayers}
                        onToggle={(id) => { setGivePlayers((s) => toggle(s, id)); setTradeResult(null) }} />
                      <div className="text-[10px] text-gray-500 mt-2 mb-1">Our picks</div>
                      <PickChips picks={myTeam.picks} selected={givePicks} teamNames={teamNames}
                        onToggle={(k) => { setGivePicks((s) => toggle(s, k)); setTradeResult(null) }} />
                    </div>
                    <div>
                      <div className="text-[10px] text-emerald-400/70 uppercase tracking-wider mb-1">We get from {partnerTeam.name}</div>
                      <PlayerChecklist candidates={partnerTeam.candidates} selected={getPlayers}
                        onToggle={(id) => { setGetPlayers((s) => toggle(s, id)); setTradeResult(null) }} />
                      <div className="text-[10px] text-gray-500 mt-2 mb-1">Their picks</div>
                      <PickChips picks={partnerTeam.picks} selected={getPicks} teamNames={teamNames}
                        onToggle={(k) => { setGetPicks((s) => toggle(s, k)); setTradeResult(null) }} />
                    </div>
                  </div>
                  <div className="mt-3 flex items-center gap-3">
                    <button
                      onClick={evaluateTrade}
                      disabled={tradeLoading || tradeIsEmpty}
                      className="px-4 py-1.5 bg-blue-600 text-white text-sm font-medium rounded hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {tradeLoading ? 'Evaluating...' : 'Evaluate trade'}
                    </button>
                    {tradeError && <span className="text-xs text-red-400">{tradeError}</span>}
                  </div>
                  {tradeResult && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
                      <div className="border border-white/[0.06] rounded p-3">
                        <div className="flex items-baseline justify-between mb-2">
                          <span className="text-xs text-gray-400">Us after the trade</span>
                          <span className={`font-mono text-sm font-semibold ${signColor(tradeResult.delta_a)}`}>{fmtSigned(tradeResult.delta_a)}</span>
                        </div>
                        <KeeperTable keepers={tradeResult.keepers_a} />
                      </div>
                      <div className="border border-white/[0.06] rounded p-3">
                        <div className="flex items-baseline justify-between mb-2">
                          <span className="text-xs text-gray-400">{partnerTeam.name} after the trade</span>
                          <span className={`font-mono text-sm font-semibold ${signColor(tradeResult.delta_b)}`}>{fmtSigned(tradeResult.delta_b)}</span>
                        </div>
                        <KeeperTable keepers={tradeResult.keepers_b} teamName={partnerTeam.name} />
                      </div>
                      <div className="md:col-span-2 text-[11px] text-gray-500">
                        {tradeResult.delta_a > 0 && tradeResult.delta_b >= 0
                          ? 'Both sides gain: a trade worth proposing.'
                          : tradeResult.delta_a > 0
                            ? 'We gain, they lose: expect to add something before they say yes.'
                            : 'We lose value on this one.'}
                        {' '}Deltas are in SGP of keeper plus draft value, each side valued on its own pick curve.
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>

            {/* League keepers */}
            <section>
              <h2 className="text-sm font-semibold text-white mb-1">Predicted league keepers</h2>
              <p className="text-[11px] text-gray-500 mb-2">
                Each team keeps the set worth the most against what its own picks would draft. Rivals&apos; picks are
                valued at the league&apos;s average for the round; ours at what our board would take, which is higher,
                so our keepers&apos; surplus reads smaller than theirs for the same player.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                {rivals.map((team) => (
                  <div key={team.team_id} className="bg-[#161b22] border border-white/[0.06] rounded-lg p-3">
                    <div className="flex items-baseline justify-between mb-1">
                      <span className="text-sm text-white">{team.name}</span>
                      <span className={`text-xs font-mono ${signColor(team.keepers_total)}`}>{fmtSigned(team.keepers_total)}</span>
                    </div>
                    <TeamNotes team={team} />
                    <div className="mt-2"><KeeperTable keepers={team.keepers} teamName={team.name} /></div>
                    <Unresolved team={team} />
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    </main>
  )
}
