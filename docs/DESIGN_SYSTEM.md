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
   marks, no decorative blobs. The one ambient exception is the opt-in sidebar
   wash ("Tint the sidebar"). The sidebar sits on the shell, which can show
   the window's own material. Live agent state uses `thinking-orbs`
   (`components/Orb.tsx`) on the live line and the seam travelling along the
   composer's top edge.
3. **Desktop, not web.** Overlay titlebar, dense lists, real menus and palettes. The default type is the system face; Appearance → Font can switch the interface to the bundled Inter face or another face already installed on the Mac. Fonts never load from a remote service.
4. **Density with hierarchy.** Developer sessions are long. Prefer 13px body,
   tight rows and collapsed tools. Reserve slabs for prompts, decisions and recovery.
5. **One vocabulary.** Workspace, Thread, Agent, Provider, Model, Run, Plan, Changes, Terminal.
6. **Every control is real.** Hidden > disabled > fake.
7. **Providers first.** Glitter's built-in agent uses the model providers the
   user connects. External agent CLIs are not presented as providers.
8. **One face, no serif, no mono in the interface.** Everything the interface
   sets — what *you* write, what the agent *answers*, titles, steps, paths,
   numbers, facts, labels — is the interface sans. Weight, size, colour and
   tabular figures carry hierarchy, never a second face. Section names are
   engraved: small sans capitals. Monospace exists only inside content that
   needs a character grid (code blocks, diffs, the terminal).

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
| Provider | Where models come from, as the model picker and Settings → Models list them. Connect with a ChatGPT plan, an API key, or a local endpoint. |
| Built-in agent | Glitter’s own agent (`harness` in code). In copy it is “the built-in agent”; the composer addresses it by its model (“Ask Claude Sonnet 5…”), and before one resolves by the connected provider’s name (“Ask Anthropic to…”) — never by the code name |
| Custom endpoint | A provider the user adds in Settings → Models: their own name for it, its API type (OpenAI-compatible or Anthropic), its address, and a key only when the endpoint needs one. Not “custom provider” in copy |
| Source | A plugin marketplace added from GitHub in Extensions → Sources; its plugins list in Discover. “Marketplace” only tags the kind of repository in a preview |
| Allow in thread | An approval that reaches past this one call, for the rest of the thread. Its scope names what it covers (this exact command, a command prefix, one program, a file, a folder, the workspace). Not “session”, “rule” or “whitelist” |
| Enhance | Rewriting the open draft as a detailed prompt (Enhance prompt, `/enhance`, ⌘E). Not “improve”, “magic” or “AI rewrite” |
| Hand off / Handoff | Starting a new thread from a brief of this one: the brief is the new thread's first message and all it knows. Not “sub session”, “spawn” or “child thread” |
| Suggested thread | A separate task the agent offers as a new thread, shown as a card under its answer. It never starts on its own |
| Lesson | A correction the user chose to keep: saved as a project memory from their own words, after a turn that acted on line comments, an edit and resend, or a stuck loop the Lead resolved. Not “rule” (rules are their own page) or “training” |
| Done contract / Done receipt | A workspace's checks a Build turn that changed files must pass before it counts as done, and the card that closes such a turn with each check's proof. A turn that fails them is **Not done**, not failed: the turn itself ended normally. Not “gate” in the UI, “CI” or “quality check” |
| Blind reviewer / Blind review | The optional Orchestrator role that takes the Lead's review of the Builder's work: a model from another model family that sees the request, the acceptance criteria, the diff and the commands with their output, never the Builder's own account. Its verdicts are its judgment, not a check. Not “auditor”, “judge” or “second opinion” in copy |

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
| `--wash-light`, `--wash-key`, `--wash-foot`, `--wash-grain` | The tint's light: its hue (`--glow-b` mixed 60% with the accent), the key light's peak alpha (26% dark, 20% light), the foot light's (10% / 7%) and the 3% grain that dithers it |
| `--sidebar-wash` | "Tint the sidebar": grain over a key light from above and a pool at the foot, laid over the shell under the sidebar's rows and Settings' rail. Alpha only, so translucency still shows through. The key light is sized in pixels so it is spent above the Workspaces label at any window height |
| `--wash-meta` | Tertiary lifted 60% toward secondary. The tinted sidebar and Settings rail take it as their `--tertiary`, so labels and timestamps keep AA over the wash |
| `--surface`, `--surface-2`, `--surface-3` | Solid panels, raised rows, wells, from lowest to highest — where transcript, code and diff content lives |
| `--ink` | Primary text |
| `--prose-heading` | Chat headings and bold lead-ins (crisp pure white on dark, `--ink` on light) |
| `--code-bg`, `--code-ink`, `--code-link-*` | Borderless soft-blue inline code and clickable file link highlights |
| `--table-bg`, `--table-head-bg`, `--table-row-hover` | Recessed dark (crisp light) surfaces for chat markdown tables |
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
live state — **never a button fill**. The accent reaches every surface through
the seam, never through fills: the open thread (a vertical seam mark), the
open Settings page (tonal `--nav-active` and the icon in `--accent-text`), the chosen tab of Usage and gallery
tab strips (a short seam under the tile), the home's
title rule, markdown list markers (`--accent-text`) and a scrollbar thumb under
the pointer. Primary buttons and Send are ink slabs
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
--font-code: "SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace;
```

**One interface face.** Everything the interface sets is `--font-sans`: your
messages, titles, reply prose, rows, controls, menus, and the agent's work too —
step targets, paths, commands, branch names, prices, durations, token counts,
timestamps, shortcuts and receipt facts. Numbers use
`font-variant-numeric: tabular-nums` so counts and times still line up. There
is no serif and no mono voice; size, weight and colour carry hierarchy.

| Voice | Face | Where |
|---|---|---|
| Interface | `--font-sans` | Everything: words, the agent's work, facts, chips, inline code, kbd hints |
| Engraved | `--font-sans`, `--text-2xs`, weight 500, `--label-tracking` (0.08em), uppercase, `--tertiary` | Section labels (Workspaces, a menu's heading, Changes, Terminal), table headers, the changed-files card head. The `.engraved` utility class carries it |
| Code grid | `--font-code` | Only text that must hold a character grid: fenced code blocks and their line numbers, diffs, the file viewer, the git graph, tool output wells, the approval's and question's preformatted blocks, a child's result text, and the terminal emulator |

`--font-code` is not a voice: never use it for a label, count, path, chip or
heading. The browser's own monospace for `code`, `kbd`, `samp` and `pre` is
reset to the interface face (`:where(code, kbd, samp, pre, tt)`), so a bare
element never brings mono back. Appearance → Font changes `--font-sans`, and
with it the whole interface.

`--font-sans` is the interface face. It starts as the system stack above. Appearance → Font (`uiFont`, stacks in `lib/fonts.ts`, applied by `resolveTheme` as the `--font-sans` property and `data-font` root attribute) can replace it. The declaration in `styles.css` stays the System stack, so the first paint matches the default. Code blocks, diffs and the terminal keep `--font-code`.

| Choice | Face | Weight normalization |
|---|---|---|
| System | SF Pro on this Mac (the default) | `400 / 500 / 600` |
| Inter | Inter Variable, bundled locally with weights 100–900 | `400 / 500 / 600` (`425 / 525 / 625` in dark mode) |
| Google Sans | Google Sans Variable, bundled locally with weights 400–700 | `400 / 500 / 600` (`425 / 525 / 625` in dark mode) |
| Helvetica | Helvetica Neue, then Helvetica | `400 / 500 / 700` (macOS lacks 600) |
| Avenir | Avenir Next | `400 / 500 / 600` |
| Gill Sans | Gill Sans | `400 / 600 / 700` (macOS lacks 500) |
| Futura | Futura | `500 / 500 / 700` (macOS ships Medium and Bold) |

Inter and Google Sans come from `@fontsource-variable/*` and are compiled into the app, so they work offline and look the same on every Mac. Each other optional stack names a face that ships with macOS and then a relative that ships more widely, so a missing face still resolves. There are no remote font requests and no serif choice for the interface face; a retired or unknown saved value falls back to System.

**Optical size and weight normalization.** Every UI and chat rule uses the semantic weight tokens (`--weight-regular`, `--weight-medium`, `--weight-semibold`) rather than hardcoded numeric weights, so switching faces maps cleanly onto real native weights and never collapses medium to regular or semibold to medium. `body` sets `font-optical-sizing: auto` and `font-size-adjust: 0.526` (SF Pro Text's x-height aspect ratio), with a `@supports not (font-size-adjust: 0.526)` token fallback lifting smaller x-height faces (Avenir Next, Gill Sans, Futura) so all seven choices share the same perceived size and match `--font-code`.

**Interface zoom is native window scaling, not a second type scale.** Appearance →
Display & accessibility has Zoom out, the current percentage, Zoom in and Reset.
It uses the existing 50–200% levels in `lib/zoom.ts`, drives the native webview,
and shares the View menu's saved zoom across launches. Do not add a competing
font-size preference or scale individual components to imitate it.

**The type scale.** UI text uses these tokens and nothing between them. A new
or changed rule names a token, never a literal size; the only literals left are
reading prose headings in replies (`.prose`, `--text-chat` 14px body with its own heading steps).

| Token | Size | Use |
|---|---|---|
| `--text-2xs` | 11px | Engraved labels, tags, counts, kbd hints, facts in meta lines |
| `--text-xs` | 11.5px | Captions, timestamps, table column headers, facts (receipts, durations) |
| `--text-sm` | 12.5px | Help text, meta lines, small buttons, notes, step rows, code blocks |
| `--text-md` | 13px | UI body, row labels, controls, nav rows — the default |
| `--text-chat` | 14.5px | Chat conversation text: your messages, agent replies, tables, blockquotes, composer |
| `--text-lg` | 15px | Panel titles, the model picker's provider name, the browser's empty-state title |
| `--text-xl` | 18px | Modal headings, brand mark |
| `--text-2xl` | 22px | Empty-state and Settings page headings |
| `--text-3xl` | 28px | Onboarding heading, the launch wordmark |
| `--text-display` | 40px | The workspace title on a new thread (`--weight-semibold`) |

| Role | Face | Size | Weight | Tracking |
|---|---|---|---|---|
| Workspace title (new thread) | sans | `--text-display` | `--weight-semibold` | -0.035em |
| Your message | sans | `--text-chat` | `--weight-regular` | -0.006em |
| Agent reply & chat tables | sans | `--text-chat` | `--weight-regular` | 0 |
| Inline code in chat | sans | `0.92em` | `--weight-medium` | 0 |
| Thread title (title bar) | sans | `--text-md` | `--weight-semibold` | -0.01em |
| Answer headings | sans | `22 / 19 / 16.5 / 15px` | `--weight-semibold` | -0.022em to -0.014em |
| Settings page title | sans | `--text-2xl` | `--weight-semibold` | -0.025em |
| Section heading in a page | sans | `--text-md` | `--weight-semibold` | -0.01em |
| Body | sans | `--text-md` | `--weight-regular` | -0.01em |
| Compact | sans | `--text-sm` | `--weight-regular` | 0 |
| Engraved label | sans | `--text-2xs` | `--weight-medium` | 0.08em, uppercase |
| Chat table header | sans | `--text-xs` | `--weight-semibold` | 0.06em, uppercase |
| Facts | sans, tabular figures | `--text-xs` | `--weight-regular` | 0 |

**Chat markdown formatting & dark-mode contrast.** Dark themes use a lifted Obsidian text ladder (`--ink`, `--secondary`, `--tertiary`) with `--prose-heading` stepping headings and bold lead-ins up to crisp white so long replies scan effortlessly without blurring into monochrome gray. User bubbles, agent replies, tables, blockquotes, and the composer all share `--text-chat` (`14.5px`) with `1.72` line-height in replies, and chat prose spans the full `--content-max` (`860px`) conversation column so text aligns edge-to-edge with the composer. Inline code chips and clickable workspace file links use quiet, borderless soft-blue highlights (`--code-bg`, `--code-ink`, `--code-link-*`) with rounded `6px` corners and no drop shadow so they integrate calmly into running prose. Code blocks use `--chat-fill` / `--chat-fill-band` tonal cards, while markdown tables use a deeper recessed `--table-bg` / `--table-head-bg` surface with subtle `--border` hairlines and `--r-lg` corners. Tables reset the message's `overflow-wrap: anywhere` to `overflow-wrap: normal` with `tabular-nums` and keep column headers single-line (`white-space: nowrap`, without `text-wrap: balance` overriding it) so short columns never collapse mid-word next to long prose columns; wide tables scroll horizontally inside a keyboard-focusable `.table-wrap` region. Fenced `mermaid` blocks render as static SVG diagrams (`components/MermaidBlock.tsx`) on the same `.codeblock` card — `Mermaid` label in the head band, diagram centered with horizontal scroll when wide (`.mermaid-block .mermaid-diagram`), light/dark following the app theme — with a Show source toggle in the head actions and the fenced source as the pending/failure state. No new tokens.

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
| `--r-sm` | 8px | 10px | Menu and option items, progress tracks, rename inputs, small tags |
| `--r-md` | 12px | 15px | Inputs, rows (threads, steps, changed files, model rows), code wells |
| `--r-pill` | 12px | 15px | Single-line controls: buttons, chips, icon buttons, picker and menu triggers |
| `--r-lg` | 16px | 20px | Cards, suggestion cards, code blocks, tables, popovers, dialogs, the prompt rail's index |
| `--r-xl` | 20px | 26px | The composer and the command palette |

A row inside a popover takes a smaller corner than the popover, so the two
curves stay concentric. Sections that nest inside a bordered surface use
`calc(var(--r-*) - 1px)` so their corner follows the parent's edge.

Every corner is an Apple-style continuous curve (the CSS `squircle`), and the
tokens take the larger "Continuous" values, since a squircle of the same radius
reads tighter. Chromium draws it natively with `corner-shape`. macOS WebKit, the
engine Glitter ships in, has no `corner-shape`, so `apps/desktop/squircle.mjs`
(a PostCSS pass in the Vite build) draws the same curve: after each rule that
sets a radius it adds a twin that shrinks the circular radius to 0.53 of it, a
circle that sits just inside the squircle, and a zero-specificity `clip-path:
shape()` trims the hairline slivers between the two. The shape is written once
per clip rule; a twin only opens its gate (`--sq-on: border-box`), which keeps
the startup stylesheet near 100KB instead of 1MB. The clip reaches far past
the box, so shadows, focus rings and overflowing content are untouched; only
content that crosses an element's own corner loses a sliver under 0.5px.
Engines with neither feature keep circular arcs at the base values.

Write radii as before: one `border-radius` with tokens or lengths. The pass
leaves circles (50% and up), pills (99px and up), micro marks (4px and below),
`inherit`, keyframes, scrollbar pseudo-elements and any rule that sets its own
`clip-path` as they are. An element that is a circle by size but not by value
(Send, the live point, a thread's pip, plan marks) needs adding to the
`corner-shape: round` list in `styles.css`, which opts it out of both engines.

Micro marks — inline code, key caps, checkboxes, chart swatches — keep their own
small radii.

The right side of the app — title bar and workspace together — sits inside one
rounded frame (`.workspace-frame`) inset by `--frame-gap` (8px) on top, right
and bottom (and on the left when the sidebar is collapsed), with a 1px
`--border` hairline and `--frame-radius` (`--r-lg` continuous squircle where
`corner-shape` is supported, 12px circular radius on WebKit to avoid per-frame
`shape()` rasterization while scrolling). The left navigation sits directly on
the outer shell and flows smoothly around this thin frame.

Circles are allowed for status dots, spinners, radio knobs, Send and Stop, plan
marks, the profile avatar and avatars-as-dots; switches are pill tracks with
round knobs.

---

## Borders and elevation

Hierarchy comes from the stone ladder and deep, soft shadows rather than wireframe borders. Floating menus, popovers, dialogs, the command palette and the expanded prompt rail sit on opaque tonal surfaces (`--pop-bg`, `--pop-rail`, `--pop-band`, `--pop-recessed`, `--pop-hover`, `--pop-selected`, `--pop-subtle`, `--pop-shadow`) with `border: 0` and no backdrop-filter bleed.

Inline panels, cards, diffs, conflict surfaces, git history and Extensions separate by `--chat-fill*` tones (`--chat-fill`, `--chat-fill-strong`, `--chat-fill-recessed`, `--chat-fill-band`). Structural outer splits on docked side panes (`.dock`, `.terminal-pane`, `.browser-pane`) keep their quiet 1px `--border` left edge.

Recessed content — the terminal, a browser page, code blocks, command wells,
step output — sits on `--console`, `--table-bg` or `--chat-fill-recessed`, one step below the page.

Waiting cards (approvals, questions, plan review) are slabs whose top edge is a
seam in their own tone: warning for an approval, the accent for a question.
Banners are slabs with a 2px status seam down their leading edge, never washes.

---

## Iconography

Two sets, one weight. **Seam glyphs** (`components/Glyph.tsx`) are the app's
own marks for its chrome — the title bar's panel controls (Browser, Terminal
and the side panel), the sidebar's toggle, Search, New thread, Open
workspace, Usage and Settings (a gear — the mark everyone reads as settings),
the workspace selector's default folder, the branch, and the composer's Attach (a plain
plus), Mention, Enhance (three draft lines, the last one long, with a rising
arrow), Send and Stop. Hand off is a slab with an arrow leaving its corner; it
marks the dialog, the suggested-thread card and the **From** pill. Neither uses
a sparkle: nothing in the chrome is marked as magic. They are drawn on one 16-unit grid with a 1.35
hairline, round ends and open counters; Stop is the one solid, and the sidebar
and side-panel slabs fill their leaf at 16% instead of marking it with dots.
The browser pane and the command palette use the same glyphs as the title bar
for the same actions (Browser, Terminal, side panel, sidebar, Search, New
thread, Settings), so an action keeps one face wherever it appears. Every other
icon — step kinds, file types, menu items — is `lucide-react`, monochrome
`currentColor`.

**One stroke, every size.** Lines are drawn in screen pixels
(`vector-effect: non-scaling-stroke`) for both sets, so a 12px menu icon and a
22px empty-state icon carry the same hairline: `--icon-stroke` (1.35px) at
13–18px, 1.2px at 10–12px so small counters stay open, 1.5px at 20px and up.
Only lucide's default weight is normalised; an icon given its own `strokeWidth`
on purpose (a bold check mark) keeps it. A new chrome control takes a glyph;
add one to `Glyph.tsx` rather than mixing a lucide mark into the chrome.

**Step icons say what happened.** Reading is an eye, reasoning a lightbulb,
compaction a fold, a tool group the activity pulse; a delegated agent's step
shows its role icon (below). Never use a robot or a brain for the agent's own
work.

**File-type icons.** Wherever a file is listed (the Files tree, Overview's
thread files) it shows its kind (`lib/fileKind.ts`, drawn by `FileIcon`): code,
markup, style, data, config, docs, plain text, image, video, audio, archive,
shell, lock, key, sheet or test. Each kind takes a quiet tint from the shared
identity tones (`--tone-*`), mixed 72% toward `--tertiary` so a long list never
turns into confetti; plain text and folders stay neutral, and a folder opens
while its contents show.

**Agent faces.** A delegated agent is named and drawn for its work, never
"Agent" under a robot. `lib/agentIdentity.ts` reads its task (and any role the
host named, such as "auditor"; the generic "delegate" marker is ignored) into
one of fourteen roles, each with a name, a lucide icon and a tone:

| Role | Icon | Tone | Role | Icon | Tone |
| --- | --- | --- | --- | --- | --- |
| Scout (find, trace) | Compass | teal | Writer | PenLine | ember |
| Reviewer (review, audit) | ScanEye | blue | Researcher | BookOpen | violet |
| Tester | FlaskConical | green | Planner | Map | ember |
| Debugger (fix, crash) | Bug | pink | Guard (security) | ShieldCheck | slate |
| Builder (implement, add) | Hammer | blue | Tuner (performance) | Gauge | yellow |
| Refactorer | WandSparkles | teal | Shipper (release) | Rocket | green |
| Designer | Palette | violet | Helper (nothing fits) | Sparkles | slate |

Security and testing topics win first; then the task's leading verb ("Plan the
migration" is a Planner); then the first topic that appears. Two agents of one
role in a group are numbered in launch order ("Scout 1", "Scout 2"). The task
reads as a short label with its leading verb and article dropped ("Audit the
composer for focus traps" → "Composer for focus traps"), kept whole when one
word would remain ("Run tests"), and cut at a word with an ellipsis past 48
characters.

A queued agent reads **Waiting** everywhere, never Running. The face (`AgentAvatar`) is a circle — 22px in thread cards, 20px in Overview
and stacks, 32px in the transcript dialog — filled with its tone at 22% over
`--chat-fill-strong` (18% over white in Light), the icon at 55% of the disc in
the tone mixed toward `--ink`. It is a fill, never an outline. Working, a short
arc of its tone turns around it; failed, a 7px danger point sits on its
shoulder cut out with a `--chat-fill` ring; waiting or stopped, it dims to 50%
and desaturates. A card head with several agents shows up to four overlapping
faces (`AgentStack`, −6px overlap, each ringed in the card's fill) and `+N`.
Status is always also said in words, so the face is `aria-hidden`.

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

- **Tab strips.** `.segmented`, the Usage periods, the Plugins tabs and the
  provider gallery tabs mark the chosen tab like the pressed pane key: a 14px
  seam 2px above the tile's foot, drawn out from its centre over `--dur-2`.
- **Dialogs.** A `dialog.modal` wears the seam along its top edge, inset 24px,
  as a question card does. A warning keeps its own tone in the body; the seam
  stays the accent.
- **Light theme marks.** A seam's core is mixed toward white and vanishes on
  Travertine, so in the light theme the tab seams, the dialog edge and the
  home's title rule draw in `--accent-text` instead.
- **The seam.** A seam draws out from its centre when what it marks becomes
  chosen or focused (`scaleX`/`scaleY` from about 0.2 over `--dur-3`–`--dur-4`)
  and fades when it is released. While a turn runs, a brighter bead travels the
  composer's seam left to right (`seam-travel`, 2.6s). Besides that bead, only
  a reply being written has a live mark (the waiting dots and the pen, below);
  nothing else pulses.
- **A reply being written.** Text never appears in the bursts it arrives in.
  `lib/streamText.ts` reveals it at a steady reading pace (at least 55
  characters a second), easing out of any backlog on a 420ms time constant, and
  once the stream ends it drains what is left at 320 characters a second or
  faster. It reveals whole words: a word still arriving is held back. Each new
  word comes in from the left over 520ms (`word-in`: slides 0.34em and fades
  up, `--ease-out` — compositor-only; a per-word blur filter re-rasters every
  fresh word each frame and breaks 60fps while streaming), so lines fill left to right like
  a pen moving. Inline code fades as one word; code blocks appear whole. Words
  past the fade return to plain inline text. Before the first word is ready the
  reply shows three seam points in a slow wave (`typing-dots`); while it is
  written a 7px breathing seam point (the pen) follows the last word. Partial
  markdown is drawn in its finished shape (`stableMarkdown`): an open code
  fence is closed, a bare `##`, `-` or `1.` waits for its words, a table
  appears once its rule line is in and then row by row, and an unclosed `**` or
  inline code span is closed. A reply that is already finished when it mounts
  (history, a remount while scrolling) shows whole and never animates; reduced
  motion shows text as it arrives.
- **Following the latest.** While the reader is at the bottom, the thread
  glides smoothly down to new output with refresh-rate-independent exponential
  smoothing (75ms time constant — roughly a fifth of the remaining distance per
  60Hz frame) instead of jumping; a jump larger than two views or reduced motion
  lands at once. Neither the glide's own scrolling nor layout/collapse clamping
  counts as the reader scrolling away. An upward scroll gesture (wheel, touch,
  scrollbar drag, keyboard, Find, or prompt rail) pauses following immediately
  without fighting the reader, and scrolling back to the bottom, clicking
  **Jump to latest**, or sending a new message smoothly re-engages it. The live
  status block folds its height and the gap above it as it leaves, so the reply
  that replaces it settles in place.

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

One line, 30px tall at standard density (`26px` compact, `34px` comfortable), on
the sidebar grid (below), using borderless translucent tonal fills (`--nav-fill`,
`--nav-fill-strong`, `--nav-hover`, `--nav-active`) so the sidebar tint and
macOS translucency remain unobstructed. A quiet solid **point** fills the icon
column under the workspace's folder — a 4px muted dot at rest, 5px for unread,
5px in `--accent-text` for the open thread — so the column is never empty and
every title starts on the same line as the workspace names without hollow rings
or vertical edge stripes. The open thread sits in a flat `--nav-active` pill
with medium weight on the title; a thread in split view's other pane gets the
same pill at half strength. The ⋯ menu leads with **Open beside** (Columns2)
when another thread is in view, and ⌥-click on a row does the same. Then the title, rolling to its tail on hover
when clipped, and at its end the pin, the worktree branch chip, the
change-count pill, the thread's state and the relative time. The state is one
of attention, then a running spinner (disabled if reduced motion), failed,
unread; it rides beside the time, and a running thread has no time, so its
spinner is the row's last mark. Unread is ink weight 500 on the title, never
the same as running. Hover reserves room for and swaps the time for the ⋯ menu:
Rename, Pin, Archive, Mark as unread/read and Delete stay first-class thread
actions. Open in Finder and Copy path follow the thread's worktree when it has
one. Copy task path is Harness-only because only Harness has a canonical
per-session JSONL log; Copy log path is the app log, Copy session ID is exact,
and Go to config opens Glitter's own settings document, never a
renderer-supplied path. **Export Markdown** saves the thread's recorded
messages through the native save dialog; the file identifies its omissions and
asks for review before sharing. It is hidden in preview, which has no saved
thread. Fork is not yet available for Harness threads. View model trajectory
opens Usage filtered to that thread; Report issue opens a pre-filled GitHub
draft but never submits it. The long menu scrolls inside short windows.

Uncommitted change counts render as one small borderless pill on
`--nav-fill` — `+N` in the diff-add colour, `−N` in diff-del — that gives up its
width before the row can clip (and hides entirely in a very narrow sidebar). The
sidebar's primary **New thread** button, expandable **Search threads** field,
**Attention** row, empty-workspace button, and footer utilities all use the same
borderless `--nav-*` fills with no outer outlines or footer divider lines. A
derived title drops attachment markers (`[Image #1]`, `[Screenshot]`) so it
starts at real words; a message that was only attachments is untitled.

### Your message and the turn

Chat sections separate through quiet tonal fills (`--chat-fill`,
`--chat-fill-strong`, `--chat-fill-recessed`) derived from the active theme’s
surface ladder rather than outlined wireframe boxes. A prompt sits on the
trailing edge in a borderless `--chat-fill-strong` block with `--r-lg` corners,
hugging its content up to 640px (expanding up to 680px while editing). It has
no header and no **You** label: the trailing edge and the fill say who sent it.
Beneath the block, on the trailing edge, a 24px footer holds the recorded
24-hour time and then Copy, Edit and the **More message actions** menu (Resend
and the available rewind actions), all in `--tertiary` (lifting on hover/focus
and turning `--success` briefly when copied). The footer keeps its height but
stays transparent until the message is hovered or holds focus (or its menu is
open, or a copy result shows), fading in over `--dur-2` with a 2px settle; on
touch screens it is always shown. Attached file chips and image thumbnails sit
cleanly above the body. The message uses the body size, the sans at
`--text-md`, weight 400 — no larger than the answer beside it; inline code
and file references stay in the sans on a quiet chip, and only a fenced
code block uses `--font-code`. Subsequent turns separate through open
whitespace rather than horizontal divider rules; threads spanning multiple
calendar days insert quiet borderless date pills (**Today**, **Yesterday**, or
date) between day boundaries. Inline editing uses an auto-growing recessed
textarea inside the prompt, keeps attachments in view, names the branch
provenance when resending forks a thread, shows the `⌘↵` / `Esc` shortcut hint,
and returns focus to Edit on Cancel or Escape. Copy announces its result via a
status region and briefly confirms with a green check and updated tooltip.

### Agent turn

The agent's side of a turn reads top to bottom as **what it did → what it
says**. A turn does not wear a provider mark or an agent mark. Who is running is
the composer’s model control. The thinking orb belongs to the live status line,
so a settled turn never wears a paused one.

1. **Work.** Everything the agent did before its answer: activity groups,
   step rows, and the *notes* it writes between steps. Top-level work and the
   answer share the conversation edge; only expanded children indent, by the
   16px mark column and its 8px gap. A note is narration, the update the agent
   writes between steps: prose set exactly like the answer's body (14px
   `--ink`, no header, no icon, no fold), in the place it was written, with the
   seam pen while it streams. Because a note and the answer share one body, the
   last message becoming the answer only gains its header.
   Subagents, workflows, goals, inline plans and errors are calm, borderless
   tonal sections (`--chat-fill`, `--r-lg`, bare 14px icons) that stay visible
   when routine activity folds away. Errors use a soft danger-tinted fill, an
   engraved **Error** header, and an inline Copy control. A context compaction
   is a quiet borderless **Context compacted** pill between subtle hairlines.
2. **Answer.** The message the turn settles on in 14px `--ink` prose under a
   clean **Agent** header — speaker, recorded time, an optional borderless
   status tint (**Responding** with a breathing seam dot while live; **Partial
   reply** in warning tint on stopped/failed/interrupted runs), and Copy plus
   the available Retry on the trailing edge, with no horizontal rule cutting
   across the column. If the agent calls a tool afterward, that message becomes
   a note. Inline code and fenced code blocks use borderless `--chat-fill`
   surfaces; fenced blocks carry a softly shaded header band with the language,
   line count when four or more lines, a word-wrap toggle, and Copy.
3. **Suggested threads.** When the agent spots a separate task worth its own
   thread (out of scope, found in passing, a follow-up its answer recommends),
   it can offer it with `suggest_thread`. Each offer is a borderless
   `--chat-fill` card under the answer, dealt in like the others: an engraved
   **Suggested thread** kicker with the Hand off mark, the title (`--text-md`,
   weight 600), one line on why it is separate, and the brief folded behind
   **Show brief** (a chevron that turns). The foot offers Dismiss, Edit (opens
   Hand off with the brief, to change it or pick a worktree) and an ink
   **Start thread**. Starting changes the kicker to **Started thread** with a
   success check and the actions to **Open thread**; Dismiss folds the card to
   one quiet line with **Show**. The choice is kept with the thread. Only the
   top-level agent of a desktop thread can offer threads (it is told to keep to
   three a turn), and nothing starts until the user says so.
4. **Done receipts.** A turn the workspace's Done contract checked closes with
   a receipt card after its answer and before any suggested thread, on the
   same borderless `--chat-fill` surface and dealt in the same way. The kicker
   reads **Done** with a `--success` check or **Not done** with a `--danger`
   cross. The title says **Done contract met** or how many checks failed, and
   one `--secondary` line gives the files changed with `+added −removed` in
   tabular `--tertiary` figures, plus any extra rounds. **Show details**
   (the suggestion chevron) opens a `--chat-fill-band` panel: one row per check
   with a 12px check or cross, the label (a command as inline code in the
   interface face), the result and its duration in `--tertiary`, and for a
   failed check its output tail in a bounded `--font-code` output well; then
   then, when a Blind reviewer audited the turn, an **Acceptance criteria**
   block above a `--border` rule: a `--text-xs` `--tertiary` line naming the
   reviewer's model and saying its verdicts are not a check, then one row per
   criterion with a check (met, `--success`), a cross (not met, `--danger`)
   or a circled question mark (not verified, `--tertiary`), the criterion,
   and the verdict and its evidence in `--tertiary`. These verdicts never
   change Done or Not done or the count of failed checks; then
   the changed files. A Not done receipt opens with
   its details shown, a Done receipt folded. The foot's **Copy as Markdown**
   copies the proof-of-work summary and reads **Copied** for a moment.
5. **Lesson offers.** After a turn that acted on the user's line comments, an
   edit and resend, or (Orchestrator) a stuck loop the Lead's consult
   resolved, one quiet line follows its answer and receipt. It is set like a
   dismissed suggestion: a 13px Bookmark-plus in `--accent-text`, **Keep this
   as a lesson?** in `--secondary`, a quiet **Save lesson…** button and a
   **Not now** text button. There is at most one per turn, and it never
   appears while the turn runs. **Save lesson…** opens a confirm-style dialog
   (**Save a lesson**) with Title, What to remember and Kind, drafted from the
   user's own words, never the model's. Under the fields, **Draft a rule for
   <path>** and **Draft a diagnostic for <ext> files** text buttons open those
   Settings pages with the draft filled in, adding nothing; a footnote says
   so. A saved lesson leaves a `--success` check line, **Saved as a project
   memory**.

A user message or settled answer with a real `recordedAt` shows its local
24-hour **HH:mm** in the sans with the full date and time on hover. Missing or
invalid timestamps are omitted. Action tooltips open above the controls
and align inward from the trailing edge.

**The turn is written as it happens.** While it runs, the agent's updates land
in the transcript as prose, each finished stretch of tool calls lands as one
collapsed activity row (**Ran 4 tools**), and the plan, delegated agents,
workflows, errors and compactions sit between them in order. Only the work in
progress, the steps since the last update and the streamed thought, belongs to
the single live status line (`WorkingIndicator`) beneath it. When the agent
writes its next update, that stretch lands above as a row. Nothing that has
landed moves back into the status line or folds away, so the transcript only
grows. A live turn has no answer yet: its newest message stays a note until the
turn settles, then it gains the **Agent** header. A settled turn keeps the same
layout; there is no turn-level **Activity** fold, and the receipt carries the
turn's time and tokens. Find in thread scrolls to the run that holds the match;
the floating Find bar and centered **Jump to latest** pill use soft borderless
fills with elevation.

### Agent step / tool row

One 28px line by default and deliberately quiet: one monochrome mark in a 16px
column, then the verb in `--text-sm` `--tertiary` and the path or command in
`--text-sm` `--secondary`. Opened steps hang off **the spine**: a soft 1px
`--border` hairline stitched from each step's mark to the next, running through
an opened step's output well, so a group reads as one sequence. The stretch of
spine leading into the step that is running is lit by the seam. Durations and
exit codes at the row's end are `--text-2xs`. The mark shows the kind of
work at rest; a spinner, alert, or cancelled mark replaces it only when that
state matters. Background state and a nonzero exit code stay at the row's end.
Aggregate durations still come from the steps. Expand for output or error in a
bounded, borderless `--chat-fill` well with an inline **Copy** chip (commands
frame `$ command` with Copy, output, and an exit/duration/Copy-output footer in
a tonal band; generic tools frame an **Output** / **Error output** band with
duration and Copy; edits pair the diff preview with borderless fill chips for
Open in Changes, Open file, and Rewind files to here); the group itself does not
become another scroller. Routine completed reads/searches start collapsed. A
failed step stays one line, with a danger mark, until the reader opens it; a
failure that happens while the row is on screen opens then. A thought is one
line — the verb, then the first sentence in `--text-sm` `--tertiary` — until
opened. The opened thought sits in a calm, borderless `--chat-fill` panel with a
**Reasoning** header, duration, Copy, and readable `--text-sm` `--secondary`
prose below the answer's 14px `--ink`.

### Activity summary

A run's collapsed tool group is one quiet line: a tool icon, then what ran
— **Ran 4 tools** when the group did any tool work, thoughts included in that
count rather than renamed into steps, **2 thoughts** when it was only
reasoning, **3 steps** for anything else — a danger failure count, and the
total duration and a trailing disclosure caret. The title stays neutral.
The row starts closed, including while the turn is running and when a step
failed. Opening it indents the steps by one mark column, with no rail or nested
scrolling pane. The failed step appears as its own line; its error opens from
that line. There is no composition bar or chip row: detailed counts stay in
the row's tooltip, and the steps themselves are the detail. The title comes
from `activityTitle` and the counts from `activitySummary` in `lib/agent.ts`,
never from guesswork.

### Delegated agents

Each turn shows its delegated runs in one borderless tonal section at the
first delegation. The header leads with the agents' stacked faces, then a
single agent's role name or the group count, along with counts by status.
The list starts open and the header folds it to one line. Rows follow launch
order on a 40px rhythm: the agent's face, its role name (numbered when two
share a role) then its short task label in `--secondary`, which wraps beneath
the name in a narrow thread, a plain-language status, elapsed time
when reported, and a quiet **Transcript** button when a child transcript is
available. A workflow card's rows take the same face from each agent's label.
The transcript dialog's header shows the same face at 32px with
"Role · task", and the child's own messages are labelled with its role name.
The section stays visible when routine activity folds away.

### Live status line

The live status line sits directly on the transcript canvas with no box or
thinking orb. It stays for the whole running turn, beneath the work as it
lands, so an update streaming in never swaps it out and back. Its single inline
head names what is happening now (waiting for an answer or approval, or
stopping, when it is; otherwise the current action or tool call, or
**Responding** while a message streams) in
`--text-md` glowing text (a subtle luminous sweep across the letters under
full motion; steady muted text when paused or under reduced motion), followed
by any failure count in `--danger`, elapsed and token facts in `--text-xs`
`--tertiary`, and a trailing caret. Only action changes are announced. Expanding it reveals
the live step rows since the last update and the streamed thought in a quiet
left-ruled section with a **Thinking** header and Copy chip. Earlier work is
already in the transcript above, so it is not repeated here.
A compaction is omitted there: that seam is already marked in the trace above.

While reply or reasoning text is streaming, the working facts add `~N tok/s`
after the token count, including while the final message streams above. The
renderer estimates it from the same characters-per-token heuristic and active stream time, independently
of provider or CLI usage data; gaps between chunks are capped at one second.
The live rate hides while waiting or stopping, and after two quiet seconds,
rather than presenting a stale rate.

### Plan

A checklist of the task's steps inside a borderless `--chat-fill` section with
`--r-lg` corners, a subtle `--border` hairline on `--table-bg`, and bare icons.
Each row is a 16px mark and the step's text (`--text-md`): `completed` a soft
`--success`-tinted circle with a check, its text stepped back to `--tertiary`
(no strike — the check carries the state); `inProgress` four accent points that
take turns (still under reduced motion), its text `--prose-heading` weight 500
on a quiet highlight row, using the step's `activeForm` when it has one;
`pending` an empty hairline circle; `cancelled` and `skipped` muted with a
strike. In-progress, failed, stopped and skipped steps carry their state in
text. Each mark has a text equivalent for assistive technology.

**The checklist stays inline in the chat turn** (`PlanView`, `.card.plan`) —
never floating in a pill or popover over the composer. It renders expanded by
default at the position of its first update in the turn (with a collapsible
header showing **Plan**, `N of M`, the 56px progress track, and a caret) and
updates in place as steps complete. Each turn owns its checklist; revising or
reordering steps keeps it in place, reopening a thread restores those cards,
and a history fork keeps them up to its cut. **Continue** and answering a
question carry the unfinished checklist into the new turn, replacing the
earlier unfinished copy via `withoutSupersededChecklists` while finished plans
stay in history. A turn paused on a question shows no receipt (no **Ended
early** or Continue); the question card speaks for it.

A turn that completes with plan steps still pending or in progress never reads
as Done: its receipt says **Ended early** with a `--warning`-tinted dashed-circle
mark and `· N steps left` in `--secondary`, and the thread's latest such turn
offers a quiet **Continue** before Undo and Review. Undone wins over Ended early.

### Waiting decision surfaces (Approvals, Questions, Plan review)

When a turn pauses for permission or plan sign-off, a single `role="alertdialog"`
borderless tonal card sits inline in the transcript — softly warning-tinted for
tool approvals or `--chat-fill` for plan review, with a recessed body, optional
feedback textarea with `⌘↵` submission, and decline/allow actions in the footer
(on plan review, **Race models…** sits beside **Approve and build** to open
**Worktree Arena** pre-seeded with the proposed plan).

When the agent asks one or more **Questions**, a compact OpenCode-style
`role="alertdialog"` panel (`.question-card`) docks directly **above the
composer** inside `.composer-wrap` (keeping the Plan pill and **Jump to latest**
floating cleanly above it). It opens with a quiet **Question** header (or
**Question N of M** for multi-step requests) and a collapse chevron, the prompt
and selection hint, bordered option rows with custom radio/checkbox marks and
`1`–`9` keyboard shortcut badges, an inline **Type your own answer…** row at
the end of the options, and a hairline footer with **Dismiss** on the left and
**Back** / **Next** / **Submit** on the right. Pressing `1`–`9` picks an option
(or activates the custom answer field), Enter advances/submits (or `⌘↵` inside
the custom answer field), answers are kept when stepping back, and focus moves
to the new question's first control. The question slides in 10px from the side
the reader moved toward over `--dur-2`.

### Composer

Docked at the foot of the column on active threads, and optically centred on an
idle new-thread home stage (with compact starter pills directly beneath it).
Enter sends, Shift+Enter newline. Stop replaces send while running. Context
chips are removable.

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
today, each with its share of that total. The last row always offers **Inspect**
(opening **Context X-Ray**), **Compact** stays on a live thread that can compact,
and once the window is filling (warning or full) **Hand off** sits beside it,
sharing the row, and says so in the card's advice.

**Context X-Ray** (`ContextXRayDialog.tsx`, opened from **Inspect**, `/context`,
or the Command Palette) uses the borderless `--pop-bg` / `--pop-recessed` /
`--pop-band` surface ladder to show the next request's per-category token
breakdown (system & rules, memory, skills, MCP catalog, built-in and MCP tool
schemas, volatile prompt, conversation, tool outputs, images), prompt-cache
prefix health (`Warm`, `Cold`, `Prefix shifted`, `No calls yet`, concrete shift
causes, and one-time rewrite projections), **Pinned across compaction** items
(which survive trimming and `/compact` as verbatim carried-over context, with
`Carried over` and `Truncated` badges and one-click **Unpin**), heavy tool
outputs with **Pin** / **Unpin**, non-destructive **Evict** / **Restore**
toggles, bulk **Evict recoverable** / **Restore all** actions, and **History
spans & assistant pins** (`From` / `Through` span pickers and **Compact span**
to fold an earlier conversation slice into an inline summary while preserving
newer messages verbatim and pinning individual assistant turns). The selectors
are one family of 28px borderless
controls (`.picker-trigger`, and `.select-trigger` inside `.composer-foot`)
that fill a capsule on hover; short 16px hairlines separate model, effort and
permissions, as one separates attach and mention from them. The model control
pairs the agent mark with the model name; effort is its own control beside it.
On a built-in agent thread the model control may instead read **Orchestrator**
with an Activity mark, and the effort control becomes the goal control in the
same footprint (see Goal below). Every agent has the same permissions control,
headed **This Conversation** (with an info tooltip explaining that changes apply
to the active conversation and the default lives in Settings → Permissions). The
app offers three presets matching Antigravity: **Request Review** (run commands
in sandbox; ask before sensitive operations), **Auto** (automatically decide if
commands run — safe sandboxed commands run, risky or online ones still ask) and
**Turbo** (run all commands without restrictions, unsandboxed). Whichever preset
is currently configured as the default in Settings carries a quiet **From
settings** pill beside its label. A thread already on Read only keeps that
choice until it is changed. Each description is one line, and the menu is wide
enough to show it without a break. A mode never changes its shape, only its
tone: **Turbo** takes the warning colour for as long as it is selected. When the
composer
narrows, the model name truncates first, then labels fold to their icons; the
row never wraps.

Keep a 16px clear buffer above the composer. On active threads it is the final
surface in the thread column: nothing may render below it, including warnings,
capabilities, worktree details, status lines or the terminal. (On an idle
new-thread home stage, only the compact starter pills sit beneath the centred
composer.) Status and recovery controls
belong inside the input frame; worktree details sit above its writing area.
For a selected ChatGPT plan model, the status row says **Using ChatGPT plan**
and offers **Manage usage**. A usage limit uses the same row with the limit
message and **Manage usage** as the primary action. An optional configurable
**Status line** (Settings → General → Composer) renders chosen known fields
(model, context use, branch, thread cost, run limits) and/or a single-line
sandboxed status command (run offline in the active workspace or worktree
sandbox with a 3 s timeout and 120-character first-line cap, showing an em dash
placeholder on empty or failed runs).
The terminal and Browser open beside the thread in the right-hand side-panel
space, never in the thread column. Terminal, Browser and Changes share that
space: opening one closes the others. While a setting is applied the controls are locked but keep their
look (`.settling`), so the toolbar does not blink.

**Enhance prompt** turns a short draft into a detailed, self-contained prompt
before it is sent. Its glyph sits just before Send whenever a workspace is open
(disabled while the draft is empty, so the toolbar never shifts as you type);
⌘E, `/enhance` and the palette do the same. The model rewrites the draft from
the thread so far (newest turns in full, older ones as one-liners), the
workspace's branch and changes, and the attached files and images, in the
developer's own voice: goal, context, steps and a **Done when** line, keeping
`/commands` and `@` mentions, never inventing files or facts. It runs off the
transcript and never queues behind the thread's turn. While it writes, the
draft dims and is read-only, the glyph breathes in the accent on
`--accent-soft` (click or Esc stops it), Send waits, and the status row says
**Writing a detailed prompt from your draft…** with Cancel. The result replaces
the draft only if the draft is unchanged; the row then says **Enhanced — read
it over, then send.** with **Restore original**. Nothing is sent for the user.
A failure keeps the draft as it was and offers Retry in the warning tone.
**Race models in worktrees** sits immediately before **Enhance prompt** whenever
a workspace is open (active in `--accent-soft` / `--accent-text` while a race
runs); `/race` and the Command Palette open the same **Worktree Arena** dialog.

The transcript and the composer share `--composer-inset` and an 860px
`--content-max` on `.thread-main`. The composer shows the Enter shortcut when
a draft can send and the toolbar has room. Edge chrome follows the
column — the prompt rail hugs the panel's left edge, vertically centred, and
the find bar sits just inside its right edge.

The model picker opens above the composer and stays within the window. Like the
rest of the composer popovers, it sits on an opaque, borderless tonal ladder
(`--pop-bg`, `--pop-rail`, `--pop-selected`, `--pop-subtle`, `--pop-band`) with
elevation shadow rather than wireframe borders, divider lines or translucent
glass bleed. It has exactly two levels: **providers**, then **models**. The rail
is a 54px column of provider icons on `--pop-rail` — no names; a label floats
beside the hovered or focused icon, and the list's header names the open
provider in the sans (`--text-lg`, weight 600) over an engraved count. The
open provider and the chosen model row take `--pop-selected` without vertical
edge stripes or nested icon boxes; lab headings inside the list are engraved.
Prices use tabular figures. The picker sizes its height to the tallest provider so short
libraries stay compact with no empty void while switching providers never jumps.
It lists connected providers in a fixed order, with no Agents section. A dot
marks the provider the thread's model comes from. The list shows that provider's
models; catalogs that mix labs group them under lab headings inside the list,
never as a third level. Search spans every provider, with provider headings. The
library in Settings → Models decides which models are offered; the
old hide switches are retired. Removing a library entry leaves existing threads
unchanged. The foot sits on a quiet `--pop-band` strip and links to managing the
library. One click on a row picks it and closes. A built-in agent thread gets
one self-contained **Orchestrator** switch card pinned below the provider's
model list (tinted `--pop-subtle`, shifting to `--accent-soft` when active) so
thread-level routing reads distinctly from the open provider's models: off, it
describes routing across the role models in Settings, or says a Lead and Builder
are needed first and leads to Settings; on, it names the goal. It is hidden
while a search is active, and a switch closes the picker. Turning it on or off
reaches the live session at once, and turning it off restores the manual model
and effort from before. Picking a model row, including the selected one, leaves
Orchestrator for that thread or draft without changing the new-thread default in
Settings.

Model prices show the known input and output rates per million tokens. When a
catalog supplies only one rate, the other is shown as `—`; an unknown rate is
never called free. The model library uses the same convention. A cost estimate
that excludes unpriced tokens is visibly labelled partial.

**Select menus** (`SelectMenu`: permissions, mode, effort, every select in
Settings) share one anatomy. The popover uses the opaque borderless `--pop-bg`
surface with a 6px inset and elevation shadow. A row is a grid: a 20px icon
column when the row has an icon, the label (`--text-md`, weight 500, 20px line),
and a 16px check column kept on every row — so both edges line up whichever row
is chosen. The heading is engraved (sans capitals) and sits flush with the row's
10px gutter; grouped headings separate with vertical spacing rather than
horizontal rules. A row with a description is "rich": 8px vertical padding, the
icon and the check locked to the label's line, the description (`--text-sm`,
`--tertiary`) wrapping under the label in full — never cut off or clamped — and
2px between those rows. Hover takes `--pop-hover`. The chosen row takes a flat
`--pop-selected` fill with an `--accent-text` check and no vertical edge stripe.
A danger row uses `--warning` on its icon and label at the same weight as the
others, so it stays in the column; it does not take a warning wash. The menu
measures its height at its final width and sizes to its content up to
`--select-max-height`, so a short menu never scrolls or clips its last row.

Reasoning effort (`EffortPicker`) is the shared select menu: the chip names
the level beside its **notches**, and the menu lists the model's levels from
least to most, each with its notches and the model's own default tagged
Default. The notches are six rising rounded bars measuring the full scale from
None to Max, so a level reads the same on every model: filled up to the level
as a progressive meter (muted ink body, `--accent-text` tip on unselected rows;
all lit bars unified in `--accent-text` on the selected row; faint recessed
unlit bars). The effort picker is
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

A completed turn closes with one quiet borderless line under the reply, starting
on the content column: an 18px `--success`-tinted check badge leading **Done**,
then the turn's facts in `--text-xs` `--tertiary`, dot-separated —
duration, estimated token speed, tokens, estimated cost, and the model last with
a 12px mark — and Undo and Review as quiet buttons at the end. A routed turn
replaces the cost estimate with its route: the decided shape, a `floor` mark
when a floor raised the per-message choice and a `fallback` mark when routing
itself fell back (the reason on hover), the calls and models it used, and the
model that executed it as the last fact. A staged Orchestrator turn adds one
quiet route-facts line under the head: `--text-xs` `--tertiary`, dot-separated,
with a Scout when one ran, the Lead plan and Builder, consults spent, any
takeover and the reviewer — **Blind review · model · passed** (or changes
required, unreadable, unavailable) when the Blind reviewer took it, with its
count after two. Single-role routes add no line. The plan, context
pack, build report, review notes and automatic guidance appear as ordinary
collapsed trajectory steps titled **Lead plan**, **Context pack**, **Build
report**, **Lead review** (**Blind review** when the Blind reviewer wrote it)
and **Lead guidance**. A completed answer keeps this
line even when the host supplies no usage or edit summary, so Review always
opens the Changes pane. Undo appears only when a saved file state lets it run;
the strip never explains why it is absent. Only an Undo or Reapply that failed
adds a line. An undone turn reads **Undone** in place of Done, and its button
offers Reapply. A turn whose Done receipt says Not done reads **Not done** in
place of Done, with the **Ended early** dashed circle and a title naming the
receipt; it is still a completed turn, so it never gets the failed recovery
block. Usage stays attached to the matching latest turn. Reported usage
reads as input and output (`12K in · 3.1K out`); a reply-only estimate keeps its
`~` and says tokens. The final token speed uses the live local estimate, with
its explanation on hover. Cost estimates keep `≈`. A host that reports no per-turn
usage still reported its step times: the summed time, marked `~`, fills the
metrics row rather than leaving it empty. Failed, stopped and interrupted turns
use a borderless, softly status-tinted recovery block (`--danger` tint on
failure, `--warning` tint on stopped or interrupted): icon badge, title, turn
metrics and explanation above a subtly shaded action band keeping **Leave
stopped** and Undo on the left and **Retry** / **Continue** on the right.

Changed files sit on the content column as one borderless `--chat-fill` review
block: **Changed 3 files**, then up to three file rows — basename in the sans
`--ink`, directory in `--text-xs` `--tertiary`, an arrow that nudges right on
hover — each opening its diff. **Show 2 more files** reveals the rest; **Show
fewer files** folds them back. The card reports paths and a count, never
invented line statistics.

### Settings

Settings is a full-window place, not a floating dialog, built like the
settings of a phone: a short list of places, each a short list of rows, and
anything detailed one level down. Nothing on a page needs explaining before it
can be used; every row says what it is, what it is set to, and, when that is
not obvious, one sentence on what it does.

**Shell.** A 232px rail (`--settings-nav-width`, independent of the chat
sidebar's width) in opaque `--bg` beside the page in opaque `--surface`. The
two meet on tone alone: no hairline, glass or glow. With "Tint with accent
color" on, the rail takes `--sidebar-wash`; the page never does. Opening
focuses the page itself, so no control greets it with a ring, and the app view
steps back through `html[data-settings]` while Settings is open. The step back
fades only the opacity of the shell's own columns (skip link, rail, sidebar,
workspace frame). The modal dialog already makes them inert, and animating an
inherited property such as `visibility` would restyle the whole app twice per
open.

- **Rail.** The title-bar strip (window controls, drags the window), then a
  30px search field in `--nav-fill` (**Search settings**; ⌘F focuses it while
  Settings is open), then the eight pages as 32px rows: a 22px icon column and
  the name. Pages sit in three unlabelled clusters split by space. The open
  page uses `--nav-active`.
- **Places.** The open page unfolds its places under its name (the row says
  `aria-expanded`), so what a page holds can be read without opening anything:
  26px text-only rows in `--text-sm` `--tertiary`, aligned with the page name,
  each either a group on the page (scrolls to it, smoothly unless motion is
  reduced) or a sub-page (opens it; a 12px chevron shows on hover). The lit
  place is in `--ink` weight 500 with no fill of its own: on the page, the
  group in view, tracked as the page scrolls (a place chosen in the rail stays
  lit while the page glides to it); on a sub-page, the place it belongs to
  (a provider's page and Add a provider light **Providers**). Only one page is
  unfolded; changing page folds one and unfolds the other with the shared
  `Collapse` reveal. Pages short enough to take in at once (Extensions, Usage,
  About) list none. Below 720px, where the rail is a row of pages, places stay
  on the page.
- **Top bar** of the page, `--titlebar-height` tall and draggable, is a
  three-column grid. On a page, the current title sits in the centre and fades
  in once the page scrolls past its own heading, with a 14px fade under the
  bar. On a sub-page the leading side is the way back up instead: a **back
  button** (the shared 28px `icon-btn`, a 16px left chevron in `--secondary`
  with `--r-md` corners, named **Back to …** after the level above, tooltip
  **Back ⌘[**), then a **breadcrumb**: every level above is a quiet button in
  `--secondary` (**Go to …**, jumping straight there), split by 12px
  chevrons, and the current page ends it in `--ink` weight 600. ⌘[ (Ctrl+[
  elsewhere) and a mouse's back button do what the back button does, except
  in a text field, where ⌘[ stays with the text; it is reserved, so it cannot
  be rebound. Going back, by any of these, returns the shallower page to the
  scroll it was left at and puts focus on the row that opened the page just
  left (its `data-setting`; provider and connect rows carry
  `provider:<id>` and `connect:<id>`), so the way down is where the user's
  eyes and keys already are; a pointer trip shows no focus ring. **Done** is
  trailing, a quiet capsule in `--nav-fill` (Esc does the same, from any
  level).
- **Reading column**: centred, 660px wide (820px for Usage and Extensions),
  with `4px 40px 96px` padding and a stable scrollbar gutter.

**Information architecture.** `lib/settingsNav.ts` names every page,
sub-page, rail place (`SETTINGS_OUTLINE`) and searchable setting
(`SETTINGS_INDEX`) once; the rail, search, the breadcrumb, the command palette
and the sidebar menu all read it. Permissions and Agent are separate pages so
that what the agent may do and how a run behaves each have a name to look for.

| Cluster | Page | Holds | One level down |
|---|---|---|---|
| 1 | General | Open files in, Notifications, Terminal; Show threads from; Starter suggestions and their model | Archived threads · Slash commands · Keyboard shortcuts |
| 1 | Appearance | Theme, Accent color, Dark style, Font; Interface zoom, Reduce motion; sidebar Density, Translucency, Tint; Thinking animation | — |
| 2 | Models | Providers; Default model and Reasoning effort for new threads | A provider's page · Add a provider · Connect · Fallback models · Orchestrator · Web search |
| 2 | Permissions | Approvals for new threads; Trust this workspace | Protected files · Allow & deny rules |
| 2 | Agent | Lean Loop; Spend cap per thread | Lean Loop · Run limits · Memory · Hooks · Diagnostics · Done contract |
| 2 | Extensions | Discover, Installed, Sources | (the extension's own detail) |
| 3 | Usage | Tokens and estimated spend on this Mac | — |
| 3 | About | Version, updates, status, help and privacy | — |

A page from an earlier build that a saved preference still names opens the
page that now holds its settings (`Models & providers`, `Providers`,
`Orchestrator` → Models; `Automation` → Agent; `Threads`,
`Shortcuts` → General; `Theme` → Appearance; `Diagnostics` → About).
Sub-pages live in `settingsStack` in the store; `setSettingsOpen(true, tab,
stack)` opens Settings anywhere in that tree (the composer opens
Orchestrator, the sidebar opens Archived threads and Keyboard shortcuts).

**Page anatomy.** A page opens with its head: a 24px icon in a 40px column, the
page name in `--text-2xl` weight 600, and one sentence in `--secondary`. A
sub-page head drops the page icon. A provider's page uses the provider's mark
on a 52px card and shows its connection status, API type, endpoint and key
mask. Below the head, a page is a stack of groups `--settings-gap` (28px) apart:

- A **group** is an engraved heading — `--text-2xs`, weight 500,
  `--label-tracking`, uppercase, `--tertiary`, aligned with the row text
  gutter — with optional actions at its trailing edge (text buttons or 28px
  icon buttons), then a card, then an optional footer sentence in
  `--text-sm` `--tertiary`. A group may have no visible heading; it is then
  named for assistive technology only.
- A **card** is `--chat-fill` with `--r-lg` and no border or shadow. It does
  not clip, so menus and tooltips can leave it; its first and last rows take
  its corners. Rows in a card are a dense list of names and values, so they are
  split by a 1px hairline (`--settings-sep`, 7% ink), inset to where the row's
  text starts. This is the one hairline Settings draws (see DESIGN.md's
  dense-list exception). A hovered row hides the lines above and below it.
- A **row** is at least 52px tall with `10px 16px` padding: an optional 28px
  icon column, the label in `--text-md` with an optional help sentence under it
  in `--text-sm`, and its control or value at the trailing edge (controls take
  at most 62% of the row). Row kinds, all in `SettingsSection.tsx`:
  - `Row`: a label and a control (select, field, stepper, button).
  - `SwitchRow`: the whole row toggles the shared switch.
  - `NavRow`: a value in `--tertiary` and a chevron; opens a sub-page. Its
    value may instead be `.row-attention` (warning text with a triangle, e.g.
    **Needs attention**, **Add a model**) or `.row-pill` (e.g. **Sign in**).
    An accent `NavRow` is an action (**Add a provider**); a danger one is a
    centred red action (**Remove Anthropic**) that always confirms.
  - Choice rows: a radio list where the chosen row shows a filled check.
- **Icons** sit directly on the surface. Rows use 16px marks and page heads
  use 24px marks in `--secondary`. Rail and search icons repeat the page
  symbols at 15px in `--tertiary`, with `--ink` on the active item. Status uses
  words or a badge.

**Controls.** Selects (`SelectMenu`) are 232px wide in a recessed
`--chat-fill-recessed` well and portal outside the scroller on the `--pop-*`
ladder. A segmented control (`Segmented`) is a recessed track with a raised
`--chat-fill-strong` thumb that slides to the chosen segment. Numbers use
`LimitInput`: a short field with an optional prefix and unit, described as
"unit, min to max", that clamps and commits on blur or Enter. The translucency
slider shows its value beside the track, repaints while dragging and saves
when the gesture ends. Switches are the app's shared 36×22 switch. Theme
choices are three small window previews; accent choices are swatches; the
thinking animation is a gallery of live orbs, five across.

**Search.** Search reaches every setting, not just pages: each row on a page
or a sub-page (Run limits' four fields, the Orchestrator's roles, each web
search key, each rebindable shortcut, the new-command, new-memory and new-hook
forms) has an entry, and each page has one of its own. Typing replaces the
page list with up to 12 matches (a listbox): each shows its page icon, its
name with the matching words in `--ink` weight 500 (the rest in
`--secondary`; no fill), and where it lives (**Agent › Run limits**), or, for
a page, its one-line description. Names that start with the query come first,
then names that contain it, then names holding every word; a page found only
by its words follows the settings found that way. ↑/↓ move, Enter opens,
Escape clears. A result opens its page and sub-page, then lands on the setting
itself: it scrolls to the row (or the form's card), opens a disclosure folded
over it (the Orchestrator's Advanced), lights it once in `--accent-soft` over
1.6s and puts focus on its control. A row that only shows while another
setting is on lands on that setting instead. No match shows the query and
four examples to try.

**Motion.** The rail highlight moves at once; the page renders a beat later
through `useDeferredValue`, so a heavy page never holds up the click. A
different page rises 6px and fades in; a deeper page slides in from the
trailing side and a shallower one from the leading side (28px), all over
`--dur-3` with `--ease-out`. Reduced motion removes them.

**Saving.** Every setting is a preference and saves as it changes; there is
no Save, Cancel or hint about saving. A failed save shows a toast in
`--pop-bg` at the foot of the window and leaves the page in place. Copying
diagnostics, saving a connection and similar confirmations use the same toast.

**Pages.**

- **General**: **Workspace** — Open files in, Notifications, Terminal (turning
  it off hides the pane; the agent's commands follow the Permissions page either
  way). **Threads** — Show threads from, and Archived threads ›, where each
  archived thread can be restored or deleted, and all of them deleted at once
  after a confirmation that says saved and delegated conversations go too.
  **Composer** — Starter suggestions (and, when on, the model that writes
  them), Slash commands › (your commands, each removable, and a form for a new
  one) and Keyboard shortcuts › (a filterable list grouped by area; a
  shortcut's keys are a button that records new ones, a changed one offers
  **Reset**, and **Reset all** undoes every change).
- **Appearance**: **Color and type** (theme previews, accent, Dark style,
  Font), **Display** (Interface zoom stepper and Reduce motion), **Sidebar**
  (Density, Translucency where the window supports it, Tint with accent color)
  and **Thinking animation**. Zoom shares the View menu's session preference.
- **Models**: one callout for an upgrade from hide switches (**Your model
  library replaces hide switches**, **Got it**), then **Providers**: ChatGPT
  first (**Sign in** until it is), each connected provider with its model
  count, and **Add a provider** (or **Connect your first provider**). The
  footer says keys stay in the Keychain. **New threads** holds the default
  model and reasoning effort, with **Refresh** in the heading; a saved default
  that left the library says so and offers **Use the agent’s default**.
  **More model settings** opens Fallback models (its count or Off),
  Orchestrator (On, Off or Needs roles) and Web search.
  - *A provider's page*: for ChatGPT, **Accounts** (the active account, saved
    accounts, Another account, plan consent and sign-out). Then **Models**,
    with **Test all**, **Browse catalog** and **Add model** in its heading:
    each model is a row with its name, tags (**Default**, **Fallback N**,
    image, document, video), one spec line (context, output, effort, price),
    a test result chip, and on hover **Set as default**, **Test**, **Edit** and
    **Remove**. **Browse catalog** opens the provider's catalog under the card
    with a search and **Add** per entry. **Connection** holds the connection
    form (below), and a danger row removes the provider.
  - *Add a provider*: search and a segmented filter (**All**, **Labs**,
    **Gateways**, **Local**), **Custom endpoint** first, then providers by
    category. Meta Model API appears under **Labs**. Choosing a provider
    opens *Connect*, its connection form. Connecting lands on the provider's page.
  - *Connection form*: **Name** (custom endpoints only), **Base URL** and
    **API format**, and **API key** with a show/hide eye; one primary action.
    A hosted provider's address and format are read-only, so a key is only ever
    sent to that fixed address; a local server's address can be edited and
    reset. A saved key shows only its mask and asks for a new key to replace
    it. Custom endpoints are minted by the Keychain under their own id; any
    number can coexist. Changing an endpoint's address clears its saved key
    unless a new one is entered.
  - *Fallback models*: an ordered list of up to five models, each with its
    rank, a warning when its provider or model is gone, and move and remove
    buttons; **Add a model** picks from connected providers.
  - *Orchestrator*: **Use Orchestrator for new threads** and **Goal** (cost,
    balanced or output), **Roles** (Lead, Builder, Small-task, each with its
    capability check: a spinner, then **Ready** or **Not supported** and a
    retry), the Router under **Advanced**, **Blind review** (one **Blind
    reviewer** picker, **Off** by default, with the same check; models from
    the Builder's family, or of a family Glitter cannot identify, are listed
    but disabled with that reason as their description, and a saved reviewer
    that no longer qualifies replaces the row's help with the reason as a
    warning and keeps new threads from starting until it is changed or
    turned off), and **Where your code goes**, naming
    each provider that will receive prompts and code. With no providers it
    links back to Models.
  - *Web search*: Tavily, Brave Search and Exa as rows with an **Active** or
    **Saved** badge, the key mask and **Add key** / **Replace key** /
    **Remove**; the key form opens under its row. The first key saved is used.
  - **Add model** opens the **Model Adder Studio**:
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
- **Permissions**: **Permission preset** — the default for new conversations as
  a choice list (**Request Review**, **Auto**, and **Turbo**), each mode with
  its icon, name, a **Recommended** or **Strict** badge where it applies, and
  one sentence; the active global default is marked **From settings** in the
  composer menu. **Safety** — Trust this workspace (when one is open; turning it off
  confirms), Protected files › (removable chips and an add field) and Allow &
  deny rules › (a scope picker for all workspaces or one, **Always allow** and
  **Never allow** chip lists that refuse invalid patterns, and **How to write a
  rule**).
- **Agent**: **Working style** — the Lean Loop switch inline (on by default:
  the eight instructions every provider and model gets in its cached prompt),
  and Instructions and effect › (the switch again; **What every model is
  told**, a numbered list that dims to tertiary while it is off; **Effect on
  your turns**, a table of the median turn with it on and off — model steps,
  tool calls, output and input tokens, time, with the change in ink and the
  turns measured beneath — measured from the user's own recent built-in agent
  turns. Until each side has five turns it shows how many it has and four
  bolded lines on what to expect instead of numbers. The footer always says it
  is a guide, not a controlled test.) **Limits** — Spend cap per thread inline, and Run limits › (steps
  per turn and per delegated run, approval expiry, the retry budget).
  **Memory and automation** — Memory › (saved memories by scope, a form to add
  one, and clearing a scope after a confirmation; once the open workspace has
  a lesson, a `settings-hint` line above it compares repeat stuck signals in
  the 14 days before the first lesson with those since, saying it is a trend,
  not a controlled test), Hooks ›, Diagnostics › and
  Done contract › (for the open workspace: an on switch, **Protected files stay
  untouched**, **No new browser errors**, an optional **Most files changed**
  limit with a `files` unit,
  then the checks and a form to add one, laid out like Diagnostics; with no
  workspace open it says so and offers nothing to set).
  A sub-page whose settings failed to load or apply shows **Needs attention**
  on its row, on either page.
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
- **Usage** starts with recorded turns and a date range, defaulting to
  **30 days**. The page head carries **Refresh** and **Clear history**.
  **Activity** shows the count, active days and a single-series trend.
  **Turns** and **Tokens** switch both activity and the usage breakdown.
  The 7- and 30-day views use daily buckets. The 90-day and 1-year views use
  weekly buckets. The chart starts on the peak bucket, with the date and
  count visible below it. A pointer, touch or arrow keys can inspect each
  bucket. Estimated token counts carry an approximation mark.
- **Estimated spend** shows each currency separately and labels partial
  pricing. For a single currency with several priced models, the card
  names the model with the largest priced share. Recorded calls attribute
  their own cost to the model that ran them. Older totals use the model
  recorded on the turn. ChatGPT plan limits link to the provider's usage
  page.
- **Usage breakdown** ranks the top five **Models** or **Workspaces** by
  the active metric, with an option to see all. A row narrows the
  activity and spend while leaving peers available in that breakdown.
  The workspace picker and removable model chip show the current scope.
  Usage groups by folder path. Show the saved workspace name in the breakdown
  and recent turns, and its icon in the picker. For a workspace that's no
  longer in the sidebar, fall back to the folder name and mark.
  Workspace shares use all recorded usage in scope as their denominator.
  When workspace attribution is incomplete, the breakdown shows how much
  usage can be assigned to a workspace.
- **Recent turns** starts collapsed and opens into recorded model calls,
  with timing, tokens, cost, stop reason, and role and retry labels where
  available. A thread menu's **View model trajectory** opens the disclosure
  and scrolls to **Recent turns**. The thread scope applies to call details.
  The overview keeps its date, workspace and model filters. **View all
  threads** returns to the page's scope.
- Usage follows the settings tonal surfaces. **Activity** and **Estimated
  spend** share a row when space allows. The chart and rank tracks use
  `--series-1`, with counts and dates visible alongside the marks.
  Filters, selected rows and chart readings use the existing chat fill
  tokens.

- **About**: a centred card with the Glitter mark, the version and one
  sentence on what Glitter is; **Updates** (the channel as a `Segmented` of
  **Stable** and **Beta**, **Check now**, and the status line — *Not checked
  yet*, *You are up to date* or the offered version; **Install now** appears
  only once a release is offered, the status line follows it with *Downloading
  42%…* and the size, and **Restart Glitter** only after it is installed; the
  footer says nothing installs or restarts without a press, and release notes,
  when the feed has them, sit in their own row); **Status** (the agent, and the
  command sandbox with its platform); **Help** (**Copy diagnostics**, which
  copies redacted diagnostics and says so, and **Open logs**); **Privacy**
  (where prompts and code go, and that keys, threads, usage and logs stay on
  this Mac).

New-thread defaults read the model library when Models opens and never reuse
or replace a conversation's model list. They show loading and errors, name a
saved selection that is not in the library, and keep the preference until the
user chooses another model or the agent's default.

**Narrow windows.** Up to 960px the rail is 204px, the column padding 28px
and selects 200px. Up to 720px the rail becomes one horizontally scrolling row
of pages above the page, search results become a vertical list capped at a
third of the window, rows with a control wrap it under the label, and the
column padding is 16px. At 480px and below, selects take the full row and the
theme previews stack.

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
a fixed footer. Without a request it opens on a repository field with
**Fetch** and a **Try one** list of featured repositories; a link that is not
on github.com is explained under the field before anything is fetched. While
fetching, a skeleton of the preview sweeps and a status line names the
repository. A plugin preview leads with a 56px thumbnail, the name, version and
Installed tags, the author, the `owner/repo` link and the short commit, the
description and format tags; then one line counting what it holds and a group
each for **Skills**, **Commands** (installed as skills called with `/name`),
**MCP servers** (each command line in the sans, and the variables it expects in
`--warning`) and **Agents** (`UsersRound` icon; subagent profiles, each name
alone in the code face), every row a checkbox, with Select all/none past one
row. What the built-in agent will not run (hooks, language servers), name clashes and
other notes sit in one `--fog` note list. The footer says where files go, then
Cancel and **Install** (**Install N** for a partial choice, **Update** when it
is installed). A marketplace preview lists its first twelve plugins and offers
**Add source**. After installing, the body becomes a centred confirmation with
a success mark and **Done**.

**Installed → Plugins** rows show the thumbnail, the name with version,
**Update** and **Off** tags, the description (two lines), and a facts line
(`owner/repo` · what is installed · Updated …), with **Update** and the switch
at the right; turning a plugin off dims the row. The row opens to its long
description, its skills and commands as chips (not-installed ones dimmed),
its servers, notes, an Author/Source/Commit/License/Folder list, and **View on
GitHub**, **Fetch latest** and **Remove** (`danger-text`). **Sources** rows use
the same facts line (plugins · Refreshed …) with Browse and refresh and remove
icon buttons. Installed skill and MCP server rows carry the same switch:
turning one off leaves it installed, shows an **Off** tag, dims the thumbnail
and copy to 55%, and hides its **Use** button (skills) or sign-in actions
(servers) until it is switched back on.

Cards, forms, featured listings and empty wells use borderless `--chat-fill*` tones (`--chat-fill`, `--chat-fill-strong` hover/active tab/chips, `--chat-fill-recessed` command/empty wells) without section dividers; **Add from GitHub** uses the opaque `--pop-bg` / `--pop-recessed` / `--pop-band` / `--pop-subtle` dialog grammar.

### Prompt rail

A ruler at the left edge of the transcript: one short tick per message you
sent, the current one longer and lit by the seam. Hover or keyboard focus opens
it into a numbered index (`01`, `02`… in the sans) of each message's first line in
the sans, on an opaque `--pop-bg` slab with `--pop-shadow` (no backdrop blur), `--pop-hover` hover rows and `--pop-selected` on the current entry.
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
then a quiet pill naming where the thread came from (**Fork of** a thread, or
**From** the thread it was handed off from — that one is a link back, with the
Hand off mark, and reads as plain text once its source is gone), then status —
a running thread shows an engraved **Running** beside a live
point of the seam, never a filled badge — then the work location, the branch
in the sans, Find in thread and the pane cluster. In compact windows the workspace
and branch controls show their glyphs to give the thread title room.

**Workspace selector.** The workspace name and its chosen icon open the shared
select menu downward, headed Workspaces. It lists each open workspace with its
icon, display name and path in the sans, then **Open
workspace…** under an Elsewhere heading. Choosing a workspace opens it the way
the sidebar's workspace row does.

**Pane controls.** Three panes share the space beside the thread, so the title
bar has three icon-only Seam glyph buttons in one borderless tonal well:
**Browser**, **Terminal** and the **side panel** (the panel glyph, labelled
Changes). The open pane's button is a flat, brighter tile (`--ink` at 10%) with
no raised bevel or seam. Names are in hover and keyboard-focus tooltips;
Terminal and the side panel include their shortcuts. The side-panel button
opens on Changes and closes the panel from any of its tabs; it stays pressed
while any tab is open. Files and Overview have no title-bar buttons of their
own: they are tabs inside the panel.

**Branch chip.** The branch in the sans on a quiet tonal fill (`--ink` at 4%, no
border), with a warning dot when the tree is dirty. It opens the **Branches**
popover: one recessed **Find or create a branch** field (focus lifts its fill,
never a ring), then the list. Typing filters the list; a name that matches no
branch offers **Create _name_** as the first row with ↵. Enter switches to an
exact match and otherwise creates the branch. The current branch is the
selected row with an accent check. Escape closes and returns focus to the chip.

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

It is a real pane beside the transcript, not an overlay: a left-edge separator resizes it with pointer or arrow keys (24px, Shift 96px, Home/End to the bounds), and the saved width persists across launches without following window resizes. An expand action swaps the transcript for the pane — the composer stays visible — and at ≤1000px the same focused layout applies with an explicit Thread / Changes toggle instead of a floating panel. The header keeps its three tabs at 300px; the Changes count folds first (dock container query, no overflow).

**One side panel, three tabs.** The panel is one pane whose 44px header is its
tab strip — **Changes**, **Files** and **Overview** (a `tablist`; arrow keys,
Home and End move and choose) — with Expand and Close at its end. Tabs are
quiet text; the chosen tab is a flat `--chat-fill-strong` tile in `--ink`.
Changes carries its file count in the sans, which folds first below 320px. The
header has no rule under it; a 40px toolbar row follows on the same surface.
Diff, **History** (the Git graph) and **Visual diff** (before/after browser comparisons) are detail states of Changes, never tabs:
the Changes tab stays chosen, their toolbar starts with **Back to changes**, and
choosing the Changes tab also returns to the list. The panel content is a
`tabpanel` named for the current view. When an automatic or manual visual
diff is held for the active thread or workspace, Changes surfaces a flat,
borderless `.visual-check-strip` banner above the file groups (tinted warning
when regressions or new errors are detected) with **Compare**, **Send to
agent**, and **Dismiss** controls. Opening **Visual diff** swaps the panel
content to the comparison toolbar (**Slider**, **Split**, **Diff** segmented
modes, **Reset visual baseline**, **Re-capture visual diff**), an interactive
slider / side-by-side / pixel heatmap stage on `--console`, changed pixel
regions, new console/network errors, and a bottom `.dock-foot` strip with
**Send regressions to agent** (or **Send to agent**). There is no More views menu, Monitor or
Environment view: what they repeated (branch, change counts, task status) lives
once, in Changes and the title bar.

**Changes toolbar.** The scope selector (All changes), then Stage all, Refresh
and the icon-only **Git actions** menu: Commit and push, Pull, Push, Create pull
request and History. When a Worktree Arena race is active for the current
workspace, an inline **Arena candidates** strip (`.arena-dock-bar`) sits under
the toolbar in Changes and Diff so the user can switch between **Local** and
ranked candidates, adopt the active candidate whole (**Adopt all**), or reopen
the **Scorecard** without adding extra tabs. In any worktree Changes or Diff
view (All changes, Staged, Unstaged, or Branch), file rows and diff
toolbars/hunk headers offer **Cherry-pick file** and per-hunk **Cherry-pick**
(`Cherry-picked` once applied) actions to merge selective hunks from competing
candidates into Local after clean `--check` validation.

**Commit bar.** While there are changes, the foot of Changes is a quiet
`--chat-fill-band` strip: the file count and +/- totals in the sans on the left, and
the one emphasized **Commit or push** button on the right. It stays in reach
however long the list is.

**Overview.** One scroll of flat sections with engraved headings and an
optional count or text action at their end — no cards, disclosures,
dividers or icon boxes: **Workspace** (icon, name, status mark and path, opening Files; branch
with +/- totals, opening Changes), **Context** (a 4px meter in `--accent-text`
with used / window and tokens left), **Subagents**, **Thread files** (attached
files and saved tool outputs merged and deduplicated, each tagged Attached or
Output; workspace files open in Files), **Connectors** (the agent's real MCP
configuration; Manage opens Settings → Extensions) and **Servers** (only the
Browser's current loopback URL). Every empty state is one quiet line naming
what will fill it.

**Files.** A recessed search well with a search glyph and a clear button
(Escape clears), and a **Changed only** filter chip carrying the changed count;
the chip is chosen with `--chat-fill-strong`. The tree follows.

**Scope and diff.** The scope selector sits on Changes and Diff. Choosing Last
turn, Staged, Unstaged, or Branch opens that scoped diff directly; a changed
file opens its patch as before. Back to changes returns to the actionable list
without resetting the stored review scope. One file does not add a redundant
file selector. Scope/base behavior, open-file tracking, line comments, and
scoped read-only rules do not change.

**Changes list and actions.** The commit bar's Commit or push opens the
shared commit dialog; Stage all stays visible in the toolbar. Group labels
(This thread, Other changes) are engraved. Commit and push and Push in the
icon-only **Git actions** menu open that same dialog, while Pull and Create pull
request keep their existing behavior. File rows are 32px and one line:
basename, a truncating directory, per-file +/- counts, stage checkbox, and
hover/focus discard. The repetitive Modified label moves into the tooltip;
added, deleted, untracked, and other meaningful states remain visible. Files and
Overview use the same quiet hierarchy: small section headings, 28–32px rows, no
count pills, status glow, or unnecessary container fill. Inside the panel,
separation is by tone (`--chat-fill*`, which `.dock` shares with the thread
column), never by inner hairlines: segmented toggles sit in `--chat-fill-recessed` with flat `--chat-fill-strong` selection, diff toolbars use `--chat-fill-band`, hunk headers and the History graph sit on `--chat-fill`, stage checkboxes use a borderless `--chat-fill-recessed` fill, and merge-conflict panels/hunk rows use quiet borderless fills.

**Commit or push dialog.** A native dialog shows the branch and diff totals, a
multiline message field, Include unstaged changes (on by default), and Commit /
Commit and push / Push rows. The selected row carries Continue; choosing a push
operation and continuing is the explicit push confirmation. A blank message
uses the current thread's agent to draft one, then performs the selected action.
Closing or changing workspace before drafting finishes cancels that
continuation. A push failure after a successful commit switches to Push-only
retry. Close and Escape discard an uncommitted draft, but cannot pretend to
cancel a native mutation already in flight.

**History.** A read-only detail of Changes (Git actions → History) renders Git's own branch topology,
short hashes, decorations and subjects for the active workspace or worktree.
It is capped at 200 commits, names truncation, loads on entry and offers
explicit Refresh and error Retry. No revision, remote or refspec comes from the
renderer.

The Diff detail renders structured rows — an old/new line-number gutter (full `--ink`, never the faint tertiary on tinted rows), a sign column, then code — with changed-word marks at `--diff-add`/`--diff-del` alpha .18 over the .11 row tint. A Unified/Split preference only takes effect when the pane's rendered width reaches 640px (measured, not the saved value); long lines scroll horizontally rather than wrapping. The same row renderer backs edit-approval previews, without numbers when the source positions are unknown.

**Syntax colouring.** Code gets theme-aware token colours from four tokens — `--syntax-keyword`, `--syntax-string`, `--syntax-literal`, `--syntax-comment` — applied as `.syntax-*` classes; everything else stays `--ink`. Mark direction still comes from row tint + word marks, which compose with token colours. Highlighting is lazy (highlight.js core + per-language grammar chunks), debounced and bounded — unknown languages, oversized sources and any failure render the exact same text uncoloured; no highlighter theme CSS is imported. The renderer is shared between the Diff detail, approval previews and Markdown code blocks.

### Split view

Two threads side by side (D4.18). **Open beside** (the thread row's menu, or
⌥-click) opens the chosen thread focused on the right and moves the thread in
view to the left. The **focused pane is always the selected thread**: the top
bar, Find, slash commands, approval shortcuts, the composer, the Changes dock,
Browser and Terminal all belong to it. Panes keep their sides as focus moves.

The other pane (`.split-pane`) shows its thread live: a 36px head with the
title in `--secondary` (`--ink` on hover), a **Needs approval** / **Needs your
answer** chip in `--warning` on a 12% tint (else the Running pill), and a close
✕ that appears on hover. Its transcript renders through the same timeline with
the pane's thread in context, is `inert`, and reads at 78% opacity until
hovered; wheel scrolling works, and it follows new output only while scrolled
to the end. At its foot a composer stand-in in the composer's fill and radius
shows the thread's saved draft, the waiting state ("… — click to answer"), or
"Click to reply in this thread" in `--tertiary`. A press anywhere in the pane
except ✕ focuses it and lands in its composer; the stand-in is also reachable
by keyboard. Approval cards and question cards render only in the focused
pane.

The panes share `.split-panes`, a size container split by a 1px `--border`
hairline. Below 720px of room (after the dock, Browser or Terminal take
theirs) the other pane steps aside and returns when the room does; the expanded
dock hides it. It enters with `split-in` (12px slide from its side and fade,
`--dur-3`, `--ease-out`) and leaves with `split-out` over `--dur-2`; reduced
motion fades only. Deleting or archiving either thread closes the split, and
the remaining thread keeps the whole view.

### Terminal

A side pane beside the transcript on `--console`, keeping only the outer 1px `--border` split under a borderless 44px
side-panel header: an engraved **Terminal**, the working folder in the sans, then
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
spinner and Close. A borderless second navigation row has Back, Forward, Reload,
a borderless **Pick element to attach** crosshair toggle (`.browser-pick-btn`,
tinted `--accent-soft` / `--accent-text` while active), a borderless
**Compare visual diff** action (`.browser-visual-btn`, capturing a baseline
screenshot on first press or opening **Visual diff** in the side panel once a
diff is computed), a
recessed `--chat-fill-recessed` address field and Go, with borderless warning-tinted notices when present. The page itself is a JPEG viewport inset by
8px on `--console` with no inner border and `--r-lg` corners, like a sheet laid in a
tray, fitted with `object-fit: contain`, at 5 fps only while visible. Activating
the crosshair shows a subtle bottom pill (`Click an element to attach to composer ·
Esc to cancel`), tracks a borderless pointer reticle over the frame, inspects the
target element on click (attaching its `@element` chip in `--accent-soft` and a
tight viewport crop to the composer without replacing the live browser frame),
and highlights the matched box briefly in `--accent`. No
remote HTML, DOM or script enters the app renderer. Pointer coordinates account
for letterboxing; a click focuses an invisible, labelled keyboard capture for
text and special keys. Tab remains in Glitter rather than trapping keyboard
users in the remote page. Resize updates the actual browser viewport. A size
chosen by the agent stays fixed until the page closes. The pane fits the frame
while the agent tests at that size.

Empty and failure states name what happened and offer the next action. The
empty pane shows setup instructions when no Chromium executable is available.
A short footnote says that agent inspection shares page content and screenshots with
the selected model provider. Frames and visual regression diffs are transient store state, never settings,
thread history or session memory. Closing the header closes this thread's browser;
hiding the panel stops only its stream and leaves agent work able to continue.

### Palette

Centered 560px opaque `--pop-bg` dialog with `border: 0` and `--pop-shadow` (no backdrop blur or vertical active stripe), a borderless `--pop-recessed` search field, `--pop-subtle` keycap pills, and `--r-sm` command rows highlighted with `--pop-hover` and flat `--pop-selected`. Arrow keys + Enter. Esc closes.

### Dialogs

`<dialog>` with backdrop. Esc = cancel (discard drafts). Do not persist on backdrop without an explicit Done.

Dialogs (`.modal`, `.hero`, Commit, Confirm, Trust, Subagent, Hand off, GitHub install, Model Adder/Edit and Open workspace) share the opaque `--pop-bg` surface with `border: 0`, `--pop-shadow` and no backdrop blur or top seam stripe; headers and bodies separate by spacing, inputs and preformatted/output wells sit on borderless `--pop-recessed` (and Model Adder's left catalog sits on `--pop-rail`), active rows use `--pop-hover` / `--pop-selected`, and dialog footers/meta bars sit on `--pop-band`. Onboarding (`.hero`) separates its alternate setup section with whitespace rather than a horizontal rule.

**Open a workspace** opens a 400px dialog before the native folder picker.
The optional name field previews the chosen icon. A blank name uses the folder
name. The icon grid offers 16 labelled radio choices, with Folder selected by
default. Use the opaque `--pop-bg` surface, a `--pop-recessed` field, an
`--accent-soft` selection and a `--pop-band` footer. **Choose folder…** or
Enter opens the native picker. Choosing a folder saves the display name and
icon locally without renaming the folder. Cancelling the picker keeps the
draft. A folder access error appears above the footer so the user can retry.
Cancelling the dialog discards the draft. **Choose folder again…** restores
access directly and retains the workspace's identity. Reopening an existing
folder keeps its saved name, icon and status unless the user supplies new ones.
Desktop notifications use the saved name.

**Workspace status** is the user's own note of where a workspace stands:
**Planned**, **Active**, **Paused** or **Done**, with **None** by default.
Nothing infers or changes it, and it doesn't affect threads. The dialog offers
it under the icon grid as five radio cells, each a mark over its name. The
marks (a dashed ring, a ring with a point, a pause and a check) stay in
`--tertiary` and differ by shape, so a status never reads as a thread's
attention dot or running spinner. The status is stored locally with the name
and icon.

**Edit workspace…** in the sidebar's ⋯ menu opens the same dialog for an
existing workspace, filled in with its name, icon and status. **Save** or Enter
applies all three. Clearing the name returns to the folder name, shown as the
placeholder. Esc, Cancel and the backdrop discard the changes.

**Hand off** (`HandoffDialog`, 600px) starts a new thread from a brief of
this one. It opens from `/handoff`, the palette, the sidebar's thread menu
(**Hand off…**), the context card and a suggested thread's Edit. The header
carries the Hand off mark on `--accent-soft`, the title and **From** the source
thread. The first field asks what the new thread should do (prefilled from
the open draft; empty means carry on with what is open) beside **Write
brief**, which becomes **Rewrite brief** and **Stop**. Below it come the thread
name and the brief: a tall well that dims while the shaping orb sits in its
corner. A status line under the brief always says what the new thread will
see (only the brief). The foot holds **Local / Worktree** as a segmented
control (Worktree needs a Git repository), Cancel, and an ink **Start thread**
with ⌘↵. The new thread is named, links back with **From**, and sends the brief
as its first message. The backdrop closes the dialog only while there is no
brief to lose.

**Worktree Arena** (`ArenaDialog`, 760px, `.arena-dialog`) launches 2–3 models
or competing plan notes against the same task prompt and base commit in derived
Git worktrees, then compares them in a ranked scorecard. It opens from the
Composer's **Race models in worktrees** action, `/race`, the Command Palette, or
**Race models…** on a plan review card. The setup form sits on `--pop-bg` with
borderless `--pop-recessed` fields and `--pop-subtle` candidate cards (model,
label, optional competing approach note, base branch/commit, offline single-line
verification command, and shared USD spend cap). Once launched, each card in
the scorecard ranks candidates by verification pass state, cost, churn, and
duration, displaying status and verification pills, scrollable `--pop-bg`
verification output, diff counts, spend, and optional browser snapshot
thumbnails alongside **Inspect**, **Cherry-pick**, **Compare split**, **Re-verify**, **Adopt to
Local**, **Discard**, and **Discard losing worktrees** controls.

**Step timeline** (`StepTimelineDialog`, 760px, `.step-timeline-dialog`) opens
from the **Timeline** action on a completed turn receipt whenever the turn has
saved per-tool checkpoints. A borderless modal on `--pop-bg` holds a recessed
scrubber (Previous/Next buttons, range slider, and numbered step chips), a
metadata strip (tool, path/command, exit code, duration, any turn `stuck:`
signals, and route-level turn usage), a **This step / Through this step** diff
range toggle over `DiffLines`, and a bounded output well when present. Its
footer pairs **Rewind files to here** with **Branch from here**, which creates
a derived Git worktree at that step's tree, forks the thread right after that
tool call and its result, and opens the branch alongside in split view without
changing the source workspace or thread.

**Replay Lab** (`ReplayLabDialog`, 820px, `.replay-lab-dialog`) opens from
**Save as eval** on a completed turn receipt, `/replay`, or the Command Palette.
A borderless modal on `--pop-bg` switches between **Suite** (add, edit, select,
and delete local per-workspace eval cases with title, prompt, base branch or
commit, and offline verification command) and **Matrix** (1–4 variants across
model, Output Style, Orchestrator goal, and optional base/`AGENTS.md` revision
ref under an explicit USD spend cap). Runs execute sequentially in disposable
Git worktrees and report aggregated pass rate, average latency, total spend, and
expandable per-cell verification output.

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
| Crashed | The failed pane or dialog only: its slot shows “*Pane* couldn’t be displayed”, that threads and files are unchanged, the error text and **Try again**; a dialog becomes a small dialog with **Close**. Everything else stays usable |

**Crash containment.** Every pane (sidebar, thread transcript, composer, the
other split pane, Browser, Terminal, side panel) and every dialog has its own
`ErrorBoundary` (`components/ErrorBoundary.tsx`); the window-level one is the
last resort and offers **Try again** and **Reload window**. A pane's fallback
keeps the pane's own element and layout class, so the layout does not move, and
uses the quiet empty-state voice: a danger `CircleAlert`, a `--text-md`
semibold title, one `--text-sm` line, the error in `--tertiary`, and a small
ghost **Try again**. A fallback mounts the pane afresh when what it shows
changes (another thread, another side-panel tab) or when the pane is closed
and reopened, and a closed pane shows nothing. Optional guidance (onboarding)
simply disappears. Every crash is logged as `ui.crash` with its pane. Copy only
names actions that exist: there is no Reload command, so a pane says *quit and
reopen Glitter* if it keeps happening.

---

## Accessibility

- Visible 2px `--focus` rings, 2px offset (inset on rows)
- Icon-only buttons have `aria-label`
- Transcript `role="log"`; running status `aria-live="polite"`
- Contrast ≥ 4.5:1 for all text, enforced by `npm run check:contrast` (`--tertiary` is for captions only)
- Tab order: sidebar → thread → composer → inspector
- Skip link retained
- Minimum hit target 28px (32px preferred for primary)
- A button busy with its own action (Install, Remove) is `aria-disabled`, not
  `disabled`, and a control that changes role in place (Install → Remove) stays
  one element. Disabling or replacing the focused button drops focus to the
  page, and the webview then rings the whole scrollable Settings pane.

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

The identity combines the Glitter mark — the **Machined Seam Chassis**, two
precision-chamfered warm obsidian monolith slabs with stepped inner harness
rails flanking an incandescent molten champagne-gold vertical seam. It unifies
the desktop app and its built-in Harness agent in one form: matte warm stone
slabs (Obsidian in dark, Travertine in light), structural harness rails
channeling the work, and one hairline of molten gold light (the seam), matching
the miniature `.agent-mark.harness` and the `.boot-mark` launch assembly.
`docs/brand/glitter-mark.svg` is the vector source used at 15–44px beside
“Glitter” and as the favicon; it reads cleanly on both light and dark surfaces
without theme switching. The native macOS app icons are built from
`docs/brand/glitter-icon-dark-source.png` (matte warm Obsidian) and
`docs/brand/glitter-icon-light-source.png` (smooth warm Travertine alabaster)
masked to an Apple-style continuous squircle with a subtle top specular rim;
the running Mac Dock switches between them with macOS appearance (`app_icon.rs`).
Footer/About: **Not affiliated with Meta.** No Meta wordmark.


## Seam identity: the shell, the home and the launch

Shared radii use `--r-sm` through `--r-xl` (6/8/12/16px). The entire right side
(title bar and workspace together) sits in one rounded sheet (`.workspace-frame`)
on `--surface`, inset by a thin 8px shell frame (`--frame-gap`) on top, right
and bottom — and on the left as well when the sidebar is collapsed — with a 1px
`--border` hairline and `--shadow-sm`. Because there is no full-height vertical
divider wall cutting the window in two, the left navigation sits directly on the
outer shell and mixes continuously with the thin frame cradling the right side.
"Tint the sidebar" is **light, not paint**: the stone stays stone. The shell
warms by only a trace of the accent (2.5% dark, 1.5% light), and `--shell-wash`
(on `.app::after`, behind both the sidebar and the opaque workspace frame) fades
in over it: a wide key light of `--wash-light` falling from above the window
controls, a fainter pool at the foot behind the account row, and a fine grain
(`--wash-grain`, 3% alpha) that dithers the gradient's 8-bit steps so it never
bands. Each light is one hue at falling alpha along an eased curve, so neither
has a visible rim, and the key light has spent itself above the Workspaces
label at any window height while wrapping gently into the thin outer frame with
no vertical cutoff seam. Travertine takes a gentler key and foot. Meta text in
the sidebar takes `--wash-meta` so it keeps AA over the wash. Never fill the
column with a flat accent colour, never anchor a saturated blob in a corner and
never band the wash into stripes. With it off the sidebar carries no accent
colour beyond the open thread's seam.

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
button with its shortcut in the sans — the search field behind the
title-bar icon, and — only while an approval or a question waits in any
workspace — one warm **N threads need you** row that opens each waiting thread
in turn, as the attention shortcut does. Then an engraved **Workspaces** label carrying
Archived threads (while there are any) and Open workspace (+).

Under it, one group per workspace, in the store's sidebar order, with its icon
and display name above its threads. The workspace in view opens on its own and
is set in ink at weight 600. Others open from their carets and stay open beside
it. The default folder opens with the list. A chosen icon stays the same in
both states. Either turns into the caret under the pointer. A workspace with a
status carries its mark at the end of the row, before any flag. A closed folder flags its work on
its row — the attention dot, else a running spinner. On hover a folder row
offers New thread and a ⋯ menu: Edit workspace…, Show in Finder (Open folder elsewhere), Open in
the editor chosen in Settings, Copy path, Trust workspace… while untrusted, and
**Remove from sidebar** — never a bare remove button on the row. A folder or
thread row whose ⋯ menu is open is lifted (`z-index: 2`) above the rows after
it: WebKit otherwise paints the following rows' titles over the menu. A folder that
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
theme**, **Usage stats**, **Keyboard shortcuts**, and **Settings**. This is a
shortcut menu, not an Account settings page. Usage (a bar-chart mark and today's
tokens on this Mac) and Settings remain direct icon buttons beside the profile;
Usage opens its page directly, with no popup in between. The list scrolls
vertically only — never sideways — and a thread name that does not fit rolls to
its tail on hover instead of leaving a scrollbar.

### The home (a new thread)

A new thread is a calm, uncluttered canvas. The title bar and sidebar already
name the workspace and branch, so the home stage never repeats the workspace
name, git facts, a seam rule, or a "Predicted from workspace state" label.
Instead, the composer sits optically centred in the workspace column, with up
to four lightweight, compact starter pills directly beneath it:

1. **The composer**, centred vertically on the empty stage (slightly above
   midpoint) with generous open negative space above and below. Its status strip
   (for example **Using ChatGPT plan · Manage usage**) starts on the textarea's
   text edge (18px in), at least 40px tall, with its words and link on one
   centre line.
2. **Compact starter pills** (`30px` tall, `border-radius: 999px`, whisper-quiet
   tonal tint, `13px` icon + `--text-sm` label, `12px` beneath the composer),
   centred in a balanced wrapping row. The full prompt is the pill's tooltip,
   not printed on the pill. Choosing one fills the composer and focuses it; the
   pills fade out cleanly when the first message replaces them, and hide in
   narrow docked pane views so the composer stays compact.

Smart suggestions (opt-in, Settings → General) populate those same pills with
up to four predicted starters drafted from project state — file names, branch
and thread titles, never file contents — with no extra caption above them. A
predicted pill without its own icon takes a plain arrow, never a sparkle, and
everything falls back to the static set when the feature is off, the agent is
unreachable, or the reply doesn't parse.

With no workspace open, the stage shows a centred **Open a workspace** card
with one line of copy and an ink primary button. While a thread is opening or
restoring, the connecting orb and status heading appear centred above the
composer. `EmberTiles` remains in onboarding only.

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
