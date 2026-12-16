# macOS Menu-Bar Progress Tracker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a live-only macOS 27.3 Live-Activity-styled dark capsule pill in the macOS menu bar with a click-to-open native SwiftUI/AppKit popover card showing Glitter's real-time task progress, elapsed time, tokens spent, and Open / Stop / Dismiss controls.

**Architecture:** React derives a bounded, privacy-sanitized `MenuBarProgressSnapshot` from `useAppStore` (reusing existing protocol helpers) and pushes semantic changes via a new Tauri command `set_menu_bar_progress` (throttled ~250ms while streaming, immediate on phase transitions; no 1s JS timer spam). Rust validates and bounds the snapshot in `menu_bar_progress.rs`, forwards JSON over a C FFI boundary to a Swift static library (`swift/MenuBarProgress.swift`, compiled by `build.rs` on macOS), and relays `open` / `stop` / `dismiss` callbacks back to the webview as `"menu-bar-action"` events. Swift manages a lazily created `NSStatusItem` with a dark capsule pill, local 1s timer, reduced-motion-aware waveform bars, and macOS 27's `NSStatusItemExpandedInterfaceDelegate` (with `NSPopover` fallback on pre-27 SDKs/OSes).

**Tech Stack:** TypeScript, React 19, Zustand, Vitest, Rust (Tauri 2), Swift 6 (`AppKit`, `SwiftUI`, `QuartzCore`, `Foundation`).

**Spec:** [docs/superpowers/specs/2026-12-16-macos-menu-bar-progress-design.md](../specs/2026-12-16-macos-menu-bar-progress-design.md)

## Global Constraints

- Platform: macOS 13.0 minimum (`tauri.conf.json` `minimumSystemVersion: "13.0"`), tested on macOS 27.3; non-macOS Rust targets must compile as a clean no-op stub.
- Signing: Unsandboxed, ad-hoc signed (`signingIdentity: "-"`), passing `/usr/bin/codesign --verify --deep --strict` in `scripts/install-desktop-build.sh`. No new third-party Rust crates or npm packages (keeps `THIRD_PARTY_LICENSES.txt` / `npm run check:notices` unchanged).
- CI compatibility: `build.rs` must probe `xcrun --show-sdk-version` and only pass `-D HAS_MACOS_27_SDK` when SDK >= 27.0 so older `macos-latest` CI runners compile cleanly via the `NSPopover` fallback.
- Design system (`AGENTS.md`): Follow `docs/DESIGN_SYSTEM.md` (Seam palette, tabular numerals, protocol-honest progress — never fabricate `%`, brand Seam mark always gold, hidden > disabled > fake) and document the new surface in `docs/DESIGN_SYSTEM.md` in the same commit.
- Privacy: Never expose raw prompt bodies, shell command arguments, search queries, URLs, file contents, or secrets in the menu bar pill or popover.
- Verification (`AGENTS.md`): `npm run verify` and `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings` must pass before handoff; `npm run build:install` builds and installs `/Applications/Glitter.app`.
- Git hygiene: The working tree may contain unrelated uncommitted work; stage only the files belonging to each task.

## Review Focus

1. **Clock skew / missing `turnStartedAt`:** A restored running thread without `turnStartedAt` or with a future timestamp must clamp to a valid non-future `startedAtEpochMs` (never showing negative elapsed time or resetting on every store update). Tested in Task 2.
2. **Zombie pill on archive/delete/disable/preview:** Archiving or deleting a running/lingering thread, entering preview mode, or disabling `menuBarProgress` must immediately clear the tracked run (leaving `runs: []` and hiding the `NSStatusItem` + stopping its timers). Tested in Task 2 and Task 5.
3. **Malformed or oversized IPC payloads across Rust→Swift FFI:** Invalid `sessionId`, unknown fields, NUL bytes, >8 runs, >12 plan steps, or oversized strings must be rejected or clamped in Rust before reaching `extern "C"`. Tested in Task 3.
4. **Idle `waitingInput` dismiss vs re-trigger:** Dismissing an idle `waitingInput` run hides it locally for that `userInputVersion` without calling `stopTurn` or `respondUserInput`, and must immediately reappear if a newer `userInputVersion` arrives or a new turn begins; `canStop` is strictly `false` when `thread.status !== "running"`. Tested in Task 2 and Task 5.
5. **Sensitive tool arguments leaking into OS menu bar:** Shell commands with bearer tokens/flags, search patterns, web URLs, and reasoning prose must sanitize to generic verbs (with file basenames only for reads/edits) and never cross into `activityLabel`. Tested in Task 2.

---

### File Map

