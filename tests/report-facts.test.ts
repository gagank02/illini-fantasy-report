import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import players from './fixtures/players.json';
import { assembleFacts, optimalLineup, pairSwaps, type FactsInput, type Transaction } from '../src/lib/report-facts';
import type { League, Matchup, Roster, User } from '../src/lib/sleeper';
import type { Players } from '../src/lib/stats';

const load = <T>(name: string): T => JSON.parse(readFileSync(`tests/fixtures/${name}.json`, 'utf8'));
const P = players as Players;
const league = load<League>('league');
const users = load<User[]>('users');
const rosters = load<Roster[]>('rosters');
const weeks = [1, 2, 3, 4].map(w => load<Matchup[]>(`matchups-${w}`));
const input = (week: number, transactions: Transaction[] = load<Transaction[]>(`transactions-${week}`)): FactsInput => ({
  league, users, rosters, players: P, week,
  weeks: weeks.slice(0, week),
  transactions,
  nextWeek: week === 4 ? load<Matchup[]>('matchups-5') : weeks[week]!,
  trending: { add: load('trending-add'), drop: load('trending-drop') },
});
const facts = assembleFacts(input(4));
const teamNames = new Set(users.map(u => u.metadata.team_name || u.display_name));

describe('optimalLineup', () => {
  const fake: Players = Object.fromEntries(
    [['a', 'QB'], ['b', 'QB'], ['c', 'RB'], ['d', 'RB'], ['e', 'RB'], ['f', 'WR'], ['g', 'WR'], ['h', 'WR'], ['i', 'TE'], ['j', 'DEF']]
      .map(([id, pos]) => [id, { name: id!, pos: pos!, team: null, injury: null }]),
  );
  const points = { a: 20, b: 25, c: 10, d: 8, e: 15, f: 12, g: 3, h: 9, i: 7, j: 5 };
  const slots = ['QB', 'RB', 'RB', 'WR', 'WR', 'TE', 'FLEX', 'FLEX', 'K', 'DEF', 'BN', 'BN'];
  const best = optimalLineup(slots, points, fake);

  test('picks the best player for each slot, then FLEX from what is left', () => {
    expect(best.total).toBe(94);
    expect(best.lineup.find(s => s.slot === 'QB')!.id).toBe('b');
    expect(best.lineup.filter(s => s.slot === 'FLEX').map(s => s.id).sort()).toEqual(['d', 'g']);
  });

  test('matches Sleeper\'s own potential points (ppts) for every team over weeks 1 to 4', () => {
    for (const r of rosters as (Roster & { settings: { ppts: number; ppts_decimal: number } })[]) {
      const ours = weeks.reduce((s, wk) => s + optimalLineup(league.roster_positions, wk.find(m => m.roster_id === r.roster_id)!.players_points!, P).total, 0);
      expect(ours).toBeCloseTo(r.settings.ppts + r.settings.ppts_decimal / 100, 2);
    }
  });

  test('a QB never fills FLEX, an empty slot scores 0, bench slots are ignored', () => {
    expect(best.lineup.some(s => s.slot === 'FLEX' && s.id === 'a')).toBe(false);
    expect(best.lineup.find(s => s.slot === 'K')).toEqual({ slot: 'K', id: null, points: 0 });
    expect(best.lineup.some(s => s.slot === 'BN')).toBe(false);
  });
});

