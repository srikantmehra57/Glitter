use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[cfg(target_os = "macos")]
mod app_icon;
mod bridge;
mod catalog;
mod credentials;
mod deletions;
mod dto;
mod exec;
mod extensions;
mod framing;
mod git;
mod grants;
mod hook_convert;
mod legacy;
mod logging;
mod mcp_consent;
mod plugins;
mod process;
mod snapshots;
mod store;
mod terminal;
mod update;
mod worktrees;

use bridge::*;
use git::*;
use grants::*;
use logging::*;
use store::*;

struct AppState {
    bridge: Mutex<Option<Bridge>>,
    /// Native workspace grants: id -> canonical root. Minted ONLY by the
    /// native folder picker, or derived by `git_worktree_create` for a
    /// worktree of an already granted repository (or loaded from the keyring
    /// entry the renderer cannot write); the renderer can reference an id but
    /// never create or widen one.
    grants: Mutex<HashMap<String, PathBuf>>,
    /// Live session bindings: Harness session id -> grant id. Learned ONLY by
    /// snooping bridge responses for calls the native side authorized, so a
    /// renderer-nominated session id outside every grant stays unusable.
    sessions: Mutex<HashMap<String, String>>,
    /// Insertion/refresh order for `sessions`, so cap eviction drops the oldest
    /// bindings rather than a random `HashMap` bucket.
    session_order: Mutex<VecDeque<String>>,
    /// Live approval ownership: approval id -> (session id, grant id).
    /// Snooped from `approval` events; `decideApproval` must present the
    /// owning session, since the bridge itself ignores the session field.
    approvals: Mutex<HashMap<String, (String, String)>>,
    /// In-flight bridge calls awaiting a response, for grant attribution.
    pending: Mutex<HashMap<String, PendingCall>>,
    /// Turn files are captured natively before a submit enters the bridge.
    snapshots: Mutex<snapshots::Snapshots>,
    /// Interactive shells behind the terminal pane.
    terminals: Mutex<terminal::Terminals>,
    dropped_paths: Mutex<HashSet<PathBuf>>,
    /// Derived worktree grant id -> active writer session id. Prevents concurrent writes inside one worktree.
    writer_leases: Mutex<HashMap<String, String>>,
    /// SHA-256 pins for every spawned executable (the bundled runtime, Chromium).
    exec_pins: exec::ExecPins,
    /// Workspace trust and configuration-bound MCP startup permission.
    workspace_security: mcp_consent::WorkspaceSecurity,
    /// One in-app update install at a time (D3.1).
    updates: std::sync::Arc<update::Updates>,
}

impl AppState {
    fn new() -> Self {
        AppState {
            bridge: Mutex::new(None),
            grants: Mutex::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
            session_order: Mutex::new(VecDeque::new()),
            approvals: Mutex::new(HashMap::new()),
            pending: Mutex::new(HashMap::new()),
            snapshots: Mutex::new(snapshots::Snapshots::default()),
            terminals: Mutex::new(terminal::Terminals::default()),
            dropped_paths: Mutex::new(HashSet::new()),
            writer_leases: Mutex::new(HashMap::new()),
            exec_pins: exec::ExecPins::new(),
            workspace_security: mcp_consent::WorkspaceSecurity::default(),
            updates: std::sync::Arc::new(update::Updates::default()),
        }
    }
}

/// Bytes read from a workspace `AGENTS.md`; only an excerpt is ever shown.
const RULES_PREVIEW_LIMIT: u64 = 64 * 1024;
fn valid_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 512 && id.chars().all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
}

/// GUI-launched apps do not inherit the user's shell PATH, so Homebrew,
/// ~/.local/bin, nvm, and similar installs are invisible to a bare `which`.
fn extra_bin_dirs() -> Vec<PathBuf> {
    extra_bin_dirs_for(dirs::home_dir().as_deref(), &|key| std::env::var_os(key))
}

fn extra_bin_dirs_for(home: Option<&Path>, env: &impl Fn(&str) -> Option<std::ffi::OsString>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let setting = |key| env(key).map(PathBuf::from).filter(|path| path.is_absolute());
    for key in ["VIRTUAL_ENV", "CONDA_PREFIX", "JAVA_HOME", "JDK_HOME", "GOROOT"] {
        if let Some(root) = setting(key) {
            dirs.push(root.join("bin"));
        }
    }
    if let Some(home) = home {
        let root = |key, fallback| setting(key).unwrap_or_else(|| home.join(fallback));
        dirs.extend([
            home.join(".local/bin"),
            root("CARGO_HOME", ".cargo").join("bin"),
            root("PYENV_ROOT", ".pyenv").join("shims"),
            root("PYENV_ROOT", ".pyenv").join("bin"),
            root("RBENV_ROOT", ".rbenv").join("shims"),
            root("RBENV_ROOT", ".rbenv").join("bin"),
            root("BUN_INSTALL", ".bun").join("bin"),
            root("VOLTA_HOME", ".volta").join("bin"),
            root("ASDF_DATA_DIR", ".asdf").join("shims"),
            home.join(".nodenv/shims"),
            root("MISE_DATA_DIR", ".local/share/mise").join("shims"),
            home.join(".local/share/fnm/aliases/default/bin"),
        ]);
        let nvm = root("NVM_DIR", ".nvm");
        if let Some(bin) = nvm_default_bin(&nvm) {
            dirs.push(bin);
        } else if !nvm.join("alias/default").exists() {
            dirs.push(nvm.join("current/bin"));
        }
        if let Some(paths) = env("GOPATH").filter(|value| !value.is_empty()) {
            dirs.extend(std::env::split_paths(&paths).filter(|path| path.is_absolute()).map(|path| path.join("bin")));
        } else {
            dirs.push(home.join("go/bin"));
        }
    }
    dirs.extend([PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/opt/homebrew/opt/node/bin"), PathBuf::from("/usr/local/bin"), PathBuf::from("/usr/local/opt/node/bin")]);
    dirs
}

/// Resolve installed nvm versions and bounded alias files without running shell
/// startup files. Version order is numeric (v24.10.0 follows v24.9.0).
fn nvm_default_bin(root: &Path) -> Option<PathBuf> {
    fn version(value: &str) -> Option<Vec<u32>> {
        let parts: Vec<_> = value.strip_prefix('v').unwrap_or(value).split('.').collect();
        if parts.is_empty() || parts.len() > 3 || parts.iter().any(|part| part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit())) {
            return None;
        }
        parts.into_iter().map(|part| part.parse().ok()).collect()
    }
    fn alias(root: &Path, name: &str) -> Option<String> {
        if name.len() > 128 || name.split('/').any(|part| part.is_empty() || part == "." || part == ".." || !part.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-*".contains(&byte))) {
            return None;
        }
        let mut value = String::new();
        std::fs::File::open(root.join("alias").join(name)).ok()?.take(1025).read_to_string(&mut value).ok()?;
        (value.len() <= 1024).then(|| value.trim().to_string())
    }
    let mut versions: Vec<_> = std::fs::read_dir(root.join("versions/node")).ok()?.flatten().filter_map(|entry| {
        let number = version(entry.file_name().to_str()?)?;
        (number.len() == 3 && entry.path().join("bin").is_dir()).then(|| (number, entry.path().join("bin")))
    }).collect();
    versions.sort_by(|a, b| b.0.cmp(&a.0));
    let mut selector = if root.join("alias/default").exists() { alias(root, "default")? } else { "node".into() };
    let mut seen = HashSet::new();
    for _ in 0..8 {
        if !seen.insert(selector.clone()) {
            return None;
        }
        if let Some(prefix) = version(&selector) {
            return versions.into_iter().find(|(number, _)| number.starts_with(&prefix)).map(|(_, bin)| bin);
        }
        if selector == "node" || selector == "stable" {
            return versions.into_iter().next().map(|(_, bin)| bin);
        }
        selector = alias(root, &selector)?;
    }
    None
}

fn augmented_path() -> std::ffi::OsString {
    let mut dirs: Vec<PathBuf> = extra_bin_dirs().into_iter().filter(|path| path.is_dir()).collect();
    if let Some(current) = std::env::var_os("PATH") {
        for part in std::env::split_paths(&current) {
            if !part.as_os_str().is_empty() && !dirs.contains(&part) {
                dirs.push(part);
            }
        }
    }
    std::env::join_paths(&dirs).unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

fn command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(program);
    cmd.env("PATH", augmented_path());
    cmd
}

/// Snapshot lifecycle observes the trusted bridge before relaying terminals to
/// React. Queued/external starts are never given a late, invented baseline.
fn observe_snapshots<R: Runtime>(app: &AppHandle<R>, value: &Value) {
    let state = app.state::<AppState>();
    let event = value.get("event").and_then(Value::as_str).unwrap_or("");
    let payload = &value["payload"];
    // Streaming deltas and ordinary facts have no snapshot work. In
    // particular, do not put every token behind the native git write lock.
    if value.get("id").is_none() && !matches!(event, "turnStarted" | "turnCompleted" | "turnError" | "hostStopping" | "hostExit" | "bridgeExit" | "connectionError" | "agentExit") && !(event == "item" && (payload["item"]["kind"].as_str() == Some("userShell") || matches!(payload["item"]["status"].as_str(), Some("inProgress" | "running")))) {
        return;
    }
    let binding = payload.get("sessionId").and_then(Value::as_str).and_then(|session| require_session(&state, session).ok()).and_then(|grant| grant_root(&state, &grant).ok().map(|root| (grant, root)));
    if matches!(event, "turnCompleted" | "turnError") {
        if let Some((grant, root)) = &binding {
            let session = payload.get("sessionId").and_then(Value::as_str).unwrap_or("");
            let infos = snapshot_window(root, || {
                if let Ok(mut snapshots) = state.snapshots.lock() {
                    snapshots.response(value);
                    snapshots.event_deferred(event, payload, Some((grant, root.as_path())))
                } else { Vec::new() }
            }, |infos, clean| {
                let safe = clean && snapshot_owner(&state, grant, session).ok().as_ref() == Some(root);
                if let Ok(mut snapshots) = state.snapshots.lock() {
                    infos.into_iter().map(|info| snapshots.finish_validation(&info, safe)).collect::<Vec<_>>()
                } else { Vec::new() }
            });
            for info in infos {
                let _ = app.emit("bridge-line", json!({ "type": "event", "event": "turnSnapshot", "payload": info }));
            }
            return;
        }
    }
    let _write = git_write_lock();
    if let Ok(mut snapshots) = state.snapshots.lock() {
        snapshots.response(value);
        for info in snapshots.event(event, payload, binding.as_ref().map(|(grant, root)| (grant.as_str(), root.as_path()))) {
            let _ = app.emit("bridge-line", json!({ "type": "event", "event": "turnSnapshot", "payload": info }));
        }
    };
}

fn snapshot_owner(state: &AppState, grant: &str, session: &str) -> Result<PathBuf, String> {
    let root = grant_root(state, grant)?;
    if require_session(state, session)? != grant {
        return Err("That thread does not belong to this workspace.".into());
    }
    Ok(root)
}

#[tauri::command]
async fn turn_snapshots<R: Runtime>(app: AppHandle<R>, grant_id: String, session_id: String) -> Result<Vec<snapshots::TurnSnapshot>, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let root = snapshot_owner(&state, &grant_id, &session_id)?;
        let _write = git_write_lock();
        let mut snapshots = state.snapshots.lock().map_err(|_| "Snapshot storage is unavailable.")?;
        snapshots.open(app.path().app_data_dir().map_err(|_| "Snapshot storage is unavailable.")?.join("turn-snapshots"))?;
        snapshot_owner(&state, &grant_id, &session_id)?;
        Ok(snapshots.list(&grant_id, &root, &session_id))
    })
    .await
}

