# Correction-to-rule ratchet (Differentiation 7.2) — design

Created 2026-12-20. **Reviewed the same day:** one offer per turn, after the
turn that acted on the correction; memory saved from the dialog, with rules and
diagnostics going through their Settings pages pre-filled. Both as proposed.

**Status (2026-12-20): done.** Step 1 needed no harness change: routes already
record `stuck:<code>` reason codes.

## What exists to build on

- **Line comments** (`lib/lineComments.ts`): a comment on one diff line, with
  its path, line and surrounding hunk, sent to the agent as a batch.
- **Edit and resend** (`editAndResend` in `lib/slices/threads.ts`): the user
  rewrites an earlier message and the thread forks before that turn.
- **Stuck signals** (`orchestrator/stuck.ts`): repeated calls, edits failing
  twice, editing back and forth, a check failing twice, no progress. They run
  only in Orchestrator Builder stages, where an automatic Lead consult answers
  them.
- **Durable memory** (`harness/memory.ts`): project or global scope, kinds
  `fact`, `preference`, `workflow`, `decision`, `pitfall`; saved through the
  `memorySave` verb that Settings → Agent → Memory already uses.
- **Permission rules** (Settings → Permissions, per workspace) and **post-edit
  diagnostics** (Settings → Agent).

## Proposal

**The moments.** After a turn that acted on a correction completes:

1. it followed a batch of line comments,
2. it was an edit-and-resend, or
3. (Orchestrator) an automatic Lead consult answered a stuck signal and the
   turn then finished.

Then the turn's answer gains a quiet **Keep this as a lesson?** line, with one
offer per turn at most. Nothing is written until the user chooses.

**What a lesson becomes.** The line opens a small dismissible dialog drafted
from the user's own words, never the model's:

- **Project memory (the default):** kind `pitfall` for a stuck signal,
  `preference` otherwise. The title and content come from the comment text or
  the resent message. Both are editable, and the dialog shows exactly what
  will be saved.
- **Permission rule:** opens Settings → Permissions with a rule *drafted* for
  the commented path (for example `Edit(src/generated/**)`) for the user to
  check and add. It is never added from the dialog.
- **Post-edit diagnostic:** opens Settings → Agent → Diagnostics with the
  commented file's extension filled in and the command empty.

A rule or diagnostic always goes through its own Settings page and that page's
validation, so nothing reaches `AGENTS.md`, `CLAUDE.md` or a rule file without
an explicit save there.

**Is it working?** A local, per-workspace ledger records each turn's stuck
signal codes (Orchestrator turns) and when a lesson was saved. Settings → Agent
→ Memory gains one line per workspace that has lessons: *Repeat stuck signals:
N in the 14 days before your first lesson, M since*. It is local only, like the
usage ledger, and says plainly that it is a trend, not a controlled test.

## Steps

1. Harness: emit the stuck codes a turn saw (on the route record, which already
   carries reason codes) so the app can count them.
2. App: detect the three moments, the offer line, the lesson dialog (memory
   save, plus the two deep links with drafts), and the local ledger and
   Memory-page line. DESIGN_SYSTEM.md updated in the same commit.
3. Tests for each moment, the drafts (user words only), and the ledger.

## Open questions for review

- One offer per turn at most, on the answer (proposed), or an offer on each
  line comment as it is sent?
- Memory as the one-click default (proposed), with rules and diagnostics as
  pre-filled deep links, or rules and diagnostics saved from the dialog too?
