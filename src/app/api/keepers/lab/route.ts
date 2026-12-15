import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { ESPNApi, teamName, type ESPNRosterEntry } from '@/lib/espn-api'
import { CURRENT_SEASON, PREVIOUS_SEASON } from '@/lib/season'
import { defaultDraftOrder, seasonPickTrades, toRoundPickTrades } from '@/lib/draft-order'
import type { LabInputs, LabPlayer, LabTeamInput } from '@/lib/keeper-lab'
import { dateOfDay, regularSeasonEnd } from '@/lib/regular-season'

const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:8000'

function playerType(defaultPositionId: number | undefined): string | null {
  if (defaultPositionId === undefined) return null
  return defaultPositionId === 1 || defaultPositionId === 11 ? 'pitcher' : 'hitter'
}

function toLabPlayers(entries: ESPNRosterEntry[]): LabPlayer[] {
  return entries
    .filter((e) => e.player?.fullName)
    .map((e) => ({ name: e.player!.fullName, player_type: playerType(e.player!.defaultPositionId) }))
}

type EspnSettings = { swid: string; espn_s2: string }

const filled = (rosters: Record<number, ESPNRosterEntry[]>) =>
  Object.values(rosters).some((r) => r.some((e) => e.player?.fullName))

/**
 * Keepers come only from the rosters as last season's regular season ended:
 * pickups and drops during the playoffs don't count. So read last season's
 * rosters as of its last regular-season day, with that day's date if ESPN's
 * MLB schedule gives it.
 */
async function fetchRegularSeasonEnd(externalId: string, settings: EspnSettings) {
  const season = String(PREVIOUS_SEASON)
  const end = regularSeasonEnd(await ESPNApi.getSchedule(externalId, season, settings))
  if (!end?.over) return null
  const rosters = await ESPNApi.getRosters(externalId, season, settings, end.scoringPeriod)
  if (!filled(rosters)) return null
  const [teams, days] = await Promise.all([
    ESPNApi.getTeams(externalId, season, settings),
    // The date is only shown, so the rosters don't wait on it.
    ESPNApi.getSeasonDays(season, settings).catch(() => null),
  ])
  const asOf = days ? dateOfDay(days, end.scoringPeriod) : null
  return { season: PREVIOUS_SEASON, rosters, teams, regular_season_end: true, roster_as_of: asOf?.toISOString() ?? null }
}

/**
 * The rosters as last season's regular season ended. If ESPN's schedule can't
 * say when that was, the renewed league's rosters, else last season's final ones.
 */
async function fetchRosters(externalId: string, settings: EspnSettings) {
  try {
    const atEnd = await fetchRegularSeasonEnd(externalId, settings)
    if (atEnd) return atEnd
  } catch {
    // Fall back to the rosters as they stand.
  }
  for (const season of [CURRENT_SEASON, PREVIOUS_SEASON]) {
    try {
      const rosters = await ESPNApi.getRosters(externalId, String(season), settings)
      if (filled(rosters)) {
        const teams = await ESPNApi.getTeams(externalId, String(season), settings)
        return { season, rosters, teams, regular_season_end: false, roster_as_of: null }
      }
    } catch {
      // Not renewed yet, or unreachable: try the previous season.
    }
  }
  return null
}

const coversTeams = (order: number[] | undefined, teamIds: number[]): order is number[] =>
  !!order && order.length === teamIds.length && teamIds.every((id) => order.includes(id))

async function fetchDraftBoard(teamIds: number[]) {
  try {
    const res = await fetch(`${BACKEND_URL}/api/draft/state?season=${CURRENT_SEASON}`)
    if (res.ok) {
      const { state } = await res.json()
      const order: number[] | undefined = state?.draftOrder
      if (coversTeams(order, teamIds)) {
        return {
          draft_order: order,
          pick_trades: seasonPickTrades(CURRENT_SEASON, toRoundPickTrades(order, state.pickTrades ?? [])),
          draft_order_source: 'draft board' as const,
        }
      }
    }
  } catch {
    // Fall through to the default order.
  }
  const fallback = defaultDraftOrder(CURRENT_SEASON, teamIds.length)
  return {
    draft_order: coversTeams(fallback, teamIds) ? fallback : [...teamIds].sort((a, b) => a - b),
    pick_trades: seasonPickTrades(CURRENT_SEASON),
    draft_order_source: 'default' as const,
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { leagueId, teamId, futureWeight = 1, trades = [] } = body
    if (!leagueId || !teamId) {
      return NextResponse.json({ error: 'Missing required fields: leagueId, teamId' }, { status: 400 })
    }

    let inputs: LabInputs | null = body.inputs ?? null
    if (!inputs) {
      const league = await prisma.league.findUnique({ where: { id: leagueId } })
      if (!league) return NextResponse.json({ error: 'League not found' }, { status: 404 })
      const credentials = (league.settings as any)?.credentials
      if (!credentials?.swid || !credentials?.espn_s2) {
        return NextResponse.json(
          { error: 'ESPN credentials not configured. Set them up in Settings.' },
          { status: 400 },
        )
      }
      const fetched = await fetchRosters(league.externalId, {
        swid: credentials.swid, espn_s2: credentials.espn_s2,
      })
      if (!fetched) {
        return NextResponse.json({ error: 'Could not load rosters from ESPN.' }, { status: 502 })
      }
      const teams: LabTeamInput[] = fetched.teams.map((t) => ({
        team_id: t.id,
        name: teamName(t),
        manager: t.managers?.length ? t.managers.join(' & ') : null,
        players: toLabPlayers(fetched.rosters[t.id] ?? []),
      }))
      const board = await fetchDraftBoard(teams.map((t) => t.team_id))
      inputs = {
        teams,
        roster_season: fetched.season,
        regular_season_end: fetched.regular_season_end,
        roster_as_of: fetched.roster_as_of,
        ...board,
      }
    }

    const res = await fetch(`${BACKEND_URL}/api/keepers/lab`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        season: CURRENT_SEASON,
        draft_order: inputs.draft_order,
        my_team: Number(teamId),
        teams: inputs.teams,
        pick_trades: inputs.pick_trades,
        future_weight: futureWeight,
        trades,
      }),
    })
    const data = await res.json()
    if (!res.ok) {
      return NextResponse.json({ error: data.detail ?? 'Keeper lab failed' }, { status: res.status })
    }
    return NextResponse.json({ ...data, inputs })
  } catch (error) {
    console.error('Keeper lab error:', error)
    return NextResponse.json({ error: 'Keeper lab failed' }, { status: 500 })
  }
}
