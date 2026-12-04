# Glitter — UI Redesign Specification (`DESIGN.md`)

This document is the actionable visual and interaction design playbook for redesigning surfaces across **Glitter**. It captures the exact design language established across the redesigned **Chat Transcript**, **Composer**, and **Composer Popovers / Modals**, so any agent or engineer can extend the same calm, borderless, Codex/Linear-grade craft to the rest of the desktop app without drift or regressions.

> **Relationship to `docs/DESIGN_SYSTEM.md`:** [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) remains the canonical specification of product terminology, tokens, copy rules, and per-surface behavior. Follow **both** files, and update `docs/DESIGN_SYSTEM.md` in the same commit whenever a redesign alters a documented visual or behavioral decision.

---

## 1. Core Design Philosophy: Quiet Tonal Elevation

Glitter's redesigned surfaces prioritize effortless scannability over visual chrome. On deep dark themes—especially **OLED Black (`#000000`)**—`1px` wireframe borders, nested icon boxes, divider lines, and glowing accents create immediate visual fatigue. Replace structural outlines with **calm, theme-derived tonal fills**.

1. **Separate by tone, not wireframe borders.**
   Cards, panels, pills, code blocks, bubbles, popovers, and dialogs separate from their parent surface via one gentle opaque tonal step (`--chat-fill`, `--pop-bg`, `--pop-rail`) and soft ambient elevation where floating—never `1px solid var(--border)` boxes around every block.
2. **Eliminate box-in-box nesting.**
   Brand marks, provider logos, avatars, and tool icons sit bare on their row or inside a single soft borderless circle (`border-radius: 50%`) when carrying primary semantic weight. Never wrap an icon in a dark bordered square inside a bordered row inside a bordered container.
3. **Prefer whitespace and tonal bands over divider rules.**
   Avoid `1px` horizontal or vertical cut lines between adjacent sections inside a card or modal. Use breathing room (`gap`, `padding`) or a whisper-quiet tonal shift (`--chat-fill-band`, `--pop-band`, `--pop-rail`) to communicate hierarchy.
4. **No decorative edge stripes or glass glare.**
   Do **not** use glowing vertical `::before` side-stripes (`--seam-line-v`), `inset 0 1px 0 var(--glass-edge)` bevel glare, or translucent `backdrop-filter` glass on popovers and dialogs where underlying text bleeds through. Selected rows and active tabs read through a flat tonal fill (`--pop-selected` / `--chat-fill-strong`) plus crisp typography or a right-aligned `--accent-text` checkmark.
5. **Size to content—never leave dead voids.**
   Dialogs, popovers, user bubbles, and inline cards fit their real content tightly. A 1-word prompt gets a compact `fit-content` bubble; a 1-model provider gets a compact picker height; short menus never scroll or show blank empty space.
6. **Calm at rest, responsive on intent.**
   Secondary per-row or per-message actions (copy, edit, discard, overflow `…`) remain quiet or appear on `:hover` / `:focus-within`, keeping the reading column clean while keeping every action one click away.
7. **Theme-native everywhere.**
   Never hardcode hex colors inside component CSS. Every surface must derive from the CSS token ladder via `var(...)` and `color-mix(in oklab, ...)` so **Obsidian Dark**, **Basalt**, **OLED Black**, and **Travertine Light** work automatically across all 9 accents.

---

## 2. Tonal Token Ladders (Reuse These Exact Recipes)

All theme base tokens live at the top of [apps/desktop/src/styles.css](apps/desktop/src/styles.css) (`--bg`, `--surface`, `--surface-2`, `--surface-3`, `--ink`, `--secondary`, `--tertiary`, `--accent`, `--accent-text`, `--accent-soft`, `--success`, `--warning`, `--danger`).

Two derived tonal ladders are already shipped and battle-tested across all 4 theme modes:

### A. Inline / Pane Content Ladder (`.thread-main` pattern)

Use for cards, bubbles, code blocks, checklists, callouts, recessed inputs, and grouped rows inside a full pane (Chat, Changes dock, Settings panels, Usage, Extensions):

