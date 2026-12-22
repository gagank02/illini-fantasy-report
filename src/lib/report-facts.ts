// The facts bundle: everything the weekly report writer may cite, computed and tested here.
// Records are numbers (wins, losses, ties), never "3-1", so the writer can't copy a dash.
import {
  currentLeagueId, latestFinalWeek, loadSeason, losersBracket, trending, weekMatchups, weekTransactions, winnersBracket,
  type BracketGame, type League, type Matchup, type Roster, type Transaction, type User,
} from './sleeper.ts';
import { facts, games, powerRankings, standings, teamNames, type Players } from './stats.ts';

export type { Transaction };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Which player positions can fill each lineup slot. Slots not listed (BN, IR, TAXI) are ignored. */
const ELIGIBLE: Record<string, string[]> = {
  QB: ['QB'], RB: ['RB'], WR: ['WR'], TE: ['TE'], K: ['K'], DEF: ['DEF'],
  FLEX: ['RB', 'WR', 'TE'], WRRB_FLEX: ['WR', 'RB'], REC_FLEX: ['WR', 'TE'], SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'],
};

/**
 * Best possible lineup from a roster's points. Fills the most restrictive slots first (QB, RB, ... then FLEX),
 * each with the highest scoring eligible player left.
 * ponytail: greedy is exact for this league's slots (FLEX = RB/WR/TE); unusual mixes of overlapping flex
 * slots could need a proper assignment solver.
 */
export function optimalLineup(slots: string[], points: Record<string, number>, players: Players, starters: string[] = []) {
  const used = new Set<string>();
  const filled: { i: number; slot: string; id: string | null; points: number }[] = [];
  const order = slots.map((slot, i) => ({ slot, i })).filter(s => ELIGIBLE[s.slot])
    .sort((a, b) => ELIGIBLE[a.slot]!.length - ELIGIBLE[b.slot]!.length);
  for (const { slot, i } of order) {
    let best: string | null = null;
    for (const [id, pts] of Object.entries(points)) {
      if (used.has(id) || !ELIGIBLE[slot]!.includes(players[id]?.pos ?? '')) continue;
      // On a tie, keep the player who actually started, so a tie never reads as a bench mistake.
      if (best === null || pts > points[best]! || (pts === points[best]! && starters.includes(id))) best = id;
    }
    if (best) used.add(best);
    filled.push({ i, slot, id: best, points: best ? points[best]! : 0 });
  }
  const lineup = filled.sort((a, b) => a.i - b.i).map(({ slot, id, points }) => ({ slot, id, points }));
  return { total: round2(lineup.reduce((s, x) => s + x.points, 0)), lineup };
}

type Scored = { name: string; pos: string; points: number };

/**
 * Pair each bench player the optimal lineup starts with the starter it benches. Same position first
 * (a TE replaces a TE). Whatever is left can only be a flex change: the benched starter's position is
 * still filled by someone else in the optimal lineup, so those pairs are marked flex.
 */
export function pairSwaps(start: Scored[], sit: Scored[]) {
  const left = [...sit];
  const swaps: { start: Scored; sit: Scored; flex: boolean }[] = [];
  const rest: Scored[] = [];
  for (const p of start) {
    const i = left.findIndex(s => s.pos === p.pos);
    if (i < 0) { rest.push(p); continue; }
    swaps.push({ start: p, sit: left.splice(i, 1)[0]!, flex: false });
  }
  rest.forEach((p, i) => { if (left[i]) swaps.push({ start: p, sit: left[i]!, flex: true }); });
  return swaps;
}

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

/** Round name on the way to the title: the last round is the Final, then Semifinals, Quarterfinals. */
export const playoffRoundName = (r: number, rounds: number) =>
  r === rounds ? 'Championship' : r === rounds - 1 ? 'Semifinals' : r === rounds - 2 ? 'Quarterfinals' : `Playoff round ${r}`;

export interface ResolvedGame {
  bracket: 'playoff' | 'consolation';
  r: number;
  m: number;
  p: number | null;
  t1: number | null;
  t2: number | null;
  w: number | null;
  l: number | null;
}

