import { useSyncExternalStore } from 'react';
import { gamesOf, useStore } from '../state/store';
import { outdatedGames } from './version';
import type { AnalysedGame } from '../types';

/*
 * Bringing stored games up to the current analysis rules.
 *
 * When the judgement rules change — a new verdict, a better cause detector —
 * ANALYSIS_VERSION goes up, and every game judged by older rules is judged
 * again from the engine findings it already carries (see `rejudgeGame`). No
 * engine, no re-import: it happens once, in the background, the first time
 * the new version opens.
 *
 * Results are saved in batches. Each save changes the games list, and the
 * profile is rebuilt from the list once per change, so saving three hundred
 * games one at a time would mean three hundred profile builds on the page.
 */

export interface UpgradeState {
  running: boolean;
  done: number;
  total: number;
}

const BATCH = 25;

let state: UpgradeState = { running: false, done: 0, total: 0 };
const listeners = new Set<() => void>();
const set = (next: UpgradeState) => { state = next; for (const l of [...listeners]) l(); };

/**
 * Puts the re-judged games in place of the ones sent — but only where the
 * stored game is still the very object that was sent. A game deleted in the
 * meantime stays deleted, and one analysed again in the meantime keeps its
 * newer analysis.
 */
function commit(pairs: [sent: AnalysedGame, judged: AnalysedGame][]) {
  if (!pairs.length) return;
  useStore.setState((s) => {
    const games = { ...s.games };
    let changed = false;
    for (const [sent, judged] of pairs) {
      if (games[sent.id] === sent) { games[sent.id] = judged; changed = true; }
    }
    return changed ? { games } : {};
  });
}

/** Starts the upgrade if any stored game needs it. Safe to call more than once. */
export function upgradeStoredGames(): void {
  if (state.running || typeof Worker === 'undefined') return;
  const queue = outdatedGames(gamesOf(useStore.getState()));
  if (!queue.length) return;

  const worker = new Worker(new URL('./rejudge.worker.ts', import.meta.url), { type: 'module' });
  let pending: [AnalysedGame, AnalysedGame][] = [];
  let i = 0;
  set({ running: true, done: 0, total: queue.length });

  const finish = () => {
    commit(pending);
    worker.terminate();
    set({ ...state, running: false });
  };
  const next = () => {
    if (i >= queue.length) { finish(); return; }
    worker.postMessage(queue[i]);
  };

  worker.onmessage = (e: MessageEvent<AnalysedGame>) => {
    pending.push([queue[i], e.data]);
    i++;
    set({ ...state, done: i });
    if (pending.length >= BATCH) { commit(pending); pending = []; }
    next();
  };
  /*
   * A game the rules cannot judge is left as it was rather than blocking the
   * rest; it is tried again on the next start.
   */
  worker.onerror = (e) => {
    e.preventDefault();
    i++;
    set({ ...state, done: i });
    next();
  };
  next();
}

export function useUpgrade(): UpgradeState {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    () => state,
    () => state,
  );
}
