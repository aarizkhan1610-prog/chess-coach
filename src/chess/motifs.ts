import { Chess } from 'chess.js';
import type { Color, Evaluation, MotifTag, Phase, PieceType, Square } from '../types';
import { winPctFor } from './evaluation';
import {
  PIECE_VALUE, attacksFrom, developedMinors, findPins, findSkewers, forkTargets,
  hasBackRankRisk, heavyMaterial, kingExposure, kingSquare, loosePieces, other,
  pawnStructure, piecesOf, rankOf, fileOf, seeMove, toSquare, tryLoad, withTurn,
} from './board';

export interface MotifInput {
  fenBefore: string;
  fenAfter: string;
  playedUci: string;
  mover: Color;
  /** Engine's preferred line from fenBefore, in UCI. */
  bestPv: string[];
  /** Engine's preferred line from fenAfter — how the opponent punishes the move. */
  refutationPv: string[];
  evalBefore: Evaluation;
  evalAfter: Evaluation;
  winLoss: number;
  phase: Phase;
  secondsSpent: number | null;
  clockRemaining: number | null;
  timeControlBase: number | null;
}

/** Most specific first: when a move earns many tags we keep the informative ones. */
const CAUSE_PRIORITY: MotifTag[] = [
  'allowed-mate', 'missed-mate', 'back-rank',
  'hanging-piece', 'moved-into-attack', 'missed-material',
  'allowed-fork', 'allowed-pin', 'allowed-skewer', 'discovered-attack', 'trapped-piece',
  'missed-fork', 'missed-pin', 'ignored-threat', 'allowed-tactic', 'unsound-sacrifice',
  'king-safety', 'weak-square', 'bad-trade', 'pawn-structure',
  'premature-queen', 'development', 'lost-the-initiative',
];

const CONTEXT_TAGS: MotifTag[] = ['converting-advantage', 'defending-worse', 'endgame-technique', 'time-trouble'];

function playUci(chess: Chess, uci: string) {
  try {
    return chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4, 5) || undefined });
  } catch {
    return null;
  }
}

function clone(fen: string): Chess {
  return new Chess(fen);
}

function pinKeys(chess: Chess, victim: Color): Set<string> {
  return new Set(findPins(chess, victim).map((p) => `${p.front}>${p.back}`));
}
function skewerKeys(chess: Chess, victim: Color): Set<string> {
  return new Set(findSkewers(chess, victim).map((p) => `${p.front}>${p.back}`));
}

/** Valuable pieces of `victim` that `by` attacks, keyed by attacker square. */
function attackMap(chess: Chess, by: Color, victim: Color): Map<Square, Square[]> {
  const map = new Map<Square, Square[]>();
  for (const p of piecesOf(chess, by)) {
    const hits = attacksFrom(chess, p.square).filter((t) => {
      const occ = chess.get(t as never);
      return occ && occ.color === victim && PIECE_VALUE[occ.type as PieceType] >= 3;
    });
    if (hits.length) map.set(p.square, hits);
  }
  return map;
}

/** A knight the mover's pawns can never challenge, sitting in the mover's half. */
function isOutpost(chess: Chess, sq: Square, owner: Color): boolean {
  const piece = chess.get(sq as never);
  if (!piece || piece.type !== 'n' || piece.color !== owner) return false;
  const victim = other(owner);
  const r = rankOf(sq);
  const inVictimHalf = victim === 'w' ? r <= 4 : r >= 3;
  if (!inVictimHalf) return false;
  // Could any victim pawn ever advance to attack this square?
  const f = fileOf(sq);
  const dir = victim === 'w' ? 1 : -1;
  for (const df of [-1, 1]) {
    for (let step = 1; step <= 6; step++) {
      const t = toSquare(f + df, r - dir * step);
      if (!t) break;
      const occ = chess.get(t as never);
      if (occ && occ.type === 'p' && occ.color === victim) return false;
      if (occ) break;
    }
  }
  return true;
}

