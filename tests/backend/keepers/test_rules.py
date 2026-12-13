"""Keeper rules: cost escalation, season limit, pick ownership and placement."""

import pytest

from backend.keepers.rules import (
    KeeperAssignmentError,
    KeeperStatus,
    PickTrade,
    PriorStatus,
    assign_keeper_picks,
    escalate,
    next_status,
    snake_overall,
    team_picks,
)

ORDER_2027 = [9, 10, 7, 5, 4, 3, 2, 8, 6, 1]


def test_undrafted_player_costs_r25_r20_r15_for_a_team_with_its_25th():
    picks = team_picks(ORDER_2027)[8]
    year1 = next_status(PriorStatus())
    assert year1.nominal_cost is None and year1.season == 1
    assert assign_keeper_picks([("p", year1)], picks)[0].cost == 25
    year2 = next_status(PriorStatus(kept_cost=25, seasons_kept=1))
    assert (year2.season, year2.nominal_cost) == (2, 20)
    year3 = next_status(PriorStatus(kept_cost=20, seasons_kept=2))
    assert (year3.season, year3.nominal_cost, year3.seasons_left) == (3, 15, 0)
    assert not next_status(PriorStatus(kept_cost=15, seasons_kept=3)).eligible


def test_drafted_player_costs_the_round_drafted_then_five_earlier():
    first = next_status(PriorStatus(drafted_round=12))
    assert (first.season, first.nominal_cost, first.seasons_left) == (1, 12, 2)
    assert escalate(12) == 7
    assert escalate(12, 2) == 2


def test_cost_never_goes_earlier_than_round_one():
    assert escalate(3) == 1
    assert next_status(PriorStatus(kept_cost=1, seasons_kept=1)).nominal_cost == 1


def test_snake_order_reverses_even_rounds():
    assert snake_overall(1, 8, ORDER_2027) == 7    # we pick 8th
    assert snake_overall(2, 8, ORDER_2027) == 12   # 13th overall
    assert snake_overall(3, 8, ORDER_2027) == 27   # 28th overall


def test_a_traded_pick_moves_to_its_new_team():
    picks = team_picks(ORDER_2027, [PickTrade(original_team=9, round=3, to_team=8)])
    assert 3 in [p.round for p in picks[8].picks if p.original_team == 9]
    assert 3 not in picks[9].regular_rounds
    assert picks[9].supplemental == 1


def test_the_cap_drops_a_teams_latest_picks():
    trades = [PickTrade(original_team=9, round=r, to_team=8) for r in (4, 6)]
    ours = team_picks(ORDER_2027, trades)[8]
    assert len(ours.picks) == 25
    assert [p.round for p in ours.lost] == [24, 25]
    assert ours.last_round == 23


def test_a_pick_traded_twice_belongs_to_its_last_receiver():
    trades = [PickTrade(9, 5, 8), PickTrade(9, 5, 1)]
    picks = team_picks(ORDER_2027, trades)
    assert 5 in [p.round for p in picks[1].picks if p.original_team == 9]
    assert all(p.original_team != 9 for p in picks[8].picks)


def test_trading_a_pick_nobody_has_is_refused():
    with pytest.raises(ValueError):
        team_picks(ORDER_2027, [PickTrade(original_team=9, round=26, to_team=8)])


def _status(cost, season=1):
    return KeeperStatus(True, season, cost)


def test_clashing_keepers_move_to_earlier_rounds():
    picks = team_picks(ORDER_2027)[8]
    undrafted = KeeperStatus(True, 1, None)
    costs = assign_keeper_picks([("a", undrafted), ("b", undrafted), ("c", undrafted),
                                 ("d", _status(9))], picks)
    assert sorted(c.cost for c in costs) == [9, 23, 24, 25]
    assert sum(c.moved for c in costs) == 2


def test_two_picks_in_a_round_hold_two_keepers_there():
    picks = team_picks(ORDER_2027, [PickTrade(original_team=6, round=16, to_team=8)])[8]
    costs = assign_keeper_picks([("a", _status(16)), ("b", _status(16))], picks)
    assert [c.cost for c in costs] == [16, 16]
    assert not any(c.moved for c in costs)


def test_a_keeper_whose_round_was_traded_away_moves_earlier():
    picks = team_picks(ORDER_2027, [PickTrade(original_team=8, round=10, to_team=9)])[8]
    (cost,) = assign_keeper_picks([("a", _status(10))], picks)
    assert (cost.nominal_cost, cost.cost) == (10, 9)


def test_an_undrafted_keeper_costs_the_last_round_after_the_cap():
    trades = [PickTrade(original_team=9, round=r, to_team=8) for r in (2, 3, 4)]
    picks = team_picks(ORDER_2027, trades)[8]
    (cost,) = assign_keeper_picks([("a", KeeperStatus(True, 1, None))], picks)
    assert cost.cost == 22


def test_more_than_four_keepers_or_an_ineligible_one_is_refused():
    picks = team_picks(ORDER_2027)[8]
    with pytest.raises(KeeperAssignmentError, match="limit"):
        assign_keeper_picks([(i, _status(20 - i)) for i in range(5)], picks)
    with pytest.raises(KeeperAssignmentError, match="can't be kept"):
        assign_keeper_picks([("a", KeeperStatus(False, 4, None, "already kept 3 seasons"))], picks)


def test_no_free_pick_early_enough_is_refused():
    trades = [PickTrade(original_team=8, round=1, to_team=9)]
    picks = team_picks(ORDER_2027, trades)[8]
    with pytest.raises(KeeperAssignmentError, match="no free pick"):
        assign_keeper_picks([("a", _status(1))], picks)
