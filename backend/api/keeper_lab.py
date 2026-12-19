"""POST /api/keepers/lab — the keeper lab over HTTP.

The caller (the Next.js route) supplies what lives in ESPN and the draft
board: rosters, draft order and pick trades. The board and each player's
keeper record come from here.
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from backend.analysis.zscores import resolve_valuation_source
from backend.database import get_connection
from backend.keepers.history import prior_statuses
from backend.keepers.needs import CATEGORIES
from backend.keepers.lab import (
    BoardEntry,
    KeeperLab,
    KeeperSet,
    LeagueInput,
    RosterPlayer,
    TradeProposal,
)
from backend.keepers.rules import PickTrade
from backend.season import CURRENT_SEASON

router = APIRouter()


class LabPickTrade(BaseModel):
    original_team: int
    round: int
    to_team: int


class LabRosterPlayer(BaseModel):
    name: str
    mlb_id: Optional[int] = None
    player_type: Optional[str] = None


class LabTeam(BaseModel):
    team_id: int
    name: Optional[str] = None
    players: list[LabRosterPlayer]


class LabTrade(BaseModel):
    team_a: int
    team_b: int
    a_players: list[int] = []
    b_players: list[int] = []
    a_picks: list[tuple[int, int]] = []   # (original_team, round)
    b_picks: list[tuple[int, int]] = []


class KeeperLabRequest(BaseModel):
    season: int = CURRENT_SEASON
    draft_order: list[int]
    my_team: int
    teams: list[LabTeam]
    pick_trades: list[LabPickTrade] = []
    future_weight: float = Field(1.0, ge=0.0, le=1.0)
    trades: list[LabTrade] = []
    # Search for trades that help both sides: skip it when only evaluating `trades`.
    find_mutual: bool = True
    # Value players by each team's category needs, not by board value alone.
    team_needs: bool = True


def load_board(season: int) -> list[BoardEntry]:
    """The season's board: value and ADP (ESPN's, else FanGraphs') per player."""
    conn = get_connection()
    try:
        rows = conn.execute(
            """SELECT r.mlb_id, p.full_name, p.primary_position, r.player_type,
                      r.total_zscore, r.espn_adp, r.fangraphs_adp,
                      r.zscore_r, r.zscore_tb, r.zscore_rbi, r.zscore_sb, r.zscore_obp,
                      r.zscore_k, r.zscore_qs, r.zscore_era, r.zscore_whip, r.zscore_svhd
               FROM rankings r JOIN players p ON p.mlb_id = r.mlb_id
               WHERE r.season = ? AND r.total_zscore IS NOT NULL""",
            (season,),
        ).fetchall()
    finally:
        conn.close()
    board = []
    for row in rows:
        row = dict(row)
        adp = row["espn_adp"] if row["espn_adp"] is not None else row["fangraphs_adp"]
        cats = tuple(float(row[f"zscore_{c}"] or 0.0) for c in CATEGORIES)
        board.append(BoardEntry(row["mlb_id"], row["full_name"], float(row["total_zscore"]),
                                float(adp) if adp is not None else None,
                                row["primary_position"], row["player_type"], cats))
    return board


def _r(x: Optional[float]) -> Optional[float]:
    return None if x is None else round(x, 3)


def _keepers(keeper_set: KeeperSet, names: dict[int, str]) -> list[dict]:
    return [{
        "mlb_id": k.mlb_id, "name": names.get(k.mlb_id, str(k.mlb_id)),
        "cost": k.cost, "nominal_cost": k.nominal_cost, "pick_number": k.pick_number,
        "value": _r(k.value), "surplus": _r(k.surplus), "future": _r(k.future), "total": _r(k.total),
    } for k in sorted(keeper_set.keepers, key=lambda k: k.cost)]


