from __future__ import annotations

"""SGP (Standings Gain Points) valuation engine for fantasy baseball.

Uses historical league standings to compute SGP denominators — the average
gap between adjacent teams in each category — then values each player's
projected stats by how many standings points they contribute.

Falls back to estimated denominators if no league standings data is loaded.

League categories:
  Hitting: R, TB, RBI, SB, OBP
  Pitching (SP pool): K, QS, ERA, WHIP
  Pitching (RP pool): K, SVHD, ERA, WHIP
"""

import logging
from collections import defaultdict
from dataclasses import dataclass, field
import numpy as np
from backend.database import get_connection
from backend.season import CURRENT_SEASON

logger = logging.getLogger(__name__)

# Playing time confidence thresholds — players below these get a linear discount
# to account for the risk that projected playing time doesn't materialize
FULL_CREDIT_PA = 500   # hitters at or above this PA get no discount
FULL_CREDIT_IP_SP = 140  # SP at or above this IP get no discount
FULL_CREDIT_IP_RP = 50   # RP at or above this IP get no discount

# Pitcher role classification
SP_POSITIONS = {"SP"}
RP_POSITIONS = {"RP", "CP"}

# League configuration — determines replacement-level depth
NUM_TEAMS = 10
HITTER_SLOTS = {"C": 1, "1B": 1, "2B": 1, "3B": 1, "SS": 1, "OF": 3, "UTIL": 2}
PITCHER_SLOTS = {"SP": 3, "RP": 2, "P": 2}  # P slots can be filled by SP or RP

# Map player positions → roster slot they compete for
POSITION_TO_SLOT = {
    "C": "C", "1B": "1B", "2B": "2B", "3B": "3B", "SS": "SS",
    "OF": "OF", "LF": "OF", "CF": "OF", "RF": "OF",
    "DH": "UTIL",
}

# ── H2H Category Correlation Weights ──
#
# In H2H categories, correlated stats (R/TB/RBI, ERA/WHIP) provide overlapping
# information — winning one strongly predicts winning the others in the same
# matchup.  Independent categories (SB, SVHD) provide unique win chances.
#
# Derivation: from approximate weekly correlation matrices, each category's
# "independence score" = 1 - avg|correlation| with other categories, then
# normalized so weights sum to N_categories and dampened by blending 60/40
# with equal weights to keep adjustments moderate.
#
# Approximate weekly hitting correlations used:
#   R-TB: .65, R-RBI: .60, R-OBP: .40, R-SB: .15
#   TB-RBI: .70, TB-OBP: .30, TB-SB: -.05
#   RBI-OBP: .25, RBI-SB: -.05, OBP-SB: .10
#
# Approximate weekly pitching correlations used:
#   K-QS: .30, K-ERA: .35, K-WHIP: .30, K-SVHD: .00
#   QS-ERA: .55, QS-WHIP: .45, QS-SVHD: -.10
#   ERA-WHIP: .70, ERA-SVHD: .05, WHIP-SVHD: .05
#
# Net effect: SB and SVHD get ~15% boost (independent categories),
# R/TB/RBI get ~4-8% discount, ERA/WHIP get a softened ~3-5% discount.
# The pitcher discount is intentionally lighter than the hitting cluster
# discount because pitchers already face a structural disadvantage from
# contributing to only 4 of 5 pitching categories per player.
#
# Measured since, on league 77166 (fixtures/category_weights_<season>.json):
# 2025 and 2026 agree, and several correlations above are off (K-QS ~.64,
# K-ERA ~.10). Weights derived the same way differ from these by up to 0.09,
# yet swapping them in ranked 2026 pitchers slightly worse, even scored on a
# target built with the measured weights. Kept as shipped; see the category
# weights section of RETROSPECTIVE_2026.md.
H2H_CATEGORY_WEIGHTS = {
    # Hitting — R/TB/RBI cluster discounted, SB boosted
    "R": 0.92, "TB": 0.95, "RBI": 0.96, "SB": 1.15, "OBP": 1.02,
    # Pitching — ERA/WHIP softened discount, SVHD boosted
    "K": 1.02, "QS": 0.98, "ERA": 0.95, "WHIP": 0.97, "SVHD": 1.14,
}


# Streaming constraint bonus (SP only) — see _compute_pitcher_pool_zscores.
STREAM_BONUS = 0.70
STREAM_ERA_THRESHOLD = 4.00
STREAM_WHIP_THRESHOLD = 1.25

# Individual pitchers contribute to 4 categories vs 5 for hitters; 5/4 corrects
# the structural gap before cross-position ranking.
PITCHER_CATEGORY_NORMALIZER = 5 / 4  # 1.25


@dataclass(frozen=True)
class ValuationConfig:
    """Tunables of the SGP valuation model, injectable for analysis.

    Every default reproduces the shipped board exactly — `ValuationConfig()` is
    the production model. The knobs exist so the season retrospective can hold
    the projection source fixed and vary one assumption at a time
    (backend/analysis/retro/), and so ex-post valuations can turn off the
    forward-looking playing-time discount, which is meaningless once the
    playing time is a known fact rather than a risk.

    sgp_denominators: pin the standings-gap denominators instead of deriving
        them from league_season_totals. Required whenever two boards must be
        on the same scale — adding a season to that table silently rescales
        every valuation in the app.
    """

    sgp_denominators: dict[str, float] | None = None
    category_weights: dict[str, float] = field(
        default_factory=lambda: dict(H2H_CATEGORY_WEIGHTS)
    )
    full_credit_pa: float = FULL_CREDIT_PA
    full_credit_ip_sp: float = FULL_CREDIT_IP_SP
    full_credit_ip_rp: float = FULL_CREDIT_IP_RP
    apply_playing_time_discount: bool = True
    apply_replacement: bool = True
    streaming_bonus: float = STREAM_BONUS
    streaming_era_threshold: float = STREAM_ERA_THRESHOLD
    streaming_whip_threshold: float = STREAM_WHIP_THRESHOLD
    pitcher_normalizer: float = PITCHER_CATEGORY_NORMALIZER
    # Calibration shrinkage, applied per pool. 1.0 is off and reproduces the
    # shipped board exactly; see `shrink_toward_mean` for what the numbers mean
    # and RETROSPECTIVE_MULTISEASON.md for where they come from.
    hitter_shrinkage: float = 1.0
    pitcher_shrinkage: float = 1.0


DEFAULT_CONFIG = ValuationConfig()


def _resolve_config(config: ValuationConfig | None) -> ValuationConfig:
    return config if config is not None else DEFAULT_CONFIG


def _resolve_denominators(
    config: ValuationConfig, categories: list[str]
) -> dict[str, float]:
    """Use pinned denominators when supplied, else derive from league history."""
    if config.sgp_denominators is not None:
        missing = [c for c in categories if c not in config.sgp_denominators]
        if missing:
            raise ValueError(
                f"Pinned sgp_denominators is missing categories: {missing}"
            )
        return config.sgp_denominators
    return _compute_sgp_denominators(categories)


