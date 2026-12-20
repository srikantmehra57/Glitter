# Task envelopes (Differentiation 6.1) — design

**Status: not building (decided 2026-12-20).** Kept for its analysis. Per-turn
envelopes overlap existing controls and change the sandbox without evidence of
need; revisit for unattended runs. See DIFFERENTIATION_PLAN.md, item 6.1.

Created 2026-12-20, for review before code. The sandbox profile changes here,
so this one needs a careful read.

**Reviewed the same day, all as proposed:** the four generic presets; shell
commands stay local-only under a domain allowlist (no proxy); writes outside
the envelope are refused in every mode; and the per-thread spend cap moves into
the host along with the per-turn ceiling.

## What exists today

- **Shell sandbox** (`isolation.ts`, `buildSeatbeltProfile`): writes are denied
  everywhere, then allowed in the workspace (and linked worktrees' git dirs),
  package caches and `/tmp`. Protected paths and git control files are denied
  again last; Seatbelt applies the last matching rule. Network is on or off:
  "off" (`networkOff`) denies outbound traffic except loopback and a few local
  sockets. Seatbelt filters by address and port, never by domain name.
- **The `bash` tool** asks for the network with `network: true`. Without
  Seatbelt (`sandboxBackend() === "none"`), commands run unsandboxed and online.
- **Edit tools** (`write_file`, `edit_file` and the rest) run in the harness
  process, not in the sandbox: `confine` keeps them inside the workspace, and
  guards (`registry` guards, permission rules) can refuse them in every mode.
- **Approval modes:** Ask (`onRequest`), Auto (`guarded`) and Full access
  (`allowAll`). Full access allows nearly everything, and a deny rule still
  wins.
- **Spend cap:** `spendCapUsd` is app-side only. It is checked when a message is
  sent, so the CLI, ACP clients and a long turn have no ceiling. The harness
  already knows model prices (`pricing.ts`, the model catalog).
- **Per-turn edits:** 4.2 already counts the files a turn changed through its
  edit tools (`live.turnEdits`).

## What an envelope is

A named ceiling a turn runs inside. It narrows whatever the approval mode
allows and never widens it:

| Field | Meaning |
|---|---|
| `writes` | Workspace-relative globs a turn may write (`src/**/*.tsx`, `docs/**`). Empty means the whole workspace, as today |
| `network` | `open` (today), `local` (loopback only, today's "off"), or `allowlist` with domains |
| `maxFiles` | Most distinct files the turn may change through its edit tools |
| `spendUsd` | Most the turn may spend, estimated from reported usage and the model's price |

**Presets.** Four ship, written generically because the harness cannot know a
repository's layout:

- *Docs & copy:* `**/*.md`, `docs/**`, `**/*.txt`, local network.
- *Tests only:* `**/*.test.*`, `**/*.spec.*`, `test/**`, `tests/**`,
  `**/__tests__/**`.
- *Offline refactor:* the whole workspace, local network.
- *Frontend only:* common UI files (`**/*.{tsx,jsx,vue,svelte,css,scss,html}`).

A workspace can copy a preset and adjust its globs (Settings → Permissions →
Envelopes, kept by workspace path like workspace rules). The composer gets an
**Envelope** chip beside the permission mode: None, or one preset for the next
turn.

## Enforcement, layer by layer

1. **Shell (Seatbelt).** `buildSeatbeltProfile` gains the envelope's write
   globs. After the workspace allow it denies the workspace and allows the
   globs again, converted to regexes the same way protected paths are, then the
   protected and git denies follow as today. `network: local` uses
   `networkOff`; `allowlist` also uses `networkOff` for the shell (see 4), and
   the `bash` tool's `network: true` is refused rather than asked.
2. **Edit tools.** A guard refuses an edit whose path matches none of the
   globs, or that would raise the turn's distinct changed files past
   `maxFiles`. Guards run in every mode, Full access included, so the refusal
   reaches the model as a tool error naming the envelope.
3. **No sandbox.** On a Mac where Seatbelt cannot apply a profile, an envelope
   that limits writes or network refuses every shell command that
   `isReadOnly` (`permission/classify.ts`) does not judge read-only, and says
   why. An envelope is never
   silently unenforced.
4. **Network allowlist.** Enforced where the harness can see the destination:
   `web_fetch`, `web_search` and the browser tool's navigation. Shell commands
   stay local-only under an allowlist, because domain filtering for arbitrary
   processes needs a filtering proxy, which is out of this plan (see open
   questions).
5. **MCP tools.** A stdio MCP server's process outlives a turn, so its sandbox
   cannot follow a per-turn envelope, and the harness reads no read-only hints
   from MCP servers today. Under an envelope that limits writes or network,
   every MCP tool call asks, even in Full access, and the card says it is
   outside the envelope's guarantees.
6. **Spend.** The host tracks each turn's estimated spend from reported usage
   and stops before the next model call that would start past `spendUsd`. It
   finishes the turn with a notice, not an error. The existing per-thread cap
   (`spendCapUsd`) moves into the host the same way, so the CLI and ACP get it
   too; the app keeps showing it.
7. **Children.** Delegated children inherit the parent turn's envelope;
   parallel explorers are read-only already. Arena candidates are out of scope
   for v1.

The envelope chosen for a turn is recorded on its route and checkpoint, shown
on the completion line (`· Docs & copy`), and listed on a Done receipt. The CLI
takes `--envelope <name>` and reads the same presets from the settings file.

## What this is not

An envelope is a ceiling on the agent's own work, inside the same trust
boundary as protected paths and permission rules. It does not defend against a
user who edits the settings, and it does not constrain a user's own terminal.
`AGENTS.md` and repository files never define or widen an envelope.

## Steps

1. Harness: envelope type and normalizer in `settings-policy.ts`, the Seatbelt
   globs, the edit guard and file count, refusing shell commands without a
   sandbox, web and browser allowlists, the MCP rule, children. Tested with
   isolation tests (the profile denies a write outside the globs in a real
   `sandbox-exec` run) and stub-provider tests.
2. Host spend ceiling for turns and threads, with the app's cap moved over.
3. Bridge and native: `envelopeId` on `sendTurn`, the preset verb, DTO
   validation and parity.
4. App: the composer chip, Settings → Permissions → Envelopes, and the
   completion-line and receipt mentions; DESIGN_SYSTEM.md in the same commit.
5. CLI `--envelope`.

## Questions settled in review

- **Presets:** ship the four generic presets (proposed), or only *Offline
  refactor* and let each workspace define its own?
- **Domain allowlist for the shell:** leave the shell local-only under an
  allowlist (proposed), or add a local filtering proxy that the sandbox sends
  traffic through? The proxy is a larger, separate design.
- **Outside-envelope writes:** refuse them outright (proposed, as the plan
  says "even in Auto/Turbo"), or ask once with the envelope named, so the user
  can step out on purpose?
- **Spend cap move:** move the per-thread `spendCapUsd` into the host as part
  of this (proposed), or keep it in the app and add only the per-turn ceiling?