#[tauri::command]
async fn turn_snapshot_restore<R: Runtime>(app: AppHandle<R>, grant_id: String, session_id: String, snapshot_id: String, reapply: bool) -> Result<snapshots::RestoreResult, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let root = snapshot_owner(&state, &grant_id, &session_id)?;
        let _write = git_write_lock();
        record_workspace_mutation(&root);
        let mut snapshots = state.snapshots.lock().map_err(|_| "Snapshot storage is unavailable.")?;
        snapshots.open(app.path().app_data_dir().map_err(|_| "Snapshot storage is unavailable.")?.join("turn-snapshots"))?;
        // Resolve again after waiting behind another native mutation.
        snapshot_owner(&state, &grant_id, &session_id)?;
        snapshots.restore(&grant_id, &root, &session_id, &snapshot_id, reapply)
    })
    .await
}

/// Restore only the files changed after one tool call. The renderer cannot
/// nominate paths or trees; it names a tool item the native side recorded.
#[tauri::command]
async fn turn_snapshot_rewind_step<R: Runtime>(app: AppHandle<R>, grant_id: String, session_id: String, snapshot_id: String, item_id: String) -> Result<snapshots::RestoreResult, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let root = snapshot_owner(&state, &grant_id, &session_id)?;
        let _write = git_write_lock();
        record_workspace_mutation(&root);
        let mut snapshots = state.snapshots.lock().map_err(|_| "Snapshot storage is unavailable.")?;
        snapshots.open(app.path().app_data_dir().map_err(|_| "Snapshot storage is unavailable.")?.join("turn-snapshots"))?;
        // Resolve again after waiting behind another native mutation.
        snapshot_owner(&state, &grant_id, &session_id)?;
        snapshots.rewind_to_step(&grant_id, &root, &session_id, &snapshot_id, &item_id)
    })
    .await
}

#[tauri::command]
async fn turn_snapshots_forget<R: Runtime>(app: AppHandle<R>, grant_id: String, session_id: String) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<AppState>();
        snapshot_owner(&state, &grant_id, &session_id)?;
        let _write = git_write_lock();
        let mut snapshots = state.snapshots.lock().map_err(|_| "Snapshot storage is unavailable.")?;
        snapshots.open(app.path().app_data_dir().map_err(|_| "Snapshot storage is unavailable.")?.join("turn-snapshots"))?;
        snapshot_owner(&state, &grant_id, &session_id)?;
        snapshots.forget(&grant_id, &session_id)
    })
    .await
}

/// Mutations are journalled while holding GIT_WRITE_LOCK. Snapshot scans can
/// then run without that global lock and fail closed if a native write touched
/// the same workspace during the scan. The bounded journal fails closed if a
/// particularly busy scan outlives the retained history.
#[derive(Default)]
struct WorkspaceMutations {
    sequence: u64,
    discarded_through: u64,
    entries: VecDeque<(u64, PathBuf)>,
}

impl WorkspaceMutations {
    fn record(&mut self, root: &Path) {
        self.sequence = self.sequence.saturating_add(1);
        self.entries.push_back((self.sequence, root.to_path_buf()));
        if self.entries.len() > 4096 {
            if let Some((sequence, _)) = self.entries.pop_front() { self.discarded_through = sequence; }
        }
    }

    fn changed_since(&self, root: &Path, sequence: u64) -> bool {
        sequence < self.discarded_through || self.entries.iter().any(|(at, path)| *at > sequence && (root.starts_with(path) || path.starts_with(root)))
    }
}

static WORKSPACE_MUTATIONS: Mutex<WorkspaceMutations> = Mutex::new(WorkspaceMutations { sequence: 0, discarded_through: 0, entries: VecDeque::new() });

/// Caller holds GIT_WRITE_LOCK and records before touching the workspace.
fn record_workspace_mutation(root: &Path) {
    WORKSPACE_MUTATIONS.lock().unwrap_or_else(|error| error.into_inner()).record(root);
}

/// Run expensive snapshot I/O without GIT_WRITE_LOCK. The finish callback runs
/// under the lock and must validate ownership and publish or reject the result.
fn snapshot_window<T, U>(root: &Path, capture: impl FnOnce() -> T, finish: impl FnOnce(T, bool) -> U) -> U {
    let sequence = {
        let _write = git_write_lock();
        WORKSPACE_MUTATIONS.lock().unwrap_or_else(|error| error.into_inner()).sequence
    };
    let result = capture();
    let _write = git_write_lock();
    let clean = !WORKSPACE_MUTATIONS.lock().unwrap_or_else(|error| error.into_inner()).changed_since(root, sequence);
    finish(result, clean)
}

