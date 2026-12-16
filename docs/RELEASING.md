# Releasing Glitter

This runbook exists because releasing requires six coordinated version bumps, a
signing identity that is not in this repository, and a rollback story. Nothing
here is optional for a public build.

## 0. Preconditions (currently unmet — this is why there is no public release)

| Requirement | Status | What it needs |
|---|---|---|
| Apple Developer ID Application certificate | ❌ missing | An Apple Developer Program membership |
| Notarisation credentials | ❌ missing | An App Store Connect API key or app-specific password for `notarytool` |
| Update feed signing key | ✅ generated locally | `TAURI_SIGNING_PRIVATE_KEY` + `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in the repository secrets (see below) |

Until the first two rows are satisfied, Gatekeeper blocks first launch on any
other Mac. Do **not** describe a build as production-ready while they are empty.
The release workflow enforces this: a tag with a missing secret fails before it
builds, and a bundle that is not signed with a Developer ID Application
certificate fails before it uploads.

### The updater signing key

The key is **not** in this repository and must never be. It was generated once,
outside the tree, with:

```bash
npx tauri signer generate -w <offline-path>/glitter-updater.key
```

The public half is committed in `apps/desktop/src-tauri/tauri.conf.json` →
`plugins.updater.pubkey`. **Losing the private key or its password permanently
breaks auto-updates for every installed copy**, because an artifact signed with
a new key is rejected by the old public key. Keep two copies of the private key
and its password in separate places (a password manager and an offline backup)
before the first public release.

| Secret | Value |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | the private key file's contents |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | its password |

`tauri build` signs the updater archive with `--app-version`, so the signature's
trusted comment names the version it was built for. The app sets
`requireSignedVersion`, which rejects a feed that pairs an inflated version with
an older signed artifact. Sign updater artifacts by hand only with
`npx tauri signer sign --app-version <version> <file>`, or that check will
refuse them.

### Adding signing and notarisation

Tauri reads these from the environment; keep them in CI secrets, never in the
repo:

```bash
export APPLE_CERTIFICATE           # base64 .p12 of "Developer ID Application: …"
export APPLE_CERTIFICATE_PASSWORD
export APPLE_SIGNING_IDENTITY="Developer ID Application: …"
export APPLE_ID / APPLE_PASSWORD / APPLE_TEAM_ID   # notarisation
```

`tauri.conf.json` keeps `bundle.macOS.signingIdentity: "-"` (ad-hoc) so a local
`npm run build` still produces a runnable app. `APPLE_SIGNING_IDENTITY` replaces
it for a release build; if it does not, the workflow's `codesign -dv` check fails
the run instead of publishing an ad-hoc bundle. Notarisation is done by the
workflow (`notarytool` + `stapler`), not by the bundler, so the stapled app is
the app that ships in both the `.dmg` and the updater archive.

## 1. Version bump

Use `npm run check:versions` to check the release version across manifests
and lockfiles.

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

Run `npm run verify` before packaging.

Run the opt-in [Harness provider evaluation](../evals/harness/README.md) with
explicit models, credentials and cost bounds when release evidence is available.

## 4. Package

A public build is one tag. `release.yml` refuses to run without every secret in
§0, so the only step a person takes is the bump, the commit and the tag:

```bash
npm run check:versions
git tag v0.2.0 && git push origin v0.2.0
```

A tag with a prerelease suffix (`v0.2.0-beta.1`) publishes to the **beta** feed
and is not marked latest; a plain version publishes to **stable**. The tag must
equal `v` + the version in `tauri.conf.json`: the workflow refuses a mismatch,
because the updater archive's signature names the version it was built for.

The workflow, in order:

1. `npm ci`, stage the Node sidecar, import the certificate into a throwaway
   keychain.
2. `npm run build:release`, which adds
   `apps/desktop/src-tauri/tauri.release.conf.json` so the bundle also produces
   the signed `.app.tar.gz` updater archive.
3. `codesign --verify --deep --strict`, then refuse the run unless the dumped
   signature names `Developer ID Application` and the hardened runtime.
4. `node scripts/verify-macos-package.mjs`.
5. Notarise and staple the `.app`, then rebuild the `.dmg` and the updater
   archive **from the stapled app** so both carry the ticket. The archive is
   re-signed with `--app-version`.
6. `node scripts/release-manifest.mjs` writes `latest.json` and `SHA256SUMS.txt`
   from the artifacts, refusing an unsigned or mis-targeted one.
7. Create the draft release with the `.dmg`, the archive, its `.sig`, the
   checksums and the feed; publish it; then upload `latest.json` to the rolling
   `update-stable` or `update-beta` release the app reads.

Locally, `npm run build` still produces an unsigned, ad-hoc app for checking UI
work; it is not a release.

| Host | Artifact | Verified by |
|---|---|---|
| macOS | `.app` / `.dmg` | `node scripts/verify-macos-package.mjs` (CI runs this) |
| macOS | `Glitter.app.tar.gz` + `.sig` | signature checked by the app before install |
| macOS | `latest.json` + `SHA256SUMS.txt` | `tests/release-manifest.test.mjs` |

Run the delegated approval and thread lifecycle smoke check against a macOS bundle:

```bash
node scripts/verify-packaged-approval.mjs "/Applications/Glitter.app"
```

It uses a temporary workspace and session store and a loopback fixture provider,
with no real account or API key. It checks delegated approval, bridge-to-CLI
writer handoff, transcript pagination against the JSON export, a fork at a
conversation boundary, permanent deletion of parent and child logs, cold index
recovery without resurrecting deleted threads, shell state across turns and on
reopen, non-fatal post-tool hooks with bounded model-visible output, CLI
rename/pin/fork/export/delete of threads the bridge shares (with no provider
call), and that a CLI resume from another folder inherits neither that folder's
allow rules nor its trust. It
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

The macOS package job runs both fixture scripts against the bundle downloaded
from CI artifacts. These checks require no provider credentials or signing;
they do not replace clean-Mac, Gatekeeper, or authenticated checks.

## 5. Pre-flight manual check

These cannot be automated in CI and must be signed off by a person:

- [ ] Folder picker and save dialog actually appear and return a grant.
- [ ] First-launch Gatekeeper prompt behaves as documented.
- [ ] Update feed installs a newer build and refuses an unsigned one.
- [ ] Cold start from Finder is within the 5 s budget.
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

Publishing is automatic once the tag's job is green (§4). Rollback is
**restore the previous artifact**, because the updater only moves forward:

1. Pull the previous release's `latest.json` from its versioned release (every
   release keeps its own copy, so the feed a build was shipped with is
   recoverable).
2. Upload it back over the rolling feed with
   `gh release upload update-stable latest.json --clobber`, so no user is
   offered the bad build again.
3. Delete or unpublish the bad release so its `.dmg` and updater archive cannot
   be downloaded.
4. Users already on the bad build must reinstall manually — there is no
   downgrade path.
5. Post the incident in `CHANGELOG.md` under the offending version.

Because rollback is manual and destructive to user state, ship behind a staged
rollout once more than one build is in the wild: the updater always asks before
installing, so a feed mistake reaches only people who press **Install now**
during the window before step 2.

### What the app does with the feed

Settings → About → Updates shows the running version and the channel. Checking
asks the native side, which reads only the feed constant for that channel
(`apps/desktop/src-tauri/src/update.rs`); the renderer cannot name a URL. A found
release is described, and nothing is downloaded until **Install now**. The app
verifies the signature, installs in place and then says **Restart Glitter**;
it never restarts for you. Progress and failures arrive as `update:progress` and
`update:state` events, and a failed install leaves the current app untouched.

The app never polls and never checks at launch: a check is a request the person
makes, so installing Glitter does not add a network call nobody asked for.

For recovery and safe diagnostic collection, see [Operating Glitter](OPERATIONS.md).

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
