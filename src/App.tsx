import { Suspense, lazy, useCallback, useEffect } from 'react';
import { ChartColumn, Download, GraduationCap, Settings, Target } from 'lucide-react';
import { useGames, useHydrated, useStorageFault, useStore } from './state/store';
import { useRoute, Spinner } from './components/ui';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MobileTabBar } from './components/MobileTabBar';
import { AnalysisBanner } from './components/AnalysisBanner';
import { upgradeStoredGames } from './engine/upgrade';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { requestPersistence } from './state/pwa';
import { downloadBackup } from './state/backup';
import { CoachPage } from './pages/Coach';

/*
 * Routes load on demand.
 *
 * Everything shipped as one 518KB chunk, so opening the home page also
 * downloaded 27 opening courses, 26 lessons and the puzzle pack — none of
 * which that page uses. The landing route is imported eagerly because it is
 * what most visits start on; the rest arrive when asked for.
 */
const CoachTrainPage = lazy(() => import('./pages/CoachTrain').then((m) => ({ default: m.CoachTrainPage })));
const CoachMixedPage = lazy(() => import('./pages/CoachTrain').then((m) => ({ default: m.CoachMixedPage })));
const BasicsPage = lazy(() => import('./pages/Basics').then((m) => ({ default: m.BasicsPage })));
const BasicsPlayPage = lazy(() => import('./pages/Basics').then((m) => ({ default: m.BasicsPlayPage })));
const BasicsGamePage = lazy(() => import('./pages/Basics').then((m) => ({ default: m.BasicsGamePage })));
const BasicsSectionPage = lazy(() => import('./pages/Basics').then((m) => ({ default: m.BasicsSectionPage })));
const ImportPage = lazy(() => import('./pages/Import').then((m) => ({ default: m.ImportPage })));
const GamesPage = lazy(() => import('./pages/Games').then((m) => ({ default: m.GamesPage })));
const GameReviewPage = lazy(() => import('./pages/GameReview').then((m) => ({ default: m.GameReviewPage })));
const ProfilePage = lazy(() => import('./pages/Profile').then((m) => ({ default: m.ProfilePage })));
const SettingsPage = lazy(() => import('./pages/Settings').then((m) => ({ default: m.SettingsPage })));
const LessonsPage = lazy(() => import('./pages/Lessons').then((m) => ({ default: m.LessonsPage })));
const LessonPage = lazy(() => import('./pages/Lessons').then((m) => ({ default: m.LessonPage })));
const PuzzlesPage = lazy(() => import('./pages/Puzzles').then((m) => ({ default: m.PuzzlesPage })));
const PuzzleSessionPage = lazy(() => import('./pages/Puzzles').then((m) => ({ default: m.PuzzleSessionPage })));
const OpeningsPage = lazy(() => import('./pages/Openings').then((m) => ({ default: m.OpeningsPage })));
const OpeningPage = lazy(() => import('./pages/Openings').then((m) => ({ default: m.OpeningPage })));

import { profileOf } from './coach/weaknesses';
import { MOTIF_META, type MotifTag } from './types';

/*
 * Two destinations, because the app does two things: it reads your games, and
 * it coaches you on what it finds. There is no home page — one existed purely
 * to say what to do next, which is the coach's job, and having it there made
 * the app look like it had three features when it has two.
 *
 * Lessons, puzzles and openings are deliberately absent. They are worth
 * reaching when something in your own play points at them, not as places to
 * browse before you have played anything; their routes stay live so every
 * recommendation still opens.
 */
/* Real icons. The unicode glyphs these replaced (◎ ◔ ◇ ↓ ⚙) rendered at
 * different sizes and weights in every font, and looked like placeholders. */
const ICON = { size: 20, strokeWidth: 2.2 } as const;
const NAV = [
  { path: '/', icon: <Target {...ICON} />, label: 'Coach', match: ['', 'coach'] },
  { path: '/report', icon: <ChartColumn {...ICON} />, label: 'Report', match: ['report', 'profile', 'games', 'game'] },
];
const LEARN = { path: '/basics', icon: <GraduationCap {...ICON} />, label: 'Learn to play' };

/**
 * Said out loud, because the alternative is the app lying.
 *
 * Every page promises the games are kept on this machine. When storage is
 * failing that sentence is false, and the player is the only one who can do
 * anything about it — so the banner is persistent rather than a toast, and it
 * carries the export, which reads from memory and still works.
 */
