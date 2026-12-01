import { describe as group, expect, test } from 'vitest';
import { allKeys, byeCount, describe, fixturesFrom, outlook, pctLabel, rng, type Fixture } from '../src/lib/clinch';
import type { StandingsRow } from '../src/lib/stats';

const row = (rosterId: number, w: number, l: number, pf: number, rank: number): StandingsRow => ({
  rank, rosterId, team: `Team ${rosterId}`, manager: `m${rosterId}`, w, l, t: 0, pf, pa: 0, pfRank: rank, paRank: rank, record: '', streak: '',
});

// Four teams, two games left, top 2 make it (no byes in a 2-team bracket).
// 1 is 5-1 and 2 is 4-2: 3 and 4 (2-4) can reach 4-4 at best.
const rows = [row(1, 5, 1, 700, 1), row(2, 4, 2, 650, 2), row(3, 2, 4, 640, 3), row(4, 2, 4, 600, 4)];
const fixtures: Fixture[] = [
  { week: 7, a: 1, b: 2 }, { week: 7, a: 3, b: 4 },
  { week: 8, a: 1, b: 3 }, { week: 8, a: 2, b: 4 },
];
const weekly = new Map([1, 2, 3, 4].map(id => [id, [110, 120, 130, 100, 115, 125]]));

group('helpers', () => {
  test('byes fill the bracket to a power of two', () => {
    expect(byeCount(6)).toBe(2);
    expect(byeCount(4)).toBe(0);
    expect(byeCount(5)).toBe(3);
    expect(byeCount(8)).toBe(0);
  });
  test('result keys run best to worst', () => {
    expect(allKeys(2)).toEqual(['WW', 'WL', 'LW', 'LL']);
    expect(allKeys(1)).toEqual(['W', 'L']);
  });
  test('fixtures pair teams by matchup id and skip byes', () => {
    const f = fixturesFrom(13, [
      { roster_id: 1, matchup_id: 2 }, { roster_id: 2, matchup_id: 1 }, { roster_id: 3, matchup_id: 2 },
      { roster_id: 4, matchup_id: 1 }, { roster_id: 5, matchup_id: null },
    ]);
    expect(f).toEqual([{ week: 13, a: 2, b: 4 }, { week: 13, a: 1, b: 3 }]);
  });
  test('percent labels never round a long shot to 0 or a near lock to 100', () => {
    expect(pctLabel(0.2)).toBe('<1%');
    expect(pctLabel(99.6)).toBe('>99%');
    expect(pctLabel(100)).toBe('100%');
    expect(pctLabel(0)).toBe('0%');
    expect(pctLabel(42.4)).toBe('42%');
  });
  test('the generator is seeded', () => {
    const a = rng(7);
    const b = rng(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});

group('outlook', () => {
  const o = outlook(rows, weekly, fixtures, 2, { sims: 4000 });
  const team = (id: number) => o.teams.find(t => t.rosterId === id)!;

  test('same inputs give the same page', () => {
    expect(outlook(rows, weekly, fixtures, 2, { sims: 4000 })).toEqual(o);
  });

  test('exact locks', () => {
    // Team 1 at 5-1 with two left: at worst 5-3, and only 2 (6-2 max) can pass it. 3 and 4 top out at 4-4.
    expect(team(1).lock.po).toBe('in');
    // Team 2 beats 1 in week 7: 5-2 at worst 5-3, above 3 and 4.
    expect(team(2).cells.find(c => c.key === 'WL')!.lock.po).toBe('in');
    // 3 and 4 can't reach 5 wins, and 2 is already at 4 with a points lead... but points can change, so it's not a lock.
    expect(team(3).cells.find(c => c.key === 'LL')!.lock.po).toBe('out');
    expect(team(3).cells.find(c => c.key === 'WW')!.lock.po).toBe('');
  });

  test('odds stay between locks', () => {
    for (const t of o.teams) {
      for (const c of t.cells) {
        if (c.lock.po === 'in') expect(c.odds.po).toBe(100);
        if (c.lock.po === 'out') expect(c.odds.po).toBe(0);
      }
    }
    const sum = o.teams.reduce((s, t) => s + t.odds.po, 0);
    expect(sum).toBeCloseTo(200, 0);
  });

  test('each team gets its remaining opponents in week order', () => {
    expect(team(3).opponents).toEqual([{ week: 7, rosterId: 4 }, { week: 8, rosterId: 1 }]);
  });

  test('rooting interests skip the team\'s own games', () => {
    for (const t of o.teams) for (const r of t.rooting) expect([r.want, r.over]).not.toContain(t.rosterId);
  });

  test('plain-language lines', () => {
    expect(describe(team(1), 'po')).toMatchObject({ status: 'clinched', label: 'Clinched playoffs' });
    const two = describe(team(2), 'po');
    expect(two.status).toBe('control');
    expect(two.lines[0]).toBe('Win both: clinches a playoff spot.');
    expect(describe(team(4), 'last').label).toMatch(/to finish last$/);
  });

  test('no games left means nothing to simulate', () => {
    const done = outlook(rows, weekly, [], 2, { sims: 10 });
    expect(done.teams.every(t => t.opponents.length === 0)).toBe(true);
    expect(done.teams[0]!.odds.po).toBe(100);
  });
});

group('long shots', () => {
  test('a team the simulation never put in is still alive until the exact check says otherwise', () => {
    const o = outlook(rows, weekly, fixtures, 2, { sims: 4000 });
    const t = structuredClone(o.teams.find(x => x.rosterId === 3)!);
    for (const c of t.cells) c.odds.po = 0;
    t.odds.po = 0;
    const d = describe(t, 'po');
    expect(d.status).not.toBe('out');
    expect(d.label).toBe('Alive on paper');
    expect(d.lines.join(' ')).toContain('<1%');
    t.lock.po = 'out';
    expect(describe(t, 'po').status).toBe('out');
  });
});

group('early season', () => {
  test('no per-result cells when too many games are left', () => {
    const many: Fixture[] = [7, 8, 9, 10].flatMap(week => [{ week, a: 1, b: 2 }, { week, a: 3, b: 4 }]);
    const o = outlook(rows, weekly, many, 2, { sims: 200 });
    expect(o.teams.every(t => t.cells.length === 0 && t.opponents.length === 4)).toBe(true);
  });
});
