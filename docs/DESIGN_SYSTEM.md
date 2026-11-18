# Glitter — Design System

This is the one place Glitter's design is decided. Every UI change follows it,
and a change that alters a design decision — a new pattern, a token, a layout
rule, a page's name — updates this document in the same commit. Before UI
work, read the sections for the surfaces you touch; if what you need is not
here, extend this document first rather than inventing a one-off.

Tokens live in `apps/desktop/src/styles.css` (Settings adds `settings.css`);
where this document and the stylesheet disagree, the stylesheet wins and this
document should be corrected.

---

## Product principles

1. **Protocol-honest.** Show what the agent is doing. Never invent chain-of-thought. Prefer host todos, goals, tool names, and exit codes.
2. **Frost and ember.** Matte grey canvas, frosted glass panels, soft diffuse elevation, an ember glow as the brand signal. Transcripts, code and diffs always sit on solid surfaces; glass is for chrome (composer, popovers, dialogs), and the sidebar sits on the shell, which can show the window's own material. Live agent state uses `thinking-orbs` (`components/Orb.tsx`) and a restrained pulsing composer rule.
3. **Desktop, not web.** Overlay titlebar, dense lists, real menus and palettes. The default type is the system face; Appearance → Font can switch the interface to the bundled Inter face or another face already installed on the Mac. Fonts never load from a remote service.
4. **Density with hierarchy.** Developer sessions are long. Prefer 13px body, tight rows, collapsed tools. Hierarchy from contrast and spacing, not cards.
5. **One vocabulary.** Workspace, Thread, Agent, Provider, Model, Run, Plan, Changes, Terminal.
6. **Every control is real.** Hidden > disabled > fake.
7. **Providers first.** Glitter's built-in agent uses the model providers the
   user connects. External agent CLIs are not presented as providers.

---

## Terminology

| Use | Do not use |
|---|---|
| Workspace | Project (UI may say “Open a workspace”; “Add project” is retired) |
| Thread | Chat, conversation, session (except protocol errors) |
| Agent / Run | Task, job (unless quoting a host field) |
| Plan | Todo list (internal only) |
| Changes | Review dock, git panel |
| Terminal | The integrated terminal pane: the user's own shell on a PTY. Not the shell card in a run (a “command” step) and not the composer's `!` escape (a “shell command”) |
| Browser | The shared, agent-controllable Chromium pane. Not the mock browser preview used for UI development, and not the user's normal browser profile |
| Local / Worktree | Where a thread works: the workspace folder, or its own checkout on a `glitter/` branch. Not “sandbox”, “copy” or “isolated mode” |
| Stop | Cancel turn (button label: Stop) |
| Provider | Where models come from, as the model picker and Settings → Models & providers list them: a provider the built-in agent calls with your key or a local endpoint. Not “source”, “lab” or “backend” |
| Built-in agent | Glitter’s own agent (`harness` in code). In copy it is “the built-in agent”; the composer addresses it by its model (“Ask Claude Sonnet 5…”), and before one resolves by the connected provider’s name (“Ask Anthropic to…”) — never by the code name |
| Custom endpoint | A provider the user adds in Settings → Models & providers: their own name for it, its API type (OpenAI-compatible or Anthropic), its address, and a key only when the endpoint needs one. Not “custom provider” in copy |
| Source | A plugin marketplace added from GitHub in Extensions → Sources; its plugins list in Discover. “Marketplace” only tags the kind of repository in a preview |
| Allow in thread | An approval that reaches past this one call, for the rest of the thread. Its scope names what it covers (this exact command, a command prefix, one program, a file, a folder, the workspace). Not “session”, “rule” or “whitelist” |

An approval requested by a delegated run names that run in the approval card.
Its decisions apply to that call only, so the card does not offer an
**Allow in thread** scope for it.

Copy: short, present tense, no “successfully been executed.”

- Bad: “There are currently no previous conversations.”
- Good: “No threads yet”

Errors always answer: what happened, whether work was lost, what to do, whether we can recover.

---

## Color

The source of truth for every value is the token block at the top of
`apps/desktop/src/styles.css`. Don't copy hex values into components or into
this document; reference the token.

**Themes.** `:root` holds the dark theme, **Smoke** — a matte near-black canvas
with smoked glass — and `html[data-theme="light"]` overrides it with **Frost** —
a matte light-grey canvas with frosted-white glass. New installations default to
`system` (follows the OS); existing preferences remain intact.

**Dark intensities.** The dark theme comes in three depths, set under
Appearance → Interface theme → Dark intensity and carried on `html[data-dark]`:
`subtle` (**Graphite** — the surface ladder lifted one rung), `mid` (**Smoke**,
the default `:root` palette) and `black` (true black, for OLED). The intensity
blocks select on `html[data-theme="dark"][data-dark=…]`, so a light interface
never sees them; they move only the opaque surface ladder (`--bg`…`--surface-3`)
and the glass fills — except subtle's red (`--danger`/`--diff-del`), which lifts
with its surfaces to keep deleted-diff text at AA. The setting applies whenever
the interface resolves to dark, including the dark half of `system`.

| Token | Role |
|---|---|
| `--bg` | Window under-layer |
| `--shell`, `--shell-opacity` | The surface behind the sidebar: `--bg`, or `--bg` tinted with the accent. `lib/theme.ts` sets the opacity (0–1) of the layer that paints it; below 1 the window's material shows through |
| `--surface`, `--surface-2`, `--surface-3` | Solid panels, raised rows, wells, from lowest to highest — where transcript, code and diff content lives |
| `--ink` | Primary text |
| `--secondary` | Secondary text |
| `--tertiary` (alias `--muted`) | Meta, timestamps, captions only |
| `--border`, `--border-heavy` | Subtle dividers; composer and dialogs |
| `--hover`, `--active`, `--fog` | Row hover, pressed, selected |
| `--glass` | Frosted panel fill (boot panel) with `backdrop-filter` |
| `--glass-strong` | Near-opaque popover/menu fill — nested `backdrop-filter` cannot blur, so the fill must carry the obscuring |
| `--glass-edge` | 1px inner top highlight on glass surfaces |
| `--glass-blur` | Shared `backdrop-filter` recipe for glass chrome |
| `--well` | Recessed track under segmented controls and inputs |
| `--raised` | Raised tile: the selected segment, an active row, secondary buttons |
| `--glow-a`, `--glow-b`, `--glow-c` | Ambient accent-derived glow colors (app corner glow, EmberTiles art) |
| `--accent`, `--accent-hover`, `--accent-soft`, `--accent-text`, `--accent-contrast` | Focus, selection and links; tinted backgrounds; text on accent fills |
| `--accent-fill` | Primary button/handle fill — flat accent, or a gradient under the ember accent |
| `--focus` | Focus ring color (accent-derived, ≥3:1 against `--bg`) |
| `--success`, `--warning`, `--danger` | Status |
| `--diff-add`, `--diff-del` | Diff gutters and counts |
| `--syntax-keyword`, `--syntax-string`, `--syntax-literal`, `--syntax-comment` | Code token colours (per theme) |
| `--on-ink` | Text on `--ink` fills |
| `--shadow-sm`, `--shadow`, `--shadow-pop` | Soft diffuse elevation (overlays only) |

**Accents.** `ember` (Ember) is the default: primary actions use `--accent-fill`
(an ember gradient) with `--accent-contrast` text. `mono` (Monochrome) keeps the
flat ink-on-inverse treatment, and seven optional palettes (`blue`, `violet`,
`pink`, `orange`, `yellow`, `green`, `teal`) remain available under Appearance;
existing selections are preserved. Set the palette on
`html[data-accent]`; components never pick their own brand accent. Diff direction,
errors, and approval warnings retain their semantic status colors and labels.

**Contrast is enforced.** `npm run check:contrast` reads the actual token blocks
in `styles.css` and measures text/background, semantic, syntax, diff, and accent
pairs in both themes, all three dark intensities and all eight accents against
WCAG AA (4.5:1). It must not carry a second hardcoded color palette.

---

## Typography

```
--font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", system-ui, sans-serif;
--font-mono: "SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace;
```

`--font-sans` is the interface face. It starts as the system stack above. Appearance → Font (`uiFont`, stacks in `lib/fonts.ts`, applied by `resolveTheme` as the `--font-sans` property) can replace it. The declaration in `styles.css` stays the System stack, so the first paint matches the default. Code, diffs, the terminal and every other `--font-mono` surface keep that face.

