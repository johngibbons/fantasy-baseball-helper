'use client'

import { useEffect, useState } from 'react'

interface TeamOdds {
  team_id: number
  team_name: string
  current_wins: number
  current_losses: number
  current_ties: number
  playoff_odds: number
  avg_final_wins: number
  avg_final_losses: number
  avg_final_ties: number
  avg_final_rank: number
}

interface SimResponse {
  teams: TeamOdds[]
  n_trials: number
  matched_player_count: number
  unmatched_player_names: string[]
  meta: {
    current_matchup_period: number
    final_regular_season_period: number
    playoff_slots: number
    n_trials: number
  }
}

export default function PlayoffOddsPage() {
  const [leagueId, setLeagueId] = useState<string | null>(null)
  const [myTeamId, setMyTeamId] = useState<number | null>(null)
  const [nTrials, setNTrials] = useState(5000)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<SimResponse | null>(null)

  useEffect(() => {
    setLeagueId(localStorage.getItem('matchup_league'))
    const tid = localStorage.getItem('matchup_team')
    setMyTeamId(tid ? parseInt(tid) : null)
  }, [])

  const run = async () => {
    if (!leagueId) {
      setError('Select a league in Settings first.')
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/playoff-odds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leagueId, nTrials }),
      })
      if (!res.ok) {
        const err = await res.json()
        throw new Error(err.error || `HTTP ${res.status}`)
      }
      const json = (await res.json()) as SimResponse
      setData(json)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="min-h-screen bg-canvas text-fg-muted">
      <div className="max-w-5xl mx-auto px-4 py-6">
        <h1 className="page-title mb-2">Playoff Odds</h1>
        <p className="text-sm text-fg-muted mb-6">
          Monte Carlo simulation of the remaining regular season. Top{' '}
          {data?.meta?.playoff_slots ?? 6} teams make the playoffs.
        </p>

        <div className="flex flex-wrap items-center gap-3 mb-6">
          <label className="text-sm text-fg-muted">Trials:</label>
          <input
            type="number"
            value={nTrials}
            onChange={e => setNTrials(parseInt(e.target.value) || 1000)}
            min={100}
            max={50000}
            step={500}
            className="min-h-10 bg-canvas border border-line-strong rounded-sm px-2 py-2 text-base sm:text-sm text-white w-24"
          />
          <button
            onClick={run}
            disabled={loading}
            className="btn btn-primary"
          >
            {loading ? 'Simulating\u2026' : 'Run simulation'}
          </button>
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/30 rounded-md p-3 mb-4 text-negative text-sm">
            {error}
          </div>
        )}

        {data && (
          <>
            <div className="text-xs text-fg-subtle mb-3">
              {data.n_trials} trials &middot; {data.matched_player_count} players matched
              {data.unmatched_player_names.length > 0 &&
                ` \u00b7 ${data.unmatched_player_names.length} unmatched`}
            </div>
            <div className="bg-raised rounded-md overflow-hidden border border-line">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-xs text-fg-subtle uppercase tracking-wide">
                    <th className="hidden sm:table-cell text-left px-3 py-2 w-8">#</th>
                    <th className="text-left px-3 py-2">Team</th>
                    <th className="text-right px-3 py-2">Current</th>
                    <th className="hidden sm:table-cell text-right px-3 py-2">Proj. Final</th>
                    <th className="hidden sm:table-cell text-right px-3 py-2">Avg Rank</th>
                    <th className="text-right px-3 py-2">Playoff&nbsp;%</th>
                  </tr>
                </thead>
                <tbody>
                  {data.teams.map((t, i) => {
                    const isMe = t.team_id === myTeamId
                    const inPlayoffs = i < (data.meta?.playoff_slots ?? 6)
                    return (
                      <tr
                        key={t.team_id}
                        className={`border-b border-line hover:bg-raised ${
                          isMe ? 'bg-purple-500/10' : ''
                        }`}
                      >
                        <td className="hidden sm:table-cell px-3 py-2 text-fg-subtle font-mono">{i + 1}</td>
                        <td className="px-3 py-2">
                          <span className={isMe ? 'text-purple-300 font-semibold' : 'text-white'}>
                            {t.team_name}
                          </span>
                          {isMe && <span className="text-purple-400 text-xs ml-2">(you)</span>}
                          <span className="sm:hidden block text-xs text-fg-subtle font-mono">
                            Proj {t.avg_final_wins.toFixed(0)}-{t.avg_final_losses.toFixed(0)}-{t.avg_final_ties.toFixed(0)} &middot; avg rank {t.avg_final_rank.toFixed(1)}
                          </span>
                        </td>
                        <td className="text-right px-3 py-2 text-fg-muted font-mono">
                          {t.current_wins}-{t.current_losses}-{t.current_ties}
                        </td>
                        <td className="hidden sm:table-cell text-right px-3 py-2 text-fg-muted font-mono">
                          {t.avg_final_wins.toFixed(1)}-
                          {t.avg_final_losses.toFixed(1)}-
                          {t.avg_final_ties.toFixed(1)}
                        </td>
                        <td className="hidden sm:table-cell text-right px-3 py-2 text-fg-muted font-mono">
                          {t.avg_final_rank.toFixed(2)}
                        </td>
                        <td
                          className={`text-right px-3 py-2 font-mono font-bold ${
                            inPlayoffs ? 'text-positive' : 'text-fg-subtle'
                          }`}
                        >
                          {(t.playoff_odds * 100).toFixed(1)}%
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </main>
  )
}