/** Is a piece of `owner` on `sq` unable to reach any square where it is not lost? */
function isTrapped(chess: Chess, sq: Square, owner: Color): boolean {
  const piece = chess.get(sq as never);
  if (!piece || piece.color !== owner || piece.type === 'k' || piece.type === 'p') return false;
  if (chess.turn() !== owner) return false;
  const value = PIECE_VALUE[piece.type as PieceType];
  const attackers = chess.attackers(sq as never, other(owner));
  if (!attackers.length) return false;
  // Only interesting when a cheaper piece is doing the attacking.
  const cheapest = Math.min(...attackers.map((a) => PIECE_VALUE[(chess.get(a as never)?.type ?? 'p') as PieceType]));
  if (cheapest >= value) return false;

  const escapes = chess.moves({ square: sq as never, verbose: true });
  for (const m of escapes) {
    if (seeMove(chess, { from: m.from, to: m.to, promotion: m.promotion }) >= -0.5) return false;
  }
  // Being defended well enough to survive also counts as not trapped.
  return escapes.length > 0 || attackers.length > 0;
}

export function detectMotifs(i: MotifInput): MotifTag[] {
  const causes = new Set<MotifTag>();
  const context = new Set<MotifTag>();

  const before = clone(i.fenBefore);
  const after = clone(i.fenAfter);
  const mover = i.mover;
  const opp = other(mover);

  const playedFrom = i.playedUci.slice(0, 2);
  const playedTo = i.playedUci.slice(2, 4);
  const playedPiece = before.get(playedFrom as never);
  const playedSee = seeMove(before, { from: playedFrom, to: playedTo, promotion: i.playedUci.slice(4, 5) || undefined });

  const wpBefore = winPctFor(i.evalBefore, mover);
  const wpAfter = winPctFor(i.evalAfter, mover);

  /* ---------------- mate ---------------- */
  const mateAgainst = (e: Evaluation) => e.mate !== null && (mover === 'w' ? e.mate < 0 : e.mate > 0);
  const mateFor = (e: Evaluation) => e.mate !== null && (mover === 'w' ? e.mate > 0 : e.mate < 0);
  if (mateAgainst(i.evalAfter) && !mateAgainst(i.evalBefore)) causes.add('allowed-mate');
  if (mateFor(i.evalBefore) && !mateFor(i.evalAfter)) causes.add('missed-mate');

  /* ---------------- how the opponent punishes it ---------------- */
  const refUci = i.refutationPv[0];
  if (refUci) {
    const afterRef = clone(i.fenAfter);
    const ref = playUci(afterRef, refUci);
    if (ref) {
      const refGain = seeMove(after, { from: ref.from, to: ref.to, promotion: ref.promotion });

      if ((ref.captured || ref.flags.includes('e')) && refGain >= 1.2) {
        if (ref.to === playedTo) causes.add('moved-into-attack');
        else causes.add('hanging-piece');
      }

      if (forkTargets(afterRef, ref.to).length >= 2) causes.add('allowed-fork');

      const pinsBefore = pinKeys(after, mover);
      for (const key of pinKeys(afterRef, mover)) if (!pinsBefore.has(key)) causes.add('allowed-pin');
      const skewersBefore = skewerKeys(after, mover);
      for (const key of skewerKeys(afterRef, mover)) if (!skewersBefore.has(key)) causes.add('allowed-skewer');

      // Discovery: a piece other than the one that moved gains a new target.
      const mapBefore = attackMap(after, opp, mover);
      const mapAfter = attackMap(afterRef, opp, mover);
      for (const [from, hits] of mapAfter) {
        if (from === ref.to) continue;
        const prior = mapBefore.get(from) ?? [];
        if (hits.some((h) => !prior.includes(h))) causes.add('discovered-attack');
      }

      if (afterRef.isCheckmate() || (ref.san.includes('+') && hasBackRankRisk(after, mover))) {
        const homeRank = mover === 'w' ? 0 : 7;
        if (rankOf(ref.to) === homeRank && hasBackRankRisk(after, mover)) causes.add('back-rank');
      }

      for (const p of piecesOf(afterRef, mover)) {
        if (isTrapped(afterRef, p.square, mover)) { causes.add('trapped-piece'); break; }
      }

      if (isOutpost(afterRef, ref.to, opp)) causes.add('weak-square');

      // The same shot was already on the board before this move.
      const priorThreats = loosePieces(before, mover, 1.2);
      if (priorThreats.some((t) => t.to === ref.to) && refGain >= 1.2) causes.add('ignored-threat');
    }
  }

  /* ---------------- what the mover missed ---------------- */
  const bestUci = i.bestPv[0];
  if (bestUci && bestUci !== i.playedUci) {
    const afterBest = clone(i.fenBefore);
    const best = playUci(afterBest, bestUci);
    if (best) {
      const bestGain = seeMove(before, { from: best.from, to: best.to, promotion: best.promotion });
      if ((best.captured || best.flags.includes('e')) && bestGain >= 1.2 && playedSee < bestGain - 0.8) {
        causes.add('missed-material');
      }
      if (forkTargets(afterBest, best.to).length >= 2) causes.add('missed-fork');
      const oppPinsNow = pinKeys(before, opp);
      for (const key of pinKeys(afterBest, opp)) if (!oppPinsNow.has(key)) causes.add('missed-pin');

      // Opening guidance: the engine wanted a developing move and got a shuffle.
      if (i.phase === 'opening' && developedMinors(before, mover) < 3) {
        const bestDevelops = best.piece === 'n' || best.piece === 'b' || best.flags.includes('k') || best.flags.includes('q');
        const playedDevelops = playedPiece?.type === 'n' || playedPiece?.type === 'b';
        const playedCastles = i.playedUci === 'e1g1' || i.playedUci === 'e1c1' || i.playedUci === 'e8g8' || i.playedUci === 'e8c8';
        if (bestDevelops && !playedDevelops && !playedCastles) causes.add('development');
      }
    }
  }

  /* ---------------- self-inflicted problems ---------------- */
  if (playedSee <= -1.5 && i.winLoss >= 12) causes.add('unsound-sacrifice');

  if (playedPiece?.type === 'q' && i.phase === 'opening' && developedMinors(before, mover) <= 1 && i.winLoss >= 8) {
    causes.add('premature-queen');
  }

  {
    const kBefore = kingExposure(before, mover);
    const kAfter = kingExposure(after, mover);
    const worse = kAfter.attacked - kBefore.attacked >= 2 || kAfter.shieldHoles > kBefore.shieldHoles;
    if (worse && i.winLoss >= 10) causes.add('king-safety');
    // Moving a pawn in front of your own king is the classic version.
    const ks = kingSquare(before, mover);
    if (ks && playedPiece?.type === 'p' && Math.abs(fileOf(playedFrom) - fileOf(ks)) <= 1 && i.winLoss >= 10) {
      const nearKing = Math.abs(rankOf(playedFrom) - rankOf(ks)) <= 2;
      if (nearKing && kAfter.shieldHoles > kBefore.shieldHoles) causes.add('king-safety');
    }
  }

  {
    const sBefore = pawnStructure(before, mover);
    const sAfter = pawnStructure(after, mover);
    const worse =
      sAfter.isolated > sBefore.isolated || sAfter.doubled > sBefore.doubled || sAfter.backward > sBefore.backward;
    if (worse && i.winLoss >= 10) causes.add('pawn-structure');
  }

  // An even-looking trade that quietly hands over the position.
  if (playedPiece && (before.get(playedTo as never) || i.playedUci.length > 4) && Math.abs(playedSee) < 0.6 && i.winLoss >= 12) {
    causes.add('bad-trade');
  }

  /*
   * ---------------- nothing named yet: look further down the lines ----------------
   *
   * Everything above looks one move ahead, and a third of real errors are
   * decided two or three moves later: a pawn that falls after an exchange, a
   * combination that wins a piece on the third move. The engine's lines say
   * so directly, so they are played out and the material counted.
   *
   * Errors nothing explains are left without a cause. They used to be filed
   * under "passive play", which made it the most common habit in the app —
   * a fifth of all the win probability anyone lost — while meaning only that
   * no rule had matched. They still count everywhere a mistake counts; they
   * just are not presented as a habit to train.
   */
  if (!causes.size && i.winLoss >= 10) {
    const line = lineMaterial(i.fenBefore, i.playedUci, i.refutationPv, i.bestPv, mover);
    if (line && line.played <= -LINE_MATERIAL && line.best - line.played >= LINE_MATERIAL) causes.add('allowed-tactic');
    else if (line && line.best >= LINE_MATERIAL && line.best - line.played >= LINE_MATERIAL) causes.add('missed-material');
    else if (isForcing(i.bestPv[0], before) && !isForcing(i.playedUci, before)) causes.add('lost-the-initiative');
    else if (i.phase === 'endgame') causes.add('endgame-technique');
  }

  /* ---------------- context ---------------- */
  if (wpBefore >= 70 && wpAfter < 60) context.add('converting-advantage');
  if (wpBefore <= 35 && i.winLoss >= 15) context.add('defending-worse');
  if (i.phase === 'endgame' && i.winLoss >= 12 && heavyMaterial(before) <= 16) context.add('endgame-technique');
  {
    const rushed = i.secondsSpent !== null && i.secondsSpent <= 2.5 && i.winLoss >= 15;
    const lowClock =
      i.clockRemaining !== null && i.timeControlBase !== null && i.clockRemaining < Math.max(15, i.timeControlBase * 0.1);
    if (rushed || (lowClock && i.winLoss >= 12)) context.add('time-trouble');
  }

  const orderedCauses = CAUSE_PRIORITY.filter((t) => causes.has(t)).slice(0, 2);
  const orderedContext = CONTEXT_TAGS.filter((t) => context.has(t)).slice(0, 2);
  return [...orderedCauses, ...orderedContext];
}

