"""The keeper lab: every team's keeper options, best sets, targets and trades.

Inputs are the league as it stands before the keeper deadline: each team's
roster, the draft order and pick trades, the projected board, and each
player's keeper record from last season. Everything is valued in board units
(see backend/keepers/value.py):

- a keeper is worth its board value minus what the pick it uses would draft,
  plus the option value of the seasons it has left;
- a team's position is its best keeper set plus the value of the picks those
  keepers don't use, so a trade of players, picks or both is the change in that
  number for each side. Keeper status moves with a traded player, and pick
  trades re-run the 25-pick cap (which can move a team's last round, and with
  it the cost of its undrafted keepers).

We are valued on our own pick curve (what our board would draft at our picks);
rivals on the league curve (the average pick in each round).

Team needs (backend/keepers/needs.py) adjust each team's position for how its
keepers fit together: a player is worth more to a team in contention in his
categories than to one already well ahead in them. Without that, every player is worth the same
to every team, and nearly every trade only moves value from one side to the other.

Not modelled: a drafted player's own keeper option for later seasons (it is the
same whichever side of a trade the pick lands on, to first order).
"""

from __future__ import annotations

import difflib
import time
from dataclasses import dataclass, field
from functools import lru_cache
from itertools import combinations

from backend.keepers import needs as team_needs
from backend.keepers.history import name_key
from backend.keepers.rules import (
    KeeperAssignmentError,
    KeeperStatus,
    MAX_KEEPERS,
    Pick,
    PickTrade,
    PriorStatus,
    TeamPicks,
    assign_keeper_picks,
    next_status,
    team_picks,
)
from backend.keepers.value import (
    BoardPlayer,
    PickCurve,
    PickCurves,
    future_value,
    league_curve,
    pick_curves,
)

# Candidates considered per team when searching keeper sets: more than enough
# (teams rarely have more than eight players worth keeping) and keeps the
# search to a few hundred sets.
SEARCH_WIDTH = 12

# Team needs move a keeper set's value by a few units at most: sets further
# than this below the best on board value alone aren't worth weighing for fit.
NEEDS_MARGIN = 3.0


# ── Inputs ──

@dataclass(frozen=True)
class BoardEntry:
    mlb_id: int
    name: str
    value: float
    adp: float | None = None
    position: str | None = None
    player_type: str | None = None
    # Projected z-score in each category (needs.CATEGORIES), for team needs.
    cats: tuple[float, ...] | None = None


@dataclass(frozen=True)
class RosterPlayer:
    name: str
    mlb_id: int | None = None
    player_type: str | None = None   # 'hitter' or 'pitcher', to tell namesakes apart


@dataclass(frozen=True)
class TradeProposal:
    """Players and picks moving between two teams. Picks are
    (original_team, round)."""
    team_a: int
    team_b: int
    a_players: tuple[int, ...] = ()
    b_players: tuple[int, ...] = ()
    a_picks: tuple[tuple[int, int], ...] = ()
    b_picks: tuple[tuple[int, int], ...] = ()


@dataclass
class LeagueInput:
    draft_order: list[int]
    my_team: int
    rosters: dict[int, list[RosterPlayer]]
    board: list[BoardEntry]
    statuses: dict[int, PriorStatus]
    pick_trades: list[PickTrade] = field(default_factory=list)
    future_weight: float = 1.0
    sims: int = 200
    team_needs: bool = True


# ── Name resolution ──