# Calibration slopes measured by regressing realized value on projected value.
# A slope below 1 means the board spreads players further apart than the season
# does, and the correction is to pull values back toward the pool mean by that
# factor.
#
# **Both must come from the same board measurement.** What moves hitters
# against pitchers on the combined board is the *ratio* of the two factors, not
# either one alone, so mixing a hitter slope measured on one projection model
# with a pitcher slope from another makes that ratio an artifact of the
# difference between the models. Pairing the trend model's hitter slope (0.885)
# with THE BAT X's pitcher slope (0.722 at 77% of 2026) gave a ratio of 1.22
# and moved 13 pitchers out of the top 100; the two values measured on the same
# board at that point gave 1.05 and moved 3. The second is a calibration
# correction; the first is mostly a comparison of two forecasters.
#
# So these are both THE BAT X over the full 2026 season -- the only pair
# measured on one board. On final numbers the pools are equally over-dispersed
# (ratio 1.00), so per-pool factors no longer rebalance hitters against
# pitchers. The 2013-2025 multi-season work still shows pitchers below 1 in 11
# of 11 seasons on an unrelated model, with hitters weaker and less stable;
# that is evidence about the numbers, not a source for them.
RECOMMENDED_PITCHER_SHRINKAGE = 0.748
RECOMMENDED_HITTER_SHRINKAGE = 0.745


def shrink_toward_mean(results: list[dict], factor: float,
                       key: str = "total_zscore") -> None:
    """Pull each value toward the pool mean by `factor`, in place.

        adjusted = mean + factor * (value - mean)

    The board is over-dispersed: regressing realized value on projected value
    gives a slope below 1, so the spread between players is wider than the
    season delivers. This is the correction, and `factor` is that slope.

    **This does not change the order within a pool.** The transform is
    monotonic, so hitters rank against hitters exactly as before. What it
    changes is the scale, and therefore:

      - how hitters interleave with pitchers on the combined board, which is
        the point of applying it per pool -- on the trend model pitchers
        over-disperse markedly more than hitters, though on THE BAT X 2026 the
        two pools match;
      - the size of every value *difference*, which is what keeper surplus,
        VONA and urgency are computed from.

    Evidence for the factors differs sharply by pool, and the defaults in
    `ValuationConfig` are 1.0 -- off -- so this never changes a board unless a
    caller asks for it:

      Pitchers: 0.748 measured on THE BAT X over the full 2026 season, and
        0.699 pooled over 2013-2025 on a completely unrelated projection model,
        below 1 in every one of eleven seasons. Two independent forecasters
        agreeing that closely points at the valuation engine rather than the
        source.

      Hitters: 0.745 on THE BAT X in 2026, but 0.885 over 2013-2025 on the
        trend model, and above 1.0 in two of those seasons. The effect is real
        on average and weaker on that model, and a factor chosen from one
        source may not transfer. Apply cautiously.

    Both factors must be measured on the same board -- see the comment on
    RECOMMENDED_PITCHER_SHRINKAGE for why mixing sources corrupts the ratio
    that does the work.
    """
    if factor == 1.0 or not results:
        return
    mean = sum(float(r[key]) for r in results) / len(results)
    for row in results:
        row[key] = round(mean + factor * (float(row[key]) - mean), 3)


def _classify_pitcher(position: str, proj_ip: float, proj_qs: float) -> str:
    """Classify a pitcher as SP or RP based on position and stats."""
    if position in SP_POSITIONS:
        return "SP"
    if position in RP_POSITIONS:
        return "RP"
    # Ambiguous positions (P, TWP): use stats to decide
    if proj_qs > 0 or proj_ip >= 80:
        return "SP"
    return "RP"


def _zscore(values: np.ndarray) -> np.ndarray:
    """Calculate z-scores for an array. Returns 0 for constant arrays."""
    std = np.std(values)
    if std == 0:
        return np.zeros_like(values)
    return (values - np.mean(values)) / std


# Categories where lower is better (inverted for SGP)
_INVERTED_CATEGORIES = {"ERA", "WHIP"}

# Column name mapping: category name → league_season_totals column
_CATEGORY_TO_COLUMN = {
    "R": "team_r", "TB": "team_tb", "RBI": "team_rbi", "SB": "team_sb",
    "OBP": "team_obp", "K": "team_k", "QS": "team_qs",
    "ERA": "team_era", "WHIP": "team_whip", "SVHD": "team_svhd",
}


def _eligible_slots(eligible_positions: str, primary_position: str) -> list[str]:
    """Convert ESPN eligible positions string to roster slots.

    Args:
        eligible_positions: Slash-separated positions like "2B/3B/SS/OF" or None.
        primary_position: Fallback primary position.

    Returns:
        List of unique roster slots (e.g. ["2B", "3B", "SS", "OF", "UTIL"]).
    """
    if eligible_positions:
        positions = [p.strip() for p in eligible_positions.split("/")]
    else:
        positions = [primary_position]

    # Deduplicate while preserving the order the positions were listed in.
    # This used to build a set and return list(set(...)), whose iteration order
    # varies with PYTHONHASHSEED between processes. Callers below break ties
    # by list position, so that made replacement levels — and therefore every
    # hitter's value and the whole board ordering — differ run to run on
    # identical data. See test_eligible_slots_order_is_deterministic.
    slots: list[str] = []
    for pos in positions:
        slot = POSITION_TO_SLOT.get(pos)
        if slot and slot not in slots:
            slots.append(slot)
    # Every hitter can fill UTIL, and it is always the last resort.
    if "UTIL" not in slots:
        slots.append("UTIL")
    return slots


def _slot_priority(slot: str) -> tuple[int, str]:
    """Deterministic tie-break between equally attractive slots.

    Scarcer slots (fewer roster spots league-wide) win, then the slot name.
    Used so that a tie never resolves by list order, which is what allowed
    hash-seed variation to reach the replacement levels in the first place.
    """
    return (HITTER_SLOTS.get(slot, 99), slot)


def _best_slot(eligible_positions: str, primary_position: str,
               replacement_levels: dict[str, float]) -> str:
    """Find the roster slot with the lowest replacement level from eligible positions.

    Lower replacement level = scarcer position = more value above replacement.

    Args:
        eligible_positions: Slash-separated positions like "C/1B/DH" or None.
        primary_position: Fallback primary position.
        replacement_levels: {slot: replacement_value} mapping.

    Returns:
        The best slot string.
    """
    slots = _eligible_slots(eligible_positions, primary_position)
    if not slots:
        return POSITION_TO_SLOT.get(primary_position, "UTIL")

    return min(slots, key=lambda s: (replacement_levels.get(s, 0.0),
                                     _slot_priority(s)))


