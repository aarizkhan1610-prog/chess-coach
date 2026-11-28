import { useEffect, useState, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AnalysedGame, AnalysisDepthPreset, MotifTag, Puzzle, PuzzleProgress } from '../types';
import { gameStore, getStorageFault, kvStore, raiseStorageFault, subscribeStorageFault, type StorageFault } from './idb';
import { splitStorage } from './persistence';
import { newProgress, review, updateSolverRating } from '../coach/srs';
import { logged, type TrainingKind, type TrainingRecord } from '../coach/progress';

export type PuzzleOutcome = 'first-try' | 'hinted' | 'failed';

export interface SessionRecord {
  mode: string;
  at: number;
  solved: number;
  attempted: number;
  best: number;
}

export interface Settings {
  playerName: string;
  /**
   * The player's own estimate of their rating.
   *
   * Before there are any games this is the only thing the app knows about who
   * it is talking to, so it decides what gets recommended and stands in for a
   * missing rating header when a game is compared against the benchmark. Games
   * take over the moment there are any: they are about this player rather than
   * about players like them.
   */
  rating: number | null;
  /** Set when the question has been answered — including by declining it. */
  ratingAsked: boolean;
  depth: AnalysisDepthPreset;
  theme: 'dark' | 'light';
  /** Board colours. Green is the classic tournament board. */
  board: 'green' | 'brown' | 'blue';
  /** Orient the board to the side you played. */
  autoOrient: boolean;
  /** Include puzzles built from the opponent's blunders. */
  includePunishPuzzles: boolean;
  /** Hide the left navigation to give the board more room. */
  sidebarCollapsed: boolean;
}

interface AppState {
  settings: Settings;
  games: Record<string, AnalysedGame>;
  /** Newest first. */
  gameOrder: string[];
  progress: Record<string, PuzzleProgress>;
  solverRating: number;
  /** motif tag -> highest step index reached */
  lessonStep: Record<string, number>;
  /** motif tag -> completed */
  lessonDone: Record<string, boolean>;
  /** opening id -> furthest lesson step */
  openingStep: Record<string, number>;
  openingQuizBest: Record<string, number>;
  /**
   * Which general rules the coach has already explained, by reason code.
   *
   * The per-move observation is always worth reading; the rule behind it is
   * the same every time. Hearing "the opening is a race to develop" four moves
   * running is how a tutorial starts being ignored.
   */
  taught: Record<string, boolean>;
  /** Beginner drills finished, by drill id. */
  basicsDone: Record<string, boolean>;
  /** Coach positions worked through, keyed `${gameId}:${ply}`. */
  coachSpotsDone: Record<string, boolean>;
  /**
   * When each habit was deliberately trained, by motif tag.
   *
   * Only deliberate training: the coach's positions for a habit, its lesson,
   * and puzzles in a drill aimed at it. A daily puzzle that happens to be
   * tagged with a motif does not start the clock on it, because what this
   * measures is the games played since somebody set out to fix something.
   */
  training: Record<string, TrainingRecord>;
  sessions: SessionRecord[];
  totals: { attempted: number; solved: number; bestStreak: number };

  setSettings: (patch: Partial<Settings>) => void;
  addGames: (games: AnalysedGame[]) => void;
  removeGame: (id: string) => void;
  clearGames: () => void;
  setHero: (id: string, hero: 'w' | 'b') => void;
  recordPuzzle: (puzzle: Puzzle, outcome: PuzzleOutcome) => void;
  setLessonStep: (tag: MotifTag, step: number) => void;
  markLessonDone: (tag: MotifTag, done: boolean) => void;
  setOpeningStep: (id: string, step: number) => void;
  setOpeningQuizBest: (id: string, score: number) => void;
  markTaught: (code: string) => void;
  markBasicDone: (id: string) => void;
  markSpotDone: (key: string, tag?: MotifTag) => void;
  logTraining: (tags: MotifTag[], kind: TrainingKind) => void;
  addSession: (s: SessionRecord) => void;
}

const DEFAULT_SETTINGS: Settings = {
  playerName: '',
  rating: null,
  ratingAsked: false,
  depth: 'balanced',
  theme: 'dark',
  board: 'green',
  autoOrient: true,
  includePunishPuzzles: true,
  sidebarCollapsed: false,
};

