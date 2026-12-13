"""What a pick is worth, and what a keeper is worth over the seasons it has left.

Units are the board's: `total_zscore` from the rankings table (SGP above
replacement). Keeper surplus is a player's board value minus what the pick the
keeper uses would otherwise draft, both on the same board — the comparison the
multi-season retrospective says is the right one (a curve fitted to realized
values would overstate surplus).

**Pick values.** Two curves on the projected board with every keeper removed,
each smoothed with the logarithmic shape the retrospective measured:
- `ours`: what our pick in each round drafts, from a Monte Carlo draft in which
  rivals take players in ADP order with the measured ADP noise and we take the
  best player left by our board. Our keepers are priced on it. On the 2026
  board and draft it is within 0.52 SGP RMSE of the best player our board
  actually had available at each of our 21 picks.
- `league`: the mean board value of the players ranked 10(R-1)+1 to 10R, the
  average alternative a rival gives up by keeping in round R. Against the 2026
  draft's actual round means: 0.60 SGP RMSE. (The simulation's own round means
  run 1.4 SGP low, because real rivals draft closer to the board than ADP plus
  noise does.)

**Future seasons.** A keeper kept now can be kept again (up to three seasons in
all), five rounds earlier each time. Whether it will be worth keeping is
uncertain, so the extra seasons are valued as options: next season's value is
drawn from the measured year-to-year persistence of player value, and the
keeper is only kept again if that season's surplus plus its own option is
positive.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from backend.keepers.rules import KeeperStatus, MAX_KEEPER_SEASONS, TeamPicks, escalate

# ADP noise: sd of where a player goes around ADP, measured over six seasons
# of this league's drafts (RETROSPECTIVE_2026.md: σ = 11.13 + 0.161 × adp).
ADP_SIGMA_INTERCEPT = 11.13
ADP_SIGMA_SLOPE = 0.161

# Year-to-year persistence of a player's value, as the market sees it at the
# next draft: ESPN's preseason ranks 2023-2026 for players ranked in the top
# 200, mapped onto the 2026 board's value-at-rank (599 player-seasons; see
# measure_persistence and its test). A top-200 player keeps 0.83 of their
# value, loses 0.47 more on average, and varies by 1.70 either way.
PERSISTENCE_SLOPE = 0.827
PERSISTENCE_INTERCEPT = -0.472
PERSISTENCE_SD = 1.70


# ── Pick value curves ──

@dataclass(frozen=True)
class BoardPlayer:
    mlb_id: int
    value: float
    adp: float | None = None


@dataclass
class PickCurve:
    """Value of a pick by round, fitted as a + b·ln(round)."""
    a: float
    b: float
    observed: dict[int, float]

    def __call__(self, round_number: int) -> float:
        return self.a + self.b * math.log(max(1, round_number))

    @classmethod
    def fit(cls, observed: dict[int, float]) -> "PickCurve":
        rounds = sorted(observed)
        if len(rounds) < 2:
            raise ValueError("need at least two rounds to fit a pick curve")
        x = np.log(np.asarray(rounds, dtype=float))
        y = np.asarray([observed[r] for r in rounds], dtype=float)
        b, a = np.polyfit(x, y, 1)
        return cls(float(a), float(b), dict(observed))


@dataclass
class PickCurves:
    ours: PickCurve
    league: PickCurve


def adp_sigma(adp: float) -> float:
    return ADP_SIGMA_INTERCEPT + ADP_SIGMA_SLOPE * adp


def _effective_adp(board: list[BoardPlayer]) -> np.ndarray:
    """ADP for every player; one without ADP goes after everyone with it, in
    board order, as rivals would leave a player the market doesn't list."""
    with_adp = [p.adp for p in board if p.adp is not None]
    if not with_adp:
        return np.arange(1, len(board) + 1, dtype=float)
    depth = max(with_adp)
    rank_by_value = {p.mlb_id: i for i, p in
                     enumerate(sorted(board, key=lambda p: -p.value))}
    return np.asarray([p.adp if p.adp is not None else depth + 1 + rank_by_value[p.mlb_id]
                       for p in board], dtype=float)


def draft_sequence(picks: dict[int, TeamPicks], used: set[tuple[int, int]],
                   draft_order: list[int]) -> list[tuple[int, int]]:
    """(team, round) for every pick actually made, in draft order: owned picks
    not used by keepers, then supplemental rounds in snake order."""
    sequence = []
    for team, tp in picks.items():
        for pick in tp.picks:
            if (pick.original_team, pick.round) not in used:
                sequence.append((pick.overall, team, pick.round))
    sequence.sort()
    result = [(team, rnd) for _, team, rnd in sequence]
    owed = {team: tp.supplemental for team, tp in picks.items()}
    rnd = 26
    while any(owed.values()):
        order = draft_order if rnd % 2 == 1 else list(reversed(draft_order))
        for team in order:
            if owed.get(team, 0) > 0:
                result.append((team, rnd))
                owed[team] -= 1
        rnd += 1
    return result


def league_curve(board: list[BoardPlayer], kept_ids: set[int],
                 num_teams: int = 10, num_rounds: int = 25) -> PickCurve:
    """Mean board value of each round's ten ranks, keepers removed."""
    values = sorted((p.value for p in board if p.mlb_id not in kept_ids), reverse=True)
    observed = {}
    for rnd in range(1, num_rounds + 1):
        chunk = values[(rnd - 1) * num_teams: rnd * num_teams]
        if chunk:
            observed[rnd] = float(np.mean(chunk))
    return PickCurve.fit(observed)