```css
/* Dark (Obsidian, Basalt, OLED Black) */
--tone-fill: color-mix(in oklab, var(--surface-2) 60%, var(--surface-3));
--tone-fill-strong: var(--surface-3);
--tone-fill-recessed: color-mix(in oklab, var(--bg) 55%, var(--surface));
--tone-fill-band: color-mix(in oklab, var(--ink) 3.2%, transparent);

/* Light (Travertine) */
html[data-theme="light"] {
  --tone-fill: color-mix(in oklab, var(--bg) 52%, var(--surface));
  --tone-fill-strong: color-mix(in oklab, var(--bg) 82%, var(--surface));
  --tone-fill-recessed: var(--surface-2);
  --tone-fill-band: color-mix(in oklab, var(--ink) 3.5%, transparent);
}
```

| Step | Use for |
|---|---|
| `--chat-fill` / `--tone-fill` | Standard cards, code blocks, plan/checklist cards, diff/file groups, resting interactive panels |
| `--chat-fill-strong` / `--tone-fill-strong` | Emphasized surfaces, user prompt bubbles, hovered cards, active pills, compact primary surfaces, secondary buttons |
| `--chat-fill-recessed` / `--tone-fill-recessed` | Sunken wells, inline code inside elevated bubbles, search/text inputs inside cards, log/command output areas |
| `--chat-fill-band` / `--tone-fill-band` | Header/footer strips inside cards (code header, composer status header, approval/plan action footers) without `border-top`/`border-bottom` |

### B. Floating Overlay / Popover / Modal Ladder (Global `--pop-*` tokens)

Already declared globally in [apps/desktop/src/styles.css](apps/desktop/src/styles.css) right above `/* Select menu */`. Reuse these directly for all popovers, menus, palettes, and modal dialogs:

| Token | Dark Value | Light Value | Role |
|---|---|---|---|
| `--pop-bg` | `color-mix(in oklab, var(--surface-2) 35%, var(--surface-3))` | `var(--surface-3)` | Opaque floating modal / popover / menu body |
| `--pop-rail` | `color-mix(in oklab, var(--surface) 45%, var(--surface-2))` | `var(--surface)` | Split-modal side rail (separates from `--pop-bg` with `border-right: 0`) |
| `--pop-hover` | `color-mix(in oklab, var(--ink) 4.5%, var(--pop-bg))` | `color-mix(in oklab, var(--surface) 65%, var(--surface-3))` | Hover / keyboard-active option row |
| `--pop-selected` | `color-mix(in oklab, var(--ink) 8.5%, var(--pop-bg))` | `color-mix(in oklab, var(--bg) 60%, var(--surface))` | Selected row, active rail tab, current option (flat, `box-shadow: none`) |
| `--pop-recessed` | `color-mix(in oklab, var(--bg) 52%, var(--surface-2))` | `var(--surface)` | Borderless search input / field inside an overlay |
| `--pop-subtle` | `color-mix(in oklab, var(--ink) 4%, var(--pop-bg))` | `var(--surface)` | Distinct self-contained card inside an overlay (e.g., Orchestrator card, inline note) |
| `--pop-band` | `color-mix(in oklab, var(--bg) 26%, var(--pop-bg))` | `var(--surface-2)` | Quiet overlay footer strip (`border-top: 0`) |
| `--pop-shadow` | Deep dark shadow | Soft warm shadow + `0 0 0 1px rgba(27,25,22,0.055)` | Floating elevation without wireframe borders |

### C. Shell / Left Navigation Ladder (Global `--nav-*` tokens)

Because the left navigation sits directly on the translucent shell (`--bg` / accent wash), its fills use **translucent** `color-mix(..., transparent)` layers so window vibrancy and sidebar tint remain unobstructed:

| Token | Dark Value | Light Value | Role |
|---|---|---|---|
| `--nav-fill` | `color-mix(in oklab, var(--ink) 6.5%, transparent)` | `color-mix(in oklab, var(--surface-3) 64%, transparent)` | Primary sidebar controls (`New thread`, search input, empty workspace action, change pills, sidebar alerts) |
| `--nav-fill-strong` | `color-mix(in oklab, var(--ink) 11%, transparent)` | `color-mix(in oklab, var(--surface-3) 86%, transparent)` | Hover on primary controls, focused search input, borderless profile avatar circle |
| `--nav-hover` | `color-mix(in oklab, var(--ink) 5%, transparent)` | `color-mix(in oklab, var(--ink) 4.5%, transparent)` | Quiet row hover (threads, workspaces, footer utilities, rail buttons) |
| `--nav-active` | `color-mix(in oklab, var(--ink) 9.5%, transparent)` | `color-mix(in oklab, var(--surface-3) 82%, transparent)` | Selected thread pill, expanded profile trigger, inline rename input |