const FILE_INDEX_LIMIT: usize = 20_000;
/// Dirs the fallback walk never descends into: VCS metadata, dependency and
/// build outputs, tooling caches, and every dot-directory.
const FILE_INDEX_SKIP: &[&str] = &[".git", "node_modules", "target", "dist", ".tooling"];

/// Repo-relative forward-slash paths for @-mentions: `git ls-files` (tracked +
/// untracked-but-not-ignored) when the grant is a repo, else a bounded walk.
#[tauri::command]
async fn list_workspace_files(state: State<'_, AppState>, grant_id: String) -> Result<Vec<String>, String> {
    let root = grant_root(&state, &grant_id)?;
    // `git ls-files` (or a directory walk) over a large repository is the
    // slowest thing the shell does on a timer; it must not hold the UI thread.
    blocking(move || workspace_files_for(&root)).await
}

fn workspace_files_for(root: &Path) -> Result<Vec<String>, String> {
    if !root.exists() {
        return Err("Workspace folder no longer exists".into());
    }
    if let Ok(listed) = run_git(root, &["ls-files", "--cached", "--others", "--exclude-standard", "-z"]) {
        let mut files: Vec<String> = listed.split('\0').filter(|entry| !entry.is_empty()).take(FILE_INDEX_LIMIT).map(str::to_string).collect();
        files.sort();
        return Ok(files);
    }
    let mut files = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            if name.starts_with('.') || FILE_INDEX_SKIP.contains(&name) {
                continue;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                stack.push(entry.path());
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            if let Ok(relative) = entry.path().strip_prefix(root) {
                files.push(relative.to_string_lossy().replace('\\', "/"));
                if files.len() >= FILE_INDEX_LIMIT {
                    files.sort();
                    return Ok(files);
                }
            }
        }
    }
    files.sort();
    Ok(files)
}

/// Bytes of one file the viewer shows. Larger files come back cut, and say so.
const FILE_VIEW_LIMIT: u64 = 256 * 1024;

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WorkspaceFile {
    path: String,
    /// Absent when the file is not shown; `skipped` then says why.
    #[serde(skip_serializing_if = "Option::is_none")]
    content: Option<String>,
    size: u64,
    truncated: bool,
    /// `binary` when the bytes are not text.
    #[serde(skip_serializing_if = "Option::is_none")]
    skipped: Option<String>,
}

/// Read one file for the read-only viewer. The renderer names a path relative
/// to its grant; the read is confined to the grant's root, to regular files,
/// and to a byte ceiling.
#[tauri::command]
async fn read_workspace_file(state: State<'_, AppState>, grant_id: String, path: String) -> Result<WorkspaceFile, String> {
    let root = grant_root(&state, &grant_id)?;
    blocking(move || read_workspace_file_at(&root, &path)).await
}

fn read_workspace_file_at(root: &Path, raw: &str) -> Result<WorkspaceFile, String> {
    use std::path::Component;
    let invalid = || "That file path is not valid.".to_string();
    if raw.is_empty() || raw.len() > DISCARD_PATH_LEN || raw.contains('\0') {
        return Err(invalid());
    }
    let candidate = Path::new(raw);
    // Relative, no `..`, and never git's own metadata: `.git/config` can hold
    // credentials, and nothing a user browses for lives there.
    if candidate.is_absolute() || !candidate.components().all(|part| matches!(part, Component::Normal(name) if !name.to_string_lossy().eq_ignore_ascii_case(".git"))) {
        return Err(invalid());
    }
    // Canonical containment: a symlink inside the workspace cannot point the
    // read at a file outside it.
    let canon = root.join(candidate).canonicalize().map_err(|_| "That file is no longer available.".to_string())?;
    if !canon.starts_with(root) || canon.strip_prefix(root).map(|rest| rest.components().any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))).unwrap_or(true) {
        return Err("Viewing files is limited to the current workspace.".into());
    }
    let meta = std::fs::metadata(&canon).map_err(|_| "That file is no longer available.".to_string())?;
    if !meta.is_file() {
        return Err("Only regular files can be viewed.".into());
    }
    let file = std::fs::File::open(&canon).map_err(|err| format!("Could not open the file: {err}"))?;
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut std::io::Read::take(file, FILE_VIEW_LIMIT), &mut bytes).map_err(|err| format!("Could not read the file: {err}"))?;
    let size = meta.len();
    let path = raw.replace('\\', "/");
    if bytes.iter().take(8192).any(|byte| *byte == 0) {
        return Ok(WorkspaceFile {
            path,
            content: None,
            size,
            truncated: false,
            skipped: Some("binary".into()),
        });
    }
    let truncated = size > bytes.len() as u64;
    // A cut can land inside a multi-byte character; drop the broken tail rather than show a replacement mark.
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(err) if truncated && err.utf8_error().error_len().is_none() => {
            let valid = err.utf8_error().valid_up_to();
            String::from_utf8_lossy(&err.into_bytes()[..valid]).into_owned()
        }
        Err(err) => String::from_utf8_lossy(err.as_bytes()).into_owned(),
    };
    Ok(WorkspaceFile {
        path,
        content: Some(text),
        size,
        truncated,
        skipped: None,
    })
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TrustSkill {
    name: String,
    description: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TrustRules {
    path: String,
    excerpt: String,
    truncated: bool,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TrustPreview {
    skills: Vec<TrustSkill>,
    rules: Option<TrustRules>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeSessionRow {
    session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    custom_title: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pinned: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    archived: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    order: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    native_managed: Option<bool>,
    workspace_root: String,
    updated_at: String,
    status: &'static str,
}

fn valid_harness_session_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("h-") else {
        return false;
    };
    (8..=64).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Session id -> grant id pairs read from the native index, for `bind_sessions`.
type SessionBindings = Vec<(String, String)>;

/// Fast-path read of `harness/index.json` + `deletions.json` so projects and
/// threads populate immediately on launch before Node starts. Returns `None`
/// whenever the index is missing alongside `.jsonl` logs or fails validation,
/// letting the bridge's `SessionStore` run its backup recovery & repair notice.
fn read_native_sessions(
    harness_dir: &Path,
    granted: &[(String, PathBuf)],
) -> Option<(Vec<NativeSessionRow>, SessionBindings)> {
    let index_path = harness_dir.join("index.json");
    let index_raw = match std::fs::read_to_string(&index_path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let has_logs = std::fs::read_dir(harness_dir.join("sessions"))
                .ok()
                .is_some_and(|entries| {
                    entries
                        .flatten()
                        .any(|entry| entry.file_name().to_str().is_some_and(|name| name.ends_with(".jsonl")))
                });
            if has_logs {
                return None;
            }
            return Some((Vec::new(), Vec::new()));
        }
        Err(_) => return None,
    };
    let parsed_index: Vec<Value> = serde_json::from_str(&index_raw).ok()?;
    let mut deleted: HashSet<String> = HashSet::new();
    let deletions_path = harness_dir.join("deletions.json");
    match std::fs::read_to_string(&deletions_path) {
        Ok(raw) => {
            let journal: Value = serde_json::from_str(&raw).ok()?;
            if journal.get("version").and_then(Value::as_u64) != Some(1) {
                return None;
            }
            let receipts = journal.get("deletions").and_then(Value::as_array)?;
            for receipt in receipts {
                if receipt.get("state").and_then(Value::as_str) != Some("complete") {
                    continue;
                }
                if let Some(ids) = receipt.get("sessionIds").and_then(Value::as_array) {
                    for id in ids {
                        if let Some(id) = id.as_str() {
                            deleted.insert(id.to_string());
                        }
                    }
                }
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return None,
    }

    let mut by_root: HashMap<PathBuf, String> = HashMap::with_capacity(granted.len());
    for (grant_id, root) in granted {
        by_root.entry(root.clone()).or_insert_with(|| grant_id.clone());
    }
    let mut canon_cache: HashMap<String, Option<PathBuf>> = HashMap::new();
    let mut seen_ids: HashSet<String> = HashSet::with_capacity(parsed_index.len());
    let mut rows: Vec<NativeSessionRow> = Vec::new();
    let mut bindings: Vec<(String, String)> = Vec::new();

    for entry in &parsed_index {
        let obj = entry.as_object()?;
        let session_id = obj.get("sessionId").and_then(Value::as_str)?;
        if !valid_harness_session_id(session_id) || !seen_ids.insert(session_id.to_string()) {
            return None;
        }
        let workspace_root = obj.get("workspaceRoot").and_then(Value::as_str)?;
        let _created_at = obj.get("createdAt").and_then(Value::as_str)?;
        let updated_at = obj.get("updatedAt").and_then(Value::as_str)?;
        let title_val = obj.get("title")?;
        let title = if title_val.is_null() {
            None
        } else {
            Some(title_val.as_str()?.to_string())
        };
        let check_opt_bool = |key: &str| -> Option<Option<bool>> {
            match obj.get(key) {
                None => Some(None),
                Some(v) => v.as_bool().map(Some),
            }
        };
        let custom_title = check_opt_bool("customTitle")?;
        let pinned = check_opt_bool("pinned")?;
        let archived = check_opt_bool("archived")?;
        let native_managed = check_opt_bool("nativeManaged")?;
        let order = match obj.get("order") {
            None => None,
            Some(v) => Some(v.as_i64()?),
        };
        if deleted.contains(session_id) {
            continue;
        }
        if obj.get("delegation").is_some_and(|v| !v.is_null()) {
            continue;
        }
        if obj.get("sideChat").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let direct_grant = by_root.get(Path::new(workspace_root));
        let matched_grant = if let Some(grant) = direct_grant {
            Some(grant.clone())
        } else {
            let canon = canon_cache
                .entry(workspace_root.to_string())
                .or_insert_with(|| PathBuf::from(workspace_root).canonicalize().ok());
            canon.as_ref().and_then(|path| by_root.get(path)).cloned()
        };
        let Some(grant_id) = matched_grant else {
            continue;
        };
        bindings.push((session_id.to_string(), grant_id));
        rows.push(NativeSessionRow {
            session_id: session_id.to_string(),
            name: title.clone(),
            title,
            custom_title,
            pinned,
            archived,
            order,
            native_managed,
            workspace_root: workspace_root.to_string(),
            updated_at: updated_at.to_string(),
            status: "idle",
        });
    }
    rows.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Some((rows, bindings))
}

/// Fast-path native session listing across one or more granted workspaces so
/// the sidebar renders all threads without waiting for the Node bridge to boot.
/// Sessions returned here are bound to their authorizing grants natively.
#[tauri::command]
async fn list_sessions_native(app: AppHandle, grant_ids: Vec<String>) -> Result<Option<Vec<NativeSessionRow>>, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let Ok(base) = app.path().app_data_dir() else {
            return Ok(None);
        };
        let harness_dir = base.join("harness");
        let granted: Vec<(String, PathBuf)> = {
            let grants = state.grants.lock().map_err(|err| err.to_string())?;
            grant_ids
                .into_iter()
                .take(256)
                .filter(|id| valid_grant_id(id))
                .filter_map(|id| grants.get(&id).cloned().map(|root| (id, root)))
                .collect()
        };
        if granted.is_empty() {
            return Ok(Some(Vec::new()));
        }
        let Some((rows, bindings)) = read_native_sessions(&harness_dir, &granted) else {
            return Ok(None);
        };
        if !bindings.is_empty() {
            // Preserve lock order `grants -> sessions` so revocation stays atomic.
            let grants = state.grants.lock().map_err(|err| err.to_string())?;
            let mut by_grant: HashMap<String, Vec<String>> = HashMap::new();
            for (session_id, grant_id) in bindings {
                if grants.contains_key(&grant_id) {
                    by_grant.entry(grant_id).or_default().push(session_id);
                }
            }
            for (grant_id, session_ids) in by_grant {
                bind_sessions(&state, session_ids, &grant_id);
            }
        }
        Ok(Some(rows))
    })
    .await
}

/// Run blocking native work (subprocesses, hashing, big file reads, keyring
/// I/O) on the blocking pool. A plain `#[tauri::command] fn` executes on the
/// main thread, which is also the window's event loop: anything slow in there
/// freezes dragging, resizing, menus and event delivery for its duration.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|err| format!("A background task failed: {err}"))?
}

