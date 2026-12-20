#!/usr/bin/env node
/**
 * Renderer benchmark: startup, thread switching, loading older history,
 * scrolling and opening each screen (palette, Settings pages, dock tabs, find,
 * thread search), measured in Chromium against production builds.
 *
 *   node scripts/bench-ui.mjs [--runs 5] [--throttle 4] [--out file.json] [--label name]
 *
 * Two builds are measured. The app's own index.html (startup cost of the
 * bundle and stylesheet, browser preview data) and apps/desktop/bench, which
 * renders the same App seeded with 12 workspaces × 80 threads and six long
 * threads of 60 turns (600 items) each. CPU throttling stands in for a slower
 * machine and makes main-thread work visible above timer noise.
 *
 * WebKit (the packaged webview) is not measured here; the numbers compare one
 * build against another on the same engine, not against the shipped app.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build } from "vite";
import { chromium } from "playwright";

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "5" },
    throttle: { type: "string", default: "4" },
    out: { type: "string" },
    label: { type: "string", default: "" },
  },
});
const runs = Number(values.runs);
const throttle = Number(values.throttle);
const desktop = resolve("apps/desktop");
const temporary = await mkdtemp(join(tmpdir(), "glitter-bench-"));

/** Playwright's pinned browser, else the newest Chromium already in its cache (no download). */
async function launch() {
  try {
    return await chromium.launch();
  } catch (error) {
    const cache = join(homedir(), "Library/Caches/ms-playwright");
    const builds = (await readdir(cache).catch(() => [])).filter((name) => /^chromium-\d+$/.test(name)).sort();
    const newest = builds.at(-1);
    if (!newest) throw error;
    return chromium.launch({ executablePath: join(cache, newest, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing") });
  }
}

async function buildTo(outDir, input) {
  await build({
    configFile: join(desktop, "vite.config.ts"),
    root: desktop,
    logLevel: "error",
    build: { outDir, emptyOutDir: true, ...(input ? { rollupOptions: { input } } : {}) },
  });
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };

function serve(root) {
  const server = createServer(async (request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
    try {
      const body = await readFile(join(root, path.endsWith("/") ? `${path}index.html` : path));
      response.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

const median = (list) => {
  if (!list.length) return NaN;
  const sorted = [...list].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const percentile = (list, p) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};

async function page(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  const tab = await context.newPage();
  const cdp = await context.newCDPSession(tab);
  if (throttle > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  tab.on("pageerror", (error) => console.error(`pageerror: ${error.message}`));
  return { context, tab };
}

/** The app's own entry: how long until the shell is painted, and what it loaded to get there. */
async function measureStartup(browser, origin) {
  const { context, tab } = await page(browser);
  await tab.addInitScript(() => {
    const seen = {};
    window.__shell = seen;
    const observer = new MutationObserver(() => {
      if (!seen.app && document.querySelector(".app")) {
        seen.app = performance.now();
        requestAnimationFrame(() => setTimeout(() => { seen.appPainted = performance.now(); }, 0));
        observer.disconnect();
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await tab.goto(`${origin}/app/index.html`);
  await tab.waitForFunction(() => window.__shell.appPainted, null, { timeout: 30_000 });
  const result = await tab.evaluate(() => {
    const resources = performance.getEntriesByType("resource");
    const bytes = (pattern) => resources.filter((entry) => pattern.test(entry.name)).reduce((sum, entry) => sum + entry.decodedBodySize, 0);
    const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? NaN;
    return { fcp, shell: window.__shell.appPainted, js: bytes(/\.js$/), css: bytes(/\.css$/), fonts: bytes(/\.woff2?$/), requests: resources.length };
  });
  await context.close();
  return result;
}

/** The seeded bench page: first render with data, switching, older history, scrolling. */
async function measureBench(browser, origin) {
  const { context, tab } = await page(browser);
  await tab.goto(`${origin}/bench/bench/index.html`);
  const startup = await tab.evaluate(async () => {
    const result = await window.__bench.startup;
    const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? NaN;
    return { ...result, fcp };
  });
  await tab.evaluate(() => window.__bench.sleep(500));

  // Switch through the long threads (each holds a 100-item resumed page) and some short ones.
  const switches = await tab.evaluate(async () => {
    const { store, data, measure, sleep } = window.__bench;
    store.setState({ preview: true });
    const long = [];
    const short = [];
    const order = [...data.longIds.slice(1), data.longIds[0]];
    for (const id of order) { long.push(await measure(() => store.getState().selectThread(id))); await sleep(100); }
    const shortIds = data.threads.filter((thread) => !data.longIds.includes(thread.sessionId)).slice(0, 4).map((thread) => thread.sessionId);
    for (const id of shortIds) { short.push(await measure(() => store.getState().selectThread(id))); await sleep(100); }
    await measure(() => store.getState().selectThread(data.longIds[0]));
    return { long, short };
  });

  // Page five older pages into the first long thread through the history button.
  const history = await tab.evaluate(async () => {
    const { store, data, measure, sleep } = window.__bench;
    store.setState({ preview: false });
    await sleep(200);
    document.querySelector("dialog.hero")?.dispatchEvent(new Event("cancel", { cancelable: true }));
    await sleep(400);
    const pages = [];
    for (let page = 0; page < 5; page += 1) {
      const button = document.querySelector(".history-btn");
      if (!button) break;
      const id = data.longIds[0];
      const before = store.getState().threads.find((thread) => thread.sessionId === id).items.length;
      pages.push(await measure(async () => {
        button.click();
        while (store.getState().threads.find((thread) => thread.sessionId === id).items.length === before) await sleep(5);
      }));
      await sleep(100);
    }
    return pages;
  });

  // Scroll the 600-item thread top to bottom at a fast trackpad pace.
  const scroll = await tab.evaluate(() => window.__bench.scrollToTop(150));

  // Leave and come back to the thread with all its history in memory.
  const reopen = await tab.evaluate(async () => {
    const { store, data, measure, sleep } = window.__bench;
    store.setState({ preview: true });
    const samples = [];
    for (let round = 0; round < 3; round += 1) {
      await measure(() => store.getState().selectThread(data.longIds[1]));
      await sleep(100);
      samples.push(await measure(() => store.getState().selectThread(data.longIds[0])));
      await sleep(100);
    }
    return samples;
  });
  // Open each screen from the thread view and close it again; the first open
  // pays for any lazy chunk, the second shows the steady cost.
  const screens = await tab.evaluate(async () => {
    const { store, measure, sleep } = window.__bench;
    const state = () => store.getState();
    const screen = async (open, close) => {
      const first = await measure(open);
      await measure(close);
      await sleep(100);
      const again = await measure(open);
      await measure(close);
      await sleep(100);
      return { first, again };
    };
    const result = {};
    result.palette = await screen(() => state().setPaletteOpen(true), () => state().setPaletteOpen(false));
    for (const tab of ["General", "Models", "Permissions", "Agent", "Extensions", "Usage"]) {
      result[`settings.${tab}`] = await screen(() => state().setSettingsOpen(true, tab), () => state().setSettingsOpen(false));
    }
    for (const tab of ["changes", "files", "activity"]) {
      result[`dock.${tab}`] = await screen(() => { state().setDockTab(tab); state().setDockOpen(true); }, () => state().setDockOpen(false));
    }
    result.find = await screen(() => state().setFindOpen(true), () => state().setFindOpen(false));
    result.threadSearch = await screen(() => state().setThreadSearchOpen(true), () => state().setThreadSearchOpen(false));
    return result;
  });
  await context.close();
  return { startup, switches, history, scroll, reopen, screens };
}

try {
  const appDir = join(temporary, "app");
  const benchDir = join(temporary, "bench");
  await buildTo(appDir);
  await buildTo(benchDir, join(desktop, "bench/index.html"));
  const server = await serve(temporary);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await launch();
  const startups = [];
  const benches = [];
  try {
    // One warm-up of each, so the first measured run does not pay for disk caches.
    await measureStartup(browser, origin);
    await measureBench(browser, origin);
    for (let run = 0; run < runs; run += 1) {
      startups.push(await measureStartup(browser, origin));
      benches.push(await measureBench(browser, origin));
      process.stderr.write(".");
    }
  } finally {
    await browser.close();
    server.close();
  }
  process.stderr.write("\n");
  const pick = (list, key) => list.map((entry) => entry[key]);
  const flat = (list) => list.flat();
  const switchLong = flat(benches.map((bench) => bench.switches.long));
  const switchShort = flat(benches.map((bench) => bench.switches.short));
  const history = flat(benches.map((bench) => bench.history));
  const reopen = flat(benches.map((bench) => bench.reopen));
  const deltas = flat(benches.map((bench) => bench.scroll.deltas.slice(1)));
  const summary = {
    label: values.label,
    throttle,
    runs,
    "startup.shell": median(pick(startups, "shell")),
    "startup.jsKB": median(pick(startups, "js")) / 1024,
    "startup.cssKB": median(pick(startups, "css")) / 1024,
    "startup.fontKB": median(pick(startups, "fonts")) / 1024,
    "seeded.evaluated": median(benches.map((bench) => bench.startup.evaluated)),
    "seeded.renderPaint": median(benches.map((bench) => bench.startup.render.paint)),
    "seeded.renderSettled": median(benches.map((bench) => bench.startup.render.settled)),
    "seeded.renderBlocking": median(benches.map((bench) => bench.startup.render.blocking)),
    "switchLong.paint": median(pick(switchLong, "paint")),
    "switchLong.settled": median(pick(switchLong, "settled")),
    "switchLong.blocking": median(pick(switchLong, "blocking")),
    "switchShort.paint": median(pick(switchShort, "paint")),
    "switchShort.blocking": median(pick(switchShort, "blocking")),
    "history.paint": median(pick(history, "paint")),
    "history.settled": median(pick(history, "settled")),
    "history.blocking": median(pick(history, "blocking")),
    "reopen600.paint": median(pick(reopen, "paint")),
    "reopen600.settled": median(pick(reopen, "settled")),
    "reopen600.blocking": median(pick(reopen, "blocking")),
    "scroll.frames": median(benches.map((bench) => bench.scroll.deltas.length)),
    "scroll.meanFrame": deltas.reduce((sum, value) => sum + value, 0) / deltas.length,
    "scroll.p95Frame": percentile(deltas, 95),
    "scroll.jank>50ms": median(benches.map((bench) => bench.scroll.deltas.filter((delta) => delta > 50).length)),
    "scroll.blankFrames": median(benches.map((bench) => bench.scroll.blank)),
    "scroll.blocking": median(benches.map((bench) => bench.scroll.blocking)),
  };
  for (const name of Object.keys(benches[0].screens)) {
    for (const visit of ["first", "again"]) {
      const samples = benches.map((bench) => bench.screens[name][visit]);
      summary[`open.${name}.${visit}`] = median(pick(samples, "paint"));
      summary[`open.${name}.${visit}Blocking`] = median(pick(samples, "blocking"));
    }
  }
  for (const [key, value] of Object.entries(summary)) {
    console.log(`${key.padEnd(40)} ${typeof value === "number" ? value.toFixed(1) : value}`);
  }
  if (values.out) await writeFile(values.out, JSON.stringify({ summary, startups, benches }, null, 2));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
