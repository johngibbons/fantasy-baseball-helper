"""Team needs: the same player is worth more to a team short of what he does."""

import pytest

from backend.keepers import needs
from backend.keepers.lab import BoardEntry, KeeperLab, LeagueInput, RosterPlayer
from backend.keepers.rules import PriorStatus

ORDER = [9, 10, 7, 5, 4, 3, 2, 8, 6, 1]
ME, RIVAL = 8, 9
HITTING = (0.25, 0.25, 0.25, 0.1, 0.15, 0, 0, 0, 0, 0)
PITCHING = (0, 0, 0, 0, 0, 0.3, 0.3, 0.2, 0.2, 0)


def test_an_average_team_has_no_adjustment():
    model = needs.Needs(mean=(1.0,) * needs.N, spread=2.0)
    assert model.adjustment((1.0,) * needs.N) == pytest.approx(0.0)


def _gain(model, edge):
    """What one more unit of a category is worth, beyond its plain unit, to a
    team `edge` units from the league average in it."""
    at = tuple(edge if c == 3 else 0.0 for c in range(needs.N))
    one_more = tuple(1.0 if c == 3 else 0.0 for c in range(needs.N))
    return model.adjustment(needs.add(at, one_more)) - model.adjustment(at)


def test_a_category_is_worth_most_to_a_team_in_contention_for_it():
    model = needs.Needs(mean=needs.ZERO, spread=2.0)
    even = _gain(model, -0.5)
    # Already long: another unit rarely wins the category more often.
    assert _gain(model, 3.0) < even
    # Far behind: another unit rarely wins it either.
    assert _gain(model, -4.0) < even


def test_the_spread_has_a_floor():
    flat = [needs.ZERO] * 10
    assert needs.Needs.from_profiles(flat).spread == needs.MIN_SPREAD


def _league(team_needs):
    """We keep four pitchers and have a fifth; the rival keeps four hitters and
    has a fifth. Each fifth is worth about the same on the board."""
    board = []
    for i in range(1, 401):
        value = 10.0 - 2.2 * (i ** 0.32)
        shares = PITCHING if i % 2 else HITTING
        board.append(BoardEntry(i, f"Player {i}", value, float(i), "SP" if i % 2 else "OF",
                                "pitcher" if i % 2 else "hitter",
                                tuple((value + 3.0) * w for w in shares)))
    ours, theirs = [11, 13, 15, 17, 19], [12, 14, 16, 18, 20]
    rosters = {team: [] for team in ORDER}
    rosters[ME] = [RosterPlayer(f"Player {i}", i) for i in ours]
    rosters[RIVAL] = [RosterPlayer(f"Player {i}", i) for i in theirs]
    statuses = {i: PriorStatus(drafted_round=10) for i in ours + theirs}
    return LeagueInput(draft_order=ORDER, my_team=ME, rosters=rosters, board=board,
                       statuses=statuses, sims=40, team_needs=team_needs)


def test_teams_long_in_different_categories_find_a_swap_that_helps_both():
    with_needs = KeeperLab(_league(True)).report().mutual_trades
    swaps = [d for d in with_needs if d.give_players]
    assert swaps, "a pitcher for a hitter should help both teams once needs count"
    for d in swaps:
        assert d.team == RIVAL and d.gain_us > 0.05 and d.gain_them > 0.05
        assert d.give_players[0] % 2 == 1 and d.get_players[0] % 2 == 0   # our pitcher, their hitter


def test_without_needs_the_same_swap_helps_only_one_side():
    plain = KeeperLab(_league(False)).report().mutual_trades
    assert not [d for d in plain if d.give_players]


def test_needs_never_cost_a_team_a_keeper_worth_more_than_his_pick():
    """Four keepers all long in steals: the fit penalty is steep, but each is
    worth more than his pick, so all four are kept (the draft fills the rest)."""
    league = _league(True)
    speed = tuple(8.0 if c == 3 else 0.0 for c in range(needs.N))
    ours = [11, 13, 15, 17]
    league.board = [BoardEntry(b.mlb_id, b.name, b.value, b.adp, b.position, b.player_type,
                               speed if b.mlb_id in ours else b.cats) for b in league.board]
    league.rosters[ME] = [RosterPlayer(f"Player {i}", i) for i in ours]
    lab = KeeperLab(league)
    position = lab.position(ME, lab.roster_ids(ME), lab.picks[ME])
    assert position.keepers.ids == set(ours)
    assert lab.needs_adjustment(position.keepers, lab.picks[ME]) < 0   # the penalty is real