/// Full tool output the viewer offers to save: large enough for several
/// `item/readOutput` pages, small enough to keep one dialog write sane.
const OUTPUT_SAVE_LIMIT: usize = 32 * 1024 * 1024;

fn read_rules_preview(root: &Path) -> Option<TrustRules> {
    let root = root.canonicalize().ok()?;
    let path = root.join("AGENTS.md").canonicalize().ok()?;
    if !path.starts_with(&root) || !path.is_file() {
        return None;
    }
    // Only the first 64 KiB is ever shown, so never read past it: an AGENTS.md
    // that is simply enormous would otherwise allocate without bound.
    let file = std::fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    let mut reader = std::io::Read::take(file, RULES_PREVIEW_LIMIT);
    let read = std::io::Read::read_to_end(&mut reader, &mut bytes).ok()?;
    if read == 0 {
        return None;
    }
    let text = String::from_utf8_lossy(&bytes);
    let excerpt: String = text.chars().take(2000).collect();
    let truncated = text.len() > excerpt.len() || read == RULES_PREVIEW_LIMIT as usize;
    Some(TrustRules {
        path: "AGENTS.md".into(),
        excerpt,
        truncated,
    })
}

/// Project skill folders the Harness loads from a trusted workspace, in its
/// discovery order (`harness/skills.ts`).
const PROJECT_SKILL_DIRS: &[&str] = &[".glitter/skills", ".agents/skills"];
/// Bytes read from one `SKILL.md`; the name and description sit in its front matter.
const SKILL_PREVIEW_LIMIT: u64 = 16 * 1024;
const SKILL_PREVIEW_COUNT: usize = 200;

