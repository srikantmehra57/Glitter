# Architecture

Glitter is a coding-agent app with its own agent harness. The
built-in **Harness** agent calls model providers directly with the user's own
keys and runs its tools inside the workspace (see `packages/glitter-harness/src/harness`).
Harness is the only agent runtime. Glitter no longer starts external Muse or
ACP agent CLIs. Their session histories remain in their own data directories.

## Processes

```mermaid
flowchart LR
  UI["Renderer<br/>React 19 + Zustand<br/>apps/desktop/src"]
  Shell["Native shell<br/>Rust + Tauri 2<br/>apps/desktop/src-tauri"]
  Bridge["Bridge<br/>Node, bundled runtime<br/>packages/glitter-harness"]
  Providers["Model providers<br/>Anthropic, OpenAI-compatible,<br/>local servers"]
  Browser["Managed Chromium<br/>fresh workspace contexts"]
  OS[("OS keychain<br/>app data · logs<br/>git · dialogs")]

  UI -- "invoke()" --> Shell
  Shell -- "bridge-line events" --> UI
  Shell -- "NDJSON over stdio" --> Bridge
  Bridge -- "HTTPS, user's keys<br/>(built-in harness)" --> Providers
  Bridge -- "Playwright" --> Browser
  Browser -- "screenshots + frames" --> Bridge
  Shell --> OS
```

## The renderer is untrusted

The native shell owns workspace grants, credentials, executable selection and
OS access because the webview can be compromised. Bind privileged operations
to the authorized grant and session. The renderer shows the Harness journal's
projection, which keeps transcript truth and recovery with one writer.

The bridge applies a second boundary to the processes it starts. Changes to
the app's own Git, filesystem and browser operations still need a native
authority review. The child-process sandbox applies only to the child.

See [DECISIONS.md](DECISIONS.md) for the rationale and
[`tests/bridge-parity.test.mjs`](../tests/bridge-parity.test.mjs) for the
renderer, native validation and preview contracts.

## State and persistence

| Data | Where | Owner |
|---|---|---|
| UI state, threads, transcripts in view | Zustand store (`useAppStore`, `apps/desktop/src/lib/store.ts`, composed from `lib/slices/`) | Renderer |
| Settings (`DEFAULT_SETTINGS` in `types.ts`) and session memory (drafts, titles, pins, layout) | `glitter.json` in the app data dir, written atomically by the native `persist_store_atomic` (temp file + rename, `.bak` kept, corrupt file quarantined) | `settingsPersistence.ts`, `sessionMemory.ts` |
| Provider keys (BYOK), workspace grants | OS keyring, service `com.glitter.desktop` | `credentials.rs`, `grants.rs` |
| App and security logs | OS log dir (`glitter.log`, `security-audit.log`) | `logging.rs`, `logger.ts` |
| Session history | JSONL files in `<app data>/harness` (`GLITTER_HARNESS_DIR`) | `harness/store.ts` |
| Data of a Muse Code install (bundle id `com.musecode.desktop`) | Moved into the folders and keychain service above on first launch; its worktrees stay in its old data folder | `legacy.rs` |

## Browser

The mock preview exercises UI without a model provider or native process. The
controlled Browser has a separate, non-persistent context for each thread or
workspace draft. Agent tools and panel controls share that context so the
user can see and take over the same page. See [DECISIONS.md](DECISIONS.md) for
its grant, approval and screenshot rules.
