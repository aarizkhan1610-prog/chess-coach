import { Chess } from 'chess.js';
import type {
  AnalysedGame, AnalysedMove, Color, Evaluation, MoveVerdict, Phase, PositionAnalysis,
} from '../types';
import {
  BRILLIANT_MAX_LOSS, TERMINAL, accuracyFromWinLoss, classifyMove, gameAccuracy, winLossFor, winPctFor,
} from '../chess/evaluation';
import { detectMotifs, isSacrifice, phaseOf } from '../chess/motifs';
import { moveTimes, pvToSan, toParsedGame, type ParsedGame } from '../chess/pgn';

/** Anything that can evaluate a position — the worker engine, or a test double. */
export interface Analyser {
  analyse(fen: string, opts: { depth?: number; multipv?: number }): Promise<PositionAnalysis>;
}

export interface BookLookup {
  (sans: string[]): { id: string; name: string; bookPlies: number } | null;
}

export interface AnalyseOptions {
  depth: number;
  multipv?: number;
  onProgress?: (done: number, total: number) => void;
  /** Flip to true to abort mid-game; the promise rejects with AnalysisCancelled. */
  signal?: { cancelled: boolean };
  book?: BookLookup;
  /** Reuse evaluations across games in a batch. */
  cache?: Map<string, PositionAnalysis>;
}

// The rules version lives in its own small module so the app shell can check
// stored games against it without loading the whole analysis.
export { ANALYSIS_VERSION, analysisVersionOf, outdatedGames } from './version';
import { ANALYSIS_VERSION } from './version';

export class AnalysisCancelled extends Error {
  constructor() {
    super('Analysis cancelled');
    this.name = 'AnalysisCancelled';
  }
}

/** Evaluation of a position where the game has already ended. */
function terminalEval(chess: Chess): Evaluation | null {
  if (!chess.isGameOver()) return null;
  if (chess.isCheckmate()) return chess.turn() === 'w' ? TERMINAL.whiteMated : TERMINAL.blackMated;
  return TERMINAL.draw;
}

const EMPTY_ANALYSIS = (fen: string, evaluation: Evaluation): PositionAnalysis => ({
  fen,
  depth: 0,
  lines: [{ multipv: 1, depth: 0, evaluation, pv: [] }],
  stableFromDepth: 0,
});

/**
 * What the engine established about one move, before any judgement.
 *
 * Analysis is two stages. The engine stage is slow and fixed: it is what the
 * search found at that depth. Everything after it — the verdict, the causes,
 * the accuracy — is judgement, worked out from these facts by rules that keep
 * improving. Every one of these facts is kept on the stored move, so when the
 * rules change, stored games are judged again from them (`rejudgeGame`) in
 * milliseconds, with no engine and no waiting.
 */
interface MoveFacts {
  ply: number;
  san: string;
  uci: string;
  color: Color;
  moveNumber: number;
  fenBefore: string;
  fenAfter: string;
  evalBefore: Evaluation;
  evalAfter: Evaluation;
  bestLineUci: string[];
  refutationUci: string[];
  /** The two lines above in notation; worked out once, from the engine's moves. */
  bestLineSan: string[];
  refutationSan: string[];
  secondBestWinLoss: number | null;
  alternativesSan: string[];
  stableFromDepth: number;
  secondsSpent: number | null;
  clockSeconds: number | null;
}

interface GameContext {
  bookPlies: number;
  timeControlBase: number | null;
}

