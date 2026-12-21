# Changelog

All notable changes to Glitter (called Muse Code Desktop before the rename) are
recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

See `THIRD_PARTY_NOTICES.md` for redistributed components and `README.md` for
licence terms.

## [Unreleased]

Entries record changes as they landed. Some describe behavior since
superseded, including the retired Muse and ACP integrations.

### Changed

- **Permission modes aligned with Antigravity.** **Request Review** now runs
  ordinary offline shell commands automatically inside the OS sandbox when
  available (and asks when no sandbox can enforce isolation), while still asking
  before risky, online, web, MCP, browser, and protected-path actions. **Auto**
  now asks before web searches as well as web fetches (matching Antigravity's
  Web prompt default) while keeping online commands gated. **Turbo** descriptions
  now state plainly that deny rules and hard blocks still apply.

### Added

- **Save turns as evals and Replay Lab.** Completed turn receipts offer **Save
  as eval** to capture the prompt, base commit/branch, and offline check command
  into a local per-workspace suite (also opened via `/replay` or the Command
  Palette). Run saved benchmarks sequentially across up to 4 variants (model,
  Output Style, Orchestrator goal, or optional base/`AGENTS.md` revision ref) in
  disposable Git worktrees under an explicit USD spend cap, comparing pass rate,
  average latency, spend, and verification output without modifying the active
  workspace.
- **Scrubbable step timeline and branch from step.** Completed turns with saved
  per-tool checkpoints now offer **Timeline** beside Undo and Review. Scrub
  through each checkpoint to inspect its file diff (**This step** or **Through
  this step**), command output, any stuck signals, and turn usage. **Branch
  from here** creates a new Git worktree at that step's exact file state, forks
  the conversation right after that tool call and its result, and opens the new
  branch alongside in split view without touching the source workspace or
  thread.
- **Keep a correction as a lesson.** After a turn that acted on your line
  comments, an edited and resent message, or (with the Orchestrator) a stuck
  loop, the turn offers once to save the correction as a memory for the
  workspace, drafted from your own words and editable first. It can also open
  a permission rule or a diagnostic for the file, filled in, for you to add in
  Settings. Settings → Agent → Memory then shows whether repeat stuck signals
  dropped after your first lesson.
- **Blind review.** Settings → Models → Orchestrator → Blind review picks a
  reviewer from another model family than the Builder to take the Lead's
  review of the Builder's work. It sees the request, the acceptance criteria,
  the diff and the commands with their output, never the Builder's own
  account of what it did, and gives a verdict and its evidence for each
  criterion. Models from the Builder's family are not offered, and a thread
  does not start while the reviewer cannot run. Its verdicts appear on the
  Done receipt, marked as its judgment rather than a check.
- **Done contracts.** Settings → Agent → Done contract sets, per workspace,
  what a turn that changed files must pass before it counts as done: checks
  that must exit 0 (run offline in the workspace sandbox), an optional limit on
  files changed, protected files left untouched, and no new console or network
  errors in the thread's browser. If a check fails, the
  agent sees the result and gets two more tries. The turn then closes with a
  receipt card showing each check's proof and the changed files, and
  **Copy as Markdown** gives a proof-of-work summary for a pull request. A turn
  that still fails reads **Not done**.
- **The agent hears about files you changed.** When a file the agent read or
  edited in a thread changes between turns (in your editor, from another tool
  or thread, or through Undo), the next message tells it what changed, as a
  short diff, before it acts. Git internals, protected files and files a Read
  rule denies are never shown, and large or binary files are only named. The
  agent's own changes, including its shell commands, don't count.
- **Cross-candidate hunk cherry-pick & merge.** Browse Arena race candidates
  directly inside the **Changes** panel via the inline **Arena candidates**
  switcher (`Local`, `#1`..`#N`, **Adopt all**, **Scorecard**) or via
  **Cherry-pick** on a Worktree Arena card, and selectively apply individual
  diff hunks or whole files across candidates into the local workspace via
  hardened native `git apply --check` / `git apply` (`git_worktree_cherry_pick`),
  confining paths, ignoring repository hooks and filter drivers, detecting
  already-applied patches, and refusing conflicting hunks without altering local
  files.

- **Parallel worktree race & verifiable scorecard.** Launch 2–3 models (or
  competing approach notes against a single model/plan) from the composer,
  `/race`, the Command Palette, or **Race models…** on a plan review card.
  Each candidate runs inside its own derived Git worktree with an exclusive
  native single-writer lease under an optional shared USD spend cap and offline
  sandboxed verification command (`verifyWorkspace`). A ranked **Worktree Arena**
  scorecard compares verification pass/fail and redacted output, diff churn,
  duration, estimated spend, and optional before/after browser snapshots, with
  one-click actions to inspect in Changes, open a side-by-side split pane,
  re-verify, adopt into the local workspace, or discard losing worktrees along
  with their unmerged `glitter/` branches.

- **Automatic before/after visual regression diffs.** When the in-app **Browser**
  has an active page, UI-editing turns automatically capture a pre-edit
  viewport baseline and error watermark, inject new console/network errors back
  to the agent mid-turn, and compute a local lossless pixel/region diff on turn
  completion (zero external services, capped at 10 MB / 8000 px). Use the
  **Compare visual diff** toolbar button in **Browser** or the **Visual check**
  banner in **Changes** to scrub an interactive before/after slider, view
  side-by-side splits or pixel heatmaps, inspect new runtime errors, and send
  regressions directly into the next composer turn.

- **Click-to-Code (`@element` Inspector).** Toggle the crosshair picker in the
  **Browser** pane and click any rendered element to inspect its selector,
  sanitized DOM snippet, computed styles, React/component hint, and recent
  console/network errors, attaching an `@element` chip and cropped viewport
  image to the composer with sensitive password/payment fields masked.

- **Context pins across compaction and targeted span compaction.** Pin key
  tool outputs or assistant turns inside **Context X-Ray** so auto-trimming,
  `/compact`, and forks keep them verbatim under bounded safety caps, or choose
  an earlier `From` / `Through` message range with **Compact span** to
  collapse just that historical slice inline while leaving newer messages untouched.

- **Context X-Ray and surgical eviction.** Click **Inspect** in the composer's
  context popover, run `/context`, or use the Command Palette to inspect the
  next request's exact token attribution (system & rules, memory, skills, MCP
  catalog, tool schemas, conversation, tool outputs, and images), diagnose why
  the prompt cache warmed or shifted, and non-destructively evict or restore
  individual heavy tool outputs (or all recoverable outputs at once) without
  altering the saved transcript.

- **Split view.** Choose Open beside in a thread's menu, or ⌥-click it, to
  watch a second thread next to the one you're in. The other pane shows its
  thread live and flags when it needs your approval or answer; click it to
  focus it. Shortcuts and approvals always act on the focused pane.

- **Plugin agents.** Installing a Claude Code plugin now keeps its agents: each
  becomes a subagent profile the agent can delegate to, with no more tools than
  the thread that starts it. Turning the plugin off or removing it takes them
  back.

- **CLI memory commands.** List saved titles and IDs, save a body from stdin,
  or delete one entry with `--yes`, without connecting to a model provider.
  Add `--trust` to access project memory for the selected folder.

- **Four new skills in the store.** Playwright testing, Modern web platform,
  Plain writing and Product spec give the agent depth on demand. The Frontend
  bundle now includes Modern web platform and Playwright testing, and Docs and
  release includes Plain writing.

- **Per-turn task checklists.** Each turn keeps its own Plan in the transcript.
  Revising the steps, reopening a thread, or forking its history preserves the
  card with the work it describes.

- **`glitter fork` and `glitter export`.** Fork a thread of the current folder
  and print the new id (`--json` for a machine-readable one); the source thread
  is left exactly as it was. Export a thread's saved messages as Markdown
  (default) or full-fidelity JSON, either piped to stdout or written to a file
  only you can read with `--output <path>` (`--force` replaces an existing
  file, and a symbolic link is never written through). Listing, forking and
  exporting no longer need a model provider configured.
- **Interactive terminal history and rewind.** `/history [id]` shows a bounded
  page of saved entries and `/history older` walks backward without losing the
  cursor; transcript text is stripped of terminal controls. `/resume`, `/fork`
  and `/export` select a thread by id, and `/fork` reports which thread it
  copied. `/rewind <turn-id-or-message-id>` forks the conversation before that
  turn and puts its message back in the prompt; it never restores workspace
  files, and the original thread stays unchanged.
- **Shared thread deletion and metadata.** `glitter delete <id> --yes` and
  interactive `/delete` permanently remove a thread and its delegated
  conversations after typed confirmation. A durable deletion receipt prevents
  resurrection and lets Glitter finish removing saved file states and app-made
  worktrees, including deletions made while the app was closed. Rename, pin,
  archive and sidebar order are shared `SessionMeta` fields, so the terminal and
  desktop see the same values; older desktop-only metadata is migrated without
  overwriting newer shared state.

- **Sign in with ChatGPT.** Connect your ChatGPT plan from onboarding or
  Settings → Models & providers, then add a model from your account's catalog.
  The desktop app manages account switching, token renewal and sign-out.
- **ACP editor support.** `glitter acp` serves the Agent Client Protocol over
  stdio, so editors such as Zed can run the built-in agent in a workspace with
  the same sandbox, saved settings, approvals and thread storage as the app and
  the terminal CLI. Tool activity streams into the editor; permission requests
  appear as ACP permission prompts.
- **Post-edit diagnostics.** Settings → Permissions can now run a compiler or
  linter command after an edit to a matching file extension. Commands run in the
  offline workspace sandbox with bounded output and never fail the turn; their
  errors are shown as a notice and fed back to the agent as labelled data, so it
  can correct the change without a separate shell call. The `glitter` CLI reads
  the same settings.
- **Durable cross-session memory.** Glitter now persists bounded project and
  global memories (`memory_search`, `memory_save`, `memory_delete`) across
  restarts and linked worktrees in `<harnessDir>/memory/`, injects a cache-stable
  summary into every turn, rejects secrets/credentials, enforces read-only
  access in Plan mode and untrusted workspaces, and adds management controls in
  Settings → Threads.
- **MCP OAuth sign-in and keychain token storage.** Remote HTTP MCP servers
  now support OAuth 2.1 (Authorization Code + PKCE `S256`, RFC 9728/8414
  discovery, dynamic client registration, and automatic token refresh) from
  Extensions → MCP servers, storing tokens in the OS keychain and sharing them
  with the `glitter` CLI.
- **MCP resources and prompt templates.** MCP servers that advertise
  `capabilities.resources` or `capabilities.prompts` expose their resources and
  prompt templates through `tool_search`, `mcp_read_resource` and
  `mcp_get_prompt`, with live refresh on `notifications/resources/list_changed`
  and `notifications/prompts/list_changed`.
- **Delegated artifact/evidence references and child transcript inspection.**
  Completed `task` and `explore` runs attach bounded `artifactRefs` and
  `evidenceRefs` to their subagent cards and tool output, and `task` accepts
  `child_session_id` to read an earlier delegated child's transcript.
- **Resumed Builder observation replay.** When an Orchestrator Builder session
  continues after `ask_user` or a session restart, its earlier file edits and
  command check results are replayed into the final build report and Lead
  review.
- **Activated MCP tools persist across turns and resume.** MCP tools discovered
  through `tool_search` stay loaded for the rest of the thread and are restored
  from the saved transcript when a thread is resumed, so follow-up turns do not
  need to rediscover them or invalidate the prompt-cache prefix.
- **Legacy HTTP+SSE MCP servers and HTTP tool-change notices.** MCP servers that
  use the 2024-11-05 HTTP+SSE transport (`transport: "sse"` or an endpoint that
  expects `GET` `text/event-stream`) now connect with same-origin endpoint
  verification, and both Streamable-HTTP and legacy SSE servers refresh their
  tools on `notifications/tools/list_changed`.
- **`web_fetch` blocks loopback, private and link-local addresses.** The
  built-in `web_fetch` tool refuses `localhost`, `.local`/`.internal` domains,
  private/loopback/link-local IPv4 and IPv6 literals, redirects to those
  addresses, and hostnames that resolve in DNS to private or loopback IPs in
  every permission mode.
- **Symlink-safe built-in file writes.** `write_file`, `edit_file` and
  `multi_edit` re-verify workspace confinement after directory creation and open
  target files with `O_NOFOLLOW`, refusing a symlink planted after validation.
- **Expired MCP sessions recover on their own.** If a streamable-HTTP MCP
  server forgets the session it negotiated with the app, the agent starts a new
  one and retries the call once, then reloads that server's tools for the next
  turn. A server that keeps rejecting the new session reports where to refresh
  it.
- **Hook output reaches the agent.** A post-tool hook's bounded output is added
  to the tool result the model sees, labelled as information rather than
  instructions. The hook command itself is never sent to the model, since it
  can contain a secret; the user still gets the notice, and a failing hook
  still never fails the turn.
- **Stopped MCP calls are cancelled at the server.** When a turn is stopped
  during an MCP tool call, the harness sends the server a cancellation notice
  naming that call, over both stdio and HTTP, so it can abandon work already
  started. The notice contains no user text, and a failed notice never changes
  the result of the stop.
- **MCP tool schemas are validated.** An MCP server's argument schema is bounded
  and checked before it reaches a provider: remote references, rebasing keywords
  and oversized or deeply nested schemas are refused. A tool with a bad schema
  is skipped, the other tools on that server still load, and the thread is told
  which tools were skipped and why.
- **Parallel read-only exploration.** The `explore` tool investigates several
  independent questions at once in separate read-only children. Each child has
  its own session and step limit, the number of live children is bounded, and a
  stop cancels all of them. A child that fails or hits its limit reports its own
  result without losing its siblings' answers; the visible thread shows one card
  per child. Read-only restrictions and delegated step limits survive resume;
  children cannot launch user shell hooks or write saved-output files. Parent
  close and shutdown also drain children still starting. Writing work still runs
  as a single, sequential delegated task.
- **Rewind files to a tool call.** Mutating tool calls now save their own file
  checkpoint inside a turn. Tool rows with a saved step offer "Rewind files to
  here", which restores files to that point and undoes later file changes in the
  turn while keeping earlier work and the conversation. Every affected file must
  still match its saved state; otherwise nothing is restored.
- **Workspace permission rules.** Settings → Permissions → Rules for can keep
  separate allow and deny lists for each workspace, alongside the global lists.
  A deny in either scope wins, worktree and delegated threads inherit the source
  workspace's rules, and switching workspaces never changes another thread's
  permissions. Rules stay in app settings, not repository files; the CLI reads
  the same scoped rules, including app-managed worktree inheritance.
- **MCP tool images reach the model.** Image output from an MCP tool (PNG, JPEG,
  GIF or WebP) is attached to the tool result instead of being reduced to a text
  placeholder, with at most four images per result. Other content types still
  read as text.
- **MCP servers can change their tools mid-session.** A stdio server that adds or
  removes tools now updates the harness without a restart or config change. The
  thread is told, the next turn offers the new tools, and an update that would
  duplicate a tool name is refused while the previous tools stay available.
- **Fallback models.** Settings → Models & providers can keep an ordered chain
  of models to try when a manual thread's call fails with a rate limit or
  outage after retries. The turn continues on the fallback (with a notice), the
  thread's saved model is unchanged, and the next turn tries it again. The CLI
  reads the same chain.
- **Thread spend cap.** Settings → Permissions can stop a thread once its
  estimated spend reaches a set number of US dollars, using catalog prices and
  reported tokens. The stopping turn is cancelled, queued turns are drained, and
  the next send asks you to raise the cap or start a new thread. It is an
  estimate: unpriced models and the CLI are not counted.
- **Side chats.** A thread's menu can open a temporary, read-only side chat that
  forks the thread's conversation, so you can ask a question without adding to
  the thread. It runs in Plan mode (no edits or commands), is hidden from the
  sidebar and session lists, and closing it deletes its conversation and returns
  to the original thread.