def pick_curves(board: list[BoardPlayer], picks: dict[int, TeamPicks], draft_order: list[int],
                my_team: int, kept_ids: set[int], used_picks: set[tuple[int, int]],
                sims: int = 200, seed: int = 0) -> PickCurves:
    """Both pick curves; `ours` from `sims` simulated drafts.

    kept_ids: players kept by any team (out of the pool). used_picks: the
    (original_team, round) picks keepers use (out of the draft).
    """
    pool = [p for p in board if p.mlb_id not in kept_ids]
    if not pool:
        raise ValueError("empty draft pool")
    values = np.asarray([p.value for p in pool], dtype=float)
    adp = _effective_adp(pool)
    sigma = adp_sigma(adp)
    by_value = np.argsort(-values, kind="stable")
    sequence = draft_sequence(picks, used_picks, draft_order)
    rng = np.random.default_rng(seed)

    ours: dict[int, list[float]] = {}
    for _ in range(sims):
        noisy = adp + rng.standard_normal(len(pool)) * sigma
        by_adp = np.argsort(noisy, kind="stable")
        taken = np.zeros(len(pool), dtype=bool)
        i_adp = i_val = 0
        for team, rnd in sequence:
            if team == my_team:
                while i_val < len(pool) and taken[by_value[i_val]]:
                    i_val += 1
                if i_val == len(pool):
                    break
                chosen = by_value[i_val]
                ours.setdefault(rnd, []).append(values[chosen])
            else:
                while i_adp < len(pool) and taken[by_adp[i_adp]]:
                    i_adp += 1
                if i_adp == len(pool):
                    break
                chosen = by_adp[i_adp]
            taken[chosen] = True

    observed = {r: float(np.mean(v)) for r, v in ours.items() if r <= 25}
    return PickCurves(ours=PickCurve.fit(observed), league=league_curve(board, kept_ids))


# ── Keeper value over the seasons left ──

_GH_NODES, _GH_WEIGHTS = np.polynomial.hermite_e.hermegauss(24)
_GH_WEIGHTS = _GH_WEIGHTS / _GH_WEIGHTS.sum()


def _normal_call(mean: float, sd: float, strike: float) -> float:
    """E[max(0, X - strike)] for X ~ N(mean, sd²)."""
    if sd <= 0:
        return max(0.0, mean - strike)
    z = (mean - strike) / sd
    return (mean - strike) * 0.5 * (1 + math.erf(z / math.sqrt(2))) + \
        sd * math.exp(-0.5 * z * z) / math.sqrt(2 * math.pi)


def next_season_mean(value: float) -> float:
    return PERSISTENCE_SLOPE * value + PERSISTENCE_INTERCEPT


def future_value(value: float, cost: int, seasons_left: int, curve: PickCurve,
                 weight: float = 1.0) -> float:
    """Option value of the seasons a keeper has left after this one.

    value: this season's board value; cost: the round it costs this season.
    Each later season costs five rounds earlier and is kept only if worth it
    then. `weight` discounts each later season (1 = counts as much as this one).
    """
    if seasons_left <= 0 or weight <= 0:
        return 0.0

    def option(v: float, season_cost: int, left: int) -> float:
        """Value of being able to keep, in a season where the player is worth v."""
        strike = curve(season_cost)
        if left == 0:
            return max(0.0, v - strike)
        later = expected_option(v, escalate(season_cost), left - 1)
        return max(0.0, v - strike + weight * later)

    def expected_option(v_prev: float, season_cost: int, left: int) -> float:
        mean = next_season_mean(v_prev)
        if left == 0:
            return _normal_call(mean, PERSISTENCE_SD, curve(season_cost))
        return float(sum(w * option(mean + PERSISTENCE_SD * x, season_cost, left)
                         for x, w in zip(_GH_NODES, _GH_WEIGHTS)))

    return weight * expected_option(value, escalate(cost), seasons_left - 1)


@dataclass(frozen=True)
class KeeperValue:
    value: float          # board value this season
    cost: int             # round of the pick used
    surplus: float        # value minus what that pick would draft
    future: float         # option value of the seasons left
    seasons_left: int

    @property
    def total(self) -> float:
        return self.surplus + self.future


def keeper_value(value: float, cost: int, status: KeeperStatus, curve: PickCurve,
                 future_weight: float = 1.0) -> KeeperValue:
    left = min(status.seasons_left, MAX_KEEPER_SEASONS - 1)
    return KeeperValue(
        value=value,
        cost=cost,
        surplus=value - curve(cost),
        future=future_value(value, cost, left, curve, future_weight),
        seasons_left=left,
    )


# ── Calibration ──

def measure_persistence(pairs: list[tuple[float, float]]) -> tuple[float, float, float]:
    """(slope, intercept, residual sd) of next season's value on this season's."""
    x = np.asarray([a for a, _ in pairs], dtype=float)
    y = np.asarray([b for _, b in pairs], dtype=float)
    slope, intercept = np.polyfit(x, y, 1)
    residual = y - (slope * x + intercept)
    return float(slope), float(intercept), float(residual.std(ddof=2))
