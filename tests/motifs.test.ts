import { Chess } from 'chess.js';
import { detectMotifs, isSacrifice, phaseOf, type MotifInput } from '../src/chess/motifs';
import type { Color, Evaluation } from '../src/types';
import { classifyMove, winPctFor } from '../src/chess/evaluation';

let pass = 0, fail = 0;
function has(name: string, tags: string[], want: string) {
  if (tags.includes(want)) { pass++; console.log(`  ok   ${name} -> ${JSON.stringify(tags)}`); }
  else { fail++; console.log(`  FAIL ${name}\n       got  ${JSON.stringify(tags)}\n       want to contain ${want}`); }
}
function chk(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; console.log(`  ok   ${name} = ${g}`); }
  else { fail++; console.log(`  FAIL ${name}\n       got  ${g}\n       want ${w}`); }
}

const cp = (n: number): Evaluation => ({ cp: n, mate: null });
const mate = (n: number): Evaluation => ({ cp: null, mate: n });

/** Build a MotifInput, deriving fenAfter and winLoss so the cases stay short. */
function mk(o: {
  fen: string; played: string; best?: string[]; ref?: string[];
  before: Evaluation; after: Evaluation; phase?: 'opening' | 'middlegame' | 'endgame';
  seconds?: number | null; clock?: number | null; base?: number | null;
}): MotifInput {
  const c = new Chess(o.fen);
  const mover = c.turn() as Color;
  const m = c.move({ from: o.played.slice(0, 2), to: o.played.slice(2, 4), promotion: o.played.slice(4, 5) || undefined });
  return {
    fenBefore: o.fen,
    fenAfter: m.after,
    playedUci: o.played,
    mover,
    bestPv: o.best ?? [],
    refutationPv: o.ref ?? [],
    evalBefore: o.before,
    evalAfter: o.after,
    winLoss: Math.max(0, winPctFor(o.before, mover) - winPctFor(o.after, mover)),
    phase: o.phase ?? 'middlegame',
    secondsSpent: o.seconds ?? null,
    clockRemaining: o.clock ?? null,
    timeControlBase: o.base ?? null,
  };
}

/* 2...Qh4?? — the queen walks onto a square the knight covers. */
has('Qh4 into Nxh4', detectMotifs(mk({
  fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  played: 'd8h4', ref: ['f3h4'], before: cp(30), after: cp(-800), phase: 'opening',
})), 'moved-into-attack');

/* A bishop is attacked; the mover plays elsewhere and loses it. */
{
  const tags = detectMotifs(mk({
    fen: '4k3/8/8/1p6/2B5/8/8/4K3 w - - 0 1',
    played: 'e1e2', ref: ['b5c4'], before: cp(250), after: cp(-80),
  }));
  has('ignoring an attacked bishop', tags, 'hanging-piece');
  has('...and it was already threatened', tags, 'ignored-threat');
}

/* King steps onto the square that completes a knight fork. */
has('Ke8 allows Nc7+ fork', detectMotifs(mk({
  fen: 'r2k4/8/8/3N4/8/8/8/4K3 b - - 0 1',
  played: 'd8e8', ref: ['d5c7'], before: cp(0), after: cp(450),
})), 'allowed-fork');

/* The rook that guarded the back rank wanders off. */
has('Ra5 allows Rd8#', detectMotifs(mk({
  fen: 'r5k1/5ppp/8/8/8/8/5PPP/3R2K1 b - - 0 1',
  played: 'a8a5', ref: ['d1d8'], before: cp(0), after: mate(1),
})), 'back-rank');

/* Free queen on offer, mover shuffles the king. */
has('missing exd5', detectMotifs(mk({
  fen: '4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1',
  played: 'e1e2', best: ['e4d5'], before: cp(120), after: cp(-500),
})), 'missed-material');

/* 2.Qh5 in the opening with nothing developed. */
has('premature queen', detectMotifs(mk({
  fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
  played: 'd1h5', best: ['g1f3'], before: cp(30), after: cp(-160), phase: 'opening',
})), 'premature-queen');

