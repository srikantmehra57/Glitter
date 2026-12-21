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

## 2. Tonal surfaces

Use the derived ladders in [styles.css](apps/desktop/src/styles.css). The
canonical type, spacing and radius rules live in
[the design system](docs/DESIGN_SYSTEM.md).

| Surface | Tokens and roles |
|---|---|
| Inline transcript and pane content | `--chat-fill` (cards and code), `--chat-fill-strong` (selected and prominent content), `--chat-fill-recessed` (wells), `--chat-fill-band` (headers and footers) |
| Floating menus and dialogs | `--pop-bg` (opaque body), `--pop-rail` (adjacent rail), `--pop-recessed` (fields), `--pop-hover` and `--pop-selected` (rows), `--pop-band` (footer), `--pop-shadow` (elevation) |
| Sidebar and left navigation | `--nav-fill`, `--nav-fill-strong`, `--nav-hover`, `--nav-active`. Keep the shell material visible through these layers. |
| Semantic state | Use a quiet status tint. Keep dangerous menu items the same height as their neighbors, with semantic color on the label or icon. |

## 3. Alignment and interaction

Align engraved headings with the row gutter. Keep provider headings adjacent
to their options and place global controls in their own group. Size short
bubbles and menus to their content. Use a modest tonal lift on an automatically
focused search field and a clear ring on explicit keyboard focus.

Use the [radius rules](docs/DESIGN_SYSTEM.md#radius) to keep nested corners
concentric. A circle drawn with a token radius needs the `corner-shape: round`
opt-out. A percentage circle already stays round.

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
- [x] **Settings**: `SettingsModal.tsx` and its pages (`SettingsGeneral.tsx`, `SettingsAppearance.tsx`, `ModelsProviders.tsx`, `SettingsPermissions.tsx`, `SettingsAgent.tsx`, `SettingsAbout.tsx`), the shared primitives in `SettingsSection.tsx`, and the cards they open. Eight pages sit in a 232px rail; the open page unfolds its groups and sub-pages under its name, a sub-page shows a back button (⌘[) and a breadcrumb, and search reaches every setting, sub-pages included. Each page groups settings into rows, with detail one level down. Search lands on the row itself and preferences save as they change. Monochrome icons sit directly on the rail, page and row surfaces. Dense rows use an inset 1px hairline at 7% ink that disappears beside a hovered row. See `docs/DESIGN_SYSTEM.md` → Settings.
- [x] **Dialogs, Command Palette & Overlays**: `CommandPalette.tsx`, `CommitDialog.tsx`, `ConfirmDialog.tsx`, `TrustModal.tsx`, `SubagentModal.tsx`, `ModelEditDialog.tsx`, `GithubInstallDialog.tsx`, `HandoffDialog.tsx`, `WorkspaceDialog.tsx` — migrated from glass/borders/top-seam lines to opaque `--pop-bg` + `--pop-shadow`, borderless `--pop-recessed` inputs/wells, `--pop-rail` catalog rail, `--pop-band` footers, and flat `--pop-hover`/`--pop-selected` rows with `--pop-subtle` keycaps/pills.
- [x] **Diffs & History**: `DiffLines.tsx`, diff detail/conflict panels in `ReviewDock.tsx`, `GitGraphPanel.tsx` — softened `.segmented` (no `--raised-edge` or bottom `::after` seam line), `--chat-fill-band` diff toolbar, `--chat-fill` hunk headers and git graph, borderless `--chat-fill-recessed` stage checkboxes, and borderless conflict panels/hunk rows while keeping `.dock`'s outer `1px` `--border` pane split.
- [x] **Usage & Extensions Views**: `UsageView.tsx` and `ExtensionsView.tsx` / `ExtensionsStore.tsx` / `PluginLibrary.tsx` — borderless `--chat-fill*` cards, command/empty wells (`--chat-fill-recessed`), flat `--chat-fill-strong` active tab and chip pills, and no inner section border dividers.
- [x] **Topbar, Work Location, Turn Rail, Terminal, Browser & Onboarding**: `WorkLocation.tsx`, `TurnRail.tsx`, `TerminalPane.tsx`, `BrowserPane.tsx`, `Onboarding.tsx` — opaque `--pop-bg` + `--pop-shadow` turn-rail flyout, borderless work-location trigger/input, borderless terminal/browser headers, recessed browser address bar, borderless warning notice and viewport tray, and dividerless onboarding details while preserving all pinned shell invariants.

---

## 7. Executable design contracts

The [contrast gate](scripts/check-contrast.mjs),
[renderer checks](tests/ui-copy.test.mjs),
[composer layout test](tests/composer-layout.test.mjs), and
[accessibility sweep](scripts/check-a11y.mjs) run in `npm run verify`.
Check keyboard focus, motion preferences and compact layouts in the rendered
surface when changing its interaction or geometry.

## 8. Visual review

Use the mock renderer (`npm run dev:ui`) to inspect the redesigned surface in
OLED Black, Obsidian and Travertine with Ember and Blue. Check content fit,
clipping and alignment at compact and regular window widths. Record changed
design decisions in [the design system](docs/DESIGN_SYSTEM.md) and update the
roadmap above when a surface ships.

Use `npm run build:install` for a local macOS install. If only the DMG step
fails after Tauri creates a valid app bundle, run
`bash scripts/install-desktop-build.sh`.
