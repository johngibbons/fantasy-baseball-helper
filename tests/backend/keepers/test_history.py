"""2027 keeper terms read from the 2026 draft record."""

import pytest

from backend.keepers.history import name_key, prior_statuses, round_of_pick, statuses_from_draft
from backend.keepers.rules import PriorStatus, next_status

SOTO, CHOURIO, KURTZ, SKUBAL, CADE_SMITH = 665742, 694192, 701762, 669373, 671922


@pytest.fixture(scope="module")
def statuses():
    return prior_statuses(2026)


def test_name_key_ignores_punctuation_accents_and_suffixes():
    assert name_key("Pete Crow-Armstrong") == name_key("Pete Crow Armstrong")
    assert name_key("Cristopher Sánchez") == "cristopher sanchez"
    assert name_key("Bobby Witt Jr.") == "bobby witt"


def test_round_of_pick_follows_the_drafts_own_round_starts():
    starts = [0, 10, 20, 29]  # round 3 is short: a team lost its pick
    assert round_of_pick(0, starts) == 1
    assert round_of_pick(19, starts) == 2
    assert round_of_pick(28, starts) == 3
    assert round_of_pick(29, starts) == 4


def test_every_2026_pick_is_on_record(statuses):
    assert len(statuses) == 250
    kept = [s for s in statuses.values() if s.kept_cost is not None]
    assert len(kept) == 40


def test_2027_terms_for_known_players(statuses):
    # Soto: kept R1 in 2026, first season -> second season, still R1.
    soto = next_status(statuses[SOTO])
    assert (soto.season, soto.nominal_cost) == (2, 1)
    # Chourio: second season at R7 -> third and last at R2.
    chourio = next_status(statuses[CHOURIO])
    assert (chourio.season, chourio.nominal_cost, chourio.seasons_left) == (3, 2, 0)
    # Kurtz: undrafted pickup kept at R25 -> second season at R20.
    kurtz = next_status(statuses[KURTZ])
    assert (kurtz.season, kurtz.nominal_cost) == (2, 20)
    # Skubal: third season in 2026 -> no longer keepable.
    assert not next_status(statuses[SKUBAL]).eligible


def test_a_keeper_is_priced_from_the_pick_it_used(statuses):
    # The sheet put Cade Smith at R24 (it should have been R16); the 2026
    # draft used Barron's R24 pick, so 2027 continues from R24.
    assert statuses[CADE_SMITH] == PriorStatus(kept_cost=24, seasons_kept=1)
    assert next_status(statuses[CADE_SMITH]).nominal_cost == 19


def test_a_drafted_player_costs_the_round_drafted(statuses):
    drafted = [s for s in statuses.values() if s.kept_cost is None]
    assert {s.drafted_round for s in drafted} <= set(range(1, 29))
    first_round = [s for s in drafted if s.drafted_round == 1]
    assert len(first_round) == 10 - 4  # four first-round picks were keepers


def test_supplemental_picks_are_priced_as_undrafted():
    state = {
        # 2 teams over 25 rounds, then one supplemental round
        "roundStarts": [2 * r for r in range(26)],
        "pickLog": [{"mlbId": 1, "pickIndex": 49}, {"mlbId": 2, "pickIndex": 50}],
        "leagueKeepers": [],
    }
    statuses = statuses_from_draft(state, {})
    assert statuses[2].drafted_round == 26
    assert next_status(statuses[1]).nominal_cost == 25
    assert next_status(statuses[2]).nominal_cost is None


def test_an_unknown_season_is_refused():
    with pytest.raises(ValueError, match="No draft record for 2019"):
        prior_statuses(2019)
