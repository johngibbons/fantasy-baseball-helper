import { DEFAULT_DRAFT_ORDERS, defaultDraftOrder, toRoundPickTrades } from '../../lib/draft-order'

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