| Choice | Face |
|---|---|
| System | SF Pro on this Mac (the default) |
| Inter | Inter Variable, bundled locally with weights 100–900 |
| Google Sans | Google Sans Variable, bundled locally with weights 400–700 |
| Helvetica | Helvetica Neue, then Helvetica |
| Avenir | Avenir Next |
| Gill Sans | Gill Sans |
| Futura | Futura |

Inter and Google Sans come from `@fontsource-variable/*` and are compiled into the app, so they work offline and look the same on every Mac. Each other optional stack names a face that ships with macOS and then a relative that ships more widely, so a missing face still resolves. There are no remote font requests and no serif interface choice; a retired or unknown saved value falls back to System.

**Interface zoom is native window scaling, not a second type scale.** Appearance →
Display & accessibility has Zoom out, the current percentage, Zoom in and Reset.
It uses the existing 50–200% levels in `lib/zoom.ts`, drives the native webview,
and shares the View menu's saved zoom across launches. Do not add a competing
font-size preference or scale individual components to imitate it.

**The type scale.** UI text uses these tokens and nothing between them. A new
or changed rule names a token, never a literal size; the only literals left are
reading prose in replies (`.prose`, 14px body with its own heading steps) and
display headings on the welcome stage.

| Token | Size | Use |
|---|---|---|
| `--text-2xs` | 10.5px | Tags, counts, kbd hints, code inside meta lines |
| `--text-xs` | 11px | Captions, section labels in navigation, timestamps |
| `--text-sm` | 12px | Help text, meta lines, small buttons, notes |
| `--text-md` | 13px | Body, row labels, controls, nav rows — the default |
| `--text-lg` | 15px | Panel titles, the Settings navigation title, dialog titles |
| `--text-xl` | 18px | Modal headings |
| `--text-2xl` | 22px | Empty-state and Settings page headings |
| `--text-3xl` | 28px | Onboarding heading |

| Role | Size | Weight | Tracking |
|---|---|---|---|
| Display (welcome titles) | 34–38px (30px at compact widths) | 400 | -0.035em |
| New-thread heading | 26–30px | 400 | -0.03em |
| Settings page title | `--text-2xl` | 600 | -0.025em |
| Section heading in a page | `--text-md` | 600 | -0.01em |
| Brand wordmark | 17px | 600 | -0.03em |
| Title (thread name) | `--text-md` | 600 | -0.01em |
| Body | `--text-md` | 400 | -0.01em |
| Compact | `--text-sm` | 400 | 0 |
| Caption | `--text-xs` | 400 | 0.02em |
| Mono | `--text-sm` | 400 | 0 |

---

## Spacing

Scale: 2, 4, 6, 8, 10, 12, 16, 20, 24, 32.

- Sidebar rows: Standard 28px (30px for New thread and the attention row), Comfortable 34px or Compact 26px from Appearance; an 8px inset, a 15px icon column and an 8px gap stay constant
- Conversation column: `min(860px, 100% - 40px)`
- Inspector width: 360 default, user-resizable from 300 up to the smaller of 60% of the window or the space that leaves the thread 336
- Terminal width: 36% of the window, clamped between 320 and 480; it shares the Inspector's side-panel space rather than taking height from the thread
- Browser width: 52% of the window, clamped between 420 and 860; it shares that same side-panel space and becomes full-pane at compact widths
- Title bar height: 52 (the window controls sit on its centre line; 50 in compact browser windows)

---

## Radius

Corners are slight, macOS-sized, and grow with the surface. Use the tokens, not
literal pixel values.

| Token | Value | Continuous | Use |
|---|---|---|---|
| `--r-sm` | 6px | 8px | Menu and option items, progress tracks, rename inputs, Settings cards and controls |
| `--r-md` | 8px | 11px | Inputs, cards in the transcript, code blocks, sidebar rows (workspace header, threads) |
| `--r-pill` | 8px | 11px | Single-line controls and rows: buttons, chips, icon buttons, file rows, picker and menu triggers |
| `--r-lg` | 10px | 14px | Cards, popovers, dialogs |
| `--r-xl` | 12px | 16px | The composer and the command palette |

A row inside a popover takes a smaller corner than the popover, so the two
curves stay concentric. Sections that nest inside a bordered surface use
`calc(var(--r-*) - 1px)` so their corner follows the parent's edge.

Where the engine supports `corner-shape`, every corner is an Apple-style
continuous curve (`squircle`) and the tokens take the larger "Continuous"
values, since a squircle of the same radius reads tighter. macOS WebKit does not
support it yet, so the app draws circular arcs at the base values. Circles opt
back out with `corner-shape: round`; a new circle needs adding to that list in
`styles.css`.

Micro marks — inline code, key caps, checkboxes, plan marks, chart swatches —
keep their own small radii.

The main pane has no radius of its own: it runs flush to the window's edges,
and the window's 16pt corner (macOS 26 and later) rounds it.

Circles are allowed for status dots, spinners, radio knobs and avatars-as-dots;
switches are pill tracks with round knobs.

---

## Borders and elevation

Hierarchy from background + 1px border plus soft diffuse shadows. Use
`--shadow-sm` for hairline lift, `--shadow` for cards and panels, and
`--shadow-pop` for popovers, the palette and dialogs. Each theme defines its own
values.

Popovers and menus are near-opaque glass (`--glass-strong` + `--glass-blur` +
`--glass-edge`): a popover nested inside another backdrop-filtered surface (the
composer) cannot blur what's behind it, so its fill must be opaque enough that
content never stays legible through it.

---

## Iconography

One set: `lucide-react`, 13–16px, 1.75–2 stroke, monochrome `currentColor`.
Status uses a 6px dot: muted idle, accent unread, success running, danger error.

Navigation rows (the sidebar, the Settings categories) carry a bare 15px icon
in `--tertiary`; the current row uses `--accent-text` in the sidebar and `--ink`
in Settings. There are no icon wells.

**Extension thumbnails.** Every skill, plugin and MCP server shows a thumbnail
(`ExtensionThumb`, art from `lib/extensionArt.ts`): a rounded `--r-md` tile.
A plugin from GitHub shows its own logo (a Codex `interface.logo` or a
conventional `assets/icon.png`) or, without one, its owner's GitHub avatar,
filling the tile. A skill that ships a logo shows it the same way: the
`interface.icon_large` (else `icon_small`) its `agents/openai.yaml` names, or a
conventional `assets/icon.png`; a single-colour `currentColor` SVG is skipped,
since an image would draw it black. A marketplace listing that lives in another
owner's repository shows that owner's GitHub avatar (fetched once into a cache,
in the background); a listing in the source's own repository keeps its
generated tile. Either way it carries the source's avatar as a small corner
badge, ringed in `--surface`; a plugin with a logo carries its owner's avatar
the same way. Everything else is tinted
with one of eight tones and holds the Lucide icon for what it does: store
entries and featured repositories are mapped by id; anything else is matched on
its name, then its marketplace category, then falls back to its kind (wand,
package, server) with a tint hashed from its name so it never changes between
renders. 56px in the Add from GitHub preview, 40px on Discover cards, 36px in
the Installed and Sources lists, 32px in other installed lists, 24–28px in
dialog lists. Never repeat one generic glyph down a list of extensions.

---

## Motion

Every state change eases; nothing snaps and nothing lingers. Use the tokens,
not literal milliseconds:

| Token | Value | Use |
|---|---|---|
| `--dur-1` | 120ms | Hover, press and colour changes |
| `--dur-2` | 180ms | Popovers, menus, switches, small reveals |
| `--dur-3` | 240ms | Panels, dialogs, page changes, the sidebar column |
| `--ease` | standard | Colour and opacity |
| `--ease-out` | decelerate | Anything that enters or changes size |
| `--ease-spring` | slight overshoot | Switch knobs, radio dots and check marks only |

- **Rows and controls.** Hover, selected and focus states transition over
  `--dur-1`. Buttons scale down slightly while pressed.
- **Accent fills.** A control filled with `--accent-fill` keeps that fill in
  every state. Under the ember accent it is a gradient, and a gradient cannot
  ease into a flat colour: the image drops out at once and the colour fades up
  from nothing, which flickers. The hover colour is a `::before` layer that
  fades in over the fill.