/// The `name` and `description` fields of a `SKILL.md` front matter block.
fn skill_front_matter(text: &str) -> (Option<String>, Option<String>) {
    let mut lines = text.lines();
    if lines.next().map(str::trim) != Some("---") {
        return (None, None);
    }
    let (mut name, mut description) = (None, None);
    for line in lines {
        if line.trim() == "---" {
            break;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim().trim_matches(|ch| ch == '"' || ch == '\'').trim().to_string();
        if value.is_empty() {
            continue;
        }
        match key.trim() {
            "name" => name = Some(value),
            "description" => description = Some(value),
            _ => {}
        }
    }
    (name, description)
}

/// The skills a trusted workspace would contribute: one per folder holding a
/// `SKILL.md` under the project skill roots. A nearer root wins a duplicate
/// name, as in the Harness. Symlinks out of the workspace are skipped.
fn project_skills(root: &Path) -> Vec<TrustSkill> {
    let Ok(root) = root.canonicalize() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut skills = Vec::new();
    for dir in PROJECT_SKILL_DIRS {
        let Ok(entries) = std::fs::read_dir(root.join(dir)) else {
            continue;
        };
        let mut folders: Vec<PathBuf> = entries.filter_map(Result::ok).map(|entry| entry.path()).collect();
        folders.sort();
        for folder in folders {
            let Ok(file) = folder.join("SKILL.md").canonicalize() else {
                continue;
            };
            if !file.starts_with(&root) || !file.is_file() {
                continue;
            }
            let Ok(handle) = std::fs::File::open(&file) else {
                continue;
            };
            let mut bytes = Vec::new();
            if std::io::Read::read_to_end(&mut std::io::Read::take(handle, SKILL_PREVIEW_LIMIT), &mut bytes).is_err() {
                continue;
            }
            let (name, description) = skill_front_matter(&String::from_utf8_lossy(&bytes));
            let name = name.or_else(|| folder.file_name().map(|value| value.to_string_lossy().into_owned())).unwrap_or_default();
            if name.is_empty() || !seen.insert(name.clone()) {
                continue;
            }
            skills.push(TrustSkill {
                name,
                description: description.unwrap_or_default(),
            });
            if skills.len() >= SKILL_PREVIEW_COUNT {
                return skills;
            }
        }
    }
    skills
}

/// Trusted-content preview for the workspace trust decision: the workspace
/// skills the Harness would load plus the workspace rules file. Grant-gated
/// and read-only; both halves are best-effort (an unreadable side yields
/// an empty list, never a half-invented one).
#[tauri::command]
async fn trust_preview(app: AppHandle, grant_id: String) -> Result<TrustPreview, String> {
    // Disk I/O only, but keep it off the async workers.
    blocking(move || {
        let state = app.state::<AppState>();
        let root = grant_root(&state, &grant_id)?;
        Ok(TrustPreview {
            skills: project_skills(&root),
            rules: read_rules_preview(&root),
        })
    })
    .await
}

/// Spawn a prepared command, wait at most `timeout`, and kill its whole tree
/// if it overruns. `what` names the program in the error.
fn run_bounded(mut cmd: Command, what: &str, timeout: std::time::Duration) -> Result<std::process::Output, String> {
    #[cfg(unix)]
    {
        // Own a process group so a timeout can end the whole tree, not just
        // the launcher the program spawned.
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let child = cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn().map_err(|err| format!("Could not start {what}: {err}"))?;
    let pid = child.id();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    match rx.recv_timeout(timeout) {
        Ok(output) => output.map_err(|err| format!("{what} failed: {err}")),
        Err(_) => {
            process::kill_tree_with_grace(pid, Duration::from_millis(800));
            let _ = rx.recv_timeout(Duration::from_secs(2));
            Err(format!("{what} took too long. Try again."))
        }
    }
}

/// Save fetched full output through a native save dialog. The renderer
/// supplies the bytes and a suggested file name; the destination always
/// comes from the dialog, so this is not a write-to-path primitive.
/// `base64` selects binary payloads (non-text media); otherwise `content`
/// is written as UTF-8 text.
#[tauri::command]
async fn save_output_text(app: AppHandle, window: tauri::WebviewWindow, file_name: String, content: String, base64: bool) -> Result<Option<String>, String> {
    // The save dialog waits on the user and the write can be tens of MiB, so
    // the whole call belongs on the blocking pool.
    blocking(move || {
        let bytes = if base64 {
            use base64::Engine;
            base64::engine::general_purpose::STANDARD.decode(content.as_bytes()).map_err(|_| "That output is not valid base64.".to_string())?
        } else {
            content.into_bytes()
        };
        if bytes.len() > OUTPUT_SAVE_LIMIT {
            return Err("That output is too large to save (over 32 MiB).".into());
        }
        let stem: String = file_name
            .chars()
            .map(|ch| {
                if ch.is_ascii_alphanumeric() || ch == '.' || ch == '-' || ch == '_' {
                    ch
                } else {
                    '-'
                }
            })
            .collect::<String>()
            .trim_matches('-')
            .chars()
            .take(80)
            .collect();
        let selected = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Save file")
            .set_file_name(if stem.is_empty() {
                "tool-output.txt".to_string()
            } else {
                stem
            })
            .blocking_save_file();
        let Some(path) = selected.and_then(|value| value.into_path().ok()) else {
            return Ok(None);
        };
        std::fs::write(&path, bytes).map_err(|err| format!("Could not save the output: {err}"))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

const DROP_IMAGE_LIMIT: u64 = 10 * 1024 * 1024;
const DROP_FILE_LIMIT: usize = 20;

fn drop_media_type(path: &Path) -> Option<&'static str> {
    match path.extension().and_then(|ext| ext.to_str()).map(|ext| ext.to_ascii_lowercase()).as_deref() {
        Some("png") => Some("image/png"),
        Some("jpg" | "jpeg") => Some("image/jpeg"),
        Some("gif") => Some("image/gif"),
        Some("webp") => Some("image/webp"),
        Some("avif") => Some("image/avif"),
        Some("bmp") => Some("image/bmp"),
        Some("ico") => Some("image/x-icon"),
        Some("svg") => Some("image/svg+xml"),
        Some("tif" | "tiff") => Some("image/tiff"),
        Some("heic") => Some("image/heic"),
        Some("heif") => Some("image/heif"),
        _ => None,
    }
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DroppedFile {
    path: String,
    name: String,
    is_dir: bool,
    size: u64,
    media_type: Option<String>,
    base64_data: Option<String>,
    error: Option<String>,
}

/// Inspect files from a native OS drop. Images at or under the client image
/// limit come back with base64 bytes; everything else is metadata only and the
/// UI attaches it as a file reference. Image failures keep their media type so
/// the UI still references them; only missing files (error, no media type,
/// not a dir) are skipped. Drops are user-initiated, so paths may live
/// outside the open workspaces.
#[tauri::command]
fn inspect_dropped_files(paths: Vec<String>) -> Result<Vec<DroppedFile>, String> {
    use base64::Engine;
    let engine = base64::engine::general_purpose::STANDARD;
    let mut out = Vec::new();
    for raw in paths.into_iter().take(DROP_FILE_LIMIT) {
        let path = PathBuf::from(&raw);
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or(&raw).to_string();
        let meta = std::fs::metadata(&path);
        let Ok(meta) = meta else {
            out.push(DroppedFile {
                path: raw,
                name,
                is_dir: false,
                size: 0,
                media_type: None,
                base64_data: None,
                error: Some("File no longer exists.".into()),
            });
            continue;
        };
        if meta.is_dir() {
            out.push(DroppedFile {
                path: raw,
                name,
                is_dir: true,
                size: 0,
                media_type: None,
                base64_data: None,
                error: None,
            });
            continue;
        }
        let size = meta.len();
        let media_type = drop_media_type(&path).map(str::to_string);
        if media_type.is_none() {
            out.push(DroppedFile {
                path: raw,
                name,
                is_dir: false,
                size,
                media_type: None,
                base64_data: None,
                error: None,
            });
            continue;
        }
        if size == 0 {
            out.push(DroppedFile {
                path: raw,
                name,
                is_dir: false,
                size,
                media_type,
                base64_data: None,
                error: Some("Image is empty; attached as a file reference instead.".into()),
            });
            continue;
        }
        if size > DROP_IMAGE_LIMIT {
            out.push(DroppedFile {
                path: raw,
                name,
                is_dir: false,
                size,
                media_type,
                base64_data: None,
                error: Some("Image is larger than 10 MB; attached as a file reference instead.".into()),
            });
            continue;
        }
        match std::fs::read(&path) {
            Ok(bytes) => out.push(DroppedFile {
                path: raw,
                name,
                is_dir: false,
                size,
                media_type,
                base64_data: Some(engine.encode(bytes)),
                error: None,
            }),
            Err(err) => out.push(DroppedFile {
                path: raw,
                name,
                is_dir: false,
                size,
                media_type,
                base64_data: None,
                error: Some(format!("Could not read file: {err}")),
            }),
        }
    }
    Ok(out)
}

#[tauri::command]
async fn read_dropped_files(state: State<'_, AppState>, paths: Vec<String>) -> Result<Vec<DroppedFile>, String> {
    // The guard lives in its own block: it must be gone before the await below.
    let authorized = {
        let mut grants = state.dropped_paths.lock().map_err(|err| err.to_string())?;
        let mut authorized = Vec::new();
        for raw in paths.into_iter().take(DROP_FILE_LIMIT) {
            let canonical = PathBuf::from(&raw).canonicalize().map_err(|_| "A dropped file is no longer available")?;
            if !grants.remove(&canonical) {
                return Err("File inspection requires a fresh operating-system drop event.".into());
            }
            authorized.push(canonical.to_string_lossy().into_owned());
        }
        authorized
    };
    // Up to twenty images of ten megabytes each are read and base64-encoded here.
    blocking(move || inspect_dropped_files(authorized)).await
}

/// The program for an editor id from Settings. The renderer picks an id from
/// this closed list and never names a program or a path to one. `Ok(None)` is
/// the system's default app.
fn editor_program(editor: Option<&str>) -> Result<Option<&'static str>, String> {
    Ok(match editor.unwrap_or("default") {
        "" | "default" => None,
        "vscode" => Some("Visual Studio Code"),
        "cursor" => Some("Cursor"),
        "zed" => Some("Zed"),
        "idea" => Some("IntelliJ IDEA"),
        _ => return Err("That editor is not one this app can open.".into()),
    })
}

/// Extensions the OS default handler EXECUTES rather than opens as text:
/// macOS bundles; `.command` and `.tool` scripts and `.terminal` settings,
/// which Terminal runs; Automator and AppleScript files; `.fileloc`, `.webloc`
/// and `.inetloc` links, which open whatever they point at, a local app
/// included; and Java archives, installer packages, preference panes,
/// configuration profiles, Shortcuts and screen savers, which run or install
/// code. Only a system-default open is refused: a chosen editor reads the same
/// file as a document, which is safe.
const EXECUTABLE_EXTENSIONS: &[&str] = &[
    "app", "command", "tool", "terminal", "scpt", "scptd", "applescript", "workflow", "action", "fileloc", "webloc", "inetloc", "jar", "pkg", "mpkg", "prefpane",
    "mobileconfig", "shortcut", "saver",
];

fn default_open_would_execute(path: &Path) -> bool {
    if path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| EXECUTABLE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
    {
        return true;
    }
    // The extension list misses executable files with no extension: `open`
    // runs a `+x` script or binary by type sniffing. Directories
    // keep their search bits legitimately and only reveal in a file manager,
    // so the bit alone is not enough — the check is files only.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if std::fs::metadata(path)
            .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        {
            return true;
        }
    }
    false
}

/// Whether an allowlisted editor understands a `path:line` target argument.
/// VS Code, Cursor and Zed do; IntelliJ takes `path --line N` instead, which
/// the opener cannot pass, so at-line is formatted natively below.
fn editor_supports_line(program: Option<&str>) -> bool {
    matches!(program, Some("Visual Studio Code" | "Cursor" | "Zed"))
}

#[tauri::command]
fn open_path(app: AppHandle, state: State<AppState>, path: String, grant_id: String, editor: Option<String>, line: Option<u32>) -> Result<(), String> {
    let program = editor_program(editor.as_deref())?;
    grant_root(&state, &grant_id)?;
    let Ok(canon) = PathBuf::from(&path).canonicalize() else {
        return Err("That file is no longer available.".into());
    };
    if !path_within_grant(&state, &grant_id, &canon)? {
        return Err("Opening files is limited to the current workspace.".into());
    }
    if canon.is_dir() && line.is_some() {
        return Err("A line number only applies to a file.".into());
    }
    // With no editor chosen the file goes to LaunchServices, which would run
    // these types — one click on workspace content
    // must not execute it. The canonical name is what the OS handler sees.
    if program.is_none() && default_open_would_execute(&canon) {
        return Err("This file type opens in an executable handler — use a text editor or open it from Finder.".into());
    }
    // At-line: native argv spawn of `/usr/bin/open -a <App> --args <target>`.
    // The app name comes from the closed allowlist above and the target is the
    // canonicalized, grant-checked path — never a renderer-supplied command.
    if let (Some(name), Some(line_no)) = (program, line) {
        if line_no == 0 {
            return Err("Line numbers start at 1.".into());
        }
        let mut target = canon.to_string_lossy().into_owned();
        if editor_supports_line(program) {
            target.push(':');
            target.push_str(&line_no.to_string());
        }
        let mut cmd = std::process::Command::new("/usr/bin/open");
        cmd.arg("-a").arg(name).arg("--args").arg(&target);
        if name == "IntelliJ IDEA" {
            cmd.arg("--line").arg(line_no.to_string());
        }
        return cmd.spawn().map(|mut child| {
            let _ = child.wait();
        }).map_err(|err| format!("Could not open the file in {name}. Check that it is installed, or choose another editor in Settings. ({err})"));
    }
    // Open exactly what was authorized, closing any swap window on the original string.
    app.opener().open_path(canon.to_string_lossy(), program).map_err(|err| match program {
        Some(name) => format!("Could not open the file in {name}. Check that it is installed, or choose another editor in Settings. ({err})"),
        None => err.to_string(),
    })
}

/// Only remote http(s) links may leave the app: no `file:`, custom-scheme,
/// or protocol-relative targets. Matching is case-sensitive on purpose —
/// `HTTP://` is rejected rather than normalized into an allowed URL.
fn url_open_allowed(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://")
}

/// Serialized-size bound for an IPC body before any DTO runs. Tauri parses the
/// webview's postMessage body ahead of the invoke handler, so this is the
/// earliest point native code can refuse a bloated request: it bounds the
/// retained tree ahead of `validate_params`, canonical re-serialization, and
/// the bridge write. Raw bodies arrive unparsed, so their bytes cap directly.
/// The largest legitimate payload is `sendTurn` (32 MiB images + 1 MiB text +
/// JSON overhead); 48 MiB leaves headroom under the 64 MiB frame budget.
const IPC_BODY_LIMIT: usize = 48 * 1024 * 1024;
/// Bounds walk work and structural abuse (millions of tiny nodes).
const IPC_NODE_LIMIT: usize = 1_000_000;

fn ipc_body_oversized(body: &tauri::ipc::InvokeBody) -> bool {
    match body {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.len() > IPC_BODY_LIMIT,
        tauri::ipc::InvokeBody::Json(value) => json_size_exceeded(value),
    }
}

enum Pending<'a> {
    Values(std::slice::Iter<'a, Value>),
    Entries(serde_json::map::Iter<'a>),
}

/// Depth-bounded walk: the stack holds one iterator per level, so a wide
/// payload cannot turn the walk itself into a second large allocation.
fn json_size_exceeded(root: &Value) -> bool {
    let mut bytes = 0usize;
    let mut nodes = 0usize;
    let mut stack = vec![Pending::Values(std::slice::from_ref(root).iter())];
    while let Some(top) = stack.last_mut() {
        let next = match top {
            Pending::Values(iter) => iter.next(),
            Pending::Entries(iter) => iter.next().map(|(key, value)| {
                bytes += key.len();
                value
            }),
        };
        let Some(value) = next else {
            stack.pop();
            continue;
        };
        nodes += 1;
        bytes += match value {
            Value::String(text) => text.len(),
            Value::Number(number) => number.to_string().len(),
            Value::Array(items) => {
                stack.push(Pending::Values(items.iter()));
                items.len()
            }
            Value::Object(map) => {
                stack.push(Pending::Entries(map.iter()));
                map.len()
            }
            _ => 1,
        };
        if bytes > IPC_BODY_LIMIT || nodes > IPC_NODE_LIMIT {
            return true;
        }
    }
    false
}

/// An accelerator the renderer may ask for: the platform modifier, optional
/// Shift and Alt, then one key from a closed set. This is the whole grammar
/// the shortcut table can produce, so anything else is refused before it
/// reaches the menu library.
fn valid_accelerator(value: &str) -> bool {
    let Some(rest) = value.strip_prefix("CmdOrCtrl+") else {
        return false;
    };
    let rest = rest.strip_prefix("Shift+").unwrap_or(rest);
    let key = rest.strip_prefix("Alt+").unwrap_or(rest);
    let function = key.strip_prefix('F').and_then(|n| n.parse::<u8>().ok()).is_some_and(|n| (1..=12).contains(&n));
    function || matches!(key, "Backspace" | "Tab" | "Enter") || (key.len() == 1 && key.chars().all(|ch| ch.is_ascii_uppercase() || ch.is_ascii_digit() || ",./;'\\[]=-`".contains(ch)))
}

/// Rebuild the application menu with the user's rebound accelerators. Only
/// the ids this app forwards to the renderer can be rebound, and each value
/// must be a plain accelerator; the menu's structure and labels never change.
#[tauri::command]
fn set_menu_shortcuts(app: AppHandle, accelerators: HashMap<String, String>) -> Result<(), String> {
    if accelerators.len() > APP_MENU_IDS.len() || accelerators.iter().any(|(id, value)| !APP_MENU_IDS.contains(&id.as_str()) || !valid_accelerator(value)) {
        return Err("Those shortcuts are not valid for the menu.".into());
    }
    let menu = build_app_menu(&app, &accelerators).map_err(|err| err.to_string())?;
    app.set_menu(menu).map(|_| ()).map_err(|err| err.to_string())
}

/// Open a terminal: the user's shell on a PTY, started in a granted folder.
/// Output arrives as `terminal-output` events (base64, since a chunk can end
/// mid-character) and the end of the shell as `terminal-exit`.
#[tauri::command]
async fn terminal_open(app: AppHandle, grant_id: String, cols: u16, rows: u16) -> Result<String, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        if terminal_is_disabled(&store_document_path(&app)?)? {
            return Err("The Terminal pane is turned off in Settings → General.".into());
        }
        let root = grant_root(&state, &grant_id)?;
        let handle = app.clone();
        let id = state.terminals.lock().map_err(|err| err.to_string())?.open(&grant_id, &root, cols, rows, move |id, event| {
            use base64::Engine;
            match event {
                terminal::Event::Output(bytes) => {
                    let _ = handle.emit("terminal-output", json!({ "id": id, "data": base64::engine::general_purpose::STANDARD.encode(bytes) }));
                }
                terminal::Event::Exit(code) => {
                    if let Ok(mut terminals) = handle.state::<AppState>().terminals.lock() {
                        terminals.forget(id);
                    }
                    let _ = handle.emit("terminal-exit", json!({ "id": id, "code": code }));
                }
            }
        })?;
        native_log("info", "terminal.open", &format!("terminal opened in grant {}", grant_tag(&grant_id)));
        Ok(id)
    })
    .await
}

/// Send keystrokes or a paste to a terminal.
#[tauri::command]
async fn terminal_write(app: AppHandle, id: String, data: String) -> Result<(), String> {
    if !terminal::valid_id(&id) {
        return Err("That terminal has closed.".into());
    }
    if data.len() > terminal::WRITE_LIMIT {
        return Err("That is too much to send to the terminal at once.".into());
    }
    let writer = app.state::<AppState>().terminals.lock().map_err(|err| err.to_string())?.writer(&id)?;
    blocking(move || {
        let mut writer = writer.lock().map_err(|_| "Terminal writer lock failed")?;
        writer.write_all(data.as_bytes()).and_then(|_| writer.flush()).map_err(|err| format!("Could not write to the terminal: {err}"))
    }).await
}

#[tauri::command]
fn terminal_resize(state: State<AppState>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    if !terminal::valid_id(&id) {
        return Err("That terminal has closed.".into());
    }
    state.terminals.lock().map_err(|err| err.to_string())?.resize(&id, cols, rows)
}

/// End a terminal and everything running in it.
#[tauri::command]
async fn terminal_close(app: AppHandle, id: String) -> Result<(), String> {
    if !terminal::valid_id(&id) {
        return Ok(());
    }
    blocking(move || {
        app.state::<AppState>().terminals.lock().map_err(|err| err.to_string())?.close(&id);
        Ok(())
    })
    .await
}

/// Zoom the window's webview. The level is the renderer's saved preference;
/// anything outside the range the menu can reach is refused.
#[tauri::command]
fn set_interface_zoom(window: tauri::WebviewWindow, level: f64) -> Result<(), String> {
    if !level.is_finite() || !(0.5..=2.0).contains(&level) {
        return Err("That zoom level is out of range.".into());
    }
    window.set_zoom(level).map_err(|err| err.to_string())
}

/// Give the main window the interface's appearance, so the material behind a
/// translucent sidebar is the light or dark one the theme expects. Only the
/// window is touched: the application keeps following macOS, which is what the
/// Dock icon reads (see `app_icon`).
#[tauri::command]
fn set_window_appearance(window: tauri::WebviewWindow, theme: String) -> Result<(), String> {
    let dark = window_appearance(&theme)?;
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSWindow};
        let target = window.clone();
        window
            .run_on_main_thread(move || {
                let Ok(handle) = target.ns_window() else {
                    return;
                };
                // SAFETY: Tauri returns this window's live NSWindow, and AppKit is only touched here, on the main thread.
                let ns_window = unsafe { &*handle.cast::<NSWindow>() };
                // SAFETY: both names are AppKit constants that live for the whole process.
                let appearance = match dark {
                    Some(true) => NSAppearance::appearanceNamed(unsafe { NSAppearanceNameDarkAqua }),
                    Some(false) => NSAppearance::appearanceNamed(unsafe { NSAppearanceNameAqua }),
                    None => None,
                };
                ns_window.setAppearance(appearance.as_deref());
            })
            .map_err(|err| err.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, dark);
    Ok(())
}

