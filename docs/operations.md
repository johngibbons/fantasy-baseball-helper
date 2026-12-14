# Operations

## Daily Breakout Sync

Schedule: **03:00 ET daily** (before the 04:00 ET ESPN waiver run).

The script runs three idempotent steps:
1. `sync_rolling_stats` — fetches 7/14/30-day game-log windows via pybaseball, upserts into `rolling_batting_stats` / `rolling_pitching_stats`.
2. `sync_statcast_data` — refreshes current-season Statcast (xwOBA, xERA, barrel%, whiff%, etc.).
3. `compute_skill_baselines` — joins current vs prior-season Statcast, computes per-player deltas, z-scores, and sustainability scores; writes to `statcast_baselines`.

Failures in one step don't block the others. Re-running on the same day overwrites existing rows.

Skip individual steps with `--skip-rolling`, `--skip-statcast`, `--skip-baselines` (useful for ad-hoc reruns).

### Railway production setup

Run as a dedicated cron service in the `brave-vibrancy` project. The Railway CLI can't fully configure a cron schedule today (the dashboard is required for the schedule field), so the setup is a one-time dashboard task.

1. **Create the service.** Dashboard → `brave-vibrancy` → "+ New" → "Empty Service" → name: `breakout-sync`.
2. **Connect the source.** Settings → Source → GitHub repo `johngibbons/fantasy-baseball-helper`, branch `main`. Use the same Dockerfile / Nixpacks build as the main service.
3. **Set the start command.** Settings → Deploy → Custom Start Command:
   ```
   python -m backend.scripts.daily_breakout_sync
   ```
   With no `--season`, it syncs the current season (`SEASON`, else
   `backend/season.py`). A service created before the 2027 rollover may still
   pass `--season 2026`; drop the flag so it follows the season.
4. **Set the cron schedule.** Settings → Cron Schedule:
   ```
   0 7 * * *
   ```
   (07:00 UTC = 03:00 ET, before the 04:00 ET ESPN waiver run.)
5. **Wire up the database.** Variables → Add reference variable → `DATABASE_URL` from the Postgres plugin.

Once configured, Railway runs the service on schedule. Logs land in the service's deploy log.

### Local / ad-hoc run

```bash
DATABASE_URL="$RAILWAY_PUBLIC_DB_URL" \
  .venv/bin/python -m backend.scripts.daily_breakout_sync
```

Use the public proxy URL (`crossover.proxy.rlwy.net:...`), not the internal hostname, when running outside Railway's network.

## Draft Day Checklist

The 2026 retrospective could not use the board the draft actually ran on. The
`rankings` and `projections` tables are unique per player-season, so every
refresh overwrites them in place; by mid-season they held rest-of-season
projections, and the preseason board was gone. The baseline had to be
reconstructed from committed CSVs instead.

Three steps stop that happening again. Do them on draft day.

**1. Snapshot the board before the draft starts.**

```bash
DATABASE_URL="$RAILWAY_PUBLIC_DB_URL" \
  .venv/bin/python -m backend.scripts.retro_snapshot \
    --season 2027 --create-label preseason-2027
```

Or hit the API: `POST /api/v2/snapshots?label=preseason-2027&season=2027`.

Named snapshots are never pruned. Automatic ones (`auto-YYYY-MM-DD`) are taken
before every projection refresh as a safety net, but they expire after ~400
days and should not be relied on for a preseason baseline.

**2. Save the ADP export with a dated filename.**

`rankings.espn_adp` is refreshed from ESPN's live API all season, so it stops
being draft-day ADP within days. The CSV export at the repo root is the only
record of what the board showed on the day. Keep it as
`espn_adp_500_2027-03-DD.csv` rather than overwriting the previous one.

**3. Snapshot the completed draft immediately afterwards.**

```bash
.venv/bin/python -m backend.scripts.retro_snapshot --season 2027
```

This writes `backend/data/fixtures/retro_2027/draft_state_2027.json` from
production. The draft lives in a single overwritable `draft_state` row; if the
board is ever re-seeded it is unrecoverable. Commit the fixture.

Note when reading that file: `state["picks"]` is a Map dumped to an array
(mlb_id → teamId), so its array positions are insertion order, **not** pick
numbers. Only `pickLog[].pickIndex` and keeper round costs are authoritative
for ordering — see `build_draft_board` in `backend/analysis/retro/draft_replay.py`.

## Season Rollover

Once a year, after the fantasy playoffs, the app moves to the next season.
The current season is set in one place per language:

| Side | Constant | Override |
|---|---|---|
| Backend | `backend/season.py` → `CURRENT_SEASON` | `SEASON` |
| Frontend | `src/lib/season.ts` → `CURRENT_SEASON` | `NEXT_PUBLIC_SEASON` (build time) |

Keep the two equal. The frontend passes its season to most backend calls, but
the backend's startup recalculation uses its own, so a mismatch shows up as an
empty draft board or rankings page.

**1. Bump the season.** Change both constants, or set both variables on every
Railway service (web, backend, `breakout-sync`). If a service sets `SEASON`
explicitly, the variable wins over the code.

**2. Nothing season-specific carries over on its own.** Each of these is keyed
by season and starts empty (or with a placeholder) for a new one:

