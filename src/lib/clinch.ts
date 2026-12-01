// Clinch scenarios for the last weeks of the regular season. Pure math: plain data in, plain data out.
// "Locked" and "out" are exact (every win/loss combination of the remaining games is checked).
// Percentages come from a seeded simulation, so the same results always give the same page.
import type { StandingsRow } from './stats';

export interface Fixture {
  week: number;
  a: number;
  b: number;
}

export type Metric = 'po' | 'bye' | 'last';
/** in: true in every scenario. out: false in every scenario. '': depends. */
export type Lock = 'in' | 'out' | '';

export interface Cell {
  /** This team's results in its remaining games, in week order, e.g. "WL". */
  key: string;
  odds: Record<Metric, number>;
  lock: Record<Metric, Lock>;
}

export interface Rooting {
  week: number;
  /** The team this one wants to win. */
  want: number;
  over: number;
  metric: Metric;
  /** Percentage points between the two results. */
  delta: number;
}

export interface TeamOutlook {
  rosterId: number;
  team: string;
  manager: string;
  rank: number;
  w: number;
  l: number;
  t: number;
  pf: number;
  pfRank: number;
  /** Remaining opponents, in week order. */
  opponents: { week: number; rosterId: number }[];
  odds: Record<Metric, number>;
  lock: Record<Metric, Lock>;
  cells: Cell[];
  /** Other games this team cares about most, biggest first. */
  rooting: Rooting[];
}

export interface GameSwing {
  week: number;
  a: number;
  b: number;
  /** Chance that `a` wins. */
  pA: number;
  swings: { rosterId: number; metric: Metric; delta: number; want: number }[];
}

export interface Outlook {
  playoffTeams: number;
  byes: number;
  teams: TeamOutlook[];
  games: GameSwing[];
  sims: number;
  /** Mean and spread used for weekly scores. */
  leagueAverage: number;
  spread: number;
  exact: boolean;
}

/** Teams that skip round one: the bracket is filled up to the next power of two. */
export function byeCount(playoffTeams: number): number {
  if (playoffTeams < 2) return 0;
  return 2 ** Math.ceil(Math.log2(playoffTeams)) - playoffTeams;
}

/** Small seeded PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(rand: () => number): number {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** Win score: a tie counts as half a win, like the standings. */
const score = (w: number, t: number) => w + t / 2;

/**
 * Best and worst finishing place for `id` given final win scores, before points for breaks ties.
 * Returns a lock for "finishes in the top `cut`", or for last place when cut equals the number of teams.
 */
function lockFor(scores: Map<number, number>, id: number, cut: number, last: boolean): Lock {
  const mine = scores.get(id)!;
  let above = 0;
  let tied = 0;
  for (const [other, s] of scores) {
    if (other === id) continue;
    if (s > mine) above++;
    else if (s === mine) tied++;
  }
  const best = above + 1;
  const worst = above + tied + 1;
  if (last) return best === scores.size ? 'in' : worst < scores.size ? 'out' : '';
  return worst <= cut ? 'in' : best > cut ? 'out' : '';
}

const merge = (a: Lock | undefined, b: Lock): Lock => (a === undefined ? b : a === b ? a : '');

/** One team's results in `mask` (bit i set means fixture i's `a` won), as "WL…" in its week order. */
function keyFor(fixtures: Fixture[], id: number, mask: number): string {
  let k = '';
  fixtures.forEach((f, i) => {
    if (f.a !== id && f.b !== id) return;
    const aWon = (mask >> i) & 1;
    k += (f.a === id) === Boolean(aWon) ? 'W' : 'L';
  });
  return k;
}

/** Most remaining games per team that still get a cell for every result combination. */
export const MAX_GRID_GAMES = 3;

export interface Options {
  /** Simulated finishes. */
  sims?: number;
  seed?: number;
  /** Teams' scoring is pulled this far toward the league average (0 = own average only). */
  shrink?: number;
}

/**
 * Everything the clinch page shows. `rows` are the current standings (stats.standings),
 * `weekly` every team's final scores so far, `fixtures` the remaining regular season games.
 */
