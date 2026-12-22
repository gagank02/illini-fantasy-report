// The playoffs while they're on: the bracket so far and which round is next. Used by the home page.
import type { BracketMatch } from './history.ts';
import { playoffRoundName, resolveBracket } from './report-facts.ts';
import { latestFinalWeek, weekMatchups, winnersBracket, type BracketGame, type League, type Matchup } from './sleeper.ts';

export interface PlayoffState {
  /** Rounds in the bracket, the final included. */
  rounds: number;
  /** Bracket with every slot and result that the final weeks decide filled in. */
  bracket: BracketMatch[];
  /** Final playoff weeks only, first round first, so a round being played shows no scores. */
  weeks: Matchup[][];
  /** The round still to play, or null once the final is over. */
  next: { round: number; name: string; week: number } | null;
  /** The last round that is final, or null before the first one is. */
  done: { round: number; name: string } | null;
  /** Champion and runner up rosters once the final is over. */
  champion: { w: number; l: number } | null;
}

/**
 * Where the playoffs stand, given the winners bracket and the final playoff weeks (one week per round).
 * A result comes from Sleeper, or else from the round's scores, since Sleeper fills in the bracket late.
 */
export function playoffState(league: League, winners: BracketGame[], weeks: Matchup[][]): PlayoffState {
  const rounds = Math.max(0, ...winners.map(g => g.r));
  const final = Math.min(weeks.length, rounds);
  const pointsIn = (r: number, rosterId: number) => (r <= final ? weeks[r - 1]?.find(m => m.roster_id === rosterId)?.points : undefined);
  const bracket = resolveBracket(winners, 'playoff', pointsIn).map(g => ({ ...g, p: g.p ?? undefined }));
  const title = bracket.find(g => g.p === 1);
  const over = final >= rounds && title?.w != null && title.l != null;
  return {
    rounds,
    bracket,
    weeks: weeks.slice(0, final),
    next: over || final >= rounds ? null : { round: final + 1, name: playoffRoundName(final + 1, rounds), week: league.settings.playoff_week_start + final },
    done: final > 0 ? { round: final, name: playoffRoundName(final, rounds) } : null,
    champion: over ? { w: title!.w!, l: title!.l! } : null,
  };
}

/** Null until the regular season is final. Then one Sleeper call for the bracket and one per final playoff week. */
export async function loadPlayoffs(league: League): Promise<PlayoffState | null> {
  const start = league.settings.playoff_week_start;
  const last = latestFinalWeek(league);
  if (last < start - 1) return null;
  const winners = await winnersBracket(league.league_id);
  if (!winners?.length) return null;
  const rounds = Math.max(...winners.map(g => g.r));
  const n = Math.min(last - start + 1, rounds);
  const weeks = await Promise.all(Array.from({ length: n }, (_, i) => weekMatchups(start + i, league.league_id)));
  return playoffState(league, winners, weeks);
}
