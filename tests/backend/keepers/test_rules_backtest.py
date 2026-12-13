"""The keeper rules reproduce the league's own 2026 keeper sheet.

Inputs are what the league knew before the 2026 deadline: the 2025 draft, the
2025 keepers, and the 2026 draft order and pick trades. The sheet records the
round each 2026 keeper actually cost.

Two entries are sheet errors (confirmed with the league, December 2026): Cade
Smith was a 2025 R16 pick but is recorded at the undrafted price, and Kyle
Stowers was undrafted but is recorded at R20 rather than Mercado's last round.
"""

import json
from collections import Counter, defaultdict
from pathlib import Path

import pytest

from backend.data import seed_draft_order as seed
from backend.keepers.history import name_key
from backend.keepers.rules import (
    PickTrade,
    PriorStatus,
    assign_keeper_picks,
    next_status,
    team_picks,
)

HISTORY = Path(__file__).resolve().parents[3] / "backend/data/fixtures/league_history"
SHEET_ERRORS = {"Cade Smith", "Kyle Stowers"}


def _load(name):
    return json.loads((HISTORY / name).read_text())


@pytest.fixture(scope="module")
def backtest():
    prior = {}
    for pick in _load("drafts_2025.json")["picks"]:
        # A supplemental pick has no round on the sheet; it falls after R25.
        drafted = pick["round"] if pick["round"] is not None else 26
        prior[name_key(pick["player_name"])] = PriorStatus(drafted_round=drafted)
    for keeper in _load("keepers_2025.json")["keepers"]:
        prior[name_key(keeper["player_name"])] = PriorStatus(
            kept_cost=keeper["round_cost"], seasons_kept=keeper["seasons_kept"])

    trades = [PickTrade(seed.MANAGER_TO_TEAM_ID[a], rnd, seed.MANAGER_TO_TEAM_ID[b])
              for a, b, rnd in seed.PICK_TRADES]
    picks = team_picks(seed.DRAFT_ORDER, trades)

    sheet = _load("keepers_2026.json")["keepers"]
    by_team = defaultdict(list)
    for row in sheet:
        by_team[seed.MANAGER_TO_TEAM_ID[row["manager"]]].append(row)

    results = {}
    for team, rows in by_team.items():
        statuses = [(row["player_name"],
                     next_status(prior.get(name_key(row["player_name"]), PriorStatus())))
                    for row in rows]
        costs = {c.key: c for c in assign_keeper_picks(statuses, picks[team])}
        results[team] = [(row, dict(statuses)[row["player_name"]], costs[row["player_name"]])
                         for row in rows]
    return results, picks


def test_seasons_kept_match_the_sheet(backtest):
    results, _ = backtest
    for rows in results.values():
        for row, status, _ in rows:
            assert status.season == row["seasons_kept"], row["player_name"]


def test_each_teams_keeper_rounds_match_the_sheet(backtest):
    # Keepers with the same price can swap rounds between them (which of two
    # undrafted keepers takes R25 and which R24 is the team's choice), so a
    # team's rounds are compared as a set.
    results, _ = backtest
    checked = 0
    for team, rows in results.items():
        if any(row["player_name"] in SHEET_ERRORS for row, _, _ in rows):
            continue
        sheet = Counter(row["round_cost"] for row, _, _ in rows)
        rules = Counter(cost.cost for _, _, cost in rows)
        assert rules == sheet, seed.TEAM_ID_TO_MANAGER[team]
        checked += 1
    assert checked == 8


def test_keepers_never_cost_later_than_their_rules_price(backtest):
    results, _ = backtest
    for rows in results.values():
        for row, _, cost in rows:
            if row["player_name"] not in SHEET_ERRORS:
                assert row["round_cost"] <= cost.nominal_cost, row["player_name"]


def test_the_pick_cap_sets_berrys_last_round(backtest):
    # 32 picks after trades; the cap leaves nothing after R18, and Berry's
    # three undrafted keepers cost R18, R17 and R16.
    _, picks = backtest
    berry = picks[seed.MANAGER_TO_TEAM_ID["Russell Berry"]]
    assert berry.last_round == 18
    assert [p.round for p in berry.lost] == [19, 20, 21, 22, 23, 24, 25]
    assert picks[seed.MANAGER_TO_TEAM_ID["Eric Mercado"]].last_round == 24


def test_the_sheet_errors_are_what_the_rules_say_they_are(backtest):
    results, _ = backtest
    found = {row["player_name"]: (row, cost) for rows in results.values()
             for row, _, cost in rows if row["player_name"] in SHEET_ERRORS}
    smith_row, smith = found["Cade Smith"]
    assert (smith_row["round_cost"], smith.cost) == (24, 16)
    stowers_row, stowers = found["Kyle Stowers"]
    assert stowers_row["round_cost"] == 20 and stowers.nominal_cost == 24
