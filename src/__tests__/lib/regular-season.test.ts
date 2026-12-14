import { dateOfDay, parseSeasonDays, regularSeasonEnd, type RawSchedule } from '../../lib/regular-season'

/**
 * The league's 2026 schedule as ESPN gives it: each matchup lists its weeks,
 * not its days. 21 regular-season matchups (the 15th over the All-Star break
 * is two weeks), then two-week playoff rounds. Day 1 is Mar 25; the last day,
 * 187, is Sunday Sep 27, so the regular season ends on day 159, Sunday Aug 30.
 */
const schedule = (today?: number): RawSchedule => {
  const periods: Record<string, number[]> = {}
  for (let m = 1; m <= 14; m++) periods[m] = [m]
  periods[15] = [15, 16]
  for (let m = 16; m <= 21; m++) periods[m] = [m + 1]
  periods[22] = [23, 24]
  periods[23] = [25, 26]
  return { scoringPeriodId: today, status: { finalScoringPeriod: 187 }, settings: { scheduleSettings: { matchupPeriodCount: 21, matchupPeriods: periods } } }
}

describe('regularSeasonEnd', () => {
  it('counts back from the last day, a week a playoff week, once the season is past it', () => {
    expect(regularSeasonEnd(schedule(187))).toEqual({ scoringPeriod: 159, over: true })
    expect(regularSeasonEnd(schedule())).toEqual({ scoringPeriod: 159, over: true })
  })

  it('uses the matchups’ days when ESPN lists days', () => {
    const days: RawSchedule = {
      status: { finalScoringPeriod: 21 },
      settings: { scheduleSettings: { matchupPeriodCount: 2, matchupPeriods: { '1': [1, 2, 3, 4, 5, 6, 7], '2': [8, 9, 10, 11, 12, 13, 14], '3': [15, 16, 17, 18, 19, 20, 21] } } },
    }
    expect(regularSeasonEnd(days)).toEqual({ scoringPeriod: 14, over: true })
  })

  it('is today while the regular season is still going', () => {
    expect(regularSeasonEnd(schedule(100))).toEqual({ scoringPeriod: 100, over: false })
  })

  it('is unknown without a schedule', () => {
    expect(regularSeasonEnd({})).toBeNull()
    expect(regularSeasonEnd({ settings: { scheduleSettings: { matchupPeriodCount: 4, matchupPeriods: {} } } })).toBeNull()
    expect(regularSeasonEnd({ ...schedule(), status: {} })).toBeNull()
  })
})

describe('the season’s dates', () => {
  const at = (iso: string) => ({ date: Date.parse(iso) })
  const days = parseSeasonDays({
    settings: {
      proTeams: [
        { proGamesByScoringPeriod: { '1': [at('2026-03-25T23:05:00Z')], '158': [at('2026-08-29T17:35:00Z')] } },
        { proGamesByScoringPeriod: { '187': [at('2026-09-27T19:10:00Z')], '158': [at('2026-08-29T23:10:00Z')] } },
      ],
    },
  })

  it('reads each day’s date from its games', () => {
    expect([...days.keys()].sort((a, b) => a - b)).toEqual([1, 158, 187])
    expect(dateOfDay(days, 187)?.toISOString().slice(0, 10)).toBe('2026-09-27')
  })

  it('counts from the nearest day with games', () => {
    expect(dateOfDay(days, 159)?.toISOString().slice(0, 10)).toBe('2026-08-30')
    expect(dateOfDay(new Map(), 159)).toBeNull()
  })
})