def _compute_sgp_denominators(categories: list[str]) -> dict[str, float]:
    """Compute SGP denominators from historical league standings data.

    For each category and season, sorts team values and computes the average
    gap between adjacent teams: (best - worst) / (num_teams - 1).
    Averages across seasons if multiple years are available.

    Falls back to hardcoded estimates if no historical data exists.

    Args:
        categories: List of category names (e.g. ["R", "TB", "RBI", "SB", "OBP"])

    Returns:
        {category: sgp_denominator} mapping.
    """
    conn = get_connection()
    rows = conn.execute("SELECT * FROM league_season_totals").fetchall()
    conn.close()

    if not rows:
        # Fallback denominators estimated from typical 10-team H2H league
        fallback = {
            "R": 19.0, "TB": 55.0, "RBI": 20.0, "SB": 8.0, "OBP": 0.0036,
            "K": 84.0, "QS": 7.0, "ERA": 0.061, "WHIP": 0.012, "SVHD": 7.0,
        }
        result = {cat: fallback.get(cat, 1.0) for cat in categories}
        logger.warning(f"No league standings data — using fallback SGP denominators: {result}")
        return result

    # Group by season
    by_season: dict[int, list] = defaultdict(list)
    for row in rows:
        by_season[row["season"]].append(row)

    # Compute per-season denominators, then average across seasons
    season_denoms: dict[str, list[float]] = defaultdict(list)
    for season, team_rows in sorted(by_season.items()):
        n_teams = len(team_rows)
        if n_teams < 2:
            continue
        for cat in categories:
            col = _CATEGORY_TO_COLUMN.get(cat)
            if not col:
                continue
            values = sorted([row[col] or 0 for row in team_rows])
            # For inverted categories, the "best" is lowest, but the gap
            # calculation is the same: range / (n-1)
            denom = (values[-1] - values[0]) / (n_teams - 1)
            if denom > 0:
                season_denoms[cat].append(denom)

    result = {}
    fallback = {
        "R": 19.0, "TB": 55.0, "RBI": 20.0, "SB": 8.0, "OBP": 0.0036,
        "K": 84.0, "QS": 7.0, "ERA": 0.061, "WHIP": 0.012, "SVHD": 7.0,
    }
    for cat in categories:
        if season_denoms.get(cat):
            result[cat] = sum(season_denoms[cat]) / len(season_denoms[cat])
        else:
            result[cat] = fallback.get(cat, 1.0)

    logger.info(f"SGP denominators: {', '.join(f'{k}={v:.4f}' for k, v in result.items())}")
    return result


def _compute_hitter_replacement_levels(results: list[dict]) -> dict[str, float]:
    """Compute replacement-level z-scores per hitter roster slot.

    Uses a greedy draft simulation that considers multi-position eligibility:
    players are assigned (best-first) to their scarcest eligible slot.  This
    avoids the old approach of grouping by primary position only, which made
    thin positions (C, SS) look artificially scarce by ignoring multi-eligible
    players who could fill those slots.

    A hitter baseline from total hitter demand acts as a floor — no
    position's replacement level can be lower than the overall baseline.

    Returns:
        {slot: replacement_z} mapping.
    """
    all_zscores = sorted(
        [p["total_zscore"] for p in results], reverse=True
    )

    # Hitter baseline: the (total_hitter_demand)th best hitter overall
    total_demand = sum(HITTER_SLOTS.values()) * NUM_TEAMS
    hitter_baseline = (
        all_zscores[total_demand - 1]
        if len(all_zscores) >= total_demand
        else all_zscores[-1]
    )

    # Greedy assignment: best players first, each assigned to their scarcest
    # eligible slot.  Mirrors how a rational draft actually fills rosters.
    remaining = {slot: count * NUM_TEAMS for slot, count in HITTER_SLOTS.items()}
    last_assigned: dict[str, float] = {}

    sorted_players = sorted(results, key=lambda p: p["total_zscore"], reverse=True)
    for p in sorted_players:
        eligible = _eligible_slots(p.get("eligible_positions"), p["primary_position"])

        # Try specific slots first (not UTIL) — pick the scarcest one
        specific = [s for s in eligible if s != "UTIL" and remaining.get(s, 0) > 0]
        if specific:
            chosen = min(specific, key=lambda s: (remaining[s], _slot_priority(s)))
            remaining[chosen] -= 1
            last_assigned[chosen] = p["total_zscore"]
        elif remaining.get("UTIL", 0) > 0:
            remaining["UTIL"] -= 1
            last_assigned["UTIL"] = p["total_zscore"]
        # else: player is below replacement for all positions

    # Replacement level = last player assigned to each slot, floored by baseline
    replacement = {}
    for slot in HITTER_SLOTS:
        if slot in last_assigned:
            replacement[slot] = max(last_assigned[slot], hitter_baseline)
        else:
            replacement[slot] = hitter_baseline

    parts = ", ".join(f"{s}: {z:+.2f}" for s, z in sorted(replacement.items()))
    logger.info(f"Hitter replacement levels: {parts} (baseline: {hitter_baseline:+.2f})")
    return replacement


def _compute_pitcher_replacement_levels(
    sp_results: list[dict], rp_results: list[dict]
) -> dict[str, float]:
    """Compute replacement-level z-scores per pitcher roster slot.

    Handles flex P slots (fillable by SP or RP) using a pitcher baseline
    floor, mirroring how UTIL works for hitters.

    SP replacement = rank (SP_slots × teams) among SP pool, floored by baseline
    RP replacement = rank (RP_slots × teams) among RP pool, floored by baseline
    Pitcher baseline = rank (total_pitcher_demand) across all pitchers

    Returns:
        {"SP": replacement_z, "RP": replacement_z} mapping.
    """
    sp_zscores = sorted([r["total_zscore"] for r in sp_results], reverse=True)
    rp_zscores = sorted([r["total_zscore"] for r in rp_results], reverse=True)
    all_zscores = sorted(sp_zscores + rp_zscores, reverse=True)

    # Pitcher baseline: total pitcher demand across all slots (SP + RP + P)
    total_demand = sum(PITCHER_SLOTS.values()) * NUM_TEAMS
    pitcher_baseline = (
        all_zscores[total_demand - 1]
        if len(all_zscores) >= total_demand
        else all_zscores[-1] if all_zscores else 0.0
    )

    replacement = {}

    # SP replacement (floored by pitcher baseline)
    sp_demand = PITCHER_SLOTS.get("SP", 0) * NUM_TEAMS
    if sp_demand > 0 and len(sp_zscores) >= sp_demand:
        replacement["SP"] = max(sp_zscores[sp_demand - 1], pitcher_baseline)
    else:
        replacement["SP"] = pitcher_baseline

    # RP replacement (floored by pitcher baseline)
    rp_demand = PITCHER_SLOTS.get("RP", 0) * NUM_TEAMS
    if rp_demand > 0 and len(rp_zscores) >= rp_demand:
        replacement["RP"] = max(rp_zscores[rp_demand - 1], pitcher_baseline)
    else:
        replacement["RP"] = pitcher_baseline

    parts = ", ".join(f"{s}: {z:+.2f}" for s, z in sorted(replacement.items()))
    logger.info(f"Pitcher replacement levels: {parts} (baseline: {pitcher_baseline:+.2f})")
    return replacement


