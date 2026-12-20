/**
 * Bench page: the real App, seeded with many workspaces and long transcripts.
 * `scripts/bench-ui.mjs` builds it in production mode and drives it through
 * `window.__bench`. It never ships: the app's own entry is ../index.html.
 */
import ReactDOM from "react-dom/client";
import App from "../src/App";
import { useAppStore } from "../src/lib/store";
import { MOCK_THREADS } from "../src/lib/mock";
import { seed } from "./seed";

// Everything the static imports cost (download, parse, evaluate) is behind this line.
const evaluated = performance.now();

const params = new URLSearchParams(window.location.search);
const option = (name: string, fallback: number) => Number(params.get(name) ?? fallback);

type Sample = { paint: number; settled: number; blocking: number; frames: number };

const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Time an action: to the first frame painted after it, and to the last DOM
 * change before the page went quiet. `blocking` sums long-animation-frame
 * blocking time across the window, the main-thread time a user would feel.
 */
async function measure(action: () => unknown, quietMs = 150, maxMs = 15_000): Promise<Sample> {
  const frames: PerformanceEntry[] = [];
  const observer = new PerformanceObserver((list) => frames.push(...list.getEntries()));
  observer.observe({ type: "long-animation-frame", buffered: false });
  let lastChange = performance.now();
  const mutations = new MutationObserver(() => { lastChange = performance.now(); });
  mutations.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  const started = performance.now();
  lastChange = started;
  const result = action();
  await nextPaint();
  const paint = performance.now() - started;
  if (result instanceof Promise) await result;
  while (performance.now() - lastChange < quietMs && performance.now() - started < maxMs) await sleep(16);
  const settled = Math.max(paint, lastChange - started);
  await sleep(0);
  observer.disconnect();
  mutations.disconnect();
  const loaf = frames as Array<PerformanceEntry & { blockingDuration: number }>;
  return { paint, settled, blocking: loaf.reduce((sum, entry) => sum + entry.blockingDuration, 0), frames: loaf.length };
}

/** Scroll the transcript from the bottom to the top in fixed steps, one per frame. */
async function scrollToTop(stepPx: number, maxFrames = 600) {
  const scroller = document.querySelector<HTMLElement>(".conversation[role=region]");
  if (!scroller) throw new Error("no transcript scroller");
  scroller.scrollTop = scroller.scrollHeight;
  await sleep(300);
  const frames: PerformanceEntry[] = [];
  const observer = new PerformanceObserver((list) => frames.push(...list.getEntries()));
  observer.observe({ type: "long-animation-frame", buffered: false });
  const deltas: number[] = [];
  let blank = 0;
  let last = performance.now();
  for (let index = 0; index < maxFrames; index += 1) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const now = performance.now();
    deltas.push(now - last);
    last = now;
    // A placeholder still inside the viewport after a frame is a blank the reader saw.
    const view = scroller.getBoundingClientRect();
    for (const placeholder of scroller.querySelectorAll<HTMLElement>(".run-placeholder")) {
      const box = placeholder.getBoundingClientRect();
      if (box.bottom > view.top && box.top < view.bottom) { blank += 1; break; }
    }
    if (scroller.scrollTop <= 0) break;
    scroller.scrollTop = Math.max(0, scroller.scrollTop - stepPx);
  }
  await sleep(50);
  observer.disconnect();
  const loaf = frames as Array<PerformanceEntry & { blockingDuration: number }>;
  return { deltas, blank, blocking: loaf.reduce((sum, entry) => sum + entry.blockingDuration, 0) };
}

const data = seed({
  workspaces: option("workspaces", 12),
  threads: option("threads", 80),
  long: option("long", 6),
  turns: option("turns", 60),
  loaded: option("loaded", 10),
});

// The mock bridge serves `sessionHistory` from MOCK_THREADS, so "Load earlier
// messages" pages through each long thread's whole log.
for (const thread of data.threads) {
  const items = data.full.get(thread.sessionId);
  if (items) MOCK_THREADS.push({ ...thread, items });
}

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);

const startup = (async () => {
  await useAppStore.getState().hydrate();
  const hydrated = performance.now();
  useAppStore.setState({
    preview: false,
    workspaces: data.workspaces,
    threads: data.threads,
    selectedWorkspaceId: data.workspaces[0].id,
    selectedSessionId: data.longIds[0],
    loadedWorkspaces: data.workspaces.map((workspace) => workspace.id),
    onboardingDismissed: true,
  } as never);
  const render = await measure(() => root.render(<App />));
  return { evaluated, hydrated, render };
})();

declare global {
  interface Window { __bench: unknown }
}

window.__bench = {
  store: useAppStore,
  data,
  startup,
  measure,
  scrollToTop,
  nextPaint,
  sleep,
};
