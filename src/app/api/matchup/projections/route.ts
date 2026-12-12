// src/app/api/matchup/projections/route.ts

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { ESPNApi } from '@/lib/espn-api'
import {
  getTeamGamesInRange,
  getRemainingSeasonGames,
} from '@/lib/mlb-schedule'
import { getMatchupDateRange, toLocalDateStr } from '@/lib/matchup-schedule'
import { CURRENT_SEASON } from '@/lib/season'

const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:8000'

// ESPN stat ID -> category name mapping (same as start-sit route)
const ESPN_STAT_MAP: Record<string, string> = {
  '20': 'R', '8': 'TB', '21': 'RBI', '23': 'SB', '17': 'OBP',
  '48': 'K', '63': 'QS', '47': 'ERA', '41': 'WHIP', '83': 'SVHD',
}

// ESPN defaultPositionId -> abbreviation (for primary position)
const ESPN_POSITION_MAP: Record<number, string> = {
  1: 'SP', 2: 'C', 3: '1B', 4: '2B', 5: '3B', 6: 'SS',
  7: 'LF', 8: 'CF', 9: 'RF', 10: 'DH', 11: 'RP',
}

// ESPN lineupSlotId -> abbreviation (for eligible positions)
// These IDs differ from defaultPositionId — eligibleSlots uses this system
const ESPN_LINEUP_SLOT_MAP: Record<number, string> = {
  0: 'C', 1: '1B', 2: '2B', 3: '3B', 4: 'SS', 5: 'OF',
  10: 'DH', 12: 'UTIL', 13: 'P', 14: 'SP', 15: 'RP',
  // 16: BE, 17: IL — skip non-active slots
}

// ESPN team ID -> MLB team abbreviation
const ESPN_TEAM_MAP: Record<number, string> = {
  1: 'BAL', 2: 'BOS', 3: 'LAA', 4: 'CWS', 5: 'CLE',
  6: 'DET', 7: 'KC', 8: 'MIL', 9: 'MIN', 10: 'NYY',
  11: 'OAK', 12: 'SEA', 13: 'TEX', 14: 'TOR', 15: 'ATL',
  16: 'CHC', 17: 'CIN', 18: 'HOU', 19: 'LAD', 20: 'WSH',
  21: 'NYM', 22: 'PHI', 23: 'PIT', 24: 'STL', 25: 'SD',
  26: 'SF', 27: 'COL', 28: 'MIA', 29: 'ARI', 30: 'TB',
}