/// The renderer's theme as a window appearance: dark, light, or `None` to follow the OS.
fn window_appearance(theme: &str) -> Result<Option<bool>, String> {
    match theme {
        "dark" => Ok(Some(true)),
        "light" => Ok(Some(false)),
        "system" => Ok(None),
        _ => Err("That appearance is not one of light, dark or system.".into()),
    }
}

#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    if !url_open_allowed(&url) {
        return Err("Only http(s) links can be opened.".into());
    }
    app.opener().open_url(&url, None::<&str>).map_err(|err| err.to_string())
}

/// Trackpad haptic tick (macOS Force Touch). `kind`: "alignment" for detents,
/// "level" for tier changes, anything else for a generic tap. No-op elsewhere.
#[tauri::command]
fn haptic(app: AppHandle, kind: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSHapticFeedbackManager, NSHapticFeedbackPattern, NSHapticFeedbackPerformanceTime, NSHapticFeedbackPerformer};
        let pattern = match kind.as_str() {
            "alignment" => NSHapticFeedbackPattern::Alignment,
            "level" => NSHapticFeedbackPattern::LevelChange,
            _ => NSHapticFeedbackPattern::Generic,
        };
        app.run_on_main_thread(move || {
            let performer = NSHapticFeedbackManager::defaultPerformer();
            performer.performFeedbackPattern_performanceTime(pattern, NSHapticFeedbackPerformanceTime::Now);
        })
        .map_err(|err| err.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, kind);
    Ok(())
}

