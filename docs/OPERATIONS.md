# Operating Glitter

## Validate a checkout or a release

Run `npm run verify` for local type checks, tests, audits and builds. Record
the source revision and dirty state, command, outcome and skipped checks. A green
local run does not sign or notarize an app or prove that the installed copy works.
Follow [the release checklist](RELEASING.md) for packaging and manual checks.

Use the [Harness evaluator](../evals/harness/README.md) to separate fixture
behavior from live provider behavior:

- `npm run eval:harness -- --validate` checks the corpus.
- `npm run eval:harness -- --probes` uses scripted streams without credentials
  or network calls. It checks specific behaviors, not live model quality.
- A live run needs an explicit provider, model, local credential, rates and an
  agreed budget. The cost cap is an estimate. Keep credentials out of commands
  you share and compare only compatible reports. Do not count blocked,
  unobserved or manual cases as passes.
- Provider and model capabilities vary. A working text reply does not prove
  that images, parallel tool calls, cancellation, token accounting or context
  overflow work. Read the conformance section of the report for what the run
  actually observed. The repeatable live baseline is still tracked in
  [D1](REMEDIATION_PLAN.md#phase-d1--live-evidence-and-quality-baseline).

## Composer features shipped in D4.19/D4.24

- **Dictation** (Settings → General → Composer → Dictation, on by default):
  the microphone button appears only where the webview offers speech
  recognition; where it does not, no button is shown. Turning the setting
  off hides it everywhere. Audio never goes to a model provider. First use
  prompts for macOS microphone and speech-recognition permission (the
  packaged app declares both usage strings); denying either leaves the
  composer usable, the button simply starts nothing.
- **Suggested next prompt**: after a turn completes, one dismissible chip
  offers the natural follow-up. It is derived locally from the finished
  turn — no extra model call, no spend — and clicking only fills the draft.
  It is never sent or queued for you; dismiss it per turn.
- **Status line** (Settings → General → Composer → Status line): chosen
  known fields (model, context use, branch, thread cost, run limits) and an
  optional single-line **Status command** (≤512 bytes) shown in the composer's
  status row. A field with no value yet—or a status command that is empty,
  times out (3 s), or exits non-zero in the offline workspace sandbox (120-char
  first-line cap)—shows a dash placeholder, never an error card.
- **Output styles** (Settings → Agent → Output styles, plus the per-thread
  picker in the composer): named instructions added to every prompt after
  Lean Loop and before the project's `AGENTS.md`. A style shapes the reply
  only; it cannot change permissions, protected files, or Plan mode. If a
  style stops applying, Settings shows the sync error and a retry.

## Merge conflicts in the Changes dock (D4.23)

A conflicted merge, rebase, cherry-pick, or revert shows the operation name
and its conflicted files at the top of Changes. Open a file to pick
ours/theirs/both per conflict hunk; a fully resolved file is staged for you.
"Resolve with the agent" fills the composer with the conflicted paths (it
never sends). Abort (confirmed first) runs git's own abort and restores the
pre-operation state. Commits are refused while conflict markers remain, so
a refusal never leaves a half-resolved index. Bisect is reported but has no
abort here.

## Updates

Settings → About shows the running version; its **Updates** group holds the
channel (Stable or Beta) and a **Check now** button. Checking asks the app to
read the feed; it downloads nothing until you press **Install now**. The
signature is verified before anything is written, and the app says **Restart
Glitter** when the new build is in place — it never restarts on its own. A failed
check or install shows the reason in the status row and leaves the current app
untouched. Switching to Beta offers prereleases that can break; switching back
does not downgrade, so a beta build keeps following the beta feed until a stable
build is newer.

If the update row says the feed could not be reached, check the network and that
the release feed is published; a 404 from the feed means no release has been
published for that channel yet.

## Recover a stopped session

1. If the agent stops or live updates disconnect, select the thread again.
   Glitter keeps the draft and reloads the saved transcript. Review the last
   saved turn and the working tree before resending. A stop does not roll back
   edits or guarantee that pending work was saved.
2. If the thread is open for writing elsewhere, close it in the other app or
   CLI process before trying again. Do not edit the thread store to bypass
   the writer lease.
3. If a recovery banner says settings were restored, changes made after the
   backup may be missing. Check permissions and protected paths before
   granting new approvals. Review the displayed recovery message and the logs
   before deleting or replacing anything in the app data folder.

## Collect diagnostics safely

| Source | macOS path |
| --- | --- |
| App and bridge events | `~/Library/Logs/com.glitter.desktop/glitter.log` |
| Approval decisions | `~/Library/Logs/com.glitter.desktop/security-audit.log` |
| Settings and recovery backup | `~/Library/Application Support/com.glitter.desktop/glitter.json` and `glitter.json.bak` |

If present, also check the corresponding rotated log. Start with the app
version, macOS version, reproduction steps in a disposable workspace and the
smallest relevant log excerpt. For a provider issue, include provider and model
names and the observed error. Review excerpts even when the app already redacts
logs; do not attach API keys, request bodies, complete transcripts, settings
files or private workspace paths. Report possible security issues privately
using the [security policy](../.github/SECURITY.md).

[Known limitations](../README.md#known-limitations) lists the release,
platform, storage and test gaps. In particular, reconnecting does not add
cloud sync, automatic background continuation or transcript encryption.
