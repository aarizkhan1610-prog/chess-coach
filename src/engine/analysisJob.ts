import { useSyncExternalStore } from 'react';
import type { AnalysedGame, Color, PositionAnalysis } from '../types';
import type { ParsedGame } from '../chess/pgn';
import { useStore } from '../state/store';
import { findOpening } from '../openings';

/*
 * Analysing a batch of games, as something the app does rather than something
 * a page does.
 *
 * The run used to live in the Import page's state. Leave that page halfway
 * through and the loop carried on — games kept arriving in the store — but
 * nothing on screen said so, nothing could stop it, and coming back showed a
 * fresh wizard that would happily start a second run on the same engine. The
 * screen wake lock and the "leave this page?" warning were the page's too, so
 * they were dropped the moment it unmounted, which on a phone meant the screen
 * locked and the run was suspended.
 *
 * Now there is one job for the whole app. Any page can read its progress and
 * stop it; only one runs at a time; and the run, not a page, holds the screen
 * awake and asks before the tab is closed.
 */

export interface Failure {
  label: string;
  message: string;
}

export interface JobState {
  /** Counts up with every run, so a page can tell one run's results from the next. */
  runId: number;
  running: boolean;
  /** A run has ended and its results have not yet been shown on the Import page. */
  unseen: boolean;
  gameIndex: number;
  gameCount: number;
  gameLabel: string;
  positionsDone: number;
  positionsTotal: number;
  finished: AnalysedGame[];
  failures: Failure[];
}

export interface AnalysisRequest {
  parsed: ParsedGame;
  hero: Color;
}

export const IDLE: JobState = {
  runId: 0,
  running: false,
  unseen: false,
  gameIndex: 0,
  gameCount: 0,
  gameLabel: '',
  positionsDone: 0,
  positionsTotal: 0,
  finished: [],
  failures: [],
};

/** What a run needs from the outside world — the engine and the store — so tests can stand in for both. */
export interface JobDeps {
  analyse: (
    req: AnalysisRequest,
    depth: number,
    opts: {
      cache: Map<string, PositionAnalysis>;
      signal: { cancelled: boolean };
      onProgress: (positionsDone: number) => void;
    },
  ) => Promise<AnalysedGame>;
  /** Thrown by `analyse` when the signal is cancelled mid-game. */
  isCancelled: (err: unknown) => boolean;
  /** Called the moment each game is finished, before the next one starts. */
  save: (game: AnalysedGame) => void;
  /** Interrupts the search in flight, so Stop takes effect within a position. */
  interrupt: () => void;
  /** Told when a run starts and ends; the app holds the screen awake in between. */
  onRunning?: (running: boolean) => void;
}

export interface AnalysisJob {
  getState: () => JobState;
  subscribe: (listener: () => void) => () => void;
  /** Starts a run. Refuses, returning null, while another is going. */
  start: (jobs: AnalysisRequest[], depth: number) => Promise<AnalysedGame[]> | null;
  cancel: () => void;
  /** Back to idle. Ignored while running: stop first. */
  reset: () => void;
  /** The results have been shown, so the app stops pointing at them. */
  markSeen: () => void;
}

