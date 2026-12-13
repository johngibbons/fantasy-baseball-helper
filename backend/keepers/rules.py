"""The league's keeper rules, as pure functions.

- A team keeps up to four players.
- A player can be kept for three seasons. The first season costs the round the
  player was drafted in; each further season costs five rounds earlier than the
  last, never earlier than round 1.
- A player nobody drafted costs the last round the keeping team owns a pick in.
- Keeper status belongs to the player, not the team: it carries over through a
  trade, and through a drop and later pickup.
- A team holds at most 25 picks: picks it acquired beyond that cost it its
  latest ones. A team left with fewer gets supplemental picks after round 25.
- Two keepers can't use the same pick. A keeper whose round the team has no
  free pick in moves to the team's next earlier free pick.

Settled with the league in December 2026; the 2026 keeper sheet follows them
(see tests/backend/keepers/test_rules_backtest.py).

Assumptions the league has not ruled on, chosen to never make a keeper cheaper
than the rules above would:
- a player drafted with a supplemental pick (after round 25) is priced as
  undrafted;
- a keeper whose round's pick was traded away moves to an earlier pick, like a
  clash, rather than to a later one.
"""

from __future__ import annotations

from dataclasses import dataclass, field

NUM_TEAMS = 10
NUM_ROUNDS = 25
MAX_PICKS = 25
MAX_KEEPERS = 4
MAX_KEEPER_SEASONS = 3
ROUNDS_EARLIER_PER_SEASON = 5


# ── A player's status ──

@dataclass(frozen=True)
class PriorStatus:
    """What happened to a player in the season just finished.

    kept_cost / seasons_kept: the round the player was kept at and which keeper
    season that was (1-3). drafted_round: the round the player was drafted in,
    if drafted rather than kept. Neither: undrafted.
    """
    kept_cost: int | None = None
    seasons_kept: int = 0
    drafted_round: int | None = None


@dataclass(frozen=True)
class KeeperStatus:
    """A player's keeper terms for the coming season.

    season: which keeper season keeping the player would be (1-3).
    nominal_cost: the round the rules price the player at; None for an
    undrafted player, who costs the keeping team's last owned round.
    """
    eligible: bool
    season: int
    nominal_cost: int | None
    reason: str = ""

    @property
    def seasons_left(self) -> int:
        """Keeper seasons left after the coming one, if kept now."""
        return MAX_KEEPER_SEASONS - self.season if self.eligible else 0


def escalate(cost: int, seasons: int = 1) -> int:
    """Cost after `seasons` more seasons kept: five rounds earlier each."""
    return max(1, cost - ROUNDS_EARLIER_PER_SEASON * seasons)


def next_status(prior: PriorStatus) -> KeeperStatus:
    """Keeper terms for the coming season, from the season just finished."""
    if prior.kept_cost is not None:
        season = prior.seasons_kept + 1
        if season > MAX_KEEPER_SEASONS:
            return KeeperStatus(False, season, None,
                                f"already kept {MAX_KEEPER_SEASONS} seasons")
        return KeeperStatus(True, season, escalate(prior.kept_cost),
                            f"kept at R{prior.kept_cost}, season {season} of {MAX_KEEPER_SEASONS}")
    if prior.drafted_round is not None and prior.drafted_round <= NUM_ROUNDS:
        return KeeperStatus(True, 1, prior.drafted_round,
                            f"drafted R{prior.drafted_round}")
    if prior.drafted_round is not None:
        return KeeperStatus(True, 1, None, "supplemental pick: priced as undrafted")
    return KeeperStatus(True, 1, None, "undrafted: last owned round")


# ── Picks ──

@dataclass(frozen=True)
class Pick:
    round: int
    original_team: int
    overall: int  # 0-based position in the snake; supplemental picks follow round 25


@dataclass(frozen=True)
class PickTrade:
    """The `original_team`'s pick in `round` now belongs to `to_team`."""
    original_team: int
    round: int
    to_team: int


