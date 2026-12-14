import { DEFAULT_SEASON, parseSeason, seasonStorageKey, CURRENT_SEASON } from '../../lib/season'
import {
  getMatchupSchedule,
  getMatchupDateRange,
  getMatchupEndDateForDate,
} from '../../lib/matchup-schedule'

describe('parseSeason', () => {
  it('defaults when NEXT_PUBLIC_SEASON is unset or blank', () => {
    expect(parseSeason(undefined)).toBe(DEFAULT_SEASON)
    expect(parseSeason('  ')).toBe(DEFAULT_SEASON)
  })

  it('accepts a year', () => {
    expect(parseSeason('2026')).toBe(2026)
    expect(parseSeason(' 2028 ')).toBe(2028)
  })

  it.each(['twenty-six', '26', '1999', '2101', '2026.5'])('rejects %s', (raw) => {
    expect(() => parseSeason(raw)).toThrow(/must be a year/)
  })
})

describe('seasonStorageKey', () => {
  it('scopes a key to the current season by default', () => {
    expect(seasonStorageKey('draftState')).toBe(`draftState_${CURRENT_SEASON}`)
  })

  it('keeps two seasons apart', () => {
    expect(seasonStorageKey('draftState', 2026)).not.toBe(seasonStorageKey('draftState', 2027))
  })
})

describe('matchup schedule by season', () => {
  it('knows the 2026 league schedule', () => {
    expect(getMatchupSchedule(2026)[1]).toEqual(['2026-03-25', '2026-04-05'])
  })

  it('has no schedule for a season that has not been entered', () => {
    expect(getMatchupSchedule(2099)).toEqual({})
    expect(getMatchupEndDateForDate('2099-04-08', 2099)).toBeNull()
  })

  it('does not hand out another season\'s dates for a known period number', () => {
    // Matchup period 2 exists in 2026. Asked about it in an unknown season,
    // the range must come from the Mon-Sun fallback around today, not 2026.
    const today = new Date(2099, 3, 8) // Wednesday 8 April 2099
    const { startDate, endDate } = getMatchupDateRange(2, today, 2099)
    expect(startDate).toBe('2099-04-06')
    expect(endDate).toBe('2099-04-12')
  })

  it('still uses the 2026 schedule for 2026', () => {
    const today = new Date(2026, 3, 8)
    const { startDate, endDate } = getMatchupDateRange(2, today, 2026)
    expect(startDate).toBe('2026-04-06')
    expect(endDate).toBe('2026-04-12')
  })
})
