/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server'
import { POST } from '../../app/api/keepers/lab/route'
import { prisma } from '../../lib/prisma'
import { ESPNApi } from '../../lib/espn-api'
import { CURRENT_SEASON, PREVIOUS_SEASON } from '../../lib/season'
import { DEFAULT_PICK_TRADES } from '../../lib/draft-order'

jest.mock('../../lib/prisma', () => ({
  prisma: { league: { findUnique: jest.fn() } },
}))
jest.mock('../../lib/espn-api')

const mockPrisma = prisma as any
const mockESPNApi = ESPNApi as jest.Mocked<typeof ESPNApi>

function makeRequest(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/keepers/lab', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const entry = (id: number, fullName: string, defaultPositionId: number) => ({
  playerId: id, lineupSlotId: 0, acquisitionType: 'DRAFT', acquisitionDate: 0,
  player: { id, fullName, defaultPositionId },
})

const ORDER_2027 = [9, 10, 7, 5, 4, 3, 2, 8, 6, 1]
const TEAMS = [
  { id: 8, abbrev: 'ME', location: 'My', nickname: 'Team', owners: [] },
  { id: 3, abbrev: 'RIV', location: 'Rival', nickname: 'Club', owners: [] },
  ...[9, 10, 7, 5, 4, 2, 6, 1].map((id) => ({ id, abbrev: `T${id}`, location: '', nickname: '', owners: [] })),
]

/** Requests made with fetch, and the canned draft-board state to serve. */
let calls: { url: string; body?: any }[]
let draftState: any

beforeEach(() => {
  jest.clearAllMocks()
  calls = []
  draftState = null
  mockPrisma.league.findUnique.mockResolvedValue({
    id: 'espn_77166_2027', externalId: '77166', season: String(CURRENT_SEASON),
    settings: { credentials: { swid: '{S}', espn_s2: 'S2' } },
  })
  mockESPNApi.getTeams.mockResolvedValue(TEAMS as any)
  mockESPNApi.getRosters.mockImplementation(async (_id, season) => (
    season === String(CURRENT_SEASON)
      ? { 8: [], 3: [] }   // renewed league, rosters not filled yet
      : { 8: [entry(1, 'Big Bat', 3), entry(2, 'Ace Arm', 1)], 3: [entry(3, 'Closer Guy', 11)] }
  ) as any)
  global.fetch = jest.fn(async (url: any, init: any) => {
    const u = String(url)
    calls.push({ url: u, body: init?.body ? JSON.parse(init.body) : undefined })
    if (u.includes('/api/draft/state')) {
      return { ok: draftState !== null, json: async () => ({ state: draftState }) }
    }
    return { ok: true, json: async () => ({ season: CURRENT_SEASON, teams: [], trades: [] }) }
  }) as any
})

const backendCall = () => calls.find((c) => c.url.endsWith('/api/keepers/lab'))!

describe('/api/keepers/lab', () => {
  it('requires a league and team', async () => {
    const res = await POST(makeRequest({ leagueId: 'x' }))
    expect(res.status).toBe(400)
  })

  it('falls back to last season\'s rosters and the default draft order', async () => {
    const res = await POST(makeRequest({ leagueId: 'espn_77166_2027', teamId: '8' }))
    expect(res.status).toBe(200)
    const body = backendCall().body
    expect(body).toMatchObject({
      season: CURRENT_SEASON, my_team: 8, draft_order: ORDER_2027, future_weight: 1, trades: [],
    })
    // The recorded 2027 pick trades apply even with no draft board.
    expect(body.pick_trades).toEqual(DEFAULT_PICK_TRADES[CURRENT_SEASON] ?? [])
    expect(body.teams).toHaveLength(10)
    expect(body.teams.find((t: any) => t.team_id === 9)).toEqual({ team_id: 9, name: 'T9', players: [] })
    expect(body.teams.slice(0, 2)).toEqual([
      { team_id: 8, name: 'My Team', players: [
        { name: 'Big Bat', player_type: 'hitter' }, { name: 'Ace Arm', player_type: 'pitcher' },
      ] },
      { team_id: 3, name: 'Rival Club', players: [{ name: 'Closer Guy', player_type: 'pitcher' }] },
    ])
    const data = await res.json()
    expect(data.inputs).toMatchObject({ roster_season: PREVIOUS_SEASON, draft_order_source: 'default' })
  })

  it('takes the order and pick trades from the draft board when it covers the league', async () => {
    draftState = { draftOrder: ORDER_2027, pickTrades: [{ pickIndex: 12, fromTeamId: 8, toTeamId: 3 }] }
    const res = await POST(makeRequest({ leagueId: 'espn_77166_2027', teamId: '8' }))
    expect(res.status).toBe(200)
    // The board's trades apply after the recorded ones, so they win.
    expect(backendCall().body.pick_trades).toEqual([
      ...(DEFAULT_PICK_TRADES[CURRENT_SEASON] ?? []), { original_team: 8, round: 2, to_team: 3 },
    ])
    expect((await res.json()).inputs.draft_order_source).toBe('draft board')
  })

  it('re-runs from the given inputs without calling ESPN', async () => {
    const inputs = {
      teams: [{ team_id: 8, name: 'Mine', players: [] }], draft_order: ORDER_2027,
      pick_trades: [], roster_season: CURRENT_SEASON, draft_order_source: 'default',
    }
    const trade = { team_a: 8, team_b: 3, a_players: [1], b_players: [], a_picks: [], b_picks: [[3, 5]] }
    const res = await POST(makeRequest({
      leagueId: 'espn_77166_2027', teamId: '8', futureWeight: 0, inputs, trades: [trade],
    }))
    expect(res.status).toBe(200)
    expect(mockESPNApi.getRosters).not.toHaveBeenCalled()
    expect(mockPrisma.league.findUnique).not.toHaveBeenCalled()
    expect(backendCall().body).toMatchObject({ teams: inputs.teams, future_weight: 0, trades: [trade] })
  })

  it('passes the backend\'s error through', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false, status: 409, json: async () => ({ detail: 'No 2027 board yet' }),
    })) as any
    const res = await POST(makeRequest({
      leagueId: 'x', teamId: '8',
      inputs: { teams: [], draft_order: [], pick_trades: [], roster_season: 2026, draft_order_source: 'default' },
    }))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'No 2027 board yet' })
  })

  it('uses team-ID order when neither the board nor the default covers the league', async () => {
    mockESPNApi.getTeams.mockResolvedValue(TEAMS.slice(0, 2) as any)
    const res = await POST(makeRequest({ leagueId: 'espn_77166_2027', teamId: '8' }))
    expect(res.status).toBe(200)
    expect(backendCall().body.draft_order).toEqual([3, 8])
  })

  it('asks for ESPN credentials when the league has none', async () => {
    mockPrisma.league.findUnique.mockResolvedValue({ id: 'x', externalId: '1', settings: {} })
    const res = await POST(makeRequest({ leagueId: 'x', teamId: '8' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/credentials/)
  })
})
