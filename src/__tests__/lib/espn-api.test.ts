import { ESPNApi, memberName, teamName, withManagers } from '../../lib/espn-api'

// Mock fetch
const mockFetch = jest.fn()
global.fetch = mockFetch

describe('ESPN API', () => {
  beforeEach(() => {
    mockFetch.mockClear()
  })

  const mockSettings = {
    swid: 'test_swid',
    espn_s2: 'test_espn_s2'
  }

  describe('getLeague', () => {
    it('should fetch league info successfully', async () => {
      const mockResponse = {
        settings: {
          name: 'Test League',
          size: 12
        },
        teams: [
          {
            id: 1,
            name: 'Team 1',
            location: 'Location 1',
            owners: ['Owner 1']
          }
        ]
      }

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse
      })

      const result = await ESPNApi.getLeague('123456', '2024', mockSettings)

      expect(mockFetch).toHaveBeenCalledWith(
        'https://lm-api-reads.fantasy.espn.com/apis/v3/games/flb/seasons/2024/segments/0/leagues/123456?view=mSettings',
        {
          headers: {
            'Cookie': 'swid=test_swid; espn_s2=test_espn_s2',
            'Content-Type': 'application/json'
          }
        }
      )
      expect(result).toEqual(mockResponse)
    })

    it('should handle authentication errors', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: async () => 'Invalid credentials'
      })

      await expect(
        ESPNApi.getLeague('123456', '2024', mockSettings)
      ).rejects.toThrow('ESPN API error: 401 - Unauthorized')
    })

    it('should handle network errors', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error'))

      await expect(
        ESPNApi.getLeague('123456', '2024', mockSettings)
      ).rejects.toThrow('Network error')
    })
  })

  describe('getTeams', () => {
    it('should fetch teams successfully', async () => {
      const mockResponse = {
        teams: [{
          id: 1,
          abbrev: 'TM1',
          location: 'Test',
          nickname: 'Team',
          owners: ['owner1']
        }]
      }

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse
      })

      const result = await ESPNApi.getTeams('123456', '2024', mockSettings)

      expect(mockFetch).toHaveBeenCalledWith(
        'https://lm-api-reads.fantasy.espn.com/apis/v3/games/flb/seasons/2024/segments/0/leagues/123456?view=mTeam',
        {
          headers: {
            'Cookie': 'swid=test_swid; espn_s2=test_espn_s2',
            'Content-Type': 'application/json'
          }
        }
      )
      // With no league members in the answer, no team has a manager's name.
      expect(result).toEqual(mockResponse.teams.map((t: any) => ({ ...t, managers: [] })))
    })

    it('should handle teams not found', async () => {
      const mockResponse = { teams: [] }

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse
      })

      const result = await ESPNApi.getTeams('123456', '2024', mockSettings)
      expect(result).toEqual([])
    })
  })

  describe('getRosters', () => {
    it('should fetch roster data with player information successfully', async () => {
      const mockResponse = {
        teams: [{
          id: 1,
          roster: {
            entries: [{
              playerId: 12345,
              lineupSlotId: 0,
              acquisitionType: 'DRAFT',
              acquisitionDate: 1234567890,
              playerPoolEntry: {
                player: {
                  id: 12345,
                  fullName: 'Mike Trout',
                  firstName: 'Mike',
                  lastName: 'Trout',
                  eligibleSlots: [0, 5],
                  defaultPositionId: 5,
                  stats: [{
                    stats: {
                      homeRuns: 25,
                      rbi: 80,
                      battingAverage: 0.285
                    }
                  }]
                }
              }
            }]
          }
        }]
      }

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse
      })

      const result = await ESPNApi.getRosters('123456', '2024', mockSettings)

      expect(mockFetch).toHaveBeenCalledWith(
        'https://lm-api-reads.fantasy.espn.com/apis/v3/games/flb/seasons/2024/segments/0/leagues/123456?view=mRoster&view=kona_player_info',
        {
          headers: {
            'Cookie': 'swid=test_swid; espn_s2=test_espn_s2',
            'Content-Type': 'application/json'
          }
        }
      )

      expect(result).toEqual({
        1: [{
          playerId: 12345,
          lineupSlotId: 0,
          acquisitionType: 'DRAFT',
          acquisitionDate: 1234567890,
          player: {
            id: 12345,
            fullName: 'Mike Trout',
            firstName: 'Mike',
            lastName: 'Trout',
            eligibleSlots: [0, 5],
            defaultPositionId: 5,
            stats: [{
              stats: {
                homeRuns: 25,
                rbi: 80,
                battingAverage: 0.285
              }
            }]
          }
        }]
      })
    })

    it('should handle roster entries without player data', async () => {
      const mockResponse = {
        teams: [{
          id: 1,
          roster: {
            entries: [{
              playerId: 12345,
              lineupSlotId: 0,
              acquisitionType: 'DRAFT',
              acquisitionDate: 1234567890
              // No playerPoolEntry
            }]
          }
        }]
      }

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse
      })

      const result = await ESPNApi.getRosters('123456', '2024', mockSettings)

      expect(result).toEqual({
        1: [{
          playerId: 12345,
          lineupSlotId: 0,
          acquisitionType: 'DRAFT',
          acquisitionDate: 1234567890,
          player: null
        }]
      })
    })

    it('should handle teams without rosters', async () => {
      const mockResponse = {
        teams: [{
          id: 1
          // No roster property
        }]
      }

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse
      })

      const result = await ESPNApi.getRosters('123456', '2024', mockSettings)
      expect(result).toEqual({})
    })

    it('should handle API errors', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error'
      })

      await expect(
        ESPNApi.getRosters('123456', '2024', mockSettings)
      ).rejects.toThrow('ESPN API error: 500 - Internal Server Error')
    })
  })

  describe('testConnection', () => {
    it('should return true for successful connection', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ settings: { name: 'Test' } })
      })

      const result = await ESPNApi.testConnection('123456', '2024', mockSettings)
      expect(result).toBe(true)
    })

    it('should return false for failed connection', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: async () => 'Invalid credentials'
      })

      const result = await ESPNApi.testConnection('123456', '2024', mockSettings)
      expect(result).toBe(false)
    })
  })

  describe('getFullSchedule', () => {
    it('returns every matchup across every period', async () => {
      const fakeResponse = {
        schedule: [
          { matchupPeriodId: 1, home: { teamId: 1 }, away: { teamId: 2 } },
          { matchupPeriodId: 1, home: { teamId: 3 }, away: { teamId: 4 } },
          { matchupPeriodId: 2, home: { teamId: 1 }, away: { teamId: 3 } },
        ],
      }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => fakeResponse,
      })

      const result = await ESPNApi.getFullSchedule('77166', '2026', {
        swid: 'S', espn_s2: 'E',
      })

      expect(result).toHaveLength(3)
      expect(result[0].matchupPeriodId).toBe(1)
      expect(result[2].matchupPeriodId).toBe(2)
      expect(result[2].home.teamId).toBe(1)
      expect(result[2].away.teamId).toBe(3)
    })

    it('drops playoff bye entries that have only one side', async () => {
      const fakeResponse = {
        schedule: [
          { matchupPeriodId: 22, home: { teamId: 1 }, away: { teamId: 2 } },
          { matchupPeriodId: 22, home: { teamId: 3 } },        // bye
          { matchupPeriodId: 22, away: { teamId: 4 } },        // bye
        ],
      }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => fakeResponse,
      })

      const result = await ESPNApi.getFullSchedule('77166', '2026', {
        swid: 'S', espn_s2: 'E',
      })

      expect(result).toHaveLength(1)
      expect(result[0].home.teamId).toBe(1)
      expect(result[0].away.teamId).toBe(2)
    })
  })

  describe('ESPNApi.getMatchupHistory', () => {
    it('returns one record per team per completed period', async () => {
      const fakeResponse = {
        schedule: [
          {
            matchupPeriodId: 1,
            home: {
              teamId: 1,
              cumulativeScore: { scoreByStat: { '20': { score: 70 }, '8': { score: 200 } } },
              pointsByScoringPeriod: { '1': 10, '2': 15, '3': 12, '4': 8, '5': 11, '6': 7, '7': 9 },
            },
            away: {
              teamId: 2,
              cumulativeScore: { scoreByStat: { '20': { score: 60 }, '8': { score: 180 } } },
              pointsByScoringPeriod: { '1': 8, '2': 9, '3': 10, '4': 7, '5': 11, '6': 8, '7': 7 },
            },
          },
          {
            matchupPeriodId: 2,
            home: {
              teamId: 1,
              // No cumulativeScore.scoreByStat → in-progress, skip
              pointsByScoringPeriod: {},
            },
            away: {
              teamId: 2,
              pointsByScoringPeriod: {},
            },
          },
        ],
      }
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => fakeResponse,
      }) as any

      const result = await ESPNApi.getMatchupHistory('77166', '2026', {
        swid: 'S', espn_s2: 'E',
      })

      expect(result).toHaveLength(2)
      const t1 = result.find(r => r.team_id === 1 && r.matchup_period_id === 1)!
      expect(t1.period_days).toBe(7)
      expect(t1.cats.R).toBe(70)
      expect(t1.cats.TB).toBe(200)
      const t2 = result.find(r => r.team_id === 2)!
      expect(t2.cats.R).toBe(60)
    })

    it('skips matchups missing scoreByStat', async () => {
      const fakeResponse = {
        schedule: [
          {
            matchupPeriodId: 5,
            home: { teamId: 1, pointsByScoringPeriod: {} },
            away: { teamId: 2, pointsByScoringPeriod: {} },
          },
        ],
      }
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => fakeResponse,
      }) as any

      const result = await ESPNApi.getMatchupHistory('77166', '2026', {
        swid: 'S', espn_s2: 'E',
      })
      expect(result).toHaveLength(0)
    })
  })
})

describe('team names and managers', () => {
  const team = { id: 3, abbrev: 'TP', location: '', nickname: '', owners: ['{A}', '{B}'] }

  it('names a team as ESPN does now, else from its old split name, else its abbreviation', () => {
    expect(teamName({ ...team, name: 'Trash Pandas' })).toBe('Trash Pandas')
    expect(teamName({ ...team, location: 'Trash', nickname: 'Pandas' })).toBe('Trash Pandas')
    expect(teamName(team)).toBe('TP')
    expect(teamName({ ...team, abbrev: '' })).toBe('Team 3')
  })

  it('finds each team’s managers among the league’s members', () => {
    const members = [
      { id: '{A}', firstName: 'Alex', lastName: 'Rivera', displayName: 'arivera' },
      { id: '{B}', displayName: 'samlee' },
      { id: '{C}', firstName: 'Other', lastName: 'Person' },
    ]
    expect(withManagers([team], members)[0].managers).toEqual(['Alex Rivera', 'samlee'])
    expect(withManagers([{ ...team, owners: [] }], members)[0].managers).toEqual([])
    expect(memberName({})).toBeNull()
  })
})