function StorageBanner({ fault }: { fault: 'read' | 'write' }) {
  return (
    <div className="banner error storage-banner">
      <div>
        {fault === 'read' ? (
          <>
            <div className="bold">Your saved data could not be read.</div>
            <div className="small">
              Nothing has been written over it, and saving is switched off until this clears, so what
              is on disk should be intact. Reloading usually fixes it. Avoid importing anything until
              it does — this session will not be kept.
            </div>
          </>
        ) : (
          <>
            <div className="bold">This browser is not saving your data.</div>
            <div className="small">
              The app still works, but anything you do now is lost when you reload. Private browsing
              and a full disk are the usual causes. Export a backup if you want to keep this session.
            </div>
          </>
        )}
        <button
          className="btn sm"
          style={{ marginTop: 'var(--space-2)' }}
          onClick={() => downloadBackup(useStore.getState() as unknown as Record<string, unknown>)}
        >
          Export a backup
        </button>
      </div>
    </div>
  );
}

/**
 * A new version, offered rather than imposed.
 *
 * The service worker fetches updates in the background; reloading on its own
 * could land in the middle of an analysis. So it says an update is ready and
 * waits. "Works offline" is said once, the first time the app is fully cached.
 */
function UpdateBanner() {
  const { needRefresh: [needRefresh, setNeedRefresh], offlineReady: [offlineReady, setOfflineReady], updateServiceWorker } =
    useRegisterSW();
  if (needRefresh) {
    return (
      <div className="banner update-banner">
        <div className="row wrap" style={{ gap: 'var(--space-2)', width: '100%' }}>
          <span className="bold">A new version of Chess Coach is ready.</span>
          <span className="spacer" />
          <button className="btn sm primary" onClick={() => updateServiceWorker(true)}>Update</button>
          <button className="btn sm ghost" onClick={() => setNeedRefresh(false)}>Later</button>
        </div>
      </div>
    );
  }
  if (offlineReady) {
    return (
      <div className="banner ok update-banner">
        <div className="row wrap" style={{ gap: 'var(--space-2)', width: '100%' }}>
          <span>Chess Coach now works offline — analysis included.</span>
          <span className="spacer" />
          <button className="btn sm ghost" onClick={() => setOfflineReady(false)}>OK</button>
        </div>
      </div>
    );
  }
  return null;
}

