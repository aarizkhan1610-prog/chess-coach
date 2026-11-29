import type { AnalysedGame } from '../types';

/**
 * The version of the judgement rules, stamped on every game they produce.
 *
 * Bump it when a change would judge the same engine findings differently: a
 * verdict threshold, a new verdict, causes detected differently. Games judged
 * by an older version are judged again automatically, in the background, the
 * first time the new version opens (engine/upgrade.ts) — no engine needed,
 * because the engine's findings are kept on every move. Changes to what is
 * worked out from stored games at read time (the profile, the report) need no
 * bump. A change to the engine stage itself, such as its depth, cannot be
 * applied this way; those games would need analysing again.
 *
 *   1  the first stamped version
 *   2  "brilliant" can be awarded: a sound sacrifice (isSacrifice in motifs.ts).
 *      Causes are looked for further down the engine's lines (allowed-tactic,
 *      and missed-material beyond the first move); errors nothing explains
 *      get no cause instead of "passive play".
 */
export const ANALYSIS_VERSION = 2;

/** The version that produced a game. Games from before the stamp are version 1. */
export function analysisVersionOf(game: Pick<AnalysedGame, 'analysisVersion'>): number {
  return game.analysisVersion ?? 1;
}

/** Games a newer analysis would store differently, oldest version first. */
export function outdatedGames<G extends Pick<AnalysedGame, 'analysisVersion'>>(games: G[]): G[] {
  return games
    .filter((g) => analysisVersionOf(g) < ANALYSIS_VERSION)
    .sort((a, b) => analysisVersionOf(a) - analysisVersionOf(b));
}
