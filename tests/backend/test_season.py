"""The current-season setting, and the guards that stop one season's data
being written or read as another's."""

import sqlite3

import pytest
from fastapi import HTTPException

from backend.season import DEFAULT_SEASON, _season_from_env


def test_default_season_without_env():
    assert _season_from_env(None) == DEFAULT_SEASON
    assert _season_from_env("  ") == DEFAULT_SEASON


def test_env_overrides_season():
    assert _season_from_env("2026") == 2026
    assert _season_from_env(" 2028 ") == 2028


@pytest.mark.parametrize("raw", ["twenty-six", "26", "1999", "2101"])
def test_env_season_must_be_a_year(raw):
    with pytest.raises(ValueError):
        _season_from_env(raw)


def test_reseed_refuses_a_season_the_seed_data_is_not_for():
    """The seeding data holds one season's keepers and pick trades. Reseeding
    any other season used to write that draft over it."""
    from backend.api.routes import force_reseed_draft
    from backend.data.seed_draft_order import SEASON as SEED_SEASON

    with pytest.raises(HTTPException) as exc:
        force_reseed_draft(season=SEED_SEASON + 1)
    assert exc.value.status_code == 400
    assert str(SEED_SEASON) in exc.value.detail


def test_load_players_fails_loudly_for_a_season_with_no_rankings(tmp_path):
    """Right after the season rolls forward there are no rankings yet; the
    simulator must say so rather than draft from an empty pool."""
    from backend.simulation.player_pool import load_players

    db = tmp_path / "empty.db"
    conn = sqlite3.connect(db)
    conn.executescript(
        """
        CREATE TABLE players (mlb_id INTEGER, full_name TEXT,
            primary_position TEXT, eligible_positions TEXT);
        CREATE TABLE rankings (mlb_id INTEGER, season INTEGER,
            overall_rank INTEGER, total_zscore REAL,
            zscore_r REAL, zscore_tb REAL, zscore_rbi REAL, zscore_sb REAL,
            zscore_obp REAL, zscore_k REAL, zscore_qs REAL, zscore_era REAL,
            zscore_whip REAL, zscore_svhd REAL, player_type TEXT,
            espn_adp REAL, fangraphs_adp REAL);
        INSERT INTO players VALUES (1, 'A Player', 'SS', 'SS');
        INSERT INTO rankings VALUES (1, 2026, 1, 5.0, 1, 1, 1, 1, 1,
            0, 0, 0, 0, 0, 'hitter', 10.0, 12.0);
        """
    )
    conn.commit()
    conn.close()

    assert len(load_players(str(db), season=2026)) == 1
    with pytest.raises(ValueError, match="No rankings for season 2027"):
        load_players(str(db), season=2027)