/* Mate was there and got thrown away. */
has('missed mate', detectMotifs(mk({
  fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1',
  played: 'g1h1', best: ['a1a8'], before: mate(1), after: cp(0),
})), 'missed-mate');

/* Walking into mate. */
has('allowed mate', detectMotifs(mk({
  fen: '3r2k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1',
  played: 'e1e8', ref: ['d8e8'], before: cp(0), after: mate(-2),
})), 'allowed-mate');

/* Giving up a piece for nothing. */
has('unsound sacrifice', detectMotifs(mk({
  fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 1',
  played: 'c4f7', ref: ['e8f7'], before: cp(20), after: cp(-260),
})), 'unsound-sacrifice');

/* Context tags ride along with the cause. */
{
  const tags = detectMotifs(mk({
    fen: '4k3/8/8/1p6/2B5/8/8/4K3 w - - 0 1',
    played: 'e1e2', ref: ['b5c4'], before: cp(700), after: cp(50),
  }));
  has('dropping a won game', tags, 'converting-advantage');
}
{
  const tags = detectMotifs(mk({
    fen: '4k3/8/8/1p6/2B5/8/8/4K3 w - - 0 1',
    played: 'e1e2', ref: ['b5c4'], before: cp(250), after: cp(-300), seconds: 1.2,
  }));
  has('blitzed-out blunder', tags, 'time-trouble');
}

/*
 * Errors no rule explains get no cause, rather than a guess. They used to be
 * filed as "passive play", which made a fifth of all lost win probability look
 * like one habit.
 */
{
  const tags = detectMotifs(mk({
    fen: '4k3/pppppppp/8/8/8/8/PPPPPPPP/4K3 w - - 0 1',
    played: 'e1d1', best: ['a2a4'], before: cp(150), after: cp(-60),
  }));
  chk('an error nothing explains gets no cause', tags, []);
  const late = detectMotifs(mk({
    fen: '4k3/pppppppp/8/8/8/8/PPPPPPPP/4K3 w - - 0 1',
    played: 'e1d1', best: ['a2a4'], before: cp(150), after: cp(-60), phase: 'endgame',
  }));
  has('in an endgame it is endgame technique', late, 'endgame-technique');
}

/* Material that changes hands a few moves down the engine's lines. */
{
  // Rc1 lets Bxc3 bxc3 Rxe4 take the e-pawn; f3 would have held it.
  const tags = detectMotifs(mk({
    fen: '4r1k1/8/8/8/1b2P3/2N5/PP3P1P/R5K1 w - - 0 1',
    played: 'a1c1', ref: ['b4c3', 'b2c3', 'e8e4', 'c1e1'], best: ['f2f3', 'b4c3', 'b2c3', 'g8f7'],
    before: cp(0), after: cp(-120),
  }));
  chk('a pawn lost two moves later is a short combination', tags, ['allowed-tactic']);
}
{
  // Bxc6 bxc6 Rxe5 wins the pawn the knight was guarding.
  const tags = detectMotifs(mk({
    fen: '6k1/1p6/2n5/1B2p3/8/8/P7/4R1K1 w - - 0 1',
    played: 'a2a3', ref: ['e5e4', 'g1f1'], best: ['b5c6', 'b7c6', 'e1e5', 'g8f7'],
    before: cp(150), after: cp(0),
  }));
  chk('missing material two moves deep is missed material', tags, ['missed-material']);
}
{
  // The engine wanted a check; a quiet pawn move gave the opponent time.
  const tags = detectMotifs(mk({
    fen: '6k1/p7/8/8/8/8/P7/3Q2K1 w - - 0 1',
    played: 'a2a3', ref: ['a7a6', 'g1h1'], best: ['d1d5', 'g8h8', 'd5e5', 'h8g8'],
    before: cp(150), after: cp(-50),
  }));
  chk('a quiet move when a check was best is losing the initiative', tags, ['lost-the-initiative']);
}
/* Good moves stay untagged. */
chk('a fine move earns no tags', detectMotifs(mk({
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  played: 'e2e4', best: ['e2e4'], before: cp(25), after: cp(25), phase: 'opening',
})), []);
chk('tag list is capped', detectMotifs(mk({
  fen: 'r5k1/5ppp/8/8/8/8/5PPP/3R2K1 b - - 0 1',
  played: 'a8a5', ref: ['d1d8'], before: cp(600), after: mate(1), seconds: 0.5,
})).length <= 4, true);

