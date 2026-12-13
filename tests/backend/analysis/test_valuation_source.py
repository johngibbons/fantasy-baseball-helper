"""The board is valued on one source: ATC, or the best available until ATC publishes."""

import sqlite3

import pytest

from backend.analysis import zscores
from backend.analysis.zscores import resolve_valuation_source


def _db(rows):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE projections (season INT, source TEXT, player_type TEXT, mlb_id INT)")
    conn.executemany(
        "INSERT INTO projections (season, source, player_type, mlb_id) VALUES (?, ?, ?, ?)",
        rows,
    )
    return conn


def _both(season, source):
    return [(season, source, "hitter", 1), (season, source, "pitcher", 2)]


def test_atc_wins_when_present():
    conn = _db(_both(2027, "steamer") + _both(2027, "atc"))
    assert resolve_valuation_source(2027, conn) == "atc"


def test_before_atc_publishes_the_next_source_is_used():
    conn = _db(_both(2027, "steamer") + _both(2027, "zips"))
    assert resolve_valuation_source(2027, conn) == "steamer"
    conn = _db(_both(2027, "steamer") + _both(2027, "thebatx"))
    assert resolve_valuation_source(2027, conn) == "thebatx"


def test_a_source_needs_both_hitters_and_pitchers():
    # ATC hitters alone would value a board with no pitchers on it.
    conn = _db([(2027, "atc", "hitter", 1)] + _both(2027, "steamer"))
    assert resolve_valuation_source(2027, conn) == "steamer"


def test_other_seasons_do_not_count():
    conn = _db(_both(2026, "atc"))
    assert resolve_valuation_source(2027, conn) is None


def test_calculate_all_zscores_values_on_the_resolved_source(monkeypatch):
    seen = []
    monkeypatch.setattr(zscores, "resolve_valuation_source", lambda season: "steamer")
    monkeypatch.setattr(zscores, "calculate_hitter_zscores",
                        lambda season, source, *a, **k: seen.append(("h", source)) or [])
    monkeypatch.setattr(zscores, "calculate_pitcher_zscores",
                        lambda season, source, *a, **k: seen.append(("p", source)) or [])
    zscores.calculate_all_zscores(2027, save_to_db=False)
    assert seen == [("h", "steamer"), ("p", "steamer")]


def test_an_explicit_source_is_not_overridden(monkeypatch):
    seen = []
    monkeypatch.setattr(zscores, "resolve_valuation_source",
                        lambda season: pytest.fail("explicit source must not be resolved"))
    monkeypatch.setattr(zscores, "calculate_hitter_zscores",
                        lambda season, source, *a, **k: seen.append(source) or [])
    monkeypatch.setattr(zscores, "calculate_pitcher_zscores",
                        lambda season, source, *a, **k: seen.append(source) or [])
    zscores.calculate_all_zscores(2027, source="thebatx", save_to_db=False)
    assert seen == ["thebatx", "thebatx"]