/// Application menu. Custom items carry stable ids; `on_menu_event` forwards
/// them to the renderer as `app-menu` events that map to the same store
/// actions as the JS keydown shortcuts. Generic over the runtime so tests can
/// build it under `MockRuntime` without a window server.
fn build_app_menu<R: Runtime>(app: &AppHandle<R>, rebound: &HashMap<String, String>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
    // A shortcut the user rebound replaces the item's default accelerator.
    let item = |id: &str, text: &str, accelerator: &str| MenuItemBuilder::with_id(id, text).accelerator(rebound.get(id).map(String::as_str).unwrap_or(accelerator)).build(app);
    let file = SubmenuBuilder::new(app, "File").item(&item("new-thread", "New Thread", "CmdOrCtrl+N")?).item(&item("open-workspace", "Open Workspace…", "CmdOrCtrl+P")?).separator().item(&PredefinedMenuItem::close_window(app, None)?).build()?;
    let edit = SubmenuBuilder::new(app, "Edit").item(&PredefinedMenuItem::undo(app, None)?).item(&PredefinedMenuItem::redo(app, None)?).separator().item(&PredefinedMenuItem::cut(app, None)?).item(&PredefinedMenuItem::copy(app, None)?).item(&PredefinedMenuItem::paste(app, None)?).item(&PredefinedMenuItem::select_all(app, None)?).build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&item("toggle-sidebar", "Toggle Sidebar", "CmdOrCtrl+B")?)
        .item(&item("toggle-changes", "Toggle Changes", "CmdOrCtrl+I")?)
        .item(&item("command-palette", "Command Palette", "CmdOrCtrl+K")?)
        .separator()
        .item(&item("find-in-thread", "Find in Thread", "CmdOrCtrl+F")?)
        .item(&item("search-threads", "Search Threads", "CmdOrCtrl+Shift+F")?)
        .separator()
        .item(&item("next-thread", "Next Thread", "CmdOrCtrl+Shift+]")?)
        .item(&item("previous-thread", "Previous Thread", "CmdOrCtrl+Shift+[")?)
        .separator()
        .item(&item("shortcuts", "Keyboard Shortcuts", "CmdOrCtrl+/")?)
        .separator()
        .item(&item("zoom-in", "Zoom In", "CmdOrCtrl+=")?)
        .item(&item("zoom-out", "Zoom Out", "CmdOrCtrl+-")?)
        .item(&item("zoom-reset", "Actual Size", "CmdOrCtrl+0")?)
        .build()?;
    let window = SubmenuBuilder::new(app, "Window").item(&PredefinedMenuItem::minimize(app, None)?).item(&PredefinedMenuItem::maximize(app, None)?).separator().item(&PredefinedMenuItem::fullscreen(app, None)?).build()?;
    #[allow(unused_mut)]
    let mut menu = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    {
        let app_menu = SubmenuBuilder::new(app, "Glitter")
            .item(&PredefinedMenuItem::about(app, Some("About Glitter"), None)?)
            .separator()
            .item(&item("settings", "Settings…", "CmdOrCtrl+,")?)
            .separator()
            .item(&PredefinedMenuItem::services(app, None)?)
            .item(&PredefinedMenuItem::hide(app, None)?)
            .item(&PredefinedMenuItem::hide_others(app, None)?)
            .item(&PredefinedMenuItem::show_all(app, None)?)
            .separator()
            .item(&PredefinedMenuItem::quit(app, None)?)
            .build()?;
        menu = menu.item(&app_menu);
    }
    menu.item(&file).item(&edit).item(&view).item(&window).build()
}

