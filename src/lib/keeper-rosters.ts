import { ESPNApi, type ESPNDraftPick, type ESPNRosterEntry } from '@/lib/espn-api'
import { CURRENT_SEASON, PREVIOUS_SEASON } from '@/lib/season'
import { dateOfDay, regularSeasonEnd } from '@/lib/regular-season'

export type EspnSettings = { swid: string; espn_s2: string }

const filled = (rosters: Record<number, ESPNRosterEntry[]>) =>
  Object.values(rosters).some((r) => r.some((e) => e.player?.fullName))

/**
 * Keepers come only from the rosters as last season's regular season ended:
 * pickups and drops during the playoffs don't count. So read last season's
 * rosters as of its last regular-season day, with that day's date if ESPN's
 * MLB schedule gives it.
 */
async function fetchRegularSeasonEnd(externalId: string, settings: EspnSettings) {
  const season = String(PREVIOUS_SEASON)
  const end = regularSeasonEnd(await ESPNApi.getSchedule(externalId, season, settings))
  if (!end?.over) return null
  const rosters = await ESPNApi.getRosters(externalId, season, settings, end.scoringPeriod)
  if (!filled(rosters)) return null
  const [teams, days] = await Promise.all([
    ESPNApi.getTeams(externalId, season, settings),
    // The date is only shown, so the rosters don't wait on it.
    ESPNApi.getSeasonDays(season, settings).catch(() => null),
  ])
  const asOf = days ? dateOfDay(days, end.scoringPeriod) : null
  return { season: PREVIOUS_SEASON, rosters, teams, regular_season_end: true, roster_as_of: asOf?.toISOString() ?? null }
}

/**
 * The rosters as last season's regular season ended. If ESPN's schedule can't
 * say when that was, the renewed league's rosters, else last season's final ones.
 */
export async function fetchEndOfSeasonRosters(externalId: string, settings: EspnSettings) {
  try {
    const atEnd = await fetchRegularSeasonEnd(externalId, settings)
    if (atEnd) return atEnd
  } catch {
    // Fall back to the rosters as they stand.
  }
  for (const season of [CURRENT_SEASON, PREVIOUS_SEASON]) {
    try {
      const rosters = await ESPNApi.getRosters(externalId, String(season), settings)
      if (filled(rosters)) {
        const teams = await ESPNApi.getTeams(externalId, String(season), settings)
        return { season, rosters, teams, regular_season_end: false, roster_as_of: null }
      }
    } catch {
      // Not renewed yet, or unreachable: try the previous season.
    }
  }
  return null
}


/** A keeper-eligible player as the Keeper Analysis roster editor holds it. */
export interface KeeperRosterEntry {
  name: string
  /** Last season's draft round (a keeper's round cost); null for a pickup. */
  draftRound: number | null
  /** Which season of keeping this would be: 1 unless kept last season too. */
  keeperSeason: number
}

/**
 * Turn end-of-regular-season roster entries into keeper roster rows. Draft
 * round comes from that season's draft; a player kept that season keeps
 * counting up from the season of keeping it was.
 */
export function toKeeperRoster(
  entries: ESPNRosterEntry[],
  picks: ESPNDraftPick[],
  seasonsKeptLastYear: (name: string) => number | null,
): KeeperRosterEntry[] {
  const pickByPlayer = new Map(picks.map((p) => [p.playerId, p]))
  return entries
    .filter((e) => e.player?.fullName)
    .map((e) => {
      const name = e.player!.fullName
      const pick = pickByPlayer.get(e.playerId)
      const keptSeasons = pick?.keeper ? (seasonsKeptLastYear(name) ?? 1) : 0
      return { name, draftRound: pick?.roundId ?? null, keeperSeason: keptSeasons + 1 }
    })
    .sort((a, b) => (a.draftRound ?? 99) - (b.draftRound ?? 99) || a.name.localeCompare(b.name))
}