def calculate_hitter_zscores(season: int = CURRENT_SEASON, source: str = "atc",
                             excluded_ids: set[int] | None = None,
                             config: ValuationConfig | None = None) -> list[dict]:
    """Calculate z-scores for all hitters with projections.

    Categories: R, TB, RBI, SB, OBP (weighted by PA)

    Args:
        source: Projection source to read. Defaults to 'atc' — ATC is itself
                a consensus blend, so re-blending with other systems double-
                counts and mixes fresh RoS data with stale preseason rows.
        excluded_ids: If provided, exclude these mlb_ids before z-score
                      computation (for draft recalculation).
    """
    conn = get_connection()

    query = """
        SELECT p.mlb_id, p.full_name, p.primary_position, p.team,
               p.eligible_positions,
               pr.proj_pa, pr.proj_runs, pr.proj_total_bases, pr.proj_rbi,
               pr.proj_stolen_bases, pr.proj_obp,
               pr.proj_hits, pr.proj_walks, pr.proj_hbp, pr.proj_sac_flies, pr.proj_at_bats
        FROM projections pr
        JOIN players p ON pr.mlb_id = p.mlb_id
        WHERE pr.season = ? AND pr.player_type = 'hitter' AND pr.source = ?
    """
    rows = conn.execute(query, (season, source)).fetchall()
    conn.close()

    if not rows:
        logger.warning(f"No hitter projections found for {season} (source={source})")
        return []

    rows = [dict(r) for r in rows]

    if excluded_ids:
        rows = [r for r in rows if r["mlb_id"] not in excluded_ids]

    return compute_hitter_sgp(rows, config=config)


def compute_hitter_sgp(rows: list[dict],
                       config: ValuationConfig | None = None) -> list[dict]:
    """Pure SGP valuation for a list of hitter projection rows.

    Split out from calculate_hitter_zscores so the math can be tested and
    re-run with varied assumptions without touching the database. Expects the
    columns that function selects (proj_pa, proj_runs, proj_total_bases, ...).
    """
    config = _resolve_config(config)
    if not rows:
        return []

    n = len(rows)
    logger.info(f"Calculating SGP values for {n} hitters")

    sgp_denoms = _resolve_denominators(config, ["R", "TB", "RBI", "SB", "OBP"])
    weights = config.category_weights

    # Extract arrays
    mlb_ids = [r["mlb_id"] for r in rows]
    names = [r["full_name"] for r in rows]
    positions = [r["primary_position"] for r in rows]
    teams = [r["team"] for r in rows]
    elig_positions = [r.get("eligible_positions") for r in rows]
    pa = np.array([r["proj_pa"] or 0 for r in rows], dtype=float)

    runs = np.array([r["proj_runs"] or 0 for r in rows], dtype=float)
    tb = np.array([r["proj_total_bases"] or 0 for r in rows], dtype=float)
    rbi = np.array([r["proj_rbi"] or 0 for r in rows], dtype=float)
    sb = np.array([r["proj_stolen_bases"] or 0 for r in rows], dtype=float)

    # OBP: marginal approach — (player_OBP - league_avg) * (PA / avg_team_PA)
    obp_raw = np.array([r["proj_obp"] or 0 for r in rows], dtype=float)

    # Calculate league average OBP weighted by PA
    total_h = sum(r["proj_hits"] or 0 for r in rows)
    total_bb = sum(r["proj_walks"] or 0 for r in rows)
    total_hbp = sum(r["proj_hbp"] or 0 for r in rows)
    total_ab = sum(r["proj_at_bats"] or 0 for r in rows)
    total_sf = sum(r["proj_sac_flies"] or 0 for r in rows)
    denom = total_ab + total_bb + total_hbp + total_sf
    league_obp = (total_h + total_bb + total_hbp) / denom if denom > 0 else 0.320

    # SGP for counting stats: raw value / SGP denominator
    sgp_r = runs / sgp_denoms["R"]
    sgp_tb = tb / sgp_denoms["TB"]
    sgp_rbi = rbi / sgp_denoms["RBI"]
    sgp_sb = sb / sgp_denoms["SB"]

    # SGP for rate stat (OBP): marginal contribution / SGP denominator
    avg_team_pa = np.sum(pa) / NUM_TEAMS
    obp_marginal = (obp_raw - league_obp) * (pa / avg_team_pa) if avg_team_pa > 0 else obp_raw
    sgp_obp = obp_marginal / sgp_denoms["OBP"]

    # Apply H2H correlation weights — discount correlated clusters (R/TB/RBI),
    # boost independent categories (SB, OBP)
    sgp_r = sgp_r * weights["R"]
    sgp_tb = sgp_tb * weights["TB"]
    sgp_rbi = sgp_rbi * weights["RBI"]
    sgp_sb = sgp_sb * weights["SB"]
    sgp_obp = sgp_obp * weights["OBP"]

    # Build results with H2H-weighted SGP values (no position adjustment yet)
    results = []
    for i in range(n):
        raw_sgp = float(sgp_r[i] + sgp_tb[i] + sgp_rbi[i] + sgp_sb[i] + sgp_obp[i])
        results.append({
            "mlb_id": mlb_ids[i],
            "full_name": names[i],
            "primary_position": positions[i],
            "eligible_positions": elig_positions[i],
            "team": teams[i],
            "player_type": "hitter",
            "zscore_r": round(float(sgp_r[i]), 3),
            "zscore_tb": round(float(sgp_tb[i]), 3),
            "zscore_rbi": round(float(sgp_rbi[i]), 3),
            "zscore_sb": round(float(sgp_sb[i]), 3),
            "zscore_obp": round(float(sgp_obp[i]), 3),
            "total_zscore": round(raw_sgp, 3),
            "replacement_adj": 0.0,
            # Raw projections for display
            "proj_pa": int(pa[i]),
            "proj_r": int(runs[i]),
            "proj_tb": int(tb[i]),
            "proj_rbi": int(rbi[i]),
            "proj_sb": int(sb[i]),
            "proj_obp": round(float(obp_raw[i]), 3),
        })

    # Apply playing time risk discount — linear ramp to full credit at FULL_CREDIT_PA
    # Only discount COUNTING stats (R, TB, RBI, SB). Rate stats (OBP) are already
    # PA-weighted through the marginal approach — discounting them again would
    # double-count the playing time effect.
    _HITTER_COUNTING_CATS = ("zscore_r", "zscore_tb", "zscore_rbi", "zscore_sb")
    if config.apply_playing_time_discount:
        discounted = 0
        for p in results:
            confidence = min(1.0, p["proj_pa"] / config.full_credit_pa)
            if confidence < 1.0:
                discounted += 1
                for cat in _HITTER_COUNTING_CATS:
                    p[cat] = round(p[cat] * confidence, 3)
                # Recompute total from discounted counting stats + unchanged rate stats
                p["total_zscore"] = round(
                    sum(p[cat] for cat in _HITTER_COUNTING_CATS) + p["zscore_obp"],
                    3,
                )
        if discounted:
            logger.info(
                f"Applied playing time discount to {discounted} hitters "
                f"(< {config.full_credit_pa} PA)"
            )

    # Apply replacement-level baselines
    if config.apply_replacement:
        repl = _compute_hitter_replacement_levels(results)
        for p in results:
            slot = _best_slot(p.get("eligible_positions"), p["primary_position"], repl)
            repl_z = repl.get(slot, 0.0)
            p["replacement_adj"] = round(-repl_z, 3)
            p["total_zscore"] = round(p["total_zscore"] - repl_z, 3)

    # Applied last, because the calibration slope was measured on the finished
    # board -- post-replacement total_zscore against realized total_zscore.
    shrink_toward_mean(results, config.hitter_shrinkage)

    results.sort(key=lambda x: x["total_zscore"], reverse=True)
    return results