def resolve_rosters(rosters: dict[int, list[RosterPlayer]],
                    board: list[BoardEntry]) -> dict[int, list[RosterPlayer]]:
    """Fill in mlb_id from the board by name where it is missing.

    Exact match on the reduced name first (a namesake of the right player type
    wins, then the more valuable); then a close spelling match.
    """
    by_key: dict[str, list[BoardEntry]] = {}
    for entry in board:
        by_key.setdefault(name_key(entry.name), []).append(entry)
    keys = list(by_key)

    def find(player: RosterPlayer) -> int | None:
        key = name_key(player.name)
        matches = by_key.get(key)
        if not matches:
            close = difflib.get_close_matches(key, keys, n=1, cutoff=0.88)
            matches = by_key[close[0]] if close else None
        if not matches:
            return None
        typed = [m for m in matches if player.player_type and m.player_type == player.player_type]
        return max(typed or matches, key=lambda m: m.value).mlb_id

    return {team: [p if p.mlb_id is not None else RosterPlayer(p.name, find(p), p.player_type)
                   for p in players]
            for team, players in rosters.items()}


# ── Valuation ──

@dataclass(frozen=True)
class Candidate:
    mlb_id: int
    status: KeeperStatus
    value: float


@dataclass(frozen=True)
class KeptPlayer:
    mlb_id: int
    cost: int
    nominal_cost: int
    pick_number: int
    pick_key: tuple[int, int]   # (original_team, round) of the pick used
    value: float
    surplus: float
    future: float

    @property
    def total(self) -> float:
        return self.surplus + self.future


@dataclass
class KeeperSet:
    keepers: list[KeptPlayer]

    @property
    def total(self) -> float:
        return sum(k.total for k in self.keepers)

    @property
    def ids(self) -> set[int]:
        return {k.mlb_id for k in self.keepers}

    @property
    def used_picks(self) -> set[tuple[int, int]]:
        return {k.pick_key for k in self.keepers}


class Valuer:
    """Keeper values on one pick curve, with future values cached."""

    def __init__(self, curve: PickCurve, future_weight: float):
        self.curve = curve
        self.weight = future_weight
        self._future = lru_cache(maxsize=None)(self._future_uncached)
        # Keeper sets already priced, by players and the picks they draw on:
        # a trade search prices the same sets over and over.
        self._sets: dict[tuple, KeeperSet | None] = {}

    def _future_uncached(self, value: float, cost: int, seasons_left: int) -> float:
        return future_value(value, cost, seasons_left, self.curve, self.weight)

    def kept(self, candidate: Candidate, cost) -> KeptPlayer:
        number = cost.pick.overall + 1
        surplus = candidate.value - self.curve.pick(number)
        future = self._future(candidate.value, cost.cost, candidate.status.seasons_left)
        return KeptPlayer(candidate.mlb_id, cost.cost, cost.nominal_cost, number,
                          (cost.pick.original_team, cost.pick.round),
                          candidate.value, surplus, future)

    @staticmethod
    def picks_key(picks: TeamPicks) -> tuple:
        return (tuple((p.original_team, p.round, p.overall) for p in picks.picks),
                tuple((p.original_team, p.round) for p in picks.lost), picks.supplemental)

    def evaluate(self, candidates: list[Candidate], picks: TeamPicks,
                 picks_key: tuple | None = None) -> KeeperSet | None:
        """The set's values with picks assigned; None if the rules refuse it."""
        key = (tuple(candidates), picks_key if picks_key is not None else self.picks_key(picks))
        if key in self._sets:
            return self._sets[key]
        try:
            costs = assign_keeper_picks([(c, c.status) for c in candidates], picks)
            result = KeeperSet([self.kept(c.key, c) for c in costs])
        except KeeperAssignmentError:
            result = None
        self._sets[key] = result
        return result

    def standalone(self, candidate: Candidate, picks: TeamPicks) -> KeptPlayer | None:
        result = self.evaluate([candidate], picks)
        return result.keepers[0] if result else None

    def best_set(self, candidates: list[Candidate], picks: TeamPicks,
                 extra=None) -> KeeperSet:
        """The keeper set (up to four) with the highest total value, plus
        `extra(set)` when given (the team-needs adjustment).

        `extra` is costly and moves a set's value by a few units at most, so it
        is only worked out for sets within NEEDS_MARGIN of the best plain total.
        """
        pk = self.picks_key(picks)
        alone = [(c, self.evaluate([c], picks, pk)) for c in candidates]
        alone = [(c, ks.keepers[0] if ks else None) for c, ks in alone]
        worth = sorted(((c, k) for c, k in alone if k is not None and k.total > 0),
                       key=lambda ck: -ck[1].total)[:SEARCH_WIDTH]
        pool = [c for c, _ in worth]
        sets = [KeeperSet([])]
        for size in range(1, min(MAX_KEEPERS, len(pool)) + 1):
            for combo in combinations(pool, size):
                result = self.evaluate(list(combo), picks, pk)
                if result is not None:
                    sets.append(result)
        plain = max(sets, key=lambda ks: ks.total)
        if extra is None:
            return plain
        close = [ks for ks in sets if ks.total >= plain.total - NEEDS_MARGIN]
        return max(close, key=lambda ks: ks.total + extra(ks))

    def picks_value(self, picks: TeamPicks, used: set[tuple[int, int]],
                    num_regular: int) -> float:
        """Value of the picks a team will draft with: owned picks keepers don't
        use, plus supplemental picks (valued after the last regular pick)."""
        total = sum(self.curve.pick(p.overall + 1) for p in picks.picks
                    if (p.original_team, p.round) not in used)
        total += sum(self.curve.pick(num_regular + i + 1) for i in range(picks.supplemental))
        return total


