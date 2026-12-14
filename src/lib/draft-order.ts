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

// ── Pick trades by season (the league's trade sheet) ──
// Picks in the coming draft that changed hands before it, as (original
// owner, round) → new owner, in the order traded; a pick traded twice is
// listed twice and the later trade wins. The keeper lab applies these, then
// any recorded on the draft board.
export const DEFAULT_PICK_TRADES: Record<number, RoundPickTrade[]> = {
  // The league's "2026 Trades" sheet. A pick named without an owner is the
  // giving manager's own. Team IDs: 2 Berry, 3 Riker, 6 Wayne, 7 Rotatori,
  // 8 Gibbons, 9 Mercado, 10 Lewis.
  2027: [
    { original_team: 6, round: 3, to_team: 9 },     // Wheeler to Wayne
    { original_team: 8, round: 3, to_team: 10 },    // Skenes to Gibbons
    { original_team: 8, round: 13, to_team: 10 },
    { original_team: 8, round: 12, to_team: 9 },    // Lindor to Gibbons
    { original_team: 10, round: 24, to_team: 3 },   // Ben Rice and Lewis' R24, R25 to Riker
    { original_team: 10, round: 25, to_team: 3 },
    { original_team: 3, round: 4, to_team: 10 },
    { original_team: 3, round: 17, to_team: 10 },
    { original_team: 2, round: 9, to_team: 7 },     // Gunnar Henderson to Berry
    { original_team: 7, round: 25, to_team: 8 },    // CJ Abrams and Rotatori's R25 to Gibbons
    { original_team: 8, round: 4, to_team: 7 },
    { original_team: 2, round: 7, to_team: 7 },     // Julio Rodríguez to Berry
    { original_team: 10, round: 15, to_team: 2 },   // Kyle Tucker and Lewis' R15 to Berry
    { original_team: 2, round: 2, to_team: 10 },
    { original_team: 2, round: 20, to_team: 10 },
    { original_team: 8, round: 14, to_team: 10 },   // Mike Trout to Gibbons
  ],
}

/** The season's pick trades for the keeper rules: the recorded ones, then
 * any from the draft board, so a later trade of the same pick wins. */
export function seasonPickTrades(season: number, boardTrades: RoundPickTrade[] = []): RoundPickTrade[] {
  return [...(DEFAULT_PICK_TRADES[season] ?? []), ...boardTrades]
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
