import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BookOpen, ChartColumn, Crown, Download, Ellipsis, GraduationCap, Puzzle, Settings, Smartphone, Target, X } from 'lucide-react';
import { useInstall } from '../state/pwa';

/*
 * Navigation on a phone: a fixed bar along the bottom, where a thumb is.
 *
 * Below 700px the sidebar used to turn into a strip across the top that
 * scrolled sideways, cut its last item off, scrolled away with the page — and
 * hid Import and Settings outright. Nothing else in the app links to Settings,
 * so on a phone theme, board colours, engine depth, and backup and restore
 * could not be reached at all.
 *
 * Four tabs, the way native apps do it: the two features, the beginner track,
 * and More. More opens a sheet with everything else, including the lesson,
 * puzzle and opening libraries, which have no tab of their own on desktop
 * either.
 */

const ICON = { size: 22, strokeWidth: 2.2 } as const;

interface Tab {
  href: string;
  label: string;
  icon: ReactNode;
  match: string[];
  badge?: number;
}

const MORE = [
  { href: '#/import', label: 'Import games', icon: <Download {...ICON} />, detail: 'From Lichess, Chess.com or a PGN' },
  { href: '#/puzzles', label: 'Puzzles', icon: <Puzzle {...ICON} />, detail: 'Built from your own mistakes' },
  { href: '#/lessons', label: 'Lessons', icon: <BookOpen {...ICON} />, detail: 'One for every habit the analysis spots' },
  { href: '#/openings', label: 'Openings', icon: <Crown {...ICON} />, detail: 'Courses for both colours' },
  { href: '#/settings', label: 'Settings', icon: <Settings {...ICON} />, detail: 'Theme, board, backup and restore' },
];
const MORE_SECTIONS = ['import', 'puzzles', 'lessons', 'openings', 'settings'];
/* Only while it is not installed: Settings has the button, or the steps on iOS. */
const INSTALL = { href: '#/settings', label: 'Install the app', icon: <Smartphone {...ICON} />, detail: 'Open it from your home screen, offline too' };

export function MobileTabBar({ section, route, coachBadge, reportBadge }: {
  section: string;
  route: string;
  coachBadge: number;
  reportBadge: number;
}) {
  const [open, setOpen] = useState(false);
  const installed = useInstall().kind === 'installed';
  const moreRef = useRef<HTMLButtonElement>(null);
  const firstRef = useRef<HTMLAnchorElement>(null);

  const tabs: Tab[] = [
    { href: '#/', label: 'Coach', icon: <Target {...ICON} />, match: ['', 'coach'], badge: coachBadge },
    { href: '#/report', label: 'Report', icon: <ChartColumn {...ICON} />, match: ['report', 'profile', 'games', 'game'], badge: reportBadge },
    { href: '#/basics', label: 'Learn', icon: <GraduationCap {...ICON} />, match: ['basics'] },
  ];

  // Going somewhere closes the sheet, whichever way the route changed.
  useEffect(() => { setOpen(false); }, [route]);

  // Escape closes it, and focus goes into the sheet and back out again.
  useEffect(() => {
    if (!open) return;
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      moreRef.current?.focus();
    };
  }, [open]);

  return (
    <>
      <nav className="tabbar" aria-label="Main">
        {tabs.map((t) => {
          const active = t.match.includes(section) && !open;
          return (
            <a key={t.href} href={t.href} className={`tab ${active ? 'active' : ''}`} aria-current={active ? 'page' : undefined}>
              <span className="tab-icon">
                {t.icon}
                {t.badge ? <span className="tab-badge">{t.badge}</span> : null}
              </span>
              <span className="tab-label">{t.label}</span>
            </a>
          );
        })}
        <button
          ref={moreRef}
          className={`tab ${open || MORE_SECTIONS.includes(section) ? 'active' : ''}`}
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-haspopup="dialog"
        >
          <span className="tab-icon"><Ellipsis {...ICON} /></span>
          <span className="tab-label">More</span>
        </button>
      </nav>

      {open && (
        <div className="sheet-backdrop" onClick={() => setOpen(false)}>
          <div
            className="sheet"
            role="dialog"
            aria-modal="true"
            aria-label="More"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sheet-head">
              <span className="sheet-title">More</span>
              <button className="btn sm ghost sheet-close" onClick={() => setOpen(false)} aria-label="Close">
                <X size={18} strokeWidth={2.4} />
              </button>
            </div>
            {(installed ? MORE : [...MORE, INSTALL]).map((m, i) => (
              <a
                key={m.href}
                ref={i === 0 ? firstRef : undefined}
                href={m.href}
                className={`sheet-item ${section === m.href.slice(2) ? 'active' : ''}`}
              >
                <span className="sheet-icon">{m.icon}</span>
                <span>
                  <span className="sheet-label">{m.label}</span>
                  <span className="sheet-detail">{m.detail}</span>
                </span>
              </a>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
