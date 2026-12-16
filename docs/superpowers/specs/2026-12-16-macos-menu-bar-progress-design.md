# macOS Menu-Bar Progress Tracker — Design

**Date:** 2026-12-16  
**Surface:** Native macOS menu bar (`NSStatusItem` pill + expanded popover card) + Settings → General toggle  
**Platform target:** macOS 13.0–27.3+ (with macOS 27.0+ `NSStatusItemExpandedInterfaceDelegate` support; clean no-op on non-macOS targets)

---

## 1. Intent & Why

Users often kick off long coding-agent runs in Glitter (formerly MuseCode) and switch to an editor, browser, or terminal while the agent works. Today Glitter only fires one-shot OS notifications when a turn finishes or blocks on an approval, leaving no glanceable way to see whether work is still moving, how far along a plan is, how long it has been running, or how many tokens have been spent.

This feature adds a live, macOS 27.3 Live-Activity-styled dark capsule pill in the **macOS menu bar** that appears automatically while an agent is active or waiting on the user, paired with a native dropdown popover card showing full task progress, elapsed time, tokens spent, and quick **Open** / **Stop** controls.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Live-only menu-bar pill:** Appears automatically in the macOS menu bar whenever at least one thread is running, running background subagents, waiting for approval/user input, or briefly lingering after finishing; hides completely when idle.
- **macOS 27.3 Live-Activity capsule aesthetic:** A dark rounded capsule pill with Glitter's seam mark on the left, compact live readout in the middle (task progress, time running, and/or tokens spent), and animated equalizer-style activity bars on the right (amber dot when waiting, green check on completion, red mark on failure).
- **Click-to-expand native popover card:** Clicking the pill opens a compact native macOS popover directly underneath showing:
  - Active run switcher (when 2+ threads are active or lingering)
  - Thread title, workspace name, and phase badge
  - Current live action (e.g. *Editing store.ts*, *Running command*, *Responding*, *Waiting for approval*)
  - Real task progress (latest Plan checklist progress bar + `done/total` + focused step rows, OR Goal `%` + objective) — omitted when neither exists
  - Live metrics with tabular numerals: elapsed time (ticking locally at 1s), tokens spent (reported or `~` streamed estimate + live `tok/s` while streaming), context window `%` (when reported), and estimated turn cost (when priced)
  - Quick actions: **Open** (activates Glitter, unminimizes if needed, selects the thread) and **Stop** (cancels that run without stealing focus) — or **Dismiss** when lingering after completion
- **macOS 27 native menu-bar integration:** Uses `NSStatusItemExpandedInterfaceDelegate` on macOS 27.0+ for system keyboard navigation, menu-bar focus, and click-outside dismissal, falling back to `NSStatusBarButton` + transient `NSPopover` on macOS 13–26.
- **Seam design alignment:** Respects Glitter's resolved theme (Obsidian / Basalt / OLED Black / Travertine), all 9 accent colors, `Reduce motion` (both OS accessibility and Glitter's `reduceMotion` setting), and protocol-honest copy rules.
- **User control:** Adds a **Menu bar progress** switch under **Settings → General** (macOS only, right under **Notifications**, default `true`), indexed in Settings search and persisted via `SettingsPersistence`.

### Non-Goals
- Native Apple `ActivityKit` / `WidgetKit` `.appex` Lock Screen or iPhone Mirroring Live Activities (ruled out under Approaches below).
- Always-visible idle menu-bar icon.
- Approving tool calls or answering agent questions directly inside the menu-bar popover — users click **Open** / **Review approval** / **Answer question** so full command/diff security context is always inspected in Glitter.
- Windows or Linux system tray UI (non-macOS builds compile a no-op stub).
- Browser-preview rendering of the macOS menu bar (pure TypeScript snapshot derivation is unit-tested; native IPC sync is gated on `isTauri()`).

### Anti-Goals
- **No horizontal menu-bar jitter:** Every numeric readout uses monospaced digits (`tabular-nums`) and minimum/quantized width stability so neighboring menu-bar icons never shift left and right every second.
- **No fabricated progress:** Never draw a synthetic percentage bar when a thread has neither a Plan checklist nor a reported Goal `%`.
- **No high-frequency JS→Rust timer spam:** Elapsed time ticks locally in Swift from `startedAtEpochMs`; React only pushes semantic state updates (throttled during token streaming).
- **No secret or prompt leakage:** Never display raw prompt bodies, shell command arguments, file contents, or secrets in the menu bar pill or popover.
- **No regression to existing gates:** Must preserve ad-hoc signing (`codesign --verify --deep --strict`), `minimumSystemVersion: "13.0"`, `npm run verify`, and `npm run build:install`.

