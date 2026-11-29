/**
 * Saving the store with games as records of their own.
 *
 * What matters: a save writes only the games that changed; the first start
 * moves every game out of the old single state object without losing one, and
 * a tab closed halfway through leaves something the next start can finish;
 * the game order and the stored games are put back in agreement; and an
 * unreadable store is never mistaken for an empty one.
 */
import { LEGACY_KEY, reconcile, splitStorage } from '../src/state/persistence';
import type { StorageFault } from '../src/state/idb';
import type { AnalysedGame } from '../src/types';
import { ANALYSIS_VERSION, analysisVersionOf, outdatedGames } from '../src/engine/analyze';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); } else { fail++; console.log(`  FAIL ${name} ${detail}`); }
};

const NAME = 'chess-coach-v2';
const game = (id: string, analysedAt = 0) => ({ id, analysedAt, moves: [] }) as unknown as AnalysedGame;

interface S { games: Record<string, AnalysedGame>; gameOrder: string[]; settings?: { theme: string } }

function backends(opts: { failGames?: () => boolean; failKv?: () => boolean; failRead?: boolean } = {}) {
  const kv = new Map<string, string>();
  const records = new Map<string, AnalysedGame>();
  const log = { gamePuts: 0, gameWrites: 0, kvWrites: [] as string[] };
  let fault: StorageFault = null;
  const b = {
    kv: {
      get: async (k: string) => { if (opts.failRead) throw new Error('nope'); return kv.get(k) ?? null; },
      set: async (k: string, v: string) => { if (opts.failKv?.()) throw new Error('full'); kv.set(k, v); log.kvWrites.push(k); },
      remove: async (k: string) => { kv.delete(k); },
    },
    games: {
      all: async () => [...records.values()].map((g) => structuredClone(g)),
      write: async (put: AnalysedGame[], remove: string[]) => {
        if (opts.failGames?.()) throw new Error('full');
        log.gameWrites++;
        for (const g of put) { records.set(g.id, structuredClone(g)); log.gamePuts++; }
        for (const id of remove) records.delete(id);
      },
    },
    fault: () => fault,
    raise: (f: Exclude<StorageFault, null>) => { if (fault !== 'read') fault = f; },
  };
  return { b, kv, records, log, fault: () => fault };
}

/* ---- saving writes only what changed ---- */
{
  const h = backends();
  const st = splitStorage<S>(h.b);
  check('empty start reads as nothing', (await st.getItem(NAME)) === null);
  const a = game('a'), b = game('b');
  await st.setItem(NAME, { state: { games: { a, b }, gameOrder: ['b', 'a'], settings: { theme: 'dark' } }, version: 1 });
  check('first save writes both games', h.log.gamePuts === 2 && h.records.size === 2);
  const blob = JSON.parse(h.kv.get(NAME)!);
  check('the state object carries no games', blob.state.games === undefined && blob.state.gameOrder.join() === 'b,a');

  await st.setItem(NAME, { state: { games: { a, b }, gameOrder: ['b', 'a'], settings: { theme: 'light' } }, version: 1 });
  check('a save that changes no game writes no game', h.log.gamePuts === 2 && h.log.gameWrites === 1);

  const b2 = { ...b, hero: 'b' } as AnalysedGame;
  await st.setItem(NAME, { state: { games: { a, b: b2 }, gameOrder: ['b', 'a'] }, version: 1 });
  check('changing one game writes that game only', h.log.gamePuts === 3 && (h.records.get('b') as { hero?: string }).hero === 'b');

  await st.setItem(NAME, { state: { games: { b: b2 }, gameOrder: ['b'] }, version: 1 });
  check('removing a game deletes its record', !h.records.has('a') && h.records.size === 1);

  const back = await splitStorage<S>(h.b).getItem(NAME);
  check('reads back games and state together', !!back && Object.keys(back.state.games).join() === 'b'
    && back.state.gameOrder.join() === 'b');
}

