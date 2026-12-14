"""Pick value curves and multi-year keeper value."""

import json
import math
from pathlib import Path

import numpy as np
import pytest

from backend.data import seed_draft_order as seed
from backend.keepers import value as V
from backend.keepers.rules import KeeperStatus, PickTrade, team_picks

FIXTURES = Path(__file__).resolve().parents[3] / "backend/data/fixtures"
CURVE = V.PickCurve(a=6.0, b=-1.6, observed={})  # roughly the 2026 board's shape


def _json(path):
    return json.loads((FIXTURES / path).read_text())


# ── Curves ──

def test_fit_recovers_a_log_curve():
    observed = {n: 5.0 - 2.0 * math.log(n) for n in range(1, 251)}
    curve = V.PickCurve.fit(observed)
    assert curve.a == pytest.approx(5.0) and curve.b == pytest.approx(-2.0)
    assert curve.pick(1) == pytest.approx(5.0)
    assert curve.round(1) == pytest.approx(curve.pick(5.5))
    assert curve.round(25) == pytest.approx(curve.pick(245.5))


def test_an_earlier_pick_in_a_round_is_worth_more():
    curve = V.PickCurve(a=9.0, b=-1.8, observed={})
    assert curve.pick(1) > curve.round(1) > curve.pick(10)


def test_league_curve_is_the_mean_of_each_rounds_ranks_without_keepers():
    board = [V.BoardPlayer(i, 300.0 - i) for i in range(300)]
    curve = V.league_curve(board, kept_ids={0, 1})
    assert curve.observed[5.5] == pytest.approx(np.mean([300.0 - i for i in range(2, 12)]))


def test_when_rivals_follow_our_board_our_pick_is_the_next_best_player():
    # ADP equal to board rank and no noise: each pick takes the next player.
    board = [V.BoardPlayer(i, 1000.0 - i, adp=float(i + 1)) for i in range(400)]
    order = [9, 10, 7, 5, 4, 3, 2, 8, 6, 1]
    picks = team_picks(order)
    saved = V.ADP_SIGMA_INTERCEPT, V.ADP_SIGMA_SLOPE
    V.ADP_SIGMA_INTERCEPT, V.ADP_SIGMA_SLOPE = 0.0, 0.0
    try:
        curves = V.pick_curves(board, picks, order, my_team=8, kept_ids=set(),
                               used_picks=set(), sims=3)
    finally:
        V.ADP_SIGMA_INTERCEPT, V.ADP_SIGMA_SLOPE = saved
    assert curves.ours.observed[8] == 1000.0 - 7     # 8th overall
    assert curves.ours.observed[13] == 1000.0 - 12   # 13th overall


def test_keeper_picks_are_skipped_in_the_draft_sequence():
    order = [1, 2]
    picks = team_picks(order, num_rounds=2, max_picks=2)
    sequence = V.draft_sequence(picks, used={(1, 1)}, draft_order=order)
    assert sequence == [(2, 1, 2), (2, 2, 3), (1, 2, 4)]


def test_supplemental_picks_follow_round_25():
    order = [1, 2]
    picks = team_picks(order, [PickTrade(1, 2, 2)], num_rounds=2, max_picks=2)
    sequence = V.draft_sequence(picks, used=set(), draft_order=order)
    assert sequence[-1] == (1, 26, 51)
    assert len([s for s in sequence if s[0] == 2]) == 2   # capped at 2 picks


# ── Calibration against the 2026 draft ──

@pytest.fixture(scope="module")
def draft_2026():
    board_json = _json("retro_2026/preseason_board.json")
    adp = {int(k): v for k, v in _json("retro_2026/adp_draftday_2026.json")["adp_by_mlb_id"].items()}
    board = [V.BoardPlayer(p["mlb_id"], p["total_zscore"], adp.get(p["mlb_id"]))
             for p in board_json["hitters"] + board_json["pitchers"]
             if p.get("total_zscore") is not None]
    state = _json("retro_2026/draft_state_2026.json")
    kept = {k["mlb_id"] for k in state["leagueKeepers"]}
    trades = [PickTrade(seed.MANAGER_TO_TEAM_ID[a], rnd, seed.MANAGER_TO_TEAM_ID[b])
              for a, b, rnd in seed.PICK_TRADES]
    picks = team_picks(seed.DRAFT_ORDER, trades)
    used = set()
    for keeper in state["leagueKeepers"]:
        pick = next(p for p in picks[keeper["teamId"]].picks
                    if p.round == keeper["roundCost"] and (p.original_team, p.round) not in used)
        used.add((pick.original_team, pick.round))
    curves = V.pick_curves(board, picks, seed.DRAFT_ORDER, my_team=8, kept_ids=kept,
                           used_picks=used, sims=200)
    decisions = _json("retro_2026/draft_decisions.json")["picks"]
    return curves, decisions