---

## 3. Constraints

- **App stack:** Glitter (`com.glitter.desktop`) is a Tauri 2 + Rust (`apps/desktop/src-tauri`) + React/TypeScript (`apps/desktop/src`) desktop app.
- **Signing & sandbox:** Glitter ships unsandboxed (needs shell, git, editor, and user-granted workspace access; `Entitlements.plist` only enables `com.apple.security.cs.allow-jit`) and currently builds ad-hoc signed (`signingIdentity: "-"`), with no Apple Developer signing certificates installed on this Mac.
- **Toolchain:** macOS 27.3 with Xcode 27.3 SDK (`arm64-apple-macosx27.3.0`) and Swift 6.4.4 installed; `tauri.conf.json` sets `minimumSystemVersion: "13.0"`.
- **Design system contract (`AGENTS.md`):** Follow `docs/DESIGN_SYSTEM.md` and `DESIGN.md`, and update `docs/DESIGN_SYSTEM.md` in the same commit to document the menu-bar pill and popover.
- **Verification contract (`AGENTS.md`):** `npm run verify` must pass cleanly before handoff; `npm run build:install` installs `/Applications/Glitter.app`.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **1. Native AppKit `NSStatusItem` pill + SwiftUI/AppKit popover** | In-process macOS Swift static library compiled by `build.rs` and bridged from Rust via C FFI. Draws the dark capsule pill inside `NSStatusItem`, uses macOS 27's `NSStatusItemExpandedInterfaceDelegate` + SwiftUI `NSPopover`. | Works with ad-hoc signing, unsandboxed app, `npm run dev`, and `build:install`; zero second-WebView RAM; 1s local timer with zero throttling; full visual control matching the screenshot. Lives in menu bar only (no Lock Screen). | **Picked** (user selected Option 1) |
| **2. Native `NSStatusItem` pill + Secondary Tauri WebView popover** | Same `NSStatusItem` pill, but clicking opens a borderless transparent secondary `WebviewWindow` rendering React/CSS. | Exact 1:1 CSS reuse, but costs ~40–60 MB for a second WebKit process, adds first-open wake latency, and requires manual window-level/focus handling. | Rejected |
| **3. Apple `ActivityKit` + `WidgetKit` `.appex` Live Activity** | Separate SwiftUI Widget Extension embedded in `Glitter.app/Contents/PlugIns/` with `NSSupportsLiveActivities = YES`. | True OS-managed Live Activity + Lock Screen, but requires an Apple Developer signing identity (0 installed on this Mac) and App Groups, doesn't run in `npm run dev`, throttles live token updates, and complicates `build:install`. | Rejected |

---

## 5. Product & Visual Design

### 5.1 Visibility Lifecycle (Live-Only + Brief Linger)

The menu-bar pill is shown when `settings.menuBarProgress !== false` AND `!state.preview` AND at least one tracked run is present.

A thread qualifies as a tracked run if:
1. **`waiting`**: `thread.pendingApproval != null` OR `(thread.userInputs?.length ?? 0) > 0` (whether `thread.status === "running"` or an unanswered question ended the turn).
2. **`running`**: `thread.status === "running"` OR the thread has active background subagents (`backgroundAgents(thread.items).length > 0`).
3. **`lingering`** *(my call)*: When a previously active thread transitions to `completed`, `failed`, or `cancelled`, it stays tracked for a brief settle window so the user sees the outcome at a glance instead of the pill vanishing mid-glance:
   - `completed` / `cancelled`: **8 seconds**
   - `failed`: **12 seconds**
   - Linger clears immediately when the user clicks **Open** or **Dismiss** on that run, or when the thread starts a new turn, is archived, or is deleted.
4. **Local dismissal of idle `waitingInput`** *(my call)*: Because Glitter's harness emits `turnCompleted` before `userInputs` (`turnEnded: true`), an unanswered question or plan review sits on an idle thread (`thread.status === "idle"`). Clicking **Dismiss** in the popover tucks that `waitingInput` run out of the menu bar locally (keyed by `(sessionId, userInputVersion)`) without mutating host state; it reappears automatically if a new question arrives or a new turn starts.