- **Shell state persists per thread.** A `bash` call's working directory and
  toolchain environment (PATH, virtualenv/conda, pyenv/rbenv/asdf/mise, nvm,
  language roots and similar) carry to the next call in the thread, so
  `cd`-then-command workflows and activated environments stay usable. Only an
  allowlisted set of variables persists — never credentials, loader hooks or
  shell start-up variables — and a directory outside the workspace is ignored.
  Background shells start from the stored state.
- **Fork a thread.** The thread menu can fork a conversation into a new thread
  that keeps the model history and transcript, shares the source's worktree, and
  is labelled "Fork of …". The source is unchanged and no files are restored.
  Forking is refused while a turn is running or a question is pending. An
  Orchestrator thread keeps its role settings and Lead/Builder sessions, and a
  delegated child can be promoted from its drill-down into its own visible
  thread.
- **Full-fidelity JSON export.** The thread menu can export the saved parent
  thread as JSON — model history and transcript, including tool calls and
  reasoning text — alongside the message-only Markdown export. Thinking
  signatures and delegated child transcripts are omitted; secrets are redacted
  best effort and the file asks for review before sharing.
- **Post-tool hooks.** Settings → Permissions can run a command after a matching
  tool finishes (for example, a formatter after edits, or tests after a write).
  Hooks run in the workspace sandbox with no network; their output is shown as a
  notice and a failing hook never fails the turn. Use * to run after every tool.
  The CLI reads the same hooks.
- **Rewind the conversation.** A "Rewind to here" action on a message and a
  `/rewind` command fork the thread before that message and hand its text back
  to the composer, so you can continue differently from an earlier point. This
  rewinds the conversation only; workspace files are not changed. A second
  message action, "Rewind and restore files", also restores the target turn's
  saved file state when every affected file still matches it; otherwise files
  are left untouched and the outcome is reported.
- **Long threads open on their newest messages.** A thread now loads its latest
  transcript page first, with "Load earlier messages" above the timeline for
  older history. An earlier page that fails stays retryable without disturbing
  the draft or queued messages, and the control disappears at the beginning of
  the thread.
- **Cost estimates for direct provider keys.** First-party models now carry
  built-in list prices (input, output and cached tokens where known), so usage,
  receipts and the model picker show an estimate without an OpenRouter-style
  price listing. A price you set yourself still wins; an unknown model family
  stays unpriced rather than guessed.
- **Open a workspace before you open it.** **Open workspace** now opens a dialog
  first: name the project, pick one of 16 labelled icons and mark it Planned,
  Active, Paused or Done. A blank name uses the folder's name, the chosen icon
  previews as you type, and the folder's display name and icon are saved
  locally without renaming anything on disk. Cancelling the native picker
  keeps the draft and cancelling the dialog discards it, while reopening a
  known folder keeps the name, icon and status it already had. Status marks
  are told apart by shape, never colour, so one can never read as a thread
  that is running or needs you.
- **Search the codebase by meaning.** A new `codebase_search` tool answers
  "where is the retry logic for failed connections" when no exact string is
  known: it ranks the workspace by TF-IDF over camelCase- and snake-split
  tokens plus path matches and returns the best files with their matching
  lines. Every token is local, with no provider call, model download or spend,
  and the index is rebuilt per call rather than saved, so a stale map is never
  returned as current. Ignored and binary files stay out, and a very
  large repository stops at a note instead of a freeze.
- **Output styles.** Settings → Agent → Output styles keeps up to twelve named
  styles of at most 4,000 bytes each: plain instructions added to every prompt
  after Lean Loop and before the project's `AGENTS.md`. The composer's picker
  sets one per thread, and clearing it falls back to the app-wide choice. A
  style shapes the reply only — it never overrides permissions, protected
  files or Plan mode.
- **A status line you choose.** Settings → General → Composer → Status line
  puts the fields you want in the composer's status row — model, context use,
  branch, thread cost and run limits — plus an optional **Status command** of
  up to 512 bytes. The command runs offline in the active workspace or
  worktree sandbox with no network, protected paths enforced, a 3-second
  timeout and a 4 KiB capture, and only its first line (controls stripped,
  capped at 120 characters) joins the line. A field with no value, or a
  command that is empty, fails or times out, shows a dash placeholder — never
  an error card. Output refreshes between turns, so nothing runs mid-turn.
- **Dictation.** A microphone button in the composer turns speech into your
  draft wherever the platform offers speech recognition, on-device where it is
  available; where it is not, no button is shown. Audio never goes to a model
  provider. First use asks for macOS microphone and speech-recognition
  permission — the packaged app declares both usage strings — and denying
  either leaves the composer working, with the button simply starting nothing.
  Settings → General → Composer turns it off.
- **A suggested next prompt.** When a turn finishes, one dismissible chip
  offers its natural follow-up, derived locally from what the turn did — no
  extra model call and no spend. Clicking it fills the draft; it is never sent
  or queued for you, and dismissing hides it for that turn.
- **Merge conflicts in the Changes dock.** A conflicted merge, rebase,
  cherry-pick or revert now shows the operation name and its conflicted files
  at the top of Changes. Open a file to settle each hunk as ours, theirs or
  both and the resolved file is staged for you; **Resolve with the agent**
  fills the composer with the conflicted paths without sending. Abort asks
  once, then runs git's own abort and restores the pre-operation state, and a
  commit is refused while any conflict marker remains, so a refusal never
  leaves a half-resolved index. Bisect is reported but has no abort here.
- **Open a thread where you edit.** With a non-default editor chosen in
  Settings → General, each thread's menu gains **Open in <editor>**, which
  opens that thread's own folder — its worktree checkout when it has one —
  rather than the workspace. It sits beside Open in Finder.
- **Glitter updates itself.** Settings → About shows the running version, and
  its **Updates** group lets you follow **Stable** or **Beta**. **Check now**
  reads the feed for that channel; a newer release is described, and nothing
  downloads until you press **Install now**. The download is verified against a
  signing key that ships with the app, so a tampered or unsigned build is
  refused, and the app never restarts on its own: it says **Restart Glitter**
  once the new version is in place. A failure leaves the copy you have
  untouched.
- **Releases are one tagged commit.** A `v*` tag builds, signs, notarizes and
  staples the Mac app on a clean runner, publishes the disk image and the signed
  updater archive with SHA-256 checksums, and points the update feed for that
  channel at the new build. The job refuses to start without the signing
  secrets, so an unsigned build can never be published by accident.
- **Local state stops growing without bound.** Oversized tool output still
  spills to an artifact file, but its directory now prunes to a fixed file and
  byte cap. The security-audit log bounds every line, an MCP server that
  changes its tools early emits one notice instead of many, and the
  learned-window, read-probe and probe-store caches are capped per session.

### Changed

- **Dialogs, diffs and the side panels are opaque, not glass.** The command
  palette, every dialog (Commit, Confirm, Trust, Subagent, Hand off, GitHub
  install, Model Adder, Model Edit and Open workspace) and the prompt rail's
  expanded index now sit on one opaque tonal surface with a soft shadow,
  borderless recessed inputs and a banded footer, instead of a hairline edge
  and a backdrop blur. The Changes dock separates by tone rather than inner
  cut lines: segmented toggles, the diff toolbar, hunk headers, stage
  checkboxes, merge-conflict rows and the History graph share the chat's
  fills, and the dock keeps one quiet split at its outer edge. Usage and
  Extensions drop their section dividers for the same borderless cards, and
  the turn-rail flyout, work-location pills, terminal and browser headers,
  browser address bar and onboarding details follow.

- **The running Plan is a floating pill.** The checklist above the composer no
  longer takes a full card of transcript space: a pill on the composer's edge
  shows the current step and `N of M`, and clicking it opens the full list in a
  popover. Escape or an outside click closes it.

- **More of every request is read from the prompt cache.** OpenAI and ChatGPT
  plan calls carry one cache key per thread, so they reach the server that
  already holds the thread's prefix. Anthropic calls also cache the tool list
  on its own, so a saved memory or an edited `AGENTS.md` no longer resends it.
  When a long thread is compacted while its prefix is still cached, the summary
  is asked inside the thread and that history is read from cache instead of
  being sent again as a transcript. DeepSeek and Moonshot cache reads now count
  toward the cached share in Usage.

- **Settings icons.** The rail, search results, page headings and setting
  rows use bare monochrome symbols with Glitter's shared stroke weights.

- **Squircle corners in the Mac app.** Every rounded surface, from the
  composer and popovers to buttons, rows, cards and icons, now has
  Apple-style continuous corners in the installed app, not only in the
  browser preview. Circles and pill switches stay round.

- **A new Settings, rebuilt from the ground up.** Seven pages instead of
  eleven: General, Appearance, Models, Agent, Extensions, Usage and About.
  Each page is a short list of rows that say what they are and what they are
  set to; anything detailed (a provider, Run limits, Memory, Keyboard
  shortcuts, Archived threads) is one click away on its own page, with **Back**
  in the top bar. Search lands on the setting itself and highlights it. Models
  lists your providers first: open one to see its models, test them, browse its
  catalog or change its connection, and **Add a provider** is one list with a
  search. The Agent page puts approvals, safety, limits and memory together.
  Every change still saves as you make it, and **Done** (or Esc) closes
  Settings. A page you had open in an older build opens the page that now
  holds its settings.

- **Replies write themselves smoothly.** Streamed text no longer lands in
  bursts or shakes the thread. It is revealed at a steady reading pace, whole
  words at a time, each word sliding in from the left and sharpening into
  place. Three soft dots show the reply has started, and a breathing point
  follows the last word while it is written. Half-written markdown already has
  its final shape (code blocks, lists and tables no longer flicker), the thread
  glides down to new lines instead of jumping, and the thinking block folds
  away as the reply takes its place. The tokens-per-second rate now sits in the
  reply's header. In the browser preview, a reply streams like a real one.
- **No more monospace in the interface.** Labels, section headings, counts,
  paths, branch names, timestamps, prices, shortcuts, chips and inline code now
  use the interface font (and follow Appearance → Font), with tabular figures
  so numbers still line up. Monospace remains only where text must hold a
  character grid: code blocks, diffs, the file viewer, the git graph, tool
  output and the terminal.
- **Agents have names and faces.** A delegated agent is no longer "Agent"
  under the same robot. Each is named for what it was asked to do — Scout,
  Reviewer, Tester, Debugger, Builder, Designer and more — with its own icon
  and tint, a short task label ("Composer for focus traps"), and numbers when
  two share a role. The face turns a ring while the agent works, marks a
  failure, and dims when stopped; it shows in the thread, Overview and the
  transcript dialog.
- **Cleaner icons across the app.** Every line icon now draws one hairline at
  any size. Settings is a gear, the globe and panel marks are simpler, the
  command palette and browser use the same marks as the title bar, step icons
  say what happened (an eye for reading, a lightbulb for reasoning), and files
  show their type with a quiet tint in the Files tree and Overview.
- **Compact agent activity.** Each turn groups delegated agents in one
  collapsible list with shared status counts and a Transcript action on each
  row that has a saved child session.

- **One side panel instead of five.** The title bar now has three pane
  buttons — Browser, Terminal and the side panel — instead of five. The side
  panel holds **Changes**, **Files** and **Overview** as tabs. Overview
  replaces Monitor and Environment and drops what they repeated (branch,
  change counts, task status). Git Graph is now **History** in the Git actions
  menu, and the More views menu is gone. Changes has one toolbar row and a
  commit bar at its foot showing the totals. The branch picker's one field
  finds a branch or creates a new one. The panel, branch chip and pane buttons
  use borderless tonal fills.

- **Thread redesign.** Prompts and replies show their speaker, recorded time
  and message actions. Settled activity has one expandable summary. Live
  work, checklist states, run recovery and Find in thread are easier to spot.

- **Settings, redesigned page by page.** Every page now uses raised section
  cards with clear headings and 40px between sections, under a page head
  closed by a hairline. Models & providers drops the overview strip, anchor
  chips and provider pills: each provider is one card whose actions sit on a
  single row, with its models listed under its name, and Web search is a normal
  section. Safety & permissions shows protected files and tool rules as compact
  chips, with allow and deny in one card and the rule syntax behind a
  disclosure. Orchestrator puts the switch and goal on one card and moves the
  Router behind **Advanced**. The model dialog's fields have room again and its
  **Advanced settings** uses a caret. Diagnostics & about folds the About text
  into one card.
- **Usage you can read at a glance.** The page is now a summary in plain
  words (tokens used, estimated spend, share read from cache, streak) with a
  token bar that explains cached input, fresh input and output; tokens per
  day split by model; a **By model** table with turns, tokens, share and spend;
  workspaces and tools; and **Recent turns** with their model calls. The token
  flow diagram, hour grid and effort chart are gone.
- **The ongoing task's checklist stays in view.** While a turn works through a
  plan, the checklist docks above the composer, open by default, with the
  current step highlighted and kept in view; its head folds it to one line.

- **Seam, a new design system.** The whole interface is redrawn around the
  Glitter mark: matte stone surfaces (Obsidian dark, Travertine light) and one
  hairline of molten light — the seam — marking the open thread, the chosen
  row, the focused composer and a running turn. Your messages head each turn,
  set slightly larger and heavier than the agent's answer, and the agent's work
  is in mono. Primary buttons and Send are ink slabs; the
  accent is no longer a gradient fill.
- **A new home for new threads.** A new thread opens on the workspace's title
  page — its name set large, then one quiet line with its branch and changed
  files — with four one-line suggestion cards above the composer, which now
  stays docked at the bottom. The page is set entirely in the interface face,
  and the composer's status line (such as **Using ChatGPT plan**) lines up with
  the text you type.
- **The launch assembles the mark.** The start-up screen draws the seam, closes
  the two halves of the monolith around it and tracks the name in, with a bead
  of light travelling the seam while workspaces restore.
- **Conversation chrome redrawn.** The title bar gains a project selector for
  switching workspaces and groups its panel controls into one cluster; the
  sidebar marks the open thread with the seam; the composer's top edge is the
  seam, and a running turn sends a bead along it; reasoning effort reads as six
  rising notches; the model picker, autocomplete, select menus, steps (now
  stitched on a spine), receipts, the changed-files card, approval cards, the
  prompt rail (a numbered index), the terminal, the browser and the Overview
  panel all follow the new system. The chrome uses Glitter's own glyph set.

- **Browser pages are per thread.** Each thread gets its own in-app Chromium
  page, so one thread's browsing no longer takes over another's. Switching
  threads shows that thread's page, agent browser tools and approvals target the
  selected thread's page, and opening the panel no longer launches a blank page
  by itself.
- **Edit and resend branches the conversation.** Editing a message (or resending
  it) now forks the thread before that message and sends the revision in the
  fork, labelled "Edited from …" for a first message or "Fork of …" otherwise.
  The original thread keeps its history; a message with no recorded turn still
  sends as a new turn.
- **Compaction keeps permissions and open questions.** A thread summary now
  records what you approved or denied (so a denied action is not re-attempted),
  any question still waiting on you, and saved artifact paths. A summary larger
  than the model's output limit is refused rather than replacing the history,
  and the durable compaction record is versioned so a future format is reported
  instead of silently misread.
- **Shortened tool output says how to get it again.** Long threads shorten file
  pages, listings, searches and saved artifacts before command output that
  cannot be reproduced, and the newest results keep recency priority. A
  shortened result names how to recover its full text, and saved output keeps
  its artifact path at every trim rung; the stored transcript is unchanged.
- **Unknown model windows use a provisional budget.** Harness fits requests to
  an estimated 32,768-token total until a window is configured or reported.
  It says when that assumption is in use, compacts long threads when possible,
  and keeps the full transcript when a request cannot fit.
- **Stopped web calls stay stopped.** A cancelled web fetch no longer starts or
  follows a redirect after Stop, and a cancelled search does not start.
- **Suggestions and model checks respect context limits.** The Router, title
  suggestions and capability checks now use the model's context and output
  limits. Oversized requests stop before sending; an unavailable Router uses
  its existing fallback. Provider-reported limits can be learned without
  replaying streamed output or usage, and shortened tool output keeps Unicode
  characters intact.
