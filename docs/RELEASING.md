# Releasing Glitter

This runbook exists because releasing requires six coordinated version bumps, a
signing identity that is not in this repository, and a rollback story. Nothing
here is optional for a public build.

## 0. Preconditions (currently unmet — this is why there is no public release)

| Requirement | Status | What it needs |
|---|---|---|
| Apple Developer ID Application certificate | ❌ missing | An Apple Developer Program membership |
| Notarisation credentials | ❌ missing | An App Store Connect API key or app-specific password for `notarytool` |
| Update feed + signing key | ❌ missing | `tauri-plugin-updater` needs a `pubkey`, a JSON feed, and signed artifacts |

Until the first two rows are satisfied, Gatekeeper blocks first launch on any
other Mac. Do **not** describe a build as production-ready while they are empty.

### Adding signing and notarisation

Tauri reads these from the environment; keep them in CI secrets, never in the
repo:

```bash
export APPLE_CERTIFICATE           # base64 .p12 of "Developer ID Application: …"
export APPLE_CERTIFICATE_PASSWORD
export APPLE_SIGNING_IDENTITY="Developer ID Application: …"
export APPLE_ID / APPLE_PASSWORD / APPLE_TEAM_ID   # notarisation
```

Then `tauri.conf.json` → `bundle.macOS.signingIdentity` and
`notarize` must be enabled. `npm run build` produces a signed, notarised `.dmg`.

### Adding the auto-updater

1. `cargo add tauri-plugin-updater tauri-plugin-process` in `apps/desktop/src-tauri`,
   and the matching `@tauri-apps/plugin-updater` for the renderer.
2. Generate a keypair with `tauri signer generate`, publish the **public** key as
   `plugins.updater.pubkey`, and keep the private key as a CI secret.
3. Host `latest.json` over HTTPS with per-platform URLs and `signatures`.
4. Publish only signed artifacts. Never ship an updater that cannot verify its
   own payload.

An updater is not a substitute for signing: without a Developer ID certificate there is no
signature for the updater to chain to.

## 1. Version bump

Six manifests carry the version and must move together. The gate enforces this:

```bash
npm run check:versions    # fails on any drift
```