/** Material, in pawns, that must change hands down a line to count. */
export const LINE_MATERIAL = 0.8;
/** How far down each line to look, in plies: three moves each. */
const LINE_PLIES = 7;

/** Teaching values, so a bishop for a knight is an even trade rather than a gain. */
const POINTS: Record<PieceType, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function materialFor(chess: Chess, side: Color): number {
  let n = 0;
  for (const row of chess.board()) for (const p of row) if (p) n += (p.color === side ? 1 : -1) * POINTS[p.type as PieceType];
  return n;
}

/**
 * Material the mover ends up with down each line, from the position before
 * the move: the played move and the opponent's best reply line, against the
 * engine's own line.
 *
 * Read at the last two plies and the less flattering one kept, so a line cut
 * off mid-exchange — a capture with the recapture still to come — is not read
 * as material won or lost.
 */
function lineMaterial(
  fenBefore: string, played: string, reply: string[], best: string[], mover: Color,
): { played: number; best: number } | null {
  const follow = (moves: string[]): number | null => {
    const c = clone(fenBefore);
    const start = materialFor(c, mover);
    const readings: number[] = [];
    for (const uci of moves.slice(0, LINE_PLIES)) {
      if (!playUci(c, uci)) break;
      readings.push(materialFor(c, mover) - start);
    }
    if (!readings.length) return null;
    const last = readings.slice(-2);
    return Math.abs(last[0]) < Math.abs(last[last.length - 1]) ? last[0] : last[last.length - 1];
  };
  const p = follow([played, ...reply]);
  const b = follow(best);
  return p === null || b === null ? null : { played: p, best: b };
}

