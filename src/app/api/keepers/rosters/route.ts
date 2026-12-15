import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { ESPNApi, teamName, type ESPNDraftPick } from '@/lib/espn-api'
import { fetchEndOfSeasonRosters, toKeeperRoster } from '@/lib/keeper-rosters'
import { KEEPER_HISTORY, normalizeName } from '@/lib/draft-history'

/** Seasons kept, as of `season`, for each player kept that season. */
function seasonsKeptIn(season: number): (name: string) => number | null {
  const kept = new Map<string, number>()
  for (const h of KEEPER_HISTORY) {
    const entry = h.entries.find((e) => e.year === season)
    if (entry?.seasonsKept != null) kept.set(normalizeName(h.playerName), entry.seasonsKept)
  }
  return (name) => kept.get(normalizeName(name)) ?? null
}

/**
 * Every team's keeper-eligible roster: the players on it as last season's
 * regular season ended, with the round each was drafted in and which season
 * of keeping they would be on.
 */
export async function GET(request: NextRequest) {
  const leagueId = request.nextUrl.searchParams.get('leagueId')
  if (!leagueId) return NextResponse.json({ error: 'Missing leagueId' }, { status: 400 })
  try {
    const league = await prisma.league.findUnique({ where: { id: leagueId } })
    if (!league) return NextResponse.json({ error: 'League not found' }, { status: 404 })
    const credentials = (league.settings as any)?.credentials
    if (!credentials?.swid || !credentials?.espn_s2) {
      return NextResponse.json(
        { error: 'ESPN credentials not configured. Set them up in Settings.' },
        { status: 400 },
      )
    }
    const settings = { swid: credentials.swid, espn_s2: credentials.espn_s2 }
    const fetched = await fetchEndOfSeasonRosters(league.externalId, settings)
    if (!fetched) return NextResponse.json({ error: 'Could not load rosters from ESPN.' }, { status: 502 })

    let picks: ESPNDraftPick[] = []
    try {
      picks = await ESPNApi.getDraftPicks(league.externalId, String(fetched.season), settings)
    } catch {
      // Without the draft, every player reads as a pickup: still a start.
    }
    const seasonsKept = seasonsKeptIn(fetched.season)
    return NextResponse.json({
      season: fetched.season,
      regular_season_end: fetched.regular_season_end,
      roster_as_of: fetched.roster_as_of,
      has_draft: picks.length > 0,
      teams: fetched.teams.map((t) => ({
        team_id: t.id,
        name: teamName(t),
        roster: toKeeperRoster(fetched.rosters[t.id] ?? [], picks, seasonsKept),
      })),
    })
  } catch (error) {
    console.error('Keeper rosters error:', error)
    return NextResponse.json({ error: 'Could not load rosters from ESPN.' }, { status: 500 })
  }
}
