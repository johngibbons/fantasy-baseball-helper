/**
 * Player headshots, from ESPN by ESPN player id.
 *
 * The app's player data is keyed by MLB id, but MLB's image service serves its
 * generic home-plate image for every player (it can't be told apart from a
 * photo), so photos come from ESPN instead. ESPN's public player list gives
 * each player's ESPN id, name, team and position; players are matched to it by
 * name, then team, then pitcher or hitter.
 */

/** A player's side of the ball. */
export type Side = 'P' | 'H'

/** One ESPN player: [espnId, team, side, percent owned]. */
export type IndexEntry = [number, string, Side, number]

/** Players by name key. Most names have one entry; shared names list each player. */
export type HeadshotIndex = Record<string, IndexEntry[]>

/** Lower case, no accents, punctuation or suffixes: "Ronald Acuña Jr." → "ronald acuna". */
export function nameKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.'’]/g, '')
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// ESPN's team ids, from its proTeams list.
const ESPN_TEAMS: Record<number, string> = {
  1: 'BAL', 2: 'BOS', 3: 'LAA', 4: 'CWS', 5: 'CLE', 6: 'DET', 7: 'KC', 8: 'MIL', 9: 'MIN', 10: 'NYY',
  11: 'ATH', 12: 'SEA', 13: 'TEX', 14: 'TOR', 15: 'ATL', 16: 'CHC', 17: 'CIN', 18: 'HOU', 19: 'LAD', 20: 'WSH',
  21: 'NYM', 22: 'PHI', 23: 'PIT', 24: 'STL', 25: 'SD', 26: 'SF', 27: 'COL', 28: 'MIA', 29: 'ARI', 30: 'TB',
}

// Other spellings of the same clubs.
const TEAM_ALIASES: Record<string, string> = {
  OAK: 'ATH', CHW: 'CWS', WAS: 'WSH', WSN: 'WSH', AZ: 'ARI', KCR: 'KC', SDP: 'SD', SFG: 'SF', TBR: 'TB', TBA: 'TB',
  NYA: 'NYY', NYN: 'NYM', CHA: 'CWS', CHN: 'CHC', LAN: 'LAD', ANA: 'LAA', SLN: 'STL', SFN: 'SF', SDN: 'SD', KCA: 'KC',
}

/** A club's abbreviation in one spelling, or '' when unknown. */
export function teamKey(team: string | null | undefined): string {
  const t = (team ?? '').trim().toUpperCase()
  return TEAM_ALIASES[t] ?? t
}

export function espnTeam(proTeamId: number | undefined): string {
  return (proTeamId && ESPN_TEAMS[proTeamId]) || ''
}

/** ESPN position ids 1 (SP) and 11 (RP) pitch. */
export const espnSide = (defaultPositionId: number | undefined): Side =>
  defaultPositionId === 1 || defaultPositionId === 11 ? 'P' : 'H'

/** Pitcher or hitter from a position label like "SP", "RP", "P" or "SS", if it says. */
export function sideOf(position: string | null | undefined): Side | null {
  const first = position?.trim().split(/[\s,/]+/)[0]
  if (!first) return null
  return /^(S|R)?P$/i.test(first) ? 'P' : 'H'
}

export interface PlayerLookup {
  name: string
  team?: string | null
  /** A position label or a side, to tell apart players who share a name. */
  position?: string | null
}

/**
 * The ESPN id of the player who best matches: the only one with the name, or
 * among players sharing it, the one on the same team, then the same side of
 * the ball, then the most owned.
 */
export function resolveEspnId(index: HeadshotIndex, { name, team, position }: PlayerLookup): number | null {
  const entries = index[nameKey(name)]
  if (!entries?.length) return null
  if (entries.length === 1) return entries[0][0]
  const t = teamKey(team)
  const side = position === 'P' || position === 'H' ? position : sideOf(position)
  const score = ([, eTeam, eSide, owned]: IndexEntry) =>
    (t && eTeam === t ? 4 : 0) + (side && eSide === side ? 2 : 0) + owned / 1000
  return entries.reduce((best, e) => (score(e) > score(best) ? e : best))[0]
}

/** ESPN's headshot, square, at twice the shown size for sharp screens. */
export function headshotUrl(espnId: number, px: number): string {
  const w = px * 2
  return `https://a.espncdn.com/combiner/i?img=/i/headshots/mlb/players/full/${espnId}.png&w=${w}&h=${w}&scale=crop`
}

/** Up to two initials, for a player with no photo. */
export function initials(name: string): string {
  const words = name.replace(/\b(jr|sr|ii|iii|iv)\.?$/i, '').trim().split(/\s+/).filter(Boolean)
  const letters = words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] ?? '?').slice(0, 2)
  return letters.toUpperCase()
}

interface EspnPlayer {
  id: number
  fullName?: string
  proTeamId?: number
  defaultPositionId?: number
  ownership?: { percentOwned?: number }
}

/** Build the index from ESPN's player list. */
export function buildIndex(players: EspnPlayer[]): HeadshotIndex {
  const index: HeadshotIndex = {}
  for (const p of players) {
    if (!p.fullName || !p.id) continue
    const key = nameKey(p.fullName)
    const owned = Math.round((p.ownership?.percentOwned ?? 0) * 10) / 10
    ;(index[key] ??= []).push([p.id, espnTeam(p.proTeamId), espnSide(p.defaultPositionId), owned])
  }
  return index
}