/** A check or a capture: a move the opponent has to answer. */
function isForcing(uci: string | undefined, before: Chess): boolean {
  if (!uci) return false;
  const c = clone(before.fen());
  const m = playUci(c, uci);
  return !!m && (!!m.captured || m.flags.includes('e') || c.inCheck());
}

/** Material a sacrifice must give up, in pawns: an exchange or a piece, not a gambit pawn. */
export const SACRIFICE_MIN = 1.5;

/**
 * Whether a move gives material away: after it, the opponent can win at least
 * SACRIFICE_MIN more than the move itself took, and more than they already
 * could before it.
 *
 * "Win" is the exchange on the square, played out with real legal moves
 * (`bestCapture`), so a piece that is attacked but properly defended is not
 * counted. The second condition is what separates a sacrifice from a piece
 * that was already hanging and is moved to a different hanging square: if the
 * opponent could already take a knight, offering the same knight elsewhere has
 * given nothing new.
 *
 * This says nothing about whether the sacrifice was any good. That is the
 * engine's job, and the verdict asks it separately.
 */
export function isSacrifice(fenBefore: string, uci: string): boolean {
  const board = clone(fenBefore);
  // Out of check there is no "before" to compare with, and what a check
  // forces you to give up was not offered.
  if (board.inCheck()) return false;
  const before = board.fen();

  const move = playUci(board, uci);
  if (!move) return false;
  const took =
    (move.captured ? PIECE_VALUE[move.captured as PieceType] : 0) +
    (move.promotion ? PIECE_VALUE[move.promotion as PieceType] - PIECE_VALUE.p : 0);

  const offered = bestCapture(board, took + SACRIFICE_MIN, true);
  if (offered - took < SACRIFICE_MIN) return false;

  // What the opponent could already have won, with the turn handed to them.
  const flipped = tryLoad(withTurn(before, other(move.color as Color)));
  const threat = flipped && !flipped.inCheck() ? bestCapture(flipped, offered - 0.5) : 0;
  return offered > threat + 0.5;
}

