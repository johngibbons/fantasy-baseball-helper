"""The keeper lab on a synthetic league."""

import pytest

from backend.keepers.lab import (
    BoardEntry,
    KeeperLab,
    LeagueInput,
    RosterPlayer,
    TradeProposal,
    resolve_rosters,
)
from backend.keepers.rules import PickTrade, PriorStatus

ORDER = [9, 10, 7, 5, 4, 3, 2, 8, 6, 1]
ME, RIVAL = 8, 9


def _board(n=400):
    # Values fall off like a real board; ADP follows value.
    return [BoardEntry(mlb_id=i, name=f"Player {i}", value=10.0 - 2.2 * (i ** 0.32),
                       adp=float(i), position="OF", player_type="hitter")
            for i in range(1, n + 1)]


def _league(**overrides):
    board = _board()
    statuses = {}
    rosters = {team: [] for team in ORDER}
    # Our team: a cheap star (undrafted pickup), a fair-priced player, a third-
    # season keeper who can't be kept again, and filler drafted late.
    rosters[ME] = [RosterPlayer("Player 20", 20), RosterPlayer("Player 30", 30),
                   RosterPlayer("Player 5", 5), RosterPlayer("Player 300", 300)]
    statuses[30] = PriorStatus(drafted_round=3)
    statuses[5] = PriorStatus(kept_cost=6, seasons_kept=3)
    statuses[300] = PriorStatus(drafted_round=24)
    # The rival: six players worth keeping, two more than the limit.
    rival_ids = [40, 45, 50, 55, 60, 65]
    rosters[RIVAL] = [RosterPlayer(f"Player {i}", i) for i in rival_ids]
    for i in rival_ids:
        statuses[i] = PriorStatus(drafted_round=20)
    league = LeagueInput(draft_order=ORDER, my_team=ME, rosters=rosters, board=board,
                         statuses=statuses, sims=40)
    for key, value in overrides.items():
        setattr(league, key, value)
    return league


@pytest.fixture(scope="module")
def report():
    lab = KeeperLab(_league())
    return lab, lab.report()


def test_our_best_keepers_skip_the_ineligible_and_the_poor_value(report):
    _, result = report
    ours = result.teams[ME]
    assert ours.keepers.ids == {20}
    assert ("Player 5", "already kept 3 seasons") in ours.ineligible
    cheap = next(r for r in ours.candidates if r.mlb_id == 20)
    assert cheap.nominal_cost == 25 and cheap.kept
    assert cheap.standalone.total > 0
    poor = next(r for r in ours.candidates if r.mlb_id == 300)
    assert poor.standalone.total < 0 and not poor.kept


def test_a_team_keeps_at_most_four_and_its_extras_are_targets(report):
    _, result = report
    rival = result.teams[RIVAL]
    assert len(rival.keepers.keepers) == 4
    # All six would be worth keeping on their own.
    assert all(r.standalone.total > 0 for r in rival.candidates)
    extras = [r for r in rival.candidates if not r.kept]
    assert len(extras) == 2
    for row in extras:
        assert row.cost_to_team == pytest.approx(0.0, abs=1e-9)   # they lose them anyway
        assert row.value_to_us > 0
    # Prying away one of their four costs them something.
    kept_row = next(r for r in rival.candidates if r.kept)
    assert kept_row.cost_to_team < 0


def test_clashing_keepers_use_earlier_picks(report):
    _, result = report
    costs = sorted(k.cost for k in result.teams[RIVAL].keepers.keepers)
    assert costs == [17, 18, 19, 20]


def test_the_pick_curves_are_steep_early_and_flat_late(report):
    lab, _ = report
    ours, league = lab.curves.ours, lab.curves.league
    assert ours.pick(8) > ours.pick(48) > ours.pick(198)
    assert league.pick(1) > league.pick(250)


