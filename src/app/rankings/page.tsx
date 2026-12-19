'use client'

import { useState, useEffect, useMemo } from 'react'
import Link from 'next/link'
import { getRankings, RankedPlayer, getBatXComparison, BatXComparison } from '@/lib/valuations-api'
import { getPositions } from '@/lib/roster-optimizer'
import { CURRENT_SEASON } from '@/lib/season'
import { PlayerPhoto } from '@/components/PlayerPhoto'

const PAGE_SIZE = 100
const POSITIONS = ['All', 'C', '1B', '2B', '3B', 'SS', 'OF', 'DH', 'SP', 'RP']
const TYPES = ['All', 'hitter', 'pitcher']

type SortKey = 'overall_rank' | 'total_zscore' | 'zscore_r' | 'zscore_tb' | 'zscore_rbi' | 'zscore_sb' | 'zscore_obp' | 'zscore_k' | 'zscore_qs' | 'zscore_era' | 'zscore_whip' | 'zscore_svhd' | 'batx_rank' | 'batx_value'

const posColors: Record<string, string> = {
  C: 'text-blue-400', '1B': 'text-amber-400', '2B': 'text-orange-400', '3B': 'text-purple-400',
  SS: 'text-red-400', OF: 'text-emerald-400', LF: 'text-emerald-400', CF: 'text-teal-400',
  RF: 'text-emerald-400', DH: 'text-fg-muted', SP: 'text-sky-400', RP: 'text-pink-400', P: 'text-sky-400',
  TWP: 'text-violet-400',
}

function zBg(v: number | undefined | null): string {
  if (v == null) return ''
  if (v >= 3)  return 'bg-emerald-500/30 text-emerald-300'
  if (v >= 2)  return 'bg-emerald-500/20 text-emerald-300'
  if (v >= 1)  return 'bg-emerald-500/10 text-positive'
  if (v >= 0)  return 'text-fg-muted'
  if (v >= -1) return 'text-negative/80'
  if (v >= -2) return 'bg-red-500/10 text-negative'
  return 'bg-red-500/20 text-red-300'
}

function fmtZ(v: number | undefined | null): string {
  if (v == null) return '—'
  const s = v.toFixed(1)
  return v > 0 ? `+${s}` : s
}

