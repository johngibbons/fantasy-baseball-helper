import {
  DEFAULT_DRAFT_ORDERS, DEFAULT_PICK_TRADES, defaultDraftOrder, seasonPickTrades, toRoundPickTrades,
  type RoundPickTrade,
} from '../../lib/draft-order'

describe('defaultDraftOrder', () => {
  it('uses the reverse-standings order for 2027', () => {
    expect(defaultDraftOrder(2027)).toEqual([9, 10, 7, 5, 4, 3, 2, 8, 6, 1])
    expect(defaultDraftOrder(2027).indexOf(8)).toBe(7)   // we pick 8th
  })

  it('falls back to team-ID order for a season without one', () => {
    expect(defaultDraftOrder(2031, 4)).toEqual([1, 2, 3, 4])
  })

  it('lists every team once in each season', () => {
    for (const order of Object.values(DEFAULT_DRAFT_ORDERS)) {
      expect(new Set(order).size).toBe(order.length)
    }
  })
})

describe('toRoundPickTrades', () => {
  const order = [9, 10, 7, 5, 4, 3, 2, 8, 6, 1]

  it('reads the original owner and round from the base snake', () => {
    const trades = toRoundPickTrades(order, [
      { pickIndex: 0, fromTeamId: 9, toTeamId: 8 },     // R1, first pick: team 9's
      { pickIndex: 10, fromTeamId: 1, toTeamId: 8 },    // R2 reverses: team 1 picks first
      { pickIndex: 249, fromTeamId: 1, toTeamId: 5 },   // R25 runs forward: team 1 picks last
    ])
    expect(trades).toEqual([
      { original_team: 9, round: 1, to_team: 8 },
      { original_team: 1, round: 2, to_team: 8 },
      { original_team: 1, round: 25, to_team: 5 },
    ])
  })

  it('keeps the order trades were made in, so a re-traded pick ends with its last owner', () => {
    const trades = toRoundPickTrades(order, [
      { pickIndex: 12, fromTeamId: 8, toTeamId: 3 },    // team 8 picks 3rd in R2
      { pickIndex: 12, fromTeamId: 3, toTeamId: 6 },
    ])
    expect(trades.map((t) => t.to_team)).toEqual([3, 6])
    expect(trades[0]).toMatchObject({ original_team: 8, round: 2 })
  })

  it('skips supplemental picks and bad indexes', () => {
    expect(toRoundPickTrades(order, [
      { pickIndex: 250, fromTeamId: 8, toTeamId: 3 },
      { pickIndex: -1, fromTeamId: 8, toTeamId: 3 },
    ])).toEqual([])
  })
})

/** Each team's picks after trades, as "originalTeam-round" keys. */
function ownership(order: number[], trades: RoundPickTrade[]): Map<number, string[]> {
  const owner = new Map<string, number>()
  for (let round = 1; round <= 25; round++) for (const team of order) owner.set(`${team}-${round}`, team)
  for (const t of trades) {
    const key = `${t.original_team}-${t.round}`
    if (!owner.has(key)) throw new Error(`no pick ${key}`)
    owner.set(key, t.to_team)
  }
  const byTeam = new Map<number, string[]>()
  for (const [key, team] of owner) byTeam.set(team, [...(byTeam.get(team) ?? []), key])
  return byTeam
}

describe('DEFAULT_PICK_TRADES', () => {
  const trades = DEFAULT_PICK_TRADES[2027]
  const order = DEFAULT_DRAFT_ORDERS[2027]

  it('records the 2027 picks traded in 2026, each a real pick of a league team', () => {
    expect(trades).toHaveLength(16)
    for (const t of trades) {
      expect(order).toContain(t.original_team)
      expect(order).toContain(t.to_team)
      expect(t.original_team).not.toBe(t.to_team)
      expect(t.round).toBeGreaterThanOrEqual(1)
      expect(t.round).toBeLessThanOrEqual(25)
    }
  })

  it('leaves team 8 without R3, R4, R12, R13, R14 and with a second R25', () => {
    const ours = ownership(order, trades).get(8)!
    expect(ours).toHaveLength(21)
    for (const round of [3, 4, 12, 13, 14]) expect(ours).not.toContain(`8-${round}`)
    expect(ours).toEqual(expect.arrayContaining(['8-25', '7-25']))
  })

  it('puts Lewis over the 25-pick cap', () => {
    expect(ownership(order, trades).get(10)).toHaveLength(29)
  })
})

describe('seasonPickTrades', () => {
  it('applies the recorded trades, then the draft board\'s', () => {
    const board = [{ original_team: 1, round: 5, to_team: 8 }]
    expect(seasonPickTrades(2027, board)).toEqual([...DEFAULT_PICK_TRADES[2027], ...board])
  })

  it('is just the board\'s trades for a season without recorded ones', () => {
    expect(seasonPickTrades(2031)).toEqual([])
  })
})