| File | Responsibility |
|---|---|
| `apps/desktop/src/lib/types.ts` | Add `menuBarProgress?: boolean` to `Settings` and `true` to `DEFAULT_SETTINGS`. |
| `apps/desktop/src/lib/settingsPersistence.ts` | Persist and normalize `menuBarProgress` (`menuBarProgress !== false`). |
| `apps/desktop/src/lib/settingsNav.ts` | Index `menu-bar-progress` in `SETTINGS_INDEX` and General keywords. |
| `apps/desktop/src/components/SettingsGeneral.tsx` | Render macOS-only `Menu bar progress` `SwitchRow` under Notifications. |
| `apps/desktop/src/lib/store.ts` | Extend `stopTurn(sessionId?: string)` to target a specific session when provided. |
| `apps/desktop/src/lib/menuBarProgress.ts` | Pure snapshot types, `describeMenuBarActivity()`, `MenuBarTracker`, `buildMenuBarProgressSnapshot()`, and throttled sync controller. |
| `apps/desktop/src/lib/menuBarProgress.test.ts` | Unit tests for snapshot building, sanitization, linger/dismiss, multi-run priority, and sync throttling/actions. |
| `apps/desktop/src/lib/bridge.ts` | Add `setMenuBarProgress()` and `onMenuBarAction()` Tauri wrappers. |
| `apps/desktop/src/App.tsx` | Wire `useMenuBarProgress()` hook guarded by `isTauri() && isMacPlatform()`. |
| `apps/desktop/src-tauri/build.rs` | Compile `swift/MenuBarProgress.swift` into `$OUT_DIR/libglitter_menubar.a` on macOS with SDK 27+ detection and Swift runtime linking. |
| `apps/desktop/src-tauri/src/menu_bar_progress.rs` | Rust DTO validation/clamping, C FFI bridge, macOS window activation & event emission, non-macOS no-op stub, and unit tests. |
| `apps/desktop/src-tauri/src/lib.rs` | Register `menu_bar_progress` module, command `set_menu_bar_progress`, init in `setup()`, and `shutdown()` on window destroy / app exit. |
| `apps/desktop/src-tauri/swift/MenuBarProgress.swift` | Native `@MainActor` `NSStatusItem` dark capsule pill, local 1s timer, reduced-motion waveform bars, macOS 27 `NSStatusItemExpandedInterfaceDelegate` + `NSPopover` fallback, SwiftUI progress popover card, and VoiceOver labels. |
| `docs/DESIGN_SYSTEM.md` | Document the macOS menu-bar progress pill and popover contract. |

---

### Task 1: Settings Toggle, Persistence, Search Index & `stopTurn(sessionId?)`

**Files:**
- Modify: `apps/desktop/src/lib/types.ts:830-836,892-898`
- Modify: `apps/desktop/src/lib/settingsPersistence.ts:32-36`
- Modify: `apps/desktop/src/lib/settingsNav.ts:43-46,175-180`
- Modify: `apps/desktop/src/components/SettingsGeneral.tsx:3,38-45`
- Modify: `apps/desktop/src/lib/store.ts:690-693,3769-3805`
- Test: `apps/desktop/src/components/SettingsModal.test.tsx`

**Interfaces:**
- Produces:
  - `Settings.menuBarProgress?: boolean` (`DEFAULT_SETTINGS.menuBarProgress = true`)
  - `settingsFields(settings)` normalizing `menuBarProgress: menuBarProgress !== false`
  - `SETTINGS_INDEX` entry `{ id: "menu-bar-progress", tab: "General", title: "Menu bar progress", ... }`
  - `useAppStore.getState().stopTurn(sessionId?: string): Promise<void>`

- [ ] **Step 1: Write failing tests for the setting, search index, persistence normalization, and targeted `stopTurn(sessionId)`**

Add tests in `apps/desktop/src/components/SettingsModal.test.tsx` (near the existing `notifications` toggle test around line 227):

```ts
it("toggles menu bar progress on macOS and finds it in settings search", async () => {
  const originalPlatform = navigator.platform;
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  try {
    seedStore({ menuBarProgress: true });
    render(<SettingsModal />);
    const toggle = screen.getByRole("switch", { name: /menu bar progress/i });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await userEvent.click(toggle);
    await vi.waitFor(() => expect(useAppStore.getState().menuBarProgress).toBe(false));
    expect(settingsSearch("menu bar").some((hit) => hit.id === "menu-bar-progress")).toBe(true);
  } finally {
    Object.defineProperty(navigator, "platform", { value: originalPlatform, configurable: true });
  }
});

it("hides menu bar progress toggle on non-macOS platforms", () => {
  const originalPlatform = navigator.platform;
  Object.defineProperty(navigator, "platform", { value: "Win32", configurable: true });
  try {
    seedStore({ menuBarProgress: true });
    render(<SettingsModal />);
    expect(screen.queryByRole("switch", { name: /menu bar progress/i })).toBeNull();
  } finally {
    Object.defineProperty(navigator, "platform", { value: originalPlatform, configurable: true });
  }
});
```

Also add a test verifying `settingsFields({ ...DEFAULT_SETTINGS, menuBarProgress: undefined }).menuBarProgress === true`, `settingsFields({ ...DEFAULT_SETTINGS, menuBarProgress: false }).menuBarProgress === false`, and `useAppStore.getState().stopTurn("bg-session")` cancels a non-selected running thread without touching the currently selected idle thread.

- [ ] **Step 2: Run the new tests to confirm they fail**

Run: `npx vitest run -c apps/desktop/vite.config.ts apps/desktop/src/components/SettingsModal.test.tsx` (or `npm run test:ui -w @glitter/desktop -- SettingsModal.test.tsx`)
Expected: FAIL (missing `menuBarProgress` field, switch not found, `stopTurn` ignores argument).

- [ ] **Step 3: Implement `menuBarProgress` setting and `stopTurn(sessionId?: string)`**

1. In `apps/desktop/src/lib/types.ts`:
   - Add `/** Show a compact live-progress pill in the macOS menu bar while an agent is running or waiting on you. */\n  menuBarProgress?: boolean;` next to `notifications?: boolean;`.
   - Set `menuBarProgress: true` in `DEFAULT_SETTINGS`.
