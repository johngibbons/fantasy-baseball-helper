// ── The fantasy season the app is working on ──
//
// Projections, rankings, the draft board, keepers and the in-season tools all
// default to CURRENT_SEASON. Roll it forward once a year, after the fantasy
// playoffs, when work turns to the next draft. Set NEXT_PUBLIC_SEASON to
// override it without a code change (Next inlines it at build time, so a
// change needs a rebuild).
//
// The backend has its own copy in backend/season.py (SEASON). The two must
// agree: most backend calls receive this season, but the backend's startup
// recalculation uses its own.
//
// Season-specific data is keyed by season where it lives (the matchup
// schedule, the draft and keeper state on the server and in localStorage), so
// changing this never relabels one season's data as another's.

export const DEFAULT_SEASON = 2027

export function parseSeason(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_SEASON
  const season = Number(raw.trim())
  if (!Number.isInteger(season) || season < 2000 || season > 2100) {
    throw new Error(`NEXT_PUBLIC_SEASON must be a year, got ${JSON.stringify(raw)}`)
  }
  return season
}

export const CURRENT_SEASON: number = parseSeason(process.env.NEXT_PUBLIC_SEASON)

/**
 * The last full season of real stats before CURRENT_SEASON: what preseason
 * projections and the Statcast profile are built on.
 */
export const PREVIOUS_SEASON: number = CURRENT_SEASON - 1

/**
 * A localStorage key scoped to a season, so state saved while working on one
 * season is never loaded as another's.
 */
export function seasonStorageKey(name: string, season: number = CURRENT_SEASON): string {
  return `${name}_${season}`
}
