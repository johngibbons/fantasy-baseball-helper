import { getTeamGamesInRange, getRegularSeasonDates, getSeasonProgress } from '../../lib/mlb-schedule'

const mockFetch = jest.fn()
global.fetch = mockFetch

describe('getTeamGamesInRange', () => {
  beforeEach(() => mockFetch.mockClear())

  it('counts every regular-season game and reports the dates that have any', async () => {
    // Mix of statuses: ESPN actuals lag by ~a day, so we count games regardless
    // of whether they are scheduled, in progress, or final until the local
    // clock rolls past midnight.
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        dates: [
          {
            date: '2026-04-25',
            games: [
              {
                gameType: 'R', status: { abstractGameCode: 'P' },
                teams: { home: { team: { id: 111 } }, away: { team: { id: 147 } } },
              },
              {
                gameType: 'R', status: { abstractGameCode: 'L' },
                teams: { home: { team: { id: 144 } }, away: { team: { id: 146 } } },
              },
              {
                gameType: 'R', status: { abstractGameCode: 'F' },
                teams: { home: { team: { id: 137 } }, away: { team: { id: 119 } } },
              },
            ],
          },
          {
            date: '2026-04-26',
            games: [
              {
                gameType: 'R', status: { abstractGameCode: 'P' },
                teams: { home: { team: { id: 111 } }, away: { team: { id: 147 } } },
              },
            ],
          },
        ],
      }),
    })

    const result = await getTeamGamesInRange('2026-04-25', '2026-04-26')

    // Every team in a regular-season game is counted, regardless of status
    expect(result.teamGames.NYY).toBe(2)
    expect(result.teamGames.BOS).toBe(2)
    expect(result.teamGames.MIA).toBe(1)
    expect(result.teamGames.ATL).toBe(1)
    expect(result.teamGames.LAD).toBe(1)
    expect(result.teamGames.SF).toBe(1)
    expect(result.datesWithGames).toEqual(['2026-04-25', '2026-04-26'])
  })

  it('returns per-date schedule mapping each date to teams playing', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        dates: [
          {
            date: '2026-04-25',
            games: [
              {
                gameType: 'R', status: { abstractGameCode: 'P' },
                teams: { home: { team: { id: 111 } }, away: { team: { id: 147 } } },
              },
            ],
          },
          {
            date: '2026-04-27',
            games: [
              {
                gameType: 'R', status: { abstractGameCode: 'P' },
                teams: { home: { team: { id: 147 } }, away: { team: { id: 111 } } },
              },
            ],
          },
        ],
      }),
    })

    const result = await getTeamGamesInRange('2026-04-25', '2026-04-27')

    // 04-26 is an off-day for both teams — it should not appear in the schedule
    expect(result.scheduleByDate).toEqual({
      '2026-04-25': expect.arrayContaining(['NYY', 'BOS']),
      '2026-04-27': expect.arrayContaining(['NYY', 'BOS']),
    })
    expect(result.scheduleByDate['2026-04-26']).toBeUndefined()
  })

  it('skips spring training and other non-regular-season games', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        dates: [
          {
            date: '2026-04-25',
            games: [
              {
                gameType: 'S', status: { abstractGameCode: 'P' },
                teams: { home: { team: { id: 111 } }, away: { team: { id: 147 } } },
              },
            ],
          },
          {
            date: '2026-04-26',
            games: [
              {
                gameType: 'R', status: { abstractGameCode: 'P' },
                teams: { home: { team: { id: 111 } }, away: { team: { id: 147 } } },
              },
            ],
          },
        ],
      }),
    })

    const result = await getTeamGamesInRange('2026-04-25', '2026-04-26')
    expect(result.datesWithGames).toEqual(['2026-04-26'])
    expect(result.teamGames.NYY).toBe(1)
  })
})

describe('getRegularSeasonDates', () => {
  beforeEach(() => mockFetch.mockReset())

  it('answers a known season without a network call', async () => {
    expect(await getRegularSeasonDates(2026)).toEqual({ start: '2026-03-25', end: '2026-09-27' })
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it("reads an unknown season's dates from MLB's seasons endpoint", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        seasons: [{ seasonId: '2099', regularSeasonStartDate: '2099-03-30', regularSeasonEndDate: '2099-10-01' }],
      }),
    })
    expect(await getRegularSeasonDates(2099)).toEqual({ start: '2099-03-30', end: '2099-10-01' })
    expect(mockFetch).toHaveBeenCalledWith('https://statsapi.mlb.com/api/v1/seasons/2099?sportId=1')
  })

  it('throws when the endpoint has no dates for the season', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ seasons: [] }) })
    await expect(getRegularSeasonDates(2099)).rejects.toThrow(/no regular-season dates/)
  })
})

describe('getSeasonProgress', () => {
  beforeEach(() => mockFetch.mockReset())

  it('is 0 before opening day and 1 after the last day', async () => {
    expect((await getSeasonProgress(2026, '2026-01-15')).fraction).toBe(0)
    expect((await getSeasonProgress(2026, '2026-12-12')).fraction).toBe(1)
  })

  it('measures each season against its own dates', async () => {
    // Under the old fixed 2026 dates, any 2027 date read as a finished season.
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        seasons: [{ regularSeasonStartDate: '2027-03-25', regularSeasonEndDate: '2027-09-26' }],
      }),
    })
    const progress = await getSeasonProgress(2027, '2027-01-10')
    expect(progress.fraction).toBe(0)
    expect(progress.seasonDays).toBe(185)
  })

  it('approximates rather than failing when the dates are unreachable', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    mockFetch.mockRejectedValueOnce(new Error('network down'))
    const progress = await getSeasonProgress(2099, '2099-06-26')
    expect(progress.seasonDays).toBe(185)
    expect(progress.elapsedDays).toBe(92)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