2. In `apps/desktop/src/lib/settingsPersistence.ts`:
   - Destructure `menuBarProgress` in `settingsFields(settings)` and return `menuBarProgress: menuBarProgress !== false`.
3. In `apps/desktop/src/lib/settingsNav.ts`:
   - Add `"menu bar progress pill"` to `SETTINGS_TAB_KEYWORDS.General`.
   - Add `{ id: "menu-bar-progress", tab: "General", title: "Menu bar progress", keywords: "menu bar progress tracker pill live activity status bar top bar" }` directly below `notifications` in `SETTINGS_INDEX`.
4. In `apps/desktop/src/components/SettingsGeneral.tsx`:
   - Import `Activity` (or `Gauge`) from `lucide-react`.
   - Right after the `Notifications` `SwitchRow`, render when `isMacPlatform()` is true:
     ```tsx
     {isMacPlatform() ? (
       <SwitchRow
         setting="menu-bar-progress"
         icon={<Activity size={16} />}
         label="Menu bar progress"
         help="Shows a compact progress pill in the macOS menu bar while an agent is running or waiting for you."
         checked={draft.menuBarProgress !== false}
         onChange={(on) => edit({ menuBarProgress: on })}
       />
     ) : null}
     ```
5. In `apps/desktop/src/lib/store.ts`:
   - Change `stopTurn: () => Promise<void>` to `stopTurn: (sessionId?: string) => Promise<void>`.
   - In `stopTurn: async (sessionId) =>`, resolve `const thread = sessionId ? get().threads.find((item) => item.sessionId === sessionId) : currentThread(get());` (keep all remaining cancel/queue-drain/fallback logic identical, targeting `thread.sessionId`).

- [ ] **Step 4: Run tests and typecheck**

Run: `npm run test:ui -w @glitter/desktop -- SettingsModal.test.tsx && npm run typecheck`
Expected: PASS with zero TypeScript errors.

- [ ] **Step 5: Commit Task 1**

```bash
git add apps/desktop/src/lib/types.ts apps/desktop/src/lib/settingsPersistence.ts apps/desktop/src/lib/settingsNav.ts apps/desktop/src/components/SettingsGeneral.tsx apps/desktop/src/lib/store.ts apps/desktop/src/components/SettingsModal.test.tsx
git commit -m "feat(desktop): add menuBarProgress setting and targeted stopTurn"
```

---

### Task 2: Pure Progress Snapshot Builder, Sanitized Activity Formatter & Linger/Dismiss Tracker

**Files:**
- Create: `apps/desktop/src/lib/menuBarProgress.ts`
- Create: `apps/desktop/src/lib/menuBarProgress.test.ts`

**Interfaces:**
- Consumes:
  - `trailingWork`, `backgroundAgents`, `agentCounts`, `estimateTurnTokens` from `./agent`
  - `itemIdentity` from `./agentIdentity`
  - `estimateCallCost` from `./cost`
  - `modelFor` from `./effort`
  - `humanizeToolName` from `./format`
  - `turnTokens` from `./store`
  - `readTokenSpeed` from `./tokenSpeed`
  - `resolveTheme` from `./theme`
  - `AccentColor`, `DarkIntensity`, `Model`, `PlanItem`, `ThemeMode`, `Thread`, `Workspace` from `./types`
- Produces:
  - `MenuBarRunPhase`, `MenuBarPlanStep`, `MenuBarRunSnapshot`, `MenuBarProgressSnapshot`, `MenuBarAction`
  - `LINGER_COMPLETE_MS = 8_000`, `LINGER_FAILED_MS = 12_000`
  - `describeMenuBarActivity(thread: Thread): string`
  - `formatMenuBarCost(thread: Thread, models: Model[]): string | null`
  - `selectFocusedPlanSteps(items: PlanItem[], limit?: number): MenuBarPlanStep[]`
  - `class MenuBarTracker` with:
    - `sync(input: MenuBarSnapshotInput, now?: number): { snapshot: MenuBarProgressSnapshot; nextExpiryAt: number | null }`
    - `dismiss(sessionId: string): void`
    - `clearLinger(sessionId: string): void`
    - `reset(): void`

- [ ] **Step 1: Write failing unit tests in `apps/desktop/src/lib/menuBarProgress.test.ts`**

