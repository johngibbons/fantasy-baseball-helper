import { tradeTargets, type LabCandidate, type LabResponse, type LabTeam } from '../../lib/keeper-lab'

const candidate = (mlb_id: number, extra: Partial<LabCandidate> = {}): LabCandidate => ({
  mlb_id, name: `P${mlb_id}`, position: 'OF', value: 5, season: 1, seasons_left: 3, reason: '',
  nominal_cost: 10, cost: 10, surplus: 1, future: 1, total: 2, kept: false,
  value_to_us: null, cost_to_team: null, ...extra,
})

const team = (team_id: number, candidates: LabCandidate[]): LabTeam => ({
  team_id, name: `Team ${team_id}`, last_round: 25, lost_picks: [], supplemental_picks: 0,
  position_value: 0, picks: [], keepers: [], keepers_total: 0, candidates, unmatched: [], ineligible: [],
})

describe('tradeTargets', () => {
  it('ranks rivals\' players by our gain less their loss, skipping ours and non-gains', () => {
    const data = {
      my_team: 8,
      teams: [
        team(8, [candidate(1, { value_to_us: 9 })]),                                // ours: skipped
        team(3, [
          candidate(2, { value_to_us: 3, cost_to_team: -2.5, kept: true }),        // net 0.5
          candidate(3, { value_to_us: 1.5, cost_to_team: 0 }),                       // net 1.5, an extra
          candidate(4, { value_to_us: -0.2, cost_to_team: 0 }),                      // no gain
          candidate(5),                                                              // not evaluated
        ]),
      ],
    } as unknown as LabResponse
    const targets = tradeTargets(data)
    expect(targets.map((t) => t.mlb_id)).toEqual([3, 2])
    expect(targets[0]).toMatchObject({ team_id: 3, team_name: 'Team 3', net: 1.5 })
    expect(targets[1].net).toBeCloseTo(0.5)
  })
})