/**
 * The most the side to move can win by one capture, counting only victims
 * worth at least `minVictim`.
 *
 * An exchange can never win more than the piece it starts by taking, so
 * captures of anything smaller are not played out at all. With `quick`, two
 * more shortcuts: an undefended piece is simply won, and a defended one is
 * only played out when the capturer is worth less than its victim by enough
 * to matter — otherwise taking it hands the capturer back. That can miss the
 * rare piece with too few defenders, so it undercounts, never overcounts; it
 * is used for what a move offers, where missing a sacrifice is the safe
 * mistake, and not for what was already threatened, where it would not be.
 */
function bestCapture(board: Chess, minVictim: number, quick = false): number {
  let best = 0;
  const side = board.turn() as Color;
  for (const c of board.moves({ verbose: true })) {
    if (!c.captured || c.captured === 'k') continue;
    const victim = PIECE_VALUE[c.captured as PieceType] + (c.promotion ? PIECE_VALUE[c.promotion as PieceType] - PIECE_VALUE.p : 0);
    if (victim < minVictim || victim <= best) continue;
    if (quick) {
      const defended = board.isAttacked(c.to as never, other(side));
      if (!defended) { best = victim; continue; }
      // Defended: they win the victim and lose the capturer, unless the exchange is played out.
      if (victim - PIECE_VALUE[c.piece as PieceType] < minVictim) continue;
    }
    best = Math.max(best, seeMove(board, { from: c.from, to: c.to, promotion: c.promotion }));
  }
  return best;
}

/** Opening / middlegame / endgame from material and move number. */
export function phaseOf(fen: string, ply: number): Phase {
  const c = new Chess(fen);
  const material = heavyMaterial(c);
  if (material <= 16) return 'endgame';
  if (ply < 20 && material >= 52) return 'opening';
  if (ply < 12) return 'opening';
  return 'middlegame';
}