Write tests covering every spec requirement and all 4 frontend Review Focus items:
1. `returns hidden empty snapshot when disabled, in preview mode, or no runs are active`
2. `tracks running thread with plan progress, sanitized activity, tokens, speed, context %, and catalog cost` — asserts `planDone: 2`, `planTotal: 5`, `canStop: true`, `finishedDurationMs: null`, `contextPercent: 34`, `costText: "$0.04"` (or `"~$0.04"` when partial), and omits plan/goal fields when neither exists.
3. `sanitizes sensitive tool arguments, URLs, search patterns, and reasoning prose` — tests `command` (`curl -H "Authorization: Bearer secret" https://x`), `search` (`secret_token`), `web` (`https://private.internal/key=123`), `reasoning` (`internal prompt text`), `read` (`/Users/a/src/store.ts` → `"Reading store.ts"`), `edit` (`/Users/a/src/app.tsx` → `"Editing app.tsx"`), `subagent` (`"Scout working"`, no verbatim task string), `workflow` (`"Running 3 agents · 1 done"`).
4. `clamps missing or future turnStartedAt to non-future first-seen timestamp without resetting across updates` — Review Focus #1.
5. `orders multi-run priority: waiting > selected running > other running > lingering` — asserts `featuredSessionId` switches to a waiting thread immediately even when the selected thread is running, and caps total runs at 8.
6. `handles idle waitingInput and waitingPlanReview with canStop=false and local dismiss keyed by userInputVersion` — Review Focus #4: asserts `phase: "waitingPlanReview"` for `intent.kind === "planReview"`, `phase: "waitingInput"` for normal questions, `canStop: false` when `thread.status === "idle"`, `dismiss(sessionId)` hides it for `userInputVersion: 1`, and bumping to `userInputVersion: 2` or starting a new turn makes it reappear immediately.
7. `lingers completed/cancelled for 8s and failed for 12s, and clears immediately on dismiss, open, new turn, archive, or delete` — Review Focus #2: asserts `nextExpiryAt` matches `now + 8_000` / `now + 12_000`, `finishedDurationMs` freezes at completion duration, archiving/deleting the thread removes it on next sync, and advancing `now` past expiry removes it cleanly.
8. `focuses up to 4 most relevant plan steps (inProgress + surrounding context) when a checklist has >4 items`

- [ ] **Step 2: Run test file to verify it fails**

Run: `npm run test:ui -w @glitter/desktop -- menuBarProgress.test.ts`
Expected: FAIL with module `./menuBarProgress` not found.

- [ ] **Step 3: Implement `apps/desktop/src/lib/menuBarProgress.ts`**

Implement cleanly with pure functions and `MenuBarTracker`:
- `describeMenuBarActivity(thread)`:
  - If `thread.pendingApproval` → `"Waiting for approval"`.
  - Else if `thread.userInputs?.length` → `thread.userInputs.some((r) => r.intent?.kind === "planReview") ? "Plan ready for review" : "Waiting for your answer"`.
  - Else if `thread.cancelRequested` → `"Stopping…"`.
  - Else if `/retrying/i.test(thread.notice?.message ?? "")` or active `thread.retry` → `"Retrying"`.
  - Else inspect newest running step in `trailingWork(thread.items)` (ignoring `reminder`):
    - `read` → file basename ? `"Reading <basename>"` : `"Reading files"`
    - `edit` → file basename ? `"Editing <basename>"` : `"Editing files"`
    - `search` → `"Searching codebase"`
    - `command` → `"Running command"`
    - `web` → `"Looking up web"`
    - `reasoning` → `"Thinking"`
    - `subagent` → `"${itemIdentity(step.item).name} working"`
    - `workflow` → counts.total ? `"Running ${counts.total} agent${counts.total === 1 ? "" : "s"}${counts.completed ? ` · ${counts.completed} done` : ""}"` : `"Running workflow"`
    - `compaction` → `"Compacting context"`
    - `tool` → `"Using ${humanizeToolName(step.item.tool ?? "", step.item.kind)}"`
  - Else if newest item is streaming `agentMessage` (`status !== "completed"`) → `"Responding"`.
  - Else if `backgroundAgents(thread.items).length > 0` → single subagent `"${itemIdentity(item).name} working"` else `"Running N agents"` (sanitized, no verbatim task).
  - Else `"Working"`.
- Plan extraction: find the last `taskChecklist` item in `thread.items` (same as `AgentTimeline.tsx`) with non-empty `planItems`; compute `planDone` (completed count), `planTotal`, and `selectFocusedPlanSteps(planItems, 4)` (prioritize all `inProgress` items, then up to 1 preceding `completed` item, then upcoming `pending` items, preserving original order).
- Goal extraction: if `thread.goal?.objective` is non-empty, set `goalObjective` and clamped `goalPercent` (`0..100` integer when `percentComplete` is finite).
- Cost formatting (`formatMenuBarCost`): sum `estimateCallCost(call, modelFor(models, { modelId: call.modelId, providerId: call.providerId })?.cost)` across `thread.turnCalls` (same currency only); return `null` if zero/unpriced, otherwise `"$0.04"` (or `"~$0.04"` when partial; `<$0.01` for tiny positive amounts).
- `MenuBarTracker`:
  - Tracks `firstSeen: Map<string, number>` (sticky non-future start time for runs missing `turnStartedAt`), `activePrev: Map<string, CachedActive>` (so when a thread transitions out of `running` to idle/error without pending approval/input, it enters `lingers`), `lingers: Map<string, LingerEntry>`, and `dismissedInputVersions: Map<string, number>`.
  - Ignores archived/sideChat threads, clears linger/dismiss entries when a thread is archived, deleted, starts running again, or expires.
  - Resolves `theme: "dark" | "light"` via `resolveTheme` (accepting `prefersDark: boolean` in `MenuBarSnapshotInput`).
  - Sorts runs by priority (`waitingApproval`/`waitingPlanReview`/`waitingInput` > selected `running`/`stopping` > other `running`/`stopping` > `lingering`), caps at 8 runs, and sets `featuredSessionId = runs[0]?.sessionId ?? null`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm run test:ui -w @glitter/desktop -- menuBarProgress.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add apps/desktop/src/lib/menuBarProgress.ts apps/desktop/src/lib/menuBarProgress.test.ts
