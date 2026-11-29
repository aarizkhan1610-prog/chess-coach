/**
 * Engine-heavy benchmark jobs run on GitHub's machines, not on a laptop.
 *
 * Re-analysing or crawling the benchmark is an hour or more of Stockfish on
 * every core. The Benchmark workflow (.github/workflows/benchmark.yml) does it
 * from a button and opens a pull request with the result, so these scripts
 * stop and say so when run locally. ALLOW_LOCAL=1 overrides it, for a small
 * experiment (with LIMIT) or when there is genuinely no alternative.
 */
export function requireRemoteOrForced(mode: 'reanalyse' | 'crawl'): void {
  if (process.env.CI || process.env.ALLOW_LOCAL === '1') return;
  console.error([
    `This is an hour or more of engine work, so it runs on GitHub rather than here:`,
    ``,
    `  GitHub → Actions → Benchmark → Run workflow → ${mode}`,
    `  or: gh workflow run benchmark.yml -f mode=${mode}`,
    ``,
    `It checks the result with the full test suite and opens a pull request.`,
    `To run it on this machine anyway, set ALLOW_LOCAL=1.`,
  ].join('\n'));
  process.exit(1);
}