def _compute_pitcher_pool_zscores(
    rows: list, pool_label: str, categories: set[str],
    combined_avg_team_ip: float | None = None,
    config: ValuationConfig | None = None,
) -> list[dict]:
    """Compute z-scores for a single pitcher pool (SP or RP).

    Args:
        rows: list of DB rows (dicts) for this pool
        pool_label: "SP" or "RP" for logging
        categories: set of active categories, e.g. {"k", "qs", "era", "whip"}
        combined_avg_team_ip: Total pitcher IP (SP+RP) per team, used as the
            denominator for rate stat marginal calculations.  When None, falls
            back to pool-only IP (legacy behaviour, less accurate).

    Returns:
        List of player dicts with z-scores (excluded categories set to 0.0)
    """
    config = _resolve_config(config)
    if not rows:
        logger.warning(f"No {pool_label} pitchers in pool")
        return []

    n = len(rows)
    logger.info(f"Computing SGP values for {n} {pool_label}s (categories: {sorted(categories)})")

    # Compute SGP denominators for this pool's categories
    sgp_cats = [c.upper() for c in categories]
    sgp_denoms = _resolve_denominators(config, sgp_cats)
    weights = config.category_weights

    # Extract common arrays
    mlb_ids = [r["mlb_id"] for r in rows]
    names = [r["full_name"] for r in rows]
    positions = [r["primary_position"] for r in rows]
    teams = [r["team"] for r in rows]
    ip = np.array([r["proj_ip"] or 0 for r in rows], dtype=float)

    # Counting stats
    k = np.array([r["proj_pitcher_strikeouts"] or 0 for r in rows], dtype=float)
    qs = np.array([r["proj_quality_starts"] or 0 for r in rows], dtype=float)
    svhd = np.array(
        [(r["proj_saves"] or 0) + (r["proj_holds"] or 0) for r in rows], dtype=float
    )

    # Rate stats — marginal approach weighted by IP (pool-specific averages)
    era_raw = np.array([r["proj_era"] or 0 for r in rows], dtype=float)
    whip_raw = np.array([r["proj_whip"] or 0 for r in rows], dtype=float)

    total_er = sum(r["proj_earned_runs"] or 0 for r in rows)
    total_ip = float(np.sum(ip))
    total_ha = sum(r["proj_hits_allowed"] or 0 for r in rows)
    total_bba = sum(r["proj_walks_allowed"] or 0 for r in rows)
    league_era = (total_er * 9 / total_ip) if total_ip > 0 else 4.00
    league_whip = ((total_ha + total_bba) / total_ip) if total_ip > 0 else 1.25

    # SGP for counting stats (only for active categories)
    sgp_k = (k / sgp_denoms["K"]) if "k" in categories else np.zeros(n)
    sgp_qs = (qs / sgp_denoms["QS"]) if "qs" in categories else np.zeros(n)
    sgp_svhd = (svhd / sgp_denoms["SVHD"]) if "svhd" in categories else np.zeros(n)

    # SGP for rate stats: marginal contribution / SGP denominator
    # Inverted — lower ERA/WHIP = positive SGP
    # Use combined SP+RP team IP for the denominator because the SGP denominators
    # come from team-level standings (all pitchers).  Using pool-only IP would
    # overstate each pitcher's marginal impact on team ERA/WHIP.
    avg_team_ip = combined_avg_team_ip if combined_avg_team_ip else np.sum(ip) / NUM_TEAMS
    if "era" in categories and avg_team_ip > 0:
        era_marginal = (league_era - era_raw) * (ip / avg_team_ip)
        sgp_era = era_marginal / sgp_denoms["ERA"]
    else:
        sgp_era = np.zeros(n)

    if "whip" in categories and avg_team_ip > 0:
        whip_marginal = (league_whip - whip_raw) * (ip / avg_team_ip)
        sgp_whip = whip_marginal / sgp_denoms["WHIP"]
    else:
        sgp_whip = np.zeros(n)

    # Apply H2H correlation weights — discount correlated pair (ERA/WHIP),
    # boost independent categories (K, SVHD)
    sgp_k = sgp_k * weights["K"]
    sgp_qs = sgp_qs * weights["QS"]
    sgp_era = sgp_era * weights["ERA"]
    sgp_whip = sgp_whip * weights["WHIP"]
    sgp_svhd = sgp_svhd * weights["SVHD"]

    # Build results with H2H-weighted SGP values
    results = []
    for i in range(n):
        raw_sgp = float(sgp_k[i] + sgp_qs[i] + sgp_era[i] + sgp_whip[i] + sgp_svhd[i])
        results.append({
            "mlb_id": mlb_ids[i],
            "full_name": names[i],
            "primary_position": positions[i],
            "team": teams[i],
            "player_type": "pitcher",
            "zscore_k": round(float(sgp_k[i]), 3),
            "zscore_qs": round(float(sgp_qs[i]), 3),
            "zscore_era": round(float(sgp_era[i]), 3),
            "zscore_whip": round(float(sgp_whip[i]), 3),
            "zscore_svhd": round(float(sgp_svhd[i]), 3),
            "total_zscore": round(raw_sgp, 3),
            "replacement_adj": 0.0,
            # Raw projections
            "proj_ip": round(float(ip[i]), 1),
            "proj_k": int(k[i]),
            "proj_qs": int(qs[i]),
            "proj_era": round(float(era_raw[i]), 2),
            "proj_whip": round(float(whip_raw[i]), 2),
            "proj_svhd": int(svhd[i]),
        })

    # Apply playing time risk discount — counting stats only.
    # Rate stats (ERA, WHIP) are already IP-weighted through the marginal approach;
    # discounting them again would double-count the playing time effect.
    _PITCHER_COUNTING_CATS = ("zscore_k", "zscore_qs", "zscore_svhd")
    _PITCHER_RATE_CATS = ("zscore_era", "zscore_whip")
    full_credit_ip = (config.full_credit_ip_sp if pool_label == "SP"
                      else config.full_credit_ip_rp)
    if config.apply_playing_time_discount:
        discounted = 0
        for p in results:
            confidence = min(1.0, p["proj_ip"] / full_credit_ip)
            if confidence < 1.0:
                discounted += 1
                for cat in _PITCHER_COUNTING_CATS:
                    p[cat] = round(p[cat] * confidence, 3)
                # Recompute total from discounted counting stats + unchanged rate stats
                p["total_zscore"] = round(
                    sum(p[cat] for cat in _PITCHER_COUNTING_CATS)
                    + sum(p[cat] for cat in _PITCHER_RATE_CATS),
                    3,
                )
        if discounted:
            logger.info(f"Applied playing time discount to {discounted} {pool_label}s (< {full_credit_ip} IP)")

    # ── Streaming constraint bonus (SP only) ──
    # In leagues with weekly acquisition limits, SPs who are rosterable all
    # season (solid ERA + WHIP) are more valuable than their raw z-scores
    # suggest, because they provide every-week production without burning a
    # transaction.  A small bonus nudges them above similarly-valued
    # streaming-tier SPs.
    if pool_label == "SP" and config.streaming_bonus:
        streamed = 0
        for p in results:
            if (p["proj_era"] <= config.streaming_era_threshold
                    and p["proj_whip"] <= config.streaming_whip_threshold):
                p["total_zscore"] = round(p["total_zscore"] + config.streaming_bonus, 3)
                streamed += 1
        if streamed:
            logger.info(
                f"Applied streaming hold bonus (+{config.streaming_bonus}) to {streamed} SPs "
                f"(ERA <= {config.streaming_era_threshold}, "
                f"WHIP <= {config.streaming_whip_threshold})"
            )

    return results


