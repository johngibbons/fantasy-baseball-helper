const MLB_API_BASE = 'https://statsapi.mlb.com/api/v1'

const MLB_TEAM_ABBREVS: Record<number, string> = {
  108: 'LAA', 109: 'ARI', 110: 'BAL', 111: 'BOS', 112: 'CHC',
  113: 'CIN', 114: 'CLE', 115: 'COL', 116: 'DET', 117: 'HOU',
  118: 'KC', 119: 'LAD', 120: 'WSH', 121: 'NYM', 133: 'OAK',
  134: 'PIT', 135: 'SD', 136: 'SEA', 137: 'SF', 138: 'STL',
  139: 'TB', 140: 'TEX', 141: 'TOR', 142: 'MIN', 143: 'PHI',
  144: 'ATL', 145: 'CWS', 146: 'MIA', 147: 'NYY', 158: 'MIL',
}

export interface TeamGamesRemaining {
  [teamAbbrev: string]: number
}

export interface ProbablePitcherEntry {
  date: string
  mlbPlayerId: number
  fullName: string
  teamId: number
  opponentTeamId: number
}

export async function getTeamGamesInRange(
  startDate: string,
  endDate: string,
): Promise<{
  teamGames: TeamGamesRemaining
  datesWithGames: string[]
  scheduleByDate: Record<string, string[]>
}> {
  const url = `${MLB_API_BASE}/schedule?sportId=1&startDate=${startDate}&endDate=${endDate}`
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`MLB Schedule API error: ${response.status}`)
  }

  const data = await response.json()
  const teamGames: Record<string, number> = {}
  const scheduleByDate: Record<string, string[]> = {}

  for (const dateEntry of data.dates || []) {
    const date = dateEntry.date as string
    for (const game of dateEntry.games || []) {
      if (game.gameType !== 'R') continue
      // Count every regular-season game from startDate onward regardless of
      // status. ESPN's matchup actuals lag by ~a day, so projections need to
      // keep covering today's games until the local clock rolls past midnight
      // (callers pass today's local date as startDate, so the cutover is
      // automatic). Filtering live/final games here would create a window
      // where neither projections nor actuals reflect today's stats.
      const homeId = game.teams?.home?.team?.id
      const awayId = game.teams?.away?.team?.id
      if (!scheduleByDate[date]) scheduleByDate[date] = []
      if (homeId) {
        const abbrev = MLB_TEAM_ABBREVS[homeId] || `T${homeId}`
        teamGames[abbrev] = (teamGames[abbrev] || 0) + 1
        scheduleByDate[date].push(abbrev)
      }
      if (awayId) {
        const abbrev = MLB_TEAM_ABBREVS[awayId] || `T${awayId}`
        teamGames[abbrev] = (teamGames[abbrev] || 0) + 1
        scheduleByDate[date].push(abbrev)
      }
    }
  }

  const datesWithGames = Object.keys(scheduleByDate).sort()
  return { teamGames, datesWithGames, scheduleByDate }
}

export async function getProbablePitchers(
  startDate: string,
  endDate: string,
): Promise<ProbablePitcherEntry[]> {
  const url = `${MLB_API_BASE}/schedule?sportId=1&startDate=${startDate}&endDate=${endDate}&hydrate=probablePitcher`
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`MLB Probable Pitchers API error: ${response.status}`)
  }

  const data = await response.json()
  const pitchers: ProbablePitcherEntry[] = []

  for (const dateEntry of data.dates || []) {
    const date = dateEntry.date
    for (const game of dateEntry.games || []) {
      if (game.gameType !== 'R') continue
      const homePitcher = game.teams?.home?.probablePitcher
      const awayPitcher = game.teams?.away?.probablePitcher
      const homeTeamId = game.teams?.home?.team?.id
      const awayTeamId = game.teams?.away?.team?.id
      if (homePitcher?.id) {
        pitchers.push({
          date,
          mlbPlayerId: homePitcher.id,
          fullName: homePitcher.fullName ?? '',
          teamId: homeTeamId,
          opponentTeamId: awayTeamId,
        })
      }
      if (awayPitcher?.id) {
        pitchers.push({
          date,
          mlbPlayerId: awayPitcher.id,
          fullName: awayPitcher.fullName ?? '',
          teamId: awayTeamId,
          opponentTeamId: homeTeamId,
        })
      }
    }
  }

  return pitchers
}

export async function getRemainingSeasonGames(
  season: string,
): Promise<TeamGamesRemaining> {
  const url = `${MLB_API_BASE}/standings?leagueId=103,104&season=${season}`
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`MLB Standings API error: ${response.status}`)
  }

  const data = await response.json()
  const remaining: Record<string, number> = {}

  for (const record of data.records || []) {
    for (const teamRecord of record.teamRecords || []) {
      const teamId = teamRecord.team?.id
      const gamesPlayed = teamRecord.gamesPlayed || 0
      const abbrev = MLB_TEAM_ABBREVS[teamId] || `T${teamId}`
      remaining[abbrev] = Math.max(1, 162 - gamesPlayed)
    }
  }

  return remaining
}

export interface RegularSeasonDates {
  start: string // YYYY-MM-DD, opening day
  end: string   // YYYY-MM-DD, last day of the regular season
}

// Seasons whose dates are already known, so they need no network call.
const KNOWN_REGULAR_SEASONS: Record<number, RegularSeasonDates> = {
  2026: { start: '2026-03-25', end: '2026-09-27' },
}

/**
 * Opening day and the last regular-season day for a season: from the table
 * above when known, otherwise from MLB's seasons endpoint.
 */
export async function getRegularSeasonDates(season: number): Promise<RegularSeasonDates> {
  const known = KNOWN_REGULAR_SEASONS[season]
  if (known) return known

  const response = await fetch(`${MLB_API_BASE}/seasons/${season}?sportId=1`)
  if (!response.ok) {
    throw new Error(`MLB Seasons API error: ${response.status}`)
  }
  const data = await response.json()
  const entry = (data.seasons || [])[0]
  const start = entry?.regularSeasonStartDate
  const end = entry?.regularSeasonEndDate
  if (typeof start !== 'string' || typeof end !== 'string') {
    throw new Error(`MLB Seasons API returned no regular-season dates for ${season}`)
  }
  return { start, end }
}

function dayDiff(a: string, b: string): number {
  const ad = new Date(`${a}T00:00:00`)
  const bd = new Date(`${b}T00:00:00`)
  return Math.round((bd.getTime() - ad.getTime()) / (1000 * 60 * 60 * 24))
}

export interface SeasonProgress {
  elapsedDays: number
  seasonDays: number
  /** elapsedDays / seasonDays: 0 before opening day, 1 after the last day. */
  fraction: number
}

/**
 * How far through a season's regular season `todayStr` (YYYY-MM-DD) is.
 *
 * If the season's dates are neither known nor reachable, falls back to a
 * typical late-March to late-September window (a few days off at most)
 * rather than failing the caller.
 */
export async function getSeasonProgress(season: number, todayStr: string): Promise<SeasonProgress> {
  let dates: RegularSeasonDates
  try {
    dates = await getRegularSeasonDates(season)
  } catch (e) {
    console.warn(`Regular-season dates for ${season} unavailable; approximating:`, e)
    dates = { start: `${season}-03-26`, end: `${season}-09-27` }
  }
  const seasonDays = dayDiff(dates.start, dates.end)
  const elapsedDays = Math.min(Math.max(dayDiff(dates.start, todayStr), 0), seasonDays)
  return { elapsedDays, seasonDays, fraction: seasonDays > 0 ? elapsedDays / seasonDays : 0 }
}