### D. Semantic Status Tints (Quiet, Never Loud)

When a surface represents warning, error, success, or active accent state, blend a small percentage (`7%–14%`) into the base tonal surface—never draw colored outline borders:

- **Error / failed card**: `background: color-mix(in oklab, var(--danger) 8%, var(--chat-fill));`
- **Warning / approval card**: `background: color-mix(in oklab, var(--warning) 8%, var(--chat-fill));`
- **Success badge / pill**: `background: color-mix(in oklab, var(--success) 14%, transparent); color: var(--success);`
- **Active toggle / accent card**: `background: var(--accent-soft);` (icon badge `color-mix(in oklab, var(--accent) 18%, transparent)`, icon `color: var(--accent-text)`)
- **Dangerous menu option** (e.g. `Full access`, `Delete`): keep identical row height/layout, color only icon and label (`--warning` or `--danger`); hover uses soft neutral `--pop-hover` (or subtle `12%` danger wash only on destructive confirm actions).

### E. Focus States Without Wireframe Glare

- **Auto-focused search inputs inside modals/popovers**: use a subtle tonal fill lift (`background: color-mix(in oklab, var(--pop-recessed) 55%, var(--pop-hover)); box-shadow: none;`) and lift the search icon from `--tertiary` to `--secondary`, rather than drawing an outline ring the instant a popover opens.
- **Explicit keyboard navigation (`:focus-visible`)**: keep clear accessible focus indicators (`outline: 2px solid var(--focus)` or subtle accent ring on keyboard focus) so keyboard accessibility remains rock-solid.

---

## 3. Typography, Alignment & Concentric Geometry

### Type Voices & Scale

Use **only** `--font-sans` for interface text (`--font-code` is reserved for code blocks, diffs and the terminal), and **only** the scale tokens from `:root` (never literal pixel sizes):

- **Prose, UI titles, labels, descriptions**: `--font-sans` (`--text-sm` 12px, `--text-md` 13px default, `--text-lg` 15px headings, `--text-xl` 18px page titles).
- **Paths, commands, counts, timestamps, shortcuts, prices**: `--font-sans` with `font-variant-numeric: tabular-nums` — never a mono face.
- **Engraved section headings**: `--font-sans`, `--text-2xs`, `font-weight: 500`, `letter-spacing: var(--label-tracking)`, `text-transform: uppercase`, `color: var(--tertiary)`.
  - **Alignment rule**: Section headings always sit **flush-left** with the row gutter (`padding-left: var(--opt-x)`). Never indent a heading past an icon column.

### Concentric Corner Radii

Nested corners must feel mathematically concentric (`r_inner ≈ r_outer − padding`), and **are enforced by automated tests**:

| Token | Value | Use for |
|---|---|---|
| `--r-xl` | `16px` | Composer frame, Command Palette, major floating dialogs |
| `--r-lg` | `12px` | Popovers, menus, primary cards, user bubbles, code blocks, approval/plan cards |
| `--r-md` | `8px` | Rows (`.workspace-row`, `.thread`, `.model-option`), nested cards (`.model-orchestrator`), search fields, buttons |
| `--r-sm` | `6px` | Items inside 6px-padded `--r-lg` popovers (`.menu button`, `.select-option` → `12px - 6px = 6px`), compact inline code/kbd |
| `--r-pill` | `8px` | Compact triggers (`.icon-btn`, `.nav-row`, `.picker-trigger`), status tags (`border-radius: 999px` only for pill chips, switches, and jump-to-latest) |
| `50%` | Circle | Dots, avatars, circular icon badges, round toggles. **Important:** add any new circular class to the `@supports (corner-shape: squircle)` opt-out list in [styles.css](apps/desktop/src/styles.css) line ~172 so Chromium keeps it round. |

### Interactive Controls & Micro-Details

