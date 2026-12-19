import { NextResponse } from 'next/server'
import { buildIndex, type HeadshotIndex } from '@/lib/headshots'
import { CURRENT_SEASON, PREVIOUS_SEASON } from '@/lib/season'

const DAY_MS = 24 * 60 * 60 * 1000
let cached: { at: number; index: HeadshotIndex } | null = null

/** ESPN's public player list for a season: every player with an ESPN id. No login needed. */
async function fetchPlayers(season: number) {
  const res = await fetch(`https://lm-api-reads.fantasy.espn.com/apis/v3/games/flb/seasons/${season}/players?view=players_wl`, {
    headers: { 'x-fantasy-filter': JSON.stringify({ filterActive: { value: true } }) },
    cache: 'no-store',
  })
  if (!res.ok) throw new Error(`ESPN players: ${res.status}`)
  const players = await res.json()
  return Array.isArray(players) ? players : []
}

/**
 * Player names to ESPN ids, for headshots. Built from ESPN's player list (the
 * coming season's once ESPN has it) and kept for a day.
 */
export async function GET() {
  if (!cached || Date.now() - cached.at > DAY_MS) {
    try {
      let players = await fetchPlayers(CURRENT_SEASON).catch(() => [])
      if (players.length < 500) players = await fetchPlayers(PREVIOUS_SEASON)
      cached = { at: Date.now(), index: buildIndex(players) }
    } catch (error) {
      console.error('Headshot index error:', error)
      // A stale index beats none; with none, players show their initials.
      if (!cached) return NextResponse.json({ players: {} }, { status: 502 })
    }
  }
  return NextResponse.json(
    { players: cached.index },
    { headers: { 'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400' } },
  )
}
