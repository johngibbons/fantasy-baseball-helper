'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { ArrowLeftRight, ArrowRight, ChevronRight, ClipboardList, Lock, RefreshCw, UserPlus } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState, PageHeader, fmtInt } from '@/components/ui'
import { getStatsSummary, StatsSummary } from '@/lib/valuations-api'
import { CURRENT_SEASON, PREVIOUS_SEASON } from '@/lib/season'
import { PlayerPhoto } from '@/components/PlayerPhoto'

export default function Dashboard() {
  const [summary, setSummary] = useState<StatsSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null)

  const loadSummary = () => {
    setLoading(true)
    getStatsSummary()
      .then(setSummary)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }

  useEffect(() => { loadSummary() }, [])

  const handleRefreshProjections = async () => {
    setRefreshing(true)
    setRefreshMsg(null)
    try {
      const res = await fetch(`/api/refresh-projections?season=${CURRENT_SEASON}`, { method: 'POST' })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        const detail = data?.detail || `HTTP ${res.status}`
        throw new Error(detail)
      }
      const sources = data?.sources?.join(', ') || 'FanGraphs'
      setRefreshMsg(`Updated: ${data?.total_players ?? 0} players (${sources})`)
      loadSummary()
    } catch (e) {
      setRefreshMsg(`Failed: ${e instanceof Error ? e.message : 'Unknown error'}`)
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <main className="page max-w-6xl">
      <PageHeader
        title="Dashboard"
        description={`${CURRENT_SEASON} projections for a head-to-head categories league.`}
        actions={summary && (
          <>
            {refreshMsg && (
              <span role="status" className={`text-sm ${refreshMsg.startsWith('Failed') ? 'text-negative' : 'text-positive'}`}>
                {refreshMsg}
              </span>
            )}
            <button onClick={handleRefreshProjections} disabled={refreshing} className="btn btn-secondary">
              <RefreshCw className={`size-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
              {refreshing ? 'Fetching…' : 'Refresh projections'}
            </button>
          </>
        )}
      />

      {loading ? (
        <LoadingState label="Loading rankings…" />
      ) : error ? (
        <div className="card">
          <ErrorState title="The data service isn't running">
            <p>Start the backend to load player values:</p>
            <pre className="mt-4 overflow-x-auto rounded-md border border-line bg-canvas p-4 text-left font-mono text-sm text-fg-muted">
{`python3.10 -m backend.data.sync --season ${CURRENT_SEASON} --stats-seasons ${PREVIOUS_SEASON} ${PREVIOUS_SEASON - 1}
uvicorn backend.api.main:app --reload`}
            </pre>
          </ErrorState>
        </div>
      ) : summary ? (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
          {/* Focal point: who's worth the most */}
          <section className="lg:col-span-2" aria-labelledby="top-players">
            <div className="mb-3 flex items-baseline justify-between gap-4">
              <h2 id="top-players" className="section-title">Most valuable players</h2>
              <Link href="/rankings" className="inline-flex items-center gap-1 text-sm font-medium text-accent-fg hover:underline">
                All rankings <ArrowRight className="size-4" aria-hidden />
              </Link>
            </div>
            {summary.top_5.length > 0 ? (
              <ol className="card divide-y divide-line overflow-hidden">
                {summary.top_5.map((player) => (
                  <li key={player.mlb_id}>
                    <Link
                      href={`/player/${player.mlb_id}`}
                      className="flex items-center gap-4 px-4 py-4 hover:bg-raised sm:px-6"
                    >
                      <span className="w-6 shrink-0 text-right text-sm font-medium text-fg-subtle tabular">
                        {player.overall_rank}
                      </span>
                      <PlayerPhoto player={{ name: player.full_name, team: player.team, position: player.primary_position }} size="lg" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-base font-semibold text-fg">{player.full_name}</span>
                        <span className="text-sm text-fg-subtle">{player.primary_position} · {player.team}</span>
                      </span>
                      <span className="text-right">
                        <span className="block text-lg font-semibold text-fg tabular">+{player.total_zscore.toFixed(1)}</span>
                        <span className="text-xs text-fg-subtle">value (z)</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="card"><EmptyState title="No rankings yet">Refresh projections to compute player values.</EmptyState></div>
            )}
          </section>

          <aside className="flex flex-col gap-8">
            <section aria-labelledby="pool">
              <h2 id="pool" className="section-title mb-3">Player pool</h2>
              <dl className="card grid grid-cols-3 divide-x divide-line">
                {[
                  ['Ranked', summary.total_players],
                  ['Hitters', summary.total_hitters],
                  ['Pitchers', summary.total_pitchers],
                ].map(([label, n]) => (
                  <div key={label as string} className="p-4">
                    <dt className="stat-label">{label}</dt>
                    <dd className="mt-1 text-lg font-semibold text-fg tabular">{fmtInt(n as number)}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-3 text-sm text-fg-subtle">
                Hitting: R, TB, RBI, SB, OBP. Pitching: K, QS, ERA, WHIP, SVHD.
              </p>
            </section>

            <section aria-labelledby="tools">
              <h2 id="tools" className="section-title mb-3">Tools</h2>
              <ul className="card divide-y divide-line overflow-hidden">
                {[
                  { href: '/draft', title: 'Draft board', desc: 'Track picks and get recommendations', Icon: ClipboardList },
                  { href: '/keepers', title: 'Keepers', desc: 'Costs and keeper picks for every team', Icon: Lock },
                  { href: '/waivers', title: 'Waiver wire', desc: 'Pickups ranked by wins added', Icon: UserPlus },
                  { href: '/trades', title: 'Trades', desc: 'Trades that help both sides', Icon: ArrowLeftRight },
                ].map(({ href, title, desc, Icon }) => (
                  <li key={href}>
                    <Link href={href} className="flex items-center gap-3 px-4 py-3 hover:bg-raised">
                      <Icon className="size-5 shrink-0 text-fg-subtle" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold text-fg">{title}</span>
                        <span className="block text-sm text-fg-subtle">{desc}</span>
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-fg-subtle" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          </aside>
        </div>
      ) : (
        <div className="card"><EmptyState title="No data available" /></div>
      )}
    </main>
  )
}
