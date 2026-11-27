import { useEffect, useState, useSyncExternalStore } from 'react';

/*
 * The parts of being an installed app that live in the page: whether it is
 * installed, how to install it, and whether the browser has agreed to keep its
 * storage. The service worker itself is generated at build time by
 * vite-plugin-pwa; see vite.config.ts.
 */

/* ------------------------------------------------------------------ *
 * Installing
 * ------------------------------------------------------------------ */

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
let installedNow = false;
const watchers = new Set<() => void>();
const notify = () => { for (const w of [...watchers]) w(); };

/**
 * Chrome and Edge offer an install prompt once, early, and only to a page
 * that asks for it — so this listens from the first moment the app loads
 * rather than waiting for the Settings page to mount.
 */
export function listenForInstall(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installedNow = true;
    notify();
  });
}

/** Running from the home screen rather than in a browser tab. */
export function isStandalone(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** iPhones and iPads, including iPads that describe themselves as Macs. */
export function isIOS(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export type InstallState =
  | { kind: 'installed' }
  | { kind: 'prompt'; install: () => Promise<boolean> }
  | { kind: 'ios' }
  | { kind: 'browser-menu' };

const snapshot = () => (installedNow || isStandalone() ? 'installed' : deferred ? 'prompt' : isIOS() ? 'ios' : 'menu');

/**
 * How this device can install the app, if it can.
 *
 * iOS has no install prompt at all — it is Safari's Share menu or nothing — so
 * the honest thing is to say where to tap rather than show a button that
 * cannot work.
 */
export function useInstall(): InstallState {
  const kind = useSyncExternalStore(
    (fn) => { watchers.add(fn); return () => { watchers.delete(fn); }; },
    snapshot,
    () => 'menu',
  );
  if (kind === 'installed') return { kind: 'installed' };
  if (kind === 'prompt' && deferred) {
    const event = deferred;
    return {
      kind: 'prompt',
      install: async () => {
        await event.prompt();
        const { outcome } = await event.userChoice;
        deferred = null;
        notify();
        return outcome === 'accepted';
      },
    };
  }
  return kind === 'ios' ? { kind: 'ios' } : { kind: 'browser-menu' };
}

/* ------------------------------------------------------------------ *
 * Keeping the data
 * ------------------------------------------------------------------ */

export type Persistence = 'persistent' | 'best-effort' | 'unknown';

/**
 * Ask the browser not to clear this app's storage when space runs low.
 *
 * Asked once there is something worth keeping, not on first load: some
 * browsers decide from how much the site has been used, and asking before
 * anything is stored gets a no for a reason that will not last. It is a
 * request, not a guarantee — the browser decides, and the answer is shown in
 * Settings rather than assumed.
 */
export async function requestPersistence(): Promise<Persistence> {
  if (!navigator.storage?.persist) return 'unknown';
  try {
    if (await navigator.storage.persisted()) return 'persistent';
    return (await navigator.storage.persist()) ? 'persistent' : 'best-effort';
  } catch {
    return 'unknown';
  }
}

export function usePersistence(): Persistence {
  const [state, setState] = useState<Persistence>('unknown');
  useEffect(() => {
    let live = true;
    void (async () => {
      if (!navigator.storage?.persisted) return;
      try {
        const yes = await navigator.storage.persisted();
        if (live) setState(yes ? 'persistent' : 'best-effort');
      } catch { /* leave it unknown */ }
    })();
    return () => { live = false; };
  }, []);
  return state;
}