- **Background shell output is released when no longer retained.** Expired or
  removed shells no longer leave their output held by a cleanup timer.
- **Compaction fits multilingual conversations.** The summary request now
  accounts for the model's output reserve and estimates its transcript before
  sending. It keeps the first request and recent work, marks omitted content,
  and retries once if a provider reports a smaller window. It leaves saved
  history intact if there is too little room to summarize.
- **Context fitting reserves the output it requests.** Harness sends a bounded
  reply limit to providers and accounts for it before each fitted call. Its
  request estimate also allows more room for multilingual text, code punctuation
  and provider message structure. A configured maximum can be reduced to leave
  input space, with a notice; the saved transcript remains intact.
- **Export saved thread messages as Markdown.** The thread menu saves a
  redacted message-only projection through the native save dialog. Tool output,
  reasoning, attachments and delegated conversations are omitted; the file
  asks you to review it before sharing.
- **Long threads open with less temporary memory.** Saved records are streamed
  into the thread projection. A damaged thread list is repaired from its backup
  on open when one is available, with a visible notice; saved conversations are
  left untouched.
- **Providers and models are managed together.** The panel is a connection
  manager: a rail of connected providers with ready/needs-a-model status dots,
  and the selected provider's connection settings and model list beside it. Add
  provider opens a grouped, searchable gallery (model labs, gateways, local
  servers, or a custom endpoint); each provider's form shows its Base URL, API
  format and key with a show/hide toggle. Removed providers leave the rail and
  picker at once, library edits supersede stale reads, and gateway model IDs
  retain vendor paths.
- **Models take an optional output cap.** Add model gains a Smart configuration
  switch, a Max output tokens field beside Context window, and Reset form. A cap
  you set is requested on the wire (Anthropic `max_tokens`, OpenAI
  `max_output_tokens`, gateways `max_tokens`); left open, Harness selects a
  bounded limit from the model metadata or its fallback.
- **Upgrades explain the move to a model library.** Saved model and provider
  hide choices now keep matching models out of automatic imports. Explicitly
  added models and existing threads stay unchanged. A one-time notice in
  Models & providers explains the change; if an earlier build already erased
  the choices, it asks you to review the library instead.
- **One process writes a thread at a time.** Opening or deleting a thread that
  another app or CLI process owns is refused with instructions to close it there.
  Closing waits for active work and saves before handing it off; a crashed
  writer's lease is recovered automatically.
- **Deleting a thread removes its saved conversations.** Its transcript and
  delegated child transcripts are permanently removed from the session store.
  Active work settles before deletion; failures keep the thread available to retry.
- **Undo handles larger workspaces.** Temporary baselines use copy-on-write
  clones where available; completed snapshots keep only changed files, including
  shell changes. The previous 2,000-file and 2 MiB limits are raised, with
  bounded fallbacks and changed-file limits. Read-only turns avoid copying file
  contents, and capture scans no longer hold the global Git write lock.
- **Run limits are configurable.** Settings → Permissions controls turn and
  delegated step caps, approval expiry and the transient provider retry budget.
  Higher limits permit longer unattended runs and may increase cost; exhausted
  runs still need a user to continue them. The CLI reads the same settings.
- **A thread in a worktree can run git commands.** The agent's shell in a
  worktree thread can now stage and commit: it reaches that worktree's git
  directory and the shared object store in the main repository. The main
  checkout's files and both repositories' settings, hooks and object-store
  alternates stay off limits. A fresh worktree receives no ignored files;
  reinstall in it (`npm install` works).
- **Failed model calls keep their reported usage.** Tokens reported before an
  interrupted response now count for the Orchestrator's Router as well as
  retried agent calls, so the usage ledger includes them when available.
- **Delegated runs can request tool approval.** A child run's request appears
  in its parent thread, names the run and can be allowed once or denied. Stop
  cancels a waiting request; headless runs still refuse requests they cannot ask.
- **The agent finds more installed toolchains.** GUI launches now look for
  Cargo, pyenv, rbenv, Bun and Go binaries, plus nvm's installed default Node
  version. Custom toolchain roots, active Python environments and settings such
  as `JAVA_HOME` and `GOPATH` survive both child-environment filters. Secrets and
  interpreter startup hooks remain excluded.
- **Package installs and stdio MCP launchers can use their caches.** The
  macOS sandbox now allows npm, Cargo, Gradle, Maven, Go, Bun and Yarn cache
  folders, including Cargo's cache locks and bookkeeping. Toolchain binaries,
  configuration and credentials remain outside these grants. Cache symlinks
  cannot grant access to another folder; network and approval rules still apply.
- **Search skips what `.gitignore` excludes, and says what it left out.**
  `grep` and `list_files` read the project's `.gitignore` files, tell the model
  how many paths were left out, and list files over 1 MB and binary files they
  could not search. `include_ignored` searches them anyway.
- **A pattern that backtracks can no longer freeze every thread.** `grep` runs
  in its own thread, stops after 20 seconds or when you press Stop, and says
  why. A web page built to make the text converter slow now converts in linear
  time.
- **Stop is honest.** When a command or tool outlives the wait, the thread
  stays on Stopping with a note instead of being called finished.
- **A workspace you have not trusted no longer feeds the agent its rules or
  skills.** `AGENTS.md`, `CLAUDE.md` and the folder's skills now reach the
  model only after **Trust workspace**, as the trust dialog always said; before,
  only MCP servers checked. Trusting and **Stop trusting** now take effect on
  the next message. Workspaces you had already trusted stay trusted, and a
  worktree thread is trusted while its workspace is. Your own `~/.glitter`
  rules and skills always load. In the terminal, `glitter --trust` loads a
  folder's rules and skills; `--mcp` implies it.
- **Commands that run offline can only reach this Mac.** An offline command can
  no longer look up an outside name (which could carry data out as a hostname)
  or use the Docker socket; `localhost`, local servers and the tools' own
  sockets in the workspace and temp still work. This Mac's own `.local` name
  does not resolve offline, so a test that needs it should run with the
  network. Offline commands also cannot read `~/.ssh`, GPG private keys or the
  saved threads of any workspace.
- **Bundled MCP servers run an exact version.** The Extension store's servers no
  longer launch whatever was published last, so an update changes the
  configuration and asks for approval again. Servers installed by an earlier
  build can still be removed, and installing one again moves it to the pinned
  version.
- **App Git actions skip repository hooks.** Git operations started by Glitter,
  including commit, push, pull, switching branches and creating worktrees, no
  longer run project hooks or a configured fsmonitor. Run project checks from
  the terminal when needed.
- **One Models & providers page, and a model library of exactly what you add.**
  The Models and Providers tabs are combined. The picker, new-thread defaults
  and Orchestrator role lists now offer only the models you added, each with
  the metadata you chose: context window, reasoning levels with a default, and
  image, document and video support. Adding a model suggests the provider's own
  listing and fills in what it reports; anything it leaves out you set, and
  what you set is what the model uses. Existing installs keep working: the
  models your past threads used (and your saved defaults) are added for you.
  Provider keys, custom endpoints and web search keys live on the same page as
  before; `hiddenModels` and `hiddenProviders` are retired.

### Fixed

- **The suggested next prompt follows the turn.** The "Next" chip under the
  composer now appears when a turn finishes while the thread is open, and
  leaves when the next turn starts. Before, it only updated after switching
  threads.
- **Agent startup after a local release build.** The build embeds the bridge
  checksum from the current checkout. A missing script stops packaging before
  an unusable app can be installed.
- **A running turn shows only what matters.** Tool calls, thoughts and notes fold
  into one Activity row while the agent works, instead of piling up as rows. The
  checklist, the live status line and the agent's answer carry the progress.
- **Turns that end with the Plan unfinished.** An agent that tries to end its
  turn with checklist steps still open is sent back to finish or update them,
  at most three times a turn; a stop straight after that note, such as a
  question for you, still ends the turn. A turn that ends with steps open says
  **Ended early · N steps left** with Continue instead of Done.
- **Tasks still making progress no longer stop at the step limit.** Reaching
  Steps per turn only stops a turn that stalled in its last window of steps. A
  turn that started or completed a Plan step, wrote new file content, or got a
  failing command to pass gets another window, up to 1,000 steps, with or
  without a Plan. Reads, repeated calls and edits back to earlier content do
  not count, so a looping run still stops at the limit.
- **Long plans no longer stop at the step limit mid-plan.** A turn that reaches
  its Steps per turn limit while still completing Plan steps gets the same
  number of steps again, up to 400; a turn that made no Plan progress still
  stops. The "stopped after N steps" notice now stays in view after the turn
  ends instead of being cleared with it.
- **Stale plan after Continue.** When a stopped task is continued, its unfinished
  Plan card no longer stays behind in the thread beside the new live plan.
  Finished plans remain as history.
- **Continue restores checklist progress.** The new turn starts from saved
  checklist rows, including after reopening the app. A turn that makes
  checklist progress can still reconcile its steps at the step limit, and a
  final checklist update leaves room for the agent to report its result.
- **Browser verification.** Glitter can use Chromium from existing Playwright
  caches and shows setup guidance when it cannot find a browser. The pane starts
  streaming as soon as its first page opens. Workspace removal closes its draft
  and thread pages. Build delegates can test in their parent thread, and agents
  can set a fixed viewport and see HTTP status in navigation results.

- Edited messages and their attachments follow their fork if the user switches threads during resend.
- Turning off diagnostics preserves the configured rules. Hook and diagnostics changes reach the running agent when saved. After reconnecting, Glitter reapplies hooks, diagnostics and fallback models.
- The CLI checks the modification stamp of its default settings file before rereading it.
- A settings file that cannot be read or parsed no longer stops `glitter` or
  `glitter acp` from starting: the command runs on the default policy, says so,
  and picks up a repaired file at the next checkpoint.
- A settings reload that fails to apply can no longer leave an approval
  undecided; the previous policy stays in force and the next change is retried.

- **CLI trust and workspace rules no longer cross roots.** `--trust`/`--mcp`
  bind only to the folder named by `-C` (or the process folder). Resuming a
  thread stored in another workspace — or opening one from an editor over ACP —
  now starts untrusted with MCP off and uses only that workspace's saved rules.
  App-managed worktrees still inherit their source workspace's rules and trust.
- **Live settings changes reach a running CLI.** `glitter` and `glitter acp`
  reapply saved rules, protected paths, limits, hooks, diagnostics and fallbacks
  before a resume, a send and an approval, so a deny added while an approval
  card is open is enforced by the final guard. Settings and the CLI now share
  one normalizer; malformed updates keep the previous policy and report what was
  skipped.
- A thread's ⋯ menu near the top or foot of the sidebar no longer runs under
  the list's edge; it opens toward the side with more room and scrolls inside
  itself.
- A message's time stays on the message's edge instead of sitting after its
  hidden hover actions.

- **Invalid ACP approval replies deny the tool without closing the session.**
  A reply must select an offered choice. Unrecognized replies no longer stop
  the ACP subprocess.
- **ACP streams complete replies and keeps approvals with their tool calls.**
  Editors receive every text and thought chunk, and the approval and final
  status refer to the same visible tool call. The handshake no longer
  advertises session listing before it is supported.
- **Approval expiry reports the configured timeout.** The tool result names
  the timeout set when the approval appeared, even if the setting changes
  while the approval is pending.
- **Legacy MCP SSE stays connected and cleans up finished calls.** The opening
  timeout no longer disconnects an established stream. Direct replies, HTTP
  failures, and timeouts no longer leave unused reply timers or turn listeners.
- **Switching providers mid-thread.** Tool-call ids from another provider that
  fall outside a conservative safe shape are rewritten at the wire boundary,
  with each result following its call, so a strict provider no longer rejects
  history minted elsewhere. Already-safe ids are untouched, keeping prompt-cache
  prefixes stable.
- **Binary and non-UTF-8 files are no longer damaged by edits.** The agent
  refuses to read, edit or overwrite a file that is not valid UTF-8, is binary,
  or is over 8 MB, and says how to proceed. Files with Windows line endings take
  multi-line edits and keep their endings.
- **A command ends when its shell does.** `sleep 60 &` no longer holds the call
  for a minute, a timeout or Stop ends the call in seconds even when a child has
  left the process group, and those children are stopped. Background shells are
  stopped if the app's agent process is killed, and finished ones are forgotten.
- **One failed save no longer ends every thread.** A full disk or a locked index
  is a warning on the thread it belongs to; a turn that cannot start is marked
  failed instead of leaving the thread busy; a turn that finishes always tells
  the app.
- **Provider errors are told apart.** An overloaded or rate-limited reply
  retries, with the wait the provider asks for up to two minutes; a rejected
  request, a refusal or an exhausted quota fails at once instead of burning the
  retry budget. A provider that never answers times out after a minute, and an
  endless event is refused.
- **A reply cut off by an error is no longer saved as finished or shown twice.**
  It is marked cut off, or replaced when the call is retried. A compaction after
  a restart no longer overwrites an earlier one's row.
- **Damage is reported, not hidden.** Unreadable entries in a thread's log are
  named when it opens, and a damaged thread list is restored from its last good
  copy with a notice instead of locking every thread.
- **MCP servers recover.** A server that exits is started again on its next
  call, up to three times; one whose tools collide with another's is left out
  alone instead of disabling every MCP tool.
- **Holding ⌘Y no longer approves the next card unseen.** A held key does not
  repeat a decision, and an approval shortcut waits until its card has been in
  view for a moment; a deny is never delayed.
- **Withdrawing MCP approval no longer untrusts the workspace.** The workspace's
  rules and skills keep loading; only its MCP servers stop.
- **The app's Git no longer runs what a repository plants in its settings.**
  Filter and diff drivers defined in a repository's own `.git/config` are not
  run by Glitter's Git views, review, staging, commit, branch switching or
  worktrees, including the background refresh. Push, pull and pull requests
  are refused, with the setting named and how to remove it, when the repository
  redirects its remote or sets its own SSH command, proxy or credential helper;
  a commit is refused when it sets its own signing program. Your global Git
  settings, Git LFS included, still apply. Repository-only filters such as
  `git-crypt` are not applied in Glitter's views.
- **Protected files ask before every agent change, in every mode.** Agent
  edits to `AGENTS.md`, `CLAUDE.md`, `.glitter/`, `.agents/`, `.env` files,
  `.envrc` and key files now ask each time, Full access included, and the
  approval covers that one change only. The agent's commands cannot write
  them at all. Edit the list under Settings → Permissions → Protected files.
  Full access's description now reads "Asks only before changing protected
  files."
- **Read rules.** A `Read(path)` rule in Never allow keeps the agent's read
  and search tools out of a file or folder, such as `Read(.env)`.
- **The agent can no longer change Git's own settings or hooks.** Its shell
  cannot write `.git/config`, `.git/hooks`, `commondir` or the `.git` entry
  itself, and its file tools refuse anything inside `.git`. `git add` and
  `git commit` still work; run `git init`, `git config` and `git remote add`
  yourself.
- **Deny rules hold against paths, wrappers, Git options and case.**
  `Bash(git push *)` now also refuses `/usr/bin/git push`, `env git push`,
  `command git push`, `sudo -u root git push`, `git -C . push`, `xargs git` and
  `GIT push`, and `Edit(.env)` refuses `.ENV` on case-insensitive disks. Edit
  grants compare paths the same way.
- **More files that run code are never opened with their default app.**
  `.terminal`, `.tool`, `.fileloc`, `.webloc`, `.inetloc`, `.jar`, installer
  packages, preference panes, configuration profiles, Shortcuts and screen
  savers join `.app` and `.command`; they still open in a chosen editor.
- **Sandbox startup errors fail closed.** If starting the sandbox throws, the
  requested command is refused instead of being retried without isolation.
- **Risky Git commands remain detectable after global options.** Force pushes,
  destructive resets and other classified actions are checked even when flags
  such as `-C` or `-c` precede the Git subcommand.
- **Threads from the app and the terminal no longer overwrite each other.**
  The thread index is re-read when another process changes it and is written
  under a lock, so a thread created in one is never dropped by the other.