export const useStore = create<AppState>()(
  persist(
    (set, get) => ({
      settings: DEFAULT_SETTINGS,
      games: {},
      gameOrder: [],
      progress: {},
      solverRating: 1200,
      lessonStep: {},
      lessonDone: {},
      openingStep: {},
      openingQuizBest: {},
      taught: {},
      basicsDone: {},
      coachSpotsDone: {},
      training: {},
      sessions: [],
      totals: { attempted: 0, solved: 0, bestStreak: 0 },

      setSettings: (patch) => set((s) => ({ settings: { ...s.settings, ...patch } })),

      addGames: (incoming) =>
        set((s) => {
          const games = { ...s.games };
          // Newly analysed games replace any earlier analysis of the same game.
          const added: string[] = [];
          for (const g of incoming) {
            if (!games[g.id]) added.push(g.id);
            games[g.id] = g;
          }
          return { games, gameOrder: [...added.reverse(), ...s.gameOrder] };
        }),

      removeGame: (id) =>
        set((s) => {
          const games = { ...s.games };
          delete games[id];
          return { games, gameOrder: s.gameOrder.filter((g) => g !== id) };
        }),

      clearGames: () => set({ games: {}, gameOrder: [] }),

      setHero: (id, hero) =>
        set((s) => (s.games[id] ? { games: { ...s.games, [id]: { ...s.games[id], hero } } } : {})),

      recordPuzzle: (puzzle, outcome) =>
        set((s) => {
          const prev = s.progress[puzzle.id] ?? newProgress(puzzle.id);
          const solved = outcome === 'first-try';
          return {
            progress: { ...s.progress, [puzzle.id]: review(prev, outcome) },
            solverRating: updateSolverRating(s.solverRating, puzzle.rating, solved),
            totals: {
              ...s.totals,
              attempted: s.totals.attempted + 1,
              solved: s.totals.solved + (solved ? 1 : 0),
            },
          };
        }),

      setLessonStep: (tag, step) =>
        set((s) => ({ lessonStep: { ...s.lessonStep, [tag]: Math.max(step, s.lessonStep[tag] ?? 0) } })),

      markLessonDone: (tag, done) =>
        set((s) => ({
          lessonDone: { ...s.lessonDone, [tag]: done },
          training: done ? { ...s.training, [tag]: logged(s.training[tag], 'lesson', Date.now()) } : s.training,
        })),

      setOpeningStep: (id, step) =>
        set((s) => ({ openingStep: { ...s.openingStep, [id]: Math.max(step, s.openingStep[id] ?? 0) } })),

      setOpeningQuizBest: (id, score) =>
        set((s) => ({ openingQuizBest: { ...s.openingQuizBest, [id]: Math.max(score, s.openingQuizBest[id] ?? 0) } })),

      markSpotDone: (key, tag) =>
        set((s) => (s.coachSpotsDone[key] ? {} : {
          coachSpotsDone: { ...s.coachSpotsDone, [key]: true },
          training: tag ? { ...s.training, [tag]: logged(s.training[tag], 'position', Date.now()) } : s.training,
        })),

      logTraining: (tags, kind) =>
        set((s) => {
          const now = Date.now();
          const training = { ...s.training };
          for (const tag of tags) training[tag] = logged(training[tag], kind, now);
          return { training };
        }),

      markBasicDone: (id) =>
        set((s) => (s.basicsDone[id] ? {} : { basicsDone: { ...s.basicsDone, [id]: true } })),

      markTaught: (code) =>
        set((s) => (s.taught[code] ? {} : { taught: { ...s.taught, [code]: true } })),

      addSession: (record) =>
        set((s) => ({
          sessions: [record, ...s.sessions].slice(0, 60),
          totals: { ...s.totals, bestStreak: Math.max(s.totals.bestStreak, record.best) },
        })),
    }),
    {
      /*
       * v2 since games moved to records of their own (see persistence.ts). A
       * new name rather than the old one reused, so a tab still running the
       * old code never reads a state object with the games missing from it.
       */
      name: 'chess-coach-v2',
      storage: splitStorage<AppState>({
        kv: kvStore,
        games: gameStore,
        fault: getStorageFault,
        raise: raiseStorageFault,
      }),
      version: 1,
    },
  ),
);

/*
 * The one games list for the current store. Built once per change to the
 * games or their order, and shared by every component that asks — which is
 * what lets the work derived from it (see coach/derived.ts) be done once and
 * shared too, rather than once per page.
 */
let lastGames: AppState['games'] | null = null;
let lastOrder: string[] | null = null;
let lastList: AnalysedGame[] = [];

/** Games, newest first, as one array per store state. Safe to cache on. */
export function gamesOf(state: Pick<AppState, 'games' | 'gameOrder'>): AnalysedGame[] {
  if (state.games !== lastGames || state.gameOrder !== lastOrder) {
    lastGames = state.games;
    lastOrder = state.gameOrder;
    lastList = state.gameOrder.map((id) => state.games[id]).filter(Boolean);
  }
  return lastList;
}

/**
 * Games, newest first.
 *
 * The same array everywhere until the games change. It feeds `buildProfile`,
 * which feeds the puzzle pool and the session queue: a fresh array each render
 * rebuilt that whole chain underneath the solver, and a fresh array per
 * component meant every page built its own profile.
 */
export function useGames(): AnalysedGame[] {
  const games = useStore((s) => s.games);
  const order = useStore((s) => s.gameOrder);
  return gamesOf({ games, gameOrder: order });
}

/**
 * Whether saving is working, for the banner that says so.
 *
 * Read through `useSyncExternalStore` rather than state in a provider: the
 * fault is raised from inside the storage adapter, which runs underneath the
 * store it is persisting and cannot reach into React to set anything.
 */
export function useStorageFault(): StorageFault {
  return useSyncExternalStore(subscribeStorageFault, getStorageFault, () => null);
}

/**
 * True once the persisted state has been read back from IndexedDB.
 *
 * `persist.hasHydrated()` is a plain function rather than reactive state, so it
 * has to be paired with the onFinishHydration subscription to re-render.
 */
export function useHydrated(): boolean {
  const [ready, setReady] = useState(() => useStore.persist.hasHydrated());
  useEffect(() => {
    if (ready) return;
    const unsub = useStore.persist.onFinishHydration(() => setReady(true));
    // Hydration can finish between the initial render and this effect.
    if (useStore.persist.hasHydrated()) setReady(true);
    return unsub;
  }, [ready]);
  return ready;
}
