/**
 * Regenerates src/coach/benchmark.ts — the "typical for your rating" figures.
 *
 *   npm run build:benchmark     re-score the stored games: seconds, no network, no engine
 *   npm run benchmark:crawl     fetch and analyse new games and ADD them to the store: about an hour
 *
 * Re-scoring is the default on purpose. The crawl is the expensive part and only
 * ever needs doing to grow or refresh the sample; changing how something is
 * scored needs only a re-score of the games already stored. Nothing in the
 * normal workflow — running the app, building, testing, deploying — runs either.
 *
 * The app has no idea how other people play, and a comparison against numbers
 * somebody made up is worse than no comparison at all. So the baseline is
 * measured: rated games are sampled from the public Lichess API across rating
 * bands, pushed through exactly the same analysis and scoring code that runs on
 * the user's own games, and the result is written out as a table.
 *
 * Every game's PGN carries both players' ratings, which is also how the pool of
 * players is built: fetch one player's games, harvest their opponents and the
 * ratings they were at, and fetch from whoever falls in a band that still needs
 * filling.
 */
import { writeFileSync } from 'node:fs';
import { bootNodeEngine, search, type NodeEngine } from '../tests/engine-node';
import { parsePgn, type ParsedGame } from '../src/chess/pgn';
import { ANALYSIS_VERSION, analyseGame, analysisVersionOf, rejudgeGame, type Analyser } from '../src/engine/analyze';
import { findOpening } from '../src/openings';
import { AXES, BANDS, bandFor, scoreGame, type AxisScores, type BandStats } from '../src/coach/report';
// A namespace import, so a table generated before a field existed can still be read and replaced.
import * as shipped from '../src/coach/benchmark';
import { requireRemoteOrForced } from './remote-only';
import { BENCHMARK_DEPTH, STORED_CORPUS, benchmarkFrom, entryKey, mergeCorpora, readCorpus, storedCorpus, writeCorpus, type CorpusEntry } from './corpus';
import type { Color, PositionAnalysis } from '../src/types';

/*
 * The table must be measured the way the user's games are, or the comparison
 * is between two different rulers. So: the app's default depth (Balanced),
 * three candidate moves as the app asks for, and the current judgement rules.
 * See tests/benchmark.test.ts, which fails if any of these drift apart.
 */
const DEPTH = BENCHMARK_DEPTH;
const MULTIPV = 3;
const GAMES_PER_BAND = Number(process.env.GAMES_PER_BAND ?? 24);
const SEEDS = (process.env.SEEDS ?? 'german11').split(',');
/*
 * A hard ceiling on requests. Without one the crawl will hunt for the rarest
 * band until the queue drains, and since every batch of games adds two dozen
 * fresh candidates, that is effectively never.
 */
const MAX_FETCHES = Number(process.env.MAX_FETCHES ?? 70);
/** Lichess asks for one request at a time and a pause between them. */
const POLITE_MS = 1500;
const UA = 'chess-coach benchmark builder (github.com/aarizkhan1610-prog/chess-coach)';

const CRAWL = process.argv[2] === 'crawl';
/** Re-score these instead of the stored corpus — comma separated, deduplicated. */
const CORPUS_IN = process.env.CORPUS_IN ?? '';
/** Where a crawl writes. The stored corpus unless told otherwise. */
const CORPUS_OUT = process.env.CORPUS_OUT || STORED_CORPUS;