@dataclass
class TeamPosition:
    keepers: KeeperSet
    picks: TeamPicks
    used_picks: set[tuple[int, int]]
    value: float   # keepers' board value and future, plus the picks left to draft with


# ── The lab ──

@dataclass
class CandidateRow:
    mlb_id: int
    name: str
    position: str | None
    value: float
    season: int
    seasons_left: int
    reason: str
    nominal_cost: int | None
    standalone: KeptPlayer | None
    kept: bool
    value_to_us: float | None = None    # change in our position if we held the player
    cost_to_team: float | None = None   # change in their position if they lost the player


@dataclass
class TeamReport:
    team_id: int
    last_round: int | None
    lost_picks: list[int]
    supplemental: int
    keepers: KeeperSet
    position_value: float
    candidates: list[CandidateRow]
    owned_picks: list[Pick]
    unmatched: list[str]
    ineligible: list[tuple[str, str]]


@dataclass
class TradeResult:
    proposal: TradeProposal
    delta_a: float
    delta_b: float
    keepers_a: KeeperSet
    keepers_b: KeeperSet


@dataclass
class MutualTrade:
    """A trade with a rival that leaves both teams' keeper positions better."""
    team: int                                   # the rival
    get_players: tuple[int, ...]                # from them
    give_players: tuple[int, ...] = ()          # from us
    give_picks: tuple[tuple[int, int], ...] = ()  # (original_team, round), from us
    gain_us: float = 0.0
    gain_them: float = 0.0

    @property
    def score(self) -> float:
        """A deal is as good as it is for the side that gains less."""
        return min(self.gain_us, self.gain_them)


# A trade counts as helping a side only if it gains at least this much.
MIN_MUTUAL_GAIN = 0.05
# Our players tried for each of a rival's: those the estimate likes best.
OFFERS_PER_TARGET = 3


@dataclass
class LabResult:
    curves: PickCurves
    teams: dict[int, TeamReport]
    trades: list[TradeResult]
    mutual_trades: list[MutualTrade] = field(default_factory=list)