- **Popovers** enter from the side they are anchored to: `pop-in` opens
  downward, `pop-up` upward, `pop` where the side is chosen at runtime. Set
  `transform-origin` to the anchor corner.
- **Dialogs** use `dialog-in`, with the backdrop fading in alongside.
- **Disclosure.** Content a user opens grows in and shrinks out with
  `<Collapse>` (height and opacity). Pass `animate={false}` for content the
  virtual list restores rather than the user opens, so scrolling cannot shift.
- **Layout.** The sidebar column and the Terminal and Changes panes animate
  their width; the transcript gives way instead of jumping.
- **Arrivals.** Waiting and live-status surfaces rise in with `rise-in`;
  ordinary transcript rows do not animate as they arrive.
- **Live work.** One Orb or agent mark carries the live state, with a spinner
  on the current row when useful. Timeline text does not shimmer, groups do
  not pulse, and steps do not pop when they complete.
- **Completion.** The receipt appears without a check animation. Its success,
  failure, or warning color belongs to the small status mark, not a card fill.
- **Exits.** Whatever animates in also animates out, faster than it came:
  sections shrink with `.reveal.closing`, popovers use `pop-out` over
  `--dur-1`, dialogs `dialog-out` and the Changes pane `dock-out` over
  `--dur-2`. Keep the element mounted for the exit with `usePresence`,
  `<Presence>` or `<Collapse>` and add the `closing` class; never delay the
  state change itself (see DECISIONS.md). Lists whose content disappears with
  the query, like the composer's mention and slash menus, close at once.

Honor `prefers-reduced-motion: reduce` — no transitions, no pulse. Appearance →
Display & accessibility → **Reduce interface motion** adds the same treatment
through `html[data-motion="reduce"]`; it never overrides the Mac's request.
`motionReduced()` is the shared check for CSS-adjacent behavior, presence exits,
count-up charts and terminal cursor blinking, and the thinking orb pauses its
canvas as well as its tint loop. Keep both the media query and the root-attribute
rule when adding motion.

Settings → Appearance offers the nine `thinking-orbs` animations with a live
preview in the current accent, neutral by default. The saved choice applies to the agent's live thinking
indicator; Automatic uses Working normally and Solving at peak effort. Paused,
connecting and empty states retain their existing treatment.

Do not animate decorative blobs.

---

## Component behavior

### Thread row

One line, 28px tall, on the sidebar grid (below): the agent's mark fills the
icon column under the workspace's folder — the harness H — so the column is
never empty and every title starts
on the same line as the workspace names. Then the title, rolling to its tail on
hover when clipped, and at its end the pin, the worktree branch chip, the
change-count pill, the thread's state and the relative time. The state is one
of attention, then a running spinner (disabled if reduced motion), failed,
unread; it rides beside the time, and a running thread has no time, so its
spinner is the row's last mark. Unread is ink weight 500 on the title, never
the same as running. Hover swaps the time for the ⋯ menu: Rename, Pin, Archive,
Mark as unread/read and Delete stay first-class thread actions. Open in Finder
and Copy path follow the thread's worktree when it has one. Copy task path is
Harness-only because only Harness has a canonical per-session JSONL log; Copy
log path is the app log, Copy session ID is exact, and Go to config opens
Glitter's own settings document, never a renderer-supplied path. **Export
Markdown** saves the thread's recorded messages through the native save dialog;
the file identifies its omissions and asks for review before sharing. It is
hidden in preview, which has no saved thread. Fork is not yet available for
Harness threads. View model trajectory opens Usage filtered to that thread;
Report issue opens a pre-filled GitHub draft but never submits it. The long menu
scrolls inside short windows.

Uncommitted change counts render as one small mono pill on `--fog` — `+N` in
the diff-add colour, `−N` in diff-del — that gives up its width before the row
can clip (and hides entirely in a very narrow sidebar). A derived title drops
attachment markers (`[Image #1]`, `[Screenshot]`) so it starts at real words;
a message that was only attachments is untitled.

### Agent turn

The agent's side of a turn reads top to bottom as **what it did → what it
says**. A turn does
not wear a provider mark or an agent mark. Who is running is the composer’s
model control. The thinking orb belongs to the live status line, so a settled
turn never wears a paused one.

1. **Work.** Everything the agent did before its answer: activity groups,
   step rows, and the *notes* it writes between steps. Top-level work and the
   answer share the conversation edge; only expanded children indent, by the
   16px mark column and its 8px gap. There is no timeline rail. A note is
   narration, not the answer: a bare caret and its first sentence in
   `--text-sm` `--secondary`, truncated to one line. It stays folded until
   the reader opens it, including the newest note of a live turn. Opened, the
   prose indents by one mark column and stays `--text-sm` `--secondary`, with
   headings at that size. A note the reader opened stays open. Subagents,
   workflows, errors and an inline plan are transparent sections on the same
   edge and never fold away. A context compaction is a seam, not a step:
   **Context compacted** in quiet text between two hairlines, with danger text
   when it failed.
2. **Answer.** The message the turn settles on — its last, with no work after
   it — in 14px `--ink` prose, with space above the work and Copy and Retry
   once the turn ends. It is the strongest text in the timeline and the only
   full prose. While a turn runs, its trailing message is shown as the answer;
   if the agent then calls a tool, that message becomes a note.

A user message or settled answer with a real `recordedAt` shows its local 24-hour
**HH:mm** beside the action row. The timestamp stays visible while Copy, Edit
and Retry remain hover-only; missing or invalid timestamps are omitted rather
than replaced with the reload time. Message-action tooltips open above the
controls and align inward from the nearest content edge, with the hovered footer
raised above adjacent transcript content so the label is not clipped.

While the turn runs, each note and each group stays one line. When the turn
settles on an answer, the work folds (animated, in view only) to one bare-caret
row above the answer — **Worked for 3m 21s** (the turn's time, or the summed
step time marked `~`), then only the step count in `--text-sm` `--tertiary`
and the failure count in danger when a step failed. A turn with a single line
of work, or with no answer (failed, stopped), stays open. Find in thread opens
a fold, and a folded note, that holds the match. The Done line and changed
files stay on that same conversation edge.

### Agent step / tool row

One 28px line by default and deliberately quiet: one monochrome mark in a 16px
column, then the verb in `--text-sm` `--tertiary` and the path or command in
mono `--text-sm` `--secondary`. The mark shows the kind of work at rest; a
spinner, alert, or cancelled mark replaces it only when that state matters.
There is no second kind tile, routine success check, tinted icon background,
or repeated per-step duration. Background state and a nonzero exit code stay
at the row's end. Aggregate durations still come from the steps. Expand for
output or error in a bounded well; the group itself does not become another
scroller. Routine completed reads/searches start collapsed. A failed step
stays one line, with a danger mark, until the reader opens it; a failure that
happens while the row is on screen opens then. A thought is one line — the
verb, then the first sentence in `--text-sm` `--tertiary` — until opened. The
opened thought is `--text-sm` `--tertiary` prose, below the answer's 14px
`--ink`.

### Activity summary

A run's collapsed activity row is one quiet line: a bare caret, then what ran
— **Ran 4 tools** when the group did any tool work, thoughts included in that
count rather than renamed into steps, **2 thoughts** when it was only
reasoning, **3 steps** for anything else — a danger failure count, and the
total duration. The title does not take accent color and there is no live dot.
The row starts closed, including while the turn is running and when a step
failed. Opening it indents the steps by one mark column, with no rail or nested
scrolling pane. The failed step appears as its own line; its error opens from
that line. There is no composition bar or chip row: detailed counts stay in
the row's tooltip, and the steps themselves are the detail. The title comes
from `activityTitle` and the counts from `activitySummary` in `lib/agent.ts`,
never from guesswork.

### Live status line

The working row has one 20px live Orb, then the current action in `--text-md`
`--secondary`, elapsed and token facts in `--text-sm` `--tertiary`, and a bare
caret when details are available. It has no second action icon, accent tile,
or shimmering label. Its dropdown lists the same step rows, indented by one
mark column, then the streamed thought under a quiet "Thinking" header in the
same `--text-sm` `--tertiary` voice as an opened thought. A compaction is
omitted there: that seam is already marked in the trace above.