def test_our_curve_matches_the_best_player_we_had_available_in_2026(draft_2026):
    curves, decisions = draft_2026
    ours = [p for p in decisions if p["team_id"] == 8]
    errors = [curves.ours.pick(p["pick_index"] + 1) - (p["board_value"] - p["board_regret"])
              for p in ours]
    assert len(errors) == 21
    assert math.sqrt(np.mean(np.square(errors))) < 0.7
    assert abs(np.mean(errors)) < 0.3


def test_league_curve_matches_the_2026_round_means(draft_2026):
    curves, decisions = draft_2026
    by_round = {}
    for p in decisions:
        if p["round"] <= 25:
            by_round.setdefault(p["round"], []).append(p["board_value"])
    errors = [curves.league.round(r) - np.mean(v) for r, v in by_round.items()]
    assert math.sqrt(np.mean(np.square(errors))) < 0.7


def test_persistence_constants_are_what_the_rankings_measure():
    board_json = _json("retro_2026/preseason_board.json")
    values = sorted((p["total_zscore"] for p in board_json["hitters"] + board_json["pitchers"]
                     if p.get("total_zscore") is not None), reverse=True)
    at_rank = lambda rank: values[min(rank, len(values)) - 1]

    def ranks(season):
        out = {}
        for source in _json(f"league_history/rankings_resolution_{season}.json")["sources"]:
            for row in source["rankings"]:
                if row.get("mlb_id") and row.get("rank") and row["mlb_id"] not in out:
                    out[row["mlb_id"]] = row["rank"]
        return out

    pairs = []
    for this, nxt in [(2023, 2024), (2024, 2025), (2025, 2026)]:
        now, later = ranks(this), ranks(nxt)
        unranked = max(later.values()) + 50
        pairs += [(at_rank(rank), at_rank(later.get(pid, unranked)))
                  for pid, rank in now.items() if rank <= 200]
    slope, intercept, sd = V.measure_persistence(pairs)
    assert len(pairs) == 599
    assert slope == pytest.approx(V.PERSISTENCE_SLOPE, abs=0.005)
    assert intercept == pytest.approx(V.PERSISTENCE_INTERCEPT, abs=0.005)
    assert sd == pytest.approx(V.PERSISTENCE_SD, abs=0.005)


# ── Future value ──

def test_normal_call_matches_simulation():
    rng = np.random.default_rng(1)
    draws = rng.normal(1.0, 2.0, 400_000)
    assert V._normal_call(1.0, 2.0, 1.5) == pytest.approx(np.maximum(0, draws - 1.5).mean(), abs=0.01)


def test_no_seasons_left_means_no_future_value():
    assert V.future_value(5.0, 2, seasons_left=0, curve=CURVE) == 0.0


def test_future_value_grows_with_value_and_seasons_left():
    one = V.future_value(3.0, 20, 1, CURVE)
    two = V.future_value(3.0, 20, 2, CURVE)
    better = V.future_value(5.0, 20, 2, CURVE)
    assert 0 < one < two < better


def test_a_player_not_worth_keeping_now_still_has_some_option_value():
    # Well below what the R20 pick drafts next season, but could improve.
    assert V.next_season_mean(-5.0) < CURVE.round(20) - 2
    assert 0 < V.future_value(-5.0, 25, 2, CURVE) < 0.2


def test_future_weight_zero_counts_this_season_only():
    assert V.future_value(5.0, 20, 2, CURVE, weight=0.0) == 0.0


def test_one_season_left_matches_a_direct_expectation():
    cost = 20
    mean = V.next_season_mean(3.0)
    expected = V._normal_call(mean, V.PERSISTENCE_SD, CURVE.round(15))
    assert V.future_value(3.0, cost, 1, CURVE) == pytest.approx(expected)


def test_keeper_value_combines_surplus_and_future():
    status = KeeperStatus(True, 1, 20)
    kv = V.keeper_value(4.0, 20, status, CURVE)
    assert kv.surplus == pytest.approx(4.0 - CURVE.round(20))
    exact = V.keeper_value(4.0, 20, status, CURVE, pick_number=193)
    assert exact.surplus == pytest.approx(4.0 - CURVE.pick(193))
    assert kv.seasons_left == 2
    assert kv.total == pytest.approx(kv.surplus + kv.future)
    last = V.keeper_value(4.0, 2, KeeperStatus(True, 3, 2), CURVE)
    assert last.future == 0.0 and last.seasons_left == 0
