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
  /** Trades with rivals that leave both sides' keeper positions better. */
  mutual_trades?: MutualTrade[]
  inputs: LabInputs
}

export interface MutualTrade {
  /** The rival. */
  team: number
  get_players: { mlb_id: number; name: string }[]
  give_players: { mlb_id: number; name: string }[]
  /** [original_team, round] */
  give_picks: [number, number][]
  gain_us: number
  gain_them: number
}