/** The judgement stage for one move. */
function judgeMove(f: MoveFacts, ctx: GameContext): AnalysedMove {
  const winLoss = winLossFor(f.evalBefore, f.evalAfter, f.color);
  const winPctBefore = winPctFor(f.evalBefore, f.color);
  const phase: Phase = phaseOf(f.fenBefore, f.ply);
  const inBook = f.ply < ctx.bookPlies;
  const extreme = winPctBefore < 12 || winPctBefore > 88;

  const verdict: MoveVerdict = classifyMove({
    winLoss,
    winPctBefore,
    playedIsBest: f.bestLineUci[0] === f.uci,
    secondBestWinLoss: f.secondBestWinLoss,
    legalMoveCount: new Chess(f.fenBefore).moves().length,
    // Only asked where it could matter: a sacrifice that lost the game is not brilliant.
    isSacrifice: !inBook && !extreme && winLoss < BRILLIANT_MAX_LOSS && isSacrifice(f.fenBefore, f.uci),
    inBook,
  });

  const motifs =
    winLoss >= 8 && !inBook
      ? detectMotifs({
          fenBefore: f.fenBefore,
          fenAfter: f.fenAfter,
          playedUci: f.uci,
          mover: f.color,
          bestPv: f.bestLineUci,
          refutationPv: f.refutationUci,
          evalBefore: f.evalBefore,
          evalAfter: f.evalAfter,
          winLoss,
          phase,
          secondsSpent: f.secondsSpent,
          clockRemaining: f.clockSeconds,
          timeControlBase: ctx.timeControlBase,
        })
      : [];

  return {
    ply: f.ply,
    moveNumber: f.moveNumber,
    color: f.color,
    san: f.san,
    uci: f.uci,
    fenBefore: f.fenBefore,
    fenAfter: f.fenAfter,
    evalBefore: f.evalBefore,
    evalAfter: f.evalAfter,
    winLoss: Math.round(winLoss * 10) / 10,
    accuracy: Math.round(accuracyFromWinLoss(winLoss) * 10) / 10,
    verdict,
    bestSan: f.bestLineSan[0] ?? null,
    bestLineSan: f.bestLineSan,
    bestLineUci: f.bestLineUci.slice(0, 10),
    refutationSan: f.refutationSan,
    refutationUci: f.refutationUci.slice(0, 10),
    secondBestWinLoss: f.secondBestWinLoss === null ? null : Math.round(f.secondBestWinLoss * 10) / 10,
    alternativesSan: f.alternativesSan,
    phase,
    motifs,
    secondsSpent: f.secondsSpent,
    stableFromDepth: f.stableFromDepth,
  };
}

/** The per-game numbers worked out from the judged moves. */
function summarise(moves: AnalysedMove[]): Pick<AnalysedGame, 'accuracy' | 'accuracyByPhase' | 'counts'> {
  const byColour = (c: Color) => moves.filter((m) => m.color === c);
  const samples = (list: AnalysedMove[]) =>
    list.map((m) => ({ accuracy: m.accuracy, winPctBefore: winPctFor(m.evalBefore, m.color) }));
  const accuracyOf = (list: AnalysedMove[]) => Math.round(gameAccuracy(samples(list)) * 10) / 10;

  const phases: Phase[] = ['opening', 'middlegame', 'endgame'];
  const accuracyByPhase = Object.fromEntries(
    phases.map((p) => [p, {
      w: accuracyOf(byColour('w').filter((m) => m.phase === p)),
      b: accuracyOf(byColour('b').filter((m) => m.phase === p)),
    }]),
  ) as Record<Phase, { w: number; b: number }>;

  const emptyCounts = (): Record<MoveVerdict, number> => ({
    brilliant: 0, great: 0, best: 0, good: 0, book: 0,
    inaccuracy: 0, mistake: 0, blunder: 0, forced: 0,
  });
  const counts: Record<Color, Record<MoveVerdict, number>> = { w: emptyCounts(), b: emptyCounts() };
  for (const m of moves) counts[m.color][m.verdict]++;

  return { accuracy: { w: accuracyOf(byColour('w')), b: accuracyOf(byColour('b')) }, accuracyByPhase, counts };
}

