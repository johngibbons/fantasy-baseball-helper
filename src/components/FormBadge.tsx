'use client'

import { ArrowRight, Flame, Snowflake, TrendingUp, type LucideIcon } from 'lucide-react'
import InfoTip from '@/components/InfoTip'
import { FORM_COPY } from '@/lib/waiver-symbol-copy'

interface Props {
  // Either an OPS-style delta (positive = hotter) or already-computed level
  delta?: number | null
  level?: 'hot' | 'cool' | 'cold' | 'neutral' | null
  tooltip?: string
}

type Level = 'hot' | 'cool' | 'cold' | 'neutral'

function levelFromDelta(d: number): Level {
  if (d >= 0.080) return 'hot'
  if (d >= 0.020) return 'cool'
  if (d <= -0.080) return 'cold'
  return 'neutral'
}

const styles: Record<Level, string> = {
  hot:     'bg-positive-soft text-positive',
  cool:    'bg-positive-soft text-positive',
  neutral: 'bg-raised text-fg-muted',
  cold:    'bg-negative-soft text-negative',
}

const icons: Record<Level, LucideIcon> = {
  hot:     Flame,
  cool:    TrendingUp,
  neutral: ArrowRight,
  cold:    Snowflake,
}

const names: Record<Level, string> = {
  hot: 'Hot',
  cool: 'Warming',
  neutral: 'Steady',
  cold: 'Cold',
}

export default function FormBadge({ delta, level, tooltip }: Props) {
  const lvl: Level | null =
    level ?? (delta != null ? levelFromDelta(delta) : null)
  if (!lvl) return null
  return (
    <InfoTip content={tooltip ?? FORM_COPY[lvl]}>
      <span
        className={`inline-flex items-center justify-center size-6 rounded-sm align-middle ${styles[lvl]}`}
        role="img"
        aria-label={names[lvl]}
      >
        {(() => { const Icon = icons[lvl]; return <Icon className="size-4" strokeWidth={2} aria-hidden /> })()}
      </span>
    </InfoTip>
  )
}