def calculate_pitcher_zscores(season: int = CURRENT_SEASON, source: str = "atc",
                              excluded_ids: set[int] | None = None,
                              config: ValuationConfig | None = None) -> list[dict]:
    """Calculate z-scores for all pitchers, split into SP and RP pools.

    SP categories: K, QS, ERA, WHIP (min 30 IP)
    RP categories: K, SVHD, ERA, WHIP (min 15 IP)

    Each pool computes z-scores independently against its peers,
    then results are combined and sorted by total z-score.

    Args:
        source: Projection source to read. Defaults to 'atc'.
        excluded_ids: If provided, exclude these mlb_ids before pool splitting
                      (for draft recalculation).
    """
    conn = get_connection()

    query = """
        SELECT p.mlb_id, p.full_name, p.primary_position, p.team,
               pr.proj_ip, pr.proj_pitcher_strikeouts, pr.proj_quality_starts,
               pr.proj_era, pr.proj_whip, pr.proj_saves, pr.proj_holds,
               pr.proj_hits_allowed, pr.proj_walks_allowed, pr.proj_earned_runs
        FROM projections pr
        JOIN players p ON pr.mlb_id = p.mlb_id
        WHERE pr.season = ? AND pr.player_type = 'pitcher' AND pr.source = ?
    """
    rows = conn.execute(query, (season, source)).fetchall()
    conn.close()

    if not rows:
        logger.warning(f"No pitcher projections found for {season} (source={source})")
        return []

    rows = [dict(r) for r in rows]

    # Exclude drafted players (before pool splitting)
    if excluded_ids:
        rows = [r for r in rows if r["mlb_id"] not in excluded_ids]

    return compute_pitcher_sgp(rows, config=config)


def compute_pitcher_sgp(rows: list[dict],
                        config: ValuationConfig | None = None) -> list[dict]:
    """Pure SGP valuation for a list of pitcher projection rows.

    Splits the rows into SP/RP pools, values each pool against its peers, then
    applies replacement levels across both (flex P slots). Split out from
    calculate_pitcher_zscores so the math is testable without a database.
    """
    config = _resolve_config(config)
    if not rows:
        return []

    # Classify into SP/RP pools
    sp_rows = []
    rp_rows = []
    for row in rows:
        role = _classify_pitcher(
            row["primary_position"],
            row["proj_ip"] or 0,
            row["proj_quality_starts"] or 0,
        )
        if role == "SP":
            sp_rows.append(row)
        else:
            rp_rows.append(row)

    logger.info(
        f"Pitcher pool split: {len(sp_rows)} SP candidates, {len(rp_rows)} RP candidates"
    )

    # Compute combined avg team IP (SP+RP) for rate stat marginal calculations.
    # The SGP denominators for ERA/WHIP come from team-level standings that include
    # all pitchers, so the marginal impact denominator must also use total team IP.
    sp_ip_pool = sum(r["proj_ip"] or 0 for r in sp_rows)
    rp_ip_pool = sum(r["proj_ip"] or 0 for r in rp_rows)
    combined_avg_team_ip = (sp_ip_pool + rp_ip_pool) / NUM_TEAMS if NUM_TEAMS > 0 else 0
    logger.info(
        f"Combined avg team IP: {combined_avg_team_ip:.1f} "
        f"(SP: {sp_ip_pool:.0f}, RP: {rp_ip_pool:.0f})"
    )

    # Compute z-scores within each pool using only relevant categories
    sp_results = _compute_pitcher_pool_zscores(
        sp_rows, "SP", {"k", "qs", "era", "whip"},
        combined_avg_team_ip=combined_avg_team_ip, config=config,
    )
    rp_results = _compute_pitcher_pool_zscores(
        rp_rows, "RP", {"k", "svhd", "era", "whip"},
        combined_avg_team_ip=combined_avg_team_ip, config=config,
    )

    # Compute replacement levels across both pools (handles flex P slots)
    if config.apply_replacement:
        repl = _compute_pitcher_replacement_levels(sp_results, rp_results)

        for p in sp_results:
            repl_z = repl["SP"]
            p["replacement_adj"] = round(-repl_z, 3)
            p["total_zscore"] = round(p["total_zscore"] - repl_z, 3)

        for p in rp_results:
            repl_z = repl["RP"]
            p["replacement_adj"] = round(-repl_z, 3)
            p["total_zscore"] = round(p["total_zscore"] - repl_z, 3)

    # Combine and sort. Shrinkage is applied over the combined SP+RP board
    # because that is the pool the calibration slope was measured on; applying
    # it to each sub-pool separately would re-anchor SPs and RPs to different
    # means and quietly rebalance them against each other.
    results = sp_results + rp_results
    shrink_toward_mean(results, config.pitcher_shrinkage)

    results.sort(key=lambda x: x["total_zscore"], reverse=True)
    return results