Bump all of: `package.json`, `apps/desktop/package.json`, `apps/website/package.json`,
`packages/glitter-harness/package.json`, `apps/desktop/src-tauri/Cargo.toml`,
`apps/desktop/src-tauri/tauri.conf.json`.
When bumping `NODE_VERSION`, update all six `PINNED_SHA256` entries in
`packages/glitter-harness/scripts/stage-sidecar.mjs` from that release's signed
`SHASUMS256.txt.asc`. The stage script checks the OpenPGP signature against the
vendored key
`packages/glitter-harness/scripts/keys/5BE8A3F6C8A5C01D106C0AD820B1A390B168D356.asc`
(Antoine du Hamel, from [nodejs/release-keys](https://github.com/nodejs/release-keys)).
If a different releaser signs the new version, replace the key file and
`NODE_RELEASE_FINGERPRINT` in `verify-node-release.mjs`, and replace
`tests/fixtures/node-v26.8.2-SHASUMS256.txt.asc` with the new signature.

## 2. Changelog

Move `[Unreleased]` entries in `CHANGELOG.md` into a new version heading with a
date. Anything user-visible must be listed.

## 3. Gates

```bash
npm run verify            # versions, typecheck, node + DOM tests, a11y,
                          # contrast, audit, web build, native tests
```

Run the gates **serially**. `node --test` and `cargo test` each saturate the
machine; run concurrently they starve each other's timers and produce spurious
failures (observed: a bridge test sat 925 s behind a nominal 5 s deadline).

Run the opt-in [Harness provider evaluation](../evals/harness/README.md) with
explicit models, credentials and cost bounds when release evidence is available.

## 4. Package

```bash
npm run build
```

| Host | Artifact | Verified by |
|---|---|---|
| macOS | `.app` / `.dmg` | `node scripts/verify-macos-package.mjs` (CI runs this) |
| Windows | NSIS / MSI | manual until a Windows agent is wired up |

Run the delegated approval and thread lifecycle smoke check against a macOS bundle:

```bash
node scripts/verify-packaged-approval.mjs "/Applications/Glitter.app"
```

It uses a temporary workspace and session store and a loopback fixture provider,
with no real account or API key. It checks delegated approval, bridge-to-CLI
writer handoff, transcript pagination against the JSON export, a fork at a
conversation boundary, permanent deletion of parent and child logs, cold index
recovery without resurrecting deleted threads, shell state across turns and on
reopen, and non-fatal post-tool hooks with bounded model-visible output. It
only damages an index it created itself and does not drive the desktop.
`npm run verify` separately checks native capture and rewind against the real
bridge through Tauri's headless test runtime.

Run the bundled CLI migration check with a disposable home directory and
scripted model catalogs:

```bash
node scripts/verify-packaged-model-migration.mjs "/Applications/Glitter.app"
```

This checks both legacy hide settings and acknowledged migration receipts; it
does not drive the desktop notice.

## 5. Pre-flight manual check

These cannot be automated in CI and must be signed off by a person:

- [ ] Folder picker and save dialog actually appear and return a grant.
- [ ] First-launch Gatekeeper prompt behaves as documented.
- [ ] Update feed installs a newer build and refuses an unsigned one.
- [ ] Cold start from Finder / Explorer is within the 5 s budget.
- [ ] In Ask mode, a delegated shell request appears in the parent thread,
  names the delegated task, and offers only Allow once and Deny. In a disposable
  workspace, check that the command writes its marker only after allowing it,
  and a denied command leaves its marker absent.
- [ ] In a disposable workspace, check that the CLI refuses a thread already
  open for writing in the app. Close it, continue it in the CLI, then reopen
  and delete the fixture thread from the app. Check that its new turn is
  visible before deletion and that the thread stays gone after relaunch.
- [ ] In a disposable macOS account with older hide settings, open Models &
  providers in the new bundle. Verify the hidden automatic imports are absent,
  click **Got it**, and relaunch. The notice must stay dismissed without
  restoring the hidden imports.
- [ ] Uninstall instructions in `README.md` were followed and no data is left
      behind unexpectedly.

## 6. Publish and roll back

Rollback is **restore the previous artifact**, because there is no downgrade path
in the updater:

1. Pull the previous release artifact from the store/archive.
2. Replace the feed entry so `latest.json` points at it, and revoke the bad
   build's signature so it cannot be reinstalled.
3. Users on the bad build must be told to reinstall manually — the updater only
   moves forward.
4. Post the incident in `CHANGELOG.md` under the offending version.

Because rollback is manual and destructive to user state, prefer shipping behind
a staged rollout once the updater exists.

## Release SLOs

A release is held to these budgets. The app sends no telemetry, so crash-free
sessions are a target with no measurement until an opt-in report exists.

| Budget | Target | Where it is checked |
|---|---|---|
| Bridge cold start | under 5 seconds | `tests/cold-start.test.mjs` |
| Finder / Explorer cold start | under 5 seconds | manual, §5 |
| Bridge reconnect | the draft is kept and the UI says how to reconnect; no silent session loss | `connectionError` / `hostExit` copy, and a failed reconnect surfaces in the thread |
| Crash-free sessions | no target number until opt-in diagnostics exist | not measured |
| macOS public build | signed and notarized; `spctl` accepts the `.app` | unmet until a Developer ID certificate exists (§0) |

## 7. Uninstall and residue

Removing the app does not remove its data (settings, workspace list, thread
titles, pins, drafts, logs, cached CLI metadata). The exact paths and the
one-shot removal commands are in `README.md` → *Uninstall*. Ship those
instructions with every release until an in-app "Remove local data" exists.