/**
 * Fills in every bracket slot and result Sleeper hasn't written yet. A slot like t2_from { w: 1 } takes game 1's
 * w. A result comes from Sleeper's w/l, or else from that round's scores (a tie stays open, because Sleeper
 * breaks it by seed). Sleeper updates the bracket a while after the week ends, and the report runs Tuesday
 * morning, so the scores are what make the bracket reliable then.
 *
 * The consolation bracket is a toilet bowl: the team that loses the game moves on, toward last place. Sleeper's
 * losers bracket marks that team as w (in the 2025 bracket, w scored less in all seven games),
 * so there w is the lower score and l the higher one.
 */
export function resolveBracket(games: BracketGame[], bracket: ResolvedGame['bracket'], points: (round: number, rosterId: number) => number | undefined): ResolvedGame[] {
  const done = new Map<number, ResolvedGame>();
  const slot = (t: number | null, from?: { w?: number; l?: number }) => {
    if (typeof t === 'number') return t;
    if (from?.w != null) return done.get(from.w)?.w ?? null;
    if (from?.l != null) return done.get(from.l)?.l ?? null;
    return null;
  };
  for (const g of [...games].sort((a, b) => a.r - b.r || a.m - b.m)) {
    const t1 = slot(g.t1, g.t1_from);
    const t2 = slot(g.t2, g.t2_from);
    let { w, l } = g;
    if (w == null && t1 != null && t2 != null) {
      const [a, b] = [points(g.r, t1), points(g.r, t2)];
      // t1 takes w when it scored more, or in the toilet bowl when it scored less.
      if (a != null && b != null && a !== b) [w, l] = (a > b) !== (bracket === 'consolation') ? [t1, t2] : [t2, t1];
    }
    done.set(g.m, { bracket, r: g.r, m: g.m, p: g.p ?? null, t1, t2, w: w ?? null, l: l ?? null });
  }
  return [...done.values()];
}

/**
 * What a bracket game decides, in words: "Semifinals", "Championship", "3rd place game", "Toilet bowl, loser moves on".
 * A toilet bowl place game p decides places teams - p and teams - p + 1; p 1 is the toilet bowl final, for last place.
 */
export function stakesOf(g: ResolvedGame, rounds: number, teams = 12): string {
  if (g.bracket === 'consolation') {
    if (g.p == null) return 'Toilet bowl, loser moves on';
    if (g.p === 1) return 'Toilet bowl final, loser finishes last';
    return `${ordinal(teams - g.p)} place game`;
  }
  if (g.p != null && g.p > 1) return `${ordinal(g.p)} place game`;
  return playoffRoundName(g.r, rounds);
}

export interface FactsInput {
  league: League;
  users: User[];
  rosters: Roster[];
  players: Players;
  /** Final regular season weeks, 1 up to week (all of them in a playoff week). */
  weeks: Matchup[][];
  week: number;
  /** Playoff weeks only: the brackets and every playoff week's matchups so far, playoffWeeks[0] being the first. */
  playoffs?: { winners: BracketGame[]; losers: BracketGame[]; playoffWeeks: Matchup[][] };
  /** Transactions from last week and this week. */
  transactions: Transaction[];
  nextWeek: Matchup[];
  trending: { add: { player_id: string; count: number }[]; drop: { player_id: string; count: number }[] };
}

export type ReportFacts = ReturnType<typeof assembleFacts>;

