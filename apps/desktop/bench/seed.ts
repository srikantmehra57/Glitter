/**
 * Synthetic workspaces and transcripts for `scripts/bench-ui.mjs`.
 *
 * Each turn mirrors a real coding turn: a request, a checklist, reasoning, five
 * tool calls (search, read, edit, patch, a command) and a long Markdown reply
 * with headings, lists, a code block and a table. Ten items per turn, so a
 * resumed page (100 items) is ten turns.
 */
import type { Thread, TranscriptItem, Workspace } from "../src/lib/types";

const FILES = ["apps/desktop/src/App.tsx", "apps/desktop/src/lib/store.ts", "apps/desktop/src/components/Sidebar.tsx", "packages/glitter-harness/src/harness/host.ts", "apps/desktop/src-tauri/src/git.rs"];
const VERBS = ["Refactor", "Add", "Fix", "Speed up", "Document", "Test", "Split", "Rename"];
const NOUNS = ["the sidebar search", "thread paging", "the review dock", "git status refresh", "the composer", "model routing", "approval cards", "the terminal pane"];

function reply(turn: number, file: string, tag: string): string {
  // `tag` makes every paragraph unique to its thread and turn, as real replies are.
  return [
    `Done with step ${turn} of ${tag}: ${VERBS[turn % VERBS.length].toLowerCase()} ${NOUNS[turn % NOUNS.length]}.`,
    "",
    "## What changed",
    "",
    `The change keeps state in \`lib/store.ts\` and leaves \`${file}\` rendering it. Each piece is small enough to review on its own, and the tests cover the paths that moved (${tag}).`,
    "",
    `### Details for ${tag}`,
    "",
    `- **UI** — the component reads one selector and re-renders only when turn ${turn} changes.`,
    `- **State** — a zustand slice owns the request ${tag}, so a slower older answer can never win.`,
    `- **Bridge** — events fold into \`thread.items\` in order, keyed by item id (${tag}).`,
    "",
    `1. The composer calls \`sendPrompt\` for ${tag}, which writes a \`userMessage\` item.`,
    `2. Tool calls, reasoning and messages stream in as keyed updates (${tag}).`,
    `3. The timeline groups items into runs and renders each step of ${tag}.`,
    "",
    "```ts",
    `export function select${turn}(state: AppStore) { // ${tag}`,
    "  const thread = state.threads.find((item) => item.sessionId === state.selectedSessionId);",
    "  if (!thread) return null;",
    `  return thread.items.filter((item) => item.turnId === "turn-${turn}");`,
    "}",
    "```",
    "",
    "| Surface | File | Renders |",
    "|---|---|---|",
    `| Timeline | \`AgentTimeline.tsx\` | Steps, plans, receipts of ${tag} |`,
    `| Composer | \`Composer.tsx\` | Draft, attachments, effort (${tag}) |`,
    `| Review | \`${file.split("/").pop()}\` | Changed files, diffs |`,
    "",
    `> Threads persist across launches (${tag}), and an interrupted run is labeled rather than silently dropped.`,
  ].join("\n");
}

