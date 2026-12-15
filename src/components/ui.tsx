import type { ReactNode } from 'react'
import { AlertCircle, ArrowDownRight, ArrowUpRight, Inbox, Loader2 } from 'lucide-react'

/** Page title, one-line description and the page's actions, aligned to the page edge. */
export function PageHeader({ title, description, actions }: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
}) {
  return (
    <header className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="page-title">{title}</h1>
        {description && <p className="page-lede">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}

/** Key metric: large value, small muted label, optional delta with arrow and colour. */
export function StatCard({ label, value, unit, delta, deltaLabel, hint }: {
  label: ReactNode
  value: ReactNode
  unit?: ReactNode
  delta?: number | null
  deltaLabel?: ReactNode
  hint?: ReactNode
}) {
  const up = delta != null && delta > 0
  const down = delta != null && delta < 0
  return (
    <div className="card p-4">
      <div className="stat-label">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="stat-value">{value}</span>
        {unit && <span className="text-sm text-fg-subtle">{unit}</span>}
      </div>
      {delta != null && (
        <div className={`mt-1 inline-flex items-center gap-1 text-xs font-medium tabular ${up ? 'text-positive' : down ? 'text-negative' : 'text-fg-subtle'}`}>
          {up && <ArrowUpRight className="size-4" aria-hidden />}
          {down && <ArrowDownRight className="size-4" aria-hidden />}
          <span>{up ? '+' : ''}{delta}</span>
          {deltaLabel && <span className="text-fg-subtle">{deltaLabel}</span>}
        </div>
      )}
      {hint && <div className="mt-1 text-xs text-fg-subtle">{hint}</div>}
    </div>
  )
}

export function LoadingState({ label = 'Loading…' }: { label?: ReactNode }) {
  return (
    <div className="state" role="status" aria-live="polite">
      <Loader2 className="size-6 animate-spin text-fg-subtle" aria-hidden />
      <span>{label}</span>
    </div>
  )
}

export function EmptyState({ title, children, action }: {
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="state">
      <Inbox className="size-6 text-fg-subtle" aria-hidden />
      <div className="state-title">{title}</div>
      {children && <div className="prose-width">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

export function ErrorState({ title = 'Something went wrong', children, action }: {
  title?: ReactNode
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="state" role="alert">
      <AlertCircle className="size-6 text-negative" aria-hidden />
      <div className="state-title">{title}</div>
      {children && <div className="prose-width">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

const nf = new Intl.NumberFormat('en-US')
/** 9343 → "9,343" */
export function fmtInt(n: number | null | undefined): string {
  return n == null ? '—' : nf.format(Math.round(n))
}
