"""Each player's keeper status, from the record of the season just finished.

Keeper status belongs to the player: whoever drafted or kept a player last
season, and however the player has moved since, the terms are the same. So the
record is the league's draft and keeper list, keyed by player, with no team.

Sources for the 2026 season:
- the completed 2026 draft (backend/data/fixtures/retro_2026/draft_state_2026.json,
  captured from production): the pick each player was drafted with;
- the 2026 keepers with the round they used and their keeper season
  (backend/data/seed_draft_order.py, which holds the league's keeper sheet).
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from backend.data.name_matching import normalize_name
from backend.keepers.rules import PriorStatus

FIXTURES = Path(__file__).resolve().parent.parent / "data" / "fixtures"


def name_key(name: str) -> str:
    """A player name reduced for matching across sheets: accents, case,
    suffixes and punctuation removed ("Pete Crow-Armstrong" and
    "Pete Crow Armstrong" agree)."""
    return re.sub(r"[^a-z0-9]+", " ", normalize_name(name)).strip()


def round_of_pick(pick_index: int, round_starts: list[int]) -> int:
    """1-based round of a 0-based pick index, from the draft's round starts.

    Rounds after the 25th are supplemental: teams short of 25 picks after
    trades draft in them.
    """
    round_number = 0
    for i, start in enumerate(round_starts):
        if start <= pick_index:
            round_number = i + 1
    if round_number == 0:
        raise ValueError(f"pick {pick_index} precedes the draft")
    return round_number


def _seasons_kept(label: str) -> int:
    match = re.match(r"(\d)", label)
    if not match:
        raise ValueError(f"unreadable keeper year {label!r}")
    return int(match.group(1))


def statuses_from_draft(state: dict, keeper_seasons: dict[int, int]) -> dict[int, PriorStatus]:
    """PriorStatus per mlb_id from a completed draft state.

    `state` is the draft board's saved state (pickLog, roundStarts,
    leagueKeepers); `keeper_seasons` maps each keeper's mlb_id to which keeper
    season it was. A keeper's cost is the round of the pick it used.
    """
    round_starts = state["roundStarts"]
    statuses: dict[int, PriorStatus] = {}
    for entry in state["pickLog"]:
        statuses[entry["mlbId"]] = PriorStatus(
            drafted_round=round_of_pick(entry["pickIndex"], round_starts))
    for keeper in state["leagueKeepers"]:
        mlb_id = keeper["mlb_id"]
        if mlb_id not in keeper_seasons:
            raise ValueError(f"no keeper season for {keeper['playerName']} ({mlb_id})")
        statuses[mlb_id] = PriorStatus(kept_cost=keeper["roundCost"],
                                       seasons_kept=keeper_seasons[mlb_id])
    return statuses


def _load_2026() -> dict[int, PriorStatus]:
    from backend.data.seed_draft_order import KEEPERS

    state = json.loads((FIXTURES / "retro_2026" / "draft_state_2026.json").read_text())
    seasons = {mlb_id: _seasons_kept(label) for _, _, _, label, mlb_id in KEEPERS}
    return statuses_from_draft(state, seasons)


_LOADERS = {2026: _load_2026}


def prior_statuses(season: int) -> dict[int, PriorStatus]:
    """Every drafted or kept player's status at the end of `season`, by mlb_id.

    A player missing from the result went undrafted that season.
    """
    if season not in _LOADERS:
        raise ValueError(
            f"No draft record for {season}; add one to backend/keepers/history.py")
    return _LOADERS[season]()