function asAnalyser(e: NodeEngine): Analyser {
  return {
    async analyse(fen, opts): Promise<PositionAnalysis> {
      const r = await search(e, fen, opts.depth ?? DEPTH, opts.multipv ?? 1);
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

/*
 * Grabbed before the engine is anywhere near being booted. The Emscripten
 * loader that ships with Stockfish installs its own `fetch` over the global
 * one, and by the time the crawl starts the real implementation has gone.
 */
const httpFetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Strong players, to seed the top band — a crawl upward from a beginner rarely reaches it. */
async function topPlayers(): Promise<Candidate[]> {
  try {
    const res = await httpFetch('https://lichess.org/api/player/top/50/blitz', {
      headers: { Accept: 'application/vnd.lichess.v3+json', 'User-Agent': UA },
    });
    if (!res.ok) return [];
    const body = await res.json() as { users?: { id: string; perfs?: { blitz?: { rating?: number } } }[] };
    return (body.users ?? []).map((u) => ({ user: u.id, rating: u.perfs?.blitz?.rating ?? 2400 }));
  } catch {
    return [];
  }
}

async function fetchGames(user: string, max: number): Promise<string> {
  const url = `https://lichess.org/api/games/user/${encodeURIComponent(user)}`
    + `?max=${max}&rated=true&perfType=blitz,rapid,classical&clocks=false&evals=false&opening=false`;
  const res = await httpFetch(url, { headers: { Accept: 'application/x-chess-pgn', 'User-Agent': UA } });
  if (res.status === 429) throw new Error('rate limited by Lichess — wait a few minutes and try again');
  if (!res.ok) throw new Error(`Lichess returned ${res.status} for ${user}`);
  return res.text();
}

interface Candidate {
  user: string;
  rating: number;
}

/** Everyone in this batch, with the rating they held at the time. */
function playersIn(games: ParsedGame[]): Candidate[] {
  const out: Candidate[] = [];
  for (const g of games) {
    if (g.meta.whiteElo) out.push({ user: g.meta.white, rating: g.meta.whiteElo });
    if (g.meta.blackElo) out.push({ user: g.meta.black, rating: g.meta.blackElo });
  }
  return out;
}

/** Everything after the crawl: score the corpus, print it, write the table. */
function emit(corpus: CorpusEntry[], fetches: number | null) {
  console.log('');
  const stats: BandStats[] = benchmarkFrom(corpus);
  for (const s of stats) {
    console.log(`${s.label.padEnd(12)} n=${String(s.games).padStart(3)}  `
      + AXES.map((a) => `${a.label} ${String(s.median[a.id]).padStart(3)}`).join('  '));
  }

  const thin = stats.filter((s) => s.games < 8);
  if (thin.length) {
    console.log(`\nNOTE: thin sample in ${thin.map((s) => s.label).join(', ')}.`
      + ' The app will fall back to the nearest well-sampled band and say so.'
      + ' Raise MAX_FETCHES or pass SEEDS to fill them.');
  }

  // Unchanged figures keep their date, so a re-score that changes nothing leaves no diff.
  const was = shipped as { BENCHMARK: BandStats[]; BENCHMARK_TABLE_DEPTH?: number };
  if (JSON.stringify(stats) === JSON.stringify(was.BENCHMARK) && was.BENCHMARK_TABLE_DEPTH === DEPTH) {
    console.log('\nsrc/coach/benchmark.ts already matches; left as it is.');
    return;
  }

  const banner = `/* Generated by scripts/build-benchmark.ts — do not edit by hand.
 *
 * Median and quartile scores for real rated games, by rating band, measured
 * with the same scoring code that runs on the user's own games. Built on
 * ${new Date().toISOString().slice(0, 10)} at depth ${DEPTH}.
 */
import type { BandStats } from './report';

export const BENCHMARK: BandStats[] = ${JSON.stringify(stats, null, 2)};

/** The day the numbers above were measured, so the interface can say so. */
export const BENCHMARK_BUILT = '${new Date().toISOString().slice(0, 10)}';

/** The engine depth the games behind it were analysed at. */
export const BENCHMARK_TABLE_DEPTH = ${DEPTH};
`;
  writeFileSync(new URL('../src/coach/benchmark.ts', import.meta.url), banner);
  console.log(`\nWrote src/coach/benchmark.ts from `
    + (fetches === null ? `the cached corpus (${corpus.length} games).` : `${fetches} requests.`));
}

async function main() {
  /* Re-scoring needs neither the network nor the engine, and is the default. */
  if (!CRAWL) {
    const paths = CORPUS_IN ? CORPUS_IN.split(',').map((x) => x.trim()).filter(Boolean) : [STORED_CORPUS];
    let parts: CorpusEntry[][];
    try {
      parts = paths.map((path) => readCorpus(path));
    } catch {
      console.error(`No stored games at ${paths.join(', ')}.\n`
        + 'Run `npm run benchmark:crawl` once to fetch and analyse them (about an hour); after that,\n'
        + 're-scoring takes seconds and never needs the crawl again.');
      process.exit(1);
    }
    paths.forEach((path, i) => console.log(`  ${path}: ${parts[i].length} games`));
    const { corpus, duplicates } = mergeCorpora(...parts);
    console.log(`Re-scoring ${corpus.length} games`
      + (duplicates ? ` (${duplicates} duplicate${duplicates === 1 ? '' : 's'} dropped)` : ''));
    /*
     * Games judged by older rules are judged again first — no engine needed —
     * and stored that way, so the table and the user's games always share the
     * rules as well as the depth.
     */
    const stale = corpus.filter((e) => analysisVersionOf(e.game) < ANALYSIS_VERSION);
    if (stale.length) {
      console.log(`Re-judging ${stale.length} games by the current rules (v${ANALYSIS_VERSION})…`);
      for (const e of stale) e.game = rejudgeGame(e.game);
      if (!CORPUS_IN) writeCorpus(STORED_CORPUS, corpus);
    }
    emit(corpus, null);
    return;
  }

  /*
   * A crawl adds to what is stored rather than replacing it, and does not spend
   * engine time on a game the store already has. Crawling again grows the
   * sample; it never throws an hour of earlier work away.
   */
  requireRemoteOrForced('crawl');
  const stored = storedCorpus() ?? [];
  const storedKeys = new Set(stored.map(entryKey));
  if (stored.length) console.log(`Adding to the ${stored.length} games already stored.`);

  const engine = await bootNodeEngine();
  const analyser = asAnalyser(engine);

  const corpus: CorpusEntry[] = [];
  const scored = new Map<string, AxisScores[]>(BANDS.map((b) => [b.label, []]));
  const seen = new Set<string>();
  const queue: Candidate[] = SEEDS.map((user) => ({ user, rating: 0 }));

  const needed = (label: string) => GAMES_PER_BAND - (scored.get(label)?.length ?? 0);
  const done = () => BANDS.every((b) => needed(b.label) <= 0);

  console.log(`Building a benchmark of ${GAMES_PER_BAND} games per band at depth ${DEPTH}\n`);

  // The top band is unreachable by crawling outward from a club player.
  if (needed(BANDS[BANDS.length - 1].label) > 0) queue.push(...await topPlayers());

  let fetches = 0;
  while (queue.length && !done() && fetches < MAX_FETCHES) {
    /*
     * Take whoever helps most rather than whoever arrived first. A queue in
     * arrival order spends the whole budget on the middle bands, because that
     * is where most players are and therefore where most candidates come from.
     */
    let pick = 0;
    let bestNeed = -1;
    for (let i = 0; i < queue.length; i++) {
      const need = queue[i].rating ? needed(bandFor(queue[i].rating).label) : 1;
      if (need > bestNeed) { bestNeed = need; pick = i; }
    }
    const next = queue.splice(pick, 1)[0];
    if (seen.has(next.user.toLowerCase())) continue;
    seen.add(next.user.toLowerCase());

    // Skip anyone whose band is already full; their games cost a request each.
    if (next.rating && needed(bandFor(next.rating).label) <= 0) continue;

    let batch: ParsedGame[];
    try {
      if (fetches > 0) await wait(POLITE_MS);
      fetches++;
      // The app's own parser, which also does the splitting and copes with the
      // line endings and oddities real exports contain.
      batch = parsePgn(await fetchGames(next.user, 12)).games;
    } catch (err) {
      console.log(`  skip ${next.user}: ${String(err)}`);
      continue;
    }

    // Widen the pool before spending engine time on this batch.
    for (const c of playersIn(batch)) {
      if (!seen.has(c.user.toLowerCase()) && needed(bandFor(c.rating).label) > 0) queue.push(c);
    }

    for (const parsed of batch) {
      if (done()) break;
      if (parsed.moves.length < 16) continue;

      /*
       * Score whichever player's rating still needs samples. A game where both
       * players want counting is counted twice — once per side — which is
       * fair: they are two different performances.
       */
      for (const color of ['w', 'b'] as Color[]) {
        const rating = color === 'w' ? parsed.meta.whiteElo : parsed.meta.blackElo;
        if (!rating) continue;
        const band = bandFor(rating);
        if (needed(band.label) <= 0) continue;
        if (storedKeys.has(`${parsed.id}:${color}`)) continue;

        try {
          const game = await analyseGame(analyser, parsed, color, { depth: DEPTH, multipv: MULTIPV, book: findOpening });
          corpus.push({ band: band.label, color, game });
          // The same game turns up in both players' histories; analyse it once.
          storedKeys.add(`${parsed.id}:${color}`);
          scored.get(band.label)!.push(scoreGame(game, color));
          const filled = BANDS.map((b) => `${b.label.padEnd(10)} ${scored.get(b.label)!.length}/${GAMES_PER_BAND}`);
          process.stdout.write(`\r  ${filled.join('  ')}   `);
        } catch (err) {
          console.log(`\n  analysis failed: ${String(err)}`);
        }
      }
    }
  }

  const { corpus: merged } = mergeCorpora(stored, corpus);
  writeCorpus(CORPUS_OUT, merged);
  console.log(`\nStored ${merged.length} analysed games (${corpus.length} new) in ${CORPUS_OUT}`);

  emit(merged, fetches);
  engine.quit();
}

main();