- **Unknown context windows are learned, not a dead end.** A model whose window
  no catalog row or family table knows (a custom endpoint's model, for
  instance) no longer loses its turn on the first overflow. The provider's own
  rejection states the limit; the harness adopts it for the retry and every
  later call — fitting, auto-compaction and the context meter included. A
  rejection that states no number gets one speculative refit against half the
  estimated request before the failure stands. A listed window is no longer
  announced as unknown, and the once-per-model notice remains for genuinely
  unknown windows.
- **Context and image requests fail safely.** A model call no longer starts if
  the system prompt and tool definitions already fill its context budget.
  Overflow retries keep their fixed prompt budget, and replayed reasoning and
  tool-call signatures count toward the estimate. Ordinary lossy and lossless
  WebP attachments pass image admission; empty or malformed base64 images are
  rejected before a provider call.
- **Evaluation reports preserve cache accounting and identify their source.**
  Orchestrator comparisons price cache reads and writes separately and mark
  unknown cache charges as partial. Reports retain the cache breakdown, role
  assignments, effort levels, source revision and source/corpus hashes.
  Fixtures use an empty personal configuration so local instructions, skills
  and MCP servers cannot change their setup. Rate limits, billing blocks and
  credential failures now stop the batch, preserve completed evidence and mark
  remaining cases skipped with the reason; comparisons display error counts.
- **Plan and Ask protect shell permissions.** The built-in agent no longer
  assumes shell commands are safe from their names: Ask requests approval in
  the built-in agent and for commands reported by Muse or ACP agents. Plan
  refuses shell and MCP calls and does not start MCP servers for the turn.
  Thread grants no longer let unrelated commands or redirects ride along.
- **Incomplete replies and summaries stay incomplete.** Provider context-limit
  stops cannot execute truncated tool calls or replace a history with a partial
  summary. A cut-off final reply is reported as incomplete.
- **Thread recovery preserves work.** Compaction budgets recent progress after
  shortening a long opening request and commits the summary before changing the
  live history. Missing or damaged session indexes now stop with a recovery
  error instead of hiding logs and overwriting the index.
- **Interrupted tool calls recover truthfully.** When a crash leaves tool calls
  without results, reopening the thread records the interruption once and tells
  you nothing was replayed. A declared read-only call (read, list, search, skill)
  is marked safe to retry; edits, shell, MCP and delegated calls keep an unknown
  outcome the model must check before retrying. A pending question's calls wait
  for its answer instead of being repaired. A turn that was still running is
  not started again. A call that was waiting for approval is marked as not run,
  and that approval is not kept. Open stream items are closed in the log.
  Continue on an interrupted Harness turn starts from those recorded results
  and does not ask for unknown work to be repeated. Leave stopped sends nothing.
  A delegated task that was already started keeps its child and its permission
  mode; an MCP call that started stays outcome unknown. A compaction that is
  still running is recorded, so a crash does not look like a finished summary.
- **Unsupported images are refused before a model call.** An attachment must
  be a PNG, JPEG, GIF, or WebP within 10 MB and 8000 pixels on a side, and a
  model that does not accept images is told so before the request is sent.
  Approved tool arguments are left unchanged.
- **Retries honor Retry-After, and missing capabilities stay visible.** A
  rate limit waits for the provider's delay, capped at 20 seconds, and does
  not run tools again. A model with an unknown context window, or without
  tools or images, is named on the turn and is not replaced by another model.
  The model list says Context unknown when no window is known. Cache
  breakpoints are sent only on the Anthropic wire.
- **Model information and estimates retain unknowns.** Listed input limits
  are honoured; unknown prices no longer become free output. Cache reads and
  writes are counted separately, and an unpriced or ambiguous cache leg makes
  an estimate partial. Approval and extension copy now matches the decision.
- **Grok threads list newly released models.** An open Grok session names only
  the models the CLI knew when it started, so a newer release (Grok 4.7 in an
  older thread) never reached the picker. The picker now takes the live catalog
  and uses the session only to mark the active row.
- **Settings and Orchestrator menus honour Models switches.** The default-model,
  suggestion-model and Orchestrator role lists no longer offer a provider or
  model switched off in Settings → Models (Kilo, for one). A saved role model
  that is switched off stays visible as the current choice, labelled as off.
- **Orchestrator image turns reach the Lead.** A staged Lead plan, its read
  stage and the Lead review now receive the request images; the Builder's
  neutral session sees only the attachment count and works from the written
  plan. An image turn now requires a vision-capable role, so a text-only Lead
  stops with a clear message instead of planning without the image.
- **Models are told which model is serving the call.** Each request's system
  prompt now names the model and provider for that call, so an identity question
  is answered from the request instead of the model's training prior; a routed
  turn names the model that actually serves each stage. The line rides in the
  uncached half, so the cacheable prefix is unchanged.
- **Manual model picks leave Orchestrator.** Choosing a model, including the
  already-selected one, restores manual controls for the thread or draft without
  changing the new-thread default. Settings goal choices now show their summaries.
- **OpenRouter models use their own effort levels.** A model that publishes
  supported efforts (Kimi K3.1 Pro, for one) now offers Max and only the levels
  it accepts, instead of a fixed None to Extra high list. The selected level is
  validated against that per-model list before it reaches the request.
- **Narrow Inspector Back controls stay clickable.** Between 681–1000px, the
  sidebar resize grab zone no longer covers Back to changes in full-width
  Environment, Git Graph, Files, Monitor or scoped-diff views.
- **Context fitting no longer presents an unfittable request as shortened to
  fit.** Fitting distinguishes genuine fits, unfittable requests and unknown
  windows. An unfittable follow-up stops before another provider call, preserves
  the full transcript, and suggests a new thread or a model with a larger
  context window; unknown windows remain untrimmed and unannounced.
- **MCP protocol input is bounded before buffering.** Stdio frames and HTTP
  JSON, error and SSE responses have a 1 MiB ceiling. Oversized traffic fails
  closed without exposing a partial tool generation, and an offending stdio
  server is terminated rather than left running.
- **Image previews keep keyboard focus inside a native modal.** The close button
  receives initial focus, Escape dismisses the preview, and closing returns focus
  to the image that opened it.
- **MCP startup consent can be reviewed and changed.** Settings → Extensions
  shows redacted workspace configuration before approval, keeps it disabled or
  revokes it, and binds approval to the reviewed digest. Changed files and stale
  approvals fail closed instead of starting an unreviewed server.
- **Connected providers load their models.** Harness reads the native credential
  payload rather than treating the whole bridge request as the credential map,
  so built-in and custom providers reach model discovery and the composer.
- **Models reports the right setup problem.** Harness provider guidance no longer
  turns into a Muse sign-in and draft warning, and third-party catalogs stay out
  of the model library until isolation consent is active.
- **Allow once reaches the agent that owns the approval.** Harness decisions now
  route by live approval ownership after native validation strips `sessionId`,
  instead of falling through to Muse and leaving the tool call waiting.

### Added

- **The `glitter` command.** Run the Harness agent in a terminal: `glitter`
  chats in the current folder and asks before risky steps, and `glitter -p`
  runs one prompt and prints text, JSON or a JSON event stream. It uses the
  app's provider keys, model library, defaults, permission rules and threads,
  so a thread moves between the terminal and the app. The app now ships the
  CLI, and `npm run install:cli` puts a `glitter` launcher on your PATH that
  runs it with the app's bundled Node. Environment keys override saved ones,
  and `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` select a proxy.
- **Plugins from GitHub.** Settings → Extensions has Discover, Installed and
  Sources, and **Add from GitHub**: paste a repository link and Glitter fetches
  it, shows what it holds — skills, commands, MCP servers with their command
  lines, and the parts the built-in agent does not run — and installs only the
  parts you keep checked. Claude Code and Codex plugins, plugin marketplaces and
  plain skill repositories are all read. A marketplace is added as a source,
  and its plugins list in Discover beside the bundled store, with paging,
  search and a source filter. Installed plugins can be turned off without
  losing their files, updated from newer commits, and removed, which takes back
  only what was installed.
- **Thumbnails for every extension.** A plugin shows its own logo or its
  owner's GitHub avatar; a marketplace listing carries its source's avatar in
  the corner; everything else gets a tinted tile chosen from its name and
  category, from a much larger set of icons.

- **A bounded Harness evaluation runner.** Maintainers can exercise synthetic
  coding fixtures with an explicitly selected model and record sanitized
  results, while unobserved provider behavior remains unclaimed.
- **Persistent rules for the built-in agent.** Settings → Permissions has allow
  and deny lists for commands, web calls and MCP tools, plus denies for edits.
  They apply across built-in agent threads, report rules they cannot use, and
  recheck denies before a waiting tool starts. Edit rules cover built-in edit
  tools; shell commands can still change those paths, and commands executed
  indirectly by other programs are not inspected.
- **Google Sans joins the interface font choices.** The bundled variable face is
  compiled into the app, so it works offline and looks the same on every Mac; it
  sits beside Inter in Settings → Theme, and a retired or unknown saved value
  still falls back to System.
- **Context compaction for the built-in agent.** Long histories can be
  summarized automatically or with `/compact` and the context card. The
  latest request and its images survive compaction and thread reopening; the
  full transcript stays available. Pending questions and plans are protected,
  and a failed or cancelled summary leaves model history intact.
- **The built-in agent can fetch and search the web.** `web_fetch` reads one
  http(s) page as bounded, paged text, and `web_search` is offered only once a
  search key is saved. Settings → Providers gains a **Web search** card for
  Tavily, Brave Search and Exa; the first key saved is the one used, and a key
  only ever goes to its own provider. Both meet the permission policy as web
  calls — a fetch asks per origin in Ask and Auto, a search asks in Ask — and
  every page is labelled untrusted evidence, never instructions.

- **Settings gains an Orchestrator page.** Assign a Lead, Builder and Small-task
  model from any connected provider, choose a cost, balanced or output goal, and
  see which providers receive prompts and code. Small-task follows the Builder
  and Router follows Small-task until given their own models. It is off by
  default and applies only to built-in agent threads.
- **Built-in agent threads route each turn while Orchestrator is on.** A thread
  started with the toggle enabled receives the goal and role models, and every
  turn runs the no-model pre-route rules, one bounded tool-less Router call for
  open prompts and the policy floors before the decided stage runs. The
  decision is emitted to the app and saved with the session; an invalid or
  unreachable Router falls back to Lead-guided without a retry, and manual model
  and effort changes are refused on these threads.
- **Lead-guided turns run as a staged Lead plan and Builder build.** The Lead
  writes a validated plan from a bounded neutral thread brief, retrying once
  when the plan is rejected; the Builder executes it with tools; the app
  assembles a build report from the edits and checks the Builder actually
  produced; and the Lead reviews high-risk work in every goal and other
  non-trivial work in Output, with one repair and a re-review in Output. A
  Builder provider error or step limit lets the Lead take over in Balanced and
  Output, a plan rejected twice falls back to a Lead-only turn, and the route
  records each stage, its model and its effective effort. Plan and review calls
  stay out of the thread's model history.
- **The Builder can ask the Lead, and a stuck build gets one automatic consult.**
  Within the goal's consult budget, the Builder calls `ask_lead` with a question
  and the smallest relevant excerpt and receives the Lead's answer as a tool
  result. The app also consults the Lead when it detects the same check failing
  twice after edits, a file edited back to an earlier version, or a near-limit
  build with edits and no passing check; the guidance reaches the Builder as a
  user message. Consults are recorded on the route with their model and
  effective effort, and an exhausted budget returns a clear refusal instead of
  another paid call.
- **A stuck Builder is detected earlier and can ask again after new guidance.**
  Beyond a check failing twice and an edit reverting, the app consults the Lead
  when the Builder repeats the same tool call with identical arguments, the same
  edit fails twice, no new file is touched for several steps, or the plan's
  checks still fail near the step limit. The Lead sees the last bounded failure
  lines and the edited paths. Each signal consults once; only another occurrence
  after guidance may ask again, within the goal's budget.
- **A staged turn shows its plan, report and review in the thread.** The
  completed receipt gains one quiet route-facts line naming the Lead plan and
  Builder, the consults spent, any takeover and the reviewer, with the same
  facts on hover. The Lead plan, build report, review notes and automatic
  guidance are durable trajectory steps, and the route references the plan,
  latest build report and latest review so a reopened thread keeps them.
- **A staged Plan-mode turn reviews the Lead plan before building.** The
  validated plan opens the existing plan-review card; approving it turns Plan
  mode off and the next turn builds that plan without a second Lead plan call,
  while feedback revises the plan in Plan mode. A pending or just-approved plan
  survives reopening the thread.
- **Lead reviews see the actual patch.** A staged build's review report now
  carries a bounded hunk for each edited file, while the trajectory keeps the
  short summary, diff stat and checks.
- **Orchestrator roles keep their own sessions.** The Lead remembers plans,
  build reports, reviews and consult answers across turns; each plan's Builder
  starts fresh with the plan and a bounded neutral transcript, resumes after a
  Builder question or a restart, and resets when its model changes. Staged turns
  keep only neutral user and final-answer messages in the thread.
- **The composer runs an Orchestrator thread, with a shape per message.**
  Built-in agent threads get an Orchestrator switch in the model picker, which
  applies the saved roles to the live session and restores the previous model
  and effort when switched off. While it is on, the chip reads Orchestrator and
  the effort control becomes the goal control. Its menu also queues Auto, Small,
  Builder, Lead-guided or Lead only for the next message; a delivered send
  returns the control to Auto, a steer leaves the shape queued, and a goal pick
  leaves it alone.
- **A routed turn says how it ran.** The live status line and the completed
  turn's receipt name the route shape, mark a floor that raised the per-message
  shape and a fallback, with the reason on hover, report the calls and models
  behind the turn, and show the model that executed it; the single-model cost
  estimate is left out because the turn spans roles. Routes are saved with their
  turn and restored when a thread is reopened, and each call in Usage's
  trajectory carries its role tag.
- **Orchestrator role models are checked before they are trusted.** Assigning a
  model runs its role's fixed check — a scratch-directory tool edit for the
  Builder and Small-task, plan JSON for the Lead, strict router JSON for the
  Router — and caches the answer per role and model. Each picker shows **Ready**
  or **Not supported** with the reason, and an icon button runs the check again.
  An inherited Small-task shows the Builder's result; the Router is checked when
  Advanced opens.
- **The inspector gains an Environment view.** Collapsible cards bring the local
  workspace, reported context usage, real MCP connectors, saved tool outputs and
  the current local Browser server into one place. Output rows open in Files,
  connector management opens Extensions, and unavailable remote control is
  labelled Local only rather than given a non-functional switch.
- **Environment now handles Git workflows.** The branch and change totals link
  to a shared Commit or push dialog with optional unstaged files and automatic
  message drafting, and Git Graph shows bounded branch topology and history in
  the inspector. Commit and push actions use the active workspace or worktree.
- **Thread menus expose support and path actions.** Mark threads unread or read,
  open their worktree in Finder, copy its path or session ID, and open the app
  config or a pre-filled GitHub issue draft. Harness threads also copy their
  canonical JSONL task-log path; every thread can copy the app-log path. View
  model trajectory jumps to Usage and filters only its model-call list to that
  thread, with a View all threads reset. Manual unread state persists.
- **The built-in agent can verify web UI in a shared Browser panel.** Open a local
  dev server or another http(s) page beside the thread, then navigate, inspect
  AI accessibility refs and console errors, click, fill forms, scroll and capture
  model-visible screenshots. The same fresh Chromium page is visible and
  controllable in the app, with per-origin approvals, workspace-scoped lifecycle,
  a 5 fps live view and no access to your normal browser profile.
- **Appearance gains display, motion and density controls.** A native Interface
  zoom stepper shows the current percentage and resets to 100%, sharing the View
  menu's saved zoom. Reduce interface motion pauses CSS, canvas and terminal
  animation while always honoring the macOS accessibility preference. Sidebar
  row density offers Standard, Comfortable and Compact spacing without changing
  the icon grid.
