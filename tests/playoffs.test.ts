import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { playoffState } from '../src/lib/playoffs';
import type { BracketGame, League, Matchup } from '../src/lib/sleeper';

// 2025 season: 6 team bracket, quarterfinals week 15, semifinals 16, final 17. Roster 6 won the title over 10.
const h = <T>(name: string): T => JSON.parse(readFileSync(`tests/fixtures/history/2025/${name}.json`, 'utf8'));
const league = h<League>('league');
const playoffWeeks = [15, 16, 17].map(w => h<Matchup[]>(`matchups-${w}`));
// Sleeper's bracket before any game is decided: only the first round and the byes are known.
const blank: BracketGame[] = h<BracketGame[]>('winners_bracket').map(g => ({
  ...g, w: null, l: null,
  t1: g.t1_from ? null : g.t1, t2: g.t2_from ? null : g.t2,
}));

describe('playoffState', () => {
  test('before the first round, the quarterfinals are next and no slot past them is filled', () => {
    const s = playoffState(league, blank, []);
    expect(s.next).toEqual({ round: 1, name: 'Quarterfinals', week: 15 });
    expect(s.done).toBeNull();
    expect(s.champion).toBeNull();
    expect(s.bracket.find(g => g.m === 3)).toMatchObject({ t1: 4, t2: null, w: null });
  });

  test('after the quarterfinals, their winners move on from the scores even when Sleeper has not filled them in', () => {
    const s = playoffState(league, blank, playoffWeeks.slice(0, 1));
    expect(s.next).toEqual({ round: 2, name: 'Semifinals', week: 16 });
    expect(s.done).toEqual({ round: 1, name: 'Quarterfinals' });
    expect(s.bracket.filter(g => g.r === 1).map(g => g.w)).toEqual([6, 10]);
    expect(s.bracket.find(g => g.m === 3)).toMatchObject({ t1: 4, t2: 6, w: null });
    // The semifinals have not been played, so they show no scores.
    expect(s.weeks).toHaveLength(1);
  });

  test('a playoff week loaded beyond the final ones never decides a game', () => {
    const s = playoffState(league, blank, playoffWeeks.slice(0, 1));
    expect(s.bracket.filter(g => g.r === 2).every(g => g.w == null)).toBe(true);
  });

  test('after the final, the champion and runner up are known and nothing is next', () => {
    const s = playoffState(league, blank, playoffWeeks);
    expect(s.next).toBeNull();
    expect(s.done).toEqual({ round: 3, name: 'Championship' });
    expect(s.champion).toEqual({ w: 6, l: 10 });
  });
});