@router.post("/keepers/lab")
def keeper_lab(body: KeeperLabRequest):
    board = load_board(body.season)
    if not board:
        raise HTTPException(409, f"No {body.season} board yet: load {body.season} projections first.")
    try:
        statuses = prior_statuses(body.season - 1)
    except ValueError as e:
        raise HTTPException(400, str(e))

    team_names = {t.team_id: t.name or f"Team {t.team_id}" for t in body.teams}
    league = LeagueInput(
        draft_order=body.draft_order,
        my_team=body.my_team,
        rosters={t.team_id: [RosterPlayer(p.name, p.mlb_id, p.player_type) for p in t.players]
                 for t in body.teams},
        board=board,
        statuses=statuses,
        pick_trades=[PickTrade(t.original_team, t.round, t.to_team) for t in body.pick_trades],
        future_weight=body.future_weight,
        team_needs=body.team_needs,
    )
    try:
        lab = KeeperLab(league)
        proposals = [TradeProposal(t.team_a, t.team_b, tuple(t.a_players), tuple(t.b_players),
                                   tuple(map(tuple, t.a_picks)), tuple(map(tuple, t.b_picks)))
                     for t in body.trades]
        result = lab.report(proposals, find_mutual=body.find_mutual)
    except ValueError as e:
        raise HTTPException(400, str(e))

    names = {b.mlb_id: b.name for b in board}
    source = resolve_valuation_source(body.season)
    return {
        "season": body.season,
        "board_source": source,
        "interim_board": source not in (None, "atc"),
        "my_team": body.my_team,
        "future_weight": body.future_weight,
        "curves": {
            name: {"a": _r(curve.a), "b": _r(curve.b),
                   "by_round": {r: _r(curve.round(r)) for r in range(1, 26)}}
            for name, curve in (("ours", result.curves.ours), ("league", result.curves.league))
        },
        "teams": [{
            "team_id": team_id,
            "name": team_names.get(team_id, f"Team {team_id}"),
            "last_round": report.last_round,
            "lost_picks": report.lost_picks,
            "supplemental_picks": report.supplemental,
            "position_value": _r(report.position_value),
            "picks": [{"original_team": pk.original_team, "round": pk.round,
                       "pick_number": pk.overall + 1,
                       "used_by_keeper": (pk.original_team, pk.round) in report.keepers.used_picks}
                      for pk in report.owned_picks],
            "keepers": _keepers(report.keepers, names),
            "keepers_total": _r(report.keepers.total),
            "candidates": [{
                "mlb_id": c.mlb_id, "name": c.name, "position": c.position,
                "value": _r(c.value), "season": c.season, "seasons_left": c.seasons_left,
                "reason": c.reason, "nominal_cost": c.nominal_cost,
                "cost": c.standalone.cost if c.standalone else None,
                "surplus": _r(c.standalone.surplus) if c.standalone else None,
                "future": _r(c.standalone.future) if c.standalone else None,
                "total": _r(c.standalone.total) if c.standalone else None,
                "kept": c.kept,
                "value_to_us": _r(c.value_to_us),
                "cost_to_team": _r(c.cost_to_team),
            } for c in report.candidates],
            "unmatched": report.unmatched,
            "ineligible": [{"name": n, "reason": r} for n, r in report.ineligible],
        } for team_id, report in result.teams.items()],
        "trades": [{
            "team_a": t.proposal.team_a, "team_b": t.proposal.team_b,
            "a_players": list(t.proposal.a_players), "b_players": list(t.proposal.b_players),
            "a_picks": [list(p) for p in t.proposal.a_picks],
            "b_picks": [list(p) for p in t.proposal.b_picks],
            "delta_a": _r(t.delta_a), "delta_b": _r(t.delta_b),
            "keepers_a": _keepers(t.keepers_a, names), "keepers_b": _keepers(t.keepers_b, names),
        } for t in result.trades],
        "mutual_trades": [{
            "team": m.team,
            "get_players": [{"mlb_id": i, "name": names.get(i, str(i))} for i in m.get_players],
            "give_players": [{"mlb_id": i, "name": names.get(i, str(i))} for i in m.give_players],
            "give_picks": [list(p) for p in m.give_picks],
            "gain_us": _r(m.gain_us), "gain_them": _r(m.gain_them),
        } for m in result.mutual_trades],
    }