- **The sidebar foot has a profile menu.** The signed-in Muse name or email
  appears beside an initial avatar, with a local Profile fallback. Its upward
  menu opens App theme, Usage stats, Commands & shortcuts, or Settings, and
  offers Sign out of Muse only while authenticated. Usage and Settings remain
  direct icon buttons beside it.
- **Token speed works with every agent.** The live status and completed-turn
  receipt show an estimated `tok/s` rate measured from reply and reasoning text
  streamed to the app. It is calculated locally and does not depend on provider
  or CLI usage reports.
- **The interface face is a choice.** Appearance → Font offers System (SF Pro,
  the default), Inter, Helvetica, Avenir, Gill Sans and Futura. Inter is bundled
  locally and never requested from a remote service; the other optional faces
  ship with macOS. The New York serif choice is removed, and saved selections
  fall back to System. Each name in the menu is drawn in that face. The choice
  covers the whole interface; code, diffs and the terminal keep their monospace
  face.
- **Dark mode comes in three depths.** Appearance → Interface theme gains a
  **Dark intensity** picker — Subtle (Graphite, the surface ladder lifted one
  rung), Mid (Smoke, the previous and default look) and Pure black (true black,
  at home on OLED). It applies whenever the interface is dark, including the
  dark half of System, and the Dark choice tile previews the chosen depth.
- **Custom endpoints are named, typed and unlimited.** Settings → Providers
  gains **Add a custom endpoint**: it asks for a name, whether the API is
  OpenAI-compatible (Chat Completions) or Anthropic (Messages), the address,
  and a key that may stay empty for a server that needs none. Any number of
  them can be added, each with its own row (edit, replace, remove), its own
  mark made from its initials, and its own models in the picker under its own
  name. The native keychain mints each endpoint's id, and a pre-rename
  install's single saved endpoint is carried over as "Custom endpoint".
- The composer never calls the built-in agent by its code name: before a model
  resolves, its placeholder names the connected provider ("Ask Anthropic to…",
  or a custom endpoint by the name you gave it), and with nothing connected it
  says "the built-in agent".

### Changed

- **Glitter uses its own Harness.** The Muse and ACP agent integrations and
  their connection settings have been removed. Existing CLI histories stay in
  their original storage, and retired keychain entries are retained. Harness
  threads do not yet support the removed agents' fork and export actions. A
  previously disabled shell keeps the Terminal pane disabled; its switch is in
  Settings → Permissions and does not change agent command permissions.
- **Reasoning effort is available for every provider.** The picker no longer
  hides when a model reports no levels: a model without declared effort falls
  back to the default vocabulary, and the default effort setting is used when
  the model names none. A model that does publish levels still wins.
- **Title-bar pane controls are icon-only.** Browser, Terminal and Changes keep
  their names in tooltips, while new direct Files and Monitor icons open those
  inspector views without a menu. Clicking another view switches to it, clicking
  the active view closes it, and only the current view appears pressed.
  Environment remains available under More views.
- **Glitter's identity uses the Obsidian Monolith artwork.** The new faceted
  mark, source concepts and regenerated native icons replace the previous
  geometric G and spark across the app and website.
- **macOS releases include a DMG and full third-party license texts.** CI now
  verifies the downloaded application archive, including a native launch, and
  the website's setup and platform guidance matches the built-in Harness.
- **Settings is a precise, Cursor-style desktop page.** A fixed 240px category
  rail and opaque, neutral reading surface replace the sidebar-derived glass
  shell. Compact navigation, 22px page titles, transparent bordered cards,
  32px inputs, compact switches, flatter buttons and segmented controls now share
  one visual rhythm across every page, including Providers, Extensions and
  Usage. Portaled menus match only while Settings is open, and narrow windows
  keep the same hierarchy with horizontal categories and wrapping rows.
- An active plan now automatically floats as a centered **Plan** pill above the
  composer, with no pinning step. The pill is the popup's only disclosure control;
  its static checklist opens above-right and closes completely with the pill.
  Finishing the turn returns the plan to its place in the thread.
- The terminal opens in a right-hand side panel beside the thread instead of
  taking vertical space above the composer. Terminal and Changes share that
  panel space, so opening one switches away from the other.
- **Changes is one quiet review surface.** The four-tab strip is gone: Diff is
  a detail view with Back to changes, Files and Monitor have direct title-bar
  icons, and Environment lives in the More views menu. Scope selection is
  available from the Changes list, remote Git operations sit in one Git actions
  menu, and file rows are single-line and
  dense, with repeated Modified labels removed. Stage, commit, discard, review
  scopes, file navigation, and line comments keep their existing behavior.
- **Permissions are three modes, and they belong to the app.** The composer
  offers Ask, Auto and Full access for every agent and model, each with a
  one-line description. Ask lets edits run and asks for commands. Auto runs
  ordinary work and still asks when a command looks risky. Full access asks
  for nothing. A thread already set to Read only keeps that until it is
  changed. The choice is no longer a different list per provider. Each
  description stays on one line.
- **The timeline is a flat, quiet work stream.** Top-level work and the answer
  share the conversation edge; only expanded children indent. Each step has
  one small monochrome mark instead of separate outcome and tinted kind
  icons, and routine rows no longer repeat durations or success checks. A note
  between steps is a caret and one quiet line until opened, including the
  newest note of a running turn; its full text stays smaller than the answer.
  A group is a bare-caret row too — **Ran 4 tools**, with thoughts counted in
  that title, or **2 thoughts** when it was only reasoning — and stays closed
  while running and when a step failed. Expanded steps sit inline without a
  rail or nested scrolling pane. Plans and agent sections are transparent,
  errors and receipts are unboxed, context compaction is a quiet text seam,
  and the answer remains the only full-strength prose. Turns no longer wear a
  provider mark.
- **The sidebar is rebuilt around projects.** Each workspace is a folder row
  with its threads under it; the folder in view opens on its own, others open
  from their caret and stay open beside it, and a closed folder flags a thread
  that needs you or is still running. Every row sits on one grid, so icons,
  folders and agent marks share a column and every name and title starts on
  one line: a thread wears its agent's mark (the Harness H, the Muse spark)
  in that column, and its state — running spinner, failed, unread — rides at
  the row's end beside the time, where a running thread shows its spinner in
  place of the time. Thread lists keep their order instead of reshuffling into
  sections, and a list longer than ten folds after eight behind **Show N
  more**, keeping the open thread and live work in place. While an approval
  or a question waits anywhere, one **N threads need you** row under New
  thread opens each in turn. A workspace's ⋯ menu holds Show in Finder, Open
  in your editor, Copy path, Trust workspace… and Remove from sidebar, which
  is no longer a bare button beside New thread. The dashed Open workspace row
  and the Threads · {workspace} label are gone: Open workspace and Archived
  threads sit on the Workspaces label. The foot is a labelled **Settings** row
  with today's tokens at its end; clicking them opens the Usage page directly
  instead of a small Today card. Thread rows drop the agent mark into their
  trailing meta, and a running thread's title takes the empty time slot. A
  search spans every workspace and opens each folder with a match for that
  search only. Derived titles drop attachment markers such as "[Image #1]" so
  they start at real words.
- **A finished turn closes with one quiet line**: it starts on the content
  column with a success check leading Done, sits level with the changed-files
  card below it, then time, tokens, cost and the model, dot-separated in one
  tone, with Undo and Fork here at the end. The rule above it, the divider after
  Done and the clock icon are gone.
  The strip no longer explains why Undo is missing ("Undo is unavailable: a
  workspace file exceeds 2 MiB") — Undo shows when it can run, and only a
  failed Undo or Reapply gets a line. An undone turn reads **Undone**.
- A finished turn whose agent reports no per-turn usage shows the **summed step
  time, marked ~**, in its Done strip instead of an empty metrics row.
- The **Usage page** reads at a glance: the stat strip leads with total tokens
  beside iconed stats for the peak day, longest turn and streaks; the year map
  carries its month labels above the grid, a Less/More level legend, and a
  heading that names the busiest day; and the trend's Last 7 / Last 30 days
  control lives in the trend card's head instead of a floating row between
  cards.
- **The Usage page answers on hover and keeps its actions at the top.** A day
  in the activity map shows its date and tokens the moment the pointer lands,
  and each trend legend entry names the full model and the tokens behind it,
  both replacing the native title's delay. Refresh and Clear history move from
  the foot of the page to the top right, level with the heading.
- **A finished turn's changed files form a review card** on the content
  column: **Changed 3 files** with a **Review** action that opens the Changes
  pane, then up to three file rows with their directories; **Show 2 more
  files** reveals the rest and each row opens its diff. The card reports paths
  and a count, never invented line statistics.
- **The live status is one quiet row.** One Orb or agent mark, the current
  action, and subdued elapsed/token facts replace the second action icon,
  accent tile, shimmering label, and pulsing dots. Its dropdown keeps the same
  step rows and streamed thought, and a **Context compacted** seam is not
  repeated there as a step. Timeline completion and settle pop animations are
  gone; reduced-motion behavior is unchanged.

### Added

- Usage motion, disabled under reduced motion: the year of activity cells
  settles in one left-to-right sweep on first paint, the trend lines draw
  themselves in, the donut fades up, the stat values count up and the provider
  share grows from nothing — changing range or grain repaints colour without
  replaying the motion.
- Settings → Models has a **model library**: every provider's models, each with
  a switch that keeps it in or out of the composer's model picker, so a
  provider with hundreds of models can show the two you use. A model a thread is
  already on stays in its picker. Models the built-in agent calls directly have
  a **Test** button, which sends one word and shows how long the reply took —
  or why it failed — so a busy or retired model shows up before you rely on
  it. Test shown runs the whole list, two at a time. Search covers every
  provider, and a provider with many models has its own search. A switch on
  each provider turns it off altogether: it leaves the model picker, and comes
  back with the models you had chosen.
- Skills, plugins and MCP servers have **thumbnails**: a tinted tile with an
  icon for what each one does, in the Store and in the installed lists.
- A built-in agent, **Harness**, that works without any agent CLI installed.
  Add your own key in Settings → Providers (Anthropic, OpenAI, Google Gemini,
  OpenRouter, xAI, DeepSeek, Groq, Mistral, NVIDIA NIM, a custom
  OpenAI-compatible endpoint, or Ollama and LM Studio on this Mac) and its
  models appear in the composer. Each hosted provider's key form links to the
  page where you create a key. It reads, searches and edits files in the workspace and runs
  commands under the OS sandbox, follows the permission modes and Plan mode,
  asks through the usual approval cards, and keeps its threads on this Mac.
  Keys stay in the keychain and are sent only to their provider.
- Plan mode ends with your approval. When Harness has a plan, it shows it in
  a review card: Approve and build turns Plan mode off and carries it out, Send
  feedback keeps planning with your notes, and Keep planning closes the review.
- Harness can ask you questions. When it needs your decision it shows a
  question card with the likely answers and stops; your answer, an explanation
  or a decline lets it continue. An open question stays after a restart, and
  sending a new message instead moves on without it.
- Harness has skills. Put a folder with a `SKILL.md` (a `name` and a
  `description` in its frontmatter) in `.agents/skills` or `.glitter/skills`,
  in the workspace or in your home folder. Harness sees the list each turn,
  loads a skill when a request matches it, and runs one when you type
  `/name`. Extensions and the composer's slash menu list them.
- Harness approvals name what they allow. "Allow in thread" now covers what
  you pick on the card: this exact command, a command prefix such as
  `git push …`, every command of one program, one file, a folder, or the
  workspace. Before, one click allowed every command, or every edit, for the
  rest of the thread.
- Harness runs known read-only commands (`ls`, `git status`, `git diff`,
  `rg`, `cat` inside the workspace…) without asking, in every permission mode,
  Plan mode included.
- Harness never runs a command that would format a disk or delete the root or
  home folder, in any permission mode. Risky commands, such as `rm -r`,
  `git push --force`, `git reset --hard` or piping a download into a shell, can
  only be allowed once, and the card says why.
- Harness has an **Autonomous** permission mode, between Auto-review and
  Unrestricted. Edits and ordinary commands run without asking; a risky
  command such as `rm -r`, `git push --force`, `git reset --hard` or a download
  piped into a shell still asks every time, with allow once or deny. Commands
  that are never allowed stay blocked. The mode is Harness-only and is not a
  saved default; a thread switched to Muse falls back to Auto-review.
- When a Harness approval expires, the agent is told it expired, not that you
  denied it.
- Settings → Usage has a Trajectory section: each model call behind your recent
  Harness turns, with its input and output tokens, how long it took, why it
  stopped and which attempt landed when one was retried. Other agents report
  totals only, so their turns do not appear. Per-call detail is kept for the
  newest 25 recorded turns; older ones keep their totals.
- Harness can use **MCP servers**, and you can add and remove them in
  Extensions → MCP. Choose Workspace or Home, a name, and stdio (command,
  arguments, environment) or streamable HTTP (URL, headers). They are written
  to `.glitter/mcp.json`; environment and header values are write-only and are
  never shown again, so the list shows only their names. Editing the file by
  hand still works. Their tools appear as `mcp__server__tool`, ask before they
  run unless a thread grant names that tool or server, and are discovered on
  demand so their schemas do not fill every request. Extensions → MCP shows
  what the harness connected, its transport and tool count, any sync error, and
  Refresh. A server the parser refuses is listed with what is wrong and can be
  removed. A broken refresh retires the old set until valid configuration is
  restored; removing the last one removes its tools.
- Harness can **delegate**. Its `task` tool runs a child agent in a separate,
  hidden session with a narrower tool set, a 24-step cap and an optional model,
  and reports back as a Subagent card with the job, status, duration and token
  count. The child inherits the parent's permission mode and Plan mode, cannot
  ask you for approval (such a call is refused, not left waiting), cannot
  delegate more than two levels deep, and cannot widen its scope when resumed.
  Its Transcript button opens the child's read-only transcript.
- Settings → Diagnostics → Copy diagnostics now includes the app version,
  operating system and architecture, and the last 200 redacted lines from the
  app log. If the log cannot be read, the rest of the diagnostics are still
  copied.
- **Cline CLI** can be driven as an agent. Install it with `npm i -g cline`,
  sign in with `cline auth`, then turn it on in Settings → Agents. Glitter
  starts it in ACP mode, shows its messages, tool calls and approval prompts,
  and keeps its sessions on this Mac. Like every other third-party agent it is
  off until you enable it and agree to run it outside the OS sandbox.
- **Cline API** can be a Harness provider. Add a Cline API key in Settings →
  Providers and the models behind it — Anthropic, OpenAI, Google, DeepSeek and
  the rest — appear in the composer under their own badge. The key stays in
  the keychain and goes only to Cline.
- **Kilo API** can be a Harness provider. Add a Kilo API key in Settings →
  Providers and the models behind the Kilo gateway appear in the composer
  under their own badge. The key stays in the keychain and goes only to Kilo.
- Extensions has a **Store**. Settings → Extensions now opens with a curated
  library of skills, MCP servers and skill bundles that ship inside Glitter:
  search it, filter by kind, and Install. Nothing is downloaded and no CLI,
  account or network is involved. Skills land in `~/.agents/skills`, which the
  Harness reads every turn, and servers are merged into `.glitter/mcp.json` —
  this workspace's file for the filesystem server, your home folder's for the
  rest — after a confirmation that names each server and the command it adds.
  Twelve skills (review, commit messages, PR descriptions, test-first,
  debugging, refactoring, security, performance, frontend design, docs,
  explaining code, release notes), eight well-known MCP servers (filesystem,
  sequential thinking, memory, fetch, time, Playwright, Context7, DeepWiki) and
  four bundles. Fetch and Time are Python servers and start with uv's `uvx`;
  the rest start with `npx`, except DeepWiki, which is remote. A card shows
  what is installed, `Remove` takes back only what
  the store wrote, and anything you edited yourself is left alone.

### Changed

- OpenCode’s model list is the Zen catalog, not the handful of models its
  session offers. Models the OpenCode workspace has turned off stay out.
- Select menus — permissions, agent mode, reasoning effort and the selects in
  Settings — share one row: the heading lines up with the labels, the icon and
  the check sit on the label's line, and the chosen row is the same raised
  tile as a model row. A menu sizes to its content, border included, so the
  last row keeps its padding. Reasoning effort lists the level and its dial
  only; it no longer describes what each level trades.
- **Settings is a full-window page.** It takes the place of the app view, with
  its categories on the sidebar's surface and Back beside the window controls.
  The pages are regrouped and renamed — AI (Models, Providers, Agents),
  Workspace (Extensions, Permissions, Threads), App (General, Appearance,
  Commands & shortcuts, Usage) and System (Diagnostics, About) — and search
  matches every word you type. A host setting that needs a restart raises a bar
  at the foot of the page; other messages appear as a toast.
- Agent CLIs (Grok, OpenCode, Cline CLI…) have a **permissions menu** in the
  composer too: Read only declines any edit or command they ask to run, Ask me
  shows every request, and Unrestricted approves each one without asking. Each
  automatic answer is recorded in the security log like a click.
- **The model picker has two levels: providers, then models.** Providers are a
  column of icons, named as you hover, and ones you switched off (or whose
  models are all off) are left out. The built-in
  agent's providers (Anthropic, OpenAI, OpenRouter…) and each other installed
  agent (Muse, Cline CLI…) sit side by side in one list; there is no Agents
  section and no Harness row above its providers. Choosing a model from another
  agent's provider moves the thread to that agent. Search covers every provider.
- **Muse is one agent among others.** The Account page is gone: Muse's
  credential, API key, binary path and Contributor mode are on Agents, shown
  while Muse is. Onboarding leads with connecting a model provider and offers
  Muse sign-in as an alternative when the Muse CLI is installed. The Muse
  subscription meter moved to the end of Usage, and app copy no longer assumes
  Muse is the agent.
- The sidebar's top row holds **Show/Hide sidebar and Search** as icons at its
  right edge; Search grows the thread search field in when you need it.
  **Settings and Usage** are icons in the sidebar's foot. Settings' categories
  are exactly as wide as the sidebar, and opening Settings no longer lights a
  focus ring.
- The Store is a **grid of cards** with the summary, what a bundle installs and
  the command a server adds, and Install at each card's foot.
- Text across the app follows one **type scale** (11, 12, 13, 15px and up), so
  sizes and alignment agree from surface to surface. The composer addresses the
  built-in agent by its model: "Ask Claude Sonnet 5 to plan…".
- Glitter has its own mark. The app icon, the boot splash, Settings, About,
  the Muse agent badge and the website now show a geometric G around a
  four-pointed faceted spark, replacing the ember M carried over from the Muse
  Code days. One vector source drives all of it: `npm run icons` copies the
  mark into both apps and regenerates the frosted-grey and graphite icon tiles
  and every native icon size, so the Dock, Finder and the window agree from the
  1024px tile down to the 15px the mark sits at beside a model name. It needs
  no light or dark variant.
- A new thread's empty state is one calm, centred column: the heading with the
  workspace and branch under it, light starter chips, and the composer lifted
  to the middle of the window. The subtitle and the breadcrumb are gone. The
  chips fade out and the composer eases down to the foot when the first
  message is sent.
- Corners are slight and macOS-sized: 6px menu items, 8px buttons, chips,
  inputs and rows (and their hover highlights), 10px cards and popovers, and
  12px for the composer, command palette and dialogs. Where the web engine
  supports continuous corners they take Apple's squircle curve. Circles stay
  circles.
- The model picker is a two-pane panel. A rail on the left lists your agents,
  then where the current agent's models come from: Harness providers, or the
  labs an agent such as Cline CLI mixes, with a count for each and All models
  on top. Every model row shows its family's logo (or its provider's), a
  corner badge when the list mixes providers, and Cline's current free models
  sit in their own Free right now section. Search looks across all of the
  agent's models. A narrow window keeps the rail as logos only.
