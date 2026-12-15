import { toKeeperRoster } from '@/lib/keeper-rosters'
import type { ESPNDraftPick, ESPNRosterEntry } from '@/lib/espn-api'

const entry = (playerId: number, fullName: string): ESPNRosterEntry => ({
  playerId,
  lineupSlotId: 0,
  acquisitionType: 'DRAFT',
  acquisitionDate: 0,
  player: { id: playerId, fullName, firstName: '', lastName: '', eligibleSlots: [], defaultPositionId: 3 },
})

const pick = (playerId: number, roundId: number, keeper = false): ESPNDraftPick =>
  ({ playerId, teamId: 8, roundId, keeper })

describe('toKeeperRoster', () => {
  const picks = [pick(1, 3), pick(2, 12, true), pick(3, 20, true)]
  const kept = (name: string) => (name === 'Kept Twice' ? 2 : null)

  it('uses the draft round, counts keeper seasons and treats undrafted players as pickups', () => {
    const roster = toKeeperRoster(
      [entry(4, 'Pickup'), entry(2, 'Kept Twice'), entry(1, 'Drafted'), entry(3, 'Kept Once')],
      picks,
      kept,
    )
    expect(roster).toEqual([
      { name: 'Drafted', draftRound: 3, keeperSeason: 1 },
      { name: 'Kept Twice', draftRound: 12, keeperSeason: 3 },
      { name: 'Kept Once', draftRound: 20, keeperSeason: 2 },
      { name: 'Pickup', draftRound: null, keeperSeason: 1 },
    ])
  })

  it('skips roster slots without a player', () => {
    const empty = { ...entry(9, 'x'), player: undefined }
    expect(toKeeperRoster([empty], picks, kept)).toEqual([])
  })
})
