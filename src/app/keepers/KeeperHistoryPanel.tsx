'use client'

import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { getKeeperHistory } from '@/lib/draft-history'
import { PlayerPhoto } from '@/components/PlayerPhoto'

/** Every player kept two or more seasons, with the round paid each year. */
export default function KeeperHistoryPanel() {
  const [expanded, setExpanded] = useState(false)
  const histories = useMemo(() => getKeeperHistory(), [])
  // "Active" means kept in the most recent keeper season on record, so the
  // badge stays right between seasons, before new keepers are declared.
  const latestKeeperYear = useMemo(
    () => Math.max(0, ...histories.flatMap(h => h.entries.map(e => e.year))),
    [histories],
  )
  const multiYear = histories.filter(h => h.entries.length >= 2)
  const display = expanded ? multiYear : multiYear.slice(0, 8)

  return (
    <div className="bg-surface rounded-lg border border-line p-4">
      <button
        onClick={() => setExpanded(e => !e)}
        className="w-full min-h-10 flex items-center justify-between mb-2"
        aria-expanded={expanded}
      >
        <h3 className="eyebrow">
          Keeper History
        </h3>
        <span className="inline-flex items-center gap-1 text-sm text-fg-subtle">
          {expanded ? 'Less' : `${multiYear.length} keepers`}
          <ChevronDown className={`size-4 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden />
        </span>
      </button>
      <ul className="divide-y divide-line">
        {display.map((h) => {
          const lastEntry = h.entries[h.entries.length - 1]
          const isActive = lastEntry.year >= latestKeeperYear
          return (
            <li key={h.playerName} className="py-3 first:pt-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <PlayerPhoto player={{ name: h.playerName }} size="sm" />
                <span className="text-sm font-semibold text-fg">{h.playerName}</span>
                {isActive && <span className="badge bg-positive-soft text-positive">Active</span>}
                <span className="text-sm text-fg-subtle">{h.entries[0].manager}</span>
              </div>
              <ol className="mt-2 flex flex-wrap items-center gap-x-1 gap-y-2 text-xs" aria-label={`${h.playerName} keeper rounds by year`}>
                {h.entries.map((e, i) => (
                  <li key={i} className="flex items-center gap-1 whitespace-nowrap">
                    {i > 0 && <ChevronRight className="size-3 text-fg-subtle" aria-hidden />}
                    <span className={`rounded-sm px-2 py-1 tabular ${
                      e.year >= latestKeeperYear ? 'bg-positive-soft text-positive' : 'bg-raised text-fg-muted'
                    }`}>
                      Rd {e.roundCost} <span className="text-fg-subtle">&rsquo;{String(e.year).slice(2)}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </li>
          )
        })}
      </ul>
      {multiYear.length > 8 && (
        <button
          onClick={() => setExpanded(e => !e)}
          className="btn btn-ghost btn-sm mt-2 w-full"
        >
          {expanded ? 'Show less' : `Show all ${multiYear.length} keepers`}
        </button>
      )}
    </div>
  )
}