While reply or reasoning text is streaming, the working facts may add `~N tok/s`
after the token count. Once the answer is visible, the rate moves beneath that
streaming answer in the same quiet fact style. The renderer estimates it from
the same characters-per-token heuristic and active stream time, independently
of provider or CLI usage data; gaps between chunks are capped at one second.
The live rate hides while waiting or stopping, and after two quiet seconds,
rather than presenting a stale rate.

### Plan

A transparent checklist section, not a nested card. `completed` check,
`inProgress` filled current, `pending` empty, `cancelled` muted strike.

While a turn has pending or active plan steps, the checklist appears by default
as a centered floating **Plan** pill 16px above the composer, with no pinning
control. The pill uses `--r-pill`, near-opaque glass and the popover shadow, and
shows completed/total progress. Clicking it opens a compact 320px checklist
popup above and 12px to the pill's right, clamped inside the window. The popup
header is static: the composer pill is the only disclosure control, so closing
cannot leave a second collapsed bar. Clicking the pill again, clicking outside
or pressing Escape closes the whole popup; finishing or stopping the turn
restores the checklist to its original place in the transcript.

### Composer

Attached to the thread, not a floating island. Enter sends, Shift+Enter newline. Stop replaces send while running. Context chips are removable.

The writing area sits on `--surface`, above a fine divider and a quiet toolbar.
Attach and mention share a group, separated from the run settings by a rule;
context usage and Send form the trailing group. Max keeps the same composer
surface and the same effort control: no level is singled out.

The toolbar is one row that reads left to right: what to add (attach, mention),
how to run it (model and reasoning, permissions), then status and action
(context meter, Send). The context meter opens a card. The title is Context
window, and the figure beside it is used/window and that share. When cache
reads and writes add up to the used count, the bar splits into Prompt, Cached
and Cache write, and the card shows the average cache hit rate. Estimated cost
stays when the model has a price. Today lists the models used on this Mac
today, each with its share of that total. Compact stays on a thread that can
compact. The selectors are one family of 28px borderless
controls (`.picker-trigger`, and `.select-trigger` inside `.composer-foot`)
that fill a capsule on hover; short 16px hairlines separate model, effort and
permissions, as one separates attach and mention from them. The model control
pairs the agent mark with the model name; effort is its own control beside it.
On a built-in agent thread the model control may instead read **Orchestrator**
with an Activity mark, and the effort control becomes the goal control in the
same footprint (see Goal below). Every agent has the same permissions control,
headed Permissions. The app
decides for every model: **Ask** (edits run, commands ask), **Auto** (ordinary
commands run and can read outside the workspace; risky commands still ask) and
**Full access** (asks only before changing protected files). The Auto description names the outside
read boundary. A thread already
on Read only keeps that choice until it is changed. Each description is one
line, and the menu is wide enough to show it without a break. A mode never changes its shape, only its tone: Full access takes the warning
colour for as long as it is selected. When the composer
narrows, the model name truncates first, then labels fold to their icons; the
row never wraps.

Keep a 16px clear buffer above the composer. It is the final surface in the
thread column: nothing may render below it, including warnings, capabilities,
worktree details, status lines or the terminal. Status and recovery controls
belong inside the input frame; worktree details sit above its writing area.
The terminal and Browser open beside the thread in the right-hand side-panel
space, never in the thread column. Terminal, Browser and Changes share that
space: opening one closes the others. While a setting is applied the controls are locked but keep their
look (`.settling`), so the toolbar does not blink.

The thread column is one width: transcript content and the composer share
`--composer-inset` and an 860px `--content-max` on `.thread-main`, so every edge
lines up at any width. Edge chrome follows the
column — the prompt rail hugs the panel's left edge, vertically centred, and
the find bar sits just inside its right edge.

The model picker opens above the composer and stays within the window. It has
exactly two levels: **providers**, then **models**. The rail is a 56px column of
provider icons — no names; a label floats beside the hovered or focused icon,
and the list's header names the open provider. It lists connected providers in
a fixed order, with no Agents section. A dot marks the provider the thread's
model comes from. The list shows that provider's models; catalogs that mix labs
group them under lab headings inside the list, never as a third level. Search
spans every provider, with provider headings. The library in Settings → Models &
providers decides which models are offered; the old hide switches are retired.
Removing a library entry leaves existing threads unchanged. The foot links to
managing the library. One click on a row picks it
and closes. A built-in agent thread gets one **Orchestrator** switch row above
the list: off, it describes routing across the role models in Settings, or says
a Lead and Builder are needed first and leads to Settings; on, it names the
goal. It is hidden while a search is active, and a
switch closes the picker. Turning it on or off reaches the live session at once,
and turning it off restores the manual model and effort from before. Picking a
model row, including the selected one, leaves Orchestrator for that thread or
draft without changing the new-thread default in Settings.

Model prices show the known input and output rates per million tokens. When a
catalog supplies only one rate, the other is shown as `—`; an unknown rate is
never called free. The model library uses the same convention. A cost estimate
that excludes unpriced tokens is visibly labelled partial.

**Select menus** (`SelectMenu`: permissions, mode, effort, every select in
Settings) share one anatomy. The popover has a 6px inset. A row is a grid: a
20px icon column when the row has an icon, the label (`--text-md`, weight 500,
20px line), and a 16px check column kept on every row — so both edges line up
whichever row is chosen. The heading shares the label's left edge. When rows
have icons it clears the icon column and the 10px gap; when they don't, it
shares the row's 10px gutter. A row with a description is "rich": 8px vertical
padding, the icon and the check locked to the label's line, the description
(`--text-sm`, `--tertiary`) wrapping under the label in full — never cut off
or clamped — and 4px between those rows. Hover takes `--hover`. The chosen row
is the same raised tile as a model row (`--raised`, `--shadow-sm`,
`--raised-edge`) with an `--accent-text` check. A danger row uses `--warning`
on its icon and label at the same weight as the others, so it stays in the
column; it does not take a warning wash. The menu measures its height,
including its border, at its final width and sizes to its content up to
`--select-max-height`, so a short menu never scrolls or clips its last row.

Reasoning effort (`EffortPicker`) is the shared select menu: the chip names
the level, and the menu lists the model's levels from least to most, each with
its dial and the model's own default tagged Default. The effort picker is
visible always across providers; when a provider or model reports effort
levels, those levels are used, and when there is no data from the provider or
model, it falls back to the default effort vocabulary and default level.
Levels are not described. One click picks a level and closes; the left and
right arrows on the closed chip step it without opening anything. No level gets
its own colour, bars or effect. A pick stays drawn while it applies, and a
rejected pick returns to the session's applied value. The model and effort
commands open these two controls.

**Goal** (`GoalPicker`) takes the effort control's place while Orchestrator
runs on a built-in thread, in the same select menu and chip. The chip names the
goal in one word — Cost, Balanced, Output — and, while a shape is queued for the
next message, both, as in “Balanced · Small next”. The menu carries two
headings: **Goal** (Optimize for cost, Balanced, Optimize for output, each with
its one-line summary) and **This message** (Auto, then Small, Builder,
Lead-guided and Lead only, each with its one-line description; Auto is tagged
Default). A shape applies to the next message, not the running turn: a delivered
send returns the control to Auto, a steer leaves the shape queued, and a send
that failed keeps it. A goal pick leaves a queued shape alone. Picks follow the
same drawn-while-applying rule as effort. Floors still apply after sending, and
the live line and completion receipt mark `· floor` when one raised the chosen
shape; the reason is on hover.

In the model list a check trails the selected capsule row, a Zap marks the
base row while its fast variant is selected, and price sits right of the name,
so rows compare at a glance.

### Completion