export function assembleFacts(input: FactsInput) {
  const { league, users, rosters, players, weeks, week } = input;
  const start = league.settings.playoff_week_start;
  const po = input.playoffs && week >= start ? input.playoffs : null;
  const who = (rosterId: number) => {
    const r = rosters.find(x => x.roster_id === rosterId);
    return r ? teamNames(users, r.owner_id) : { team: `Team ${rosterId}`, manager: 'Unknown' };
  };
  const player = (id: string, pts: number) => ({ name: players[id]?.name ?? id, pos: players[id]?.pos ?? '?', points: pts });
  const pairs = (ms: Matchup[]) =>
    Object.values(Object.groupBy(ms.filter(m => m.matchup_id != null), m => String(m.matchup_id))).map(p => [...p!]);

  // Standings and power rankings are regular season only. In the playoffs they stay at the final regular week.
  const regularWeek = po ? weeks.length : week;
  const all = games(weeks);
  const rows = standings(rosters, users, all);
  const before = po ? rows : standings(rosters, users, games(weeks.slice(0, week - 1)));
  const power = powerRankings(all, regularWeek);
  const seed = (rosterId: number) => rows.find(r => r.rosterId === rosterId)?.rank ?? null;

  // Playoff weeks: pair teams by the brackets, not by Sleeper's matchup ids, so every game knows its stakes.
  const round = week - start + 1;
  const rounds = po ? Math.max(0, ...po.winners.map(g => g.r)) : 0;
  const pointsIn = (r: number, rosterId: number) => po?.playoffWeeks[r - 1]?.find(m => m.roster_id === rosterId)?.points;
  const bracket = po ? [...resolveBracket(po.winners, 'playoff', pointsIn), ...resolveBracket(po.losers, 'consolation', pointsIn)] : [];
  const gameIn = (r: number, rosterId: number) => bracket.find(g => g.r === r && g.t1 != null && g.t2 != null && (g.t1 === rosterId || g.t2 === rosterId));
  const bracketId = (g: ResolvedGame) => (g.bracket === 'playoff' ? 0 : 100) + g.m;
  const thisWeek = po
    ? (po.playoffWeeks[round - 1] ?? []).map(m => { const g = gameIn(round, m.roster_id); return { ...m, matchup_id: g ? bracketId(g) : null }; })
    : weeks[week - 1] ?? [];
  const stakes = (m: Matchup) => {
    const g = po ? gameIn(round, m.roster_id) : undefined;
    return g ? { stakes: stakesOf(g, rounds, league.total_rosters) } : {};
  };

  const side = (m: Matchup) => {
    const starters = m.starters.map((id, i) => player(id, m.starters_points[i] ?? 0)).filter(p => p.name !== '0');
    const byPts = [...starters].sort((a, b) => b.points - a.points);
    return { ...who(m.roster_id), ...(po ? { seed: seed(m.roster_id) } : {}), points: m.points, top: byPts[0]!, bottom: byPts.at(-1)! };
  };
  const gameList = pairs(thisWeek)
    .filter(p => p.length === 2)
    .map(p => p.sort((a, b) => b.points - a.points))
    .map(([w, l]) => ({ ...stakes(w!), winner: side(w!), loser: side(l!), margin: round2(w!.points - l!.points) }));

  const benchBlunders = thisWeek
    .filter(m => m.matchup_id != null)
    .map(m => {
      const opp = thisWeek.find(o => o.matchup_id === m.matchup_id && o.roster_id !== m.roster_id);
      const best = optimalLineup(league.roster_positions, m.players_points ?? {}, players, m.starters);
      // Name only the swaps the optimal lineup makes. The top scoring bench player is often a backup QB
      // who could never have started over the QB who did.
      const inBest = new Set(best.lineup.map(s => s.id));
      const byPoints = (ids: string[]) => ids.map(id => player(id, m.players_points?.[id] ?? 0)).sort((a, b) => b.points - a.points);
      const shouldHaveStarted = byPoints((m.players ?? []).filter(id => !m.starters.includes(id) && inBest.has(id)));
      const shouldHaveSat = byPoints(m.starters.filter(id => id !== '0' && !inBest.has(id)));
      const swaps = pairSwaps(shouldHaveStarted, shouldHaveSat);
      const lost = !!opp && m.points < opp.points;
      return {
        ...who(m.roster_id),
        ...stakes(m),
        actual: m.points,
        optimal: best.total,
        leftOnBench: round2(best.total - m.points),
        opponentPoints: opp?.points ?? 0,
        lost,
        couldHaveWon: lost && best.total > (opp?.points ?? 0),
        shouldHaveStarted,
        shouldHaveSat,
        swaps,
      };
    })
    .sort((a, b) => b.leftOnBench - a.leftOnBench);

  const completed = input.transactions.filter(t => t.status === 'complete');
  const names = (ids: Record<string, number> | null) => Object.keys(ids ?? {}).map(id => players[id]?.name ?? id);

  const droppedAndScored = completed
    .filter(t => t.leg === week || t.leg === week - 1)
    .flatMap(t => Object.entries(t.drops ?? {}))
    .flatMap(([id, droppedBy]) =>
      thisWeek
        .filter(m => m.roster_id !== droppedBy && m.starters.includes(id))
        .map(m => ({ id, m, pts: m.starters_points[m.starters.indexOf(id)] ?? 0 }))
        .filter(x => x.pts >= 15)
        .map(x => ({ player: players[id]?.name ?? id, points: x.pts, droppedBy: who(droppedBy).team, startedFor: who(x.m.roster_id).team })),
    );

  // The pickup side of droppedAndScored: without it the writer sees an add's name but never its points.
  const addedAndScored = completed
    .filter(t => t.leg === week || t.leg === week - 1)
    .flatMap(t => Object.entries(t.adds ?? {}))
    .flatMap(([id, addedBy]) =>
      thisWeek
        .filter(m => m.roster_id === addedBy && m.starters.includes(id))
        .map(m => ({ pts: m.starters_points[m.starters.indexOf(id)] ?? 0 }))
        .filter(x => x.pts >= 15)
        .map(x => ({ player: players[id]?.name ?? id, points: x.pts, addedBy: who(addedBy).team })),
    );

  const injuries = thisWeek.flatMap(m =>
    m.starters.filter(id => players[id]?.injury).map(id => ({
      player: players[id]!.name, pos: players[id]!.pos, status: players[id]!.injury!, bodyPart: players[id]!.body ?? null, ...who(m.roster_id),
    })),
  );

  const nextSide = (m: { roster_id: number }) => {
    const row = rows.find(r => r.rosterId === m.roster_id);
    const pr = power.find(p => p.rosterId === m.roster_id);
    return {
      ...who(m.roster_id), ...(po ? { seed: seed(m.roster_id), lastWeekPoints: pointsIn(round, m.roster_id) ?? null } : {}),
      wins: row?.w ?? 0, losses: row?.l ?? 0, ties: row?.t ?? 0, last3: pr?.last3 ?? 0, powerRank: pr?.rank ?? null,
    };
  };
  // Next round's games come from the bracket. The last round has none: the season is over.
  const nextWeek = po
    ? bracket.filter(g => g.r === round + 1 && g.t1 != null && g.t2 != null).sort((a, b) => bracketId(a) - bracketId(b))
      .map(g => ({ stakes: stakesOf(g, rounds, league.total_rosters), home: nextSide({ roster_id: g.t1! }), away: nextSide({ roster_id: g.t2! }) }))
    : pairs(input.nextWeek).filter(p => p.length === 2).map(([a, b]) => ({ home: nextSide(a!), away: nextSide(b!) }));

  // Who is still playing for the title. Seeds beyond playoff_teams never entered the winners bracket.
  const team = (rosterId: number) => ({ ...who(rosterId), seed: seed(rosterId) });
  const titlePath = (g: ResolvedGame) => g.bracket === 'playoff' && (g.p == null || g.p === 1);
  const inBracket = new Set(po?.winners.flatMap(g => [g.t1, g.t2]).filter((t): t is number => typeof t === 'number') ?? []);
  const out = new Set(bracket.filter(g => titlePath(g) && g.r <= round && g.l != null).map(g => g.l!));
  const final = bracket.find(g => g.bracket === 'playoff' && g.p === 1 && g.r === round);
  const playoffs = po && {
    round: playoffRoundName(round, rounds),
    roundNumber: round,
    rounds,
    byes: [...inBracket].filter(id => !out.has(id) && !thisWeek.some(m => m.roster_id === id && m.matchup_id != null && m.matchup_id < 100))
      .map(team).sort((a, b) => (a.seed ?? 99) - (b.seed ?? 99)),
    eliminatedThisWeek: bracket.filter(g => titlePath(g) && g.r === round && g.l != null).map(g => team(g.l!)),
    stillAlive: [...inBracket].filter(id => !out.has(id)).map(team).sort((a, b) => (a.seed ?? 99) - (b.seed ?? 99)),
    champion: final?.w != null ? team(final.w) : null,
    // Toilet bowl final: Sleeper's w is the team that lost it and finishes last.
    lastPlace: (b => (b?.w != null ? team(b.w) : null))(bracket.find(g => g.bracket === 'consolation' && g.p === 1 && g.r === round)),
    runnerUp: final?.l != null ? team(final.l) : null,
    places: bracket.filter(g => g.bracket === 'playoff' && g.p != null && g.p > 1 && g.r === round && g.w != null)
      .map(g => ({ place: g.p!, winner: team(g.w!), loser: team(g.l!) })),
    undecided: bracket.filter(g => g.r === round && g.t1 != null && g.t2 != null && g.w == null).map(g => ({ stakes: stakesOf(g, rounds, league.total_rosters), teams: [team(g.t1!), team(g.t2!)] })),
  };
  // Who in our league rosters each player RIGHT NOW (null = free agent here). Trending is the last 24 hours,
  // so ownership must be current too: last week's games miss this week's waiver pickups.
  const owner = new Map(rosters.flatMap(r => (r.players ?? []).map(id => [id, r.roster_id] as const)));
  const trend = (list: { player_id: string; count: number }[]) =>
    list.filter(t => players[t.player_id]).map(t => {
      const rid = owner.get(t.player_id);
      return {
        name: players[t.player_id]!.name, pos: players[t.player_id]!.pos, nflTeam: players[t.player_id]!.team, count: t.count,
        rosteredBy: rid ? who(rid).team : null,
      };
    });

  return {
    season: Number(league.season),
    week,
    ...(playoffs ? { playoffs } : {}),
    games: gameList,
    benchBlunders,
    coachOfTheWeek: benchBlunders.at(-1)!,
    worstCoach: benchBlunders[0]!,
    standings: rows.map(r => ({
      rank: r.rank, team: r.team, manager: r.manager, wins: r.w, losses: r.l, ties: r.t, pointsFor: r.pf, pointsAgainst: r.pa,
      change: week > 1 ? before.find(b => b.rosterId === r.rosterId)!.rank - r.rank : 0,
    })),
    // Empty in the playoffs: the rankings stopped with the regular season.
    powerMovers: po ? { risers: [], fallers: [] } : {
      risers: power.filter(p => (p.move ?? 0) > 0).sort((a, b) => b.move! - a.move!).slice(0, 3)
        .map(p => ({ ...who(p.rosterId), rank: p.rank, move: p.move!, score: p.score, last3: p.last3 })),
      fallers: power.filter(p => (p.move ?? 0) < 0).sort((a, b) => a.move! - b.move!).slice(0, 3)
        .map(p => ({ ...who(p.rosterId), rank: p.rank, move: p.move!, score: p.score, last3: p.last3 })),
    },
    aroundTheLeague: facts(rows, all).map(f => f.text),
    // Oldest first with a readable time: Sleeper returns newest first, which made the writer tell add/drop loops backwards.
    transactions: completed.filter(t => t.leg === week).sort((a, b) => (a.created ?? 0) - (b.created ?? 0)).map(t => ({
      when: t.created ? new Date(t.created).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/Chicago' }).replace(',', '') : '',
      created: t.created ?? 0,
      type: t.type, team: who(t.roster_ids[0]!).team, teams: t.roster_ids.map(id => who(id).team),
      added: names(t.adds), dropped: names(t.drops),
    })),
    droppedAndScored,
    addedAndScored,
    injuries,
    nextWeek,
    trending: { adds: trend(input.trending.add), drops: trend(input.trending.drop) },
  };
}