When the list of tracked runs becomes empty (or `menuBarProgress` is turned off), the popover closes if open and `NSStatusItem.isVisible` is set to `false` (removing it from the menu bar until the next run starts).

### 5.2 Multi-Run Priority & Selection

- **Featured run in the pill:** Highest-priority run in order:
  1. `waiting` (most recently updated first; approval/question always surfaces to the pill immediately)
  2. `running` (prefer the currently selected thread in Glitter if it is running, else most recently started)
  3. `lingering` (most recently finished)
- **Multiple runs:** When 2+ runs are tracked, the pill shows a compact count indicator (e.g. `+1`, `+2`) and the popover renders a horizontal pill switcher at the top so the user can inspect, open, or stop any run without changing Glitter's active window.
- **Popover pinning:** Switching runs inside the popover inspects that run while the popover stays open; if that run exits linger or disappears, selection falls back to the featured run.

### 5.3 Compact Menu-Bar Pill

Visual layout (matching the dark Live-Activity capsule reference):

```text
Running (plan):      ( [◆]  3/7 · 1:42   ╻┃╽┃╻ )
Running (goal %):    ( [◆]  45% · 1:42   ╻┃╽┃╻ )
Running (no plan):   ( [◆]  1:42 · 4.2k  ╻┃╽┃╻ )
Running (2+ runs):   ( [◆]  1:42 · +1    ╻┃╽┃╻ )
Waiting:             ( [◆]  Needs you    ●     )
Stopping:            ( [◆]  Stopping…    ╻┃╽┃╻ )
Done (linger):       ( [◆]  Done · 2:18  ✓     )
Failed (linger):     ( [◆]  Failed       !     )
```

- **Geometry & chrome:**
  - Height `22pt`, full capsule corners (`cornerRadius: 11`), horizontal padding `8pt`, centered vertically inside the macOS menu bar.
  - Always uses a dark Obsidian capsule surface (`#1C1B1A` at ~92% opacity with a subtle `0.5pt` stroke at `rgba(255, 255, 255, 0.14)`) so it matches the macOS 27.3 Live Activity capsule look and maintains crisp contrast against both light wallpapers and dark menu bars.
  - Pressed/expanded state lifts slightly (macOS highlight feedback) while the popover is open.
- **Leading mark:** Miniature Glitter **Seam mark** — a `14×14pt` rounded obsidian square split diagonally/vertically by the molten gold seam (brand mark, always gold under every accent per `DESIGN_SYSTEM.md`).
- **Middle readout:** `11.5pt` medium SF Pro with `.monospacedDigit()`, `#F5F2EC` primary text and `#ABA499` separator (`·`). Elapsed time formats as `m:ss` under 1 hour (e.g. `0:42`, `4:15`) and `h:mm:ss` at 1 hour+. Tokens format concisely (`420`, `4.2k`, `1.2M`; prefixed with `~` while using the streamed estimate before host usage catches up).
- **Trailing indicator:**
  - `running` (not stopping): 5 thin vertical rounded bars (`2pt` wide, `1.5pt` spacing, heights animating smoothly between `4pt` and `12pt`) tinted in the user's active Glitter accent color (`ember` `#D9B26A` by default, or the selected dark-palette accent from `styles.css`). Animates smoothly while visible; freezes at balanced mid-heights when `reduceMotion` or `NSWorkspace.shared.accessibilityDisplayShouldReduceMotion` is active.
  - `stopping`: dimmed static/slow bars in muted tertiary.
  - `waiting`: `6.5pt` solid warm amber circle (`#D9A94E`).
  - `completed`: crisp SF Symbol `checkmark` (`#6CBF93`).
  - `failed`: crisp SF Symbol `exclamationmark.circle.fill` (`#EE6B5E`).
  - `cancelled`: muted `stop.fill` / `minus.circle` (`#ABA499`).
- **Width stability:** Reserve stable width for the pill's text slot (using `.monospacedDigit()` and avoiding per-second label churn) so `statusItem.length` stays rock-steady while time ticks within the same digit count.

### 5.4 Expanded Popover Card