A completed turn closes with one quiet line under the reply, with no rule or
box, starting on the content column: a small success check leading **Done**,
then the turn's facts in `--text-sm` `--tertiary`, dot-separated — duration,
estimated token speed, tokens, estimated cost, and the model last with a 12px mark — and Undo
and Review as quiet buttons at the end. A routed turn replaces the
cost estimate with its route: the decided shape, a `floor` mark when a floor
raised the per-message choice and a `fallback` mark when routing itself fell
back (the reason on hover), the calls and models it used, and the
model that executed it as the last fact. A staged Orchestrator turn adds one
quiet route-facts line under the head: `--text-xs` `--tertiary`, dot-separated,
with a Scout when one ran, the Lead plan and Builder, consults spent, any
takeover and the reviewer. Single-role routes add no line. The plan, context
pack, build report, review notes and automatic guidance appear as ordinary
collapsed trajectory steps titled **Lead plan**, **Context pack**, **Build
report**, **Lead review** and **Lead guidance**. A completed answer keeps this
line even when
the host supplies no usage or edit summary, so Review always opens the Changes pane. Undo appears
only when a saved file state lets it run; the strip never explains why it is absent. Only an Undo or Reapply that failed adds a line. An
undone turn reads **Undone** in place of Done, and its button offers Reapply.
Usage stays attached to the matching latest turn. Reported usage reads as
input and output (`12K in · 3.1K out`); a reply-only estimate keeps its `~`
and says tokens. The final token speed uses the live local estimate, with its
explanation on hover. Cost estimates keep `≈`. A host that reports no per-turn usage still reported its step
times: the summed time, marked `~`, fills the metrics row rather than leaving
it empty. Failed, stopped and interrupted turns use the same unboxed receipt
line, with status color on the small mark and their recovery controls intact.

Changed files sit on the content column as one review card: **Changed 3
files**, then up to three file rows — basename in mono `--ink`, directory in `--text-xs` `--tertiary`,
an arrow at the end — each opening its diff. **Show 2 more files** reveals the
rest; **Show fewer files** folds them back. The card reports paths and a
count, never invented line statistics.

### Settings

Settings is a full-window page, not a floating dialog. Its categories rail is
fixed at 240px (`--settings-nav-width`), independently of the chat sidebar's
user-resizable width, with 12px gutters. Opening focuses the page itself, so no
control greets it with a focus ring. Settings takes the place of the app view:
the app steps back (fades and hides) while it is open and fades back as it
closes. The rail is opaque `--bg` and the page is opaque `--surface`, split by
one hairline; neither inherits the chat shell's tint, translucency, glass or
glow. The title-bar strip of the categories holds **Back** after the window
controls; the page's own strip holds the save hint and Close (Esc). Both strips
drag the window.

**Information architecture.** Pages are named once, in `lib/settingsNav.ts`,
and the navigation, search and the command palette all read those names.

| Group | Pages |
|---|---|
| AI | Models & providers · Orchestrator |
| Workspace | Extensions · Permissions · Threads |
| App | General · Appearance · Commands & shortcuts · Usage |
| System | Diagnostics · About |

- **Models & providers**: one page for where models come from and which models
  the picker offers. An affected upgrade opens with the existing
  `.settings-callout` treatment: **Your model library replaces hide switches**.
  It explains that saved hide choices exclude automatic imports, while explicit
  additions and existing threads stay unchanged. **Got it** saves the
  acknowledgement without clearing those exclusions. When an earlier build
  already removed the choices, the notice says they are unavailable and asks
  the user to review the library instead of claiming to restore them. New
   installs and unused old switches need no notice. The page opens with an
   at-a-glance **Overview** strip (connected provider count, configured model
   count, current thread default) beside **Add provider**. **Providers** follows:
   when no provider is connected (or when adding one), a full-column gallery
   shows **Create custom endpoint** first, then available built-ins grouped under
   **Model labs**, **Gateways & hosting** and **On this Mac**, with search. Once
   providers are connected, a horizontal filter bar of provider pills (**All**
   plus each connected provider with its model count and 7px readiness dot —
   success when ≥1 model, warning when none) and a model filter input sit above
   full-width provider cards. Each provider card header shows its mark, name,
   **Connected** status, API format, endpoint address, credential mask, model
   count, and **Test all**, **Add model**, **Edit connection** and **Remove**
   actions. Opening **Edit connection** (and new-provider setup) reveals the
   connection form: **Name** (custom endpoints only), **Base URL** and **API
   format** side by side, and **API key**, then one primary action (**Connect**,
   **Enable**, **Add endpoint**, or **Save** enabled only when dirty). A hosted
   provider's Base URL is read-only — the key is only ever sent to that fixed
   address — and its API format is a read-only line; custom endpoints edit both,
   and local servers edit the address with a **Reset default** action. The key
   field has a show/hide eye; once a key is saved the field shows only its mask
   and asks for a new key to replace it. Custom endpoints are minted by the
   keychain under their own id; the app shows only the user's name, and the
   endpoint's mark is its initials on the custom tile. Any number can coexist,
   each its own filter pill, card and provider in the model picker; changing an
   endpoint's address clears the saved key unless a new one is entered, so a
   saved key is never sent to a new server. Inside each card, **Models** lists
   only the models the user added for that provider in full-width rows showing
   the display name, raw id when renamed, **Default** badge when matching the
   user's saved default model, **Fallback #N** badge when in the fallback chain,
   context window, output cap, effort range, price and modality tags, with
   **Edit**, **Test** (preserving latency chips and non-destructive failure alerts
   across filter switches) and **Remove**; an empty card invites **Add model**.
   **New thread defaults** follows — the default model and reasoning effort,
   chosen from the connected library, with **Refresh details** in its section
   header. A saved default that left the library stays visible in the picker,
   labelled **Saved selection · not in the current catalog**. **Fallback models**
   follows defaults — an ordered chain of up to five models via `SelectMenu`,
   filtered to connected providers and flagging any entry whose provider
   disconnected or model left the library. **Web search · optional** is a single
   collapsed card at the bottom whose summary names the active provider once
   one is keyed; Tavily, Brave Search and Exa list compact rows with an
   **Active** / **Saved** badge, key mask, collapsible key form with show/hide
   eye, and **Get a key at** link. The first key saved is the one used.
   **Add model** opens a dialog with that provider selected: a **Smart configuration**
   switch (on by default) fills what the provider reports when a suggestion is picked
   or an exact listed id is typed; off, a pick sets only the id. **Model ID**, then
   **Context window** and **Max output tokens** side by side, are always visible;
   suggestions stay reachable in a bounded scrolling list with refresh. **Advanced
   settings** starts collapsed for additions (open for edits): a display name, the
   effort levels as chips with one marked **Default**, and image, document and video
   support that may stay **Unknown**. The context and output fields use the
   placeholder **Automatic**. When the context window is unknown, the harness
   uses a provisional request budget and says so without presenting it as the
   model's actual window. The output value is the maximum the model may use: the
   harness may lower it to leave room in the known or provisional budget and says
   when it does. With no value it uses the model listing or a bounded fallback.
   The cap reaches the wire as Anthropic's
   `max_tokens`, OpenAI's `max_output_tokens`, or a gateway's `max_tokens`.
   Model ids retain all vendor/path segments after the
   hosting provider's prefix. Provider and model id are fixed during edits, so editing
   metadata cannot silently create a second entry. The dialog is 560px with the shared
   modal chrome: a head with the title and close, a scrolling body, and a foot with
   **Reset form**, the provider summary, Cancel and the primary save.
- **Orchestrator**: **Use Orchestrator for new threads** (off by default; the
  help names the default agent when it is not the built-in one), then **Goal** —
  Optimize for cost, Balanced or Optimize for output, each with a one-line
  summary — then **Roles**: Lead, Builder and Small-task model pickers over the
  model library, where Small-task offers **Same as Builder**. Each picker
  carries its role's fixed capability check underneath: a spinner while it
  runs, then a quiet **Ready** or **Not supported** chip with the reason and an
  icon button to run it again. An inherited Small-task shows the Builder's
  check; the Router is checked when **Advanced** opens. A collapsed
  **Advanced** card holds the Router picker, which offers **Same as
  Small-task**. A missing catalog shows one quiet card linking to Models &
  providers; an enabled but incomplete setup states that a Lead and Builder are
  required. A **Data disclosure** card lists each provider that will receive
  prompts and code, grouped by role order, and names local providers. It
  applies to built-in agent threads only.
- **Extensions**: a bar of three tabs — **Discover**, **Installed** and
  **Sources**, each with a count — and **Add from GitHub** (primary) at its
  right; the bar sticks to the top of the page while it scrolls, and a tab
  opens at its top. Discover is the store grid (see Extension library);
  Installed lists **Plugins** (from GitHub), **From the store**, then the
  thread's skills and MCP servers; Sources
  lists added marketplaces and **Featured on GitHub**. Harness MCP keeps
  redacted workspace rows visible while startup is denied. An inline approval
  card lets the user approve the exact reviewed workspace/home configuration,
  keep it disabled, or revoke approval. Changes invalidate the old approval;
  secret values and raw argument text never enter the review.
