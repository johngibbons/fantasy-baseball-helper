"""Team needs: what a player is worth to one team in particular.

Board value prices every player the same for every team. In a head-to-head
categories league a player is worth more to a team that is in contention in
his categories than to one already strong in them (or so far behind it would
punt them), and that difference is what makes a trade good for both sides.

Each team has a category profile: the projected category z-scores of its
keepers, plus what its draft picks will add (their board value, spread evenly
over the categories). A team's chance of winning a category against an average
team rises with its edge in that category and flattens as the edge grows, a
normal curve over the spread of teams. Its needs-aware value is its expected
categories won, scaled so an average team values one more unit of any category
at one unit of board value. The adjustment is that value less the plain sum, so
it is zero for an average team. More of a category is worth most to a team near
the league average in it, where it swings the most matchups, and less to a team
already well ahead or well behind.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

# The league's categories, in board order.
CATEGORIES = ("r", "tb", "rbi", "sb", "obp", "k", "qs", "era", "whip", "svhd")
N = len(CATEGORIES)

# Teams' category totals rarely differ by less than this much (z units): a
# floor so a few keepers can't make one category look decisive.
MIN_SPREAD = 1.5

_PHI0 = 1.0 / math.sqrt(2.0 * math.pi)   # the normal density at 0


def _cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


Profile = tuple[float, ...]


def add(a: Profile, b: Profile) -> Profile:
    return tuple(x + y for x, y in zip(a, b))


def even(value: float) -> Profile:
    """A value spread evenly over the categories: how a draft pick is counted."""
    return (value / N,) * N


ZERO: Profile = (0.0,) * N


@dataclass(frozen=True)
class Needs:
    mean: Profile     # the league's average team profile
    spread: float     # how far teams' category totals typically differ

    @classmethod
    def from_profiles(cls, profiles: list[Profile]) -> Needs:
        if not profiles:
            return cls(ZERO, MIN_SPREAD)
        mean = tuple(sum(p[c] for p in profiles) / len(profiles) for c in range(N))
        var = sum((p[c] - mean[c]) ** 2 for p in profiles for c in range(N)) / (len(profiles) * N)
        return cls(mean, max(MIN_SPREAD, math.sqrt(var)))

    def adjustment(self, profile: Profile) -> float:
        """Needs-aware value less plain value, in board units."""
        s = self.spread
        total = 0.0
        for c in range(N):
            edge = profile[c] - self.mean[c]
            total += s / _PHI0 * (_cdf(edge / s) - 0.5) - edge
        return total