def test_trading_a_late_pick_for_an_extra_keeper_helps_us(report):
    lab, _ = report
    extra = next(r for r in lab.report().teams[RIVAL].candidates if not r.kept)
    trade = TradeProposal(team_a=ME, team_b=RIVAL, a_picks=((ME, 22),), b_players=(extra.mlb_id,))
    result = lab.evaluate_trade(trade)
    assert result.delta_a > 0
    assert extra.mlb_id in result.keepers_a.ids
    # The rival gains a pick for a player it would have lost.
    assert result.delta_b > 0


def test_acquiring_a_pick_can_cost_a_team_its_last_round(report):
    lab, _ = report
    # Two extra picks take us to 27: the cap drops our R24 and R25, so our
    # undrafted keeper now costs R23.
    trade = TradeProposal(team_a=ME, team_b=RIVAL, b_picks=((RIVAL, 10), (RIVAL, 11)))
    result = lab.evaluate_trade(trade)
    (kept,) = [k for k in result.keepers_a.keepers if k.mlb_id == 20]
    assert kept.cost == 23
    assert result.delta_a > 0 > result.delta_b


def test_a_trade_must_use_what_each_team_has(report):
    lab, _ = report
    with pytest.raises(ValueError, match="doesn't have players"):
        lab.evaluate_trade(TradeProposal(ME, RIVAL, a_players=(40,)))
    with pytest.raises(ValueError, match="doesn't own picks"):
        lab.evaluate_trade(TradeProposal(ME, RIVAL, a_picks=((RIVAL, 3),)))


def test_pick_trades_already_made_are_respected():
    lab = KeeperLab(_league(pick_trades=[PickTrade(original_team=ME, round=25, to_team=RIVAL)]))
    ours = lab.report().teams[ME]
    assert ours.last_round == 24
    assert next(r for r in ours.candidates if r.mlb_id == 20).nominal_cost == 24


def test_roster_names_resolve_to_the_board():
    board = [BoardEntry(1, "Will Smith", 2.0, player_type="hitter"),
             BoardEntry(2, "Will Smith", 0.5, player_type="pitcher"),
             BoardEntry(3, "Pete Crow-Armstrong", 3.0, player_type="hitter")]
    rosters = {1: [RosterPlayer("Will Smith", player_type="pitcher"),
                   RosterPlayer("Pete Crow Armstrong"),
                   RosterPlayer("Nobody Atall")]}
    resolved = resolve_rosters(rosters, board)[1]
    assert [p.mlb_id for p in resolved] == [2, 3, None]


def test_players_off_the_board_are_reported_unmatched():
    league = _league()
    league.rosters[ME] = league.rosters[ME] + [RosterPlayer("Retired Guy")]
    result = KeeperLab(league).report()
    assert "Retired Guy" in result.teams[ME].unmatched


def test_suggested_trades_help_both_sides_best_first(report):
    lab, result = report
    deals = result.mutual_trades
    assert deals, "the rival's surplus of keepers should make some deal work for both"
    for deal in deals:
        assert deal.team == RIVAL
        assert deal.gain_us > 0.05 and deal.gain_them > 0.05
        # The search's numbers are what the trade calculator would say.
        check = lab.evaluate_trade(TradeProposal(ME, deal.team, deal.give_players, deal.get_players,
                                                 deal.give_picks))
        assert check.delta_a == pytest.approx(deal.gain_us)
        assert check.delta_b == pytest.approx(deal.gain_them)
    scores = [d.score for d in deals]
    assert scores == sorted(scores, reverse=True)
    assert len({d.get_players for d in deals}) == len(deals)   # one deal per player


def test_no_suggested_trades_when_asked_not_to_search():
    assert KeeperLab(_league()).report(find_mutual=False).mutual_trades == []


def test_no_suggested_trades_when_no_rival_has_a_player_we_want():
    league = _league()
    league.rosters[RIVAL] = [RosterPlayer("Player 390", 390)]
    league.statuses[390] = PriorStatus(drafted_round=1)
    assert KeeperLab(league).report().mutual_trades == []