export default function App() {
  const [parts] = useRoute();
  const settings = useStore((s) => s.settings);
  const hydrated = useHydrated();
  const storageFault = useStorageFault();
  const games = useGames();

  const setSettings = useStore((st) => st.setSettings);
  const collapsed = settings.sidebarCollapsed;
  const toggleNav = useCallback(() => {
    // Below the breakpoint the panel is a top bar and cannot collapse. Flipping
    // the flag there does nothing visible but silently decides what the user
    // finds when the window widens again, so the shortcut is a no-op instead.
    if (window.matchMedia('(max-width: 700px)').matches) return;
    setSettings({ sidebarCollapsed: !collapsed });
  }, [setSettings, collapsed]);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    // Settings saved before boards had themes carry none; they get the default.
    document.documentElement.dataset.board = settings.board ?? 'green';
    // The phone's browser and status bars match the page rather than a default white.
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', settings.theme === 'light' ? '#f3f1ec' : '#161512');
  }, [settings.theme, settings.board]);

  // Cmd/Ctrl+B, as in most editors. Ignored while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleNav();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleNav]);

  const weaknessCount = profileOf(games).weaknesses.length;

  // Games judged by older rules are judged again, once, in the background.
  useEffect(() => { if (hydrated) upgradeStoredGames(); }, [hydrated]);

  // Once there is something worth keeping, ask the browser to keep it.
  const hasGames = games.length > 0;
  useEffect(() => { if (hasGames) void requestPersistence(); }, [hasGames]);
  const route = `/${parts.join('/')}`;
  const section = parts[0] ?? '';

  return (
    <div className={`app ${collapsed ? 'nav-collapsed' : ''}`}>
      <nav className="sidebar">
        <div className="brand">
          <span className="brand-mark">{'♚'}</span>
          <span>Chess Coach</span>
          <button
            className="nav-toggle"
            onClick={toggleNav}
            title="Hide the menu (⌘B)"
            aria-label="Hide the menu"
          >
            {'«'}
          </button>
        </div>

        {NAV.map((item) => (
          <a
            key={item.path}
            href={`#${item.path}`}
            className={`nav-item ${item.match.includes(section) ? 'active' : ''}`}
          >
            <span className="nav-icon">{item.icon}</span>
            <span>{item.label}</span>
            {item.label === 'Coach' && weaknessCount > 0 && <span className="nav-badge">{weaknessCount}</span>}
            {item.label === 'Report' && games.length > 0 && <span className="nav-badge">{games.length}</span>}
          </a>
        ))}

        <div className="nav-section">New to chess</div>
        <a
          href={`#${LEARN.path}`}
          className={`nav-item ${section === LEARN.path.slice(1) ? 'active' : ''}`}
        >
          <span className="nav-icon">{LEARN.icon}</span>
          <span>{LEARN.label}</span>
        </a>

        <div className="sidebar-foot">
          <a href="#/import" className={`nav-item ${section === 'import' ? 'active' : ''}`}>
            <span className="nav-icon"><Download {...ICON} /></span>
            <span>Import games</span>
          </a>
          <a href="#/settings" className={`nav-item ${section === 'settings' ? 'active' : ''}`}>
            <span className="nav-icon"><Settings {...ICON} /></span>
            <span>Settings</span>
          </a>
          <div className="tiny faint" style={{ padding: '6px 10px 0' }}>
            Runs locally · Stockfish 19
          </div>
        </div>
      </nav>

      {collapsed && (
        <button
          className="nav-restore"
          onClick={toggleNav}
          title="Show the menu (\u2318B)"
          aria-label="Show the menu"
        >
          {'\u2630'}
        </button>
      )}

      <MobileTabBar
        section={section}
        route={route}
        coachBadge={weaknessCount}
        reportBadge={games.length}
      />

      <main className="main">
        {storageFault && <StorageBanner fault={storageFault} />}
        <UpdateBanner />
        <AnalysisBanner section={section} />
        {!hydrated ? (
          <div className="row" style={{ padding: 40, justifyContent: 'center' }}>
            <Spinner /> <span className="dim">Loading your data…</span>
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="row" style={{ padding: 'var(--space-6)', justifyContent: 'center' }}>
                <Spinner />
              </div>
            }
          >
            {/* Keyed on the route so leaving a crashed page clears the error. */}
            <ErrorBoundary resetKey={parts.join('/')}>
              <Routes parts={parts} />
            </ErrorBoundary>
          </Suspense>
        )}
      </main>
    </div>
  );
}

function Routes({ parts }: { parts: string[] }) {
  const [section, arg] = parts;

  switch (section) {
    case undefined:
    case 'start':
      return <CoachPage />;
    case 'coach':
      if (!arg) return <CoachPage />;
      // Guard before treating the segment as a motif, so /coach/mixed is not
      // mistaken for a tag and every unknown id falls back rather than crashing.
      if (arg === 'mixed') return <CoachMixedPage />;
      return arg in MOTIF_META ? <CoachTrainPage tag={arg as MotifTag} /> : <CoachPage />;
    case 'report':
      return <ProfilePage />;
    case 'basics':
      if (!arg) return <BasicsPage />;
      if (arg === 'play') return <BasicsPlayPage />;
      if (arg === 'game') return <BasicsGamePage />;
      return <BasicsSectionPage key={arg} id={arg} />;
    case 'import':
      return <ImportPage />;
    case 'games':
      return <GamesPage />;
    case 'game':
      return arg ? <GameReviewPage gameId={arg} /> : <GamesPage />;
    case 'profile':
      return <ProfilePage />;
    case 'lessons':
      return arg ? <LessonPage tag={arg as MotifTag} /> : <LessonsPage />;
    case 'puzzles':
      return arg ? <PuzzleSessionPage modeId={arg} /> : <PuzzlesPage />;
    case 'openings':
      // Keyed: the page returns early for an unknown id, so moving between ids must remount it.
      return arg ? <OpeningPage key={arg} id={arg} /> : <OpeningsPage />;
    case 'settings':
      return <SettingsPage />;
    default:
      return <CoachPage />;
  }
}
