'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  type LabCandidate,
  type LabKeeper,
  type LabPick,
  type LabResponse,
  type LabTeam,
  type LabTradeProposal,
  type LabTradeResult,
  type MutualTrade,
} from '@/lib/keeper-lab'
import { PlayerPhoto } from '@/components/PlayerPhoto'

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
  if (v === null || v === undefined || Math.abs(v) < 0.05) return 'text-fg-muted'
  return v > 0 ? 'text-positive' : 'text-negative'
}

const pickKey = (p: { original_team: number; round: number }) => `${p.original_team}-${p.round}`

/** Team names and their managers, by ESPN team id. */
type TeamInfo = Map<number, { name: string; manager: string | null }>

/** One side of a suggested trade: its players with photos, then any picks. */
function DealSide({ label, players, picks = [], teamNames, me }: {
  label: string
  players: MutualTrade['get_players']
  picks?: MutualTrade['give_picks']
  teamNames?: Map<number, string>
  me?: number
}) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="w-16 shrink-0 text-fg-subtle">{label}</span>
      {players.map((p) => (
        <span key={p.mlb_id} className="flex items-center gap-2 text-white">
          <PlayerPhoto player={{ name: p.name }} size="sm" />
          {p.name}
        </span>
      ))}
      {picks.map(([orig, round]) => (
        <span key={`${orig}-${round}`} className="text-white">
          Round {round} pick
          {orig !== me && <span className="text-fg-muted"> (via {teamNames?.get(orig) ?? `Team ${orig}`})</span>}
        </span>
      ))}
    </div>
  )
}

function TeamLabel({ id, info, fallback, className = '' }: { id: number; info: TeamInfo; fallback?: string; className?: string }) {
  const team = info.get(id)
  return (
    <span className={`min-w-0 ${className}`}>
      <span className="block truncate text-white">{team?.name ?? fallback ?? `Team ${id}`}</span>
      {team?.manager && <span className="block truncate text-sm font-normal text-fg-muted">{team.manager}</span>}
    </span>
  )
}

const teamOption = (id: number, info: TeamInfo, fallback: string) => {
  const team = info.get(id)
  return `${team?.name ?? fallback}${team?.manager ? ` (${team.manager})` : ''}`
}

function SeasonBadge({ season }: { season: number }) {
  const color = season >= 3 ? 'text-amber-300 bg-amber-500/15' : season === 2 ? 'text-sky-300 bg-sky-500/15' : 'text-fg-muted bg-hover'
  return <span className={`px-2 py-1 rounded-sm text-xs font-mono whitespace-nowrap ${color}`}>yr {season}/3</span>
}

function CostCell({ cost, nominal }: { cost: number | null; nominal: number | null }) {
  if (cost === null) return <span className="text-fg-subtle">—</span>
  const moved = nominal !== null && cost !== nominal
  return (
    <span className="font-mono whitespace-nowrap">
      R{cost}
      {moved && <span className="text-xs text-amber-300 ml-1" title={`Nominal round ${nominal} is used or traded away`}>(was R{nominal})</span>}
    </span>
  )
}

/** One labeled number in a phone row: "Value 4.2". */
function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span className="whitespace-nowrap">
      <span className="text-fg-subtle">{label}</span> {children}
    </span>
  )
}

const TH = 'px-2 py-2 font-medium first:pl-0 last:pr-0'
const TD = 'px-2 py-2 first:pl-0 last:pr-0'
/** Header and cells: text on the left, numbers on the right. */
const THL = `${TH} text-left`
const THR = `${TH} text-right`
const TDL = `${TD} text-left`
const TDR = `${TD} text-right font-mono`