- **Primary action buttons**: ink slab (`background: var(--ink); color: var(--on-ink)`), never gradient fills. Remember `.primary` and `.send` animate hover via `::before` (enforced by tests).
- **Secondary buttons**: borderless tonal fill (`background: var(--chat-fill-strong)` or `var(--pop-selected)`), stepping gently on hover.
- **Ghost / inline buttons**: transparent at rest, subtle tonal hover fill (`--hover` / `--pop-hover`), crisp `--ink` text on hover.
- **Header close (`×`) buttons**: vertically centered with the title block (`align-self: center`), quiet `--tertiary` at rest, `--ink` + soft hover fill on hover.
- **Meters & progress visuals** (like `EffortGauge`): use clean vector strokes with distinct lit vs. recessed-unlit contrast (`color-mix(in oklab, var(--ink) 13%, transparent)` unlit, crisp lit body, unified `--accent-text` when selected) so level reads instantaneously without text labels.

---

## 4. Do / Do Not Visual Anti-Patterns

| Do Not (Old Wireframe Pattern) | Do Instead (Quiet Tonal Pattern) |
|---|---|
| `border: 1px solid var(--border)` / `var(--border-heavy)` around cards, menus, dialogs, pills | `border: 0` + opaque tonal fill (`--chat-fill` / `--pop-bg`) + soft `--pop-shadow` when floating |
| `background: var(--glass-strong); backdrop-filter: var(--glass-blur); box-shadow: ..., inset 0 1px 0 var(--glass-edge)` on popovers | Opaque `background: var(--pop-bg); box-shadow: var(--pop-shadow)` — crisp readability, zero text bleed, zero top glare |
| Glowing vertical `::before` side-stripe on active rows, tabs, or menu selections | Flat `--pop-selected` / `--chat-fill-strong` fill + right-aligned `--accent-text` check or clean typography weight |
| Dark bordered square wrapper around icons (`.card-icon`, `.model-icon` with `box-shadow: inset 0 0 0 1px var(--border)`) | Bare icon aligned in a transparent slot, or a single borderless circular soft tint for primary semantic icons |
| `border-top` / `border-bottom` / `border-right` cut lines inside cards, rails, and popovers | Whitespace rhythm or tonal step (`--pop-rail` beside `--pop-bg`, `--pop-band` / `--chat-fill-band` for footers/headers) |
| Rigid fixed height on short modals leaving empty black space | Measure or compute content-fitted height (keeping tab switches height-stable across max provider/group size) |
| Indenting menu headings past option icons (`padding-left: calc(x + icon + gap)`) | Flush-left heading aligned with the row gutter |
| Placing a global mode toggle between a provider header and its items | Keep the header immediately connected to its list; pin global toggles in a distinct self-contained tonal card below or separately grouped |
| Bright focus ring around an auto-focused modal search bar on open | Recessed `--pop-recessed` fill shifting softly brighter on `:focus-within` |
| Oversized fixed-width boxes (`min-width: 300px`) for short user content | `width: fit-content; max-width: ...` with clean padding |
| The same generic glyph (a robot, a page) repeated down a list of agents or files | Identity per row: `AgentAvatar` (role icon in a soft tone disc) for agents, `FileIcon` (kind icon, quiet tone) for files |
| `stroke-width` in user units, so icon weight changes with icon size | Non-scaling strokes at `--icon-stroke` (1.35px; 1.2px ≤12px, 1.5px ≥20px) for lucide and Seam glyphs alike |

---

## 5. Reference Implementations Already Shipped

Before redesigning any new area, read these completed components and their corresponding CSS blocks as concrete ground truth:

| Pattern | Component(s) | CSS Location |
|---|---|---|
| Tonal inline cards, bubbles, hover action bar, metadata timestamps | [ThreadMessage.tsx](apps/desktop/src/components/ThreadMessage.tsx), [Markdown.tsx](apps/desktop/src/components/Markdown.tsx) | `styles.css` (`/* Timeline */`, `.thread-main`) |
| Collapsible thinking/steps, checklists, receipts, errors | [AgentTimeline.tsx](apps/desktop/src/components/AgentTimeline.tsx), [ThreadView.tsx](apps/desktop/src/components/ThreadView.tsx) | `styles.css` (`/* Timeline */`) |
| Interactive decision cards (approvals, plan review, user questions) | [ApprovalCard.tsx](apps/desktop/src/components/ApprovalCard.tsx), [PlanReviewCard.tsx](apps/desktop/src/components/PlanReviewCard.tsx), [UserInputCard.tsx](apps/desktop/src/components/UserInputCard.tsx) | `styles.css` (`/* Approval / input */`) |
| Floating inline search bar & jump pill | [FindBar.tsx](apps/desktop/src/components/FindBar.tsx) | `styles.css` (`.find-bar`, `.jump-latest`) |
| Left navigation, workspaces, thread rows & profile footer | [Sidebar.tsx](apps/desktop/src/components/Sidebar.tsx) | `styles.css` (`/* Sidebar */`, `--nav-*`) |
| Split-rail popover with content-fitted sizing & pinned global card | [ModelPicker.tsx](apps/desktop/src/components/ModelPicker.tsx), [AgentPicker.tsx](apps/desktop/src/components/AgentPicker.tsx) | `styles.css` (`/* Model + effort pickers */`) |
| Borderless option menus & visual meters | [SelectMenu.tsx](apps/desktop/src/components/SelectMenu.tsx), [EffortPicker.tsx](apps/desktop/src/components/EffortPicker.tsx), [GoalPicker.tsx](apps/desktop/src/components/GoalPicker.tsx) | `styles.css` (`/* Select menu */`, `.effort-gauge`) |