export async function analyseGame(
  engine: Analyser,
  parsed: ParsedGame,
  hero: Color,
  opts: AnalyseOptions,
): Promise<AnalysedGame> {
  const multipv = opts.multipv ?? 3;
  const cache = opts.cache ?? new Map<string, PositionAnalysis>();

  /* ---- the engine stage ---- */
  // Every position the game passes through: before each move, plus the final one.
  const fens = [...parsed.moves.map((m) => m.fenBefore), parsed.moves[parsed.moves.length - 1].fenAfter];
  const analyses: PositionAnalysis[] = [];

  for (let i = 0; i < fens.length; i++) {
    if (opts.signal?.cancelled) throw new AnalysisCancelled();
    const fen = fens[i];
    const cached = cache.get(`${fen}@${opts.depth}`);
    if (cached) {
      analyses.push(cached);
    } else {
      const board = new Chess(fen);
      const terminal = terminalEval(board);
      const result = terminal
        ? EMPTY_ANALYSIS(fen, terminal)
        : await engine.analyse(fen, { depth: opts.depth, multipv });
      cache.set(`${fen}@${opts.depth}`, result);
      analyses.push(result);
    }
    opts.onProgress?.(i + 1, fens.length);
  }

  const book = opts.book?.(parsed.moves.map((m) => m.san)) ?? null;
  const times = moveTimes(parsed);
  const ctx: GameContext = { bookPlies: book?.bookPlies ?? 0, timeControlBase: parsed.timeControl?.base ?? null };

  /* ---- the facts, then the judgement ---- */
  const moves = parsed.moves.map((m, i) => {
    const before = analyses[i];
    const after = analyses[i + 1];
    const top = before.lines[0];
    const second = before.lines[1];
    return judgeMove({
      ply: i,
      san: m.san,
      uci: m.uci,
      color: m.color,
      moveNumber: m.moveNumber,
      fenBefore: m.fenBefore,
      fenAfter: m.fenAfter,
      evalBefore: top?.evaluation ?? { cp: 0, mate: null },
      evalAfter: after.lines[0]?.evaluation ?? { cp: 0, mate: null },
      bestLineUci: top?.pv ?? [],
      refutationUci: after.lines[0]?.pv ?? [],
      bestLineSan: pvToSan(m.fenBefore, top?.pv ?? [], 8),
      refutationSan: pvToSan(m.fenAfter, after.lines[0]?.pv ?? [], 6),
      // How much worse the engine's second choice would have been.
      secondBestWinLoss: second && top
        ? Math.max(0, winPctFor(top.evaluation, m.color) - winPctFor(second.evaluation, m.color))
        : null,
      // Moves that were roughly as good — accepted as alternate puzzle solutions.
      alternativesSan: before.lines
        .slice(1)
        .filter((l) => top && winPctFor(top.evaluation, m.color) - winPctFor(l.evaluation, m.color) <= 5)
        .map((l) => pvToSan(m.fenBefore, l.pv, 1)[0])
        .filter((s): s is string => Boolean(s)),
      stableFromDepth: before.stableFromDepth,
      secondsSpent: times[i],
      clockSeconds: m.clockSeconds,
    }, ctx);
  });

  return {
    id: parsed.id,
    meta: parsed.meta,
    hero,
    moves,
    openingId: book?.id ?? null,
    openingName: book?.name ?? null,
    bookPlies: ctx.bookPlies,
    ...summarise(moves),
    depth: opts.depth,
    analysedAt: Date.now(),
    analysisVersion: ANALYSIS_VERSION,
    startingFen: parsed.startingFen,
  };
}

/**
 * A stored game judged again by the current rules, with no engine.
 *
 * The engine's findings are kept on every stored move, so a better verdict
 * rule or a new cause detector reaches games analysed months ago the moment it
 * ships. Clock readings are rebuilt from the time spent (see `toParsedGame`),
 * so the time-trouble check still has them. The only inputs not kept exactly
 * are the second-best gap, stored to a tenth, which can move a verdict that
 * sat within a twentieth of a point of a threshold.
 */
export function rejudgeGame(game: AnalysedGame): AnalysedGame {
  const parsed = toParsedGame(game);
  const ctx: GameContext = { bookPlies: game.bookPlies, timeControlBase: parsed.timeControl?.base ?? null };
  const moves = game.moves.map((m, i) => judgeMove({
    ply: m.ply,
    san: m.san,
    uci: m.uci,
    color: m.color,
    moveNumber: m.moveNumber,
    fenBefore: m.fenBefore,
    fenAfter: m.fenAfter,
    evalBefore: m.evalBefore,
    evalAfter: m.evalAfter,
    bestLineUci: m.bestLineUci,
    refutationUci: m.refutationUci,
    bestLineSan: m.bestLineSan,
    refutationSan: m.refutationSan,
    secondBestWinLoss: m.secondBestWinLoss,
    alternativesSan: m.alternativesSan,
    stableFromDepth: m.stableFromDepth,
    secondsSpent: m.secondsSpent,
    clockSeconds: parsed.moves[i].clockSeconds,
  }, ctx));
  return { ...game, moves, ...summarise(moves), analysisVersion: ANALYSIS_VERSION };
}

/** Positions to evaluate for a batch — used to show a realistic progress bar. */
export function totalPositions(games: ParsedGame[]): number {
  return games.reduce((sum, g) => sum + g.moves.length + 1, 0);
}