export function outlook(rows: StandingsRow[], weekly: Map<number, number[]>, fixtures: Fixture[], playoffTeams: number, opts: Options = {}): Outlook {
  const sims = opts.sims ?? 50_000;
  const shrink = opts.shrink ?? 0.4;
  const byes = byeCount(playoffTeams);
  const n = rows.length;
  const ids = rows.map(r => r.rosterId);

  // Scoring model: each team's average pulled toward the league's, with the league's typical weekly spread.
  const all = [...weekly.values()].flat();
  const leagueAverage = all.length ? all.reduce((s, x) => s + x, 0) / all.length : 0;
  let ss = 0;
  let count = 0;
  const mean = new Map<number, number>();
  for (const id of ids) {
    const xs = weekly.get(id) ?? [];
    const avg = xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : leagueAverage;
    mean.set(id, (1 - shrink) * avg + shrink * leagueAverage);
    for (const x of xs) { ss += (x - avg) ** 2; count++; }
  }
  const spread = count > ids.length ? Math.sqrt(ss / (count - ids.length)) : 20;

  // Exact locks over every win/loss combination. 2^16 is the most this tries.
  const exact = fixtures.length <= 16;
  const cellLocks = new Map<number, Map<string, Record<Metric, Lock>>>();
  const teamLocks = new Map<number, Record<Metric, Lock>>();
  for (const id of ids) { cellLocks.set(id, new Map()); }
  if (exact) {
    const base = new Map(rows.map(r => [r.rosterId, score(r.w, r.t)]));
    for (let mask = 0; mask < 1 << fixtures.length; mask++) {
      const s = new Map(base);
      fixtures.forEach((f, i) => { const won = (mask >> i) & 1 ? f.a : f.b; s.set(won, s.get(won)! + 1); });
      for (const id of ids) {
        const l = { po: lockFor(s, id, playoffTeams, false), bye: lockFor(s, id, byes, false), last: lockFor(s, id, n, true) };
        const k = keyFor(fixtures, id, mask);
        const cl = cellLocks.get(id)!;
        const prev = cl.get(k);
        cl.set(k, prev ? { po: merge(prev.po, l.po), bye: merge(prev.bye, l.bye), last: merge(prev.last, l.last) } : l);
        const tl = teamLocks.get(id);
        teamLocks.set(id, tl ? { po: merge(tl.po, l.po), bye: merge(tl.bye, l.bye), last: merge(tl.last, l.last) } : l);
      }
    }
  }

  // Simulation.
  const rand = rng(opts.seed ?? 20261201);
  type Tally = { n: number; po: number; bye: number; last: number };
  const blank = (): Tally => ({ n: 0, po: 0, bye: 0, last: 0 });
  const total = new Map(ids.map(id => [id, blank()]));
  const byCell = new Map(ids.map(id => [id, new Map<string, Tally>()]));
  // Per fixture, per side that wins, per team: finishes.
  const byGame = fixtures.map(() => [new Map(ids.map(id => [id, blank()])), new Map(ids.map(id => [id, blank()]))] as const);
  const wins = new Map<number, number>();
  const pts = new Map<number, number>();
  const order = [...ids];
  let aWins = new Array(fixtures.length).fill(0) as number[];
  for (let s = 0; s < sims; s++) {
    for (const r of rows) { wins.set(r.rosterId, score(r.w, r.t)); pts.set(r.rosterId, r.pf); }
    let mask = 0;
    fixtures.forEach((f, i) => {
      const pa = mean.get(f.a)! + spread * normal(rand);
      const pb = mean.get(f.b)! + spread * normal(rand);
      pts.set(f.a, pts.get(f.a)! + pa);
      pts.set(f.b, pts.get(f.b)! + pb);
      const winner = pa >= pb ? f.a : f.b;
      if (winner === f.a) { mask |= 1 << i; aWins[i]!++; }
      wins.set(winner, wins.get(winner)! + 1);
    });
    order.sort((x, y) => wins.get(y)! - wins.get(x)! || pts.get(y)! - pts.get(x)!);
    order.forEach((id, place) => {
      const po = place < playoffTeams ? 1 : 0;
      const bye = place < byes ? 1 : 0;
      const last = place === n - 1 ? 1 : 0;
      const add = (t: Tally) => { t.n++; t.po += po; t.bye += bye; t.last += last; };
      add(total.get(id)!);
      const k = keyFor(fixtures, id, mask);
      const cells = byCell.get(id)!;
      if (!cells.has(k)) cells.set(k, blank());
      add(cells.get(k)!);
      fixtures.forEach((_, i) => add(byGame[i]![(mask >> i) & 1 ? 0 : 1].get(id)!));
    });
  }
  const pct = (x: number, of: number) => (of ? Math.round((1000 * x) / of) / 10 : 0);
  const odds = (t: Tally): Record<Metric, number> => ({ po: pct(t.po, t.n), bye: pct(t.bye, t.n), last: pct(t.last, t.n) });

  const games: GameSwing[] = fixtures.map((f, i) => {
    const [aw, bw] = byGame[i]!;
    const swings: GameSwing['swings'] = [];
    for (const id of ids) {
      for (const metric of ['po', 'bye', 'last'] as Metric[]) {
        const d = odds(aw.get(id)!)[metric] - odds(bw.get(id)!)[metric];
        if (Math.abs(d) >= 5) swings.push({ rosterId: id, metric, delta: Math.round(Math.abs(d)), want: metric === 'last' ? (d > 0 ? f.b : f.a) : d > 0 ? f.a : f.b });
      }
    }
    swings.sort((x, y) => y.delta - x.delta);
    return { week: f.week, a: f.a, b: f.b, pA: pct(aWins[i]!, sims), swings };
  });

  const teams: TeamOutlook[] = rows.map(r => {
    const id = r.rosterId;
    const opponents = fixtures.filter(f => f.a === id || f.b === id).map(f => ({ week: f.week, rosterId: f.a === id ? f.b : f.a }));
    // A grid only makes sense near the end: 4 games left is already 16 cells.
    const keys = opponents.length <= MAX_GRID_GAMES ? allKeys(opponents.length) : [];
    const none: Record<Metric, Lock> = { po: '', bye: '', last: '' };
    const cells = keys.map(key => {
      const t = byCell.get(id)!.get(key) ?? blank();
      return { key, odds: odds(t), lock: cellLocks.get(id)!.get(key) ?? none };
    });
    const rooting: Rooting[] = games
      .filter(g => g.a !== id && g.b !== id)
      .flatMap(g => g.swings.filter(s => s.rosterId === id).map(s => ({ week: g.week, want: s.want, over: s.want === g.a ? g.b : g.a, metric: s.metric, delta: s.delta })))
      .sort((x, y) => y.delta - x.delta);
    return {
      rosterId: id, team: r.team, manager: r.manager, rank: r.rank, w: r.w, l: r.l, t: r.t, pf: r.pf, pfRank: r.pfRank,
      opponents, odds: odds(total.get(id)!), lock: teamLocks.get(id) ?? none, cells, rooting,
    };
  });

  return { playoffTeams, byes, teams, games, sims, leagueAverage, spread, exact };
}