git commit -m "feat(desktop): add pure menu-bar progress snapshot builder and tests"
```

---

### Task 3: Rust Native Bridge (`menu_bar_progress.rs`), Swift Compilation (`build.rs`) & Tauri Command Registration (`lib.rs`)

**Files:**
- Create: `apps/desktop/src-tauri/src/menu_bar_progress.rs`
- Create: `apps/desktop/src-tauri/swift/MenuBarProgress.swift` (minimal compiling C-ABI entrypoints first so Task 3 compiles and tests cleanly end-to-end; full UI lands in Task 4)
- Modify: `apps/desktop/src-tauri/build.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs:15-35,5530-5694`

**Interfaces:**
- Consumes:
  - `valid_session_id` and `native_log` from `crate` (`lib.rs`)
  - JSON schema `MenuBarProgressSnapshot` from Task 2
- Produces:
  - Tauri command `set_menu_bar_progress(app: AppHandle, snapshot: MenuBarProgressSnapshot) -> Result<(), String>`
  - Native lifecycle functions `menu_bar_progress::init(&AppHandle)` and `menu_bar_progress::shutdown()`
  - Emitted Tauri event `"menu-bar-action"` with payload `{ "kind": "open" | "stop" | "dismiss", "sessionId": "<id>" }`
  - Swift C-ABI symbols:
    - `glitter_menubar_init(cb: extern "C" fn(*const c_char, *const c_char))`
    - `glitter_menubar_update(json: *const c_char)`
    - `glitter_menubar_shutdown()`

- [ ] **Step 1: Write failing Rust unit tests in `apps/desktop/src-tauri/src/menu_bar_progress.rs`**

Add a `#[cfg(test)] mod tests` block covering Review Focus #3 and all schema invariants:
1. `rejects_unknown_fields_and_invalid_session_ids`: verifies `serde_json::from_str::<MenuBarProgressSnapshot>` fails on an extra field, and `validate_and_sanitize` returns `Err` for `sessionId: "../escape"` or an invalid `featuredSessionId`.
2. `clamps_runs_steps_percentages_and_strings`: constructs a snapshot with 12 runs, 20 plan steps, 300-char title/activity, `contextPercent: 180`, `goalPercent: 250`, and embedded `\0` NUL bytes; asserts sanitized output has `runs.len() == 8`, `plan_steps.len() == 12`, `title.chars().count() <= 160`, `activity_label.chars().count() <= 120`, `context_percent == Some(100)`, `goal_percent == Some(100)`, and serialized JSON contains no `\0` byte.
3. `accepts_all_documented_phases_themes_and_accents`: round-trips all 8 `MenuBarRunPhase` variants, all 9 `AccentColor` variants, all 3 `DarkIntensity` variants, and both `theme` values.
4. `action_kind_allowlist_only_permits_open_stop_dismiss`: verifies callback dispatcher ignores unknown action strings or invalid session IDs without panicking.

- [ ] **Step 2: Implement `apps/desktop/src-tauri/build.rs`, `apps/desktop/src-tauri/swift/MenuBarProgress.swift` (C-ABI skeleton), `apps/desktop/src-tauri/src/menu_bar_progress.rs`, and wire `apps/desktop/src-tauri/src/lib.rs`**

1. In `apps/desktop/src-tauri/build.rs`:
   - Add `compile_macos_menu_bar()` invoked only when `std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos")`:
     - Emits `cargo:rerun-if-changed=swift/MenuBarProgress.swift`.
     - Maps `CARGO_CFG_TARGET_ARCH` (`aarch64` → `arm64`, `x86_64` → `x86_64`) to target triple `<arch>-apple-macos13.0`.
     - Probes `xcrun --show-sdk-version`; parses major version, and appends `-D HAS_MACOS_27_SDK` when `major >= 27`.
     - Compiles `swift/MenuBarProgress.swift` with `xcrun swiftc -emit-library -static -parse-as-library -module-name GlitterMenuBar -target <triple> -O` (for release) into `$OUT_DIR/libglitter_menubar.a`.
     - Queries `xcrun swiftc -target <triple> -print-target-info` for `runtimeLibraryPaths` and emits `cargo:rustc-link-search=native=<path>` (plus `/usr/lib/swift`), `cargo:rustc-link-search=native=$OUT_DIR`, `cargo:rustc-link-lib=static=glitter_menubar`, and `cargo:rustc-link-lib=framework=AppKit`, `SwiftUI`, `QuartzCore`, `Foundation`.
2. In `apps/desktop/src-tauri/swift/MenuBarProgress.swift`:
   - Create initial compiling C-ABI entrypoints (`@_cdecl("glitter_menubar_init")`, `@_cdecl("glitter_menubar_update")`, `@_cdecl("glitter_menubar_shutdown")`) so Task 3 links and passes `cargo test` cleanly.