describe('assembleFacts (week 4 fixtures)', () => {
  test('one game per matchup, winner first, with top and bottom starters', () => {
    expect(facts.games).toHaveLength(6);
    for (const g of facts.games) {
      expect(g.winner.points).toBeGreaterThanOrEqual(g.loser.points);
      expect(g.margin).toBeCloseTo(g.winner.points - g.loser.points, 2);
      expect(g.winner.top.points).toBeGreaterThanOrEqual(g.winner.bottom.points);
    }
    const m = weeks[3]!.find(x => x.points === 167.68)!;
    expect(facts.games.find(g => g.winner.points === 167.68)!.winner.top.points).toBe(Math.max(...m.starters_points));
  });

  test('bench blunders: best lineup is never worse than the real one, and "could have won" is exact', () => {
    expect(facts.benchBlunders).toHaveLength(12);
    for (const b of facts.benchBlunders) {
      expect(b.optimal).toBeGreaterThanOrEqual(b.actual - 0.01);
      expect(b.leftOnBench).toBeCloseTo(b.optimal - b.actual, 2);
      expect(b.couldHaveWon).toBe(b.lost && b.optimal > b.opponentPoints);
    }
    const sorted = [...facts.benchBlunders].sort((a, b) => b.leftOnBench - a.leftOnBench);
    expect(facts.benchBlunders).toEqual(sorted);
    expect(facts.worstCoach.team).toBe(sorted[0]!.team);
    expect(facts.coachOfTheWeek.team).toBe(sorted.at(-1)!.team);
  });

  test('bench blunders only name swaps the optimal lineup makes, never a backup QB', () => {
    for (const w of [1, 2, 3, 4]) {
      const f = assembleFacts(input(w, []));
      for (const b of f.benchBlunders) {
        const swapped = b.shouldHaveStarted.reduce((s, p) => s + p.points, 0) - b.shouldHaveSat.reduce((s, p) => s + p.points, 0);
        expect(swapped).toBeCloseTo(b.leftOnBench, 2);
        expect(b.shouldHaveStarted).toHaveLength(b.shouldHaveSat.length);
        if (b.leftOnBench === 0) expect(b.shouldHaveStarted).toEqual([]);
      }
    }
    // Week 2: Malik Willis scored 12.48 on roster 3's bench, but the starting QB scored more.
    const wk2 = assembleFacts(input(2, []));
    expect(wk2.benchBlunders.flatMap(b => b.shouldHaveStarted).some(p => p.name === 'Malik Willis')).toBe(false);
  });

  test('swaps pair same positions first, and the rest are flex changes', () => {
    // Week 13 2026, samtheearth: Henry, Downs and Hutchinson in; LaPorta, Bernard and Woody Marks out.
    // Cook and Pollard still start at RB, so Marks only loses the flex spot.
    const p = (name: string, pos: string, points: number) => ({ name, pos, points });
    const swaps = pairSwaps(
      [p('Josh Downs', 'WR', 16.6), p('Xavier Hutchinson', 'WR', 12.3), p('Hunter Henry', 'TE', 11.3)],
      [p('Woody Marks', 'RB', 7.9), p('Sam LaPorta', 'TE', 5.3), p('Germie Bernard', 'WR', 1.3)],
    );
    expect(swaps.map(s => [s.start.name, s.sit.name, s.flex])).toEqual([
      ['Josh Downs', 'Germie Bernard', false],
      ['Hunter Henry', 'Sam LaPorta', false],
      ['Xavier Hutchinson', 'Woody Marks', true],
    ]);
    for (const w of [1, 2, 3, 4]) {
      for (const b of assembleFacts(input(w, [])).benchBlunders) {
        expect(b.swaps).toHaveLength(b.shouldHaveStarted.length);
        for (const s of b.swaps) if (!s.flex) expect(s.start.pos).toBe(s.sit.pos);
      }
    }
  });

  test('standings change compares with the week before', () => {
    expect(facts.standings).toHaveLength(12);
    expect(facts.standings.map(s => s.rank)).toEqual([...Array(12).keys()].map(i => i + 1));
    expect(facts.standings.reduce((s, r) => s + r.change, 0)).toBe(0);
  });

  test('power movers are real risers and fallers', () => {
    for (const r of facts.powerMovers.risers) expect(r.move).toBeGreaterThan(0);
    for (const f of facts.powerMovers.fallers) expect(f.move).toBeLessThan(0);
  });

  test('only completed transactions from this week, with player names', () => {
    const tx3 = load<Transaction[]>('transactions-3');
    const out = assembleFacts(input(3, tx3)).transactions;
    expect(out).toHaveLength(tx3.filter(t => t.status === 'complete' && t.leg === 3).length);
    for (const t of out) {
      expect(teamNames.has(t.team)).toBe(true);
      expect([...t.added, ...t.dropped].every(n => typeof n === 'string' && n.length > 0)).toBe(true);
    }
  });

  test('transactions are oldest first with a readable time, so loops read in the right order', () => {
    const tx = facts.transactions;
    for (let i = 1; i < tx.length; i++) expect(tx[i - 1]!.created).toBeLessThanOrEqual(tx[i]!.created);
    expect(tx[0]!.when).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Z][a-z]{2} \d{1,2}$/);
  });

  test('flags a player dropped this week or last who scored 15+ as someone else\'s starter', () => {
    const starter = weeks[3]!.find(m => m.points === 167.68)!;
    const i = starter.starters_points.findIndex(p => p >= 15);
    const other = rosters.find(r => r.roster_id !== starter.roster_id)!.roster_id;
    const tx: Transaction[] = [{ type: 'free_agent', status: 'complete', adds: null, drops: { [starter.starters[i]!]: other }, roster_ids: [other], leg: 3 }];
    const flagged = assembleFacts(input(4, tx)).droppedAndScored;
    expect(flagged).toEqual([expect.objectContaining({ player: P[starter.starters[i]!]!.name, points: starter.starters_points[i] })]);
  });

  test('a pickup who started for the team that added them and scored 15+ is flagged', () => {
    const starter = weeks[3]!.find(m => m.starters_points.some(p => p >= 15))!;
    const i = starter.starters_points.findIndex(p => p >= 15);
    const tx: Transaction[] = [{ type: 'waiver', status: 'complete', adds: { [starter.starters[i]!]: starter.roster_id }, drops: null, roster_ids: [starter.roster_id], leg: 4 }];
    const flagged = assembleFacts(input(4, tx)).addedAndScored;
    expect(flagged).toEqual([expect.objectContaining({ player: P[starter.starters[i]!]!.name, points: starter.starters_points[i] })]);
    const other = rosters.find(r => r.roster_id !== starter.roster_id)!.roster_id;
    expect(assembleFacts(input(4, [{ ...tx[0]!, adds: { [starter.starters[i]!]: other } }])).addedAndScored).toEqual([]);
  });

  test('injury report lists only this week\'s starters with a status', () => {
    const started = new Set(weeks[3]!.flatMap(m => m.starters));
    const byName = new Map(Object.entries(P).map(([id, p]) => [p.name, id]));
    for (const inj of facts.injuries) {
      expect(inj.status).toBeTruthy();
      expect(started.has(byName.get(inj.player)!)).toBe(true);
    }
  });

  test('injuries carry the body part when the player list has one', () => {
    const hurt = weeks[3]!.flatMap(m => m.starters).find(id => P[id]?.injury)!;
    const f = assembleFacts({ ...input(4), players: { ...P, [hurt]: { ...P[hurt]!, body: 'Ankle' } } });
    expect(f.injuries.find(i => i.player === P[hurt]!.name)!.bodyPart).toBe('Ankle');
    expect(facts.injuries.every(i => i.bodyPart === (P[[...Object.entries(P)].find(([, p]) => p.name === i.player)![0]]!.body ?? null))).toBe(true);
  });

  test('next week has every team exactly once', () => {
    expect(facts.nextWeek).toHaveLength(6);
    const teams = facts.nextWeek.flatMap(g => [g.home.team, g.away.team]);
    expect(new Set(teams).size).toBe(12);
  });

  test('trending players say which team rosters them NOW (current rosters, not last week\'s games), or null if free', () => {
    const owner = new Map(rosters.flatMap(r => (r.players ?? []).map(id => [id, r.roster_id] as const)));
    const byName = new Map(Object.entries(P).map(([id, p]) => [p.name, id]));
    for (const t of [...facts.trending.adds, ...facts.trending.drops]) {
      const rid = owner.get(byName.get(t.name)!);
      const team = rid ? users.find(u => u.user_id === rosters.find(r => r.roster_id === rid)!.owner_id)! : null;
      expect(t.rosteredBy).toBe(team ? team.metadata.team_name || team.display_name : null);
    }
    // A player added on waivers after the week's games: free in the week's matchups, owned on the current roster.
    const pickup = rosters[0]!.players!.find(id => !weeks[3]!.some(m => m.players?.includes(id)) && P[id]);
    if (pickup) {
      const f = assembleFacts({ ...input(4), trending: { add: [{ player_id: pickup, count: 1 }], drop: [] } });
      expect(f.trending.adds[0]!.rosteredBy).not.toBeNull();
    }
  });

  test('trending players resolve to names', () => {
    expect(facts.trending.adds.length).toBeGreaterThan(0);
    for (const t of [...facts.trending.adds, ...facts.trending.drops]) expect(t.name).toBeTruthy();
  });

  test('the bundle is plain JSON and names only real teams', () => {
    expect(JSON.parse(JSON.stringify(facts))).toEqual(facts);
    for (const g of facts.games) for (const side of [g.winner, g.loser]) expect(teamNames.has(side.team)).toBe(true);
  });
});