export function createAnalysisJob(deps: JobDeps): AnalysisJob {
  let state: JobState = IDLE;
  let signal = { cancelled: false };
  let runs = 0;
  const listeners = new Set<() => void>();

  const set = (patch: Partial<JobState>) => {
    state = { ...state, ...patch };
    for (const l of [...listeners]) l();
  };

  async function runAll(jobs: AnalysisRequest[], depth: number): Promise<AnalysedGame[]> {
    const mine = signal;
    /*
     * One cache for the whole batch: games from the same opening share their
     * early positions, and re-analysing those is pure waste.
     */
    const cache = new Map<string, PositionAnalysis>();
    const finished: AnalysedGame[] = [];
    const failures: Failure[] = [];
    let positionsBefore = 0;

    for (let i = 0; i < jobs.length; i++) {
      if (mine.cancelled) break;
      const { parsed } = jobs[i];
      const label = `${parsed.meta.white} vs ${parsed.meta.black}`;
      set({ gameIndex: i, gameLabel: label, positionsDone: positionsBefore });
      try {
        const game = await deps.analyse(jobs[i], depth, {
          cache,
          signal: mine,
          onProgress: (done) => set({ positionsDone: positionsBefore + done }),
        });
        /*
         * Saved as each one lands rather than in one piece at the end. Analysis
         * is around fifteen seconds a game; twenty games is five minutes in
         * which a closed tab used to throw everything away.
         */
        deps.save(game);
        finished.push(game);
        set({ finished: [...finished] });
      } catch (err) {
        if (deps.isCancelled(err)) break;
        failures.push({ label, message: err instanceof Error ? err.message : String(err) });
        set({ failures: [...failures] });
      }
      positionsBefore += parsed.moves.length + 1;
    }
    return finished;
  }

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    start(jobs, depth) {
      if (state.running) return null;
      signal = { cancelled: false };
      set({
        ...IDLE,
        runId: ++runs,
        running: true,
        gameCount: jobs.length,
        positionsTotal: jobs.reduce((n, j) => n + j.parsed.moves.length + 1, 0),
      });
      deps.onRunning?.(true);
      return runAll(jobs, depth).finally(() => {
        set({ running: false, unseen: true, positionsDone: state.positionsTotal });
        deps.onRunning?.(false);
      });
    },

    cancel() {
      if (!state.running) return;
      signal.cancelled = true;
      deps.interrupt();
    },

    reset() {
      if (!state.running) set(IDLE);
    },

    markSeen() {
      if (state.unseen) set({ unseen: false });
    },
  };
}

/* ------------------------------------------------------------------ *
 * The app's one job
 * ------------------------------------------------------------------ */

/*
 * Keep the screen on, and ask before the tab closes, for as long as a run
 * lasts — whichever page is showing.
 *
 * A phone that locks its screen suspends the page, and the engine with it. The
 * browser drops a wake lock whenever the page is hidden, so it is taken again
 * on return. Where the API is missing or refused, nothing else changes.
 * Finished games are already saved, so what a tab close costs is the game in
 * flight and the ones not started — still worth a word.
 */
function holdWhileRunning(): (running: boolean) => void {
  let release: (() => void) | null = null;
  return (running) => {
    release?.();
    release = null;
    if (!running || typeof window === 'undefined') return;

    let lock: WakeLockSentinel | null = null;
    let done = false;
    const acquire = async () => {
      if (!('wakeLock' in navigator)) return;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (done) void next.release().catch(() => {});
        else lock = next;
      } catch { /* refused: carry on */ }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') void acquire(); };
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();

    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('beforeunload', warn);
    release = () => {
      done = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('beforeunload', warn);
      void lock?.release().catch(() => {});
    };
  };
}

let shared: AnalysisJob | null = null;

/**
 * The job, built on first use. The engine code loads when the first game is
 * analysed, not with the app shell.
 */
export function analysisJob(): AnalysisJob {
  if (shared) return shared;
  const engineParts = () => Promise.all([import('./uci'), import('./analyze')]);
  let interruptNow: () => void = () => {};
  shared = createAnalysisJob({
    async analyse(req, depth, opts) {
      const [{ getEngine }, { analyseGame }] = await engineParts();
      const engine = getEngine();
      interruptNow = () => engine.stop();
      return analyseGame(engine, req.parsed, req.hero, { depth, multipv: 3, book: findOpening, ...opts });
    },
    // By name, so this file need not load analyze.ts to check the class.
    isCancelled: (err) => err instanceof Error && err.name === 'AnalysisCancelled',
    save: (game) => useStore.getState().addGames([game]),
    interrupt: () => interruptNow(),
    onRunning: holdWhileRunning(),
  });
  return shared;
}

/** The job's state, live. */
export function useAnalysisJob(): JobState {
  const job = analysisJob();
  return useSyncExternalStore(job.subscribe, job.getState, job.getState);
}