3. In `apps/desktop/src-tauri/src/menu_bar_progress.rs`:
   - Define closed serde enums (`MenuBarTheme`, `MenuBarDarkIntensity`, `MenuBarAccent`, `MenuBarRunPhase`, `MenuBarPlanStatus`) and structs (`MenuBarPlanStep`, `MenuBarRunSnapshot`, `MenuBarProgressSnapshot`) with `#[serde(rename_all = "camelCase", deny_unknown_fields)]`.
   - Implement `validate_and_sanitize(snapshot) -> Result<MenuBarProgressSnapshot, String>` enforcing `crate::valid_session_id`, char limits (`title: 160`, `workspace_name: 80`, `activity_label: 120`, `step.text: 160`, `goal_objective: 160`, `cost_text: 24`), NUL stripping, `0..=100` percentage clamping, max 8 runs, max 12 plan steps.
   - Implement `#[tauri::command] pub fn set_menu_bar_progress(snapshot: MenuBarProgressSnapshot) -> Result<(), String>`: validates, serializes to `CString`, calls `glitter_menubar_update` on macOS (no-op on other OSes).
   - Implement `pub fn init(app: &AppHandle)` storing `AppHandle` in `OnceLock` and passing `extern "C" fn on_native_action(kind: *const c_char, session_id: *const c_char)` to `glitter_menubar_init`:
     - Validates `kind` in `["open", "stop", "dismiss"]` and `crate::valid_session_id(session_id)`.
     - On `"open"`: runs on main thread to unminimize/show/focus `"main"` window (matching `lib.rs:5514-5518`), then emits `"menu-bar-action"`. (App activation is performed on the Swift side right before invoking the `"open"` callback using `#available(macOS 14.0, *)` `NSApp.activate()` with macOS 13 fallback `NSApp.activate(ignoringOtherApps: true)`.)
     - On `"stop"` / `"dismiss"`: emits `"menu-bar-action"` without activating the window.
   - Implement `pub fn shutdown()` calling `glitter_menubar_shutdown()`.
4. In `apps/desktop/src-tauri/src/lib.rs`:
   - Add `mod menu_bar_progress;`.
   - Register `menu_bar_progress::set_menu_bar_progress` in `tauri::generate_handler![]`.
   - Call `menu_bar_progress::init(&handle)` in `setup()` (guarded `#[cfg(target_os = "macos")]`).
   - Call `menu_bar_progress::shutdown()` on `WindowEvent::Destroyed` (when `window.label() == "main"`) and `RunEvent::Exit`.

- [ ] **Step 3: Run native Rust tests and clippy**

Run: `npm run test:native && cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings`
Expected: PASS (all existing + new `menu_bar_progress::tests` pass, Swift staticlib compiles and links cleanly, zero clippy warnings).

- [ ] **Step 4: Commit Task 3**

```bash
git add apps/desktop/src-tauri/build.rs apps/desktop/src-tauri/src/menu_bar_progress.rs apps/desktop/src-tauri/src/lib.rs apps/desktop/src-tauri/swift/MenuBarProgress.swift
git commit -m "feat(tauri): add Rust-to-Swift menu bar progress bridge and validation"
```

---

### Task 4: Native macOS Swift Pill, Animated Waveform, macOS 27 Expanded Interface & Popover Card

**Files:**
- Modify: `apps/desktop/src-tauri/swift/MenuBarProgress.swift`

**Interfaces:**
- Consumes:
  - Validated `MenuBarProgressSnapshot` JSON passed via `glitter_menubar_update(json: UnsafePointer<CChar>?)`
  - Callback registered via `glitter_menubar_init(cb: MenuBarActionCallback?)`
- Produces:
  - Live-only `NSStatusItem` dark capsule pill matching the macOS 27.3 Live Activity reference
  - Interactive SwiftUI `NSPopover` card invoking `cb("open" | "stop" | "dismiss", sessionId)`

- [ ] **Step 1: Implement Swift `Codable` models, Seam palette mapping, and time/token formatters in `MenuBarProgress.swift`**

Implement:
- `Codable` structs matching `MenuBarProgressSnapshot`, `MenuBarRunSnapshot`, `MenuBarPlanStep` (with graceful `decodeIfPresent` / defaults).
- `SeamPalette`: exact hex colors from `apps/desktop/src/styles.css` for all 9 accents (`ember`, `mono`, `blue`, `violet`, `pink`, `orange`, `yellow`, `green`, `teal`) in dark & light modes, all 3 dark intensities (`subtle` Basalt, `mid` Obsidian, `black` OLED Black) plus light Travertine, and semantic status colors (`success #6CBF93`, `warning #D9A94E`, `danger #EE6B5E`).
- Formatting helpers (using `.monospacedDigit()`):
  - Compact pill elapsed time: `m:ss` under 1h (`0:42`, `4:15`), `h:mm:ss` at 1h+ (`1:04:12`); clamps negative durations to `0:00`.
  - Popover elapsed time: `42s`, `1m 42s`, `1h 4m` (matching `apps/desktop/src/lib/format.ts`).
  - Compact token count: `420`, `4.2K`, `1.2M` (prefixed with `~` when `tokensEstimated == true`).

- [ ] **Step 2: Implement `@MainActor MenuBarController`, `NSStatusItem` capsule pill hosting view, local 1s timer, and macOS 27 `NSStatusItemExpandedInterfaceDelegate`**