- The effort picker shows each level as a small dial that fills and warms from
  None to Max, on the chip and on every row.
- Cline CLI uses its own logo, and the model in use shows with its logo on the
  turn receipt in the thread and in Settings' model menus.
- The sidebar is a session list. New thread, search, and filters for live
  threads and threads that need you sit where the Glitter wordmark was. The
  foot is Settings and usage counted on this Mac. The Muse subscription
  meter appears there, and at the top of Usage, only while the Muse agent is
  enabled. The account name and the Ready status are gone. Offline,
  sign-in, and a missing agent are the only status the sidebar shows.
- The app is now called **Glitter**. The window, menus, Dock name, About and
  Settings say Glitter; "Muse" and "Muse Code" remain only where they mean
  Meta's CLI, agent and subscription. The bundle identifier is now
  `com.glitter.desktop`, so the data folder, log folder and keychain service
  moved. On first launch Glitter moves a Muse Code install's settings, threads,
  built-in harness sessions, turn snapshots, logs, API key, provider keys,
  workspace grants and agent pins across, and deletes the old keychain entries
  once the new ones read back. macOS may ask once per entry before Glitter can
  read it. Existing worktrees stay in Muse Code's data folder and keep working
  there; new worktrees use `glitter/` branches. Quit Muse Code before you
  first open Glitter, and move `/Applications/Muse Code.app` to the Trash.
- Glitter is now macOS only. The Windows installers (NSIS and MSI) are no
  longer built, and CI tests on macOS alone.
- The model picker opens straight to the models: one click opens it, one
  click picks a model and closes it. Agents are tabs in its header instead of a
  menu inside the menu, and fast variants are ordinary rows tagged Fast.
- Reasoning effort is its own control beside the model. The chip shows the
  level as rising bars; a click opens a small panel with one large, labelled
  column per level, where hovering previews a level and a click picks it. The
  arrow keys on the chip step the level without opening it, and /effort opens it.
- Settings → Usage counts tokens from a record the app keeps as each turn
  finishes, from the counts each agent reports, so the numbers survive a
  restart or a reinstall and no longer move with which threads are loaded.
  Cached prompt tokens count as input. A new By provider section shows each
  provider's share of the period with input, output and turns, alongside top
  models, agents and tools. Turns older than two weeks roll up into daily
  totals kept for 400 days, and Clear history removes the record. Usage
  recorded before this version is not counted.
- Interface polish across the app. Hiding the sidebar now animates its rows
  out instead of dropping them at once, and the thread search field, error
  banners, the subagent card, the live activity detail and the @ and / popups
  ease in and out. A thread's four export formats now sit under one Export
  item, and its menu opens upward near the end of the list. Rows, inputs and
  segmented controls share one shape. Your messages, the composer and replies
  share one text size. Zero line counts recede. Diff line numbers are dimmer,
  and a single open file no longer adds a tab row. The light theme's
  secondary and tertiary text are further apart, and selected rows show an
  edge. Checkboxes follow the theme. The title bar's Monitor button is gone:
  the side pane's More views menu opens the monitor. Icon buttons show their labels as
  in-app tooltips, which hide once clicked.

### Fixed

- A shared host start revalidates workspace trust and posture for every waiter,
  including after a slow model-catalog read, so an untrusted workspace cannot
  inherit a trusted host. Overlapping settings changes now persist their union.
- Deleting during a send acknowledgement cancels before closing the session.
  Archiving preserves the thread and workspace drafts, line-comment delivery
  cannot overwrite another thread's composer, and accepted steering survives
  cancellation, replacement and a fresh host after an abandoned turn.
- Custom Anthropic endpoints keep their name and API type through the native
  bridge adapter. Provider writes are serialized as complete transactions, and
  an older settings save retains fields introduced by a newer build.
- Non-forced worktree removal preserves ignored files. Terminal input uses a
  per-session writer instead of the global terminal mutex, so a blocked write
  cannot prevent close or shutdown. Harness MCP refresh and configuration state
  is fenced to its owning session.
- Message-action tooltips open above and inward instead of clipping against the
  transcript. Sent and completed messages show their recorded time beside the
  actions, and a completed answer keeps Review available even without a usage or
  edit summary; Undo still requires a reversible file snapshot.
- `AGENTS.md` can no longer be a symlink to a file outside the workspace: the
  trust preview and Harness's model prompt stay inside the grant. Malformed
  write and edit calls with missing or wrongly typed content are refused before
  approval instead of emptying the file.
- Third-party agent detection no longer executes unapproved CLIs. Actual use
  pins or confirms the binary before a credential-free version probe, and
  automatic ACP approvals never fall back to an always grant.
- Cancelling a turn or timing out a native command now escalates through the
  whole process group even after its leader exits. MCP startup diagnostics
  redact every configured environment and header value in both notices and status.
- Harness MCP setup works end to end: native configuration consent reaches the
  bridge, a missing config file means no servers rather than invalid JSON, and
  status and cleanup stay scoped to their session. Reviewing consent no longer
  touches the Git index, and a failed refresh cannot retain stale tools.
- A context-window overflow is retried only when a tighter history actually
  shortens the request; a request with nothing left to trim fails immediately.
- In windows narrower than 1200px the sidebar's resize handle took the content
  width and lay over the thread list, catching hovers and clicks meant for
  threads. It keeps its own strip at the sidebar's edge again.

- Changing permissions on a built-in agent thread failed in the desktop app
  with "Settings unchanged": the native check refused the agent the request
  named. It now applies.
- Reasoning effort shows for more models. Cline CLI now offers None to Extra
  high on every model and runs at the level you pick (it used to run with
  reasoning off). Harness offers effort for the Cline API's and OpenRouter's
  reasoning models, NVIDIA NIM's gpt-oss models and its hybrid thinkers
  (Nemotron 3 and later, Qwen3, DeepSeek V3.1+, GLM 4.5+, Kimi K2.5+) as None
  or High, and Groq's gpt-oss models.
- OpenCode and Grok no longer show "Waiting on… the provider may be busy or
  retrying" while they work. A running command or an open approval counts as
  work, the quiet notice waits 45 seconds instead of 15, it no longer labels
  the turn Retrying, and it clears as soon as the agent responds. A
  notice shows once, under the activity line, while the turn runs.
- A plan stays in the thread where the agent made it. Pinning it to the top
  is now your choice, with its pin button.
- Models load when you switch agents or add a provider, without pressing
  refresh. An agent whose listing comes back empty is asked again with a fresh
  probe, an empty list is never kept as the answer, and a listing started
  before a new provider key was added is not reused.
- The Muse subscription meters no longer show a spent window after it has
  reset: the window reads "Reset since this reading" until the next Muse turn
  brings a new reading. Settings → Usage says how old the reading is, shows a
  refresh error even when an older reading is on screen, and hides the card
  when Muse is not installed.
- Overwriting a file shows the previous text and the new text in the tool card.
- A search or file read that is cut short tells the model which offset to request next.
- Command output that is too large to keep in the turn is saved in the workspace, and the model is told how to read it back. The saved file is not a substitute for reading it.
- Calling the same tool with the same arguments again draws a harness note on the result, so a stuck loop is visible in the transcript.
- Harness: output it saves for the model to read back no longer shows up as a
  change in git or in the review, and a listing too large to keep in the turn
  still tells the model how to fetch the rest.
- Harness: reading a file with one very long line, such as minified code, shows
  the start of the line instead of saving it to a file the model then cannot
  read either.
- Harness: a reply cut off when the provider closes the connection early is
  retried, instead of the partial reply ending the turn as if it were complete.
- The context meter counts cached prompt tokens, so a cached Anthropic turn
  no longer shows an empty window.
- A reply cut off by the output limit no longer runs a half-formed tool call.
  The model is told to send it again.
- An edit that does not match one place fails before the approval card.
- Harness accepts a follow-up while a turn is running: queue it, steer it
  into the turn, or replace the turn.
- A provider that accepts a request and then sends nothing is given up on,
  and retries stop after two minutes altogether.
- A session saved by a newer build is no longer rewritten as version 1. This
  build reads the document's version, shows the fields it understands, and
  refuses to save over a newer one. A banner says the newer file was left
  unchanged.
- The bundled Node runtime is staged only after the OpenPGP signature on
  `SHASUMS256.txt.asc` checks out against the pinned Node release key. The
  unsigned checksum file is not trusted.
- Grok and OpenCode no longer stop loading models after updating
  themselves. A new version signed by the same Apple developer as the trusted
  one is accepted automatically (and recorded in the security audit log);
  anything else still needs confirming in Settings.
- A new OpenCode thread shows the effort level and the Build/Plan mode as soon
  as a model is chosen, instead of only after the first message.
- OpenCode turns are no longer failed after 25 seconds without output; slow
  reasoning models get five minutes, and real provider errors still fail at once.
- Each sidebar thread's … button sits inside its row again; it had dropped
  below the row and doubled every row's height.
- Settings → Agents lists agents left-aligned like every other settings row.
- Clicking the transcript and pressing a key no longer outlines the whole
  panel.
- Scrolling up no longer shrinks the transcript to make room for Jump to
  latest, which now floats over it.
- The context meter's card stays open while the pointer moves onto it, so
  Compact now can be reached by hovering.
- The Thread / Changes switch in narrow windows shows which side is selected.
- In Settings, the full category list fits a 900px window, the archived-threads
  empty state is no longer cut off, and Done is the primary button on every
  tab.
- The effort note reads "Thinks it through before acting · Model default"
  instead of running the two together.
- Long model names truncate on one line in the model picker.
- Opening Muse Code again now focuses the running window instead of starting a
  second copy that could overwrite workspace access and settings.
- Request deadlines, suggestion budgets, cache lifetimes and approval
  enforcement in the bridge now use a monotonic clock, so an NTP correction or
  a sleep/wake jump can no longer expire queued work early or keep an expired
  approval alive.
- The quiet-thread reconciler shares one in-flight pass instead of stacking
  overlapping session listings when the host is slow.
- Native diagnostics, including agent bridge errors and workspace-grant and
  git operation records, now reach the app log instead of being lost in
  packaged builds; the security audit log rotates at 2 MiB like the app log.
- A signal-interrupted read (EINTR) on the bridge stream no longer ends the
  relay; the frame reader retries it and the agent connection survives.
- Third-party agents can write their config on first launch. The sandbox
  allow-list names each agent's own directory and not its parent, and a
  directory that does not exist yet cannot be created from inside the
  sandbox, so the bridge creates it before the agent starts.
- Smart suggestions run in the desktop app. The request names the open
  workspace's grant, and Muse's key comes from the keychain.
- A suggestion turn cannot read project files. It is told the file names, the
  branch, uncommitted paths, and thread titles, and that hidden session runs
  outside the project.
- Rescanning models updates the catalog for every agent. The model in use on
  the open thread stays selected.
- The first message of a new thread no longer switches you back if you change
  workspace while agents are still being detected.
- Suggestion tiles are requested only on the new-thread draft, and they update
  when git status or the file list arrives instead of keeping a partial guess.
- A model catalog that lands late no longer replaces a newer one. A Rescan or a
  thread switch can list the same agent twice, and the older answer is now kept
  out of the cache the picker and suggestions read from.
- The Suggestion model picker keeps a saved selection that is no longer in the
  catalog when its row is clicked; only "Cheapest available" clears it.
- A suggestion for a third-party agent with no workspace root is refused
  instead of quietly running without the read sandbox.