/* Phase detection. */
chk('start is opening', phaseOf('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 0), 'opening');
chk('bare kings + pawns is endgame', phaseOf('4k3/pppppppp/8/8/8/8/PPPPPPPP/4K3 w - - 0 1', 40), 'endgame');
chk('full board late is middlegame', phaseOf('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 0 1', 30), 'middlegame');

/* ---- sacrifices, and the brilliant verdict they make possible ---- */
// The Greek gift: the bishop takes a pawn on h7 and the king can take the bishop.
chk('Bxh7+ gives a bishop for a pawn', isSacrifice('rnbq1rk1/pppn1ppp/4p3/3pP3/1b1P4/2NB1N2/PPP2PPP/R1BQK2R w KQ - 0 7', 'd3h7'), true);
// An exchange sacrifice: rook takes a knight that a pawn defends.
chk('Rxd6 cxd6 gives the exchange', isSacrifice('4k3/2p5/3n4/8/8/8/8/3RK3 w - - 0 1', 'd1d6'), true);
// A fair trade is not a sacrifice: bishop for knight.
chk('Bxd6 cxd6 is a trade', isSacrifice('4k3/2p5/3n4/8/1B6/8/8/4K3 w - - 0 1', 'b4d6'), false);
// A pawn gambit is below the bar.
chk('a pawn offered is not a sacrifice', isSacrifice('4k3/8/3p4/8/4P3/8/8/4K3 w - - 0 1', 'e4e5'), false);
// Already hanging, moved to another hanging square: nothing new was offered.
chk('a hanging knight moved to another hanging square', isSacrifice('4k3/1p6/3p4/4N3/8/8/8/4K3 w - - 0 1', 'e5c6'), false);
// Out of check, losing material is forced, not offered.
chk('a king move out of check is never a sacrifice', isSacrifice('8/p4pkp/1p4p1/4p3/4P3/1B1r2KP/5PP1/2R5 w - - 1 32', 'g3g4'), false);
// A defended piece moved next to an attacker is not offered.
// Blocking a check with a knight the rook then takes: forced, not offered.
chk('a forced block of a check is not a sacrifice', isSacrifice('4k3/8/8/8/8/2N5/6PP/r6K w - - 0 1', 'c3d1'), false);
chk('winning a pawn is not a sacrifice', isSacrifice('4k3/8/8/3p4/8/2N1P3/8/4K3 w - - 0 1', 'c3d5'), false);

const base = { winPctBefore: 50, playedIsBest: true, secondBestWinLoss: 5, legalMoveCount: 30, inBook: false };
chk('a sound sacrifice is brilliant', classifyMove({ ...base, winLoss: 0, isSacrifice: true }), 'brilliant');
chk('a sacrifice close to best is brilliant', classifyMove({ ...base, winLoss: 1.5, playedIsBest: false, isSacrifice: true }), 'brilliant');
chk('a sacrifice that costs the game is not', classifyMove({ ...base, winLoss: 35, playedIsBest: false, isSacrifice: true }), 'blunder');
chk('not in a position already won', classifyMove({ ...base, winPctBefore: 95, winLoss: 0, isSacrifice: true }), 'best');
chk('not from a book move', classifyMove({ ...base, inBook: true, winLoss: 0, isSacrifice: true }), 'book');
chk('the only good move is still great', classifyMove({ ...base, winLoss: 0, secondBestWinLoss: 25, isSacrifice: false }), 'great');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