export default function RankingsPage() {
  const [players, setPlayers] = useState<RankedPlayer[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [posFilter, setPosFilter] = useState('All')
  const [typeFilter, setTypeFilter] = useState('All')
  const [sortKey, setSortKey] = useState<SortKey>('overall_rank')
  const [sortAsc, setSortAsc] = useState(true)
  const [searchText, setSearchText] = useState('')
  const [page, setPage] = useState(0)
  const [showBatX, setShowBatX] = useState(false)
  const [batXData, setBatXData] = useState<BatXComparison | null>(null)
  const [batXLoading, setBatXLoading] = useState(false)

  useEffect(() => { setPage(0) }, [typeFilter, posFilter, searchText, sortKey, sortAsc])

  useEffect(() => {
    setLoading(true)
    getRankings({
      playerType: typeFilter === 'All' ? undefined : typeFilter,
      position: posFilter === 'All' ? undefined : posFilter,
      limit: 10000,
    })
      .then((data) => setPlayers(data.rankings))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }, [typeFilter, posFilter])

  const handleBatXToggle = () => {
    const next = !showBatX
    setShowBatX(next)
    if (next && !batXData && !batXLoading) {
      setBatXLoading(true)
      getBatXComparison()
        .then(setBatXData)
        .catch((e) => console.error('BAT X fetch failed:', e))
        .finally(() => setBatXLoading(false))
    }
  }

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc(!sortAsc)
    else { setSortKey(key); setSortAsc(key === 'overall_rank') }
  }

  const filtered = useMemo(() => {
    let list = [...players]
    if (searchText) {
      const q = searchText.toLowerCase()
      list = list.filter((p) => p.full_name.toLowerCase().includes(q))
    }
    list.sort((a, b) => {
      let aVal: number, bVal: number
      if (sortKey === 'batx_rank' || sortKey === 'batx_value') {
        const field = sortKey === 'batx_rank' ? 'rank' : 'value'
        aVal = batXData?.[a.mlb_id]?.[field] ?? (sortAsc ? 999999 : -999999)
        bVal = batXData?.[b.mlb_id]?.[field] ?? (sortAsc ? 999999 : -999999)
      } else {
        aVal = ((a as unknown as Record<string, number>)[sortKey]) ?? 0
        bVal = ((b as unknown as Record<string, number>)[sortKey]) ?? 0
      }
      return sortAsc ? aVal - bVal : bVal - aVal
    })
    return list
  }, [players, searchText, sortKey, sortAsc, batXData])

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE)
  const paginatedList = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)

  const showHitterCats = typeFilter !== 'pitcher'
  const showPitcherCats = typeFilter !== 'hitter'

  return (
    <main className="min-h-screen bg-canvas">
      <div className="max-w-[90rem] mx-auto px-4 sm:px-6 py-6">
        {/* Header */}
        <div className="flex items-end justify-between mb-4">
          <div>
            <h1 className="page-title">Player Rankings</h1>
            <p className="page-lede">{filtered.length.toLocaleString('en-US')} players &middot; {CURRENT_SEASON} projections</p>
          </div>
        </div>

        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <div className="flex items-center bg-surface rounded-md p-1 gap-1">
            {TYPES.map((t) => (
              <button
                key={t}
                onClick={() => { setTypeFilter(t); setPosFilter('All') }}
                className={`min-h-9 px-3 rounded-sm text-sm font-semibold transition-all ${
                  typeFilter === t
                    ? 'bg-accent-soft text-accent-fg'
                    : 'text-fg-subtle hover:text-fg-muted'
                }`}
              >
                {t === 'All' ? 'All' : t === 'hitter' ? 'Hitters' : 'Pitchers'}
              </button>
            ))}
          </div>

          <div className="hidden sm:block h-5 w-px bg-raised" />

          <div className="flex flex-wrap items-center bg-surface rounded-md p-1 gap-1">
            {POSITIONS.map((p) => (
              <button
                key={p}
                onClick={() => setPosFilter(p)}
                className={`min-h-9 min-w-9 px-2 rounded-sm text-sm font-semibold transition-all ${
                  posFilter === p
                    ? 'bg-accent-soft text-accent-fg'
                    : 'text-fg-subtle hover:text-fg-muted'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <div className="hidden sm:block h-5 w-px bg-raised" />

          <div className="relative w-full sm:w-auto">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-fg-subtle" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search..."
              className="w-full sm:w-52 min-h-10 bg-surface rounded-md pl-8 pr-3 text-base sm:text-sm text-white placeholder-fg-subtle border border-transparent focus:outline-none focus:border-blue-500/50 focus:ring-1 focus:ring-accent-fg/30 transition-all"
            />
          </div>

          <div className="hidden sm:block h-5 w-px bg-raised" />

          <button
            onClick={handleBatXToggle}
            className={`min-h-9 px-3 rounded-md text-sm font-semibold transition-all ${
              showBatX
                ? 'bg-violet-600 text-white'
                : 'bg-surface text-fg-subtle hover:text-fg-muted'
            }`}
          >
            {batXLoading ? (
              <span className="flex items-center gap-2">
                <span className="w-3 h-3 border-2 border-control border-t-violet-400 rounded-full animate-spin" />
                BAT X
              </span>
            ) : 'BAT X'}
          </button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="w-5 h-5 border-2 border-line-strong border-t-blue-500 rounded-full animate-spin" />
          </div>
        ) : error ? (
          <div className="bg-red-950/50 border border-red-900/50 rounded-lg p-6 text-negative text-sm">{error}</div>
        ) : (
          <div className="rounded-lg border border-line/60 overflow-hidden bg-canvas">
            {/* Phones: one row per player, linking to the player's page. */}
            <ul className="sm:hidden divide-y divide-line">
              {paginatedList.map((p) => {
                const positions = getPositions(p)
                return (
                  <li key={p.mlb_id}>
                    <Link href={`/player/${p.mlb_id}`} className="flex items-center gap-3 px-3 py-3 active:bg-raised">
                      <span className="w-9 shrink-0 text-right text-sm text-fg-subtle font-mono tabular-nums">{p.overall_rank}</span>
                      <PlayerPhoto player={{ name: p.full_name, team: p.team, position: p.player_type === 'pitcher' ? 'P' : 'H' }} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-base font-medium text-fg">{p.full_name}</span>
                        <span className="flex flex-wrap gap-x-3 text-sm text-fg-muted">
                          <span className={`font-bold ${posColors[positions[0]] || 'text-fg-muted'}`}>{positions.join(', ')}</span>
                          <span>{p.team}</span>
                          {p.espn_adp != null && <span>ADP {Math.round(p.espn_adp)}</span>}
                        </span>
                      </span>
                      <span className={`shrink-0 min-w-[3.25rem] text-center px-2 py-1 rounded-sm text-sm font-bold tabular-nums ${zBg(p.total_zscore)}`}>
                        {fmtZ(p.total_zscore)}
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ul>
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full border-collapse">
                <thead>
                  <tr className="bg-surface/80 glass sticky top-0 z-10">
                    <Th label="#" field="overall_rank" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} left className="w-12 pl-4" />
                    {showBatX && (
                      <Th label="BX#" field="batx_rank" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} className="w-14" />
                    )}
                    <th className="px-2 py-2 text-center text-xs font-semibold text-fg-subtle uppercase tracking-wider w-14">ADP</th>
                    <th className="px-2 py-2 text-center text-xs font-semibold text-fg-subtle uppercase tracking-wider w-14">NFBC</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-fg-subtle uppercase tracking-wider">Player</th>
                    <th className="px-2 py-2 text-center text-xs font-semibold text-fg-subtle uppercase tracking-wider w-12">Pos</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-fg-subtle uppercase tracking-wider min-w-[140px]">Team</th>
                    <Th label="Value" field="total_zscore" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} className="w-16" />
                    {showBatX && (
                      <Th label="BX Val" field="batx_value" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} className="w-16" />
                    )}
                    {showHitterCats && (
                      <>
                        <th className="px-1 py-2 text-center text-xs font-semibold text-fg-subtle uppercase tracking-wider" colSpan={5}>
                          <span className="border-b border-line-strong/50 pb-1">Hitting</span>
                        </th>
                      </>
                    )}
                    {showPitcherCats && (
                      <>
                        <th className="px-1 py-2 text-center text-xs font-semibold text-fg-subtle uppercase tracking-wider" colSpan={5}>
                          <span className="border-b border-line-strong/50 pb-1">Pitching</span>
                        </th>
                      </>
                    )}
                  </tr>
                  <tr className="bg-surface/50">
                    <th className="h-0" />
                    {showBatX && <th className="h-0" />}
                    <th className="h-0" />
                    <th className="h-0" />
                    <th className="h-0" />
                    <th className="h-0" />
                    <th className="h-0" />
                    <th className="h-0" />
                    {showBatX && <th className="h-0" />}
                    {showHitterCats && (
                      <>
                        <Th label="R" field="zscore_r" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} sub />
                        <Th label="TB" field="zscore_tb" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} sub />
                        <Th label="RBI" field="zscore_rbi" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} sub />
                        <Th label="SB" field="zscore_sb" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} sub />
                        <Th label="OBP" field="zscore_obp" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} sub />
                      </>
                    )}
                    {showPitcherCats && (
                      <>
                        <Th label="K" field="zscore_k" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} sub />
                        <Th label="QS" field="zscore_qs" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} sub />
                        <Th label="ERA" field="zscore_era" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} sub />
                        <Th label="WHIP" field="zscore_whip" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} sub />
                        <Th label="SVHD" field="zscore_svhd" sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} sub />
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {paginatedList.map((p, idx) => {
                    const isHitter = p.player_type === 'hitter'
                    return (
                      <tr
                        key={p.mlb_id}
                        className={`group border-b border-line transition-colors hover:bg-raised ${
                          ''
                        }`}
                      >
                        {/* Rank */}
                        <td className="pl-4 pr-1 py-[7px]">
                          <span className="text-xs text-fg-subtle font-mono tabular-nums">{p.overall_rank}</span>
                        </td>

                        {/* BAT X rank */}
                        {showBatX && (() => {
                          const bx = batXData?.[p.mlb_id]
                          const rankDiff = bx ? p.overall_rank - bx.rank : 0
                          const diffClass = Math.abs(rankDiff) >= 30
                            ? rankDiff > 0 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300'
                            : 'text-fg-subtle'
                          return (
                            <td className="px-2 py-[7px] text-center">
                              {bx ? (
                                <span className={`inline-block min-w-[2rem] px-1 py-[1px] rounded-sm text-xs font-medium tabular-nums ${diffClass}`}>
                                  {bx.rank}
                                </span>
                              ) : <span className="text-xs text-fg">—</span>}
                            </td>
                          )
                        })()}

                        {/* ADP */}
                        <td className="px-2 py-[7px] text-center">
                          {p.espn_adp != null ? (
                            <div className="flex items-center justify-center gap-1">
                              <span className="text-xs text-fg-subtle tabular-nums">{Math.round(p.espn_adp)}</span>
                              {p.adp_diff != null && Math.abs(p.adp_diff) > 5 && (
                                <span className={`text-xs font-bold tabular-nums ${p.adp_diff < 0 ? 'text-positive' : 'text-negative'}`}>
                                  {p.adp_diff > 0 ? '+' : ''}{Math.round(p.adp_diff)}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-fg">—</span>
                          )}
                        </td>

                        {/* NFBC ADP */}
                        <td className="px-2 py-[7px] text-center">
                          {p.fangraphs_adp != null ? (
                            <span className="text-xs text-fg-subtle tabular-nums">{Math.round(p.fangraphs_adp)}</span>
                          ) : (
                            <span className="text-xs text-fg">—</span>
                          )}
                        </td>

                        {/* Name */}
                        <td className="px-3 py-[7px]">
                          <Link href={`/player/${p.mlb_id}`} className="flex items-center gap-2 text-[13px] font-medium text-fg hover:text-white transition-colors group-hover:text-white">
                            <PlayerPhoto player={{ name: p.full_name, team: p.team, position: p.player_type === 'pitcher' ? 'P' : 'H' }} size="sm" />
                            {p.full_name}
                          </Link>
                        </td>

                        {/* Position */}
                        <td className="px-2 py-[7px] text-center">
                          {(() => {
                            const positions = getPositions(p)
                            return (
                              <span className={`text-xs font-bold ${posColors[positions[0]] || 'text-fg-subtle'}`}>
                                {positions.join(', ')}
                              </span>
                            )
                          })()}
                        </td>

                        {/* Team */}
                        <td className="px-3 py-[7px]">
                          <span className="text-[12px] text-fg-subtle">{p.team}</span>
                        </td>

                        {/* Total z-score */}
                        <td className="px-2 py-[7px] text-right">
                          <span className={`inline-flex items-center justify-end min-w-[3rem] px-2 py-[1px] rounded-sm text-[12px] font-bold tabular-nums ${zBg(p.total_zscore)}`}>
                            {fmtZ(p.total_zscore)}
                          </span>
                        </td>

                        {/* BAT X value */}
                        {showBatX && (() => {
                          const bx = batXData?.[p.mlb_id]
                          return (
                            <td className="px-2 py-[7px] text-right">
                              {bx ? (
                                <span className={`inline-block min-w-[3rem] px-2 py-[1px] rounded-sm text-[12px] font-bold tabular-nums ${zBg(bx.value)}`}>
                                  {fmtZ(bx.value)}
                                </span>
                              ) : <span className="text-xs text-fg">—</span>}
                            </td>
                          )
                        })()}

                        {/* Category z-scores — two-way players show values in both sections */}
                        {showHitterCats && (
                          (isHitter || [p.zscore_r, p.zscore_tb, p.zscore_rbi, p.zscore_sb, p.zscore_obp].some(v => v != null && v !== 0)) ? (
                            <>
                              <ZTd v={p.zscore_r} />
                              <ZTd v={p.zscore_tb} />
                              <ZTd v={p.zscore_rbi} />
                              <ZTd v={p.zscore_sb} />
                              <ZTd v={p.zscore_obp} />
                            </>
                          ) : (
                            <td colSpan={5} className="text-center text-fg text-xs">—</td>
                          )
                        )}
                        {showPitcherCats && (
                          (!isHitter || [p.zscore_k, p.zscore_qs, p.zscore_era, p.zscore_whip, p.zscore_svhd].some(v => v != null && v !== 0)) ? (
                            <>
                              <ZTd v={p.zscore_k} />
                              <ZTd v={p.zscore_qs} />
                              <ZTd v={p.zscore_era} />
                              <ZTd v={p.zscore_whip} />
                              <ZTd v={p.zscore_svhd} />
                            </>
                          ) : (
                            <td colSpan={5} className="text-center text-fg text-xs">—</td>
                          )
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {filtered.length === 0 && (
              <div className="text-center py-16 text-fg-subtle text-sm">No players found</div>
            )}
            {totalPages > 1 && (
              <div className="flex items-center justify-between px-3 py-2 border-t border-line text-sm">
                <button
                  onClick={() => setPage(p => Math.max(0, p - 1))}
                  disabled={page === 0}
                  className="min-h-10 px-3 rounded-sm text-sm font-semibold border border-line-strong text-fg-muted hover:bg-raised disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                >
                  &larr; Prev
                </button>
                <span className="text-fg-muted text-xs tabular-nums">
                  Page {page + 1} of {totalPages}
                  <span className="text-fg-subtle mx-2">&middot;</span>
                  {filtered.length.toLocaleString('en-US')} players
                </span>
                <button
                  onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                  disabled={page >= totalPages - 1}
                  className="min-h-10 px-3 rounded-sm text-sm font-semibold border border-line-strong text-fg-muted hover:bg-raised disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                >
                  Next &rarr;
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  )
}

function Th({ label, field, sortKey, sortAsc, onSort, left, sub, className = '' }: {
  label: string; field: SortKey; sortKey: SortKey; sortAsc: boolean;
  onSort: (k: SortKey) => void; left?: boolean; sub?: boolean; className?: string
}) {
  const active = sortKey === field
  return (
    <th
      className={`px-2 ${sub ? 'py-1' : 'py-2'} ${left ? 'text-left' : 'text-center'} text-xs font-semibold uppercase tracking-wider cursor-pointer select-none transition-colors whitespace-nowrap ${
        active ? 'text-accent-fg' : 'text-fg-subtle hover:text-fg-muted'
      } ${className}`}
      onClick={() => onSort(field)}
    >
      {label}
      {active && <span className="ml-1 text-xs">{sortAsc ? '\u25B2' : '\u25BC'}</span>}
    </th>
  )
}

function ZTd({ v }: { v?: number }) {
  if (v == null) return <td className="px-1 py-[7px] text-center text-fg text-xs">—</td>
  return (
    <td className="px-1 py-[7px] text-center">
      <span className={`inline-block min-w-[2.5rem] px-1 py-[1px] rounded-sm text-xs font-medium tabular-nums ${zBg(v)}`}>
        {fmtZ(v)}
      </span>
    </td>
  )
}