---

## 6. Surface-by-Surface Redesign Roadmap

Use this checklist to pick up and redesign the remaining parts of Glitter cleanly, one coherent surface group at a time.

### Completed Baseline
- [x] **Chat Transcript & Composer**: `ThreadView.tsx`, `ThreadMessage.tsx`, `AgentTimeline.tsx`, `Markdown.tsx`, `ApprovalCard.tsx`, `PlanReviewCard.tsx`, `UserInputCard.tsx`, `FindBar.tsx`, `Composer.tsx`
- [x] **Composer & Action Popovers**: `ModelPicker.tsx`, `EffortPicker.tsx`, `SelectMenu.tsx`, `GoalPicker.tsx`, `BranchMenu.tsx`, context meter popover, `@`/`/` mention menus, `.menu` action menus
- [x] **Left Navigation / Sidebar**: `Sidebar.tsx` (`New thread`, search, attention banner, workspace groups, thread rows, profile menu, usage/update popovers)
- [x] **Side panel & title-bar panes**: `ReviewDock.tsx` (one panel with Changes · Files · Overview tabs, single toolbar row, commit bar), `OverviewPanel.tsx` (replaces `TaskMonitor.tsx` and `EnvironmentPanel.tsx`), `FilesPanel.tsx` controls, `BranchMenu.tsx` (find-or-create), the three-button `.pane-cluster` and borderless `.branch` chip. Diff internals (`DiffLines.tsx`, hunk headers, line comments) only lost their cut lines and remain open below.

### Remaining Surfaces to Redesign

#### 1. Dialogs, Command Palette & Overlays (High Impact)
- **Files**: `CommandPalette.tsx`, `CommitDialog.tsx`, `ConfirmDialog.tsx`, `TrustModal.tsx`, `SubagentModal.tsx`, `ModelEditDialog.tsx`, `GithubInstallDialog.tsx`, `ImageViewer.tsx`
- **Styles**: `styles.css` (`/* Overlays */`, lines ~3371–3554)
- **Redesign goals**:
  - Migrate `<dialog>` surfaces and `.palette` from `1px solid var(--border-heavy)` + `--glass-strong` + `--glass-edge` to opaque `--pop-bg` + `--pop-shadow` + `border: 0`.
  - Remove horizontal divider lines between dialog header/body/footer; ground dialog footers on `--pop-band` and inputs on borderless `--pop-recessed`.
  - In `CommandPalette`, remove any glowing vertical edge stripe on active results; use flat `--pop-selected`, flush-left section headings, and clean keycap pills (`--pop-subtle`, borderless).
  - In `SubagentModal` and `TrustModal`, use the same quiet tonal cards and bare icons as `AgentTimeline` / `ApprovalCard`. (`SubagentModal`'s header already shows the agent's face and role name.)

#### 2. Diffs & History (remaining inside the side panel)
- **Files**: `DiffLines.tsx`, the diff detail in `ReviewDock.tsx`, `GitGraphPanel.tsx`
- **Styles**: `styles.css` (`/* Changes dock */`, lines ~3085–3305)
- **Redesign goals**:
  - Replace harsh inner `border-bottom` cut lines between `.dock-head`, `.review-controls`, and `.file-view-head` with clean spacing and subtle tonal strips.
  - Soften `.segmented` controls (remove `--raised-edge` and bottom `::after` seam lines if updating the segmented pattern—update `DESIGN_SYSTEM.md` in sync) and `.commit-box input` / `.files-controls input` to borderless recessed fills.
  - Make `.file-row` selection, staging checkboxes, diff hunk headers, and line-comment cards use calm tonal shading matching the chat code blocks and changed-files summary.
  - Keep `.dock`'s outer `border-left: 1px solid var(--border)` quiet structural pane split (matching the app's flush pane geometry).