- **Appearance**: Interface theme, Display & accessibility (native interface
  zoom and Reduce interface motion), Font, Accent color, Sidebar (row density,
  translucency where supported, and tint), then Thinking orb. Density and motion
  save with the other settings; zoom uses the same session-memory preference as
  the View menu. Standard density and Reduce motion off preserve the original look.
- **Permissions**: approvals for new threads, a **Disable Terminal pane**
  switch, **Protected files**, then built-in agent rules. Protected files is
  one card in the rule-list style: the patterns in effect (the defaults until
  the user changes them) in monospace, each with Remove, then an input and an
  **Add path** button; a note below explains the pattern syntax and that
  `.git` is always off-limits, and offers **Restore defaults** as a text button
  only when the list differs from the defaults. The switch affects the interactive Terminal
  only; agent commands continue to follow their approval and permission rules.
  Rules start with a **Rules for** select menu: **All workspaces** edits global
  rules, and a named workspace edits only its additional rules. The selected
  workspace's full path appears in the row's help, which states that its worktree
  threads inherit the same rules and global rules still apply. Denies in either
  scope always win. Switching scope clears unfinished rule input. Rules use
  separate **Always allow** and **Never allow** cards, with a monospace rule
  list, an input and an Add rule button in each.
  Invalid rules and failed application are explained beside the cards, with a
  retry for a failed application. Copy states that Edit rules cover built-in
  edits, while shell commands can still change those files, that Read rules
  keep the read tools and search out of a file, and that commands
  executed indirectly by other programs cannot be inspected. **Run limits**
  follows in a settings card with labelled numeric fields for turn steps,
  delegated steps, approval expiry and the transient retry budget. Each field
  shows its units and bounds; failed application offers a retry in the card.
- **Threads**: thread list cutoff (`Show threads updated within`), **Durable
  memory** (`MemoryCard` — lists global and trusted-project memories, adds a note
  across `fact`/`preference`/`workflow`/`decision`/`pitfall` with secret
  rejection, deletes entries, or confirms clearing a scope), and **Archived
  threads** (restore or permanently delete archived threads); archived/thread deletion
  uses the existing destructive confirmation stating that saved and delegated
  conversations are permanently deleted. A failed deletion keeps the thread and
  unsent draft available for retry; Archive stays reversible.
- **Usage**: the heading reads **Usage stats**, with an **App usage** pill beside
  it and no sentence or hairline. The column is 960px so the year of activity
  fits; every other page stays 760px. A stat strip leads with total tokens
  (the larger value), then the peak day, the longest turn, and the current and
  longest streaks — each an icon, value and label, left-aligned, hairlines
  between. The activity map is one year of days, month labels above the grid
  and a Less/More level legend under its right edge; its heading names the
  busiest day in the year. Daily, Weekly and Cumulative change what a cell
  means, and the grid stays the same year. Last 7 days and Last 30 days filter
  only the daily trend, from the trend card's own head. A donut shows each
  model's share. Provider, trajectory, agent, tool
  and insight cards follow in the same card chrome, and each call in the
  trajectory carries a quiet role tag (Router, Small, Builder, Lead) when the
  Orchestrator made it. The map uses chart series 1, so it
  stays a data colour when the accent changes. Model lines and the donut take
  the series palette in size order. Refresh and Clear history sit at the top
  right of the page, level with the heading: Refresh recomputes the local
  charts. A day in the activity map and a
  model in the trend legend answer a hover at once with a tooltip — the day's
  date and tokens, or the model's full id and the tokens it drew — instead of
  waiting on a native title. On first paint the year settles in one
  left-to-right sweep, the trend lines draw themselves in once, the donut
  fades up, the stat values count up and the provider share grows from
  nothing; a range or grain change repaints colour without replaying the
  motion.

A thread menu's **View model trajectory** opens this page and scrolls to the
trajectory. Only that card is filtered to the selected thread; the app-wide
totals and charts stay unchanged. A quiet banner names the thread and offers
**View all threads**, and a thread with no recorded calls gets an honest empty
message. Ordinary Settings navigation clears the filter; it is not persisted.

**Motion.** The category highlight moves on the click; the page renders a beat
later (`useDeferredValue`) and fades up 4px over `--dur-2`, transform and
opacity only. Cards below the fold use `content-visibility: auto`. The app view
steps back through `html[data-settings]`, never an app-wide `:has()`.

**Layout.** One centred column (`.settings-column`, 760px) on every page except
Usage, which is 960px. The desktop scroller has 28px top, 40px horizontal and
80px bottom padding. The page head is the title (`--text-2xl`) and one sentence,
with no hairline. Usage drops the sentence, puts an App usage pill beside the
title, and puts its Refresh and Clear history actions at the right of the same
row. A section is a heading (`.settings-card-heading`, `--text-md` 600) with one
line of help, then a card; 32px between sections. Cards and grouped lists are
transparent with a 1px `--border` and `--r-sm` corners, not filled or elevated
panels.

- A setting is a row in a card (`.setting-row`): at least 56px tall with 12px
  vertical and 16px horizontal padding, name and help on the left, and the
  control on the right. Selects and text fields are 240px wide and 32px high;
  small buttons are 26px high. Focus uses a 2px `--accent-soft` ring around a
  `--focus` border.
- Navigation search and category rows are 32px high. Group labels are uppercase
  `--text-2xs`; the selected category uses a neutral `--active` fill and `--ink`
  text rather than an accent well or decorative shadow.
- A sentence that qualifies a card sits under it (`.settings-note`); context
  that needs a box uses `.settings-callout`; an empty state with a next action
  uses `.settings-empty`.
- Switches use `.toggle`: a compact 32×18 pill track in `--accent-fill` when on,
  with a 14px round knob in `--accent-contrast` and an invisible expanded hit
  area. Exclusive choices use the radio list.
- A continuous value uses `.slider`: a thin track filled to a round thumb, with
  the value beside it. It repaints while it is dragged and saves once, when the
  gesture ends.

**Saving.** Preferences save as they change, and the page strip says so.
Messages (copied, a failed save) appear as a glass toast at the foot, never as a banner that
shifts the page.

Select menus portal directly into the page, outside its scroller. Their
positions use the page's padding box; viewport coordinates belong only to menus
outside a dialog. Keep every option within the page and choose the side with
room. While `html[data-settings="open"]`, portaled Settings menus use the same
`--r-sm` corners, neutral selected state and opaque `--surface-2` fill without
backdrop blur; this root-scoped exception must not restyle composer or review
menus.

New-thread defaults read the model library when Models & providers opens.
They never reuse or replace a conversation's model list. Show loading or
errors, and identify a saved selection that is not in the library explicitly;
preserve the preference until the user chooses another model or the agent's
default.

At widths up to 960px the scroller uses 24px top, 28px horizontal and 64px
bottom padding, and setting controls narrow to 210px. At widths up to 720px the
categories become one scrolling row above the page, group labels and the version
line hide, the scroller uses 20px top, 16px horizontal and 56px bottom padding,
and setting rows wrap their controls instead of overflowing.

### Extension library

**Discover** is a grid of cards (two columns, one under 720px): the thumbnail,
the name and kind with its tags (or, for a marketplace listing, its category
and author), one summary line (the full description is its tooltip), what a
bundle installs, the command a server adds or the repository a listing lives
in, and at the card's foot where it comes from (**Bundled with Glitter** or
**from** a source) and Install or Remove, aligned across a row. The toolbar is
the search field, the kind filter (All · Plugins · Skills · MCP servers), a
source menu once a source is added, and a refresh icon button. A count line
sits above the grid; past 36 cards a **Show more** row pages in the rest.
Before any source is added, **Featured on GitHub** shows four compact cards
above the grid.
An MCP installation confirmation from the bundled store names the
configuration destination and says that tool calls follow the thread's
permissions and grants. If it starts via `npx`, it also says a runtime and
network download may be needed at startup.

**Add from GitHub** is a 640px dialog with a fixed header, a scrolling body and
a fixed footer. Without a request it opens on a mono repository field with
**Fetch** and a **Try one** list of featured repositories; a link that is not
on github.com is explained under the field before anything is fetched. While
fetching, a skeleton of the preview sweeps and a status line names the
repository. A plugin preview leads with a 56px thumbnail, the name, version and
Installed tags, the author, the `owner/repo` link and the short commit, the
description and format tags; then one line counting what it holds and a group
each for **Skills**, **Commands** (installed as skills called with `/name`) and
**MCP servers** (each command line in mono, and the variables it expects in
`--warning`), every row a checkbox, with Select all/none past one row. What the
built-in agent will not run (agents, hooks, language servers), name clashes and
other notes sit in one `--fog` note list. The footer says where files go, then
Cancel and **Install** (**Install N** for a partial choice, **Update** when it
is installed). A marketplace preview lists its first twelve plugins and offers
**Add source**. After installing, the body becomes a centred confirmation with
a success mark and **Done**.

