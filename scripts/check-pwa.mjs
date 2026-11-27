/**
 * Checks the built app is still installable and still works offline.
 *
 *   npm run build && npm run check:pwa
 *
 * Runs in the deploy, after the build. The failure it guards against is
 * silent: a file the cache patterns in vite.config.ts do not match is simply
 * left out, with no warning. Rename the engine, add a new kind of asset, and
 * the app would install, open, and then fail offline on whatever was missed —
 * one screen that works online and breaks on a train.
 *
 * (A file over the size limit is a different story: vite-plugin-pwa 2 fails
 * the build for that itself, which was checked by setting the limit below the
 * engine's 1.79MB. This catches what it does not.)
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const dist = new URL('../dist/', import.meta.url).pathname;
const problems = [];
const ok = [];
const need = (cond, good, bad) => (cond ? ok.push(good) : problems.push(bad));

if (!existsSync(dist + 'sw.js')) {
  console.error('No dist/sw.js — run `npm run build` first.');
  process.exit(1);
}

/* ---- the service worker caches everything offline use depends on ---- */
const sw = readFileSync(dist + 'sw.js', 'utf8');
const cached = new Set([...sw.matchAll(/url:"([^"]+)"/g)].map((m) => m[1]));

for (const file of [
  'index.html',
  'manifest.webmanifest',
  'engine/stockfish-19-lite-single.js',
  'engine/stockfish-19-lite-single.wasm',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
]) {
  need(cached.has(file), `cached: ${file}`, `NOT cached: ${file} — it will be missing offline`);
}

const chunks = readdirSync(dist + 'assets').filter((f) => /\.(js|css)$/.test(f));
const uncached = chunks.filter((f) => !cached.has(`assets/${f}`));
need(uncached.length === 0, `all ${chunks.length} code chunks cached`,
  `code chunks NOT cached (those screens break offline): ${uncached.join(', ')}`);

/* ---- the manifest makes it installable ---- */
const manifest = JSON.parse(readFileSync(dist + 'manifest.webmanifest', 'utf8'));
need(manifest.display === 'standalone', 'manifest: standalone', `manifest display is ${manifest.display}, not standalone`);
need(manifest.start_url === './' && manifest.scope === './', 'manifest: relative start and scope',
  'manifest start_url and scope must be ./ so it works under /chess-coach/');
for (const size of ['192x192', '512x512']) {
  need(manifest.icons?.some((i) => i.sizes === size && i.purpose !== 'maskable'), `manifest icon ${size}`, `manifest has no ${size} icon`);
}
need(manifest.icons?.some((i) => i.purpose === 'maskable'), 'manifest: maskable icon', 'manifest has no maskable icon');

/* ---- the icons are the sizes they claim ---- */
const png = (name) => { const b = readFileSync(dist + 'icons/' + name); return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`; };
for (const [name, size] of [['icon-192.png', '192x192'], ['icon-512.png', '512x512'], ['maskable-512.png', '512x512'], ['apple-touch-icon.png', '180x180']]) {
  const actual = existsSync(dist + 'icons/' + name) ? png(name) : 'missing';
  need(actual === size, `${name} is ${size}`, `${name} is ${actual}, should be ${size}`);
}

/* ---- the page declares what phones need ---- */
const html = readFileSync(dist + 'index.html', 'utf8');
need(html.includes('rel="manifest"'), 'page links the manifest', 'index.html does not link the manifest');
need(html.includes('apple-touch-icon'), 'page has an iOS icon', 'index.html has no apple-touch-icon — iOS will use a screenshot');
need(html.includes('viewport-fit=cover'), 'page covers notched screens', 'viewport is missing viewport-fit=cover');

for (const line of ok) console.log(`  ok   ${line}`);
for (const line of problems) console.log(`  FAIL ${line}`);
console.log(`\n${ok.length} passed, ${problems.length} failed`);
process.exit(problems.length ? 1 : 0);