| Data | Where | Until filled in |
|---|---|---|
| Draft and keeper state | `draft_state` / `keepers_state` rows; browser `localStorage` keys end in `_<season>` | Empty board and keeper page |
| Default draft order | `DEFAULT_DRAFT_ORDERS` in `src/lib/draft-order.ts` — reverse of the previous season's final rank (playoffs included); 2027 is set | Team-ID order; set it in the draft-order editor |
| Traded picks for the coming draft | `DEFAULT_PICK_TRADES` in `src/lib/draft-order.ts` — from the league's trade sheet; 2027 is set | None; the keeper lab sees only trades entered on the draft board |
| My keeper-eligible roster | `DEFAULT_ROSTERS` in `src/app/keepers/page.tsx` | Empty; enter it on the keepers page |
| League matchup schedule | `MATCHUP_SCHEDULES` in `src/lib/matchup-schedule.ts` | Mon–Sun weeks; start/sit preview reports the period as unknown |
| Regular-season dates | `KNOWN_REGULAR_SEASONS` in `src/lib/mlb-schedule.ts` | Fetched from MLB's seasons endpoint |
| Draft seeding (order, keepers, pick trades) | `backend/data/seed_draft_order.py` | `POST /api/draft/reseed` refuses other seasons |

The matchup schedule comes from the ESPN league settings page once the league
is renewed for the new season.

**3. Load the new season's data.** Run the sync for the new season, which also
pulls the previous season's stats:

```bash
DATABASE_URL="$RAILWAY_PUBLIC_DB_URL" \
  .venv/bin/python -m backend.data.sync
```

Projections arrive over the winter (Steamer first, then ZiPS, then THE BAT X
and ATC in February); re-run `--fetch-projections` as each one lands.
`POST /api/projections/refresh` does the same from the API. Rankings are built
from one source, never a blend: ATC, or until ATC publishes the season, the
first of THE BAT X, Steamer and ZiPS that has it. `GET /api/rankings/source`
says which; the board moves to ATC on the first recalculation after ATC lands.
Check an interim board looks like the new season (rookies present, last
season's departures gone) before trusting it.

Until mid-March of the new season, a fetched projection must look like a full
season (50+ hitters at 400+ PA, 20+ pitchers at 100+ IP) or it is not stored
and the fetch falls back to the next source. FanGraphs' rest-of-season types
can serve the leftovers of the season just finished; see
`_check_full_season_projection` in `backend/data/projections.py`.

**4. Connect the renewed ESPN league.** League records are per season
(`espn_<id>_<season>`); the in-season tools need the new season's league once
ESPN has rolled it over.


## Keeper Lab

`/keepers/lab` (Next route `POST /api/keepers/lab`, backend
`POST /api/keepers/lab` in `backend/api/keeper_lab.py`) prices every rostered
player's keeper cost, picks each team's best four keepers, lists rivals'
players worth trading for, and values a proposed trade of players and picks.

**Inputs.**

- **Rosters:** from ESPN for the current season once the league is renewed
  and rosters are filled, else last season's final rosters. Needs the league's
  ESPN credentials (Settings).
- **Keeper status:** each player's prior draft round and seasons kept, from
  `prior_statuses()` in `backend/keepers/history.py`. Only the 2026 record
  (`backend/data/fixtures/retro_2026/draft_state_2026.json` plus the keeper
  year labels in `seed_draft_order.py`) is wired up. Before the 2028 keeper
  season, add the 2027 draft and keepers the same way.
- **Draft order:** from the current season's draft board if its order
  covers the league's teams, else `DEFAULT_DRAFT_ORDERS`.
- **Pick trades:** `DEFAULT_PICK_TRADES` in `src/lib/draft-order.ts` (the
  league's trade sheet; 2027 holds the 16 picks traded during 2026), then
  any recorded on the draft board, so a later trade of the same pick wins.
  **Add every trade of a coming-season pick there before running the lab**
  (or on the draft board): picks move, each team's last round (what an
  undrafted keeper costs) changes, and the 25-pick cap applies. The lab page
  shows how many traded picks it used. A page already open keeps the inputs
  of its last run; press Refresh to pick up new trades.
- **Board:** the current season's rankings, on the interim source until ATC
  publishes (the page flags an interim board). With no rankings yet the
  backend answers 409.

**Rules applied** (`backend/keepers/rules.py`; see the 2027 plan's Settled
section):

- Costs escalate five rounds a season, floored at R1; a player can be kept
  for three seasons.
- An undrafted player costs the team's last owned round.
- A team holds at most 25 picks; a team with fewer gets supplemental picks
  after R25.
- Two keepers can't share a pick, so the later one moves to the next earlier
  free pick.

Two cases the league hasn't ruled on are assumed:

- A player drafted in a supplemental round is priced as undrafted.
- A keeper whose round's pick was traded away moves to an earlier pick.

**Values** are SGP above replacement on the board. A keeper's surplus is its
value less what its pick would draft. Our picks use a curve from simulated
drafts (rivals pick by ADP with noise, we pick best on our board). Rivals'
picks use the board's mean value per round. Future is the option value of
keeping the player again, from the measured year-to-year persistence of
player value. The page's "This season only" switch drops it.
