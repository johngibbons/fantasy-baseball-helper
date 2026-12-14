/**
 * The last day of a season's regular season, from ESPN's league schedule.
 *
 * Keepers come only from the rosters as the regular season ended: pickups and
 * drops during the playoffs don't count. ESPN can give the rosters as of any
 * day of the season (its scoring periods), so this works out which day that is.
 * The same rule and the same reading of ESPN's schedule are in the league app.
 */

/** The parts of ESPN's `mSettings` answer that hold the schedule. */
export interface RawSchedule {
  scoringPeriodId?: number
  status?: { latestScoringPeriod?: number; finalScoringPeriod?: number }
  settings?: { scheduleSettings?: { matchupPeriodCount?: number; matchupPeriods?: Record<string, number[]> } }
}

/**
 * The last day (ESPN scoring period) of the regular season: the last day of its
 * last regular-season matchup. While the regular season is still going, today
 * instead, with `over` false.
 *
 * A scoring period is a day, but for baseball ESPN lists the weeks in each
 * matchup, not the days. So the end is counted back from the season's last
 * day, a week at a time: the last day ends the last week. If the lists do hold
 * days (they reach the last day), they're used as they are.
 */
export function regularSeasonEnd(data: RawSchedule): { scoringPeriod: number; over: boolean } | null {
  const schedule = data.settings?.scheduleSettings
  const periods = schedule?.matchupPeriods
  const lastDay = data.status?.finalScoringPeriod
  const regular = schedule?.matchupPeriodCount != null ? periods?.[String(schedule.matchupPeriodCount)] : undefined
  if (!periods || !regular?.length || lastDay == null) return null
  const endWeek = Math.max(...regular)
  const lastWeek = Math.max(...Object.values(periods).flat())
  const end = lastWeek >= lastDay ? endWeek : lastDay - 7 * (lastWeek - endWeek)
  if (end < 1) return null
  const today = data.scoringPeriodId ?? data.status?.latestScoringPeriod
  if (today != null && today < end) return { scoringPeriod: today, over: false }
  return { scoringPeriod: end, over: true }
}

/** The parts of ESPN's `proTeamSchedules_wl` answer that date each day. */
export interface RawProSchedule {
  settings?: { proTeams?: { proGamesByScoringPeriod?: Record<string, { date?: number }[]> }[] }
}

/** The date of each day (scoring period) of a season that has MLB games. */
export function parseSeasonDays(data: RawProSchedule): Map<number, Date> {
  const days = new Map<number, Date>()
  for (const team of data.settings?.proTeams ?? []) {
    for (const [day, games] of Object.entries(team.proGamesByScoringPeriod ?? {})) {
      const date = games.find((g) => typeof g.date === 'number')?.date
      if (date != null && !days.has(Number(day))) days.set(Number(day), new Date(date))
    }
  }
  return days
}

/** The date of one day of the season: its games' date, or counted from the nearest day with games. */
export function dateOfDay(days: Map<number, Date>, day: number): Date | null {
  let nearest: number | null = null
  for (const d of days.keys()) if (nearest == null || Math.abs(d - day) < Math.abs(nearest - day)) nearest = d
  if (nearest == null) return null
  return new Date(days.get(nearest)!.getTime() + (day - nearest) * 86_400_000)
}
