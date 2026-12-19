"""POST /api/keepers/lab, with the board stubbed and the real 2026 record."""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.api import keeper_lab
from backend.keepers.lab import BoardEntry

ORDER = [9, 10, 7, 5, 4, 3, 2, 8, 6, 1]
SOTO, CHOURIO, KURTZ, SKUBAL = 665742, 694192, 701762, 669373


def _board():
    named = {SOTO: ("Juan Soto", 8.0), CHOURIO: ("Jackson Chourio", 3.0),
             KURTZ: ("Nick Kurtz", 4.0), SKUBAL: ("Tarik Skubal", 7.0)}
    board = [BoardEntry(mlb_id, name, value, adp=None, position="OF", player_type="hitter")
             for mlb_id, (name, value) in named.items()]
    board += [BoardEntry(10_000 + i, f"Filler {i}", 6.0 - 1.3 * (i ** 0.35), adp=float(i))
              for i in range(1, 400)]
    return board


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(keeper_lab, "load_board", lambda season: _board())
    monkeypatch.setattr(keeper_lab, "resolve_valuation_source", lambda season: "steamer")
    app = FastAPI()
    app.include_router(keeper_lab.router, prefix="/api")
    return TestClient(app)


def _body(**extra):
    teams = [{"team_id": t, "name": f"Team {t}", "players": []} for t in ORDER]
    teams[ORDER.index(8)]["players"] = [{"name": "Juan Soto"}, {"name": "Jackson Chourio"},
                                        {"name": "Nick Kurtz"}]
    teams[ORDER.index(4)]["players"] = [{"name": "Tarik Skubal"}]
    return {"season": 2027, "draft_order": ORDER, "my_team": 8, "teams": teams, **extra}


def test_the_lab_prices_our_keepers_from_the_2026_record(client):
    response = client.post("/api/keepers/lab", json=_body())
    assert response.status_code == 200
    data = response.json()
    assert data["board_source"] == "steamer" and data["interim_board"] is True
    ours = next(t for t in data["teams"] if t["team_id"] == 8)
    rows = {c["name"]: c for c in ours["candidates"]}
    assert (rows["Juan Soto"]["season"], rows["Juan Soto"]["nominal_cost"]) == (2, 1)
    assert (rows["Jackson Chourio"]["season"], rows["Jackson Chourio"]["nominal_cost"]) == (3, 2)
    assert rows["Jackson Chourio"]["seasons_left"] == 0
    assert (rows["Nick Kurtz"]["season"], rows["Nick Kurtz"]["nominal_cost"]) == (2, 20)
    assert "Nick Kurtz" in {k["name"] for k in ours["keepers"]}
    assert len(ours["picks"]) == 25 and ours["picks"][0] == {
        "original_team": 8, "round": 1, "pick_number": 8,
        "used_by_keeper": any(k["cost"] == 1 for k in ours["keepers"])}
    assert set(data["curves"]) == {"ours", "league"}


def test_a_third_season_keeper_is_listed_as_ineligible(client):
    data = client.post("/api/keepers/lab", json=_body()).json()
    team4 = next(t for t in data["teams"] if t["team_id"] == 4)
    assert team4["ineligible"] == [{"name": "Tarik Skubal", "reason": "already kept 3 seasons"}]
    assert team4["candidates"] == []


def test_a_trade_is_evaluated_for_both_sides(client):
    trade = {"team_a": 8, "team_b": 9, "a_picks": [[8, 24]], "b_picks": [[9, 23]]}
    data = client.post("/api/keepers/lab", json=_body(trades=[trade])).json()
    (result,) = data["trades"]
    # An earlier pick for a later one: we gain, they lose.
    assert result["delta_a"] > 0 > result["delta_b"]


def test_a_trade_of_something_a_team_lacks_is_a_400(client):
    trade = {"team_a": 8, "team_b": 9, "a_players": [SKUBAL]}
    response = client.post("/api/keepers/lab", json=_body(trades=[trade]))
    assert response.status_code == 400
    assert "doesn't have players" in response.json()["detail"]


def test_no_board_is_a_409(client, monkeypatch):
    monkeypatch.setattr(keeper_lab, "load_board", lambda season: [])
    response = client.post("/api/keepers/lab", json=_body())
    assert response.status_code == 409


def test_a_season_without_a_record_is_a_400(client):
    response = client.post("/api/keepers/lab", json=_body(season=2031))
    assert response.status_code == 400
    assert "No draft record for 2030" in response.json()["detail"]


def test_suggested_trades_are_returned_unless_skipped(client):
    data = client.post("/api/keepers/lab", json=_body()).json()
    assert isinstance(data["mutual_trades"], list)
    for deal in data["mutual_trades"]:
        assert deal["gain_us"] > 0 and deal["gain_them"] > 0
        assert all({"mlb_id", "name"} <= set(p) for p in deal["get_players"])
    skipped = client.post("/api/keepers/lab", json=_body(find_mutual=False)).json()
    assert skipped["mutual_trades"] == []