**Installed → Plugins** rows show the thumbnail, the name with version,
**Update** and **Off** tags, the description (two lines), and a facts line
(`owner/repo` · what is installed · Updated …), with **Update** and the switch
at the right; turning a plugin off dims the row. The row opens to its long
description, its skills and commands as mono chips (not-installed ones dimmed),
its servers, notes, an Author/Source/Commit/License/Folder list, and **View on
GitHub**, **Fetch latest** and **Remove** (`danger-text`). **Sources** rows use
the same facts line (plugins · Refreshed …) with Browse and refresh and remove
icon buttons.

### Prompt rail

A dash per message the user sent, at the left edge of the transcript, with the
current one longer and at full ink. Hover or keyboard focus opens it into a list
of first lines; choosing one scrolls to that message. It appears once a thread
has two prompts.

### Title bar

The title bar is one strip of the shell across the top of the window
(`--titlebar-height`). The window controls, the sidebar's buttons, the thread
title and the panel's actions all sit on its centre line, in that order. It has
no fill and no edge of its own, so the accent tint and the window's translucency
reach it as they reach the sidebar. The main panel starts below it and holds
only the thread; the title bar is never drawn inside the panel. Its title lines
up with the panel's left edge and its last action with the panel's right edge.

**Pane controls.** Browser, Terminal, Files, Monitor and Changes are icon-only
buttons, in that order, with their names in hover and keyboard-focus tooltips;
Terminal and Changes also include their shortcuts. Files and Monitor open their
inspector views directly instead of duplicating them in a menu. A direct view
button switches away from another view on the first click and closes only its
own active view on the next. Its pressed state follows that view, with Changes
including Diff; it does not merely follow whether the inspector is open.

**The sidebar group.** Show/Hide sidebar and Search are one group of 28px icon
buttons, in that order, with tooltips and no labels. With the sidebar open the
group sits at the sidebar's right edge (12px in); collapsed, it slides with the
sidebar to just after the window controls. It is one element whose box narrows
with the sidebar, and the toggle is one button throughout, so nothing re-mounts
under the pointer. Search grows the thread search field in under New thread
(`<Collapse>`) and focuses it; Escape, or leaving it empty, folds it away, and
it stays while it holds a query. The search shortcut and the palette open it
the same way. Toggling the sidebar moves the title bar sideways only; nothing in
the panel shifts up or down.

### Collapsed sidebar

The sidebar gives up its column entirely. New thread, Open workspace, Settings
and Usage join the sidebar group after the window controls (`--window-controls`, group width
`--rail-width`), and the title starts after them. Nothing may sit under the
window controls.

Clicking Show sidebar expands the sidebar again; hovering the toggle does
nothing. Only an explicit toggle — the button or the keyboard shortcut —
changes the saved layout.

### Inspector

Appears when the user opens Changes or when the workspace is dirty *and* they have not dismissed it. Not a permanent third column on clean trees after first dismiss.

It is a real pane beside the transcript, not an overlay: a left-edge separator resizes it with pointer or arrow keys (24px, Shift 96px, Home/End to the bounds), and the saved width persists across launches without following window resizes. An expand action swaps the transcript for the pane — the composer stays visible — and at ≤1000px the same focused layout applies with an explicit Thread / Changes toggle instead of a floating panel. The header folds its counts and stats first so it fits at 300px (dock container query, no overflow).

**One review surface.** Changes is the only primary destination; there is no
four-tab strip. The 44px header names the current view in `--text-md` `--ink`,
with a plain `--text-xs` file count and compact diff totals rather than a count
pill. Diff is a detail state with **Back to changes**, not a peer destination.
Files and Monitor have direct icon-only title-bar buttons; Environment and Git
Graph live in the icon-only **More views** menu. Every non-Changes view also
offers Back to changes. Each view names its region. Refresh belongs to Changes,
Diff and Git Graph; Expand and Close remain available everywhere.

**Environment.** A compact stack of transparent, bordered, collapsible cards
opens with Environmental Information: the active branch, Changes and its
aggregate +/- totals, Commit or push, Git Graph, the local computer and
workspace. Context, Connectors, Outputs and Servers follow. Context uses the
agent's reported used/window tokens and a small accent meter, with exact totals
in its disclosure. Connectors lists the current agent's real MCP configuration
and opens Settings → Extensions for management. Outputs deduplicates saved tool
artifacts and opens them in Files. Servers lists only the shared Browser's
current loopback URL and opens that page in Browser; a remote web page is not a
local server. Empty states name the source that will populate them. Remote
Control is a **Local only** status, never a switch, until the app has a real
remote-control capability.

**Scope and diff.** The scope selector sits on Changes and Diff. Choosing Last
turn, Staged, Unstaged, or Branch opens that scoped diff directly; a changed
file opens its patch as before. Back to changes returns to the actionable list
without resetting the stored review scope. One file does not add a redundant
file selector. Scope/base behavior, open-file tracking, line comments, and
scoped read-only rules do not change.

**Changes list and actions.** One emphasized Commit or push action opens the
shared commit dialog; Stage all stays visible. Commit and push and Push in the
icon-only **Git actions** menu open that same dialog, while Pull and Create pull
request keep their existing behavior. File rows are 32px and one line:
basename, a truncating directory, per-file +/- counts, stage checkbox, and
hover/focus discard. The repetitive Modified label moves into the tooltip;
added, deleted, untracked, and other meaningful states remain visible. Files,
Environment and Monitor use the same quiet hierarchy: small section headings,
28–32px rows, no count pills, status glow, or unnecessary container fill.

**Commit or push dialog.** A native dialog shows the branch and diff totals, a
multiline message field, Include unstaged changes (on by default), and Commit /
Commit and push / Push rows. The selected row carries Continue; choosing a push
operation and continuing is the explicit push confirmation. A blank message
uses the current thread's agent to draft one, then performs the selected action.
Closing or changing workspace before drafting finishes cancels that
continuation. A push failure after a successful commit switches to Push-only
retry. Close and Escape discard an uncommitted draft, but cannot pretend to
cancel a native mutation already in flight.

**Git Graph.** A read-only Inspector view renders Git's own branch topology,
short hashes, decorations and subjects for the active workspace or worktree.
It is capped at 200 commits, names truncation, loads on entry and offers
explicit Refresh and error Retry. No revision, remote or refspec comes from the
renderer.

The Diff detail renders structured rows — an old/new line-number gutter (full `--ink`, never the faint tertiary on tinted rows), a sign column, then code — with changed-word marks at `--diff-add`/`--diff-del` alpha .18 over the .11 row tint. A Unified/Split preference only takes effect when the pane's rendered width reaches 640px (measured, not the saved value); long lines scroll horizontally rather than wrapping. The same row renderer backs edit-approval previews, without numbers when the source positions are unknown.

**Syntax colouring.** Code gets theme-aware token colours from four tokens — `--syntax-keyword`, `--syntax-string`, `--syntax-literal`, `--syntax-comment` — applied as `.syntax-*` classes; everything else stays `--ink`. Mark direction still comes from row tint + word marks, which compose with token colours. Highlighting is lazy (highlight.js core + per-language grammar chunks), debounced and bounded — unknown languages, oversized sources and any failure render the exact same text uncoloured; no highlighter theme CSS is imported. The renderer is shared between the Diff detail, approval previews and Markdown code blocks.

### Browser

A real side pane beside the transcript, opened from the title bar's Browser
button or revealed by the built-in agent's first page launch. It shares the
Inspector/Terminal space: opening one closes the others, and the composer stays
in the thread column with its 16px buffer. At ≤1000px Browser takes the pane and
the title-bar button returns to the thread; the Thread/Changes segmented toggle
is hidden while Browser is open so it cannot offer a dead Thread action.