/** Every result string of length k, best first: "WW", "WL", "LW", "LL". */
export function allKeys(k: number): string[] {
  const out: string[] = [];
  for (let m = 0; m < 1 << k; m++) {
    let s = '';
    for (let i = k - 1; i >= 0; i--) s += (m >> i) & 1 ? 'L' : 'W';
    out.push(s);
  }
  return out;
}

const winsIn = (key: string) => [...key].filter(c => c === 'W').length;

/** "93%", "100%", "<1%", ">99%". */
export function pctLabel(p: number): string {
  if (p >= 99.95) return '100%';
  if (p >= 99.5) return '>99%';
  if (p > 0 && p < 0.5) return '<1%';
  return `${Math.round(p)}%`;
}

/** A cell's odds, nudged off 0 when the exact check says it can still happen. */
export function cellOdds(c: Cell, metric: Metric): number {
  return c.odds[metric] === 0 && c.lock[metric] !== 'out' ? 0.1 : c.odds[metric];
}

function range(ps: number[]): string {
  const lo = Math.min(...ps);
  const hi = Math.max(...ps);
  return pctLabel(lo) === pctLabel(hi) ? pctLabel(lo) : `${pctLabel(lo)} to ${pctLabel(hi)}`;
}

const NUM = ['no', 'one', 'two', 'three', 'four', 'five'];
function winsPhrase(w: number, k: number): string {
  if (w === k) return k === 1 ? 'A win' : k === 2 ? 'Win both' : 'Win out';
  if (w === 0) return k === 1 ? 'A loss' : `0-${k}`;
  return `${w}-${k - w}`;
}