#### 3. Settings Page & Configuration Cards
- **Files**: `SettingsModal.tsx`, `SettingsSection.tsx`, `ModelsProviders.tsx`, `OrchestratorPanel.tsx`, `ChatGptPlan.tsx`, `PermissionRulesCard.tsx`, `RunLimitsCard.tsx`, `HooksCard.tsx`, `DiagnosticsCard.tsx`, `FallbackModelsCard.tsx`, `MemoryCard.tsx`, `EnvironmentPanel.tsx`
- **Styles**: [apps/desktop/src/settings.css](apps/desktop/src/settings.css)
- **Redesign goals**:
  - Settings already uses opaque surfaces (`--bg` rail, `--surface` body, `--surface-2` cards)—now finish removing remaining wireframe card borders, row hairline dividers (prefer tonal cards/alternating soft grouping or minimal opacity hairlines only where dense key-value lists require them), and boxed icon containers.
  - Align Settings inputs, search box (`.settings-search`), badges, choice lists, provider rows, and model library rows with the borderless recessed/tonal fill grammar (`--tone-fill`, `--tone-fill-recessed`, `--tone-fill-strong`).
  - Keep `html[data-settings="open"]` portaled select menu rules consistent with the borderless `--pop-*` look.

#### 4. Usage & Extensions Views
- **Files**: `UsageView.tsx`, `ExtensionsView.tsx`, `ExtensionsStore.tsx`, `PluginLibrary.tsx`, `ExtensionThumb.tsx`
- **Styles**: `styles.css` (`/* Usage */`, `/* Extensions */`, lines ~1121–1670)
- **Redesign goals**:
  - Replace outlined stat boxes, chart wrappers, and extension discover cards with soft `--tone-fill` cards, borderless tonal pills/tags, and `--tone-fill-band` card footers.
  - Remove redundant inner boxes around `ExtensionThumb` and usage trajectory steps; unify tab strips and filters with the calm tonal active fill.

#### 5. Topbar, Work Location, Turn Rail, Terminal, Browser & Onboarding
- **Files**: `WorkLocation.tsx`, `TurnRail.tsx`, `TerminalPane.tsx`, `BrowserPane.tsx`, `Onboarding.tsx`
- **Styles**: `styles.css` (`/* Main */`, `.turn-rail`, `/* Task monitor */`, `/* Workspace environment */`)
- **Redesign goals**:
  - Refresh `.turn-rail` hover flyout to opaque `--pop-bg` + `--pop-shadow` (remove glass blur/border).
  - Refresh `.work-location` pills, `.terminal-pane` / `.browser-pane` headers, and `Onboarding.tsx` cards with borderless tonal fills and crisp hierarchy.
  - **Respect pinned shell invariants** (see Section 7 below—do NOT break `.sidebar`, `.main`, `.topbar`, `.app::before`, or `.app::after`!).

---

## 7. Hard Guardrails & Automated Invariants (Do Not Break)

`npm run verify` enforces structural, contrast, copy, and accessibility contracts. Before editing CSS or TSX, check every item below:

1. **Contrast parser ([scripts/check-contrast.mjs](scripts/check-contrast.mjs))**:
   - Reads the **first** `:root { ... }`, `html[data-theme="dark"][data-dark="subtle"]`, `html[data-theme="dark"][data-dark="black"]`, `html[data-theme="light"]`, and accent blocks in `styles.css`, and requires exact 6-digit `#RRGGBB` hex colors for core tokens.
   - **Rule:** Never place `color-mix()` or surface-specific tokens inside those top palette blocks. Declare new surface tonal tokens in their own later `:root` / `html[data-theme="light"]` block (just like `.thread-main` and `--pop-*`).
   - All **760/760** theme/intensity/accent pairs must pass WCAG AA (`≥ 4.5:1`).
