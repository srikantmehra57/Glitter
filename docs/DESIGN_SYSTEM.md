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
2. **Stone and seam.** The design system is called **Seam**. Surfaces are
   matte stone — Obsidian in the dark, Travertine in the light — with a warm
   bevel along a slab's top edge and soft, deep elevation. One hairline of
   molten light, *the seam*, is the only signal: it marks what is chosen,
   focused or live (the open thread, the chosen row, the focused composer, the
   running turn). Nothing else glows; there are no gradient fills, no sparkle
   marks, no decorative blobs. The sidebar sits on the shell, which can show
   the window's own material. Live agent state uses `thinking-orbs`
   (`components/Orb.tsx`) on the live line and the seam travelling along the
   composer's top edge.
3. **Desktop, not web.** Overlay titlebar, dense lists, real menus and palettes. The default type is the system face; Appearance → Font can switch the interface to the bundled Inter face or another face already installed on the Mac. Fonts never load from a remote service.
4. **Density with hierarchy.** Developer sessions are long. Prefer 13px body, tight rows, collapsed tools. Hierarchy from contrast and spacing, not cards.
5. **One vocabulary.** Workspace, Thread, Agent, Provider, Model, Run, Plan, Changes, Terminal.
6. **Every control is real.** Hidden > disabled > fake.
7. **Providers first.** Glitter's built-in agent uses the model providers the
   user connects. External agent CLIs are not presented as providers.
8. **Two voices of type, no serif.** Words — what *you* write, what the agent
   *answers*, every title — are the system sans; the *work* the agent does —
   steps, paths, numbers, facts — is mono. Weight and size carry hierarchy, not
   a third face. Section names and indices are
   engraved: small mono capitals.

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
| Provider | Where models come from, as the model picker and Settings → Models & providers list them. Connect with a ChatGPT plan, an API key, or a local endpoint. |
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

**Themes.** `:root` holds the dark theme, **Obsidian** — a warm near-black
stone ladder with near-opaque slabs — and `html[data-theme="light"]` overrides it
with **Travertine** — warm paper and pale stone. New installations default to
`system` (follows the OS); existing preferences remain intact.

