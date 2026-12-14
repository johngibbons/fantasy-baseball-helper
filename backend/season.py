"""The fantasy season the app is working on.

Projections, rankings, the draft board, keepers and the in-season tools all
default to ``CURRENT_SEASON``. Roll it forward once a year, after the fantasy
playoffs, when work turns to the next draft. Set ``SEASON`` in the environment
to override it without a code change.

The frontend has its own copy in ``src/lib/season.ts`` (``NEXT_PUBLIC_SEASON``).
The two must agree: the frontend passes its season to most backend calls, but
the startup recalculation in ``backend/api/main.py`` uses this one.

Season-specific *data* is keyed by season where it lives -- the 2026 draft
order and keepers in ``backend/data/seed_draft_order.py``, the retrospective
fixtures, the frontend's matchup schedule -- so changing this never relabels
one season's data as another's.
"""

from __future__ import annotations

import os

DEFAULT_SEASON = 2027


def _season_from_env(raw: str | None) -> int:
    if raw is None or not raw.strip():
        return DEFAULT_SEASON
    try:
        season = int(raw)
    except ValueError:
        raise ValueError(f"SEASON must be a year, got {raw!r}") from None
    if not 2000 <= season <= 2100:
        raise ValueError(f"SEASON must be a year, got {raw!r}")
    return season


CURRENT_SEASON: int = _season_from_env(os.environ.get("SEASON"))

# The last full season of real stats before CURRENT_SEASON: what preseason
# projections, trend models and the Statcast profile are built on.
PREVIOUS_SEASON: int = CURRENT_SEASON - 1