/** Fetches what assembleFacts needs (about 5 Sleeper calls beyond loadSeason, plus 2 and one per playoff week) and builds the bundle. */
export async function buildFacts(week: number, players: Players, leagueId = currentLeagueId()): Promise<ReportFacts> {
  const season = await loadSeason(leagueId);
  const last = latestFinalWeek(season.league);
  if (week < 1 || week > last) throw new Error(`Week ${week} is not final yet. Final weeks: 1 to ${last}.`);
  const start = season.league.settings.playoff_week_start;
  const playoffs = week >= start ? {
    winners: await winnersBracket(leagueId),
    losers: await losersBracket(leagueId),
    playoffWeeks: await Promise.all(Array.from({ length: week - start + 1 }, (_, i) => weekMatchups(start + i, leagueId))),
  } : undefined;
  const [lastTx, thisTx, nextWeek, add, drop] = await Promise.all([
    week > 1 ? weekTransactions(week - 1, leagueId) : Promise.resolve([]),
    weekTransactions(week, leagueId),
    weekMatchups(week + 1, leagueId).catch(() => []),
    trending('add'),
    trending('drop'),
  ]);
  return assembleFacts({
    ...season, players, week, weeks: season.weeks.slice(0, week),
    playoffs, transactions: [...lastTx, ...thisTx], nextWeek, trending: { add, drop },
  });
}
