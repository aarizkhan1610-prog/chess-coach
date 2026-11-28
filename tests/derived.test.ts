/**
 * Work derived from the games is done once per change and shared.
 *
 * The caches are only worth having if they can never hand back something
 * stale, so most of this checks the answers against a build from scratch:
 * after a game is added, after one is changed (a new object, as the store
 * makes), and after one is removed. Run on real analysed games from the
 * benchmark corpus.
 */
import { readCorpus, STORED_CORPUS } from '../scripts/corpus';
import { buildProfile, profileOf } from '../src/coach/weaknesses';
import { puzzlesFromGame, puzzlesFromGames } from '../src/coach/puzzles';
import { gamesOf } from '../src/state/store';
import type { AnalysedGame, Puzzle } from '../src/types';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name} ${detail}`); } else { fail++; console.log(`  FAIL ${name} ${detail}`); }
};
const ms = (fn: () => unknown) => { const t = performance.now(); fn(); return performance.now() - t; };

const all = readCorpus(STORED_CORPUS).map((e) => e.game);
const base = all.slice(0, 300);

/** What puzzlesFromGames should return, built with no cache at all. */
function fresh(games: AnalysedGame[], opts?: { includePunish?: boolean }): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const g of games) for (const p of puzzlesFromGame(g, opts)) {
    const k = `${p.fen}|${p.solution[0]}`;
    if (!seen.has(k)) { seen.add(k); out.push(`${p.id}:${k}`); }
  }
  return out;
}
const ids = (ps: Puzzle[]) => ps.map((p) => `${p.id}:${p.fen}|${p.solution[0]}`);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/* ---- one games array per store state ---- */
{
  const games = Object.fromEntries(base.slice(0, 3).map((g) => [g.id, g]));
  const order = base.slice(0, 3).map((g) => g.id);
  const a = gamesOf({ games, gameOrder: order });
  check('the same state gives the same array', gamesOf({ games, gameOrder: order }) === a);
  check('a new order gives a new array', gamesOf({ games, gameOrder: [...order].reverse() }) !== a);
}

/* ---- the profile ---- */
{
  const cold = ms(() => profileOf(base));
  const p = profileOf(base);
  const warm = ms(() => profileOf(base));
  check('the profile is built once per list', profileOf(base) === p, `(${cold.toFixed(0)}ms, then ${warm.toFixed(2)}ms)`);
  check('and matches a build from scratch', JSON.stringify(p) === JSON.stringify(buildProfile(base)));
  const more = [all[300], ...base];
  check('a changed list gets its own profile', profileOf(more) !== p && profileOf(more).games === 301);
}

/* ---- the puzzles ---- */
for (const opts of [undefined, { includePunish: true }, { includePunish: false }]) {
  const label = JSON.stringify(opts ?? {});
  const cold = ms(() => puzzlesFromGames(base, opts));
  const first = puzzlesFromGames(base, opts);
  check(`${label}: same list, same array`, puzzlesFromGames(base, opts) === first);
  check(`${label}: matches a build from scratch`, same(ids(first), fresh(base, opts)), `(${first.length} puzzles)`);

  const added = [all[300], ...base];
  const addMs = ms(() => puzzlesFromGames(added, opts));
  check(`${label}: a game added`, same(ids(puzzlesFromGames(added, opts)), fresh(added, opts)),
    `(cold ${cold.toFixed(0)}ms, one game added ${addMs.toFixed(1)}ms)`);

  // The store changes a game by replacing the object; the old one's puzzles must not survive.
  const target = base.findIndex((g) => puzzlesFromGame(g, opts).some((p) => p.origin === 'your-miss'));
  const swapped = base.map((g, i) => (i === target ? { ...g, hero: g.hero === 'w' ? 'b' : 'w' } as AnalysedGame : g));
  check(`${label}: a game changed`, same(ids(puzzlesFromGames(swapped, opts)), fresh(swapped, opts))
    && !same(fresh(swapped, opts), fresh(base, opts)), '(and the change does change the puzzles)');
  const removed = base.slice(1);
  check(`${label}: a game removed`, same(ids(puzzlesFromGames(removed, opts)), fresh(removed, opts)));
}

check('the defaults spelled out share a cache', puzzlesFromGames(base) === puzzlesFromGames(base, { includePunish: true }));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