- Muse's suggestion host can write its config under `~/Library/Application
  Support/muse` on macOS, so a credential refresh mid-suggestion no longer
  fails the turn.
- An image-only first message shows its images in the pending card instead of
  an empty bubble while the session starts.

### Design

- Suggestion tiles move from the centre of the empty thread stage to a grid
  directly above the composer, where they are seen; a fresh prediction
  re-pops the grid.
- The transcript, pinned plan, terminal and composer share one inset and a
  720px cap, so the content column's edges line up with the composer's.
- The radius scale runs rounder — 12/18/20/24px — and the send button is a
  circle.
- The sidebar never scrolls sideways; a thread name that does not fit rolls to
  its tail on hover.
- Controls, chips and row highlights are fully rounded capsules (`--r-pill`);
  only menu items, fields and multi-line options keep corner radii.
- Reasoning effort gets its own card in the model picker: a thin rail with a
  tick per tier, an accent-gradient fill up to a small orb thumb, the tier's
  words underneath, a Fast-mode toggle for models with a `-fast` sibling, and
  a reset to the model default. Commits keep the picker open. The model
  catalog is a view back, and picking a model with effort returns to the card.
- Smart suggestions (opt-in, Settings → General): on a new thread's empty
  state, the chosen agent predicts what to do next from the project's file
  names, branch, uncommitted paths and thread titles — never file contents —
  and shows the answers as suggestion tiles that prefill the composer. The
  agent and model are configurable (the cheapest catalog model by default),
  each prediction is a single read-only turn on a hidden no-log session that
  bills the provider like any prompt, and results cache per workspace and
  refresh at most once a minute. Anything that fails falls back to the static
  suggestions.
- The Smoke theme moves to a near-black canvas with deeper panels and glass.
- A plan left unfinished by a stopped or interrupted turn no longer shows a
  spinner on the step that was in progress.
- A sent message leaves the composer at once instead of waiting for the agent
  to acknowledge it, and is put back if the send fails. The first message of a
  new thread shows straight away while its session starts, and still reaches
  that thread if you switch away meanwhile.
- Switching to a thread on another agent shows that agent's last model list
  immediately while the fresh one loads.
- Sidebar: Search sits beside Hide sidebar, the open thread alone carries the
  highlight, the guide line under a workspace and the brand mark are gone, and
  the status line reads "Ready" instead of listing agents. Title-bar buttons
  show a tooltip.
- The sidebar resizes from its right edge: drag it, use the arrow keys, or
  double-click to return to the default width. The width is remembered.
- Copy and Retry appear under an agent's finished answer only. The notes an
  agent writes between its steps no longer show them, and no longer leave an
  empty row beneath each note, which had spread a working turn out.
- Agent, model and reasoning effort share one composer control. Its popover
  uses a compact provider dropdown, visible model rows, search for larger
  catalogs and a small effort strip with a marked default. Async catalog loads
  expand the menu instead of clipping models. This replaces the effort slider.
  Model changes keep the picker open; shortcuts open the appropriate section.
- Settings dropdowns stay anchored to their fields inside frosted and animated
  dialogs instead of being offset and clipped at the right edge. The default
  model list refreshes independently of the current conversation's agent,
  shows catalog loading/errors, and identifies a saved model that the current
  CLI no longer lists without changing the saved preference.
- The composer has a 16px clear buffer above it. Status, recovery and worktree
  notices stay inside its frame, the terminal sits above it, and nothing is
  shown underneath. Third-party capabilities use a dismissible dialog with
  Don't show again and remain available from the Agent menu. Empty workspace
  and thread states no longer show the glowing artwork.
- The composer separates the writing area from a grouped toolbar with outlined
  model, effort and permission controls. Completed turns use a compact strip
  with duration, token usage and estimated cost beside Done; file changes,
  Fork, Undo and snapshot notices stay together below the reply.
- A new "Frost & Ember" identity: matte grey canvas, frosted glass chrome,
  soft diffuse elevation, and an ember glow as the brand signal — an ember
  identity mark, regenerated native app icons on frosted-grey and graphite
  tiles, and rounded surfaces throughout. Onboarding, threads, composer
  controls, settings, approvals, changes, files, and terminal share the same
  material in the Frost (light) and Smoke (dark) themes.
- New threads offer task shortcuts directly on the main panel: the dotted
  stage and the card behind it are gone, along with the band of a different
  colour that showed behind the composer.
- The sidebar is translucent on macOS. Appearance has a new Sidebar section
  with a Translucency slider, from solid to mostly see-through, next to "Tint
  the sidebar". It follows Reduce transparency, and the window's material
  follows the Light, Dark or System theme.
- The sidebar and the gutter around the main panel are one surface, so tinting
  the sidebar colours both the same. The line down the sidebar's right edge is
  gone, and the New thread icon stays visible when the sidebar is tinted.
- The sidebar lists New thread, workspaces and the account button only.
  Extensions, Usage and Settings open from the account menu, the Settings
  shortcut and the command palette.
- The main panel's corners take the 20px section radius like the cards and
  dialogs, instead of nesting inside the window's corner.
- The title bar is one strip across the top of the window, apart from the main
  panel: the window controls, the sidebar's buttons, the thread title and the
  panel's actions share one line, with the sidebar open or collapsed. Collapsing
  the sidebar no longer puts the window controls and its buttons on top of the
  panel, and no longer shifts the panel's contents.
- Show/Hide sidebar is one button that stays straight after the window
  controls, so it does not move when the sidebar opens or closes.
- Hover and selected highlights on rows, menu items and icon buttons are plain
  rounded rectangles (8px) instead of the rounder 12px shape.
- New installations follow the system theme and start with the Ember accent.
  Existing appearance preferences are preserved; Monochrome and the seven
  optional color accents remain available.
- The website is restyled to the same identity: Frost/Smoke tokens, glass
  panels, the ember accent, a General Sans display face (the dotted Array font
  is dropped), and ember-tile hero art.
- The website shows the current app. Every screenshot is recaptured, the
  features grid shows the new thread screen, diffs, approvals, worktrees, the
  command palette and the terminal, the effort control is the new gauge, the
  sample run uses the app's step list and approval card, and Themes previews
  Monochrome alongside Ember and the seven colors.
- The contrast gate now reads the shipped CSS tokens instead of a duplicate
  palette, covering Ember and all seven optional accents. Browser preview
  workspaces no longer show a spurious lost-access warning.
- OS notifications put the event in the headline — "Turn finished",
  "Turn failed", "Approval needed" — with the thread and workspace named
  underneath (and the tool on approvals), instead of a truncated prompt
  as the title and a bare phrase as the body.

### Performance

- The terminal (`@xterm`) and syntax highlighter (`highlight.js`) stay out of
  the startup script. `scripts/check-chunks.mjs` fails the build if either is
  pulled back in.
- The window opens as soon as local state loads. Agent detection, host start,
  thread listing and reopening the last thread continue in the background, with
  "Checking agents…", "Loading threads…" and "Restoring your last thread…" shown
  instead of a boot screen (or a false "No agent CLI found").
- Agent detection no longer spawns `muse --version` twice and blocks the bridge on
  each CLI in turn: probes run concurrently and are remembered per binary, so
  repeat detections and host status checks answer in about a millisecond.
- Bridge requests that name a third-party agent no longer hash the agent binary
  twice, spawn `--version` and rewrite the keychain on every call. Digests are
  reused while the file's identity (inode, size, mtime, ctime) is unchanged, and
  recently modified files are always re-hashed, so a replaced binary is still
  caught.
- Git snapshots, staging, commits, discards, file indexing and dropped-file reads
  run off the main thread; a snapshot's five reads run in parallel and read-only
  git calls take no `index.lock`.
- The bundled runtime is verified beside the window instead of before it, and
  release builds use thin LTO with stripped symbols.
- Streaming a reply no longer re-renders the settled transcript, the composer or
  the sidebar on every frame, and long replies render only the block being
  written (7 KB: about 31 ms per frame down to under 1 ms).
- Scrolling within the rendered slice of a long thread no longer re-renders it.
- Streamed text is merged for up to one frame before leaving the bridge.
- Debug log lines are no longer redacted and sent over IPC in release builds.

### Added

- Settings → Models has subscriber Contributor routing, separate from the
  selected model, for current Muse CLIs. It preserves the CLI preference by
  default; an explicit Standard or Contributor choice takes effect after
  Save & restart connection.
- ACP model discovery supports OpenCode v2's session configuration and Grok's
  current catalog, including Grok 4.7 and Grok 4.7 Fast with the CLI's pricing
  note and effort tiers. Rescan refreshes the catalog instead of retaining
  stale rows. Failed refreshes keep existing models usable and show the error.

- Hover over Show sidebar while collapsed to open a temporary sidebar over the
  conversation. It closes shortly after the pointer leaves, stays open during
  keyboard editing or menus, and can be kept open by clicking the sidebar button.
- A prompt rail at the edge of the transcript: one dash per message you sent,
  with the current one highlighted. Hover or focus it to see the messages and
  jump back to any of them.
- Export a Muse thread as Markdown, share-safe or raw, from the thread menu
  or the command palette. The file is a readable transcript of the Muse
  session log: messages, recorded thoughts, tool calls, approvals and run
  outcomes. It is not the full log. Encrypted reasoning is left out. The JSON
  exports are unchanged.
- Choose from nine thinking orb animations under Settings → Appearance, with
  live previews in the current accent color. The choice saves immediately;
  Automatic keeps the animation that follows the run's reasoning effort.
- An integrated terminal (⌘J / Ctrl+J, or the Terminal button in the thread
  header): your own login shell in the folder the open thread works in,
  including a worktree thread's checkout. The shell ends when the pane closes
  or the folder in view changes. It is off when "Disable shell" is on under
  Settings → Permissions.
- Keyboard shortcuts can be rebound under Settings → Keyboard shortcuts: choose
  Change and press the new keys. Conflicts and shortcuts reserved for editing,
  approvals and thread switching are refused, each shortcut can be reset, and
  menus, tooltips and the command palette show the current keys.
- Apply to Local on a worktree thread: its commits and uncommitted edits are
  applied to the workspace folder as uncommitted changes. If any part does not
  apply cleanly, nothing there changes. The worktree and its branch are kept.
- Pull in Changes: fast-forwards the current branch to its upstream. Diverged
  history is refused, never merged, and Pull waits while a turn is running.
- File paths written as inline code in a message open in the Files viewer when
  they name a file in the workspace.
- Pending line comments are kept across a relaunch.
- Custom slash commands: define your own prompts under Settings → General.
  They appear in the slash menu after skills; `$ARGUMENTS` in the prompt marks
  where the cursor lands.
- Choose the editor that "Open file" uses (VS Code, Cursor, Zed, IntelliJ IDEA
  or the system default) under Settings → General.
- Interface zoom: View → Zoom In, Zoom Out and Actual Size (⌘+ / ⌘− / ⌘0). The
  level is remembered.
- Thread rows show the uncommitted `+added −removed` lines in files that thread
  edited, for threads working in the folder in view.
- A Files tab in the Changes pane: the workspace's files as a tree with a
  filter, a "Changed only" toggle and git status badges, and a read-only viewer
  with syntax colours. The viewer can add the file to the chat, copy its path
  or open it in its default app. Read and edit steps, message file references
  and the command palette open files there. Files over 256 KB are shown cut,
  and binary files say they have no preview.
- The branch chip in the thread header is a menu: switch to a recent branch or
  create one from the current commit. It asks first when there are uncommitted
  changes and is locked while a turn runs.
- Changes gains Stage all, Push, Commit and push, and Create pull request.
  Pushing uses your own git credentials and never prompts; pull requests use
  your GitHub CLI (`gh`) login, and the pane shows the pull request with its
  check status. Draft message asks the agent in the open thread for a commit
  message and puts its subject line in the commit box.
- Line comments in the Diff tab: comment on any line, then send every pending
  comment to the agent as one message with the code each is about. While a Muse
  turn runs, the comments steer it.
- Slash commands that act in the app without a model turn: `/new`, `/compact`,
  `/fork`, `/rename`, `/model`, `/effort`, `/permissions`, `/init`, `/status`,
  `/mcp`, `/skills` and `/export`. `/review` drafts a prompt for the review
  scope in view. Built-ins are listed first, then skills (with their argument
  hint), then prompt macros; each name appears once and the list scrolls
  instead of stopping at six.
- The command palette is grouped into Recent, Actions, Threads, Files and
  Settings, with icons. It adds model, effort and permission switches, theme,
  fork, compact, rename, status, export, a link to every Settings category, and
  files from the workspace index to add to the chat. Searching finds threads in
  every workspace.
- Find in thread (⌘F / Ctrl+F): searches the open thread's messages, including
  ones scrolled out of view, with a match count, Enter or ⌘G for the next match
  and ⇧ for the previous one. Collapsed tool output is not searched.
- Estimated cost: the context meter's details show the thread's estimated spend
  next to its token counts, and the finished-turn line shows that turn's share.
  Both are estimated from the model's catalog price and reported usage, and are
  hidden when the model has no price. The session token counts now use the
  session totals rather than the latest model call's figures.
- More keyboard shortcuts: ⌘1–9 opens a thread by position, ⌘⇧] / ⌘⇧[ and
  Ctrl+Tab / Ctrl+⇧Tab step through threads, ⌘⇧I / ⌘⇧E / ⌘⇧M open the model,
  effort and permission menus, and ⌘/ opens the shortcut list. A focused
  approval card takes Enter to approve and Esc to deny.
- New Muse threads can work in their own git worktree. Choose Local or Worktree
  below the composer, with an optional base branch or commit. A worktree thread
  gets its own checkout on a `muse/` branch, so two threads in one repository
  can run at once and each has its own Changes, review and Undo. Forks share
  their source's worktree. Deleting the last thread in a worktree removes it
  after a confirmation that names the branch; the branch is kept when it has
  commits that are not on another branch. Uncommitted changes in the workspace
  folder do not carry over.
- Diff offers Last turn, Staged, Unstaged and Branch review scopes alongside
  All changes. Last turn reads saved before/after contents even after Undo or in
  a non-git workspace. Branch compares committed HEAD with the common ancestor
  of a chosen base; unstaged review includes new-file previews. Scope views
  offer file selection, copy and export, with clear unavailable states and no
  discard controls that could affect another scope.
- Muse messages offer Edit and rewind: send the revision in a fork ending before
  that message, with its attachments and the original thread and draft kept.
  Editing the first message starts a fresh thread labeled Edited from. Optional
  Reset files too restores only the edited turn’s saved files and blocks the
  send on conflicts. ACP threads keep Edit and resend.
- Turn receipts offer Undo and Reapply using saved file states, including new,
  deleted and binary files. User edits present before the turn and the Git index
  are preserved; later edits to affected files refuse the entire restore and
  name the conflicts. Snapshots survive relaunch, expire after seven days, and
  are removed with the thread. Queued or overlapping turns and capture limits
  explain why Undo is unavailable; older history has no destructive fallback.
- Settings remembers the last category across launches; explicit links open their
  target without resetting unsaved edits. Tighter navigation keeps all categories
  visible at desktop size, with a visible scrollbar in shorter windows.
- Contributor model names include their variant. Changes rows show filenames
  above their directories, staging uses labeled checkboxes, and focused rows
  reveal Discard. Top-bar actions show text when space allows, and the branch
  indicator no longer opens the unrelated Changes pane.
- Archived-thread empty states and slash-command hints use the body typeface.

- ↑ and ↓ at the first or last composer line browse the last 50 acknowledged
  prompts in the workspace. Returning past the newest restores the unsent draft;
  attachments stay in place and open menus keep their arrow keys.
- Expanded completed edit steps show a bounded preview of the tool's changes,
  with an Open in Changes action. Approval previews use the same renderer and
  include multiple patch files.
- Deny and explain sends feedback after the denial is acknowledged. Muse steers
  or queues it; ACP waits for the current turn to finish. Failed or uncertain
  deliveries remain visible and can be moved into the draft without replacing it.
- Third-party threads show a capability note below the composer, with a popover
  listing the desktop adapter's supported features and limits.
- Threads waiting on an approval or an answer show an amber "Needs your attention"
  dot in the sidebar, ahead of the running spinner, and a collapsed workspace
  holding one shows the dot on its row. ⌘⌥A (Ctrl+Alt+A) and the command palette
  open the next waiting thread.
- Archive is back in the thread menu and the command palette (⌘⇧A / Ctrl+Shift+A).
  When something is archived, an Archived threads button beside Workspaces opens
  Settings → Threads, where archived threads can be restored or deleted.
- Searching threads also finds matches in collapsed workspaces. They are listed
  on the first search and shown for the length of the search, without changing
  which workspaces stay expanded.
- The Changes pane is a real pane, not an overlay: it resizes from a left-edge
  handle or with arrow keys (300px minimum, up to 60% of the window, capped so
  the thread keeps room), remembers its width across launches, and expands to
  take the main area while the composer stays visible. At narrow widths a
  Thread / Changes toggle in the top bar replaces the floating dock, and the
  composer is never covered.
- New files preview in the Diff tab without being staged. Text files get a
  synthetic new-file diff (bounded per file and per snapshot, UTF-8 only,
  no binaries, symlinks or oversized files — each with an honest reason shown
  instead), and paths with spaces, tabs or non-ASCII characters open under
  their exact names.
- Diffs are easier to read: hunk headers drive old and new line numbers, and
  changed words inside paired lines are marked. The Diff tab offers a
  Unified/Split layout toggle that takes effect once the pane is wide enough
  (640px), with a hint when it is too narrow. Approval previews share the same
  renderer. Code in diffs, approval previews and Markdown blocks gets
  theme-aware syntax colouring (lazy-loaded grammars, plain fallback while it
  loads), composed with the word-change marks so a changed token keeps both
  its colour and its mark.
- The Changes pane refreshes itself: when an edit step completes and when the
  window regains focus it schedules one debounced read, and edits that land
  while a read is in flight queue exactly one follow-up. A refresh started
  during a stage, discard, commit or init can never overwrite the write's own
  answer.
- A workspace that is not a git repository offers "Initialize repository" in
  Changes instead of a raw git error. The confirmation names the workspace and
  explains that existing files are untouched and nothing is committed.

- Esc stops a running turn (as the Stop button's tooltip already claimed). An open
  menu closes first, and it never fires past a modal or from another text field.

- Atomic settings persistence: `muse-desktop.json` is written via a temp file and
  rename with the previous good copy kept as `.bak`, so a crash mid-save can no
  longer truncate it and destroy every draft and thread title.
- Corruption recovery on launch: an unreadable settings file is quarantined as
  `muse-desktop.json.corrupt` instead of being silently overwritten, and the
  newest complete backup is restored.
- A visible banner when local persistence fails, so drafts are never described as
  saved when they are not.
- `THIRD_PARTY_NOTICES.md` and `RELEASING.md`.
- `npm run verify` runs the full documented gate set, and `npm run check:versions`
  fails the build when the six version-carrying manifests disagree.
- CLI updates in the left nav: the app checks the installed Muse CLI against
  its release channel hourly, shows an update row with the channel's release
  notes when a newer release is out, and updates on demand through the
  launcher's synchronous update. Settings → About also shows the CLI release
  state with check and update actions.

### Changed

- The reasoning-effort control is redesigned as a gauge: a thin gradient track
  with a pill handle that carries the tier's name, the tier and model side by
  side above it, a dashed mark at the model's starting tier, and the fastest
  and deepest tiers named underneath as shortcuts.
- The model list is redesigned: a selection mark leads each row, context and
  effort range sit under the name, and input and output prices have their own
  column.
- The composer toolbar is redesigned. Model, effort and permissions are matching
  pills; Max and Unrestricted show as a tone on the same pill, so Unrestricted
  now stays warning-coloured while it is selected. The context meter sits on
  the right beside Send, the full model name shows when there is room, and the
  row folds labels to icons instead of wrapping in a narrow window.
- Settings is rebuilt as a two-pane dialog. Every page shares one column, each
  setting is a row with its name and help on the left and its control on the
  right, and switches, choice lists and notes use one style throughout. The
  oversized header is gone; the page title and close button sit in the page.
- The interface moves smoothly, in both directions. The sidebar and the Changes
  pane animate their width open and shut, sections grow in and shrink out,
  menus and popovers open from their anchor and fade away, dialogs ease in and
  fade out with their backdrop, and rows, tabs and buttons ease between states
  and respond to a press. Closing is never delayed by its animation, and
  reduced-motion settings still disable all of it.
- Escape in a menu inside Settings closes that menu, not Settings with it.
- The output, preview, trust and AGENTS.md dialogs are edge-to-edge with one
  gutter and real buttons, instead of a header inset inside a padded box.
- The Changes pane lines up: the commit field, actions, group labels, files and
  links share one left edge, and the added and removed counts sit in columns.
- The expanded sidebar has its own Hide sidebar button.
- Muse's logo is a single monochrome spark. The interface mark follows the
  selected Appearance theme, and the running Mac Dock icon switches with the
  system's light or dark appearance.
- The sidebar footer is an account menu. Clicking it offers Usage (the
  subscription meter, expanded in place), Appearance, Keyboard shortcuts,
  Account and Settings, instead of a usage card pinned above the footer.
- A run's step list sits on its own bordered surface panel, so tool calls and
  thoughts read as one block instead of floating over the thread background.
- The composer's `!command` chip now reads "Shell command". "Terminal" means
  the new terminal pane.
- Settings save as you change them. Only settings the Muse host is built with
  (the sandbox options under Permissions, the credential, the API key and the
  binary path) wait for "Save & restart connection"; Cancel discards just
  those. Notifications moved from Threads to a new General category.
- ⌘F / Ctrl+F now finds within the open thread. Thread search moved to ⌘⇧F /
  Ctrl+Shift+F. With no thread open, ⌘F still focuses thread search.
- New thread opens a blank draft in the workspace instead of starting a CLI
  session straight away. The session starts with the first message, so a new
  thread that is abandoned leaves no empty sidebar row and no idle session.
- Developer documentation now lives in `docs/` (architecture, development, agent
  guide, decisions, design system, releasing). The root scripts gained
  `typecheck`, `build:ui`, `test:native`, `check:a11y`, `check:contrast` and
  `clean`. The unused `@tauri-apps/plugin-dialog` and `@tauri-apps/plugin-opener`
  renderer packages were removed; the native plugins are unchanged.
- Permission options use the Muse CLI's own terminology — Read only, Ask me,
  Auto-review, Unrestricted — in the same order, in both the composer menu and
  Settings → Permissions.

### Fixed

- Double-clicking the title bar now maximizes the window and restores its size
  on the next double-click. Collapsed sidebar buttons, the thread title and
  toolbar actions align with the native window controls.
- Hovering or pressing New thread no longer flickers. Under the Ember accent the
  button's gradient was swapped for a flat colour, so for a moment it showed
  through to the sidebar; Send and the primary buttons did the same. The fill
  now stays and the hover colour fades in over it.
- The model picker no longer reads "Choose model" when a thread or the default
  model names a model Muse has stopped listing, as Muse 1.4 did with the
  `-contributor` ids. That model stays in the list, marked "Not listed", and
  can be chosen again.
- With the sidebar hidden, its buttons no longer sit under the window controls
  while those overlap the panel. The sidebar gives up its column and Show
  sidebar, New thread, Open workspace and Settings become a row in the title
  bar, after the window controls.
- Changing the effort, model or permissions no longer shakes the composer. The
  "Applying thread settings…" line used to push the composer up for the moment
  it showed, and the toolbar dimmed with it. The line now sits in the space
  under the composer without moving anything, appears only if the change takes
  more than a moment, and the controls keep their look while it applies.
- Appearance gives Thinking orb a separate preview panel. Select menus escape
  clipping scroll containers, open on the side with room, and stay within the
  window or settings dialog.
- Muse shell commands no longer fail with `sandbox_apply: Operation not permitted`
  on macOS. The desktop starts `muse serve` directly so Muse can apply its own
  command sandbox and approval policy; diagnostics report `cli-managed`.
- Pinned plans sit in a compact strip above the transcript, so they cannot cover
  the next card. Unpinning returns the full plan to its timeline position.
- Expanded thought rows no longer repeat their first line in the header.
- Jump to latest sits at the right edge above the composer in its own row,
  staying clear of transcript content as the composer grows.
- Updated website image tooling to sharp 0.35.5 and the source-map-js lockfile
  resolution to 1.2.2 to address two high-severity dependency advisories.
- A diff of more than 1.5 MB of non-ASCII text no longer panics the git snapshot
  when the size cut lands inside a character.
- A file with only unstaged edits no longer shows as staged in Changes: the two
  porcelain status columns are kept exactly instead of being trimmed to one
  letter.
- Diff file names that git quotes (tabs, quotes, non-ASCII) now parse to the
  real path, so their tabs, open-in-editor and copy actions use the true name
  instead of the escaped one.
- A background thread listing is no longer discarded when the user starts a
  thread or selects another while it runs.
- The model picker no longer blanks to "Loading…" on every thread switch.
- Session export results appear in the app's own dialog instead of a native alert.
- Tab no longer traps keyboard focus in the composer (WCAG 2.1.2): indentation
  now claims Tab only when text is selected or a completion is pending.
- The danger-confirm dialog treats Enter on a focused Cancel as cancel, so the
  safe default can no longer be defeated by keyboard.
- `skills install` and `plugins install` pass paths after `--`, so a folder name
  beginning with `-` cannot be read as a flag.
- A stale `git` snapshot can no longer resurrect pre-mutation state, `forkThread`
  can no longer create two sessions from one double-click, and a failed
  superseding send rolls the optimistic message back instead of leaving an
  unsent message in the transcript.
- The development PATH no longer includes `~/.hermes/node/bin`.
- Log detail sanitisation strips control characters and is size-capped, so an
  agent name cannot forge extra log columns.

- Every menu returns focus to its trigger when dismissed by keyboard. Closing with
  Tab (or Escape, in the model picker) left focus on the document body, because the
  focused option unmounted and the keyboard user was dropped out of the composer.
- The Changes dock tabs are wired to a labelled panel. They declared role="tab"
  with no aria-controls, and the panel was an unlabelled region, so a screen-reader
  user heard three tabs with no way to tell which one was showing.
- Opening a workspace no longer runs a quadratic membership test over the session
  listing. 200 rows per page across up to 10 pages, checked against an array of
  threads, cost about 10ms per open at a thousand threads and two thousand sessions;
  it is now a set lookup.
- Docs note that the macOS DMG target shells out to create-dmg, which is not
  installed by default. The .app still builds and verify-macos-package.mjs still
  passes without it.
- The opencode watchdog no longer reads its log synchronously on the event loop. Every tick used to stat and read up to 512 KiB of opencode’s log with sync fs, stalling every other agent’s delta streams; the listing, stat and read are now async. (Bounded and opencode-only, so the stall was brief, but it was a recurring block.)
- Two concurrent folder pickers can no longer mint two grants and lose one keyring entry; the lookup and the insert now share one lock.
- Grant verification snapshots the grant table under its lock instead of holding it across up to 256 canonicalize() syscalls, which contended with grant minting and CLI resolution.
- Closing a thread now releases its session from the bridge. The bridge held one SDK session per open thread and nothing else ever dropped one, so deleting threads (or a whole workspace) grew its session, cursor, gap, turn-key and queued-turn maps for the bridge’s lifetime. Reopening the thread resumes it again, so nothing is lost.
- A wedged send acknowledgement no longer freezes a thread. `sendTurn` awaits the acknowledgement, not the turn (the item, delta and completion streams are wired fire-and-forget), so its round trip is bounded like any other verb — which also keeps `cancelTurn` reachable on the same queue key, so Stop still works.
- A bridge verb that never answers no longer holds its queue slot forever. Requests are serialized per agent and session, so one wedged verb blocked every later call on that key — including the `cancelTurn` the user reaches for to stop it — until the queue limit started rejecting. The wait is bounded, not the request: the promise is abandoned with the renderer’s unknown-result wording, so a send whose acknowledgement never arrived stays retryable rather than rolling back as a failure. Verbs whose duration is legitimately unbounded (`sendTurn`, which awaits the whole turn, `updateCli`, and the browser sign-in) are exempt.
- Deleting a thread that still has a running turn now stops the turn. The host
  runs the agent, not the app, so a deleted thread's turn kept going unseen —
  spending quota, still writing files, and parking its next approval where
  nothing could answer it.
- Reopening a thread on a third-party agent no longer spawns a second agent
  process per reopen. The host key was re-derived from a value that was already
  a host key, so the live host was missed and each reopen leaked one more child
  while the session's requests stopped being serialized.
- An oversized streamed delta no longer kills the bridge's connection to the
  shell. Delta frames now go through the same byte ceiling as every other
  frame, splitting across frames rather than being dropped, so no text is lost.
- Unanswered approvals now settle at their 10-minute deadline (answering with
  the offered deny choice where one exists) instead of parking the agent's
  permission round trip forever, and a restored approval card clears itself.
- Starting the host no longer leaves `muse serve` running if the handshake
  fails or wedges; the wait is bounded and the spawned host is closed.
- `trust_preview` reads only the first 64 KiB of a workspace `AGENTS.md`. An
  `AGENTS.md` that was a symlink to `/dev/zero`, or simply enormous, used to
  allocate until the process aborted — reachable by opening a folder, or by an
  agent with write access planting the symlink.
- `renameSession` caps the raw name, not just the whitespace-collapsed one, so a
  space-padded payload can no longer pass a one-character check and forward
  megabytes to the host.
- The command palette is a native dialog: focus stays inside it, the app behind
  is inert while it is open, and focus returns to whatever opened it. It
  previously let Tab walk out into the sidebar and composer, and dropped focus
  to the document body on close.
- The working-indicator button keeps its button semantics. It carried
  `role="status"`, which hid the "expand to see current activity" disclosure
  from assistive technology and silently discarded its `aria-expanded` state.
- The thinking orb stops repainting under `prefers-reduced-motion`, which the
  global CSS rule cannot reach for a canvas driven by `requestAnimationFrame`.
- Committing, staging and discarding in the Changes dock disable their controls
  while in flight. A double-click on Commit sent two commits.
- Settings that fail to save now say so. A failed write rejected into a
  fire-and-forget call site, leaving the toggle looking inert with no
  explanation.
- The composer action row wraps instead of clipping the send button and context
  meter when the Changes dock takes the remaining width.
- Failures on the git, settings, extensions, timeline and task surfaces now
  report what happened and what to do next instead of raw `Error: …` text.
- The command palette's "Reconnect Muse" entry is labelled "Connection
  settings", matching what it does.
- Bulk destructive confirmations (delete all archived threads, remove an MCP
  credential) now state what is removed, as their sibling dialogs do.
- Every modal restores focus to whatever opened it. Settings opened from the
  sidebar gear and then closed left the keyboard user on the document body, and
  the webviews Tauri runs on do not do this consistently themselves. The six
  dialogs also share one focus-returning hook instead of six hand-rolled ones.

### Security

- A renderer-supplied agent binary is canonicalized and refused from temporary directories before the bridge spawns it. The native shell already resolves and injects the canonical path, so this closes the gap for direct invocations.
- Skill and plugin installation is gated behind a one-time native picker
  authorisation instead of trusting any renderer-nominated path.
- Workspace-grant capability handles are no longer written whole to stderr: git
  and grant events log a prefix, so anything reading the system log (crash
  reporters, `log show`, support bundles) cannot harvest a working grant id.
- The security audit log maps control characters to spaces, as the app log
  already did, so a renderer-chosen id cannot forge extra TSV columns.
- `skills list`, `skills enable` and `skills disable` now run through the same
  bounded, minimal-environment, process-grouped path as every other CLI call.
  They previously inherited the shell's full ambient environment, bypassing the
  filter that drops `NODE_OPTIONS`, `META_API_KEY` and similar.
- `bridge_request` no longer does typed validation, keyring and binary hashing,
  and a potentially blocking stdin write on the main thread, which is the
  window's event loop. Grant verification and revocation moved with it.
- An oversized protocol frame from a still-running bridge is skipped and the
  relay keeps reading, instead of tearing down the connection.
- Two concurrent pickers for the same folder can no longer mint two grants and
  lose one keyring entry; `listSessions` rows that name another workspace no
  longer bind under this grant; a `muse` binary inside an open workspace is
  refused; and a CLI call that outlives its ceiling is killed as a whole tree.
- ACP agents are sandboxed even without a workspace, so a session-less model
  listing cannot write outside the agent's own config and temp roots.
- Playwright raised to 1.63.1 (GHSA-7mvr-c777-76hp is dev-only but is now gone
  from the tree).

## [0.1.0] — unreleased

Initial internal build. No public release has been made; signing, notarisation
and the update feed are not yet in place (see `docs/RELEASING.md`).