function sanitize(val: number | undefined, fallback: number = 0): number {
  const v = val ?? fallback
  return Number.isFinite(v) ? v : fallback
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { leagueId, teamId, season = String(CURRENT_SEASON) } = body

    if (!leagueId || !teamId) {
      return NextResponse.json(
        { error: 'Missing required fields: leagueId, teamId' },
        { status: 400 },
      )
    }

    // Look up credentials
    const league = await prisma.league.findUnique({ where: { id: leagueId } })
    if (!league) {
      return NextResponse.json({ error: 'League not found' }, { status: 404 })
    }

    const leagueSettings = league.settings as any
    const credentials = leagueSettings?.credentials
    if (!credentials?.espn_s2 || !credentials?.swid) {
      return NextResponse.json(
        { error: 'ESPN credentials not configured. Set them up in Settings.' },
        { status: 400 },
      )
    }

    const espnSettings = { swid: credentials.swid, espn_s2: credentials.espn_s2 }

    // Fetch league info → currentMatchupPeriod
    const leagueData = await ESPNApi.getLeague(league.externalId, season, espnSettings)
    const matchupPeriod = leagueData.status?.currentMatchupPeriod
      || leagueData.currentMatchupPeriod
      || 1

    // Fetch ESPN data in parallel
    const [rosters, scoreboard, teams] = await Promise.all([
      ESPNApi.getRosters(league.externalId, season, espnSettings),
      ESPNApi.getMatchupScoreboard(league.externalId, season, espnSettings, matchupPeriod),
      ESPNApi.getTeams(league.externalId, season, espnSettings),
    ])

    const myTeamId = parseInt(teamId)

    // Find my matchup. Playoff schedule entries can carry a single side (a bye),
    // so never assume both home and away exist.
    const myMatchup = scoreboard.schedule.find(
      (m) => m.home?.teamId === myTeamId || m.away?.teamId === myTeamId
    )
    if (!myMatchup) {
      return NextResponse.json(
        { error: 'Could not find your matchup for this week' },
        { status: 404 },
      )
    }

    const isHome = myMatchup.home?.teamId === myTeamId
    const mySide = isHome ? myMatchup.home : myMatchup.away
    const theirSide = isHome ? myMatchup.away : myMatchup.home
    if (!mySide || !theirSide) {
      return NextResponse.json(
        { error: 'You have a bye this matchup period — no opponent to project against.' },
        { status: 404 },
      )
    }

    // Extract current actuals from scoreboard
    const myStats = mySide.cumulativeScore?.scoreByStat || {}
    const theirStats = theirSide.cumulativeScore?.scoreByStat || {}

    const myActuals: Record<string, number> = {}
    const oppActuals: Record<string, number> = {}
    for (const [statId, catName] of Object.entries(ESPN_STAT_MAP)) {
      myActuals[catName] = sanitize(myStats[statId]?.score)
      oppActuals[catName] = sanitize(theirStats[statId]?.score)
    }
    // IP and PA for rate stat blending
    myActuals['IP'] = sanitize(myStats['34']?.score)   // stat ID 34 = IP
    myActuals['PA'] = sanitize(myStats['0']?.score)     // stat ID 0 = AB (approximate PA)
    oppActuals['IP'] = sanitize(theirStats['34']?.score)
    oppActuals['PA'] = sanitize(theirStats['0']?.score)

    // Get opponent info
    const opponentTeam = teams.find((t) => t.id === theirSide.teamId)
    const opponentName = opponentTeam
      ? [opponentTeam.location, opponentTeam.nickname].filter(Boolean).join(' ')
      : `Team ${theirSide.teamId}`

    // Compute matchup date range from ESPN league settings
    const today = new Date()
    const { startDate, endDate } = getMatchupDateRange(matchupPeriod, today, Number(season))
    const todayStr = toLocalDateStr(today)
    const rangeStart = todayStr <= endDate ? todayStr : endDate

    // Fetch MLB data in parallel.
    // remainingDates = every date from today (local) through end of matchup that
    // has a regular-season game. ESPN's actuals lag by ~a day, so we keep today
    // in the projection until local midnight rolls over rather than dropping it
    // when games go live.
    const [scheduleResult, remainingSeasonGames, gameIdToDate] = await Promise.all([
      getTeamGamesInRange(rangeStart, endDate),
      getRemainingSeasonGames(season),
      ESPNApi.getGameIdToDateMap(rangeStart, endDate),
    ])
    const teamGamesRemaining = scheduleResult.teamGames
    const remainingDates = scheduleResult.datesWithGames
    const teamScheduleByDate = scheduleResult.scheduleByDate
    console.log(`Matchup ${matchupPeriod}: ${startDate} to ${endDate}, ${remainingDates.length} days remaining (${remainingDates.join(', ')})`)

    // Build ESPN PP data per pitcher name.
    // ESPN's starterStatusByProGame on each roster entry tells us which
    // games a pitcher is marked as Probable Pitcher — same as PP tags on ESPN.
    // We produce two structures:
    //   - espnPPStartsByName: name → total probable starts this matchup (display/per-player)
    //   - probablePitcherNamesByDate: date → names probable that date (team aggregation)
    const espnPPStartsByName: Record<string, number> = {}
    const probablePitcherNamesByDate: Record<string, string[]> = {}
    const remainingDateSet = new Set(remainingDates)
    for (const espnTeamId of [myTeamId, theirSide.teamId]) {
      const entries = rosters[espnTeamId] || []
      for (const entry of entries) {
        const player = entry.player
        if (!player?.starterStatusByProGame || !player.fullName) continue
        let startCount = 0
        for (const [gameId, status] of Object.entries(player.starterStatusByProGame)) {
          if (status !== 'PROBABLE') continue
          const date = gameIdToDate[gameId]
          if (!date || !remainingDateSet.has(date)) continue
          startCount++
          if (!probablePitcherNamesByDate[date]) {
            probablePitcherNamesByDate[date] = []
          }
          probablePitcherNamesByDate[date].push(player.fullName)
        }
        if (startCount > 0) {
          espnPPStartsByName[player.fullName] = startCount
        }
      }
    }
    console.log('ESPN PP starts for matchup:', JSON.stringify(espnPPStartsByName))
    console.log('ESPN probable pitchers by date:', JSON.stringify(probablePitcherNamesByDate))

    // Build roster player lists for both teams
    function buildRosterPayload(espnTeamId: number) {
      const entries = rosters[espnTeamId] || []
      return entries.map((entry) => {
        const player = entry.player
        const posId = player?.defaultPositionId || 0
        const position = ESPN_POSITION_MAP[posId] || ''
        const playerType = posId === 1 || posId === 11 ? 'pitcher' : 'hitter'
        // ESPN proTeamId → MLB team abbreviation
        const proTeamId = player?.proTeamId || 0
        const mlbTeam = ESPN_TEAM_MAP[proTeamId] || ''

        return {
          name: player?.fullName || '',
          position,
          player_type: playerType,
          lineup_slot_id: entry.lineupSlotId,
          mlb_team: mlbTeam,
          injury_status: player?.injuryStatus || 'ACTIVE',
          eligible_positions: (player?.eligibleSlots || [])
            .map((s: number) => ESPN_LINEUP_SLOT_MAP[s])
            .filter(Boolean)
            .join('/'),
        }
      })
    }

    const myRosterPayload = buildRosterPayload(myTeamId)
    const oppRosterPayload = buildRosterPayload(theirSide.teamId)

    // Log roster diagnostics
    const myWithTeam = myRosterPayload.filter(p => p.mlb_team).length
    console.log(`My roster: ${myRosterPayload.length} players, ${myWithTeam} with mlb_team`)
    console.log('Sample:', myRosterPayload.slice(0, 3).map(p => `${p.name} (${p.mlb_team || 'NO TEAM'})`))
    console.log('Team games remaining:', JSON.stringify(teamGamesRemaining))

    // Call Python backend
    const backendResponse = await fetch(`${BACKEND_URL}/api/matchup/projections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        my_roster: myRosterPayload,
        opponent_roster: oppRosterPayload,
        actuals: { my: myActuals, opponent: oppActuals },
        team_games_remaining: teamGamesRemaining,
        espn_pp_starts_by_name: espnPPStartsByName,
        probable_pitcher_names_by_date: probablePitcherNamesByDate,
        team_schedule_by_date: teamScheduleByDate,
        remaining_season_games: remainingSeasonGames,
        days_remaining: remainingDates.length,
        remaining_dates: remainingDates,
        season: parseInt(season),
      }),
    })

    if (!backendResponse.ok) {
      const errorText = await backendResponse.text()
      console.error('Matchup backend error:', errorText)
      return NextResponse.json(
        { error: `Backend error: ${backendResponse.status}` },
        { status: 502 },
      )
    }

    const result = await backendResponse.json()

    // Enrich response with matchup metadata
    return NextResponse.json({
      ...result,
      matchup_period: {
        week: matchupPeriod,
        start_date: startDate,
        end_date: endDate,
        days_remaining: remainingDates.length,
      },
      opponent_name: opponentName,
      my_team_id: myTeamId,
      opponent_team_id: theirSide.teamId,
    })
  } catch (error: any) {
    console.error('Matchup projection error:', error)
    return NextResponse.json(
      { error: error.message || 'Failed to compute matchup projections' },
      { status: 500 },
    )
  }
}