export function turnItems(sessionId: string, turn: number, recordedAt: string): TranscriptItem[] {
  const turnId = `${sessionId}:turn-${turn}`;
  const file = FILES[turn % FILES.length];
  const id = (suffix: string) => `${sessionId}:${turn}:${suffix}`;
  return [
    { itemId: id("u"), kind: "userMessage", status: "completed", turnId, recordedAt, text: `${VERBS[turn % VERBS.length]} ${NOUNS[(turn * 3) % NOUNS.length]} so it stays fast with a thousand threads (step ${turn}).` },
    { itemId: id("plan"), kind: "taskChecklist", status: "completed", turnId, plan: [
      { id: "p1", text: "Read the current code", status: "completed" },
      { id: "p2", text: "Make the change", status: "completed" },
      { id: "p3", text: "Run the tests", status: "completed" },
    ] },
    { itemId: id("r"), kind: "reasoning", status: "completed", turnId, summary: [`Read ${file}, then change the smallest surface that fixes it.`], text: `I'll read ${file} first and check which callers depend on the current behaviour before editing anything.` },
    { itemId: id("search"), kind: "toolCall", status: "completed", turnId, tool: "codebase_search", args: JSON.stringify({ query: NOUNS[turn % NOUNS.length] }), durationMs: 840, visibleOutput: FILES.join("\n") },
    { itemId: id("read"), kind: "toolCall", status: "completed", turnId, tool: "read_file", args: JSON.stringify({ path: file }), durationMs: 120, visibleOutput: `export function App() {\n  return <Shell turn={${turn}} />\n}` },
    { itemId: id("note"), kind: "agentMessage", status: "completed", turnId, text: `The shell already has a clear state boundary for ${sessionId} step ${turn}. I'll preserve it and keep the change inside the component.` },
    { itemId: id("edit"), kind: "toolCall", status: "completed", turnId, tool: "edit_file", args: JSON.stringify({ path: file, old_string: ".surface {\n  color: var(--ink);\n}", new_string: `.surface {\n  color: var(--ink);\n  background: var(--surface-${turn % 3});\n}` }), durationMs: 640, visibleOutput: "Updated the surface tokens.", presentation: { kind: "edit", path: file, oldText: ".surface {\n  color: var(--ink);\n}", newText: `.surface {\n  color: var(--ink);\n  background: var(--surface-${turn % 3});\n}` } },
    { itemId: id("patch"), kind: "toolCall", status: "completed", turnId, tool: "apply_patch", args: JSON.stringify({ path: "src/widget.ts", patch: `diff --git a/src/widget.ts b/src/widget.ts\n--- a/src/widget.ts\n+++ b/src/widget.ts\n@@ -1,3 +1,4 @@\n export function widget() {\n-  return null;\n+  const label = "ready ${turn}";\n+  return label;\n }\n` }), durationMs: 890, visibleOutput: "Applied patch to 1 file." },
    { itemId: id("cmd"), kind: "toolCall", status: "completed", turnId, tool: "bash", commandText: "npm test --silent", args: JSON.stringify({ command: "npm test --silent" }), exitCode: 0, durationMs: 2100, visibleOutput: `${20 + (turn % 9)} tests passed`, presentation: { kind: "terminal", command: "npm test --silent", exitCode: 0 } },
    { itemId: id("a"), kind: "agentMessage", status: "completed", turnId, recordedAt, text: reply(turn, file, `${sessionId}/${turn}`) },
  ];
}

export type BenchSeed = {
  workspaces: Workspace[];
  threads: Thread[];
  /** Long threads in the first workspace, newest first, as the sidebar lists them. */
  longIds: string[];
  /** Every item of each long thread, oldest first: what the saved log holds. */
  full: Map<string, TranscriptItem[]>;
};

/**
 * `workspaces` folders of `threads` rows each. The first `long` threads of the
 * first workspace carry `turns` turns, of which the newest `loaded` are in
 * memory (a resumed page is 10 turns); the rest are short.
 */
export function seed(options: { workspaces: number; threads: number; long: number; turns: number; loaded: number }): BenchSeed {
  const workspaces: Workspace[] = [];
  const threads: Thread[] = [];
  const longIds: string[] = [];
  const full = new Map<string, TranscriptItem[]>();
  const now = Date.now();
  for (let w = 0; w < options.workspaces; w += 1) {
    const path = `/Users/you/project-${w}`;
    workspaces.push({ id: `ws-${w}`, path, name: `project-${w}`, grantId: `grant-${w}` });
    for (let t = 0; t < options.threads; t += 1) {
      const sessionId = `bench-${w}-${t}`;
      const long = w === 0 && t < options.long;
      const turns = long ? options.turns : 2;
      const order = now - (w * options.threads + t) * 60_000;
      const recordedAt = new Date(order).toISOString();
      const items: TranscriptItem[] = [];
      for (let n = 0; n < turns; n += 1) items.push(...turnItems(sessionId, n, recordedAt));
      const loadedTurns = long ? Math.min(turns, options.loaded) : turns;
      const shown = items.slice((turns - loadedTurns) * 10);
      const exhausted = shown.length === items.length;
      if (long) { longIds.push(sessionId); full.set(sessionId, items); }
      threads.push({
        sessionId,
        agentId: "harness",
        workspacePath: path,
        title: `${VERBS[t % VERBS.length]} ${NOUNS[(t + w) % NOUNS.length]} #${t}`,
        order,
        updatedAt: recordedAt,
        status: "idle",
        unread: false,
        items: shown,
        opened: true,
        historyExhausted: exhausted,
        historyCursor: exhausted ? null : shown[0].itemId,
        lastOutcome: "completed",
        lastTurnId: shown[shown.length - 1]?.turnId,
        config: { agentId: "harness" },
      } as Thread);
    }
  }
  return { workspaces, threads, longIds, full };
}
