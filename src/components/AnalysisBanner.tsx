import { analysisJob, useAnalysisJob } from '../engine/analysisJob';

/*
 * The analysis, from anywhere in the app.
 *
 * A run carries on whichever page is showing, so every other page says so —
 * how far it has got, where to watch it, and a way to stop it. When it ends
 * somewhere else, the same strip says what came out until it is looked at or
 * waved away. The Import page shows the run in full, so the strip stays off
 * there.
 */
export function AnalysisBanner({ section }: { section: string }) {
  const job = useAnalysisJob();
  if (section === 'import') return null;

  if (job.running) {
    const pct = job.positionsTotal ? Math.min(100, Math.round((job.positionsDone / job.positionsTotal) * 100)) : 0;
    return (
      <div className="banner job-banner" role="region" aria-label="Analysis in progress">
        <div className="job-banner-body">
          <div className="job-banner-line">
            <span className="bold">Analysing your games</span>
            <span className="dim small">
              Game {Math.min(job.gameIndex + 1, job.gameCount)} of {job.gameCount} · {pct}%
            </span>
          </div>
          <div className="progress" aria-hidden><div style={{ width: `${pct}%` }} /></div>
        </div>
        <a className="btn sm" href="#/import">View</a>
        <button className="btn sm ghost" onClick={() => analysisJob().cancel()}>Stop</button>
      </div>
    );
  }

  const n = job.finished.length;
  if (!job.unseen || n + job.failures.length === 0) return null;
  return (
    <div className="banner ok job-banner" role="status">
      <div className="job-banner-body">
        <span className="bold">
          {n ? `${n} game${n === 1 ? '' : 's'} analysed and saved.` : 'No games could be analysed.'}
        </span>
        {job.failures.length > 0 && n > 0 && (
          <span className="dim small"> {job.failures.length} could not be.</span>
        )}
      </div>
      <a className="btn sm primary" href="#/import">See results</a>
      <button className="btn sm ghost" onClick={() => analysisJob().markSeen()}>Dismiss</button>
    </div>
  );
}
