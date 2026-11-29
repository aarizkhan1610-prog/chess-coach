/**
 * Analyses the benchmark corpus again, at a chosen depth, across several
 * processes.
 *
 * Runs on GitHub's machines: Actions → Benchmark → Run workflow → reanalyse
 * (.github/workflows/benchmark.yml). Locally only with ALLOW_LOCAL=1:
 *
 *   ALLOW_LOCAL=1 DEPTH=18 SHARDS=8 LIMIT=60 OUT=/tmp/d18.json.gz npx tsx scripts/reanalyse-corpus.ts
 *
 * The comparison with other players only means something if their games were
 * analysed the way yours are: deeper search finds more errors, so a table
 * built at one depth flatters or punishes games analysed at another. This
 * re-runs the stored games — no crawl, no network — at any depth.
 *
 * Each game is analysed once, however many of its players the corpus counts,
 * and the work is split by game across SHARDS child processes (Stockfish here
 * is single-threaded). LIMIT takes an evenly spread sample, for experiments.
 */
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootNodeEngine, search } from '../tests/engine-node';
import { ANALYSIS_VERSION, analyseGame, type Analyser } from '../src/engine/analyze';
import { toParsedGame } from '../src/chess/pgn';
import { findOpening } from '../src/openings';
import { STORED_CORPUS, readCorpus, writeCorpus, type CorpusEntry } from './corpus';
import { requireRemoteOrForced } from './remote-only';
import type { AnalysedGame, PositionAnalysis } from '../src/types';

const DEPTH = Number(process.env.DEPTH ?? 14);
/** The app analyses with three candidate moves; the table should be built the same way. */
const MULTIPV = 3;
const SHARDS = Number(process.env.SHARDS ?? Math.max(1, cpus().length - 2));
const LIMIT = process.env.LIMIT ? Number(process.env.LIMIT) : null;
const IN = process.env.IN ?? STORED_CORPUS;
const OUT = process.env.OUT ?? STORED_CORPUS.replace('.json.gz', `-d${DEPTH}.json.gz`);

/** One copy of each game, in corpus order, thinned evenly to LIMIT if set. */
function uniqueGames(corpus: CorpusEntry[]): AnalysedGame[] {
  const seen = new Map<string, AnalysedGame>();
  for (const e of corpus) if (!seen.has(e.game.id)) seen.set(e.game.id, e.game);
  const all = [...seen.values()];
  if (!LIMIT || LIMIT >= all.length) return all;
  const step = all.length / LIMIT;
  return Array.from({ length: LIMIT }, (_, i) => all[Math.floor(i * step)]);
}

function analyser(engine: Awaited<ReturnType<typeof bootNodeEngine>>): Analyser {
  return {
    async analyse(fen, opts): Promise<PositionAnalysis> {
      const r = await search(engine, fen, opts.depth ?? DEPTH, opts.multipv ?? MULTIPV);
      const sign = fen.split(' ')[1] === 'w' ? 1 : -1;
      return {
        fen,
        depth: r.lines[0]?.depth ?? 0,
        stableFromDepth: r.lines[0]?.depth ?? 0,
        lines: r.lines.map((l) => ({
          multipv: l!.multipv,
          depth: l!.depth,
          evaluation: { cp: l!.cp === null ? null : l!.cp * sign, mate: l!.mate === null ? null : l!.mate * sign },
          pv: l!.pv,
        })),
      };
    },
  };
}

/* ---- a child: analyse every SHARDS-th game, write them out ---- */
async function child(index: number, outFile: string) {
  const games = uniqueGames(readCorpus(IN)).filter((_, i) => i % SHARDS === index);
  const engine = await bootNodeEngine();
  const a = analyser(engine);
  const cache = new Map<string, PositionAnalysis>();
  const done: AnalysedGame[] = [];
  for (const g of games) {
    done.push(await analyseGame(a, toParsedGame(g), g.hero, { depth: DEPTH, multipv: MULTIPV, book: findOpening, cache }));
    process.send?.({ done: done.length });
  }
  writeFileSync(outFile, JSON.stringify(done));
  engine.quit();
  process.exit(0);
}

/* ---- the parent: split, wait, put the corpus back together ---- */
async function parent() {
  requireRemoteOrForced('reanalyse');
  const corpus = readCorpus(IN);
  const games = uniqueGames(corpus);
  const wanted = new Set(games.map((g) => g.id));
  console.log(`Re-analysing ${games.length} games at depth ${DEPTH} (multipv ${MULTIPV}) across ${SHARDS} processes`);
  const started = Date.now();
  const progress = new Array(SHARDS).fill(0);
  const files = Array.from({ length: SHARDS }, (_, i) => join(tmpdir(), `reanalyse-d${DEPTH}-${process.pid}-${i}.json`));

  await Promise.all(files.map((file, i) => new Promise<void>((resolve, reject) => {
    const proc = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], {
      env: { ...process.env, REANALYSE_CHILD: String(i), REANALYSE_OUT: file },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    proc.on('message', (m: { done: number }) => {
      progress[i] = m.done;
      const n = progress.reduce((a, b) => a + b, 0);
      const mins = (Date.now() - started) / 60000;
      process.stdout.write(`\r  ${n}/${games.length} games · ${mins.toFixed(1)} min`);
    });
    proc.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`shard ${i} exited with ${code}`))));
  })));

  const byId = new Map<string, AnalysedGame>();
  for (const file of files) {
    for (const g of JSON.parse(readFileSync(file, 'utf8')) as AnalysedGame[]) byId.set(g.id, g);
    rmSync(file, { force: true });
  }
  // Every entry keeps its band and side; only the analysis underneath changes.
  const out: CorpusEntry[] = corpus
    .filter((e) => wanted.has(e.game.id))
    .map((e) => ({ ...e, game: { ...byId.get(e.game.id)!, hero: e.color } }));
  writeCorpus(OUT, out);
  console.log(`\nWrote ${out.length} entries (${byId.size} games, analysis v${ANALYSIS_VERSION}) to ${OUT} in ${((Date.now() - started) / 60000).toFixed(1)} min`);
}

if (process.env.REANALYSE_CHILD !== undefined) await child(Number(process.env.REANALYSE_CHILD), process.env.REANALYSE_OUT!);
else await parent();