2. **Pinned CSS contract tests ([tests/ui-copy.test.mjs](tests/ui-copy.test.mjs))**:
   - `.sidebar` must NOT declare `border-right`, `background`, or `backdrop-filter`.
   - `.app` must NOT declare `background`; `.app::before` must keep `background: var(--shell); opacity: var(--shell-opacity);` and `.app::after` keeps its `1px` `--wash-light` edge with no `box-shadow` or `--seam`.
   - `.main` must keep `background: var(--surface); border-left: 1px solid var(--border);` with no `margin`, `border-radius`, or `box-shadow`.
   - `.topbar` must keep `grid-row: 1; background: var(--surface); border-left: 1px solid var(--border);` with no `backdrop-filter`.
   - `.thread-scroll` must keep `overflow-x: hidden;`; `.thread .title` keeps `container-type: inline-size;`.
   - `.primary` and `.send` must NOT swap `background` on `:hover`; keep hover tint on `:hover:not(:disabled)::before`.
   - `:root` radius tokens must stay `--r-sm: 6px; --r-md: 8px; --r-pill: 8px; --r-lg: 12px; --r-xl: 16px;`.
   - `.menu button, .select-option` must keep `border-radius: var(--r-sm);`; `.workspace-row` and `.thread` keep `border-radius: var(--r-md);`; `.icon-btn`, `.nav-row`, `.picker-trigger` keep `border-radius: var(--r-pill);`.
3. **Composer boundary ([AGENTS.md](AGENTS.md))**:
   - Keep a `16px` clear buffer above the composer. Never render warnings, capability notices, status lines, worktree details, or the terminal beneath the composer.
4. **Accessibility ([scripts/check-a11y.mjs](scripts/check-a11y.mjs))**:
   - Every icon-only button requires `aria-label`; decorative SVGs require `aria-hidden="true"`.
   - Dialogs and popovers must support `Escape` dismissal and restore focus to their trigger.
   - Honor `@media (prefers-reduced-motion: reduce)` and `html[data-motion="reduce"]`.
5. **Isolated regression tests ([tests/regressions.test.mjs](tests/regressions.test.mjs))**:
   - If you add a new `lucide-react` import to a component bundled in isolation in `tests/regressions.test.mjs`, mirror the stub export in that test helper.

---

## 8. Redesign Workflow for Every Agent

Follow this exact loop for every surface you redesign:

1. **Read first**: Read this file (`DESIGN.md`), the relevant section of [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md), the target `.tsx` component, its `.test.tsx` file, and its CSS section.
2. **Implement cleanly**:
   - Strip wireframe borders, box-in-box icons, divider cut lines, glass glare, and glowing side stripes.
   - Apply `--chat-fill*` / `--tone-fill*` (inline panes) or `--pop-*` (floating overlays).
   - Fix structural UX friction (tight content-fitted sizing, intuitive grouping, clear visual hierarchy, clean hover/empty/loading/error states) while keeping all existing keyboard, ARIA, and unit-test contracts intact.
3. **Sync documentation**: Update [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) in the same commit to reflect any changed layout, token, or component decision, and check off the surface in Section 6 above.
4. **Visual QA across themes**:
   - Launch `npm run dev:ui` (`http://localhost:1420`) and inspect your surface in at least:
     - **OLED Black**: `document.documentElement.dataset.theme = 'dark'; document.documentElement.dataset.dark = 'black';`
     - **Obsidian Dark**: `document.documentElement.dataset.theme = 'dark'; delete document.documentElement.dataset.dark;`
     - **Travertine Light**: `document.documentElement.dataset.theme = 'light'; delete document.documentElement.dataset.dark;`
   - Check default accent (`ember`) and a colored accent (`blue`) for crisp contrast, zero clipping, zero dead space, zero border clutter, and clean alignment.
5. **Verify**: Run `npm run verify` (never run `node --test` and `cargo test` concurrently). Every gate must exit 0.
6. **Build & install (when shipping to the Mac)**: Follow the **One installed app on macOS** procedure in [AGENTS.md](AGENTS.md) (quit running Glitter, move old `/Applications/Glitter.app` to Trash, `ditto` the new release bundle into `/Applications/Glitter.app`, verify `codesign -vv --deep --strict`, move build-folder bundles to Trash, and launch `/Applications/Glitter.app`). Note: if macOS Finder automation blocks DMG creation in `npm run build`, build the signed app bundle directly with `npm run notices && npm run build:bridge && npm run tauri -w @glitter/desktop -- build --bundles app`.