class KeeperLab:
    def __init__(self, league: LeagueInput):
        self.league = league
        self.board = {b.mlb_id: b for b in league.board}
        self.rosters = resolve_rosters(league.rosters, league.board)
        self.num_regular = len(league.draft_order) * 25
        self.picks = team_picks(league.draft_order, league.pick_trades)

        board_players = [BoardPlayer(b.mlb_id, b.value, b.adp) for b in league.board]
        # First pass: predict every team's keepers on a keeper-free board...
        first = Valuer(league_curve(board_players, set()), league.future_weight)
        predicted = {team: first.best_set(self.candidates(team), self.picks[team])
                     for team in self.rosters}
        kept_ids = set().union(set(), *(s.ids for s in predicted.values()))
        used = set().union(set(), *(s.used_picks for s in predicted.values()))
        # ...then price the draft without them, and decide again.
        self.curves = pick_curves(board_players, self.picks, league.draft_order,
                                  league.my_team, kept_ids, used, sims=league.sims)
        self.valuers = {
            "ours": Valuer(self.curves.ours, league.future_weight),
            "league": Valuer(self.curves.league, league.future_weight),
        }
        # Team needs are measured against the league's average team, as the
        # teams stand on board value alone.
        self.needs: team_needs.Needs | None = None
        if league.team_needs:
            profiles = []
            for team in self.rosters:
                valuer = self.valuer(team)
                keepers = valuer.best_set(self.candidates(team), self.picks[team])
                profiles.append(self.profile(keepers, self.picks[team]))
            self.needs = team_needs.Needs.from_profiles(profiles)

    # helpers

    def valuer(self, team: int) -> Valuer:
        return self.valuers["ours" if team == self.league.my_team else "league"]

    def status(self, mlb_id: int) -> KeeperStatus:
        return next_status(self.league.statuses.get(mlb_id, PriorStatus()))

    def candidates(self, team: int, roster: list[RosterPlayer] | None = None) -> list[Candidate]:
        roster = self.rosters.get(team, []) if roster is None else roster
        out = []
        for player in roster:
            if player.mlb_id is None or player.mlb_id not in self.board:
                continue
            status = self.status(player.mlb_id)
            if status.eligible:
                out.append(Candidate(player.mlb_id, status, self.board[player.mlb_id].value))
        return out

    def cats(self, mlb_id: int) -> team_needs.Profile:
        entry = self.board[mlb_id]
        return entry.cats if entry.cats is not None else team_needs.even(entry.value)

    def profile(self, keepers: KeeperSet, picks: TeamPicks) -> team_needs.Profile:
        """A team's category profile: its keepers, plus its draft spread evenly."""
        total = team_needs.even(self.valuers["league"].picks_value(picks, keepers.used_picks,
                                                                     self.num_regular))
        for k in keepers.keepers:
            total = team_needs.add(total, self.cats(k.mlb_id))
        return total

    def needs_adjustment(self, keepers: KeeperSet, picks: TeamPicks) -> float:
        return self.needs.adjustment(self.profile(keepers, picks)) if self.needs else 0.0

    def position(self, team: int, roster_ids: list[int], picks: TeamPicks) -> TeamPosition:
        valuer = self.valuer(team)
        cands = self.candidates(team, [RosterPlayer("", i) for i in roster_ids])
        extra = None
        if self.needs:
            curve = self.valuers["league"].curve
            all_picks = self.valuers["league"].picks_value(picks, set(), self.num_regular)

            def extra(ks: KeeperSet) -> float:
                profile = team_needs.even(all_picks - sum(curve.pick(k.pick_number) for k in ks.keepers))
                for k in ks.keepers:
                    profile = team_needs.add(profile, self.cats(k.mlb_id))
                return self.needs.adjustment(profile)
        keepers = valuer.best_set(cands, picks, extra)
        used = keepers.used_picks
        value = sum(k.value + k.future for k in keepers.keepers) + \
            valuer.picks_value(picks, used, self.num_regular) + self.needs_adjustment(keepers, picks)
        return TeamPosition(keepers, picks, used, value)

    def roster_ids(self, team: int) -> list[int]:
        return [p.mlb_id for p in self.rosters.get(team, []) if p.mlb_id is not None]

    # the league view

    def report(self, trades: list[TradeProposal] = (), find_mutual: bool = True) -> LabResult:
        positions = {team: self.position(team, self.roster_ids(team), self.picks[team])
                     for team in self.rosters}
        teams = {}
        for team in self.rosters:
            teams[team] = self._team_report(team, positions)
        return LabResult(self.curves, teams, [self.evaluate_trade(t, positions) for t in trades],
                         self.mutual_trades(positions, teams) if find_mutual else [])

    def mutual_trades(self, positions: dict[int, TeamPosition], reports: dict[int, TeamReport],
                      per_team: int = 3, limit: int = 15, budget_s: float = 5.0) -> list[MutualTrade]:
        """Trades with rivals that leave both sides better off.

        For each rival player we'd gain from, try each of our keeper-eligible
        players the rival would gain from, and our cheapest pick that still
        leaves the rival better off. Keep the best deal for each player, a
        few per rival, best first by the smaller of the two gains: a trade is
        only as likely as it is good for the side that gains less.
        """
        me = self.league.my_team
        if me not in positions:
            return []
        deadline = time.monotonic() + budget_s
        ours = self.candidates(me)
        our_loss: dict[int, float] = {}   # what giving each of ours up costs us
        # Latest first: the first pick that works for them is the cheapest for us.
        our_picks = sorted((p for p in self.picks[me].picks if p.round <= 25), key=lambda p: -p.overall)
        found: list[MutualTrade] = []
        for team, report in reports.items():
            if team == me:
                continue
            targets = [r for r in report.candidates if (r.value_to_us or 0) > MIN_MUTUAL_GAIN]
            if not targets or time.monotonic() > deadline:
                continue
            # A swap helps both sides only if it adds value overall, which is
            # roughly what each player is worth to the side getting him, less
            # what he's worth to the side giving him up: pairs that can't add
            # up to more than nothing aren't tried.
            offers = []
            for c in ours:
                to_them = self._gain(team, positions[team], add=[c.mlb_id])
                if to_them > MIN_MUTUAL_GAIN:
                    if c.mlb_id not in our_loss:
                        our_loss[c.mlb_id] = self._gain(me, positions[me], remove=[c.mlb_id])
                    offers.append((c.mlb_id, to_them + our_loss[c.mlb_id]))
            deals = []
            for target in targets:
                net = target.value_to_us + (target.cost_to_team or 0.0)
                best: MutualTrade | None = None

                def consider(proposal: TradeProposal) -> float:
                    nonlocal best
                    result = self.evaluate_trade(proposal, positions)
                    deal = MutualTrade(team, proposal.b_players, proposal.a_players, proposal.a_picks,
                                       result.delta_a, result.delta_b)
                    if deal.gain_us > MIN_MUTUAL_GAIN and deal.gain_them > MIN_MUTUAL_GAIN and \
                            (best is None or deal.score > best.score):
                        best = deal
                    return result.delta_b

                # The likeliest swaps first, and only a few.
                likely = sorted((o for o in offers if net + o[1] > 0), key=lambda o: -o[1])
                for player, _ in likely[:OFFERS_PER_TARGET]:
                    if time.monotonic() > deadline:
                        break
                    consider(TradeProposal(me, team, (player,), (target.mlb_id,)))
                # A pick is worth about as much to us as to them, so only a
                # player worth more to us than to them can go for one. Earlier
                # picks are worth more to them, so search for the latest pick
                # that still leaves them better off: the cheapest for us.
                if net > 0 and our_picks and time.monotonic() <= deadline:
                    def for_pick(i: int) -> TradeProposal:
                        pick = our_picks[i]
                        return TradeProposal(me, team, (), (target.mlb_id,),
                                             ((pick.original_team, pick.round),))
                    lo, hi = 0, len(our_picks) - 1   # our_picks run latest first
                    if consider(for_pick(hi)) > MIN_MUTUAL_GAIN:
                        while hi - lo > 1 and time.monotonic() <= deadline:
                            mid = (lo + hi) // 2
                            if consider(for_pick(mid)) > MIN_MUTUAL_GAIN:
                                hi = mid
                            else:
                                lo = mid
                        if hi != lo:
                            consider(for_pick(lo))
                if best:
                    deals.append(best)
            deals.sort(key=lambda d: -d.score)
            found += deals[:per_team]
        found.sort(key=lambda d: -d.score)
        return found[:limit]

    def _team_report(self, team: int, positions: dict[int, TeamPosition]) -> TeamReport:
        me = self.league.my_team
        valuer = self.valuer(team)
        picks = self.picks[team]
        here = positions[team]
        rows, unmatched, ineligible = [], [], []
        for player in self.rosters.get(team, []):
            if player.mlb_id is None or player.mlb_id not in self.board:
                unmatched.append(player.name)
                continue
            status = self.status(player.mlb_id)
            entry = self.board[player.mlb_id]
            if not status.eligible:
                ineligible.append((entry.name, status.reason))
                continue
            candidate = Candidate(player.mlb_id, status, entry.value)
            alone = valuer.standalone(candidate, picks)
            row = CandidateRow(
                mlb_id=player.mlb_id, name=entry.name, position=entry.position,
                value=entry.value, season=status.season, seasons_left=status.seasons_left,
                reason=status.reason,
                nominal_cost=status.nominal_cost if status.nominal_cost is not None else picks.last_round,
                standalone=alone, kept=player.mlb_id in here.keepers.ids,
            )
            if team != me and alone is not None and alone.total > 0 and me in positions:
                row.value_to_us = self._gain(me, positions[me], add=[player.mlb_id])
                row.cost_to_team = self._gain(team, here, remove=[player.mlb_id])
            rows.append(row)
        rows.sort(key=lambda r: -(r.standalone.total if r.standalone else -99))
        return TeamReport(team, picks.last_round, [p.round for p in picks.lost], picks.supplemental,
                          here.keepers, here.value, rows, list(picks.picks), unmatched, ineligible)

    def _gain(self, team: int, base: TeamPosition, add=(), remove=()) -> float:
        ids = [i for i in self.roster_ids(team) if i not in remove] + list(add)
        return self.position(team, ids, self.picks[team]).value - base.value

    # trades

    def evaluate_trade(self, proposal: TradeProposal,
                       positions: dict[int, TeamPosition] | None = None) -> TradeResult:
        a, b = proposal.team_a, proposal.team_b
        for team, players, picks in ((a, proposal.a_players, proposal.a_picks),
                                     (b, proposal.b_players, proposal.b_picks)):
            missing = set(players) - set(self.roster_ids(team))
            if missing:
                raise ValueError(f"team {team} doesn't have players {sorted(missing)}")
            owned = {(p.original_team, p.round) for p in self.picks[team].picks + self.picks[team].lost}
            if set(picks) - owned:
                raise ValueError(f"team {team} doesn't own picks {sorted(set(picks) - owned)}")
        before = {t: (positions or {}).get(t) or self.position(t, self.roster_ids(t), self.picks[t])
                  for t in (a, b)}
        moved = list(self.league.pick_trades)
        moved += [PickTrade(orig, rnd, b) for orig, rnd in proposal.a_picks]
        moved += [PickTrade(orig, rnd, a) for orig, rnd in proposal.b_picks]
        new_picks = team_picks(self.league.draft_order, moved)
        roster_a = [i for i in self.roster_ids(a) if i not in proposal.a_players] + list(proposal.b_players)
        roster_b = [i for i in self.roster_ids(b) if i not in proposal.b_players] + list(proposal.a_players)
        after_a = self.position(a, roster_a, new_picks[a])
        after_b = self.position(b, roster_b, new_picks[b])
        return TradeResult(proposal, after_a.value - before[a].value,
                           after_b.value - before[b].value, after_a.keepers, after_b.keepers)