/// Renderer-facing ids emitted as `app-menu`; anything else keeps its native behavior.
const APP_MENU_IDS: &[&str] = &["settings", "new-thread", "open-workspace", "toggle-sidebar", "toggle-changes", "command-palette", "search-threads", "find-in-thread", "next-thread", "previous-thread", "shortcuts", "zoom-in", "zoom-out", "zoom-reset"];

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Panic reports join the same redacted channel as every other diagnostic:
    // the default hook writes raw text to stderr, which lands in the OS log
    // outside the redactor on packaged builds. The app-log append below is
    // best-effort — panics before `setup` still reach stderr redacted.
    std::panic::set_hook(Box::new(|info| {
        let message = info.payload().downcast_ref::<&str>().copied().or_else(|| info.payload().downcast_ref::<String>().map(String::as_str)).unwrap_or("panic");
        let location = info.location().map(|loc| format!(" at {}:{}:{}", loc.file(), loc.line(), loc.column())).unwrap_or_default();
        let safe = redact_log_detail(&format!("{message}{location}"));
        eprintln!("[glitter] panic: {safe}");
        if let Some(path) = APP_LOG_PATH.get() {
            let _ = append_log_line(path, "error", "panic", &safe);
        }
    }));
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        native_log("info", "app.second_instance", "focused the running window");
    }));
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_notification::init())
        // Registered for its config and download/verify machinery; no capability
        // grants the webview its commands, so updates go through `bridge_request`.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState::new())
        .invoke_handler({
            let commands: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                bridge::bridge_request,
                list_sessions_native,
                grants::verify_grants,
                grants::remove_grant,
                git::git_snapshot,
                git::git_graph,
                git::git_review,
                turn_snapshots,
                turn_snapshot_restore,
                turn_snapshot_rewind_step,
                turn_snapshots_forget,
                git::git_init,
                git::git_worktree_create,
                git::git_worktree_remove,
                git::git_worktree_handoff,
                git::git_worktree_cherry_pick,
                git::git_branches,
                git::git_switch,
                git::git_push,
                git::git_pull,
                git::git_pull_request,
                list_workspace_files,
                read_workspace_file,
                git::git_discard_files,
                git::git_discard_all,
                git::git_discard_hunk,
                git::git_stage,
                git::git_commit,
                git::git_abort_operation,
                git::git_resolve_conflict,
                grants::pick_folder,
                save_output_text,
                trust_preview,
                mcp_consent::review_mcp,
                mcp_consent::consent_mcp,
                mcp_consent::workspace_trust,
                mcp_consent::workspace_trust_set,
                extensions::catalog_list,
                extensions::catalog_install,
                extensions::catalog_remove,
                extensions::github_inspect,
                extensions::github_install,
                extensions::github_discard,
                extensions::library_list,
                extensions::library_set_enabled,
                extensions::library_remove,
                extensions::library_check_updates,
                extensions::marketplace_add,
                extensions::marketplace_refresh,
                extensions::marketplace_avatars,
                extensions::marketplace_remove,
                read_dropped_files,
                open_path,
                open_url,
                set_interface_zoom,
                set_window_appearance,
                set_menu_shortcuts,
                terminal_open,
                terminal_write,
                terminal_resize,
                terminal_close,
                store::persist_store_atomic,
                credentials::preserve_legacy_muse_key,
                store::repair_store_document,
                logging::append_app_log,
                logging::open_log_folder,
                logging::support_paths,
                logging::open_config_file,
                logging::diagnostics_snapshot,
                haptic,
                credentials::provider_keys_get,
                credentials::provider_key_set,
                credentials::mcp_oauth_status,
                credentials::mcp_oauth_disconnect
            ];
            move |invoke| {
                if ipc_body_oversized(invoke.message.payload()) {
                    invoke.resolver.reject("Request exceeds the IPC byte limit.");
                    return true;
                }
                commands(invoke)
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let state = app.state::<AppState>();
            // Before anything below opens the app's folders or keychain entries.
            let moved = match (handle.path().app_data_dir(), handle.path().app_log_dir()) {
                (Ok(data), Ok(logs)) => legacy::migrate(&data, &logs),
                _ => None,
            };
            if let Ok(dir) = handle.path().app_log_dir() {
                let _ = std::fs::create_dir_all(&dir);
                let _ = SECURITY_AUDIT.set(dir.join("security-audit.log"));
                let _ = APP_LOG_PATH.set(dir.join("glitter.log"));
            }
            if let Some((level, detail)) = moved {
                native_log(level, "legacy.migrate", &detail);
            }
            if let Ok(mut grants) = state.grants.lock() {
                *grants = load_grants();
            }
            if let Ok(data) = handle.path().app_data_dir() {
                state.workspace_security.load_from(&data.join("workspace-security.json"));
            }
            // Warm the bridge beside the webview instead of before it. Starting it
            // means hashing the bundled Node runtime (~150 MB) and spawning it, which
            // used to run here, holding the window back on every launch. A request
            // that arrives first simply waits on the same lock inside `ensure_bridge`.
            let warm = handle.clone();
            std::thread::spawn(move || {
                let state = warm.state::<AppState>();
                if let Err(err) = ensure_bridge(&warm, &state) {
                    native_log("warn", "bridge.start_deferred", &format!("bridge start deferred: {err}"));
                }
            });
            if let Err(err) = build_app_menu(&handle, &HashMap::new()).and_then(|menu| app.set_menu(menu)) {
                native_log("warn", "menu.setup_skipped", &format!("menu setup skipped: {err}"));
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id.0.as_str();
            if APP_MENU_IDS.contains(&id) {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.emit("app-menu", json!({ "id": id }));
                }
            }
        })
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if let tauri::WindowEvent::ThemeChanged(theme) = event {
                if window.label() == "main" {
                    app_icon::update(window.app_handle(), *theme);
                }
            }
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {
                paths,
                ..
            }) = event
            {
                if let Ok(mut grants) = window.state::<AppState>().dropped_paths.lock() {
                    grants.clear();
                    grants.extend(paths.iter().filter_map(|path| path.canonicalize().ok()));
                }
            }
            if let tauri::WindowEvent::Destroyed = event {
                if window.label() == "main" {
                    let state = window.state::<AppState>();
                    shutdown_bridge(&state);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Glitter")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if matches!(_event, tauri::RunEvent::Ready) {
                if let Some(window) = _app.get_webview_window("main") {
                    app_icon::update(_app, window.theme().unwrap_or(tauri::Theme::Light));
                }
            }
        });
}

#[cfg(test)]
mod tests;