- **Dimensions:** `320pt` wide, auto-fitted vertical height (capped at `420pt` with internal scroll only if plan items overflow).
- **Palette:** Mirrors Glitter's resolved theme (`dark`: Obsidian `#141311` / Basalt `#1B1917` / OLED Black `#080807`; `light`: Travertine `#F7F5F1`) and resolved accent color (`ember`, `mono`, `blue`, `violet`, `pink`, `orange`, `yellow`, `green`, `teal`), using quiet borderless tonal tiles (`--pop-bg`, `--pop-recessed`, `--pop-hover`, `--pop-selected` equivalents) and system SF Pro (`tabular-nums`).
- **Structure (top to bottom):**
  1. **Run Switcher** *(only when 2+ runs)*: horizontal scroll/wrap strip of compact tonal chips, each showing a `6pt` status dot + short thread title. Clicking switches the inspected run in the popover.
  2. **Header:** Glitter seam mark (`20×20pt`), thread title (1 line, tail-truncated), workspace name underneath in tertiary, and a compact right-aligned phase pill (`Running`, `Needs approval`, `Needs answer`, `Stopping…`, `Done`, `Failed`, `Stopped`).
  3. **Live Activity Line:** Quiet recessed tonal strip displaying a privacy-sanitized live action label *(my call, matching `notify.ts`'s OS-surface privacy rule)* — file basenames for reads/edits (*Reading store.ts*, *Editing styles.css*), safe verbs for tools (*Running command*, *Searching codebase*, *Looking up web*, *Thinking*, *Compacting context*, *Responding*, *Scout working*, *Running 3 agents · 1 done*), or waiting/retry state (*Waiting for approval*, *Waiting for your answer*, *Plan ready for review*, *Retrying*). Never echoes raw shell arguments, search queries, URLs, or prompt text into the OS menu bar.
  4. **Task Progress Section** *(rendered only when a Plan checklist or Goal exists)*:
     - **Plan mode:** Engraved `PLAN` header + right-aligned `3 of 7` (`tabular-nums`), a `4pt` rounded track with accent fill (`done / total`), and up to **4** focused step rows (prioritizing in-progress items, plus nearest completed/pending context) with status glyphs (accent spinner/dot for `inProgress`, green check for `completed`, muted circle for `pending`, red/muted marks for `failed`/`cancelled`/`skipped`). If more than 4 items exist, show `+N more steps` underneath.
     - **Goal mode** *(when no plan checklist exists, or alongside if goal has objective + `%`)*: Engraved `GOAL` header + optional `N%`, `4pt` progress bar when `percentComplete` is reported, objective text, and optional `currentWork` line.
  5. **Metrics Strip:** Compact borderless tonal tiles (2–4 tiles in a single clean row or 2×2 grid depending on what's present):
     - **Time:** live elapsed duration (`1m 42s`, ticking locally every 1s while running; final duration when lingering)
     - **Tokens:** turn tokens (`4.2k` or `~1.8k`, or `—` before first token) with live speed sub-label (`48 tok/s`) when actively streaming
     - **Context:** `34%` *(omitted when `context` usage isn't reported yet)*
     - **Cost:** `$0.04` or `~$0.04` *(omitted when unpriced/zero)*
  6. **Footer Actions:**
     - Left/Primary: **Open in Glitter** (changes to **Review approval** when `pendingApproval` is set, **Review plan** for a plan-review user input, or **Answer question** for other pending `userInputs`). Clicking activates Glitter, unminimizes if needed, selects that thread (closing Settings/Command Palette if open), dismisses any linger on that thread, and closes the popover.
     - Right/Secondary *(my call, following Principle #6 — never show a dead Stop button)*:
       - When `canStop` is `true` (`thread.status === "running"`, including `waitingApproval` while running): **Stop** button (turns to disabled `Stopping…` once `cancelRequested` is true). Clicking sends the stop action without stealing focus from the user's current app.
       - When `canStop` is `false` (`lingering` finished runs OR idle `waitingInput` whose turn has already ended): **Dismiss** button to clear that run from the menu bar locally without mutating host state.

---

## 6. Technical Architecture & Contracts

### 6.1 Frontend (`apps/desktop/src/`)

1. **Settings (`types.ts`, `settingsPersistence.ts`, `settingsNav.ts`, `SettingsGeneral.tsx`):**
   - Add `menuBarProgress: boolean` to `Settings` and `DEFAULT_SETTINGS` (`true`).
   - Persist and normalize (`menuBarProgress !== false`) in `settingsPersistence.ts`.
   - Add macOS-only (`isMacPlatform()`) `SwitchRow` in `SettingsGeneral.tsx` under Workspace right below `Notifications`:
     - `setting="menu-bar-progress"`
     - Label: `Menu bar progress`
     - Help: `Shows a compact progress pill in the macOS menu bar while an agent is running or waiting for you.`
   - Add `menu-bar-progress` to `SETTINGS_INDEX` and keywords in `settingsNav.ts` (including `"menu bar progress tracker pill live activity status bar"`).
2. **Store extension (`lib/store.ts`):**
   - Extend `stopTurn(sessionId?: string)` so it can stop either the currently selected thread (existing default) or a specific `sessionId` triggered from the menu-bar popover.
3. **Snapshot derivation & sync (`lib/menuBarProgress.ts` + hook in `App.tsx`):**
   - Pure module exporting:
     - `MenuBarProgressSnapshot` and `MenuBarRunSnapshot` types
     - `buildMenuBarProgressSnapshot(input)` — pure, deterministic function transforming `threads`, `workspaces`, `selectedSessionId`, `models`, `theme`, `darkIntensity`, `accentColor`, `reduceMotion`, `enabled`, `preview`, and linger state into a bounded snapshot.
     - Reuses existing Glitter protocol helpers (`trailingWork`, `stepFromItem`, `backgroundAgents`, `agentCounts`, `itemIdentity`, `turnTokens`, `estimateTurnTokens`, `readTokenSpeed`, `estimateCallCost`, `modelFor`, `resolveTheme`) with a dedicated ~20-line `describeMenuBarActivity()` formatter so zero protocol parsing is duplicated while shell args, search queries, URLs, and prompt snippets are never exposed in the OS menu bar *(my call)*.
     - Reads the latest `taskChecklist` item from `thread.items` (same source as `AgentTimeline.tsx`) for plan steps, and `thread.goal` for goal progress.
     - Computes `startedAtEpochMs`: uses `thread.turnStartedAt` when present, falling back to a per-session first-seen timestamp map for runs already active on restore/resume (same pattern as `Activity` in `ThreadView.tsx`).
     - Manages linger entries and locally-dismissed idle `waitingInput` keys (`sessionId -> userInputVersion`) in a small client-side tracker (recording `finishedAt`, `outcome`, `durationMs`, final `tokens`, final `cost` when a run leaves `running`/`waiting`, with a timer scheduled only for the exact linger expiry — never polling every second!).
   - **Sync hook (`useMenuBarProgress()` in `App.tsx`):**
     - Guarded by `isTauri() && isMacPlatform()`.
     - Subscribes to `useAppStore` and pushes `invoke("set_menu_bar_progress", { snapshot })` only when the serialized snapshot actually changes, throttled to ~250ms during rapid token streaming and flushed immediately on phase/approval/plan/completion/settings changes.
     - Listens to Tauri `"menu-bar-action"` events (`{ kind: "open" | "stop" | "dismiss", sessionId: string }`):
       - `open`: calls `selectThread(sessionId)`, closes `settingsOpen` and `paletteOpen` if open, clears linger/local-dismiss for `sessionId`.
       - `stop`: calls `stopTurn(sessionId)` (only valid when `canStop` is `true`).
       - `dismiss`: removes `sessionId` from linger map (or records its current `userInputVersion` as locally dismissed for an idle `waitingInput` run) and immediately pushes the updated snapshot.

### 6.2 IPC Schema (TypeScript ↔ Rust ↔ Swift)

```ts
export type MenuBarRunPhase =
  | "running"
  | "waitingApproval"
  | "waitingInput"
  | "waitingPlanReview"
  | "stopping"
  | "completed"
  | "failed"
  | "cancelled";

export type MenuBarPlanStep = {
  text: string;
  status: "pending" | "inProgress" | "completed" | "failed" | "cancelled" | "skipped";
};

export type MenuBarRunSnapshot = {
  sessionId: string;
  title: string;
  workspaceName: string;
  phase: MenuBarRunPhase;
  activityLabel: string;
  startedAtEpochMs: number;
  /** Fixed final duration for lingering finished runs; null while running so Swift ticks locally. */
  finishedDurationMs: number | null;
  tokens: number | null;
  tokensEstimated: boolean;
  tokensPerSecond: number | null;
  contextPercent: number | null;
  costText: string | null;
  planDone: number | null;
  planTotal: number | null;
  planSteps: MenuBarPlanStep[];
  goalObjective: string | null;
  goalPercent: number | null;
  /** True only while `thread.status === "running"`, so Stop is never shown as a dead button on idle `waitingInput` runs. */
  canStop: boolean;
  cancelRequested: boolean;
};

export type MenuBarProgressSnapshot = {
  enabled: boolean;
  theme: "dark" | "light";
  darkIntensity: "subtle" | "mid" | "black";
  accentColor: AccentColor;
  reduceMotion: boolean;
  /** Session id of the featured run for the compact pill. */
  featuredSessionId: string | null;
  runs: MenuBarRunSnapshot[];
};
```

### 6.3 Rust Native Bridge (`apps/desktop/src-tauri/`)

1. **`src/menu_bar_progress.rs`:**
   - Defines `MenuBarProgressSnapshot`, `MenuBarRunSnapshot`, `MenuBarPlanStep` with `#[serde(rename_all = "camelCase", deny_unknown_fields)]`.
   - Validates and clamps before FFI:
     - Every `sessionId` passes `valid_session_id` (and `featuredSessionId`, if present, passes `valid_session_id`).
     - Max `8` runs, max `12` plan steps per run, strings truncated to safe character limits (`title <= 160`, `workspaceName <= 80`, `activityLabel <= 120`, `step.text <= 160`, `goalObjective <= 160`, `costText <= 24`), `contextPercent` / `goalPercent` clamped `0..=100`, `theme` / `darkIntensity` / `accentColor` / `phase` / `step.status` typed as closed Rust enums.
   - Serializes validated snapshot to UTF-8 JSON (NUL-free) and calls `glitter_menubar_update`.
   - Registers the C callback once via `glitter_menubar_init(callback)` holding a `OnceLock<AppHandle>` (only on `#[cfg(target_os = "macos")]`):
     - On `"open"` with valid `session_id`: runs on main thread to show/unminimize/focus `"main"` window and activate `NSApplication`, then emits `"menu-bar-action"`.
     - On `"stop"` / `"dismiss"` with valid `session_id`: emits `"menu-bar-action"` without activating the window.
   - Exposes `shutdown()` called from `WindowEvent::Destroyed` on `"main"` (and `RunEvent::Exit`) so the status item is cleanly torn down.
   - Non-macOS targets compile a thin no-op implementation returning `Ok(())`.
2. **`src/lib.rs`:**
   - Registers `mod menu_bar_progress;` and adds `menu_bar_progress::set_menu_bar_progress` to `tauri::generate_handler![]`.
   - Initializes the native callback in `setup()` (guarded `#[cfg(target_os = "macos")]`) and calls `menu_bar_progress::shutdown()` on main window destruction.
3. **`build.rs`:**
   - On `CARGO_CFG_TARGET_OS == "macos"`, probes `xcrun --show-sdk-version`; if the installed macOS SDK is `>= 27.0` (such as this Mac's `27.3`), passes `-D HAS_MACOS_27_SDK` to `swiftc` *(my call — keeps `.github/workflows/ci.yml` and `release.yml` building cleanly on `macos-latest` runners that may still have an older Xcode SDK while shipping full macOS 27 `NSStatusItemExpandedInterfaceDelegate` support on Xcode 27+ builds)*.
   - Compiles `swift/MenuBarProgress.swift` via `xcrun swiftc -emit-library -static -parse-as-library` targeting `<arch>-apple-macos13.0` (`arm64` or `x86_64` from `CARGO_CFG_TARGET_ARCH`) into `$OUT_DIR/libglitter_menubar.a`.
   - Emits `cargo:rerun-if-changed=swift/MenuBarProgress.swift`, `cargo:rustc-link-search=native=$OUT_DIR`, `cargo:rustc-link-lib=static=glitter_menubar`, frameworks (`AppKit`, `SwiftUI`, `QuartzCore`, `Foundation`), and Swift runtime search path (`/usr/lib/swift` + `swiftc -print-target-info` runtime path so both `cargo test` and release `.app` bundles link cleanly without adding external crates or modifying `THIRD_PARTY_LICENSES.txt`).

### 6.4 Native macOS Swift Module (`apps/desktop/src-tauri/swift/MenuBarProgress.swift`)

- Exposes `@_cdecl("glitter_menubar_init")`, `@_cdecl("glitter_menubar_update")`, and `@_cdecl("glitter_menubar_shutdown")`.
- `@MainActor` controller managing:
  - One lazily-created `NSStatusItem` (`NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)`), created only when the first visible snapshot arrives and toggled via `isVisible` thereafter.
  - Custom pill view hosted inside `statusItem.button` via `NSHostingView` (forwarding mouse events to the button so macOS status-item click tracking & expanded-interface sessions fire reliably!).
  - **macOS 27.0+ expanded interface:** Wrapped in `#if HAS_MACOS_27_SDK` and guarded at runtime with `if #available(macOS 27.0, *)`, sets `statusItem.expandedInterfaceDelegate`:
    - `statusItem(_:didBeginExpandedInterfaceSession:)` opens the `NSPopover` anchored to `statusItem.button`, storing the `NSStatusItemExpandedInterfaceSession`.
    - `statusItemDidEndExpandedInterfaceSession(_:animated:)` closes the `NSPopover`.
    - Closing the popover via Open / Stop / Dismiss / Escape / outside-click calls `expandedInterfaceSession?.cancel()` so menu-bar highlight state stays in sync.
  - **Fallback (macOS 13–26 or pre-27 SDK builds):** Wires `statusItem.button?.target/action` to toggle a `.transient` `NSPopover`.
  - **Local 1-second timer:** Runs a lightweight `Timer` on the main run loop **only** while at least one run has `finishedDurationMs == nil` and the status item is visible; stops immediately when idle or hidden.
  - **Waveform animation:** Smooth 5-bar capsule equalizer in the pill, paused whenever hidden, idle, stopping, or when reduced motion is active (either app `reduceMotion` or `NSWorkspace.shared.accessibilityDisplayShouldReduceMotion`).
  - **Accessibility:** Sets descriptive `accessibilityLabel` and `accessibilityValue` on the status bar button (e.g. `"Glitter agent progress"`, `"3 of 7 steps, 1 minute 42 seconds"`) and accessible labels on all popover controls.

### 6.5 Documentation & Verification

- Update `docs/DESIGN_SYSTEM.md` (same commit per `AGENTS.md`) with a **Menu bar progress (macOS)** section specifying the capsule pill, expanded popover card, live-only + linger lifecycle, reduced-motion handling, and Settings → General placement.
- **Tests:**
  - Frontend unit tests (`apps/desktop/src/lib/menuBarProgress.test.ts`): live-only visibility, multi-run priority (`waiting` > selected `running` > other `running` > `lingering`), plan step extraction & cap, goal fallback, protocol-honest omission when neither plan nor goal exists, token/estimate/cost formatting, linger expiry & immediate clear on dismiss/open/new turn, preview-mode suppression, and disabled setting.
  - Settings tests (`SettingsModal.test.tsx` / `settingsPersistence` tests): `menuBarProgress` defaults to `true`, persists `false`, searchable via `SETTINGS_INDEX`.
  - Rust unit tests (`menu_bar_progress::tests`): enum deserialization, `deny_unknown_fields`, invalid `sessionId` rejection, max run/step clamping, string truncation, and valid JSON serialization.
- **Full verification gate:** `npm run verify` (all TS, UI, a11y, contrast, notices, bridge, web, and native Rust tests), plus `npm run build:install` and live verification on macOS 27.3.

---

## 7. What's Left to the Builder

- Exact SwiftUI spacing, padding, font optical sizing, and subtle shadow/opacity tuning inside the pill and popover to match Glitter's Seam tokens cleanly on macOS 27.3.
- Exact waveform bar animation curve and phase offsets (while keeping CPU usage negligible and honoring reduced motion).
- Choosing the cleanest `NSStatusItem` button hit-testing wrapper (e.g. `NSHostingView` subclass overriding `hitTest(_:)` to return `nil` so clicks always flow cleanly to `NSStatusBarButton` and `NSStatusItemExpandedInterfaceDelegate`).
- Determining exact `swiftc` linker flags in `build.rs` for both `cargo test` and release builds (verifying `codesign --verify --deep --strict` succeeds in `scripts/install-desktop-build.sh`).
- Deciding whether `stopTurn(sessionId?)` also works gracefully if the thread has background agents or is in a different workspace than the currently open one.
