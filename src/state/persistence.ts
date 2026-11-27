/**
 * How the store is saved: the games as records of their own, everything else
 * as one small object.
 *
 * The rest of the app still sees one store with a `games` map in it; only this
 * adapter knows they are kept apart. On every save it compares the games
 * against what it last wrote — by object identity, which the store's immutable
 * updates make exact — and writes only the games that changed. Everything
 * else is written whole, which is fine now that it is a few kilobytes.
 *
 * Kept free of IndexedDB so the logic can be tested with stand-ins.
 */
import type { PersistStorage, StorageValue } from 'zustand/middleware';
import type { AnalysedGame } from '../types';
import type { GameBackend, KvBackend, StorageFault } from './idb';

/** Where the state lived when the games were inside it. Read once, to move them out. */
export const LEGACY_KEY = 'chess-coach-v1';

interface Persisted {
  games: Record<string, AnalysedGame>;
  gameOrder: string[];
}

export interface Backends {
  kv: KvBackend;
  games: GameBackend;
  fault: () => StorageFault;
  raise: (f: Exclude<StorageFault, null>) => void;
}

/**
 * Puts `gameOrder` and the stored games back in agreement.
 *
 * They are saved separately, so a tab closed between the two writes can leave
 * a game with no place in the order — it would be stored and never shown — or
 * a place with no game. Games missing from the order go in by when they were
 * analysed, newest first, ahead of the rest; places with no game are dropped.
 */
export function reconcile(order: string[], games: Record<string, AnalysedGame>): string[] {
  const listed = new Set(order);
  const missing = Object.values(games)
    .filter((g) => !listed.has(g.id))
    .sort((a, b) => b.analysedAt - a.analysedAt)
    .map((g) => g.id);
  return [...missing, ...order.filter((id) => games[id])];
}

export function splitStorage<S extends Persisted>(b: Backends): PersistStorage<S> {
  /** Each game as last written, by id. Compared by reference on every save. */
  let written = new Map<string, AnalysedGame>();

  /*
   * Games still inside the old single state object are moved out of it.
   *
   * That is every game, the first time this version runs. It can also happen
   * later: a tab left open on the old version goes on saving the old object,
   * so whatever that tab analysed is picked up here too. Games already stored
   * win, because they are the newer copy. The old object is removed only after
   * the games and the new state object have both been written, so a tab closed
   * at any point leaves a copy the next start can finish from.
   */
  async function absorbLegacy(
    name: string, value: StorageValue<S> | null, stored: AnalysedGame[],
  ): Promise<StorageValue<S> | null> {
    const raw = await b.kv.get(LEGACY_KEY);
    if (!raw) return value;
    const old = JSON.parse(raw) as StorageValue<S>;
    const have = new Set(stored.map((g) => g.id));
    const fresh = Object.values(old.state.games ?? {}).filter((g) => !have.has(g.id));
    if (fresh.length) await b.games.write(fresh, []);
    stored.push(...fresh);
    if (!value) {
      const { games: _games, ...rest } = old.state;
      value = { state: rest as S, version: old.version };
      await b.kv.set(name, JSON.stringify(value));
    }
    await b.kv.remove(LEGACY_KEY);
    return value;
  }

  return {
    async getItem(name) {
      try {
        const raw = await b.kv.get(name);
        const stored = await b.games.all();
        const value = await absorbLegacy(name, raw ? JSON.parse(raw) : null, stored);
        if (!value && !stored.length) return null;

        written = new Map(stored.map((g) => [g.id, g]));
        const games = Object.fromEntries(written);
        // No state but some games still means keep the games, not show an empty app.
        const state = (value?.state ?? {}) as Partial<S>;
        return {
          version: value?.version ?? 1,
          state: { ...state, games, gameOrder: reconcile(state.gameOrder ?? [], games) } as S,
        };
      } catch {
        /*
         * Null, because the caller's contract has no third answer — but the
         * fault is recorded, and every write below is refused from here on.
         * Returning null quietly was how an unreadable database turned into an
         * empty one on the next keystroke.
         */
        b.raise('read');
        return null;
      }
    },

    async setItem(name, value) {
      if (b.fault() === 'read') return;
      const { games, ...rest } = value.state;

      const put: AnalysedGame[] = [];
      for (const g of Object.values(games)) if (written.get(g.id) !== g) put.push(g);
      const remove = [...written.keys()].filter((id) => !games[id]);
      /*
       * Recorded before the write finishes, so a save that starts while this
       * one is in flight does not write the same games again. If the write
       * fails, the record is put back so the next save tries again.
       */
      const before = written;
      written = new Map(Object.values(games).map((g) => [g.id, g]));

      try {
        if (put.length || remove.length) await b.games.write(put, remove);
        await b.kv.set(name, JSON.stringify({ ...value, state: rest }));
      } catch {
        /* Storage may be unavailable in private browsing; the app still works,
         * but it must stop claiming the session is being saved. */
        for (const g of put) {
          const prev = before.get(g.id);
          if (prev) written.set(g.id, prev); else written.delete(g.id);
        }
        for (const id of remove) written.set(id, before.get(id)!);
        b.raise('write');
      }
    },

    async removeItem(name) {
      if (b.fault() === 'read') return;
      try {
        await b.kv.remove(name);
      } catch {
        b.raise('write');
      }
    },
  };
}