def snake_overall(round_number: int, team_id: int, draft_order: list[int]) -> int:
    """0-based overall pick of a team's pick in a round (round 1 = draft_order)."""
    position = draft_order.index(team_id)
    num_teams = len(draft_order)
    if round_number % 2 == 0:
        position = num_teams - 1 - position
    return (round_number - 1) * num_teams + position


@dataclass
class TeamPicks:
    team_id: int
    picks: list[Pick]                       # picks the team will use, in draft order
    lost: list[Pick] = field(default_factory=list)  # beyond the 25-pick cap
    supplemental: int = 0                   # picks owed after round 25

    @property
    def regular_rounds(self) -> list[int]:
        return [p.round for p in self.picks]

    @property
    def last_round(self) -> int | None:
        """The last round the team owns a pick in: an undrafted keeper's cost."""
        return max(self.regular_rounds, default=None)


def team_picks(draft_order: list[int], trades: list[PickTrade] = (),
               num_rounds: int = NUM_ROUNDS, max_picks: int = MAX_PICKS) -> dict[int, TeamPicks]:
    """Every team's picks after trades and the pick cap.

    A pick traded more than once is listed once per trade, in order; the last
    trade decides its owner.
    """
    owner: dict[tuple[int, int], int] = {}
    for rnd in range(1, num_rounds + 1):
        for team in draft_order:
            owner[(team, rnd)] = team
    for trade in trades:
        key = (trade.original_team, trade.round)
        if key not in owner:
            raise ValueError(f"No round {trade.round} pick of team {trade.original_team}")
        owner[key] = trade.to_team

    by_team: dict[int, list[Pick]] = {team: [] for team in draft_order}
    for (original, rnd), team in owner.items():
        by_team.setdefault(team, []).append(
            Pick(rnd, original, snake_overall(rnd, original, draft_order)))

    result = {}
    for team, picks in by_team.items():
        picks.sort(key=lambda p: p.overall)
        result[team] = TeamPicks(
            team_id=team,
            picks=picks[:max_picks],
            lost=picks[max_picks:],
            supplemental=max(0, max_picks - len(picks)),
        )
    return result


# ── Keeper costs ──

@dataclass(frozen=True)
class KeeperCost:
    key: object              # whatever identifies the player to the caller
    nominal_cost: int        # after pricing an undrafted player at the last round
    cost: int                # the round of the pick the keeper actually uses
    pick: Pick

    @property
    def moved(self) -> bool:
        return self.cost != self.nominal_cost


class KeeperAssignmentError(ValueError):
    pass


def assign_keeper_picks(keepers: list[tuple[object, KeeperStatus]],
                        picks: TeamPicks) -> list[KeeperCost]:
    """The pick each keeper uses, for one team's set of keepers.

    Each keeper takes the latest free pick at or before its round, the latest
    rounds first, so clashing keepers move to earlier rounds (three undrafted
    keepers on a team with its 25th: R25, R24, R23).
    """
    if len(keepers) > MAX_KEEPERS:
        raise KeeperAssignmentError(f"{len(keepers)} keepers; the limit is {MAX_KEEPERS}")
    last_round = picks.last_round
    priced = []
    for key, status in keepers:
        if not status.eligible:
            raise KeeperAssignmentError(f"{key!r} can't be kept: {status.reason}")
        nominal = status.nominal_cost if status.nominal_cost is not None else last_round
        if nominal is None:
            raise KeeperAssignmentError(f"team {picks.team_id} owns no picks")
        priced.append((key, nominal))

    free = sorted(picks.picks, key=lambda p: p.overall)
    assigned = []
    for key, nominal in sorted(priced, key=lambda kv: -kv[1]):
        candidates = [p for p in free if p.round <= nominal]
        if not candidates:
            raise KeeperAssignmentError(
                f"{key!r}: team {picks.team_id} has no free pick in round {nominal} or earlier")
        pick = max(candidates, key=lambda p: p.overall)
        free.remove(pick)
        assigned.append(KeeperCost(key, nominal, pick.round, pick))
    return assigned
