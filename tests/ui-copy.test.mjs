import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const temporary = await mkdtemp(join(tmpdir(), 'muse-ui-copy-'));
let sequence = 0;
async function bundle(entry) {
  const outfile = join(temporary, `${sequence++}.mjs`);
  await build({ entryPoints: [resolve(entry)], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
  return import(pathToFileURL(outfile).href);
}

const types = await bundle('apps/desktop/src/lib/types.ts');
const format = await bundle('apps/desktop/src/lib/format.ts');

test('approval picker exposes the three app modes with a short label and description', () => {
  assert.deepEqual(types.APPROVAL_ORDER, ['onRequest', 'guarded', 'allowAll']);
  for (const mode of types.APPROVAL_ORDER) {
    assert.ok(types.APPROVAL_LABELS[mode]?.length > 0, `${mode} has a label`);
    assert.ok(types.APPROVAL_DESCRIPTIONS[mode]?.length > 0, `${mode} has a description`);
    assert.ok(types.APPROVAL_DESCRIPTIONS[mode].length < 80, `${mode} stays one line`);
  }
});

test('permission labels are the app modes, the same for every agent', () => {
  assert.deepEqual(types.APPROVAL_LABELS, {
    denyUnmatched: 'Read only',
    promptUnmatched: 'Request Review',
    onRequest: 'Request Review',
    guarded: 'Auto',
    allowAll: 'Turbo',
  });
  assert.equal(types.APPROVAL_DESCRIPTIONS.onRequest, 'Run commands in sandbox; ask before sensitive operations.');
  assert.equal(types.APPROVAL_DESCRIPTIONS.guarded, 'Run safe offline commands in sandbox; ask for web, MCP, network, or risks.');
  assert.equal(types.APPROVAL_DESCRIPTIONS.allowAll, 'Run shell commands unsandboxed (deny rules and hard blocks still apply).');
  assert.equal(types.approvalModeForAgent('harness', 'guarded'), 'guarded');
  assert.equal(types.approvalModeForAgent('muse', 'guarded'), 'guarded');
  assert.equal(types.approvalModeForAgent('grok', 'guarded'), 'guarded');
  assert.equal(types.approvalModeForAgent('opencode', 'onRequest'), 'onRequest');
  assert.equal(types.approvalModeForAgent('muse', 'promptUnmatched'), 'onRequest', 'a saved Ask me is Request Review');
  assert.equal(types.approvalModeForAgent(undefined, 'allowAll'), 'allowAll');
  assert.equal(types.approvalModeForAgent('harness', 'denyUnmatched'), 'denyUnmatched');
});

test('shortcut labels follow the platform and the metaKey||ctrlKey handler', () => {
  assert.equal(format.isMacPlatform('MacIntel'), true);
  assert.equal(format.isMacPlatform('Win32'), false);
  assert.equal(format.isMacPlatform('Linux x86_64'), false);
  assert.equal(format.modGlyph('MacIntel'), '⌘');
  assert.equal(format.modGlyph('Win32'), 'Ctrl');
  assert.equal(format.shortcutLabel('K', 'MacIntel'), '⌘K');
  assert.equal(format.shortcutLabel('K', 'Win32'), 'Ctrl+K');
  assert.equal(format.shortcutLabel(',', 'Win32'), 'Ctrl+,');
  // No navigator in this runner: must fall back to the non-Mac shape, never crash.
  assert.match(format.shortcutLabel('K'), /^(⌘.|Ctrl\+.)$/);
});

function luminance(hex) {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i + 1, i + 3), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function themeBlock(css, selector) {
  const match = css.match(new RegExp(`${selector}\\s*{([^}]*)}`));
  assert.ok(match, `${selector} block exists in styles.css`);
  const vars = {};
  for (const [, name, value] of match[1].matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)) vars[name] = value;
  return vars;
}

test('tertiary text meets WCAG AA (4.5:1) on surfaces in both themes', async () => {
  const css = await readFile(resolve('apps/desktop/src/styles.css'), 'utf8');
  for (const selector of [':root', 'html\\[data-theme="light"\\]']) {
    const vars = themeBlock(css, selector);
    assert.ok(vars.tertiary && vars.secondary && vars.surface && vars.bg, `${selector} defines text tokens`);
    assert.notEqual(vars.tertiary.toLowerCase(), vars.secondary.toLowerCase(), `${selector} keeps tertiary distinct from secondary`);
    for (const bg of ['surface', 'bg']) {
      const ratio = contrast(vars.tertiary, vars[bg]);
      assert.ok(ratio >= 4.5, `${selector} tertiary on --${bg} is ${ratio.toFixed(2)}:1, want ≥ 4.5:1`);
    }
  }
});

/** Every declaration block whose selector is exactly `selector`, joined. */
function rules(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blocks = [...css.matchAll(new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g'))].map((match) => match[1]);
  assert.ok(blocks.length, `${selector} has a rule in styles.css`);
  return blocks.join('\n');
}

test('the shell is one surface: the sidebar has no fill or edge of its own', async () => {
  const css = await readFile(resolve('apps/desktop/src/styles.css'), 'utf8');
  // The sidebar is the shell itself: a fill, a border or a blur of its own would
  // stop the tint and the window's translucency reaching it.
  assert.doesNotMatch(rules(css, '.sidebar'), /border-right|background|backdrop-filter/);
  // Plain opacity on a layer: WebKit in the desktop app did not paint a color-mix() with a custom-property percentage.
  assert.doesNotMatch(rules(css, '.app'), /background/);
  assert.match(rules(css, '.app::before'), /background:\s*var\(--shell\);\s*opacity:\s*var\(--shell-opacity\);/);
  assert.match(css, /html\[data-sidebar-accent="true"\] \{ --shell: /);
  assert.match(css, /html\[data-translucent="true"\][^{]*#root \{ background: transparent; \}/);
});

test('the right side sits inside one rounded thin frame so the left nav mixes seamlessly with the shell', async () => {
  const css = await readFile(resolve('apps/desktop/src/styles.css'), 'utf8');
  const frame = rules(css, '.workspace-frame');
  assert.match(frame, /margin:\s*var\(--frame-gap\) var\(--frame-gap\) var\(--frame-gap\) 0;/);
  assert.match(frame, /background:\s*var\(--surface\);/);
  assert.match(frame, /border:\s*1px solid var\(--border\);/);
  assert.match(frame, /border-radius:\s*var\(--frame-radius\);/);
  assert.match(rules(css, '.app.sidebar-collapsed .workspace-frame'), /margin-left:\s*var\(--frame-gap\);/);
  const main = rules(css, '.main');
  assert.doesNotMatch(main, /border-left/);
  assert.match(main, /background:\s*var\(--surface\);/);
});

test('the title bar is the top band inside the rounded workspace frame', async () => {
  const css = await readFile(resolve('apps/desktop/src/styles.css'), 'utf8');
  const app = rules(css, '.app');
  const frame = rules(css, '.workspace-frame');
  assert.match(frame, /grid-template-rows:\s*calc\(var\(--titlebar-height\) - var\(--frame-gap\)\) minmax\(0, 1fr\);/);
  const bar = rules(css, '.topbar');
  assert.match(bar, /grid-row:\s*1;/);
  assert.match(rules(css, '.main'), /grid-row:\s*2;/);
  assert.match(bar, /background:\s*var\(--surface\);/);
  assert.doesNotMatch(bar, /border-left|backdrop-filter/);
  // The window controls share the title bar's centre line. macOS 27 centres them 2pt above the configured inset.
  const conf = JSON.parse(await readFile(resolve('apps/desktop/src-tauri/tauri.conf.json'), 'utf8'));
  const height = Number(app.match(/--titlebar-height:\s*(\d+)px;/)[1]);
  assert.equal(conf.app.windows[0].trafficLightPosition.y - 2, height / 2);
});

test('the sidebar tint is light, not paint, and blends seamlessly across the shell without a vertical divider wall', async () => {
  const css = await readFile(resolve('apps/desktop/src/styles.css'), 'utf8');
  // The wash sits on the shell layer itself so it lights the sidebar and wraps
  // smoothly into the thin outer frame around the workspace with no glow or edge stripe.
  const wash = rules(css, '.app::after');
  assert.match(wash, /inset:\s*0;/);
  assert.match(wash, /background:\s*var\(--shell-wash\);/);
  assert.doesNotMatch(wash, /box-shadow|var\(--seam/);
  assert.match(rules(css, 'html[data-sidebar-accent="true"] .app::after'), /opacity:\s*1;/);
  // The shell only warms by a trace; the column is never filled with the accent.
  const shell = rules(css, 'html[data-sidebar-accent="true"]').match(/--shell:\s*color-mix\(in oklab, var\(--accent\) ([\d.]+)%/);
  assert.ok(shell && Number(shell[1]) <= 3, 'the tinted shell keeps at most a 3% trace of the accent');
  // The wash is grain over eased lights, so it never bands or shows a rim.
  assert.match(css, /--sidebar-wash:\s*var\(--wash-grain\),/);
  assert.match(css, /--shell-wash:\s*var\(--wash-grain\),/);
  assert.doesNotMatch(css, /--shell-glow/);
});

test('the sidebar never scrolls sideways; a clipped thread name rolls on hover', async () => {
  const css = await readFile(resolve('apps/desktop/src/styles.css'), 'utf8');
  assert.match(rules(css, '.thread-scroll'), /overflow-x:\s*hidden/);
  // The roll shifts the text by its hidden distance — the title box is the
  // inline-size container, the inner span's own width is the full name.
  assert.match(rules(css, '.thread .title'), /container-type:\s*inline-size/);
  assert.match(css, /\.thread:hover \.title-text, \.thread:focus-visible \.title-text \{ transform: translateX\(min\(0px, calc\(100cqw - 100%\)\)\); \}/);
});

test('accent-filled controls keep their fill on hover', async () => {
  const css = await readFile(resolve('apps/desktop/src/styles.css'), 'utf8');
  // Under the ember accent the fill is a gradient. Swapping it for a flat hover
  // colour drops the image at once while the colour fades up from nothing, which
  // flickers; the hover colour fades in on a ::before layer instead.
  for (const selector of ['.primary', '.send']) {
    const escaped = selector.replace(/[.]/g, '\\.');
    assert.doesNotMatch(css, new RegExp(`${escaped}(?:\\.accent)?:hover[^{]*\\{[^}]*background`), `${selector} swaps its background on hover`);
    assert.match(css, new RegExp(`${escaped}:hover:not\\(:disabled\\)::before`), `${selector} fades its hover layer in`);
  }
});

test('corners grow with the surface: rows and controls take the control radius, menu items a smaller one', async () => {
  const css = await readFile(resolve('apps/desktop/src/styles.css'), 'utf8');
  // Corners grow with the surface: no token rounds past the composer's 20px, and
  // a menu item sits inside its popover's corner rather than matching it.
  const root = rules(css, ':root');
  for (const [token, px] of [['sm', 8], ['md', 12], ['pill', 12], ['lg', 16], ['xl', 20]]) {
    assert.match(root, new RegExp(`--r-${token}:\\s*${px}px;`), `--r-${token}`);
  }
  for (const selector of ['.icon-btn', '.nav-row', '.picker-trigger']) {
    assert.match(rules(css, selector), /border-radius:\s*var\(--r-pill\);/, `${selector} highlight radius`);
  }
  assert.match(rules(css, '.menu button, .select-option'), /border-radius:\s*var\(--r-sm\);/);
  // Sidebar rows moved to the card radius when the tree became a header + list.
  for (const selector of ['.workspace-row', '.thread']) {
    assert.match(rules(css, selector), /border-radius:\s*var\(--r-md\);/, `${selector} row radius`);
  }
});