**Dark intensities.** The dark theme comes in three depths, set under
Appearance → Interface theme → Dark intensity and carried on `html[data-dark]`:
`subtle` (**Basalt** — the surface ladder lifted one rung), `mid` (**Obsidian**,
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
| `--glass` | Slab fill over content, with `backdrop-filter` |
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
| `--on-ink` | Text on `--ink` fills: primary buttons, Send, tooltips |
| `--shadow-sm`, `--shadow`, `--shadow-pop` | Soft, deep elevation |
| `--seam` | The signal colour (the accent). Never a fill |
| `--seam-line`, `--seam-line-v` | The seam as a horizontal or vertical hairline gradient, brightest at its centre (`--seam-core`) |
| `--seam-bloom` | The faint light a lit seam throws (a 6–8px shadow at most) |
| `--console` | The recessed surface under the terminal, a browser page, code blocks, command wells and step output |

**Accents.** `ember` (Ember) is the default: molten gold, the colour of the seam
in the mark. The accent is the seam, the check on a chosen row, focus, links and
live state — **never a button fill**. Primary buttons and Send are ink slabs
(`--ink` with `--on-ink`) in every accent; `--accent-fill` is flat and kept for
checkboxes and switch tracks. `mono` (Monochrome) makes the seam paper-white,
and seven optional palettes (`blue`, `violet`,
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

**Two voices.** Seam sets words in the sans and work in mono. There is no
serif anywhere in the interface; titles and your messages stand out by size
and weight, never by a different face.

| Voice | Face | Where |
|---|---|---|
| Words | `--font-sans` | Your messages (weight 500), titles, reply prose, rows, controls, menus — everything that is not work |
| The agent's work | `--font-mono` | Step targets, paths, commands, branch names, prices, durations, token counts, receipt facts |
| Engraved | `--font-mono`, `--text-2xs`, weight 500, `--label-tracking` (0.08em), uppercase, `--tertiary` | Section labels (Workspaces, a menu's heading, Changes, Terminal), table headers, the changed-files card head. The `.engraved` utility class carries it. The home (a new thread) carries no mono at all |

Appearance → Font changes `--font-sans`, and with it every title and your
messages; the mono voice stays.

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

Inter and Google Sans come from `@fontsource-variable/*` and are compiled into the app, so they work offline and look the same on every Mac. Each other optional stack names a face that ships with macOS and then a relative that ships more widely, so a missing face still resolves. There are no remote font requests and no serif choice for the interface face; a retired or unknown saved value falls back to System.

**Interface zoom is native window scaling, not a second type scale.** Appearance →
Display & accessibility has Zoom out, the current percentage, Zoom in and Reset.
It uses the existing 50–200% levels in `lib/zoom.ts`, drives the native webview,
and shares the View menu's saved zoom across launches. Do not add a competing
font-size preference or scale individual components to imitate it.

**The type scale.** UI text uses these tokens and nothing between them. A new
or changed rule names a token, never a literal size; the only literals left are
reading prose in replies (`.prose`, 14px body with its own heading steps).

| Token | Size | Use |
|---|---|---|
| `--text-2xs` | 10.5px | Engraved labels, tags, counts, kbd hints, mono facts in meta lines |
| `--text-xs` | 11px | Captions, timestamps, mono facts (receipts, durations) |
| `--text-sm` | 12px | Help text, meta lines, small buttons, notes, step rows |
| `--text-md` | 13px | Body, row labels, controls, nav rows — the default |
| `--text-lg` | 15px | Panel titles, the model picker's provider name, the browser's empty-state title |
| `--text-xl` | 18px | Modal headings |
| `--text-2xl` | 22px | Empty-state and Settings page headings |
| `--text-3xl` | 28px | Onboarding heading, the launch wordmark |
| `--text-prompt` | 15px | Your message in the thread (weight 500) |
| `--text-display` | 40px | The workspace title on a new thread (weight 600) |

| Role | Face | Size | Weight | Tracking |
|---|---|---|---|---|
| Workspace title (new thread) | sans | `--text-display` | 600 | -0.035em |
| Your message | sans | `--text-prompt` | 500 | -0.012em |
| Thread title (title bar) | sans | `--text-md` | 600 | -0.01em |
| Answer headings | sans | 21 / 18 / 15.5px | 600 | -0.018em |
| Settings page title | sans | `--text-2xl` | 600 | -0.025em |
| Section heading in a page | sans | `--text-md` | 600 | -0.01em |
| Body | sans | `--text-md` | 400 | -0.01em |
| Compact | sans | `--text-sm` | 400 | 0 |
| Engraved label | mono | `--text-2xs` | 500 | 0.08em, uppercase |
| Facts | mono | `--text-xs` | 400 | 0 |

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

Corners are soft and grow with the surface. Use the tokens, not literal pixel
values.

| Token | Value | Continuous | Use |
|---|---|---|---|
| `--r-sm` | 6px | 8px | Menu and option items, progress tracks, rename inputs, Settings cards and controls |
| `--r-md` | 8px | 11px | Inputs, rows (threads, steps, changed files, model rows), code wells |
| `--r-pill` | 8px | 11px | Single-line controls: buttons, chips, icon buttons, picker and menu triggers |
| `--r-lg` | 12px | 16px | Cards, suggestion cards, code blocks, popovers, dialogs, the prompt rail's index |
| `--r-xl` | 16px | 22px | The composer and the command palette |

A row inside a popover takes a smaller corner than the popover, so the two
curves stay concentric. Sections that nest inside a bordered surface use
`calc(var(--r-*) - 1px)` so their corner follows the parent's edge.

Where the engine supports `corner-shape`, every corner is an Apple-style
continuous curve (`squircle`) and the tokens take the larger "Continuous"
values, since a squircle of the same radius reads tighter. macOS WebKit does not
support it yet, so the app draws circular arcs at the base values. Circles opt
back out with `corner-shape: round`; a new circle (Send, the live point, a
thread's pip, plan marks) needs adding to that list in `styles.css`.

Micro marks — inline code, key caps, checkboxes, chart swatches — keep their own
small radii.

The main pane has no radius of its own: it runs flush to the window's edges,
and the window's 16pt corner (macOS 26 and later) rounds it.

Circles are allowed for status dots, spinners, radio knobs, Send and Stop, plan
marks, the profile avatar and avatars-as-dots; switches are pill tracks with
round knobs.

---

## Borders and elevation

Hierarchy comes from the stone ladder, a 1px border and deep, soft shadows. A
raised slab — the composer, a suggestion card, the changed-files card, an
Overview card, a popover — carries **the bevel**: one warm highlight along its
top edge (`inset 0 1px 0 var(--glass-edge)`). Use `--shadow-sm` for hairline
lift, `--shadow` for slabs on the page, and `--shadow-pop` for popovers, the
palette and dialogs. Each theme defines its own values.

Popovers and menus are near-opaque slabs (`--glass-strong` + `--glass-blur` +
`--glass-edge`) with a `--border-heavy` edge: a popover nested inside another
backdrop-filtered surface (the composer) cannot blur what's behind it, so its
fill must be opaque enough that content never stays legible through it.

Recessed content — the terminal, a browser page, code blocks, command wells,
step output — sits on `--console`, one step below the page.

Waiting cards (approvals, questions, plan review) are slabs whose top edge is a
seam in their own tone: warning for an approval, the accent for a question.
Banners are slabs with a 2px status seam down their leading edge, never washes.

---

## Iconography

Two sets, one weight. **Seam glyphs** (`components/Glyph.tsx`) are the app's
own marks for its chrome — the title bar's panel controls (Browser, Terminal,
Files, Monitor, Changes), the sidebar's toggle, Search, New thread, Open
workspace, Usage and Settings (two tuning sliders, not a gear), the project
selector's folder, the branch, and the composer's Attach (a plain plus),
Mention, Send and Stop. They are drawn on one 16-unit grid with a 1.35
hairline, round ends and open counters; Stop is the one solid. Every other
icon — step kinds, file types, menu items — is `lucide-react`, which the
stylesheet draws at the same 1.6px hairline (`svg.lucide`), 13–16px,
monochrome `currentColor`. A new chrome control takes a glyph; add one to
`Glyph.tsx` rather than mixing a lucide mark into the chrome.

Status uses a 6px dot: muted idle, accent unread, success running, danger error.

Navigation rows (the sidebar, the Settings categories) carry a bare 15px icon
in `--tertiary`; Settings' current row uses `--ink`. There are no icon wells.

**The agent mark.** The built-in agent wears the app's own mark in miniature
(`AgentMark`): an obsidian slab split by a molten seam, drawn in CSS. It is
brand, not theme, so it keeps its gold under every accent. It never carries a
letter.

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
| `--dur-4` | 560ms | The launch, the home's title page and suggestion cards dealing in, the seam drawing out |
| `--ease` | standard | Colour and opacity |
| `--ease-out` | decelerate | Anything that enters or changes size |
| `--ease-glide` | long settle | The launch, the cards, the seam's travel |
| `--ease-spring` | slight overshoot | Switch knobs, radio dots and check marks only |

- **The seam.** A seam draws out from its centre when what it marks becomes
  chosen or focused (`scaleX`/`scaleY` from about 0.2 over `--dur-3`–`--dur-4`)
  and fades when it is released. While a turn runs, a brighter bead travels the
  composer's seam left to right (`seam-travel`, 2.6s). That bead is the only
  looping light in the thread; nothing else pulses.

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

One line, 28px tall, on the sidebar grid (below): a **pip** fills the icon
column under the workspace's folder — a 5px hollow ring, filled for unread —
so the column is never empty and every title starts on the same line as the
workspace names. The open thread's pip becomes **the seam**: a 2×14px vertical
hairline of the accent on a raised tile, the one lit mark in the list. Then the title, rolling to its tail on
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

### Your message and the turn

A thread reads like a document. Each turn after the first opens a section: a
hairline across the column and 30px of air, then **your message**, set on the
column's left edge in the sans at `--text-prompt`, weight 500 — no bubble, no
label, no avatar. It is the heading of its turn and the human voice of the
thread. Code and file references inside it keep the mono face. Its time and its
hover actions (Copy, Edit, Retry) sit under it on the same edge, with tooltips
opening inward from the start.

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
mono `--text-sm` `--secondary`. Opened steps hang off **the spine**: a 1px
`--border-heavy` hairline stitched from each step's mark to the next, running
through an opened step's output well, so a group reads as one sequence. The
stretch of spine leading into the step that is running is lit by the seam.
Durations and exit codes at the row's end are mono `--text-2xs`. The mark shows the kind of work at rest; a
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

A checklist of the task's steps. Each row is a 16px mark and the step's text:
`completed` a hairline circle with a check, its text stepped back to
`--tertiary` (no strike — the check carries the state); `inProgress` four
accent points that take turns (still under reduced motion), its text `--ink`
weight 500 on a `--hover` row, using the step's `activeForm` when it has one;
`pending` an empty hairline circle in `--ink`; `cancelled` muted with a strike.

While a turn has pending or active plan steps, the checklist is **docked above
the composer** (`PlanMenu`, `.plan-dock`): an in-flow card the composer's width,
16px above it, so the transcript gives way instead of being covered. It is a
`--surface-2` slab with `--r-lg` corners and a 40px head — the list icon,
**Plan**, `N of M` and a 48px progress hairline in `--success`, then a caret.
It opens by default; the head folds it to that one line, which then names the
current step. The list shows about six rows and scrolls itself to keep the
current step in view. Escape and outside clicks leave it alone (Escape still
stops the turn). Finishing or stopping the turn restores the checklist to its
place in the transcript.

### Composer

Attached to the thread, not a floating island, and **always docked at the
foot of the column** — on a new thread too. Enter sends, Shift+Enter newline.
Stop replaces send while running. Context chips are removable.

The composer is a stone slab: `--surface-2`, a `--border-heavy` edge, the bevel
and `--shadow`, at `--r-xl`. **Its top edge is the seam.** Typing draws the seam
out from the centre (the frame's border only warms slightly; there is no glow
ring); a running turn keeps it drawn and sends a bead of light along it. The
caret is `--accent-text`. The writing area sits above a quiet toolbar with no
divider and no tinted band. Attach (a plus) and mention share a group,
separated from the run settings by a rule; context usage and Send form the
trailing group. Send is a 32px ink circle with a rising stroke; disabled, it
falls back to `--active`. Stop is the same circle wearing the seam as a ring.
Max keeps the same composer surface and the same effort control.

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
For a selected ChatGPT plan model, the status row says **Using ChatGPT plan**
and offers **Manage usage**. A usage limit uses the same row with the limit
message and **Manage usage** as the primary action.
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
provider icons on a recessed well — no names; a label floats beside the
hovered or focused icon, and the list's header names the open provider in the
sans (`--text-lg`, weight 600) over an engraved mono count. The open provider
carries the seam on the rail's edge, and the chosen model row carries it at its
leading edge; lab headings inside the list are engraved. Prices are mono. It lists connected providers in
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
whichever row is chosen. The heading is engraved (mono capitals) and shares the
label's left edge. When rows
have icons it clears the icon column and the 10px gap; when they don't, it
shares the row's 10px gutter. A row with a description is "rich": 8px vertical
padding, the icon and the check locked to the label's line, the description
(`--text-sm`, `--tertiary`) wrapping under the label in full — never cut off
or clamped — and 4px between those rows. Hover takes `--hover`. The chosen row
carries the seam at its leading edge and is the same raised tile as a model row (`--raised`, `--shadow-sm`,
`--raised-edge`) with an `--accent-text` check. A danger row uses `--warning`
on its icon and label at the same weight as the others, so it stays in the
column; it does not take a warning wash. The menu measures its height,
including its border, at its final width and sizes to its content up to
`--select-max-height`, so a short menu never scrolls or clips its last row.

Reasoning effort (`EffortPicker`) is the shared select menu: the chip names
the level beside its **notches**, and the menu lists the model's levels from
least to most, each with its notches and the model's own default tagged
Default. The notches are six rising hairlines measuring the full scale from
None to Max, so a level reads the same on every model: lit up to the level in
`--secondary`, the last lit one in the seam (`--accent-text`), unlit in
`--border-heavy`; Max lets that head glow faintly. The effort picker is
visible always across providers; when a provider or model reports effort
levels, those levels are used, and when there is no data from the provider or
model, it falls back to the default effort vocabulary and default level.
Levels are not described. One click picks a level and closes; the left and
right arrows on the closed chip step it without opening anything. No level gets
its own colour or effect beyond the notches. A pick stays drawn while it applies, and a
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
| Workspace | Extensions · Safety & permissions · Hooks & diagnostics · Threads & memory |
| App | General · Appearance · Commands & shortcuts · Usage |
| System | Diagnostics & about |

  Settings search matches both category pages and 30 setting-level **Jump to
  setting** targets (`SETTINGS_SECTIONS` in `lib/settingsNav.ts`), switching
  pages, scrolling directly to `[data-setting-section]`, and flashing a subtle
  highlight ring. The top strip shows the active `Group / Page` breadcrumb
  on the left beside the auto-save status on the right.

- **Models & providers**: one page for where models come from and which models
  the picker offers. An affected upgrade opens with the existing
  `.settings-callout` treatment: **Your model library replaces hide switches**.
  It explains that saved hide choices exclude automatic imports, while explicit
  additions and existing threads stay unchanged. **Got it** saves the
  acknowledgement without clearing those exclusions. When an earlier build
  already removed the choices, the notice says they are unavailable and asks
  the user to review the library instead of claiming to restore them. New
   installs and unused old switches need no notice. There is no overview
   strip, anchor row or provider filter bar: the page is four sections —
   **Providers**, **New thread defaults**, **Fallback models** and **Web
   search**. The **Providers** head carries **Add provider** and, past four
   models, a **Filter models** field that matches a model's name or its
   provider's (a provider with no match steps out of the list).
   **Use your ChatGPT plan** sits under the Providers head in the standard
   Settings card. **Continue with ChatGPT** opens sign-in in the system browser.
   Onboarding offers the same button beside **Add a provider key**. The card
   shows the active account, saved accounts, plan consent and sign-out controls.
   First plan authorization opens an informational **Got it** dialog. The
   connected **ChatGPT plan** provider card offers the active account’s catalog
   and model library controls. Account changes happen in the account card.
   With no
   provider connected (or while adding one) the head's actions hide and a
   gallery card shows filter tabs (**All**, **Model labs**, **Gateways &
   hosting**, **On this Mac**) and search above built-in cards grouped under
   those categories, with **Create custom endpoint** first. Each connected
   provider is a card whose head is one grid row that never wraps: its 32px
   mark; its name, a **Connected** status dot (success with ≥1 model, warning
   with none) and one truncating meta line — API format, endpoint host and the
   credential mask; then 28px icon buttons with tooltips — **Test all** (two or
   more models), **Quick add** (the inline catalog), **Edit connection** and
   **Remove** (danger on hover) — and **Add model** as the one labelled
   button. Opening **Edit connection** (and new-provider setup) reveals the
   connection form in a recessed drawer under the head: **Name** (custom
   endpoints only), **Base URL** and **API format** side by side, and **API
   key**, then one primary action (**Connect**, **Enable**, **Add endpoint**,
   or **Save** enabled only when dirty). A hosted provider's Base URL is
   read-only — the key is only ever sent to that fixed address — and its API
   format is a read-only line; custom endpoints edit both, and local servers
   edit the address with a **Reset default** action. The key field has a
   show/hide eye; once a key is saved the field shows only its mask and asks
   for a new key to replace it. Custom endpoints are minted by the keychain
   under their own id; the app shows only the user's name, and the endpoint's
   mark is its initials on the custom tile. Any number can coexist, each its
   own card and provider in the model picker; changing an endpoint's address
   clears the saved key unless a new one is entered, so a saved key is never
   sent to a new server. Under the head, the provider's models hang on its
   title column (64px in): the display name, raw id when renamed, a
   **Default** tag, a **Fallback #N** tag, modality tags, and one truncating
   spec line (context, output cap, effort range, price), with **Set as
   default** (on hover), **Edit**, **Test** (latency chip; a failure keeps the
   spec line and shows the error) and **Remove**; an empty card offers
   **Browse catalog** and **Add model**.
   **New thread defaults** follows — the default model and reasoning effort,
   chosen from the connected library, with **Refresh details** in its section
   header. A saved default that left the library stays visible in the picker,
   labelled **Saved selection · not in the current catalog**. **Fallback
   models** follows defaults — an ordered chain of up to five models via
   `SelectMenu`, filtered to connected providers and flagging any entry whose
   provider disconnected or model left the library. Fallbacks apply to API
   providers and local models. **Web search** is the last
   section: optional, its help names the active provider once one is keyed;
   Tavily, Brave Search and Exa list as rows with an **Active** / **Saved**
   badge, key mask, collapsible key form with show/hide
   eye, and **Get a key at** link. The first key saved is the one used.
   **Add model** opens the **Model Adder Studio** (`880px` split-pane when
   adding, `560px` focused form when editing): the left catalog pane shows a
   scrollable **Model suggestions** browser with search, capability filter pills
   (**All**, **Vision**, **Reasoning**, **Free**), **In library** badges,
   context/price subtitles, **Refresh**, and a **Multi-add** batch mode with
   one-click bulk saving. The right pane shows a **Live preview card** (how
   the model will appear in the thread picker, with an inline **Test reply**
   probe directly inside the dialog), a **Smart configuration** switch (on by
   default — fills what the provider reports when picking a suggestion or
   typing a known id; off sets only the id), **Provider** & **Model ID**, then
   **Context window** and **Max output tokens** side by side with quick preset
   pills (`32K`/`128K`/`200K`/`400K`/`1M` and `8K`/`16K`/`32K`/`64K`).
   **Advanced settings** holds the display name, effort levels as chips with
   one marked **Default**, image/document/video support, and optional USD/1M
   **Input price** & **Output price** inputs with **Free ($0)** and **Clear**
   helpers. Field groups keep 18px between them inside Settings, label icons
   sit inline with their words, and **Advanced settings** is a caret
   disclosure above a hairline, not a native marker. The context and output
   fields use the placeholder **Automatic**.
   When the context window is unknown, the harness uses a provisional request
   budget and says so without presenting it as the model's actual window. The
   output value is the maximum the model may use: the harness may lower it to
   leave room in the known or provisional budget and says when it does. With no
   value it uses the model listing or a bounded fallback. The cap reaches the
   wire as Anthropic's `max_tokens`, OpenAI's `max_output_tokens`, or a
   gateway's `max_tokens`. Model ids retain all vendor/path segments after the
   hosting provider's prefix. Provider and model id are fixed during edits, so
   editing metadata cannot silently create a second entry. The footer provides
   **Reset form**, the provider summary, **Cancel**, **Save & add another**
   (in add mode), and **Add model** / **Save changes**.
- **Orchestrator**: **Routing** is one card — **Use Orchestrator for new
  threads** (off by default; its help states what is true now: off, on, or on
  but missing a Lead or Builder, in warning) and **Goal** (Optimize for cost,
  Balanced or Optimize for output, the help repeating the goal's one-line
  summary). There is no pipeline strip. **Roles** follows: Lead, Builder and
  Small-task model pickers over the model library, where Small-task offers
  **Same as Builder**. Each picker carries its role's fixed capability check
  underneath: a spinner while it runs, then a quiet **Ready** or **Not
  supported** chip with the reason and an icon button to run it again. An
  inherited Small-task shows the Builder's check. An **Advanced** disclosure
  under the card holds the Router picker (**Same as Small-task**); the Router
  is checked only once it opens. A missing catalog shows one quiet card linking
  to Models & providers; an enabled but incomplete setup states that a Lead and
  Builder are required. **Data disclosure** is a callout naming each provider
  that will receive prompts and code, grouped by role order, and local
  providers. It applies to built-in agent threads only.
- **Extensions**: a bar of three tabs — **Discover**, **Installed** and
  **Sources**, each with a count — and **Add from GitHub** (primary) at its
  right; the bar sticks to the top of the page while it scrolls, and a tab
  opens at its top. Discover is the store grid (see Extension library);
  Installed lists **Plugins** (from GitHub), **From the store**, then the
  thread's skills and MCP servers; Sources lists added marketplaces and
  **Featured on GitHub**. Harness MCP keeps redacted workspace rows visible
  while startup is denied. An inline approval card lets the user approve the
  exact reviewed workspace/home configuration, keep it disabled, or revoke
  approval. Changes invalidate the old approval; secret values and raw
  argument text never enter the review.
- **Safety & permissions** (`Permissions`): approvals for new threads, a
  **Disable Terminal pane** switch, **Protected files**, built-in agent rules
  (All workspaces or per-workspace **Always allow** / **Never allow** cards,
  rejecting invalid patterns and explaining failures with retry), and **Run limits**
  (turn steps, delegated steps, approval expiry, retry budget and USD spend cap).
- **Hooks & diagnostics** (`Automation`): extracted from Permissions into its
  own Workspace page for **Post-tool hooks** (sandboxed formatters/scripts after
  matching tools) and **Post-edit diagnostics** (linter, typecheck or compiler
  feedback after edits).
- **Threads & memory** (`Threads`): thread list cutoff (`Show threads updated
  within`), **Durable memory** (`MemoryCard` — lists global and
  trusted-project memories, adds a note across
  `fact`/`preference`/`workflow`/`decision`/`pitfall` with secret rejection,
  deletes entries, or confirms clearing a scope), and **Archived threads**
  (restore or permanently delete archived threads); archived/thread deletion
  uses the existing destructive confirmation stating that saved and delegated
  conversations are permanently deleted. A failed deletion keeps the thread and
  unsent draft available for retry; Archive stays reversible.
- **Commands & shortcuts** (`Shortcuts`): custom slash commands above a
  filterable keyboard shortcut directory with remapping and reset.
- **Diagnostics & about** (`Diagnostics`): unifies runtime/sandbox health
  (`This app`, `Copy diagnostics`, `Open logs`, workspace trust controls) with
  **About & privacy** (`Glitter` version card, `What Glitter is`, `Privacy and
  your data`). Saved tab preference `"About"` migrates to `"Diagnostics"`.
- **Appearance**: Interface theme, Display & accessibility (native interface
  zoom and Reduce interface motion), Font, Accent color, Sidebar (row density,
  translucency where supported, and tint), then Thinking orb. Density and motion
  save with the other settings; zoom uses the same session-memory preference as
  the View menu. Standard density and Reduce motion off preserve the original look.
- **Usage**: the heading reads **Usage** with one sentence under it and
  **Refresh** / **Clear history** at its right. Every figure is named in plain
  words; there is no flow diagram, hour grid or effort chart. In order:
  1. **Filters**: `7 days` / `30 days` / `90 days` / `All year`, a
     **Workspace** select (when more than one workspace has usage in range) and,
     when set, a removable **Model:** chip.
  2. **Summary** card: **Tokens used** (with turns), **Estimated spend** (says
     when some models have no price), **Read from cache** (% of input tokens)
     and **Streak** (with the busiest day), over a three-part token bar —
     **Cached input** (`--series-3`), **Fresh input** (`--series-1`) and
     **Output** (`--series-2`) — whose legend says what each one is.
  3. **Tokens per day** (per week for the year): one bar per day split by
     model in the series colours, with an immediate tip and three axis dates.
  4. **By model**: a table — model and provider, turns, tokens, a share bar
     and estimated spend. Selecting a model filters the page to it.
  5. **By workspace** and **Tools used** side by side when there is anything to
     show: ranked rows with a share bar.
  6. **Recent turns**: each recent Harness turn as one row (model, workspace,
     a call strip, time, totals) that opens into its model calls — a relative
     timeline bar with the cached share, role and retry tags, tokens, stop
     reason, cost and time.

A thread menu's **View model trajectory** opens this page and scrolls to the
**Recent turns** (`usage-trajectory-title`). Only that card is filtered to the
selected thread; the app-wide totals and charts stay unchanged. A quiet banner
names the thread and offers **View all threads**, and a thread with no recorded
calls gets an honest empty message. Ordinary Settings navigation clears the
filter; it is not persisted.

**Motion.** The category highlight moves on the click; the page renders a beat
later (`useDeferredValue`) and fades up 4px over `--dur-2`, transform and
opacity only. Cards below the fold use `content-visibility: auto`. The app view
steps back through `html[data-settings]`, never an app-wide `:has()`.

**Layout.** One centred column (`.settings-column`, 720px) on every page except
Usage, which is 880px. The desktop scroller has 20px top, 48px horizontal and
96px bottom padding. The page head is the title (`--text-2xl`) and one
sentence, closed by a hairline 24px below it, so a page's sections start on
their own ground. Usage keeps the same head with Refresh and Clear history at
its right. A section is a heading (`.settings-card-heading`, `--text-lg` 600)
with one line of `--secondary` help, then a card; sections are
`--settings-gap` (40px) apart — a heading that follows a card, list or note, and
every `[data-setting-section]` after the first, take that margin. **Cards are
raised panels**: `--settings-card-bg` (`--surface-2`) with a 1px `--border`,
`--r-md` corners and the bevel, rows split by hairlines. Controls inside a card
are recessed into the page (`--settings-control-bg`, `--surface`). Reference
text that most readers skip sits behind a `.settings-disclosure` caret line
under its card ("How to write a rule", Orchestrator's **Advanced**).

- A setting is a row in a card (`.setting-row`): at least 60px tall with 14px
  vertical and 18px horizontal padding, name and help on the left, and the
  control on the right. Selects and text fields are 240px wide and 32px high;
  small buttons are 26px high. Focus uses a 2px `--accent-soft` ring around a
  `--focus` border.
- Navigation search and category rows are 32px high. Group labels are uppercase
  `--text-2xs`; the selected category uses a neutral `--active` fill and `--ink`
  text rather than an accent well or decorative shadow.
- Short repeated values (protected paths, allow and deny rules) are mono
  chips with a remove cross (`.chip-list`, `.path-chip`) above the add field,
  not one 48px row each. Allow and deny lists share one **Tool rules** card
  with the scope picker, each marked by an 8px success or danger dot.
- A sentence that qualifies a card sits 10px under it (`.settings-note`); context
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

A ruler at the left edge of the transcript: one short tick per message you
sent, the current one longer and lit by the seam. Hover or keyboard focus opens
it into a numbered index (`01`, `02`… in mono) of each message's first line in
the sans, on a popover slab; the current entry keeps its seam.
Choosing one scrolls to that message. It appears once a thread has two prompts.

### Title bar

The title bar is one strip of the shell across the top of the window
(`--titlebar-height`). The window controls, the sidebar's buttons, the thread
title and the panel's actions all sit on its centre line, in that order. It has
no fill and no edge of its own, so the accent tint and the window's translucency
reach it as they reach the sidebar. The main panel starts below it and holds
only the thread; the title bar is never drawn inside the panel. Its title lines
up with the panel's left edge and its last action with the panel's right edge.

It reads left to right: **the project selector**, a light slash, the thread's
title (`--text-md`, weight 600; Rename appears on hover),
then status — a running thread shows an engraved **Running** beside a live
point of the seam, never a filled badge — then the work location, the branch
in mono, and the pane cluster.

**Project selector.** The workspace name is a real control: a quiet trigger
with the folder glyph that opens the shared select menu downward, headed
Workspaces, listing every open workspace with its path in mono, then **Open
workspace…** under an Elsewhere heading. Choosing a workspace opens it the way
the sidebar's workspace row does.

**Pane controls.** Browser, Terminal, Files, Monitor and Changes are one
**instrument cluster**: a hairlined well holding icon-only Seam glyph buttons,
in that order. The pressed key is raised and carries a short seam under its
glyph, with their names in hover and keyboard-focus tooltips;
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
four-tab strip. The 44px header names the current view as an engraved label —
the shared side-panel header that Terminal and Browser use too — with a plain
mono file count and compact diff totals rather than a count pill. Group labels
in the list (This thread, Other uncommitted changes) are engraved. Diff is a detail state with **Back to changes**, not a peer destination.
Files and Monitor have direct icon-only title-bar buttons; Environment and Git
Graph live in the icon-only **More views** menu. Every non-Changes view also
offers Back to changes. Each view names its region. Refresh belongs to Changes,
Diff and Git Graph; Expand and Close remain available everywhere.

**Environment** (the Overview). A compact stack of bevelled stone cards with engraved heads, bordered and collapsible,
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

### Terminal

A side pane beside the transcript on `--console`, under the shared 44px
side-panel header: an engraved **Terminal**, the working folder in mono, then
Restart (after an exit) and Close. xterm reads `--console` for its background
and `--accent-text` for its cursor, so the cursor is the seam.

### Browser

A real side pane beside the transcript, opened from the title bar's Browser
button or revealed by the built-in agent's first page launch. It shares the
Inspector/Terminal space: opening one closes the others, and the composer stays
in the thread column with its 16px buffer. At ≤1000px Browser takes the pane and
the title-bar button returns to the thread; the Thread/Changes segmented toggle
is hidden while Browser is open so it cannot offer a dead Thread action.

The 44px header is the shared side-panel header: the globe, an engraved
**Browser**, the current page title, an optional working
spinner and Close. A second quiet navigation row has Back, Forward, Reload, a
rounded mono address field and Go. The page itself is a JPEG viewport inset by
8px on `--console` with a hairline and `--r-lg` corners, like a sheet laid in a
tray, fitted with `object-fit: contain`, at 5 fps only while visible. No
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
golden plasma fissure. The interface takes its language from the mark: matte
stone surfaces (the slab) and one hairline of molten light (the fissure — in the
interface, the seam), with the system sans and a molten-gold
accent. `docs/brand/glitter-mark.svg` is
the editable source: faceted chamfered wings flanking a hairline vertical plasma
core with a hyper-concentrated central spark node and ambient plasma caustics.
Use it at 16–36px beside “Glitter”; it reads with razor-sharp contrast on both
light and dark UI without theme switching, and scales to the 1024px icon tile.
App icons embed the mark on a frosted silver tile (light) or space-black brushed
titanium tile (dark); the running Mac Dock icon features the dark titanium monolith
tile with diamond-cut specular rim highlights.
Footer/About: **Not affiliated with Meta.** No Meta wordmark.


## Seam identity: the shell, the home and the launch

Shared radii use `--r-sm` through `--r-xl` (6/8/12/16px). The main pane is
flush with the window, title bar included, on `--surface`; one `--border`
hairline separates it from the sidebar. With "Tint the sidebar" on, the shell
takes a trace of the accent and one vertical seam runs down the sidebar's edge,
brightest near the top and fading out; with it off the sidebar carries no
accent colour.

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

From the top: **New thread** — the sidebar's one slab, a raised, hairlined
button with its shortcut in mono — the search field behind the
title-bar icon, and — only while an approval or a question waits in any
workspace — one warm **N threads need you** row that opens each waiting thread
in turn, as the attention shortcut does. Then an engraved **Workspaces** label carrying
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
stone menu with the identity at its head and the frequent destinations: **App
theme**, **Usage stats**, **Commands & shortcuts**, and **Settings**. This is a
shortcut menu, not an Account settings page. Usage (a bar-chart mark and today's
tokens on this Mac) and Settings remain direct icon buttons beside the profile;
Usage opens its page directly, with no popup in between. The list scrolls
vertically only — never sideways — and a thread name that does not fit rolls to
its tail on hover instead of leaving a scrollbar.

### The home (a new thread)

A new thread is the workspace's **title page**, and the composer stays docked
at the foot of the column — it never rides the middle of the stage. The page
is set entirely in the sans: no mono, no engraved kicker (the title bar already
says New thread), no indices. Reading down, all on the composer's left edge and
column:

1. **The workspace's name** as the heading, in the sans at
   `--text-display`, weight 600, tightly tracked. The heading is the place, never a slogan or a
   question; it is the region's name. While a thread opens or restores, the
   connecting orb sits above it and the heading says so.
2. One line of where it stands, 10px under the heading, in the sans
   `--text-md` `--tertiary`, separated by small dots: the branch (with the
   branch glyph, in `--secondary`) and the changed-file count or **Clean
   tree**. Only real values appear; nothing else joins this line.
3. **Four suggestion cards** on the composer's top edge, 16px above it, in one
   row of four (two by two in a thread column under 840px, one a row under
   420px). Each card is one 44px line on a bevelled slab at `--r-lg`: the
   task's icon (15px, `--tertiary`) and the task in `--text-md` weight 500,
   10px apart, inset 18px so the icon stands on the composer's text edge. The prompt it writes is the card's tooltip, not printed on the
   card. Hover lifts the card 1px and draws the seam across its top edge.
   Choosing one fills the composer and focuses it. The cards deal in one after
   another (`card-deal`, `--dur-4`, 60ms apart) and fade when the first
   message replaces them.
4. The composer. Its status strip (for example **Using ChatGPT plan · Manage
   usage**) starts on the textarea's text edge (18px in), at least 40px tall,
   with its words and link on one centre line.

The title page settles onto the cards (`justify-content: flex-end`), leaving
the space above it empty: negative space is the design, not a gap to fill.
There is no artwork, glow or greeting.

Smart suggestions (opt-in, Settings → General) replace the static cards with up
to four predicted starters an agent drafts from project state — file names,
branch and thread titles, never file contents. A predicted card without its own
icon takes a plain arrow, never a sparkle; a "Predicted from workspace state by
{agent}" note sits over the row on its left edge, and a fresh prediction deals
the cards again so the swap is seen. Everything falls back to the static set
when the feature is off, the agent is unreachable, or the reply doesn't parse.

With no workspace open, the stage shows the same title-page treatment: the
heading **Open a workspace**, one line of copy and an ink
primary button. The connecting orb appears only while a thread is actually
opening or restoring. `EmberTiles` remains in onboarding only.

### The launch

While the app restores (`.boot`, `?boot` in the dev preview), the mark
assembles itself on the window colour, centred:

1. **The seam draws** — a 2px vertical hairline of the brand's molten gold
   grows from its centre (`scaleY`, 760ms, `--ease-glide`), with a spark
   igniting at its middle.
2. **The monolith closes around it** — two chamfered obsidian halves slide in
   from 14px either side and fade up, leaving the seam glowing between them.
3. **The name tracks in** — "Glitter" in the sans at `--text-3xl`, weight 600,
   from wide letter-spacing to its own, rising 4px.
4. **The status settles** — an engraved "Restoring your workspaces" between two
   short gold hairlines, then the local-first note at the foot.

While restoring continues, a brighter bead of light travels down the seam every
2.4s. The launch uses the brand's own gold rather than the accent, as the mark
does. When the app is ready the shell fades up and the title bar follows. With
reduced motion every part rests at its final state; nothing is left hidden.

`apps/desktop/public/brand/pixel-loop.png`, `pixel-field.png`,
`glass-tiles.svg` and `glass-field.svg` are retired: they remain on disk but are
no longer referenced.
