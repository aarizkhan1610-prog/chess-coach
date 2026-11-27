/**
 * Renders the app icon to every size a phone or browser asks for.
 *
 *   npx tsx scripts/build-icons.ts
 *
 * The artwork is the board's own king — the same paths as src/components/Pieces.tsx
 * — on the gold of the app's main buttons, so the icon on a home screen is the
 * piece and the colour the app itself uses. Drawn here once as vector and
 * rasterised, so changing the icon is a change to this file, not a redraw.
 *
 * Three shapes, because platforms crop differently:
 *   any       a rounded tile with transparent corners — browsers, desktop installs
 *   maskable  full-bleed, king inside the central safe zone — Android cuts its
 *             own shape (circle, squircle) out of the middle 80%
 *   apple     full-bleed and opaque — iOS rounds the corners itself and turns
 *             any transparency black
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const KING = [
  'M 21 4 L 24 4 L 24 7 L 27 7 L 27 10 L 24 10 L 24 13 L 21 13 L 21 10 L 18 10 L 18 7 L 21 7 Z',
  'M 11 27 L 9.5 17 C 13 13.5 17.5 14.5 19.5 18 C 20.5 15 24.5 15 25.5 18 C 27.5 14.5 32 13.5 35.5 17 L 34 27 Z',
  'M 11 27 L 34 27 L 35 30.5 L 10 30.5 Z',
  'M 10 30.5 C 10 34 8.5 35 7.5 37.5 L 37.5 37.5 C 36.5 35 35 34 35 30.5 Z',
  'M 8 37.5 L 37 37.5 L 38.5 41 L 6.5 41 Z',
];
/* The king's drawn extent in its 45-unit grid: x 6.5–38.5, y 4–41. */
const KING_CX = 22.5;
const KING_CY = 22.5;
const KING_H = 37;

function svg(size: number, opts: { rounded: boolean; kingFraction: number }): string {
  const s = (size * opts.kingFraction) / KING_H;
  const tx = size / 2 - KING_CX * s;
  const ty = size / 2 - KING_CY * s;
  const r = opts.rounded ? size * 0.22 : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="gold" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f4c461"/>
      <stop offset="1" stop-color="#c98f22"/>
    </linearGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.22"/>
      <stop offset="0.5" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="${size}" height="${size}" rx="${r}" fill="url(#gold)"/>
  <rect width="${size}" height="${size}" rx="${r}" fill="url(#sheen)"/>
  <g transform="translate(${tx} ${ty}) scale(${s})" fill="#2b2824" stroke="#0e0d0c" stroke-width="1.4" stroke-linejoin="round">
    ${KING.map((d) => `<path d="${d}"/>`).join('\n    ')}
  </g>
</svg>`;
}

function png(svgText: string): Buffer {
  return new Resvg(svgText).render().asPng();
}

const out = new URL('../public/icons/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const files: [string, Buffer | string][] = [
  ['icon-192.png', png(svg(192, { rounded: true, kingFraction: 0.62 }))],
  ['icon-512.png', png(svg(512, { rounded: true, kingFraction: 0.62 }))],
  // The safe zone is a circle of 80% diameter; a king at 50% sits well inside it.
  ['maskable-512.png', png(svg(512, { rounded: false, kingFraction: 0.5 }))],
  ['apple-touch-icon.png', png(svg(180, { rounded: false, kingFraction: 0.58 }))],
  ['favicon-32.png', png(svg(32, { rounded: true, kingFraction: 0.7 }))],
  ['favicon.svg', svg(64, { rounded: true, kingFraction: 0.7 })],
];
for (const [name, data] of files) {
  writeFileSync(out + name, data);
  console.log(`  public/icons/${name}`);
}
