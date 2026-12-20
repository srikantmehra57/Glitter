# Glitter

[![CI](https://github.com/srikantmehra57/Glitter/actions/workflows/ci.yml/badge.svg)](https://github.com/srikantmehra57/Glitter/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/srikantmehra57/Glitter)](LICENSE)

A native desktop app for coding agents. You chat with the agent, approve its
commands, set reasoning effort, and review its changes in one window.

> [!IMPORTANT]
> Glitter is an independent open-source project and is not affiliated with Meta.

## Overview

Glitter is for developers who want a focused GUI for long agent sessions. Its
built-in **Harness** agent calls the model provider you choose and runs tools
in your workspace. Connect with a ChatGPT plan, your own API key, a custom
endpoint, or a model served on this Mac by Ollama or LM Studio.

Harness is the app's agent. Earlier builds could also drive Muse and ACP agent
CLIs; those integrations are no longer included. Their histories remain in the
respective CLIs' own storage and are not converted into Harness threads.

Glitter was called Muse Code Desktop until the rename. On first launch it moves
an existing install's settings, threads, snapshots, logs and keychain entries
across; see [Upgrading from Muse Code Desktop](#upgrading-from-muse-code-desktop).

**Status: beta (0.1.0), unreleased.** The app is complete enough for daily use,
and every automated gate passes. It is built for macOS 13 or later only; there
are no Windows or Linux versions. No signed build has been published yet; see [Known limitations](#known-limitations).

## Features

- **A built-in agent that needs no CLI.** Harness reads, searches and edits files
  in the workspace and runs commands under the OS sandbox. It works in Plan mode
  and ends a plan with your approval, asks you questions when it needs a
  decision, keeps a checklist it updates as it works, hands subtasks to
  subagents, and uses skills and MCP servers. Its threads stay on this Mac, and
  a key leaves it only in the request to the provider that issued it.
- **A shared Browser for UI verification.** Harness can open a local dev server
  or another http(s) page, inspect accessibility refs and console errors,
  navigate, click, fill forms and capture screenshots it can see. The Browser
  side panel shows the same fresh Chromium page and lets you navigate and take
  control. It is separate from your normal browser profile, streams only while
  visible, and closes with its workspace grant. Browser control asks per web
  origin in Ask and Auto; inspection stays available in Plan mode.
- **Providers, endpoints and models.** Fourteen providers are built in —
  Anthropic, OpenAI, Google Gemini, OpenRouter, Cline API, Kilo API, Meta Model API, xAI,
  DeepSeek, Groq, Mistral, NVIDIA NIM, and Ollama and LM Studio on this Mac —
  and you can add any number of custom endpoints, each named and typed
  (OpenAI-compatible or Anthropic) and keyed in the keychain. Settings → Models
  is a model library: switch models or whole providers in and out of the picker,
  and **Test** a model to see how long it answers in, or why it fails.
- **Sign in with ChatGPT.** In **Settings → Models**, choose
  **Continue with ChatGPT**. After granting permission in your browser, open
  the **ChatGPT plan** catalog and add a model to your library. When you select
  that model for a thread, eligible requests use your ChatGPT plan. Manage your
  limits in [ChatGPT usage settings](https://chatgpt.com/settings/usage).
- **Workspaces and threads.** Open local folders through the native picker. The
  sidebar groups threads under their workspace, flags the ones that are running
  or need you, and searches across every workspace at once. Pin, rename,
  archive or delete a thread, export its saved messages as Markdown, or give it
  its own git worktree. Export redaction is best effort; review a file before
  sharing it.
- **A turn that reads as one story.** The agent's mark and name once per turn,
  its notes folded away as it moves on, and its work hung on a quiet rail — one
  line when collapsed, a list of steps with their outcome, duration and path or
  command when opened. Streaming answers, plans, tool output, subagents,
  background tasks and goals all sit on that rail. A context compaction is a
  centred seam, the changed files form one review card, and the turn closes with
  a single **Done** line: duration, input and output tokens, estimated cost and the model,
  with Undo beside it.
- **Approvals.** Permission modes are Ask, Auto and Full access, the same for
  every agent and model, decided by the app. File edits run without asking in
  Ask and Auto. Protected files (agent
  instructions such as `AGENTS.md`, `.glitter/`, `.env` files and key files,
  set in Settings → Permissions) ask before every change in every mode, Full
  access included, and the agent's shell cannot write them; nothing inside
  `.git` can be edited by the agent at all. An edit that asks shows a diff
  preview, each choice explains its scope,
  approvals expire after 10 minutes, and there are keyboard shortcuts (`⌘Y`,
  `⌘⇧Y`, `⌘⌫`).
- **Package caches.** On macOS, commands and stdio MCP servers may write the
  standard npm, Cargo, Gradle, Maven, Go, Bun and Yarn cache folders. These are
  shared across workspaces and can contain executable package code. Toolchain
  binaries, configuration, credentials and custom locations outside the writable
  roots need your own setup or a cache inside the workspace. The
  [cache policy](docs/DECISIONS.md#package-managers-share-bounded-writable-caches)
  lists the folders and tradeoffs; network permissions still apply.
- **Composer.** Model, reasoning-effort and permission pickers — models are
  reached through an icon rail of providers. `@` file mentions from a workspace
  file index, slash prompt macros, file and image attachments by picker or drag
  and drop, and steer or queue while a turn runs.
- **Changes dock.** Changed files and unified diffs from git. Stage, commit,
  push, discard files or single hunks, comment on a line and send it back to the
  agent, switch branches and open pull requests. A file tree with a read-only
  viewer and a real terminal pane sit in the same dock, and Find searches the
  thread.
- **Undo.** Every turn keeps a file snapshot, so Undo returns the workspace to
  how it was before the turn and Reapply puts the work back.
- **Context that fits.** Before a call, Harness estimates the request against the
  model's window and summarizes long histories as they approach the input limit.
  It reserves the output limit it requests, with a bounded fallback when the
  model does not provide one. An unknown window uses a provisional 32,768-token
  budget; set the model's window in Settings → Models if you know it.
  The estimates are not provider token counts.
  You can also use `/compact` or **Compact now** in the context card. The latest
  request, including its images, stays in context and the full transcript stays
  on disk. If summarization fails, Harness can still shorten old tool output to
  fit, with a notice when it does so.
- **Usage.** A local token and cost ledger: today's total, a year of activity,
  a 7- or 30-day trend per model, provider share, streaks and the longest turn,
  and a per-call trajectory for each turn. Days and legend entries answer on
  hover.
- **Extensions.** Settings → Extensions installs curated skills, MCP servers and
  plugins from a bundled store in one click, with no CLI and no download,
  alongside the skills, plugins and servers already on this Mac.
- **Appearance.** Light, dark or system, with three dark depths (Subtle, Mid,
  Pure black), nine accents, sidebar tint and translucency, ten thinking-orb
  styles, and motion that steps aside under `prefers-reduced-motion`.
- **Desktop integration.** Native menu bar, command palette (`⌘K`), OS
  notifications, haptics, and Settings as a full-window
  page of twelve sections in four groups.

## Tech stack

| Layer | Technology |
|---|---|
| Native shell | Rust, Tauri 2 (OS webview, no bundled Chromium) |
| UI | React 19, TypeScript, Zustand, design tokens in CSS on a Tailwind v4 theme layer, lucide-react |
| Agent bridge | Node (bundled runtime), line-delimited JSON over stdio |
| Browser verification | Playwright 1.64 driving an installed, native-pinned Chromium; fresh incognito contexts and raster-only panel frames |
| Built-in harness | HTTPS to Anthropic Messages, OpenAI Responses and OpenAI-compatible Chat Completions, with tools confined by workspace permissions and the OS sandbox |
| Storage | `glitter.json` for settings, the OS keychain for secrets and workspace grants, JSONL for harness threads |
| Tests | `node:test`, Vitest + Testing Library, `cargo test` with Tauri's mock runtime |
| Website | Vite, three.js, Lenis (`apps/website`) |

## Architecture

```text
React UI ──invoke──▶ Rust shell ──NDJSON/stdio──▶ Harness ──▶ Model providers
          ◀─events──            ◀──────────────             (your keys)
```

The Rust shell is the trust boundary. It allowlists and type-checks every
request from the webview, authorizes file and git access through workspace
grants created by the folder picker, keeps credentials out of the renderer, and
verifies the bundled bridge before running it. Details are in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Repository structure

```text
apps/
├── desktop/               The desktop app
│   ├── src/               React renderer
│   │   ├── components/    One file per UI surface (+ *.test.tsx DOM tests)
│   │   ├── lib/           Store, IPC, types, theme, usage charts, pure helpers
│   │   └── test/          Vitest setup
│   └── src-tauri/         Rust shell: commands, IPC validation, grants, packaging config
└── website/               Marketing site (independent of the app)
packages/
└── glitter-harness/       Node bridge and CLI: providers, tools, permissions,
                           skills, MCP, delegation, context fitting, isolation
tests/                     Node test suite and fixtures (fake agents, stub bridge)
scripts/                   Release and verification scripts
docs/                      Architecture, development, agent guide, decisions, design, releasing
```

## Getting started

**Prerequisites:**

- Node.js 22.22.2, 24.15 or newer (CI uses 24; the DOM test tooling does not run
  on Node 20)
- Rust stable
- Git
- For the built-in agent: an API key for one model provider, added under
  **Settings → Models**, or a local server such as Ollama. No key is needed to
  open the app and try the UI.
**Install and run:**

```bash
npm install
npm run dev          # native app with hot reload
npm run dev:ui       # UI only, in a browser, with mock data (no Rust or CLI needed)
```

**Use the `glitter` command:**

The app ships a terminal CLI that runs the same Harness agent. Install the
launcher once, after Glitter is in `/Applications`:

```bash
npm run install:cli      # writes ~/.local/bin/glitter (--bin to choose, --uninstall to remove)
glitter                  # chat in the current folder, with approvals
glitter -p "explain src/main.ts" --output-format json   # one prompt, then exit
glitter -c               # continue this folder's latest thread
glitter models           # models in your library
glitter memory list      # global memory titles; add --trust for this project
glitter --help
```

`glitter memory list` shows titles and IDs, not saved bodies. `glitter memory
save <global|project> <title>` reads the body from stdin. `glitter memory delete
<global|project> <id> --yes` deletes one entry. Add `--trust` for project scope;
these commands do not contact a model provider.

The launcher runs the CLI inside the app with the app's bundled Node, so it
needs no Node install. From a checkout, `npm run build:bridge` and then
`./node_modules/.bin/glitter` runs the source build instead.

The CLI shares the app's provider keys (read from the Keychain entry Settings →
Providers writes; macOS may ask once whether `security` may read it), its model
library, default model, permission mode and permission rules, and its thread
store: a thread started in the terminal opens in the app, and the reverse.
Only one process can have a thread open for writing. Close it in the other
app or CLI (or quit that process) before reopening it; listing threads still
works. CLI `/new` and `/resume` release the previous thread.
Environment variables such as `ANTHROPIC_API_KEY` override saved keys, and
`ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` point a provider at a proxy (https, or
http on this machine). Permission modes are `read-only`, `ask` (default),
`auto` and `full-access`. A `-p` run has no one to ask, so a step that needs
approval is denied unless `--permission-mode full-access` is set; a change to a
protected file always needs approval, so `-p` refuses it. A saved full-access
default also requires that explicit flag for a headless run. A folder's own
`AGENTS.md`, `CLAUDE.md` and skills load only with `--trust` (the app asks
first), and its MCP servers start only with `--mcp`, which implies `--trust`.

Headless prompts can attach images with `--image <path>` (repeat for up to 20
PNG, JPEG, GIF or WebP files, each at most 10 MB). Relative image paths resolve
against the thread's workspace. The model must support images. Use
`--skill <name>` to invoke an enabled skill; project skills require `--trust`.
An `@path` in a CLI prompt is sent as text, so the agent can read that path with
its normal tools and workspace permissions; it is not an automatic attachment.

In an interactive chat, type `/skill <name> [instructions]` to invoke a skill.
While the agent is working, `/queue <message>` sends a follow-up after the
current turn, `/steer <message>` adds guidance to the running turn, and
`/replace <message>` stops it and starts the new message. A follow-up can use
`/skill`, for example `/queue /skill review Check the tests`. Required
questions hold queued work until answered. Ctrl+C stops the current turn and
removes queued follow-ups; those follow-ups are held in memory, not saved.

When a headless run asks a question, `--output-format json` returns its
`sessionId`, `userInputId`, question IDs and options. To answer it, write a
UTF-8 JSON file and resume the same thread without another prompt:

```json
{
  "sessionId": "h-example",
  "userInputId": "question-id-from-output",
  "response": {
    "action": "answer",
    "answers": [{ "questionId": "q1", "selectedLabel": "Postgres" }]
  }
}
```

```bash
glitter -p -r h-example --answers-file answer.json --output-format json
```

Answer every question once, using an offered `selectedLabel`, an array of
offered `selectedLabels` for multiple selection, or `freeText`; an optional
`note` may accompany an answer. Alternatively, use `{"action":"clarify",
"text":"..."}` or `{"action":"cancel"}` as the response. For a plan review,
select `Approve` explicitly to leave Plan mode, or `Keep planning` to stay.
The file is limited to 64 KiB and must match the currently pending session and
question. Invalid or stale files fail without answering. Answering a question
does not grant tool approval. Stream-JSON reports lifecycle events as they
happen, but holds model text until an item completes so it can redact secrets
that span provider chunks.

**Build an unsigned bundle:**

```bash
npm run build        # apps/desktop/src-tauri/target/release/bundle/
```

The build may download a Node.js runtime from nodejs.org for the bridge sidecar
and verifies its SHA-256. On macOS, install the result as the single
`/Applications/Glitter.app`; see [AGENTS.md](AGENTS.md).

**Test:**

```bash
npm run verify       # every gate: versions, types, lint, rustfmt, Node + DOM + Rust tests,
                     # a11y, contrast, audit, chunk budget, all three builds, clippy
```

### Environment variables

None are required. Settings are stored by the app, and secrets go in the OS
keychain. The optional development and signing variables are listed in
[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#environment-variables).

## Development workflow

| Command | Purpose |
|---|---|
| `npm run dev` / `dev:ui` / `dev:website` | Run the app, the UI preview, or the site |
| `npm run typecheck` | TypeScript for the bridge and the UI |
| `npm run lint` · `check:fmt` · `check:clippy` | oxlint over every JS and TS file; rustfmt; clippy with warnings as errors |
| `npm test` · `npm run test:ui` · `npm run test:native` | Node, DOM and Rust tests |
| `npm run check:versions` · `check:a11y` · `check:contrast` | Manifest agreement, accessible names, WCAG AA contrast of every theme and accent |
| `npm run verify` | All local gates, in sequence |
| `npm run clean` | Remove the three `dist/` folders |

CI runs those gates on macOS (Rust 1.90) and checks the packaged app bundle; the Rust dependency audit runs on Ubuntu. Run the heavy
suites one at a time. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for
debugging, adding features and settings, and common pitfalls.

## Architecture principles

- The Harness session log is the source of truth. The app never simulates agent
  behaviour.
- The renderer is untrusted. Privileged work is authorized in Rust, behind an
  allowlisted verb with a typed DTO, or a dedicated command that takes a
  workspace grant.
- Secrets live only in the OS keychain, and go only to the provider that issued
  them.
- One implementation per concern: one store, one IPC module, one design-token
  set.

Coding agents should start with [AGENTS.md](AGENTS.md).

## Known limitations

- **No published release.** Builds are unsigned and not notarized, so
  Gatekeeper blocks them on other Macs. There's no auto-updater. See
  [docs/RELEASING.md](docs/RELEASING.md).
- **macOS only.** There are no Windows or Linux builds, and the app CI runs on
  macOS. Some platform code for them remains in the source but is not built or
  tested. The platform decision and its review triggers are recorded in
  [DECISIONS.md](docs/DECISIONS.md).
- **Summaries are lossy.** Compaction asks the thread's model to summarize its
  history. A very long transcript may need to omit older middle entries from
  that request, and a summary can miss details. The full transcript remains
  available in the thread.
- **Harness threads are local.** They live in this Mac's app data folder, with no
  sync. The `glitter` CLI uses the same store, so both list the same threads.
  A thread open for writing in one process must be closed there before another
  app or CLI process can continue it. Glitter does not encrypt transcripts itself.
  Enable FileVault in macOS System Settings to protect local data at rest; use
  `fdesetup status` to check whether it is on.
- **Thread lifecycle.** You can fork a saved thread or export it. A fork copies
  saved conversation state without restoring workspace files. Markdown exports
  saved messages; JSON includes more of the saved parent transcript. Exports
  are redacted and bounded, and do not include delegated transcripts.
- **Coverage gaps.** Native dialogs (folder picker, save panel) and a live,
  authenticated end-to-end session aren't covered by automated tests. The
  opt-in [Harness evaluation](evals/harness/README.md) exercises real providers.
- **Large modules.** `packages/glitter-harness/src/harness/host.ts` (~2.5k
  lines) holds the agent's turn loop and session lifecycle; questions,
  delegation, context and compaction, model calls, tool calls, routing, the
  Lead and Builder sessions and the staged Lead-guided turn are collaborators
  beside it (~3.3k lines) that share a `TurnKernel`. The app store is split into slices:
  `apps/desktop/src/lib/store.ts` (~3.4k lines: the state type, shared helpers,
  startup, settings sync and refresh coordination) and `lib/slices/` (eleven
  areas, ~3.4k lines). Native code is split by area: `src-tauri/src/lib.rs`
  (~1.7k lines, mostly commands and app setup) with `git.rs` (~2.2k),
  `bridge.rs`, `grants.rs`, `logging.rs`, `store.rs`, `extensions.rs` and
  `tests.rs`; `plugins.rs` keeps its shared types and tests and puts its five
  areas in `src/plugins/`.
  The startup script is the app itself. The terminal and syntax highlighter
  load later, and `scripts/check-chunks.mjs` fails the build if they move back
  into that script.
- **Leftover data.** Uninstalling leaves local data behind (see below).

For recovery, safe log collection, and the difference between offline and live
checks, see [Operating Glitter](docs/OPERATIONS.md).

## Lean Loop

Every provider and model the built-in agent drives gets one working style,
**Lean Loop**, in its cached system prompt: work from the goal and what done
means, check finished work once instead of re-checking it, keep reasoning out
of replies, prefer general tools, delegate only when it pays, plan to the
turn's real step budget instead of stopping early, and treat IMPORTANT or
MUST as no reason for extra checks. It follows Anthropic's guidance for
agent harnesses on Claude Opus 5.5 (*Unhobbling agent harnesses*). A
project's `AGENTS.md` comes after it and wins where they differ.

It is on by default. Settings → Agent → **Lean Loop** turns it off, and
**Instructions and effect** lists the lines and compares your own recent
turns with it on and off (median steps, tool calls, tokens and time) once
each side has five. For a controlled comparison, run the harness eval both
ways (`--lean-loop=off`; see `evals/harness/README.md`). The CLI reads
`"leanLoop": false` from the same settings file.

## Unattended runs

Settings → Agent → **Run limits** sets how many steps one turn and one
delegated task may take, how long an approval card waits before refusing its
call, and how long a failing provider may be retried before the run gives up.
The defaults (80 steps, 24 per delegated run, 10 minutes, 120 seconds) suit
interactive use. A turn that reaches its step limit while still making
progress — starting or completing Plan steps, writing new file content, or
getting a failing command to pass — gets the same number of steps again, up
to 1,000; a turn that stalled stops.

Longer limits let an unattended run keep going, but a stuck or looping run
also runs longer — and costs more — before it stops. Shorter limits stop sooner
and lose less work. Raising them does not make a failed run resumable: a
thread stopped at the step cap needs a message to continue. An exhausted
provider retry budget fails the turn; the next message starts fresh. A limit
never widens what the agent may do: it only changes how far it gets before
it hands back.

## Uninstall

Removing the app doesn't delete its local data.

| Data | Location |
|---|---|
| Settings and workspace metadata | `~/Library/Application Support/com.glitter.desktop/glitter.json` |
| Built-in harness threads, turn snapshots and worktrees | `~/Library/Application Support/com.glitter.desktop/` |
| Application and security logs | `~/Library/Logs/com.glitter.desktop/` |
| Credentials and workspace grants | Keychain service `com.glitter.desktop` |

The app points its agent process at that harness folder, and the `glitter`
CLI uses the same one (`GLITTER_HARNESS_DIR` overrides it for both).

Session history for the Muse CLI and ACP agents stays in each CLI's own data
directory; Glitter no longer opens those sessions.

## Upgrading from Muse Code Desktop

The app's bundle identifier changed from `com.musecode.desktop` to
`com.glitter.desktop`, which renames its data folder, log folder and keychain
service. Quit Muse Code before you first open Glitter. On that first launch
Glitter:

- moves the settings file (renamed `glitter.json`), built-in harness threads and
  turn snapshots into its own data folder, and the logs into its log folder;
- copies each keychain entry (API key, provider keys, custom endpoint keys,
  workspace grants, agent pins, ACP consent) to the new service, then deletes
  the old one. macOS may ask once per entry whether Glitter can read it; choose
  **Always Allow**.

Worktrees made by Muse Code stay in
`~/Library/Application Support/com.musecode.desktop/worktrees/`, because git and
each agent's session history record their paths. They keep working, and the old
folder is removed once the last of them is. Their branches keep the `muse/`
prefix; new worktrees use `glitter/`. A step that fails is retried on the next
launch. Move `/Applications/Muse Code.app` to the Trash afterwards, and keep only
one Glitter on the Mac.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): processes, trust boundary, data flow, module map
- [docs/REMEDIATION_PLAN.md](docs/REMEDIATION_PLAN.md): the single source of truth — audit fixes and the delivery roadmap (includes context budgeting and production readiness)
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): setup, commands, testing, debugging, conventions
- [docs/DECISIONS.md](docs/DECISIONS.md): architectural decision log
- [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md): tokens, typography, copy, component behavior
- [docs/RELEASING.md](docs/RELEASING.md): versioning, signing, packaging, rollback
- [CHANGELOG.md](CHANGELOG.md) · [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) · [apps/website/README.md](apps/website/README.md)

## License

[MIT](LICENSE). Third-party attributions are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