# One projection source values the board, never a blend of several (see
# calculate_all_zscores). ATC first; before ATC publishes a season (usually
# February), the best single system that has: THE BAT X and Steamer scored best
# of the sources the 2026 retrospective could test.
VALUATION_SOURCE_ORDER = ("atc", "thebatx", "steamer", "zips")


def resolve_valuation_source(season: int, conn=None) -> str | None:
    """The source the board is valued on: the first in VALUATION_SOURCE_ORDER
    with both hitter and pitcher projections for `season`. None if none has."""
    own = conn is None
    if own:
        conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT source, player_type, COUNT(*) AS n FROM projections "
            "WHERE season = ? GROUP BY source, player_type",
            (season,),
        ).fetchall()
    finally:
        if own:
            conn.close()
    have: dict[str, set[str]] = {}
    for row in rows:
        row = dict(row)
        if row["n"]:
            have.setdefault(row["source"], set()).add(row["player_type"])
    for source in VALUATION_SOURCE_ORDER:
        if {"hitter", "pitcher"} <= have.get(source, set()):
            return source
    return None


def calculate_all_zscores(season: int = CURRENT_SEASON, source: str | None = None,
                          excluded_ids: set[int] | None = None,
                          save_to_db: bool = True,
                          config: ValuationConfig | None = None):
    """Calculate z-scores for all players and optionally save to rankings table.

    Args:
        source: Projection source. Defaults to resolve_valuation_source: ATC,
                or until ATC publishes the season, the next single system in
                VALUATION_SOURCE_ORDER. ATC is already a consensus blend, so
                re-blending with individual systems (Steamer/ZiPS/THE BAT X)
                double-counts and also mixes fresh RoS data with stale
                preseason rows for non-refreshed sources.
        excluded_ids: If provided, exclude these mlb_ids from the player pool
                      before computing z-scores (for draft recalculation).
        save_to_db: If False, skip writing to the rankings table (ephemeral results).
        config: Valuation tunables. Defaults to the production model; supply a
                ValuationConfig to pin SGP denominators or vary one assumption
                (see backend/analysis/retro/).
    """
    config = _resolve_config(config)
    if source is None:
        source = resolve_valuation_source(season) or "atc"
        if source != "atc":
            logger.info(f"No ATC projections for {season}; valuing the board on {source}")
    hitters = calculate_hitter_zscores(season, source, excluded_ids, config=config)
    pitchers = calculate_pitcher_zscores(season, source, excluded_ids, config=config)

    # ── Merge two-way players ──
    # A true two-way player (e.g. Ohtani) appears in BOTH the hitters and
    # pitchers lists with meaningful stats on both sides.  Merge their
    # z-scores into a single hitter entry that spans all 10 categories.
    # Require substantial playing time on both sides to avoid false merges
    # from name collisions (e.g. two different "Juan Soto" players whose
    # projections ended up under the same mlb_id).
    _TWOWAY_MIN_PA = 100
    _TWOWAY_MIN_IP = 20
    hitter_by_id = {p["mlb_id"]: p for p in hitters}
    pitcher_by_id = {p["mlb_id"]: p for p in pitchers}
    overlap_ids = set(hitter_by_id.keys()) & set(pitcher_by_id.keys())

    twoway_ids = set()
    for mid in overlap_ids:
        h = hitter_by_id[mid]
        pit = pitcher_by_id[mid]
        if h["proj_pa"] >= _TWOWAY_MIN_PA and pit["proj_ip"] >= _TWOWAY_MIN_IP:
            twoway_ids.add(mid)
        else:
            # Not a true two-way player — drop the weaker side
            if h["proj_pa"] >= pit["proj_ip"] * 5:
                # Primarily a hitter — remove from pitchers
                pitchers = [p for p in pitchers if p["mlb_id"] != mid]
                logger.info(
                    f"Dropped spurious pitcher projection for {h['full_name']} "
                    f"(PA={h['proj_pa']}, IP={pit['proj_ip']:.1f})"
                )
            else:
                # Primarily a pitcher — remove from hitters
                hitters = [p for p in hitters if p["mlb_id"] != mid]
                logger.info(
                    f"Dropped spurious hitter projection for {pit['full_name']} "
                    f"(PA={h['proj_pa']}, IP={pit['proj_ip']:.1f})"
                )

    if twoway_ids:
        # Rebuild lookup after any removals
        hitter_by_id = {p["mlb_id"]: p for p in hitters}
        for mid in twoway_ids:
            h = hitter_by_id[mid]
            pit = pitcher_by_id[mid]
            # Merge pitcher z-scores into the hitter entry
            h["zscore_k"] = pit["zscore_k"]
            h["zscore_qs"] = pit["zscore_qs"]
            h["zscore_era"] = pit["zscore_era"]
            h["zscore_whip"] = pit["zscore_whip"]
            h["zscore_svhd"] = pit["zscore_svhd"]
            # Combined total: hitter + pitcher raw SGP (no category normalizer
            # needed — two-way players already span all 10 categories)
            h["total_zscore"] = round(h["total_zscore"] + pit["total_zscore"], 3)
            # Copy pitcher projection data for display
            h["proj_ip"] = pit.get("proj_ip", 0)
            h["proj_k"] = pit.get("proj_k", 0)
            h["proj_qs"] = pit.get("proj_qs", 0)
            h["proj_era"] = pit.get("proj_era", 0)
            h["proj_whip"] = pit.get("proj_whip", 0)
            h["proj_svhd"] = pit.get("proj_svhd", 0)

        # Remove two-way players from the pitchers list
        pitchers = [p for p in pitchers if p["mlb_id"] not in twoway_ids]
        logger.info(
            f"Merged {len(twoway_ids)} two-way player(s) — combined hitter + pitcher z-scores: "
            + ", ".join(
                f"{hitter_by_id[mid]['full_name']} ({hitter_by_id[mid]['total_zscore']:+.2f})"
                for mid in twoway_ids
            )
        )

    # Log hitter/pitcher value distribution for diagnostics (pre-normalization).
    # Raw SGP is a common currency (1 SGP = 1 standings position), but hitters
    # accumulate more total SGP because they contribute to 5 categories vs 4
    # for pitchers.  A category normalization step below corrects this structural
    # gap before the overall ranking.
    hitter_value_sum = sum(p["total_zscore"] for p in hitters if p["total_zscore"] > 0)
    pitcher_value_sum = sum(p["total_zscore"] for p in pitchers if p["total_zscore"] > 0)
    hitter_count = sum(1 for p in hitters if p["total_zscore"] > 0)
    pitcher_count = sum(1 for p in pitchers if p["total_zscore"] > 0)
    if hitter_count > 0 and pitcher_count > 0:
        logger.info(
            f"Value distribution: {hitter_count} hitters ({hitter_value_sum:.1f} total, "
            f"{hitter_value_sum / hitter_count:.2f} avg) | "
            f"{pitcher_count} pitchers ({pitcher_value_sum:.1f} total, "
            f"{pitcher_value_sum / pitcher_count:.2f} avg)"
        )

    # ── Pitcher category normalization ──
    # Individual pitchers contribute to 4 categories (K/QS/ERA/WHIP for SP,
    # K/SVHD/ERA/WHIP for RP) vs 5 for hitters (R/TB/RBI/SB/OBP).  Since
    # total_zscore is a sum of per-category SGPs, hitters have a structural
    # advantage in the overall ranking.  Scaling pitcher totals by 5/4
    # normalizes for this category count gap so that cross-position rankings
    # reflect equal per-category impact.
    # NOTE: Two-way players are NOT normalized — they already contribute to
    # all 10 categories and live in the hitters list.
    for p in pitchers:
        p["total_zscore"] = round(p["total_zscore"] * config.pitcher_normalizer, 3)
    logger.info(
        f"Applied pitcher category normalization (x{config.pitcher_normalizer:.2f}) "
        f"to {len(pitchers)} pitchers"
    )

    # Combine and rank overall
    all_players = hitters + pitchers
    all_players.sort(key=lambda x: x["total_zscore"], reverse=True)

    # Assign overall ranks
    for rank, player in enumerate(all_players, 1):
        player["overall_rank"] = rank

    # Assign position ranks
    pos_counters: dict[str, int] = {}
    # Sort within type for position ranking
    for player in sorted(hitters, key=lambda x: x["total_zscore"], reverse=True):
        pos = player["primary_position"]
        pos_counters[pos] = pos_counters.get(pos, 0) + 1
        player["position_rank"] = pos_counters[pos]

    for player in sorted(pitchers, key=lambda x: x["total_zscore"], reverse=True):
        pos = player["primary_position"]
        pos_counters[pos] = pos_counters.get(pos, 0) + 1
        player["position_rank"] = pos_counters[pos]

    if save_to_db:
        conn = get_connection()
        # Remove rankings for players no longer in the source (e.g. dropped
        # by ATC during an in-season refresh). UPSERTing only updates rows we
        # touch; without this, stale rankings linger for dropped players.
        if all_players:
            current_ids = [p["mlb_id"] for p in all_players]
            placeholders = ",".join("?" * len(current_ids))
            deleted = conn.execute(
                f"DELETE FROM rankings WHERE season = ? AND mlb_id NOT IN ({placeholders})",
                (season, *current_ids),
            ).rowcount
            if deleted:
                logger.info(f"Deleted {deleted} stale rankings rows for season {season}")
        for p in all_players:
            conn.execute(
                """INSERT INTO rankings
                   (mlb_id, season, overall_rank, position_rank, total_zscore,
                    zscore_r, zscore_tb, zscore_rbi, zscore_sb, zscore_obp,
                    zscore_k, zscore_qs, zscore_era, zscore_whip, zscore_svhd,
                    proj_pa, proj_r, proj_tb, proj_rbi, proj_sb, proj_obp,
                    proj_ip, proj_k, proj_qs, proj_era, proj_whip, proj_svhd,
                    player_type)
                   VALUES (?, ?, ?, ?, ?,
                           ?, ?, ?, ?, ?,
                           ?, ?, ?, ?, ?,
                           ?, ?, ?, ?, ?, ?,
                           ?, ?, ?, ?, ?, ?,
                           ?)
                   ON CONFLICT (mlb_id, season) DO UPDATE SET
                     overall_rank = EXCLUDED.overall_rank, position_rank = EXCLUDED.position_rank,
                     total_zscore = EXCLUDED.total_zscore,
                     zscore_r = EXCLUDED.zscore_r, zscore_tb = EXCLUDED.zscore_tb,
                     zscore_rbi = EXCLUDED.zscore_rbi, zscore_sb = EXCLUDED.zscore_sb,
                     zscore_obp = EXCLUDED.zscore_obp, zscore_k = EXCLUDED.zscore_k,
                     zscore_qs = EXCLUDED.zscore_qs, zscore_era = EXCLUDED.zscore_era,
                     zscore_whip = EXCLUDED.zscore_whip, zscore_svhd = EXCLUDED.zscore_svhd,
                     proj_pa = EXCLUDED.proj_pa, proj_r = EXCLUDED.proj_r,
                     proj_tb = EXCLUDED.proj_tb, proj_rbi = EXCLUDED.proj_rbi,
                     proj_sb = EXCLUDED.proj_sb, proj_obp = EXCLUDED.proj_obp,
                     proj_ip = EXCLUDED.proj_ip, proj_k = EXCLUDED.proj_k,
                     proj_qs = EXCLUDED.proj_qs, proj_era = EXCLUDED.proj_era,
                     proj_whip = EXCLUDED.proj_whip, proj_svhd = EXCLUDED.proj_svhd,
                     player_type = EXCLUDED.player_type""",
                (
                    p["mlb_id"], season, p["overall_rank"], p["position_rank"],
                    p["total_zscore"],
                    p.get("zscore_r", 0), p.get("zscore_tb", 0),
                    p.get("zscore_rbi", 0), p.get("zscore_sb", 0),
                    p.get("zscore_obp", 0), p.get("zscore_k", 0),
                    p.get("zscore_qs", 0), p.get("zscore_era", 0),
                    p.get("zscore_whip", 0), p.get("zscore_svhd", 0),
                    p.get("proj_pa", 0), p.get("proj_r", 0),
                    p.get("proj_tb", 0), p.get("proj_rbi", 0),
                    p.get("proj_sb", 0), p.get("proj_obp", 0),
                    p.get("proj_ip", 0), p.get("proj_k", 0),
                    p.get("proj_qs", 0), p.get("proj_era", 0),
                    p.get("proj_whip", 0), p.get("proj_svhd", 0),
                    p["player_type"],
                ),
            )
        # Recalculate adp_diff using new overall_rank values
        conn.execute(
            """UPDATE rankings
               SET adp_diff = overall_rank - espn_adp
               WHERE season = ? AND espn_adp IS NOT NULL""",
            (season,),
        )
        conn.commit()
        conn.close()
        logger.info(
            f"Saved rankings: {len(hitters)} hitters + {len(pitchers)} pitchers = {len(all_players)} total"
        )
    else:
        logger.info(
            f"Computed rankings (ephemeral): {len(hitters)} hitters + {len(pitchers)} pitchers = {len(all_players)} total"
        )

    return all_players