/* ---- moving out of the old single object ---- */
{
  const h = backends();
  const a = game('a', 1), b = game('b', 2);
  h.kv.set(LEGACY_KEY, JSON.stringify({ state: { games: { a, b }, gameOrder: ['b', 'a'], settings: { theme: 'light' } }, version: 1 }));
  const st = splitStorage<S>(h.b);
  const v = await st.getItem(NAME);
  check('migration keeps every game', !!v && Object.keys(v.state.games).sort().join() === 'a,b' && h.records.size === 2);
  check('migration keeps the rest of the state', (v?.state.settings as { theme: string }).theme === 'light' && v!.state.gameOrder.join() === 'b,a');
  check('the old object is removed once both are written', !h.kv.has(LEGACY_KEY) && h.kv.has(NAME));
  check('the new object carries no games', JSON.parse(h.kv.get(NAME)!).state.games === undefined);
  // The games just read are what was written: the next save writes none.
  await st.setItem(NAME, { state: v!.state, version: 1 });
  check('no rewrite of migrated games on the next save', h.log.gamePuts === 2);
}

/* ---- a tab closed halfway through the move ---- */
{
  const h = backends({ failKv: () => true });
  const a = game('a');
  h.kv.set(LEGACY_KEY, JSON.stringify({ state: { games: { a }, gameOrder: ['a'] }, version: 1 }));
  const first = await splitStorage<S>(h.b).getItem(NAME);
  check('a failed move does not lose the old copy', h.kv.has(LEGACY_KEY) && first === null && h.fault() === 'read');
  const h2 = backends();
  for (const [k, v] of h.kv) h2.kv.set(k, v);
  for (const [k, v] of h.records) h2.records.set(k, v);
  const again = await splitStorage<S>(h2.b).getItem(NAME);
  check('the next start finishes the move', !!again && again.state.gameOrder.join() === 'a' && !h2.kv.has(LEGACY_KEY));
}

/* ---- an old tab still saving the old object ---- */
{
  const h = backends();
  const a = game('a', 1);
  const st = splitStorage<S>(h.b);
  await st.setItem(NAME, { state: { games: { a }, gameOrder: ['a'] }, version: 1 });
  const aOld = { ...a, hero: 'stale' } as unknown as AnalysedGame;
  h.kv.set(LEGACY_KEY, JSON.stringify({ state: { games: { a: aOld, z: game('z', 5) }, gameOrder: ['z', 'a'] }, version: 1 }));
  const v = await splitStorage<S>(h.b).getItem(NAME);
  check("picks up a game only the old tab has", !!v && !!v.state.games.z && v.state.gameOrder.join() === 'z,a');
  check('the stored copy wins over the old tab\'s', (v!.state.games.a as { hero?: string }).hero === undefined);
}

/* ---- order and games put back in agreement ---- */
{
  const games = { a: game('a', 1), b: game('b', 3), c: game('c', 2) };
  check('unlisted games go first, newest first', reconcile(['a', 'gone'], games).join() === 'b,c,a');
  const h = backends();
  h.records.set('x', game('x'));
  const v = await splitStorage<S>(h.b).getItem(NAME);
  check('games with no state are still shown', !!v && v.state.gameOrder.join() === 'x');
}

/* ---- failures ---- */
{
  const h = backends({ failRead: true });
  const st = splitStorage<S>(h.b);
  check('an unreadable store reads as nothing, with a fault', (await st.getItem(NAME)) === null && h.fault() === 'read');
  await st.setItem(NAME, { state: { games: { a: game('a') }, gameOrder: ['a'] }, version: 1 });
  check('and nothing is written over it', h.records.size === 0 && h.kv.size === 0);
}
{
  let broken = true;
  const h = backends({ failGames: () => broken });
  const st = splitStorage<S>(h.b);
  const a = game('a');
  await st.setItem(NAME, { state: { games: { a }, gameOrder: ['a'] }, version: 1 });
  check('a failed write raises the fault', h.fault() === 'write' && h.records.size === 0);
  broken = false;
  await st.setItem(NAME, { state: { games: { a }, gameOrder: ['a'] }, version: 1 });
  check('the next save retries the game that failed', h.records.has('a'));
}

/* ---- the analysis version stamped on stored games ---- */
{
  check('games from before the stamp count as version 1', analysisVersionOf({}) === 1);
  check('a game judged by the current rules is not outdated', outdatedGames([{ analysisVersion: ANALYSIS_VERSION }]).length === 0);
  check('an unstamped game is, once the rules have moved on', ANALYSIS_VERSION > 1 && outdatedGames([{}]).length === 1);
  const older = { analysisVersion: ANALYSIS_VERSION - 1 };
  const oldest = { analysisVersion: ANALYSIS_VERSION - 2 };
  const found = outdatedGames([{ analysisVersion: ANALYSIS_VERSION }, older, oldest]);
  check('an older version is found, oldest first', found.length === 2 && found[0] === oldest && found[1] === older);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
