import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = fileURLToPath(new URL('..', import.meta.url));
const brand = join(root, 'docs/brand');
const icons = join(root, 'apps/desktop/src-tauri/icons');
const mark = await readFile(join(brand, 'glitter-mark.svg'), 'utf8');
const inner = mark.match(/<svg[^>]*>([\s\S]*)<\/svg>/)?.[1];
if (!inner) throw new Error('The Glitter mark must contain SVG content.');

for (const app of ['desktop', 'website']) {
  await writeFile(join(root, `apps/${app}/public/spark.svg`), mark);
}

// The mark's gradient ids must be unique inside each icon document.
function markContent(suffix) {
  let svg = inner;
  for (const id of inner.matchAll(/id="([^"]+)"/g)) {
    svg = svg.split(`id="${id[1]}"`).join(`id="${id[1]}-${suffix}"`);
    svg = svg.split(`url(#${id[1]})`).join(`url(#${id[1]}-${suffix})`);
  }
  return svg;
}

// Apple-style continuous squircle for macOS app icons: flat parallel sides
// flowing smoothly with G2-like continuity into ~22.4% corners.
function squirclePath(size, radius, inset = 0) {
  const x0 = inset;
  const y0 = inset;
  const x1 = size - inset;
  const y1 = size - inset;
  const r = Math.max(0, radius - inset);
  const hr = r * 0.22;
  const f = (n) => Number(n.toFixed(3));
  return [
    `M ${f(x0 + r)} ${f(y0)}`,
    `L ${f(x1 - r)} ${f(y0)}`,
    `C ${f(x1 - hr)} ${f(y0)} ${f(x1)} ${f(y0 + hr)} ${f(x1)} ${f(y0 + r)}`,
    `L ${f(x1)} ${f(y1 - r)}`,
    `C ${f(x1)} ${f(y1 - hr)} ${f(x1 - hr)} ${f(y1)} ${f(x1 - r)} ${f(y1)}`,
    `L ${f(x0 + r)} ${f(y1)}`,
    `C ${f(x0 + hr)} ${f(y1)} ${f(x0)} ${f(y1 - hr)} ${f(x0)} ${f(y1 - r)}`,
    `L ${f(x0)} ${f(y0 + r)}`,
    `C ${f(x0)} ${f(y0 + hr)} ${f(x0 + hr)} ${f(y0)} ${f(x0 + r)} ${f(y0)}`,
    'Z',
  ].join(' ');
}

const TILE_SIZE = 1024;
const TILE_RADIUS = 290;
const maskSvg = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE_SIZE}" height="${TILE_SIZE}" viewBox="0 0 ${TILE_SIZE} ${TILE_SIZE}">
    <path d="${squirclePath(TILE_SIZE, TILE_RADIUS)}" fill="#FFFFFF"/>
  </svg>`
);

const vectorTilePath = squirclePath(64, (TILE_RADIUS / TILE_SIZE) * 64);
const vectorRimPath = squirclePath(64, (TILE_RADIUS / TILE_SIZE) * 64, 0.5);

for (const [mode, from, to, rimTop, rimBottom, rimColor] of [
  // Smooth warm Travertine alabaster tile with crisp light rim highlight.
  ['light', '#F8F6F1', '#E4DFD6', '0.82', '0.18', '#FFFFFF'],
  // Matte warm Obsidian tile with whisper-subtle warm top bevel rim.
  ['dark', '#1B1917', '#0A0908', '0.18', '0.03', '#FFF6EA'],
]) {
  // Keep vector preview tiles in docs/brand/ in sync with glitter-mark.svg.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <defs>
    <linearGradient id="tile-${mode}" x1="0" y1="0" x2="0" y2="64" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${from}"/>
      <stop offset="100%" stop-color="${to}"/>
    </linearGradient>
    <linearGradient id="rim-${mode}" x1="0" y1="0" x2="0" y2="64" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${rimColor}" stop-opacity="${rimTop}"/>
      <stop offset="100%" stop-color="${rimColor}" stop-opacity="${rimBottom}"/>
    </linearGradient>
  </defs>
  <path d="${vectorTilePath}" fill="url(#tile-${mode})"/>
  <path d="${vectorRimPath}" fill="none" stroke="url(#rim-${mode})" stroke-width="1"/>
  <g transform="translate(8 8) scale(0.75)">${markContent(mode)}</g>
</svg>
`;
  await writeFile(join(brand, `glitter-icon-${mode}.svg`), svg);

  // Composite the high-craft 1024px master artwork with the continuous squircle
  // mask and a subtle inner specular rim highlight for macOS Dock & bundle icons.
  const rimSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE_SIZE}" height="${TILE_SIZE}" viewBox="0 0 ${TILE_SIZE} ${TILE_SIZE}">
      <defs>
        <linearGradient id="rim" x1="0" y1="0" x2="0" y2="${TILE_SIZE}" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="${rimColor}" stop-opacity="${rimTop}"/>
          <stop offset="35%" stop-color="${rimColor}" stop-opacity="${(Number(rimTop) * 0.35).toFixed(3)}"/>
          <stop offset="100%" stop-color="${rimColor}" stop-opacity="${rimBottom}"/>
        </linearGradient>
      </defs>
      <path d="${squirclePath(TILE_SIZE, TILE_RADIUS, 3)}" fill="none" stroke="url(#rim)" stroke-width="6"/>
    </svg>`
  );

  const sourcePath = join(brand, `glitter-icon-${mode}-source.png`);
  const masked = await sharp(sourcePath)
    .resize(TILE_SIZE, TILE_SIZE, { fit: 'cover' })
    .ensureAlpha()
    .composite([
      { input: rimSvg, blend: 'over' },
      { input: maskSvg, blend: 'dest-in' },
    ])
    .png({ compressionLevel: 9 })
    .toBuffer();

  await writeFile(join(icons, `glitter-${mode}.png`), masked);
}

// Run the installed CLI through Node directly rather than through a shell shim.
const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve('@tauri-apps/cli/package.json')), 'tauri.js');
execFileSync(process.execPath, [cli, 'icon', join(icons, 'glitter-dark.png'), '--output', icons], { cwd: root, stdio: 'inherit' });
