/**
 * The two IndexedDB stores the app keeps its data in.
 *
 *   chess-coach        / kv     one record per key: the app state, minus games
 *   chess-coach-games  / games  one record per analysed game, keyed by its id
 *
 * localStorage is not an option: one analysed game runs to around fifty
 * kilobytes of per-move evaluations and lines, so a few dozen would blow its
 * ~5MB quota.
 *
 * Games are records of their own because they are nearly all of the data and
 * almost never change. They used to sit inside the one state object, which was
 * written back whole on every change — at 300 games, 8MB rewritten because a
 * puzzle was solved. Now solving a puzzle writes a few kilobytes, and saving a
 * game writes that game.
 *
 * The games live in a database of their own rather than a second store in the
 * first one. Adding a store means upgrading the database, and an upgrade waits
 * for every other open tab to let go of it; a tab still running the old code
 * never does, and this one would sit on "Loading your data…" until it closed.
 *
 * These functions throw. What a failure means — refuse to write, raise the
 * banner — is decided in persistence.ts, which also tracks the fault below.
 */
import type { AnalysedGame } from '../types';

/* ------------------------------------------------------------------ *
 * Faults
 * ------------------------------------------------------------------ */

/**
 * What has gone wrong with storage, if anything.
 *
 * `null` is the normal case. `'read'` means the saved state could not be read
 * back, which is the dangerous one: an unreadable store is indistinguishable
 * from an empty one, so without this flag the app would come up looking like a
 * fresh install and then write that emptiness over data that was fine.
 * `'write'` means nothing new is being saved.
 *
 * Both used to be swallowed. The app told the player their games were stored
 * on this machine while quietly storing nothing.
 */
export type StorageFault = null | 'read' | 'write';

let fault: StorageFault = null;
const watchers = new Set<() => void>();

export function getStorageFault(): StorageFault {
  return fault;
}

export function subscribeStorageFault(fn: () => void): () => void {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}

export function raiseStorageFault(next: Exclude<StorageFault, null>): void {
  // A read fault outranks a write fault, because it is the one that makes
  // writing unsafe — and once reading has failed, writes are refused anyway.
  if (fault === 'read' || fault === next) return;
  fault = next;
  for (const w of [...watchers]) w();
}

/* ------------------------------------------------------------------ *
 * Opening the databases
 * ------------------------------------------------------------------ */

const KV_DB = 'chess-coach';
const KV_STORE = 'kv';
const GAMES_DB = 'chess-coach-games';
const GAMES_STORE = 'games';

const opened = new Map<string, Promise<IDBDatabase>>();

function openDb(name: string, store: string): Promise<IDBDatabase> {
  const cached = opened.get(name);
  if (cached) return cached;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(store)) req.result.createObjectStore(store);
    };
    req.onsuccess = () => {
      const db = req.result;
      // Never be the tab that holds up a later version's upgrade.
      db.onversionchange = () => { db.close(); opened.delete(name); };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  opened.set(name, opening);
  /*
   * A rejected promise must not be cached. It used to be, so a single failure
   * to open — another tab mid-upgrade, a browser that briefly refuses — made
   * every read and write for the life of the page fail against it.
   */
  opening.catch(() => { if (opened.get(name) === opening) opened.delete(name); });
  return opening;
}

/** Runs `fn` in one transaction and resolves when the transaction commits. */
async function inTx<T>(
  name: string, store: string, mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest | void,
): Promise<T> {
  const db = await openDb(name, store);
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    // Resolve on commit, not on the request: a write is only saved once the
    // transaction has completed.
    t.oncomplete = () => resolve((req ? req.result : undefined) as T);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('transaction aborted'));
  });
}

/* ------------------------------------------------------------------ *
 * The two stores
 * ------------------------------------------------------------------ */

export interface KvBackend {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface GameBackend {
  all(): Promise<AnalysedGame[]>;
  /** Puts and deletes in one transaction: all of it is saved, or none. */
  write(put: AnalysedGame[], remove: string[]): Promise<void>;
}

export const kvStore: KvBackend = {
  async get(key) {
    return (await inTx<string | undefined>(KV_DB, KV_STORE, 'readonly', (s) => s.get(key))) ?? null;
  },
  set: (key, value) => inTx(KV_DB, KV_STORE, 'readwrite', (s) => { s.put(value, key); }),
  remove: (key) => inTx(KV_DB, KV_STORE, 'readwrite', (s) => { s.delete(key); }),
};

export const gameStore: GameBackend = {
  all: () => inTx<AnalysedGame[]>(GAMES_DB, GAMES_STORE, 'readonly', (s) => s.getAll()),
  write: (put, remove) =>
    inTx(GAMES_DB, GAMES_STORE, 'readwrite', (s) => {
      for (const g of put) s.put(g, g.id);
      for (const id of remove) s.delete(id);
    }),
};

export async function estimateUsage(): Promise<{ usage: number; quota: number } | null> {
  if (!navigator.storage?.estimate) return null;
  try {
    const e = await navigator.storage.estimate();
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
  } catch {
    return null;
  }
}