Implement inside `MenuBarProgress.swift`:
- `PassthroughHostingView<Content: View>: NSHostingView<Content>` overriding `hitTest(_:) -> NSView? { nil }` so clicks on the pill always pass through cleanly to `NSStatusBarButton` and macOS 27's expanded-interface tracking!
- Lazily create `NSStatusItem` (`NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)`) on first visible snapshot; toggle `statusItem.isVisible = shouldShow` thereafter (closing popover & stopping timers whenever `!shouldShow` or on `shutdown()`).
- Resize `statusItem.length` from `pillHostingView.fittingSize.width` cleanly on content changes (using `.monospacedDigit()` and quantized/minimum width padding so normal 1s ticks don't jitter neighboring icons).
- Update `statusItem.button?.setAccessibilityLabel("Glitter agent progress")` and `setAccessibilityValue(...)` on state changes.
- **macOS 27+ expanded interface (`#if HAS_MACOS_27_SDK` + `if #available(macOS 27.0, *)`):**
  - Conformance to `NSStatusItemExpandedInterfaceDelegate`:
    - `statusItem(_:didBeginExpandedInterfaceSession:)` stores the session and opens the `NSPopover` anchored to `statusItem.button`.
    - `statusItemDidEndExpandedInterfaceSession(_:animated:)` closes the `NSPopover` and clears the session reference.
  - Any programmatic close (Open / Stop / Dismiss / Escape / popover `popoverDidClose`) calls `expandedInterfaceSession?.cancel()` so macOS 27 menu-bar highlight state always stays in sync.
- **Fallback (macOS 13–26 or pre-27 SDK):**
  - `statusItem.button?.target/action` toggles a `.transient` `NSPopover`.
- **Local 1-second timer:**
  - `Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true)` runs **only** while visible AND at least one run has `finishedDurationMs == nil`; invalidated immediately when idle, hidden, or shut down.
- **Reduced motion:** Observe `snapshot.reduceMotion || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion` (and `NSWorkspace.accessibilityDisplayOptionsDidChangeNotification`).

- [ ] **Step 3: Implement `SeamMarkView`, `MenuBarPillView`, `WaveformBarsView`, and `MenuBarPopoverView` in SwiftUI**

1. **`SeamMarkView(size:)`**: Draws Glitter's obsidian rounded-square slab split by the molten gold seam (always gold brand mark, per `DESIGN_SYSTEM.md`).
2. **`WaveformBarsView(accent:, active:, reducedMotion:)`**: 5 rounded vertical bars (`2pt` wide, `1.5pt` spacing, heights `4..12pt`) animated cleanly via `TimelineView(.animation(minimumInterval: 1.0 / 24.0, paused: !active || reducedMotion))` — zero CPU when paused/hidden, static balanced heights when `reducedMotion` is true.
3. **`MenuBarPillView`**:
   - Dark Obsidian capsule (`22pt` tall, `Capsule()` fill `#1C1B1A` @ 92% opacity, `0.5pt` stroke white @ 14%, subtle lift when popover is open).
   - Leading `SeamMarkView(size: 14)` → middle `11.5pt` medium monospaced-digit readout:
     - `waitingApproval` / `waitingPlanReview` / `waitingInput`: `"Needs you"` (plus `· +N` if 2+ runs)
     - `stopping`: `"Stopping…"`
     - `completed`: `"Done · <time>"`
     - `failed`: `"Failed"`
     - `cancelled`: `"Stopped"`
     - `running`: if `planDone != nil && planTotal != nil` → `"<done>/<total> · <time>"`; else if `goalPercent != nil` → `"<pct>% · <time>"`; else if `tokens != nil && tokens > 0` → `"<time> · <tokens>"`; else `"<time>"` (appending `· +N` when 2+ runs are active).
   - Trailing indicator: `WaveformBarsView` while `running`/`stopping`, amber dot while waiting, green check on `completed`, red exclamation on `failed`, muted stop mark on `cancelled`.
4. **`MenuBarPopoverView`**:
   - `320pt` wide, content-fitted height (scrollable plan section if needed, capped at `420pt`), quiet borderless Seam tonal palette matching resolved theme/darkIntensity/accent.
   - Multi-run switcher strip when `runs.count > 1` (each chip with 6pt phase dot + truncated title; clicking selects that run in the popover).
   - Header: `SeamMarkView(size: 20)`, thread title (1 line), workspace name (tertiary), phase pill badge.
   - Live Activity Strip: recessed tonal pill showing `run.activityLabel`.
   - Task Progress Section (omitted if neither plan nor goal exists): engraved `PLAN` + `<done> of <total>` (or `GOAL` + `<pct>%`), 4pt rounded accent progress bar, up to 4 plan step rows with status icons + `+N more steps` when truncated, or goal objective line.
   - Metrics Strip (2–4 quiet tonal tiles): **Time** (live ticking), **Tokens** (+ live `tok/s` sub-label), **Context** (omitted if null), **Cost** (omitted if null).
   - Footer Actions:
     - Primary button (`Open in Glitter` / `Review approval` / `Review plan` / `Answer question`) → activates the app (`NSApp.activate()` on macOS 14+, `NSApp.activate(ignoringOtherApps: true)` on macOS 13), calls `onAction("open", run.sessionId)`, and closes popover.
     - Secondary button: if `run.canStop` → `Stop` (disabled `Stopping…` when `run.cancelRequested`) calling `onAction("stop", run.sessionId)`; else → `Dismiss` calling `onAction("dismiss", run.sessionId)`.

- [ ] **Step 4: Compile, test, and clippy-check the full Rust + Swift binary**

Run: `npm run test:native && cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings`
Expected: PASS — Swift compiles with zero warnings/errors under SDK 27.3 (`HAS_MACOS_27_SDK` enabled), static library links cleanly into Rust test binaries, all native tests pass.

- [ ] **Step 5: Commit Task 4**

```bash
git add apps/desktop/src-tauri/swift/MenuBarProgress.swift
git commit -m "feat(macos): implement native menu-bar capsule pill and progress popover"
```

---

### Task 5: Renderer Sync Hook, Design System Docs, Verification Gate & macOS Install

**Files:**
- Modify: `apps/desktop/src/lib/bridge.ts:715-735`
- Modify: `apps/desktop/src/lib/menuBarProgress.ts` (add `createMenuBarProgressSync()` controller for clean testable throttling & action handling)
- Modify: `apps/desktop/src/lib/menuBarProgress.test.ts` (add sync throttling, expiry timer, and action dispatch tests)
- Modify: `apps/desktop/src/App.tsx:200-270`
- Modify: `docs/DESIGN_SYSTEM.md` (add `### Menu bar progress (macOS)` section documenting the surface, pill/popover anatomy, live-only + linger rules, reduced motion, and Settings placement)

**Interfaces:**
- Consumes:
  - `set_menu_bar_progress` command and `"menu-bar-action"` event from Task 3
  - `MenuBarTracker`, `MenuBarProgressSnapshot`, `MenuBarAction` from Task 2
  - `stopTurn(sessionId?)`, `selectThread(sessionId)`, `menuBarProgress` from Task 1
- Produces:
  - `setMenuBarProgress(snapshot: MenuBarProgressSnapshot): Promise<void>` in `apps/desktop/src/lib/bridge.ts`
  - `onMenuBarAction(handler: (action: MenuBarAction) => void): () => void` in `apps/desktop/src/lib/bridge.ts`
  - `useMenuBarProgress()` hook wired into `App` in `apps/desktop/src/App.tsx`

- [ ] **Step 1: Write failing tests for sync throttling, immediate phase flush, linger expiry push, and action dispatch**

Add tests in `apps/desktop/src/lib/menuBarProgress.test.ts` exercising `createMenuBarProgressSync`:
1. `coalesces rapid token streaming updates to 250ms while flushing phase transitions and visibility changes immediately`
2. `skips duplicate IPC pushes when serialized snapshot is unchanged`
3. `schedules a single timer for linger expiry and clears the pill automatically when it fires`
4. `handles open (selects thread, closes settings/palette, clears linger), stop (calls stopTurn with sessionId), and dismiss (hides run immediately)`

- [ ] **Step 2: Run test to verify failure**

Run: `npm run test:ui -w @glitter/desktop -- menuBarProgress.test.ts`
Expected: FAIL (`createMenuBarProgressSync` not exported).

- [ ] **Step 3: Implement bridge helpers, `createMenuBarProgressSync`, `App.tsx` hook, and `docs/DESIGN_SYSTEM.md` update**

1. In `apps/desktop/src/lib/bridge.ts`:
   - Export `setMenuBarProgress(snapshot: MenuBarProgressSnapshot): Promise<void>` (guarded by `isTauri()`, calls `invoke("set_menu_bar_progress", { snapshot })`).
   - Export `onMenuBarAction(handler: (action: MenuBarAction) => void): () => void` (guarded by `isTauri()`, listens to `"menu-bar-action"`).
2. In `apps/desktop/src/lib/menuBarProgress.ts`:
   - Export `createMenuBarProgressSync(deps)` encapsulating `MenuBarTracker`, deduped JSON comparison, 250ms throttle for streaming-only deltas, immediate flush for visibility / phase / approval / plan / settings / dismiss changes, exact single-shot linger-expiry timer, and `handleAction(action)`.
3. In `apps/desktop/src/App.tsx`:
   - Add `useMenuBarProgress()` guarded by `isTauri() && isMacPlatform()`:
     - Subscribes to `useAppStore`, `window.matchMedia("(prefers-color-scheme: dark)")` (for `system` theme changes), and `onMenuBarAction(...)`.
     - On `open`: calls `state.selectThread(sessionId)`, closes `settingsOpen` and `paletteOpen` if open, clears linger/dismiss for `sessionId`.
     - On `stop`: calls `state.stopTurn(sessionId)`.
     - On `dismiss`: calls `sync.dismiss(sessionId)`.
     - Cleans up subscriptions and timers on unmount.
4. In `docs/DESIGN_SYSTEM.md`:
   - Document `### Menu bar progress (macOS)` right alongside Notifications / native macOS surfaces (covering dark capsule pill, expanded popover card, live-only + 8s/12s linger lifecycle, privacy-sanitized activity line, protocol-honest progress, reduced-motion behavior, macOS 27 `NSStatusItemExpandedInterfaceDelegate` + fallback, and Settings → General toggle).

- [ ] **Step 4: Run full verification gate (`npm run verify`) and clippy**

Run: `npm run verify && cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings`
Expected: PASS across all checks (`check:versions`, `typecheck`, `test`, `test:ui`, `check:a11y`, `check:contrast`, `audit`, `check:notices`, `build:bridge`, `build:ui`, `check:chunks`, `build:website`, `test:native`, `clippy`).

- [ ] **Step 5: Build and install the macOS app (`npm run build:install`) and verify ad-hoc signing + launch**

Run: `npm run build:install`
Expected: Release bundle builds, passes `/usr/bin/codesign --verify --deep --strict`, installs `/Applications/Glitter.app`, and launches cleanly on macOS 27.3.

- [ ] **Step 6: Commit Task 5**

```bash
git add apps/desktop/src/lib/bridge.ts apps/desktop/src/lib/menuBarProgress.ts apps/desktop/src/lib/menuBarProgress.test.ts apps/desktop/src/App.tsx docs/DESIGN_SYSTEM.md
git commit -m "feat(desktop): sync live agent progress to macOS menu bar and update design system"
```