export type Status = 'clinched' | 'control' | 'help' | 'out';

/** A short label and plain-language lines for one team and one goal (playoffs, bye, or last place). Rooting interests are in `t.rooting`. */
export function describe(t: TeamOutlook, metric: Metric): { status: Status; label: string; lines: string[] } {
  const k = t.opponents.length;
  const lines: string[] = [];
  const goal = metric === 'po' ? 'a playoff spot' : metric === 'bye' ? 'a bye' : 'last place';
  if (t.lock[metric] === 'in') return { status: 'clinched', label: metric === 'last' ? 'Clinched last' : `Clinched ${metric === 'po' ? 'playoffs' : 'bye'}`, lines: [`Clinched ${goal}.`] };
  // Only the exact check eliminates a team. A long shot the simulation never hit is still alive.
  if (t.lock[metric] === 'out') {
    return { status: 'out', label: metric === 'last' ? 'Safe' : 'Out', lines: [metric === 'last' ? 'Can’t finish last.' : `Eliminated from ${goal}.`] };
  }
  const paper = t.cells.every(c => c.odds[metric] === 0);
  // For last place, "good" results are losses: count wins the other way round.
  const good = (key: string) => (metric === 'last' ? k - winsIn(key) : winsIn(key));
  const byGood = new Map<number, Cell[]>();
  for (const c of t.cells) { const g = good(c.key); if (!byGood.has(g)) byGood.set(g, []); byGood.get(g)!.push(c); }
  // Smallest number of "good" results that locks it whatever else happens.
  let need = -1;
  for (let g = 0; g <= k; g++) {
    if ([...byGood.entries()].filter(([x]) => x >= g).every(([, cs]) => cs.every(c => c.lock[metric] === 'in'))) { need = g; break; }
  }
  // For last place, g counts losses.
  const verb = metric === 'last' ? (g: number) => winsPhrase(k - g, k) : (g: number) => winsPhrase(g, k);
  for (let g = k; g >= 0; g--) {
    const cs = byGood.get(g) ?? [];
    if (!cs.length) continue;
    const locked = cs.every(c => c.lock[metric] === 'in');
    const out = cs.every(c => c.lock[metric] === 'out');
    const text = locked ? (metric === 'last' ? 'clinches last place' : `clinches ${goal}`) : out ? (metric === 'last' ? 'stays out of last' : 'eliminated') : range(cs.map(c => cellOdds(c, metric)));
    lines.push(`${verb(g)}: ${text}.`);
  }
  let status: Status;
  let label: string;
  if (paper && metric === 'po') {
    lines.unshift(`Not eliminated yet, but it needs nearly everything to go right. It never happened in the simulations.`);
    status = 'help';
    label = 'Alive on paper';
  } else if (metric === 'last') {
    status = 'help';
    label = `${t.odds.last === 0 ? '<1%' : pctLabel(t.odds.last)} to finish last`;
  } else if (need > 0) {
    status = 'control';
    label = `In with ${NUM[need]} win${need > 1 ? 's' : ''}`;
  } else {
    status = 'help';
    label = Math.max(...t.cells.map(c => c.odds[metric])) >= 95 ? 'Win and likely in' : 'Needs help';
  }
  return { status, label, lines };
}

/** Remaining games from one week of Sleeper matchups: pairs that share a matchup_id. */
export function fixturesFrom(week: number, matchups: { roster_id: number; matchup_id: number | null }[]): Fixture[] {
  const byId = new Map<number, number[]>();
  for (const m of matchups) {
    if (m.matchup_id == null) continue;
    if (!byId.has(m.matchup_id)) byId.set(m.matchup_id, []);
    byId.get(m.matchup_id)!.push(m.roster_id);
  }
  return [...byId.entries()]
    .sort(([x], [y]) => x - y)
    .flatMap(([, ids]) => (ids.length === 2 ? [{ week, a: ids[0]!, b: ids[1]! }] : []));
}
