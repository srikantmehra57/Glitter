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
