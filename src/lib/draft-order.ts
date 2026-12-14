import { CURRENT_SEASON } from './season'
import { generateSnakeSchedule, type PickTrade } from './league-teams'

// ── Default draft order by season (ESPN team IDs, first pick first) ──
// The league drafts in reverse order of the previous season's final standings
// (final rank, playoffs included). A season without an entry starts in
// team-ID order as a placeholder; set the real order in the draft-order editor
// rather than inherit last season's.
export const DEFAULT_DRAFT_ORDERS: Record<number, number[]> = {
  2026: [2, 5, 9, 8, 3, 10, 4, 6, 1, 7],
  // From backend/data/fixtures/retro_2026/final_standings.json. Team 8 picks 8th.
  2027: [9, 10, 7, 5, 4, 3, 2, 8, 6, 1],
}

export function defaultDraftOrder(season: number = CURRENT_SEASON, numTeams = 10): number[] {
  return DEFAULT_DRAFT_ORDERS[season] ?? Array.from({ length: numTeams }, (_, i) => i + 1)
}

/** A pick trade as the keeper rules read it: the original owner's pick in a
 * round now belongs to `to_team`. */
export interface RoundPickTrade {
  original_team: number
  round: number
  to_team: number
}

/**
 * Convert the draft board's pick trades (by pick index in the base snake) to
 * round trades, in the order they were made. Supplemental picks (after the
 * base rounds) are not tradeable picks and are skipped.
 */
export function toRoundPickTrades(
  draftOrder: number[],
  trades: PickTrade[],
  numRounds = 25,
): RoundPickTrade[] {
  const base = generateSnakeSchedule(draftOrder, numRounds)
  const numTeams = draftOrder.length
  return trades
    .filter((t) => t.pickIndex >= 0 && t.pickIndex < base.length)
    .map((t) => ({
      original_team: base[t.pickIndex],
      round: Math.floor(t.pickIndex / numTeams) + 1,
      to_team: t.toTeamId,
    }))
}
