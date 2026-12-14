import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { ESPNApi, type ESPNRosterEntry } from '@/lib/espn-api'
import { CURRENT_SEASON, PREVIOUS_SEASON } from '@/lib/season'
import { defaultDraftOrder, seasonPickTrades, toRoundPickTrades } from '@/lib/draft-order'
import type { LabInputs, LabPlayer, LabTeamInput } from '@/lib/keeper-lab'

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

/** Rosters from the renewed league if ESPN has it, else last season's final ones. */
async function fetchRosters(externalId: string, settings: { swid: string; espn_s2: string }) {
  for (const season of [CURRENT_SEASON, PREVIOUS_SEASON]) {
    try {
      const rosters = await ESPNApi.getRosters(externalId, String(season), settings)
      const filled = Object.values(rosters).some((r) => r.some((e) => e.player?.fullName))
      if (filled) {
        const teams = await ESPNApi.getTeams(externalId, String(season), settings)
        return { season, rosters, teams }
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
        name: [t.location, t.nickname].filter(Boolean).join(' ') || t.abbrev || `Team ${t.id}`,
        players: toLabPlayers(fetched.rosters[t.id] ?? []),
      }))
      const board = await fetchDraftBoard(teams.map((t) => t.team_id))
      inputs = { teams, roster_season: fetched.season, ...board }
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
