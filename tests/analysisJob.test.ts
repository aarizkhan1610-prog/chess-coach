/**
 * The analysis job: one run at a time, each game saved as it lands, Stop
 * that takes effect mid-game, failures reported rather than fatal, and the
 * screen hold released however the run ends. A fake engine stands in for
 * Stockfish so this runs in milliseconds.
 */
import { createAnalysisJob, type AnalysisRequest } from '../src/engine/analysisJob';
import type { AnalysedGame } from '../src/types';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); } else { fail++; console.log(`  FAIL ${name} ${detail}`); }
};

class Cancelled extends Error { name = 'AnalysisCancelled'; }

function req(id: string, moves = 4, opts: { fail?: boolean } = {}): AnalysisRequest {
  return {
    parsed: { meta: { white: id, black: 'x' }, moves: Array(moves).fill(null), fail: opts.fail } as never,
    hero: 'w',
  };
}

function harness() {
  const saved: string[] = [];
  const holds: boolean[] = [];
  let gate: (() => void) | null = null;
  let manual = false;
  const job = createAnalysisJob({
    async analyse(r, _depth, { signal, onProgress }) {
      const p = r.parsed as unknown as { meta: { white: string }; moves: unknown[]; fail?: boolean };
      for (let i = 1; i <= p.moves.length + 1; i++) {
        if (manual) await new Promise<void>((res) => { gate = res; });
        else await Promise.resolve();
        if (signal.cancelled) throw new Cancelled();
        onProgress(i);
      }
      if (p.fail) throw new Error('bad game');
      return { id: p.meta.white } as AnalysedGame;
    },
    isCancelled: (e) => e instanceof Error && e.name === 'AnalysisCancelled',
    save: (g) => saved.push(g.id),
    interrupt: () => {},
    onRunning: (r) => holds.push(r),
  });
  return {
    job, saved, holds,
    manual: () => { manual = true; },
    step: async () => { const g = gate; gate = null; g?.(); await new Promise((r) => setTimeout(r, 0)); },
  };
}

/* ---- a full run ---- */
{
  const h = harness();
  const seen: number[] = [];
  h.job.subscribe(() => seen.push(h.job.getState().positionsDone));
  const done = await h.job.start([req('a'), req('b', 2, { fail: true }), req('c')], 10)!;
  const s = h.job.getState();
  check('finishes the games that work', done.map((g) => g.id).join() === 'a,c', done.map((g) => g.id).join());
  check('saves each game as it lands', h.saved.join() === 'a,c');
  check('reports the failure without stopping', s.failures.length === 1 && s.failures[0].label === 'b vs x');
  check('counts every position', s.positionsTotal === 5 + 3 + 5 && s.positionsDone === s.positionsTotal);
  check('progress never goes backwards', seen.every((v, i) => i === 0 || v >= seen[i - 1]));
  check('ends not running, results unseen', !s.running && s.unseen);
  check('holds the screen for the run only', h.holds.join() === 'true,false');
  h.job.markSeen();
  check('marking seen keeps the results', !h.job.getState().unseen && h.job.getState().finished.length === 2);
}

/* ---- one at a time, and Stop ---- */
{
  const h = harness();
  h.manual();
  const first = h.job.start([req('a', 1), req('b', 1)], 10);
  check('starts', first !== null && h.job.getState().running);
  check('refuses a second run while one is going', h.job.start([req('z')], 10) === null);
  h.job.reset();
  check('reset is ignored mid-run', h.job.getState().running && h.job.getState().gameCount === 2);
  await h.step(); await h.step();           // game a: 2 positions
  await h.step();                           // game b: first position
  h.job.cancel();
  await h.step();
  const done = await first!;
  check('Stop keeps what finished', done.map((g) => g.id).join() === 'a' && h.saved.join() === 'a');
  check('Stop is not a failure', h.job.getState().failures.length === 0);
  check('the hold is released after Stop', h.holds.join() === 'true,false');
  const id = h.job.getState().runId;
  const second = h.job.start([req('c', 0)], 10);
  check('a new run can start once stopped', second !== null);
  await h.step();
  await second;
  check('each run has its own id', h.job.getState().runId === id + 1);
  h.job.reset();
  check('reset clears it', h.job.getState().finished.length === 0 && !h.job.getState().unseen);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
