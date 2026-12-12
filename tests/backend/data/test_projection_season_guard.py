"""Offseason FanGraphs fetches must not store last season's rest-of-season
leftovers under the new season."""

from datetime import date

import pytest

from backend.data import projections
from backend.data.projections import _check_full_season_projection, _is_preseason

DECEMBER = date(2026, 12, 12)
JULY = date(2027, 7, 1)

# Rest-of-season leftovers right after a season ends: everyone has a few PA.
LEFTOVER_HITTERS = [{"PA": str(n % 12)} for n in range(600)]
LEFTOVER_PITCHERS = [{"IP": "1.2"} for _ in range(600)]
# A real preseason projection: hundreds of regulars.
FULL_HITTERS = [{"PA": "620"} for _ in range(220)] + [{"PA": "150"} for _ in range(400)]
FULL_PITCHERS = [{"IP": "165.1"} for _ in range(90)] + [{"IP": "60"} for _ in range(300)]


def test_preseason_runs_until_mid_march_of_the_season():
    assert _is_preseason(2027, DECEMBER)
    assert _is_preseason(2027, date(2027, 3, 14))
    assert not _is_preseason(2027, date(2027, 3, 15))
    assert not _is_preseason(2027, JULY)


@pytest.mark.parametrize("data,stats", [(LEFTOVER_HITTERS, "bat"), (LEFTOVER_PITCHERS, "pit")])
def test_rejects_leftovers_before_the_season(data, stats):
    with pytest.raises(ValueError, match="Not a full-season 2027 projection"):
        _check_full_season_projection(data, stats, 2027, today=DECEMBER)


def test_rejects_an_empty_payload_before_the_season():
    with pytest.raises(ValueError):
        _check_full_season_projection([], "bat", 2027, today=DECEMBER)


@pytest.mark.parametrize("data,stats", [(FULL_HITTERS, "bat"), (FULL_PITCHERS, "pit")])
def test_accepts_a_full_season_projection(data, stats):
    _check_full_season_projection(data, stats, 2027, today=DECEMBER)


@pytest.mark.parametrize("data,stats", [(LEFTOVER_HITTERS, "bat"), (LEFTOVER_PITCHERS, "pit")])
def test_in_season_rest_of_season_volumes_are_allowed(data, stats):
    _check_full_season_projection(data, stats, 2027, today=JULY)


def test_rejection_happens_before_existing_rows_are_deleted(monkeypatch):
    """The fetchers delete a source's rows before inserting. A rejected payload
    must leave the database untouched so the caller can fall back."""
    monkeypatch.setattr(projections, "_fetch_fg_json", lambda fg_type, stats: LEFTOVER_HITTERS)
    monkeypatch.setattr(projections, "_is_preseason", lambda season, today=None: True)

    def no_db():
        raise AssertionError("touched the database")

    monkeypatch.setattr(projections, "get_connection", no_db)
    with pytest.raises(ValueError):
        projections.fetch_fangraphs_batting("ratcdc", "atc", 2027)
