import { buildIndex, headshotUrl, initials, nameKey, resolveEspnId, sideOf, teamKey } from '@/lib/headshots'

// Shaped like ESPN's public player list.
const index = buildIndex([
  { id: 36969, fullName: 'Juan Soto', proTeamId: 21, defaultPositionId: 9, ownership: { percentOwned: 99.6 } },
  { id: 38309, fullName: 'Will Smith', proTeamId: 19, defaultPositionId: 2, ownership: { percentOwned: 64.2 } },
  { id: 31549, fullName: 'Will Smith', proTeamId: 0, defaultPositionId: 11, ownership: { percentOwned: 0.02 } },
  { id: 33303, fullName: 'Max Muncy', proTeamId: 19, defaultPositionId: 5, ownership: { percentOwned: 59.7 } },
  { id: 4872686, fullName: 'Max Muncy', proTeamId: 11, defaultPositionId: 5, ownership: { percentOwned: 1.9 } },
  { id: 36185, fullName: 'Ronald Acuña Jr.', proTeamId: 15, defaultPositionId: 9, ownership: { percentOwned: 98 } },
])

describe('resolveEspnId', () => {
  it('finds a player by name, ignoring accents and suffixes', () => {
    expect(resolveEspnId(index, { name: 'Juan Soto' })).toBe(36969)
    expect(resolveEspnId(index, { name: 'Ronald Acuna' })).toBe(36185)
  })

  it('tells apart players who share a name by team, then side, then ownership', () => {
    expect(resolveEspnId(index, { name: 'Max Muncy', team: 'OAK' })).toBe(4872686)
    expect(resolveEspnId(index, { name: 'Max Muncy', team: 'LAD' })).toBe(33303)
    expect(resolveEspnId(index, { name: 'Will Smith', position: 'RP' })).toBe(31549)
    expect(resolveEspnId(index, { name: 'Will Smith', position: 'C' })).toBe(38309)
    expect(resolveEspnId(index, { name: 'Max Muncy' })).toBe(33303)
  })

  it('has nothing for a name ESPN does not list', () => {
    expect(resolveEspnId(index, { name: 'Nobody Here' })).toBeNull()
  })
})

describe('helpers', () => {
  it('normalizes names, teams and sides', () => {
    expect(nameKey('Bobby Witt Jr.')).toBe('bobby witt')
    expect(nameKey("Travis d'Arnaud")).toBe('travis darnaud')
    expect(teamKey('chw')).toBe('CWS')
    expect(teamKey('AZ')).toBe('ARI')
    expect(sideOf('SP, RP')).toBe('P')
    expect(sideOf('1B/OF')).toBe('H')
    expect(sideOf(null)).toBeNull()
  })

  it('builds the headshot url at twice the shown size', () => {
    expect(headshotUrl(36969, 24)).toBe(
      'https://a.espncdn.com/combiner/i?img=/i/headshots/mlb/players/full/36969.png&w=48&h=48&scale=crop',
    )
  })

  it('takes initials from the first and last names', () => {
    expect(initials('Aaron Judge')).toBe('AJ')
    expect(initials('Bobby Witt Jr.')).toBe('BW')
  })
})