The 46px header has the globe, **Browser**, the current page title or workspace,
an optional working spinner and Close. A second quiet navigation row has Back,
Forward, Reload, a mono address field and Go. The page itself is a JPEG viewport
on `--well`, fitted with `object-fit: contain`, at 5 fps only while visible. No
remote HTML, DOM or script enters the app renderer. Pointer coordinates account
for letterboxing; a click focuses an invisible, labelled keyboard capture for
text and special keys. Tab remains in Glitter rather than trapping keyboard
users in the remote page. Resize updates the actual browser viewport.

Empty and failure states name what happened and offer the next action. A short
footnote says that agent inspection shares page content and screenshots with
the selected model provider. Frames are transient store state, never settings,
thread history or session memory. Closing the header closes this thread's browser;
hiding the panel stops only its stream and leaves agent work able to continue.

### Palette

Centered, 420px, search field + command rows with shortcut glyphs. Arrow keys + Enter. Esc closes.

### Dialogs

`<dialog>` with backdrop. Esc = cancel (discard drafts). Do not persist on backdrop without an explicit Done.

---

## State patterns

| State | Treatment |
|---|---|
| Empty | Title + one next action |
| Loading | Named status (“Opening thread…”) not a mystery spinner |
| Running | Timeline + plan + Stop |
| Waiting | Approval / question card, focus moved, `alertdialog` |
| Failed | Banner + retry/settings |
| Storage recovery | Dismissible warning banner above the thread, including host-wide thread-index recovery; preserve any existing storage warning |
| Interrupted | Receipt on the run + Continue. Harness also offers Leave stopped, which sends nothing. File undo stays the snapshot control. |
| Offline | Top banner, composer disabled |
| Preview | Badge on sidebar; no live host commands |

---

## Accessibility

- Visible 2px `--focus` rings, 2px offset (inset on rows)
- Icon-only buttons have `aria-label`
- Transcript `role="log"`; running status `aria-live="polite"`
- Contrast ≥ 4.5:1 for all text, enforced by `npm run check:contrast` (`--tertiary` is for captions only)
- Tab order: sidebar → thread → composer → inspector
- Skip link retained
- Minimum hit target 28px (32px preferred for primary)

---

## macOS

- Overlay titlebar, `hiddenTitle`, traffic lights inset (18, 28). macOS 27
  centres them 2pt above that inset, on the title bar's centre line (y 26)
- Drag regions on titlebar and sidebar top
- No custom window controls
- `⌘,` Settings, `⌘N` new thread, `⌘K` palette — do not steal `⌘Q` / `⌘W` / `⌘H` / `⌘M`
- Reduced transparency: `prefers-reduced-transparency` swaps glass fills for
  solid surfaces so contrast stays predictable, and keeps the shell opaque
- The window is transparent over the system `sidebar` material. Only the shell
  lets it show; the main panel, dialogs and the boot screen are opaque. The
  window takes the interface's light or dark appearance so the material matches
  an explicit theme (Appearance → Sidebar → Translucency sets how much shows)

---

## Brand

The identity combines the Glitter mark — The Obsidian Monolith, a precision-chamfered
dark titanium and smoky obsidian crystal slab bisected by an incandescent molten
golden plasma fissure — with frosted glass surfaces, system sans typography, and
a warm ember accent (#FF6A00 → #FFA500 → #FFE082). `docs/brand/glitter-mark.svg` is
the editable source: faceted chamfered wings flanking a hairline vertical plasma
core with a hyper-concentrated central spark node and ambient plasma caustics.
Use it at 16–36px beside “Glitter”; it reads with razor-sharp contrast on both
light and dark UI without theme switching, and scales to the 1024px icon tile.
App icons embed the mark on a frosted silver tile (light) or space-black brushed
titanium tile (dark); the running Mac Dock icon features the dark titanium monolith
tile with diamond-cut specular rim highlights.
Footer/About: **Not affiliated with Meta.** No Meta wordmark.


## Frost & Ember identity and welcome panels

Shared radii use `--r-sm` through `--r-xl` (6/8/10/12px). Status dots, spinners
and radio knobs retain circles for recognition; switches are pill tracks. The
main pane is flush with the window, title bar included, on `--surface`; one
`--border` hairline separates it from the sidebar. With "Tint
the sidebar" on, the shell takes the accent and a subtle accent-derived glow
sits under the sidebar's rows in the top-left corner; with it off the sidebar
carries no accent colour.

The sidebar has no fill, blur or edge of its own: it sits on the shell, so the
accent tint and the window's translucency reach it. The main pane is opaque and
takes neither. The sidebar is the session list, and every navigation row sits on
one grid: an 8px inset, a 15px icon column and an 8px gap, so New thread,
workspace names and thread titles start on one line, and every icon, folder and
agent mark shares one column. Appearance → Sidebar → **Row density** changes only
the vertical rhythm through `--sidebar-row-height` on
`html[data-sidebar-density]`: Standard 28px, Comfortable 34px, Compact 26px.
New thread, headings and empty rows add 2px; hover actions remain centered. Do
not change the icon grid, type scale or sidebar width with density.

From the top: **New thread** (its shortcut shown), the search field behind the
title-bar icon, and — only while an approval or a question waits in any
workspace — one warm **N threads need you** row that opens each waiting thread
in turn, as the attention shortcut does. Then a **Workspaces** label carrying
Archived threads (while there are any) and Open workspace (+).

Under it, one group per workspace, in the store's sidebar order: a folder row,
then its threads. The folder in view opens on its own and is set in ink at
weight 600; any other opens from its caret and stays open beside it. The folder
mark turns into the caret under the pointer. A closed folder flags its work on
its row — the attention dot, else a running spinner. On hover a folder row
offers New thread and a ⋯ menu: Show in Finder (Open folder elsewhere), Open in
the editor chosen in Settings, Copy path, Trust workspace… while untrusted, and
**Remove from sidebar** — never a bare remove button on the row. A folder that
lost its access grant says so under its row and offers to choose it again.
Lists never reshuffle as threads start and stop; the order is the one the
thread shortcuts walk. A list longer than ten folds after eight behind **Show N
more**, keeping the open thread and anything waiting or running in place. A
search opens every folder with a match, for that search only, and drops the
rest.

The foot sits under a hairline: offline or provider setup status gets a row
while it lasts, then one utility strip. Its labelled **profile** trigger shows
**Profile**, or **Preview** for demo data. It opens an upward
frosted menu with the identity at its head and the frequent destinations: **App
theme**, **Usage stats**, **Commands & shortcuts**, and **Settings**. This is a
shortcut menu, not an Account settings page. Usage (a bar-chart mark and today's
tokens on this Mac) and Settings remain direct icon buttons beside the profile;
Usage opens its page directly, with no popup in between. The list scrolls
vertically only — never sideways — and a thread name that does not fit rolls to
its tail on hover instead of leaving a scrollbar.

The welcome state sits on the main panel itself. A new thread's empty state is
one centred column: a short heading, the workspace name and branch in a quiet
line under it, the starter chips, then the composer. No eyebrow and no
subtitle. While the thread is empty the composer rides just above the middle of
the column, the space under it being a pseudo-element on `.thread-main` rather
than content, so the composer stays the last surface; sending the first message
eases that space away and the composer settles at the foot. Opening the
terminal beside the thread leaves this placement unchanged. It stays docked at
heights under 600px and when the Changes pane covers the transcript.

The starter chips are quiet outlined capsules with a 14px icon, wrapped and
centred on the composer's top edge with the 16px buffer under them; they rise
in one after another and fade out when the first message replaces them.
Centred on the empty stage, away from the composer, they read as decoration and
go unnoticed. Empty workspace and thread states have no decorative artwork or
glow. At short heights the welcome region scrolls while the composer stays
visible. The connecting orb appears only while a thread is actually opening or
restoring. `EmberTiles` remains in onboarding, separate from the workspace's
empty state.

Smart suggestions (opt-in, Settings → General) replace the static tiles with
predicted starters an agent drafts from project state — file names, branch and
thread titles, never file contents. Predicted chips carry a sparkle icon and a
"Predicted from workspace state by {agent}" note centred over them; a fresh
prediction re-pops the chips so the swap-in is seen. Everything falls back to
the static set when the feature is off, the agent is unreachable, or the reply
doesn't parse.

`apps/desktop/public/brand/pixel-loop.png`, `pixel-field.png`,
`glass-tiles.svg` and `glass-field.svg` are retired: they remain on disk but are
no longer referenced.
