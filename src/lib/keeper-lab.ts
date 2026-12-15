// Types for the keeper lab: POST /api/keepers/lab (Next) → POST /api/keepers/lab (backend).
import type { RoundPickTrade } from './draft-order'

export interface LabPlayer { name: string; player_type: string | null }
export interface LabTeamInput {
  team_id: number
  name: string
  /** The manager's name (or names), from ESPN's league members. */
  manager?: string | null
  players: LabPlayer[]
}

/** What the lab was computed from, returned so the page can re-run it (e.g.
 * with a trade to evaluate) without fetching ESPN again. */
export interface LabInputs {
  teams: LabTeamInput[]
  draft_order: number[]
  pick_trades: RoundPickTrade[]
  roster_season: number
  /** The rosters are as the regular season ended, so playoff pickups and drops don't count. */
  regular_season_end?: boolean
  /** The day they're as of (ISO), when ESPN gave its date. */
  roster_as_of?: string | null
  draft_order_source: 'draft board' | 'default'
}

export interface LabKeeper {
  mlb_id: number
  name: string
  cost: number
  nominal_cost: number
  pick_number: number
  value: number
  surplus: number
  future: number
  total: number
}

export interface LabCandidate {
  mlb_id: number
  name: string
  position: string | null
  value: number
  season: number
  seasons_left: number
  reason: string
  nominal_cost: number | null
  cost: number | null
  surplus: number | null
  future: number | null
  total: number | null
  kept: boolean
  value_to_us: number | null
  cost_to_team: number | null
}

export interface LabPick {
  original_team: number
  round: number
  pick_number: number
  used_by_keeper: boolean
}

export interface LabTeam {
  team_id: number
  name: string
  last_round: number | null
  lost_picks: number[]
  supplemental_picks: number
  position_value: number
  picks: LabPick[]
  keepers: LabKeeper[]
  keepers_total: number
  candidates: LabCandidate[]
  unmatched: string[]
  ineligible: { name: string; reason: string }[]
}

export interface LabTradeProposal {
  team_a: number
  team_b: number
  a_players: number[]
  b_players: number[]
  a_picks: [number, number][]   // [original_team, round]
  b_picks: [number, number][]
}

export interface LabTradeResult extends LabTradeProposal {
  delta_a: number
  delta_b: number
  keepers_a: LabKeeper[]
  keepers_b: LabKeeper[]
}

export interface LabCurve { a: number; b: number; by_round: Record<string, number> }

export interface LabResponse {
  season: number
  board_source: string | null
  interim_board: boolean
  my_team: number
  future_weight: number
  curves: { ours: LabCurve; league: LabCurve }
  teams: LabTeam[]
  trades: LabTradeResult[]
  inputs: LabInputs
}

/** A rival's player worth trading for, with what it means for both sides. */
export interface TradeTarget extends LabCandidate {
  team_id: number
  team_name: string
  /** Our gain if we held the player, less what the team loses (≥ our gain
   * when the team would lose the player at the deadline anyway). */
  net: number
}

export function tradeTargets(data: LabResponse): TradeTarget[] {
  const targets: TradeTarget[] = []
  for (const team of data.teams) {
    if (team.team_id === data.my_team) continue
    for (const c of team.candidates) {
      if (c.value_to_us === null || c.value_to_us <= 0) continue
      targets.push({
        ...c,
        team_id: team.team_id,
        team_name: team.name,
        net: c.value_to_us + (c.cost_to_team ?? 0),
      })
    }
  }
  return targets.sort((a, b) => b.net - a.net)
}