function KeeperTable({ keepers, teamName }: { keepers: LabKeeper[]; teamName?: string }) {
  if (keepers.length === 0) {
    return <div className="text-sm text-fg-muted">{teamName ? `${teamName} keeps nobody.` : 'Nobody is worth keeping.'}</div>
  }
  return (
    <>
      {/* Phones: one row per keeper, numbers wrapped under the name. */}
      <ul className="sm:hidden divide-y divide-line">
        {keepers.map((k) => (
          <li key={k.mlb_id} className="py-3">
            <div className="flex items-center justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2">
                <PlayerPhoto player={{ name: k.name }} size="sm" />
                <span className="text-base text-white">{k.name}</span>
              </span>
              <span className={`font-mono font-semibold ${signColor(k.total)}`}>{fmtSigned(k.total)}</span>
            </div>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-fg-muted">
              <Stat label="Cost"><CostCell cost={k.cost} nominal={k.nominal_cost} /></Stat>
              <Stat label="Pick"><span className="font-mono">#{k.pick_number}</span></Stat>
              <Stat label="Value"><span className="font-mono">{fmt(k.value)}</span></Stat>
              <Stat label="Surplus"><span className={`font-mono ${signColor(k.surplus)}`}>{fmtSigned(k.surplus)}</span></Stat>
              <Stat label="Future"><span className="font-mono">{fmtSigned(k.future)}</span></Stat>
            </div>
          </li>
        ))}
      </ul>
      <div className="hidden sm:block overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-fg-muted uppercase tracking-wider">
              <th className={THL}>Player</th>
              <th className={THR}>Cost</th>
              <th className={THR}>Pick</th>
              <th className={THR}>Value</th>
              <th className={THR}>Surplus</th>
              <th className={THR}>Future</th>
              <th className={THR}>Total</th>
            </tr>
          </thead>
          <tbody>
            {keepers.map((k) => (
              <tr key={k.mlb_id} className="border-t border-line">
                <td className={`${TDL} text-white`}>
                  <span className="flex max-w-[11rem] items-center gap-2" title={k.name}>
                    <PlayerPhoto player={{ name: k.name }} size="xs" />
                    <span className="truncate">{k.name}</span>
                  </span>
                </td>
                <td className={TDR}><CostCell cost={k.cost} nominal={k.nominal_cost} /></td>
                <td className={`${TDR} text-fg-muted`}>#{k.pick_number}</td>
                <td className={TDR}>{fmt(k.value)}</td>
                <td className={`${TDR} ${signColor(k.surplus)}`}>{fmtSigned(k.surplus)}</td>
                <td className={`${TDR} text-fg-muted`}>{fmtSigned(k.future)}</td>
                <td className={`${TDR} font-semibold ${signColor(k.total)}`}>{fmtSigned(k.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

const COLLAPSED_ROWS = 10

function CandidateTable({ candidates }: { candidates: LabCandidate[] }) {
  const [showAll, setShowAll] = useState(false)
  const rows = showAll ? candidates : candidates.slice(0, COLLAPSED_ROWS)
  return (
    <>
      <ul className="sm:hidden divide-y divide-line">
        {rows.map((c) => (
          <li key={c.mlb_id} className={`py-3 ${c.kept ? 'bg-emerald-500/[0.06] -mx-4 px-4' : ''}`}>
            <div className="flex items-center justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2">
                <PlayerPhoto player={{ name: c.name, position: c.position }} size="sm" />
                <span className="min-w-0">
                  <span className={`text-base ${c.kept ? 'text-emerald-300' : 'text-white'}`}>{c.name}</span>
                  <span className="ml-2 text-sm text-fg-muted">{c.position ?? ''}</span>
                  {c.kept && <span className="ml-2 text-xs font-semibold text-emerald-300">KEEP</span>}
                </span>
              </span>
              <span className={`font-mono font-semibold ${signColor(c.total)}`}>{fmtSigned(c.total)}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-fg-muted">
              <SeasonBadge season={c.season} />
              <Stat label="Cost"><CostCell cost={c.cost} nominal={c.nominal_cost} /></Stat>
              <Stat label="Value"><span className="font-mono">{fmt(c.value)}</span></Stat>
              <Stat label="Surplus"><span className={`font-mono ${signColor(c.surplus)}`}>{fmtSigned(c.surplus)}</span></Stat>
              <Stat label="Future"><span className="font-mono">{fmtSigned(c.future)}</span></Stat>
            </div>
            {c.reason && <div className="mt-1 text-xs text-fg-subtle">{c.reason}</div>}
          </li>
        ))}
      </ul>
      <table className="hidden sm:table w-full text-sm">
        <thead>
          <tr className="text-xs text-fg-muted uppercase tracking-wider">
            <th className={THL}>Player</th>
            <th className={THL}>Pos</th>
            <th className={THL}>Status</th>
            <th className={THR}>Cost</th>
            <th className={THR}>Value</th>
            <th className={THR}>Surplus</th>
            <th className={THR}>Future</th>
            <th className={THR}>Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.mlb_id} className={`border-t border-line ${c.kept ? 'bg-emerald-500/[0.06]' : ''}`}>
              <td className={TDL}>
                <PlayerPhoto player={{ name: c.name, position: c.position }} size="xs" className="mr-2 align-middle" />
                <span className={c.kept ? 'text-emerald-300' : 'text-white'}>{c.name}</span>
                {c.kept && <span className="ml-2 text-xs font-semibold text-emerald-300">KEEP</span>}
              </td>
              <td className={`${TDL} text-fg-muted`}>{c.position ?? ''}</td>
              <td className={TDL} title={c.reason}><SeasonBadge season={c.season} /></td>
              <td className={TDR}><CostCell cost={c.cost} nominal={c.nominal_cost} /></td>
              <td className={TDR}>{fmt(c.value)}</td>
              <td className={`${TDR} ${signColor(c.surplus)}`}>{fmtSigned(c.surplus)}</td>
              <td className={`${TDR} text-fg-muted`}>{fmtSigned(c.future)}</td>
              <td className={`${TDR} font-semibold ${signColor(c.total)}`}>{fmtSigned(c.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {candidates.length > COLLAPSED_ROWS && (
        <button onClick={() => setShowAll(!showAll)} className="mt-2 min-h-10 text-sm text-sky-300 hover:text-sky-200">
          {showAll ? 'Show fewer' : `Show all ${candidates.length}`}
        </button>
      )}
    </>
  )
}

function TeamNotes({ team }: { team: LabTeam }) {
  const notes: string[] = []
  if (team.lost_picks.length) notes.push(`Over the 25-pick cap: loses round${team.lost_picks.length > 1 ? 's' : ''} ${team.lost_picks.join(', ')}`)
  if (team.supplemental_picks) notes.push(`${team.supplemental_picks} supplemental pick${team.supplemental_picks > 1 ? 's' : ''} after round 25`)
  if (team.last_round !== null) notes.push(`Last pick in round ${team.last_round} (undrafted keepers cost this)`)
  return notes.length ? (
    <ul className="space-y-1 text-sm text-fg-muted">
      {notes.map((n) => <li key={n}>{n}</li>)}
    </ul>
  ) : null
}

function Unresolved({ team }: { team: LabTeam }) {
  if (!team.ineligible.length && !team.unmatched.length) return null
  return (
    <div className="mt-3 space-y-2 text-sm text-fg-muted">
      {team.ineligible.length > 0 && (
        <div>
          <span className="text-fg-muted">Not keepable: </span>
          {team.ineligible.map((p) => `${p.name} (${p.reason})`).join(', ')}
        </div>
      )}
      {team.unmatched.length > 0 && (
        <div>
          <span className="text-fg-muted">Not on the board: </span>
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
    <div className="flex flex-wrap gap-2">
      {picks.map((p) => {
        const key = pickKey(p)
        const on = selected.has(key)
        const via = teamNames.get(p.original_team)
        return (
          <button
            key={key}
            onClick={() => onToggle(key)}
            aria-pressed={on}
            title={`Pick #${p.pick_number}${via ? `, originally ${via}'s` : ''}${p.used_by_keeper ? ' (spent on a keeper)' : ''}`}
            className={`min-h-10 min-w-12 px-3 rounded-sm text-sm font-mono border ${
              on ? 'border-blue-400 bg-blue-500/25 text-white'
                : p.used_by_keeper ? 'border-dashed border-line-strong text-fg-subtle'
                  : 'border-line-strong text-fg hover:text-white'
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
  if (!candidates.length) return <div className="text-sm text-fg-muted">No keepable players.</div>
  return (
    <div className="max-h-80 overflow-y-auto rounded-sm border border-line divide-y divide-line">
      {candidates.map((c) => (
        <label key={c.mlb_id} className="flex min-h-11 items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-raised">
          <input type="checkbox" checked={selected.has(c.mlb_id)} onChange={() => onToggle(c.mlb_id)} className="size-4 shrink-0 accent-blue-500" />
          <PlayerPhoto player={{ name: c.name, position: c.position }} size="xs" />
          <span className="min-w-0 truncate">
            <span className={c.kept ? 'text-emerald-300' : 'text-white'}>{c.name}</span>
            <span className="ml-2 text-fg-muted">{c.position ?? ''}</span>
          </span>
          <span className="ml-auto shrink-0 font-mono text-fg-muted">
            {c.cost !== null ? `R${c.cost} ` : ''}<span className={signColor(c.total)}>{fmtSigned(c.total)}</span>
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
  // Trades that help both sides: searched for after the lab loads, as it takes a few seconds.
  const [deals, setDeals] = useState<MutualTrade[] | null>(null)
  const [dealsError, setDealsError] = useState<string | null>(null)
  const dealsRun = useRef(0)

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
          findMutual: false,
        }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error || `Error ${res.status}`)
      setData(body)
      findDeals(body.inputs, weight)
    } catch (err: any) {
      setError(err.message || 'Keeper lab failed')
    } finally {
      setLoading(false)
    }
  }

  const findDeals = async (inputs: LabResponse['inputs'], weight: number) => {
    const run = ++dealsRun.current
    setDeals(null)
    setDealsError(null)
    try {
      const res = await fetch('/api/keepers/lab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leagueId: selectedLeague, teamId: selectedTeam, futureWeight: weight, inputs }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error || `Error ${res.status}`)
      if (run === dealsRun.current) setDeals(body.mutual_trades ?? [])
    } catch (err: any) {
      if (run === dealsRun.current) setDealsError(err.message || 'Trade search failed')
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
  const teamInfo: TeamInfo = useMemo(() => {
    const managers = new Map((data?.inputs.teams ?? []).map((t) => [t.team_id, t.manager ?? null]))
    return new Map((data?.teams ?? []).map((t) => [t.team_id, { name: t.name, manager: managers.get(t.team_id) ?? null }]))
  }, [data])
  const calculatorRef = useRef<HTMLElement>(null)
  // Rivals' players their team can't fit in its keepers: they lose them anyway.
  const extras = useMemo(() => (data?.teams ?? [])
    .filter((t) => t.team_id !== data?.my_team)
    .flatMap((t) => t.candidates
      .filter((c) => !c.kept && (c.value_to_us ?? 0) > 0.05 && Math.abs(c.cost_to_team ?? 0) < 0.05)
      .map((c) => ({ ...c, team_id: t.team_id })))
    .sort((a, b) => (b.value_to_us ?? 0) - (a.value_to_us ?? 0))
    .slice(0, 10), [data])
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
          findMutual: false,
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

  const pill = 'px-3 py-1 rounded-full border text-xs'
  const primaryButton = 'min-h-10 px-4 bg-accent text-white text-sm font-medium rounded-sm hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed'
  const panel = 'bg-surface border border-line rounded-md p-4 sm:p-6'

  return (
    <main className="min-h-screen bg-canvas text-fg">
      <div className="max-w-[90rem] mx-auto px-4 sm:px-6 py-6">
        <div className="flex items-baseline gap-3 mb-2">
          <h1 className="page-title">Keeper Lab</h1>
          {data && <span className="text-sm text-fg-muted">{data.season} draft</span>}
        </div>
        <p className="text-sm leading-relaxed text-fg-muted mb-6 max-w-3xl">
          Which four keepers win the most draft value, what every rival is likely to keep, and which trades
          for players or picks move the needle. Values are SGP above replacement on the projected board;
          a keeper&apos;s surplus is its value less what its pick would draft, and future is the option to keep
          the player again next season.
        </p>

        {/* Settings */}
        <div className={`${panel} mb-6`}>
          {settingsLoaded && !editing ? (
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm sm:flex sm:flex-wrap sm:items-center sm:gap-x-3">
                <dt className="text-fg-muted">League</dt>
                <dd className="text-white sm:mr-3">{leagueName || selectedLeague}</dd>
                <dt className="text-fg-muted">Team</dt>
                <dd className="text-white sm:mr-3">{teamName || `#${selectedTeam}`}</dd>
                <dt className="text-fg-muted">ESPN</dt>
                <dd>
                  {hasCredentials
                    ? <span className="text-positive">Connected</span>
                    : <Link href="/settings" className="text-yellow-300 hover:underline">Not configured — set up in Settings</Link>}
                </dd>
              </dl>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex rounded-sm border border-line-strong p-1 text-sm" role="group" title="Count the value of keeping players again in later seasons">
                  <button
                    onClick={() => changeWeight(1)}
                    disabled={loading}
                    aria-pressed={futureWeight === 1}
                    className={`min-h-9 px-3 rounded-sm ${futureWeight === 1 ? 'bg-hover text-white' : 'text-fg-muted hover:text-fg'}`}
                  >
                    With future seasons
                  </button>
                  <button
                    onClick={() => changeWeight(0)}
                    disabled={loading}
                    aria-pressed={futureWeight === 0}
                    className={`min-h-9 px-3 rounded-sm ${futureWeight === 0 ? 'bg-hover text-white' : 'text-fg-muted hover:text-fg'}`}
                  >
                    This season only
                  </button>
                </div>
                <button
                  onClick={() => setEditing(true)}
                  className="min-h-10 px-3 text-sm text-fg-muted hover:text-white border border-line-strong rounded-sm hover:border-control"
                >
                  Edit
                </button>
                <button
                  onClick={() => runLab({ fresh: true })}
                  disabled={loading}
                  className={primaryButton}
                  title="Fetch rosters from ESPN again and re-run"
                >
                  {loading ? 'Running...' : 'Refresh'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm text-fg-muted mb-1">League</label>
                  <select
                    value={selectedLeague}
                    onChange={(e) => { setSelectedLeague(e.target.value); setSelectedTeam('') }}
                    className="w-full min-h-10 bg-canvas border border-line-strong rounded-sm px-2 text-base sm:text-sm text-white"
                  >
                    <option value="">Select league...</option>
                    {leagues.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.season})</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-sm text-fg-muted mb-1">My Team</label>
                  <select
                    value={selectedTeam}
                    onChange={(e) => setSelectedTeam(e.target.value)}
                    className="w-full min-h-10 bg-canvas border border-line-strong rounded-sm px-2 text-base sm:text-sm text-white"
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
                <div className="mt-3 text-sm text-yellow-300">
                  ESPN credentials not configured for this league.{' '}
                  <Link href="/settings" className="underline hover:text-yellow-200">Set them up in Settings.</Link>
                </div>
              )}
              <div className="mt-4 flex items-center gap-3">
                <button
                  onClick={saveAndRun}
                  disabled={loading || !selectedLeague || !selectedTeam || !hasCredentials}
                  className={primaryButton}
                >
                  {loading ? 'Running...' : 'Save & Run'}
                </button>
                {settingsLoaded && (
                  <button onClick={() => setEditing(false)} className="min-h-10 px-3 text-sm text-fg-muted hover:text-white">
                    Cancel
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/25 rounded-md p-4 mb-6 text-sm text-red-300">{error}</div>
        )}
        {loading && !data && (
          <div className="text-sm text-fg-muted mb-6">Loading rosters and valuing every team&apos;s keeper options...</div>
        )}

        {data && (
          <>
            {/* Inputs */}
            <div className="flex flex-wrap items-center gap-2 mb-6">
              <span className={`${pill} ${data.interim_board ? 'border-amber-500/40 text-amber-200 bg-amber-500/10' : 'border-line-strong text-fg-muted'}`}>
                Board: {data.board_source?.toUpperCase() ?? 'unknown'}
                {data.interim_board && ' (interim until ATC publishes)'}
              </span>
              <span
                className={`${pill} border-line-strong text-fg-muted`}
                title={data.inputs.regular_season_end ? 'Only players on a roster when the regular season ended can be kept: playoff pickups and drops don’t count.' : undefined}
              >
                {data.inputs.regular_season_end
                  ? <>Rosters: end of the {data.inputs.roster_season} regular season{data.inputs.roster_as_of && ` (${seasonDay(data.inputs.roster_as_of)})`}</>
                  : <>Rosters: {data.inputs.roster_season} ESPN</>}
              </span>
              <span className={`${pill} border-line-strong text-fg-muted`}>
                Draft order: {data.inputs.draft_order_source === 'draft board' ? 'from the draft board' : 'default (reverse standings)'}
                {data.inputs.pick_trades.length > 0 && `, ${data.inputs.pick_trades.length} traded pick${data.inputs.pick_trades.length > 1 ? 's' : ''}`}
              </span>
              <span className={`${pill} border-line-strong text-fg-muted`} title="What our pick is expected to draft, from simulated drafts">
                Our R1 pick ≈ {fmt(data.curves.ours.by_round['1'])}, R10 ≈ {fmt(data.curves.ours.by_round['10'])}, R20 ≈ {fmt(data.curves.ours.by_round['20'])}
              </span>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-5 gap-6 mb-6">
              {/* Our keepers */}
              <section className={`xl:col-span-3 ${panel}`}>
                <div className="flex items-baseline justify-between gap-3 mb-3">
                  <h2 className="section-title">Our best keepers</h2>
                  {myTeam && (
                    <span className="text-sm text-fg-muted">
                      Total <span className={`font-mono font-semibold ${signColor(myTeam.keepers_total)}`}>{fmtSigned(myTeam.keepers_total)}</span>
                    </span>
                  )}
                </div>
                {myTeam ? (
                  <>
                    <TeamNotes team={myTeam} />
                    <div className="mt-3"><KeeperTable keepers={myTeam.keepers} /></div>
                    <h3 className="eyebrow mt-6 mb-2">Every option</h3>
                    <CandidateTable candidates={myTeam.candidates} />
                    <Unresolved team={myTeam} />
                  </>
                ) : (
                  <div className="text-sm text-fg-muted">Our team isn&apos;t in the league data.</div>
                )}
              </section>

              {/* Trades that help both sides */}
              <section className={`xl:col-span-2 ${panel}`}>
                <h2 className="section-title mb-1">Trades that help both sides</h2>
                <p className="text-sm leading-relaxed text-fg-muted mb-3">
                  Swaps where our keeper position and theirs both improve: one of their players for one of ours, or
                  for our cheapest pick that still leaves them better off. Players are valued by each team&apos;s
                  category needs: a player is worth more to a team his categories would swing than to one already
                  strong in them. Best first by the smaller
                  of the two gains, since a trade is only as likely as it is good for the side that gains less. Tap one
                  to open it in the trade calculator.
                </p>
                {dealsError ? (
                  <div className="text-sm text-negative">{dealsError}</div>
                ) : deals === null ? (
                  <div className="text-sm text-fg-muted" role="status">Looking for trades that help both sides…</div>
                ) : deals.length === 0 ? (
                  <div className="text-sm text-fg-muted">No trade with a rival helps both sides right now.</div>
                ) : (
                  <ul className="divide-y divide-line">
                    {deals.map((d) => (
                      <li key={`${d.team}-${d.get_players.map((p) => p.mlb_id).join('-')}`}>
                        <button
                          className="w-full py-3 text-left hover:bg-raised -mx-2 px-2 rounded-sm"
                          onClick={() => {
                            resetTrade(d.team)
                            setGetPlayers(new Set(d.get_players.map((p) => p.mlb_id)))
                            setGivePlayers(new Set(d.give_players.map((p) => p.mlb_id)))
                            setGivePicks(new Set(d.give_picks.map(([orig, round]) => pickKey({ original_team: orig, round }))))
                            calculatorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                          }}
                          title="Open in the trade calculator"
                        >
                          <div className="flex items-baseline justify-between gap-3">
                            <TeamLabel id={d.team} info={teamInfo} fallback={teamNames.get(d.team)} className="text-sm" />
                            <span className="flex shrink-0 gap-3 text-sm text-fg-muted">
                              <Stat label="Us"><span className="font-mono font-semibold text-positive">{fmtSigned(d.gain_us)}</span></Stat>
                              <Stat label="Them"><span className="font-mono font-semibold text-positive">{fmtSigned(d.gain_them)}</span></Stat>
                            </span>
                          </div>
                          <DealSide label="We get" players={d.get_players} />
                          <DealSide label="We give" players={d.give_players} picks={d.give_picks} teamNames={teamNames} me={myTeam?.team_id} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {extras.length > 0 && (
                  <div className="mt-5">
                    <h3 className="text-sm font-semibold text-fg mb-1">Players their team can&apos;t keep</h3>
                    <p className="text-sm text-fg-muted mb-2">
                      Worth keeping, but their team has better keepers: they lose them to the draft anyway, so any fair
                      return is a win for them too.
                    </p>
                    <ul className="divide-y divide-line">
                      {extras.map((c) => (
                        <li key={c.mlb_id}>
                          <button
                            className="flex w-full items-center gap-3 py-2 text-left hover:bg-raised -mx-2 px-2 rounded-sm"
                            onClick={() => {
                              resetTrade(c.team_id)
                              setGetPlayers(new Set([c.mlb_id]))
                              calculatorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                            }}
                            title="Open in the trade calculator"
                          >
                            <PlayerPhoto player={{ name: c.name, position: c.position }} size="sm" />
                            <span className="min-w-0 flex-1">
                              <span className="text-white">{c.name}</span>
                              <span className="ml-2 text-sm text-fg-muted">{c.position ?? ''}</span>
                              <TeamLabel id={c.team_id} info={teamInfo} fallback={teamNames.get(c.team_id)} className="block text-sm" />
                            </span>
                            <span className="shrink-0 text-sm text-fg-muted">
                              <Stat label="Us"><span className="font-mono font-semibold text-positive">{fmtSigned(c.value_to_us)}</span></Stat>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            </div>

            {/* Trade calculator */}
            <section ref={calculatorRef} className={`${panel} mb-6 scroll-mt-4`}>
              <h2 className="section-title mb-1">Trade calculator</h2>
              <p className="text-sm text-fg-muted mb-3">
                Players keep their keeper status when traded; picks follow the 25-pick cap.
              </p>
              <label className="block text-sm text-fg-muted mb-1" htmlFor="trade-partner">Trade with</label>
              <select
                id="trade-partner"
                value={partner ?? ''}
                onChange={(e) => resetTrade(e.target.value ? Number(e.target.value) : null)}
                className="w-full sm:w-auto sm:min-w-80 min-h-10 bg-canvas border border-line-strong rounded-sm px-2 text-base sm:text-sm text-white mb-4"
              >
                <option value="">Choose a partner...</option>
                {rivals.map((t) => <option key={t.team_id} value={t.team_id}>{teamOption(t.team_id, teamInfo, t.name)}</option>)}
              </select>
              {myTeam && partnerTeam && (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div>
                      <div className="text-sm font-semibold text-red-300 uppercase tracking-wider mb-2">We send</div>
                      <PlayerChecklist candidates={myTeam.candidates} selected={givePlayers}
                        onToggle={(id) => { setGivePlayers((s) => toggle(s, id)); setTradeResult(null) }} />
                      <div className="text-sm text-fg-muted mt-3 mb-2">Our picks <span className="text-fg-subtle">(dashed: spent on a keeper)</span></div>
                      <PickChips picks={myTeam.picks} selected={givePicks} teamNames={teamNames}
                        onToggle={(k) => { setGivePicks((s) => toggle(s, k)); setTradeResult(null) }} />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-emerald-300 uppercase tracking-wider mb-2">We get from {partnerTeam.name}</div>
                      <PlayerChecklist candidates={partnerTeam.candidates} selected={getPlayers}
                        onToggle={(id) => { setGetPlayers((s) => toggle(s, id)); setTradeResult(null) }} />
                      <div className="text-sm text-fg-muted mt-3 mb-2">Their picks</div>
                      <PickChips picks={partnerTeam.picks} selected={getPicks} teamNames={teamNames}
                        onToggle={(k) => { setGetPicks((s) => toggle(s, k)); setTradeResult(null) }} />
                    </div>
                  </div>
                  <div className="mt-6 flex flex-wrap items-center gap-3">
                    <button onClick={evaluateTrade} disabled={tradeLoading || tradeIsEmpty} className={`${primaryButton} w-full sm:w-auto`}>
                      {tradeLoading ? 'Evaluating...' : 'Evaluate trade'}
                    </button>
                    {tradeError && <span className="text-sm text-red-300">{tradeError}</span>}
                  </div>
                  {tradeResult && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
                      <div className="border border-line rounded-md p-4">
                        <div className="flex items-baseline justify-between mb-2">
                          <span className="text-sm text-fg-muted">Us after the trade</span>
                          <span className={`font-mono text-base font-semibold ${signColor(tradeResult.delta_a)}`}>{fmtSigned(tradeResult.delta_a)}</span>
                        </div>
                        <KeeperTable keepers={tradeResult.keepers_a} />
                      </div>
                      <div className="border border-line rounded-md p-4">
                        <div className="flex items-baseline justify-between mb-2">
                          <span className="text-sm text-fg-muted">{partnerTeam.name} after the trade</span>
                          <span className={`font-mono text-base font-semibold ${signColor(tradeResult.delta_b)}`}>{fmtSigned(tradeResult.delta_b)}</span>
                        </div>
                        <KeeperTable keepers={tradeResult.keepers_b} teamName={partnerTeam.name} />
                      </div>
                      <div className="md:col-span-2 text-sm leading-relaxed text-fg-muted">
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
              <h2 className="section-title mb-1">Predicted league keepers</h2>
              <p className="text-sm leading-relaxed text-fg-muted mb-3 max-w-3xl">
                Each team keeps the set worth the most against what its own picks would draft. Rivals&apos; picks are
                valued at the league&apos;s average for the round; ours at what our board would take, which is higher,
                so our keepers&apos; surplus reads smaller than theirs for the same player.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-4">
                {rivals.map((team) => (
                  <div key={team.team_id} className={panel}>
                    <div className="flex items-start justify-between gap-3 mb-2">
                      <TeamLabel id={team.team_id} info={teamInfo} fallback={team.name} className="text-base font-semibold" />
                      <span className={`shrink-0 font-mono font-semibold ${signColor(team.keepers_total)}`}>{fmtSigned(team.keepers_total)}</span>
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
