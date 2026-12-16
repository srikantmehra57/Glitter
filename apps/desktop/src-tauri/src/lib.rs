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
mod catalog;
mod credentials;
mod deletions;
mod dto;
mod exec;
mod framing;
mod hook_convert;
mod legacy;
mod mcp_consent;
mod plugins;
mod process;
mod snapshots;
mod terminal;
mod update;
mod worktrees;

static SECURITY_AUDIT: OnceLock<PathBuf> = OnceLock::new();
static APP_LOG_PATH: OnceLock<PathBuf> = OnceLock::new();
static LOG_WRITE: Mutex<()> = Mutex::new(());

/// A grant id is a capability handle, so logs carry only a prefix: a log reader
/// (crash reporter, `log show`, support bundle) must not harvest working ids.
fn grant_tag(grant_id: &str) -> &str {
    &grant_id[..grant_id.len().min(12)]
}

fn log_write_guard() -> std::sync::MutexGuard<'static, ()> {
    LOG_WRITE.lock().unwrap_or_else(|error| error.into_inner())
}

fn rotate_if_large(path: &Path, limit: u64) -> Result<(), String> {
    if path.metadata().map(|meta| meta.len() >= limit).unwrap_or(false) {
        let file_name = path.file_name().ok_or("Could not determine log file name")?;
        let stem = path.file_stem().unwrap_or(file_name);
        let mut previous_name = stem.to_os_string();
        previous_name.push(".previous.log");
        let previous = path.with_file_name(previous_name);
        let _ = std::fs::remove_file(&previous);
        std::fs::rename(path, previous).map_err(|err| format!("Could not rotate log: {err}"))?;
    }
    Ok(())
}

fn append_audit_line(path: &Path, line: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|err| format!("Could not create audit directory: {err}"))?;
    }
    // Bound the composed line as the app log bounds its detail (D5.1 log
    // growth): the caller interpolates renderer-supplied ids, so one line
    // can never push the file arbitrarily past the rotation limit.
    let line: String = line.chars().take(8_192).collect();
    // Control characters (tabs included) become spaces, as in append_log_line:
    // the audit log is TSV, and a renderer-chosen id must not forge columns.
    let safe = redact_log_detail(&line)
        .replace(['\n', '\r', '\t'], " ")
        .chars()
        .map(|ch| {
            if ch.is_control() {
                ' '
            } else {
                ch
            }
        })
        .collect::<String>();
    let timestamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|elapsed| elapsed.as_secs().to_string()).unwrap_or_else(|_| "0".into());
    let full_line = format!("{timestamp}\t{safe}\n");
    let _guard = log_write_guard();
    rotate_if_large(path, APP_LOG_LIMIT).map_err(|err| format!("Could not rotate audit log: {err}"))?;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).map_err(|err| format!("Could not open audit log: {err}"))?;
    file.write_all(full_line.as_bytes()).map_err(|err| format!("Could not write audit log: {err}"))
}

fn write_security_audit(line: &str) -> Result<(), String> {
    let path = SECURITY_AUDIT.get().ok_or("Security audit log is unavailable")?;
    append_audit_line(path, line)
}

struct Bridge {
    child: Child,
    stdin: ChildStdin,
}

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

struct PendingCall {
    method: String,
    grant_id: Option<String>,
    sent_at: Instant,
}

const BRIDGE_METHODS: &[&str] = &[
    "ping",
    "detect",
    "chatGptStatus",
    "chatGptSignIn",
    "chatGptCancel",
    "chatGptSignOut",
    "startHost",
    "stopHost",
    "listSessions",
    "listModels",
    "modelLibraryList",
    "modelLibraryPut",
    "modelLibraryRemove",
    "listProviderModels",
    "suggest",
    "statusLineRun",
    "verifyWorkspace",
    "checkForUpdate",
    "installUpdate",
    "relaunchApp",
    "startSession",
    "resumeSession",
    "compactSession",
    "compactSpan",
    "inspectContext",
    "setContextEvictions",
    "setContextPins",
    "closeSession",
    "deleteSession",
    "setSessionMetadata",
    "exportSession",
    "sessionHistory",
    "forkSession",
    "readChildSession",
    "listSkills",
    "harnessMcp",
    "harnessMcpConfig",
    "harnessMcpAddServer",
    "harnessMcpRemoveServer",
    "harnessMcpOAuthStart",
    "memoryList",
    "memorySave",
    "memoryDelete",
    "testModel",
    "harnessLimits",
    "harnessRules",
    "harnessHooks",
    "harnessDiagnostics",
    "harnessFallbacks",
    "harnessWorkingStyle",
    "orchestratorProbe",
    "browserOpen",
    "browserControl",
    "browserClose",
    "sendTurn",
    "steerTurn",
    "unqueueTurn",
    "cancelTurn",
    "respondUserInput",
    "decideApproval",
    "setApprovalMode",
    "setModel",
    "setOrchestrator",
    "setSessionOption",
];

const DIFF_LIMIT: usize = 1_500_000;
const GIT_GRAPH_COMMITS: usize = 200;
const GIT_GRAPH_BYTES: usize = 512 * 1024;
/// Bytes read from a workspace `AGENTS.md`; only an excerpt is ever shown.
const RULES_PREVIEW_LIMIT: u64 = 64 * 1024;
const APP_LOG_LIMIT: u64 = 2 * 1024 * 1024;
const MAX_PENDING_CALLS: usize = 512;
/// Session-to-grant bindings kept natively; older ones are re-learned on the next listing.
const MAX_SESSION_BINDINGS: usize = 4096;

/// Unguessable grant handle: `wg-` + a v4 UUID from the OS CSPRNG.
fn mint_grant_id() -> String {
    format!("wg-{}", uuid::Uuid::new_v4().simple())
}

fn valid_grant_id(id: &str) -> bool {
    id.len() == 35 && id.starts_with("wg-") && id[3..].chars().all(|ch| ch.is_ascii_hexdigit())
}

fn valid_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 512 && id.chars().all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
}

#[derive(Debug, Serialize, Deserialize)]
struct StoredGrants {
    #[serde(default)]
    grants: Vec<StoredGrant>,
}

#[derive(Debug, Serialize, Deserialize)]
struct StoredGrant {
    id: String,
    path: String,
}

fn parse_grants(raw: &str) -> HashMap<String, PathBuf> {
    let Ok(stored) = serde_json::from_str::<StoredGrants>(raw) else {
        return HashMap::new();
    };
    stored
        .grants
        .into_iter()
        .filter(|grant| valid_grant_id(&grant.id))
        .filter_map(|grant| {
            let root = PathBuf::from(&grant.path);
            // Re-canonicalize on load: stale entries (deleted folders, broken
            // links) fail closed instead of authorizing a ghost path.
            root.canonicalize().ok().map(|canon| (grant.id, canon))
        })
        .collect()
}

fn render_grants(grants: &HashMap<String, PathBuf>) -> Result<String, String> {
    let stored = StoredGrants {
        grants: grants
            .iter()
            .map(|(id, root)| StoredGrant {
                id: id.clone(),
                path: root.to_string_lossy().into_owned(),
            })
            .collect(),
    };
    serde_json::to_string(&stored).map_err(|err| err.to_string())
}

fn load_grants() -> HashMap<String, PathBuf> {
    match credentials::grants_value() {
        Ok(Some(raw)) => parse_grants(&raw),
        Ok(None) => HashMap::new(),
        Err(err) => {
            native_log("warn", "grants.load_failed", &format!("workspace grants unavailable: {err}"));
            HashMap::new()
        }
    }
}

/// Returns the failure reason when the grant table could not reach the keyring;
/// callers surface it, because an unpersisted grant dies with the process.
fn persist_grants(grants: &HashMap<String, PathBuf>) -> Option<String> {
    // Unit tests build throwaway grant tables. Only the e2e fixture, which
    // reroutes the keyring account, may write one.
    #[cfg(test)]
    std::env::var_os("GLITTER_TEST_GRANTS_ACCOUNT")?;
    match render_grants(grants).and_then(|raw| credentials::grants_store(&raw)) {
        Ok(()) => None,
        Err(err) => {
            native_log("warn", "grants.persist_failed", &format!("could not persist workspace grants: {err}"));
            Some(err)
        }
    }
}

/// Resolve a grant id to its canonical root. Unknown or malformed ids fail
/// closed, as do roots that vanished since grant time.
fn grant_root(state: &AppState, grant_id: &str) -> Result<PathBuf, String> {
    if !valid_grant_id(grant_id) {
        return Err("Unknown workspace grant. Re-open the folder to restore access.".into());
    }
    let grants = state.grants.lock().map_err(|err| err.to_string())?;
    let root = grants.get(grant_id).cloned().ok_or_else(|| "Unknown workspace grant. Re-open the folder to restore access.".to_string())?;
    if !root.exists() {
        return Err("Workspace folder no longer exists. Re-open the folder to restore access.".into());
    }
    Ok(root)
}

/// Containment of `path` within one grant's root. Canonicalizes the candidate
/// so `..` segments and symlinks cannot escape the granted root.
fn path_within_grant(state: &AppState, grant_id: &str, path: &Path) -> Result<bool, String> {
    let root = grant_root(state, grant_id)?;
    let Ok(canon) = path.canonicalize() else {
        return Ok(false);
    };
    Ok(canon.starts_with(&root))
}

/// Session verbs take a renderer-nominated id; only bound ids may proceed.
fn require_session(state: &AppState, session_id: &str) -> Result<String, String> {
    if !valid_session_id(session_id) {
        return Err("That session reference is not valid.".into());
    }
    let sessions = state.sessions.lock().map_err(|err| err.to_string())?;
    sessions.get(session_id).cloned().ok_or_else(|| "That session is not connected to an open workspace. Reselect the workspace to reconnect.".to_string())
}

/// Record an in-flight call for response attribution. A renderer-chosen id
/// collision would misattribute the response (and its session bindings) to
/// the wrong grant, and an unbounded table would grow forever under a busy
/// renderer, so both are refused.
fn track_pending(state: &AppState, id: &str, method: &str, grant_id: Option<String>) -> Result<(), String> {
    let Ok(mut pending) = state.pending.lock() else {
        return Err("Bridge state is unavailable. Restart the app.".into());
    };
    if pending.len() >= MAX_PENDING_CALLS {
        pending.retain(|_, call| call.sent_at.elapsed() < Duration::from_secs(150));
        if pending.len() >= MAX_PENDING_CALLS {
            return Err("Too many bridge calls are waiting for responses. Try again in a moment.".into());
        }
    }
    if pending.contains_key(id) {
        return Err("Duplicate in-flight request id. Retry the call.".into());
    }
    pending.insert(
        id.to_string(),
        PendingCall {
            method: method.to_string(),
            grant_id,
            sent_at: Instant::now(),
        },
    );
    Ok(())
}

/// Verbs whose responses carry session ids that must be bound to the call's
/// grant. A fork's new id is bound here too: without it the fork could never
/// be resumed, and edit-and-resend would fail with "Thread is not open".
fn binds_sessions(method: &str) -> bool {
    matches!(method, "startSession" | "resumeSession" | "forkSession" | "listSessions")
}

/// Drop a tracked call that never made it to the bridge, so a retry with the
/// same renderer id is not refused as a duplicate.
fn untrack_pending(state: &AppState, id: &str) {
    if let Ok(mut pending) = state.pending.lock() {
        pending.remove(id);
    }
}

/// Attribute one bridge response line to its authorized call and bind any
/// sessions it carries. Best-effort by design: a malformed line must never
/// break the event relay, and a missing attribution binds nothing.
/// Lock order is grants -> sessions everywhere (see `remove_grant`), so the
/// liveness check and the insert below are atomic against revocation.
fn snoop_bridge_response(state: &AppState, value: &Value) {
    let (Some(id), Some(ok)) = (value.get("id").and_then(Value::as_str), value.get("ok").and_then(Value::as_bool)) else {
        return;
    };
    let call = state.pending.lock().ok().and_then(|mut pending| pending.remove(id));
    let Some(call) = call else {
        return;
    };
    let Some(grant_id) = call.grant_id else {
        return;
    };
    if !ok {
        return;
    }
    let result = value.get("result").cloned().unwrap_or(Value::Null);
    let Ok(grants) = state.grants.lock() else {
        return;
    };
    let Some(grant_root) = grants.get(&grant_id) else {
        return;
    };
    let mut session_ids = Vec::new();
    match call.method.as_str() {
        "startSession" | "resumeSession" | "forkSession" => {
            if let Some(session_id) = result.get("sessionId").and_then(Value::as_str) {
                session_ids.push(session_id.to_string());
            }
        }
        "listSessions" => {
            if let Some(rows) = result.get("sessions").and_then(Value::as_array) {
                let mut root_cache: HashMap<&str, bool> = HashMap::new();
                for row in rows {
                    let Some(session_id) = row.get("sessionId").and_then(Value::as_str) else {
                        continue;
                    };
                    // A row that names its workspace must name THIS grant's
                    // workspace: a listing that reports a session living in a
                    // different folder never binds here, so it cannot be opened
                    // through this grant. Rows without a workspace stay bound —
                    // the listing was scoped by the injected root.
                    if let Some(root) = row.get("workspaceRoot").and_then(Value::as_str).filter(|root| !root.is_empty()) {
                        let allowed = *root_cache.entry(root).or_insert_with(|| {
                            Path::new(root) == grant_root.as_path()
                                || PathBuf::from(root).canonicalize().is_ok_and(|canon| canon.starts_with(grant_root))
                        });
                        if !allowed {
                            continue;
                        }
                    }
                    session_ids.push(session_id.to_string());
                }
            }
        }
        _ => return,
    }
    if session_ids.is_empty() {
        return;
    }
    let resumed = result.get("opening").and_then(|opening| opening.get("result")).and_then(|result| result.get("session"));
    let resumed_running = resumed.filter(|session| session.get("status").and_then(Value::as_str) == Some("running")).and_then(|session| Some((session.get("sessionId")?.as_str()?.to_string(), session.get("activeTurnId")?.as_str()?.to_string())));
    let root = grant_root.clone();
    bind_sessions(state, session_ids, &grant_id);
    drop(grants);
    if let Some((session, turn)) = resumed_running {
        let _write = git_write_lock();
        if let Ok(mut snapshots) = state.snapshots.lock() {
            snapshots.event("turnStarted", &json!({ "sessionId": session, "turnId": turn }), Some((&grant_id, &root)));
        }
    }
}

/// Bind authorized session ids to `grant_id`, evicting the oldest bindings in
/// FIFO order when `MAX_SESSION_BINDINGS` is exceeded.
fn bind_sessions(state: &AppState, session_ids: Vec<String>, grant_id: &str) {
    if let (Ok(mut sessions), Ok(mut order)) = (state.sessions.lock(), state.session_order.lock()) {
        let mut refreshed = HashSet::new();
        let mut appended = Vec::new();
        for session_id in session_ids.into_iter().filter(|id| valid_session_id(id)) {
            if sessions.insert(session_id.clone(), grant_id.to_string()).is_some() {
                refreshed.insert(session_id.clone());
            }
            appended.push(session_id);
        }
        if !refreshed.is_empty() {
            order.retain(|existing| !refreshed.contains(existing));
        }
        // Deduplicate trailing additions while keeping the last occurrence order.
        if appended.len() > 1 {
            let mut seen = HashSet::with_capacity(appended.len());
            let mut unique = Vec::with_capacity(appended.len());
            for id in appended.into_iter().rev() {
                if seen.insert(id.clone()) {
                    unique.push(id);
                }
            }
            unique.reverse();
            order.extend(unique);
        } else {
            order.extend(appended);
        }
        while sessions.len() > MAX_SESSION_BINDINGS {
            let Some(oldest) = order.pop_front() else {
                break;
            };
            sessions.remove(&oldest);
        }
        if sessions.len() > MAX_SESSION_BINDINGS {
            let excess = sessions.len() - MAX_SESSION_BINDINGS;
            let stale: Vec<String> = sessions.keys().take(excess).cloned().collect();
            for id in stale {
                sessions.remove(&id);
            }
        }
    }
}

/// Track and prune approval ownership from bridge events. The bridge forwards
/// `decideApproval` by approval id alone, so native ownership is the only
/// thing stopping a cross-session (or post-revocation) decision.
fn snoop_bridge_event(state: &AppState, value: &Value) {
    let (Some(kind), Some(event)) = (value.get("type").and_then(Value::as_str), value.get("event").and_then(Value::as_str)) else {
        return;
    };
    if kind != "event" {
        return;
    }
    match event {
        "approval" => {
            let payload = value.get("payload").cloned().unwrap_or(Value::Null);
            let (Some(approval_id), Some(session_id)) = (payload.get("approvalId").and_then(Value::as_str), payload.get("sessionId").and_then(Value::as_str)) else {
                return;
            };
            if !valid_session_id(session_id) {
                return;
            }
            let bound = state.sessions.lock().ok().and_then(|sessions| sessions.get(session_id).cloned());
            if let (Some(grant_id), Ok(mut approvals)) = (bound, state.approvals.lock()) {
                approvals.insert(approval_id.to_string(), (session_id.to_string(), grant_id));
            }
        }
        "approvalAudit" => {
            let payload = value.get("payload").cloned().unwrap_or(Value::Null);
            let approval_id = payload.get("approvalId").and_then(Value::as_str).unwrap_or("");
            let session_id = payload.get("sessionId").and_then(Value::as_str).unwrap_or("");
            let outcome = payload.get("outcome").and_then(Value::as_str).unwrap_or("decided");
            let choice_id = payload.get("choiceId").and_then(Value::as_str).unwrap_or("");
            if !approval_id.is_empty() {
                let _ = write_security_audit(&format!("approval\t{session_id}\t{approval_id}\t{outcome}\t{choice_id}"));
            }
        }
        "approvalResolved" | "approvalError" => {
            let payload = value.get("payload").cloned().unwrap_or(Value::Null);
            if let (Some(approval_id), Ok(mut approvals)) = (payload.get("approvalId").and_then(Value::as_str), state.approvals.lock()) {
                approvals.remove(approval_id);
            }
        }
        "turnCompleted" | "turnError" => {
            let payload = value.get("payload").cloned().unwrap_or(Value::Null);
            if let Some(session_id) = payload.get("sessionId").and_then(Value::as_str) {
                if let Ok(mut approvals) = state.approvals.lock() {
                    approvals.retain(|_, (owner, _)| owner != session_id);
                }
                release_writer_lease_for_session(state, session_id);
            }
        }
        "hostStopping" | "hostExit" | "bridgeExit" | "connectionError" => {
            // Bridge-side waiter maps do not survive a host death; neither do ours.
            if let Ok(mut approvals) = state.approvals.lock() {
                approvals.clear();
            }
            if let Ok(mut leases) = state.writer_leases.lock() {
                leases.clear();
            }
        }
        _ => {}
    }
}

/// Acquire an exclusive single-writer lease for a derived worktree grant.
/// Re-acquisition by the already-owning session (e.g. steer/queue) succeeds and returns `false`.
fn acquire_writer_lease(state: &AppState, grant_id: &str, session_id: &str) -> Result<bool, String> {
    let mut leases = state.writer_leases.lock().map_err(|err| err.to_string())?;
    if let Some(holder) = leases.get(grant_id) {
        if holder == session_id {
            return Ok(false);
        }
        return Err("That worktree already has an active writer lease held by another session.".into());
    }
    leases.insert(grant_id.to_string(), session_id.to_string());
    Ok(true)
}

fn release_writer_lease_for_session(state: &AppState, session_id: &str) {
    if let Ok(mut leases) = state.writer_leases.lock() {
        leases.retain(|_, owner| owner != session_id);
    }
}

fn release_writer_lease_for_grant(state: &AppState, grant_id: &str) {
    if let Ok(mut leases) = state.writer_leases.lock() {
        leases.remove(grant_id);
    }
}

/// Drop every binding owned (directly or via its session) by a revoked grant.
/// Called after the grant leaves the map; the snoop path holds the grants
/// lock across its check+insert, so a response racing revocation either lands
/// first (and is dropped here) or sees the grant gone (and binds nothing).
fn drop_grant_bindings(state: &AppState, grant_id: &str) -> Vec<String> {
    release_writer_lease_for_grant(state, grant_id);
    let Ok(sessions) = state.sessions.lock() else {
        return Vec::new();
    };
    let owned: Vec<String> = sessions.iter().filter(|(_, bound)| bound.as_str() == grant_id).map(|(id, _)| id.clone()).collect();
    drop(sessions);
    if owned.is_empty() {
        return owned;
    }
    if let Ok(mut sessions) = state.sessions.lock() {
        for id in &owned {
            sessions.remove(id);
        }
    }
    if let Ok(mut order) = state.session_order.lock() {
        order.retain(|id| !owned.contains(id));
    }
    if let Ok(mut approvals) = state.approvals.lock() {
        approvals.retain(|_, (owner, _)| !owned.contains(owner));
    }
    owned
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    pub path: String,
    /// Exact two-column porcelain XY status: `" M"` is unstaged, `"M "` staged.
    pub status: String,
    pub added: u32,
    pub removed: u32,
    /// Why a new file has no diff preview: binary, tooLarge, unavailable,
    /// unsupported, or limit. Absent when the preview was produced.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_skipped: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitSnapshot {
    /// False when the granted folder is not inside a git working tree; the
    /// dock shows an initialize action instead of pretending git failed.
    pub repository: bool,
    pub branch: String,
    pub dirty: bool,
    pub files: Vec<GitFile>,
    pub diff: String,
    pub truncated: bool,
    /// Repo-relative paths with unresolved merge conflicts (porcelain XY
    /// contains `U`, or is `AA`/`DD`). Empty outside a conflicted operation.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub conflicted: Vec<String>,
    /// The in-progress operation git named: `merge`, `rebase`, `cherry-pick`,
    /// `revert`, or `bisect`. Absent when no operation is in progress.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation: Option<String>,
}

impl GitSnapshot {
    /// A granted folder outside any repository: an honest "no repo" answer,
    /// not a git error.
    fn plain() -> Self {
        GitSnapshot {
            repository: false,
            branch: String::new(),
            dirty: false,
            files: Vec::new(),
            diff: String::new(),
            truncated: false,
            conflicted: Vec::new(),
            operation: None,
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitGraph {
    pub graph: String,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitReview {
    pub files: Vec<GitFile>,
    pub diff: String,
    pub truncated: bool,
    pub base_commit: Option<String>,
    pub head_commit: Option<String>,
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
enum ReviewScope {
    All,
    LastTurn,
    Staged,
    Unstaged,
    Branch,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GitReviewRequest {
    scope: ReviewScope,
    base: Option<String>,
    session_id: Option<String>,
    snapshot_id: Option<String>,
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

/// The built-in harness runs in the bridge (a trusted native-side process) and
/// calls providers itself, so its requests carry the keychain's provider keys.
/// The renderer never sees them: it reads masks through `provider_keys_get`.
fn inject_provider_keys(params: &mut Value) -> Result<(), String> {
    let keys = credentials::provider_keys_value()?;
    let object = params.as_object_mut().ok_or("Bridge parameters must be an object")?;
    object.insert("providerKeys".into(), serde_json::to_value(&keys).map_err(|err| err.to_string())?);
    Ok(())
}

fn inject_mcp_oauth(params: &mut Value) -> Result<(), String> {
    let tokens = credentials::mcp_oauth_tokens_value()?;
    let object = params.as_object_mut().ok_or("Bridge parameters must be an object")?;
    object.insert("mcpOAuthTokens".into(), serde_json::to_value(&tokens).map_err(|err| err.to_string())?);
    Ok(())
}

/// Debug builds run the bridge from the working tree through the developer's
/// Node; release builds never touch an ambient runtime (SEC-02).
#[cfg(debug_assertions)]
fn node_bin() -> Result<PathBuf, String> {
    which::which("node")
        .or_else(|_| {
            let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
            which::which_in("node", Some(augmented_path()), cwd)
        })
        .map_err(|_| "Node.js 24 or newer is required to run the Glitter bridge in development. Install Node and restart the app.".to_string())
}

#[cfg(debug_assertions)]
fn bridge_script<R: Runtime>(_app: &AppHandle<R>) -> Result<PathBuf, String> {
    // Test seam (debug builds only): integration tests point the bridge at a
    // fixture script. Release builds resolve the digest-verified resource and
    // never consult this variable.
    if let Ok(custom) = std::env::var("GLITTER_BRIDGE_SCRIPT") {
        let path = PathBuf::from(&custom);
        if path.is_file() {
            return Ok(path);
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../packages/glitter-harness/dist/index.js");
    if dev.exists() {
        return Ok(dev);
    }
    Err("Bridge script missing: run `npm run build:bridge` first.".into())
}

/// Release resolves the packaged resource and verifies it against the digest
/// baked at compile time, so a swapped script fails before it ever runs.
#[cfg(not(debug_assertions))]
fn bridge_script<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let script = app.path().resolve("glitter-harness/index.js", BaseDirectory::Resource).map_err(|err| err.to_string())?;
    verify_bridge_script(&script)?;
    Ok(script)
}

#[cfg_attr(debug_assertions, allow(dead_code))]
fn verify_bridge_script(script: &Path) -> Result<(), String> {
    const BAKED: &str = env!("BRIDGE_SCRIPT_SHA256");
    if BAKED == "none" {
        return Err("Bridge script digest missing from this build. Reinstall the app.".into());
    }
    let digest = exec::sha256_file(script).map_err(|_| "The Glitter bridge script is missing from the installation. Reinstall the app.".to_string())?;
    if digest != BAKED {
        return Err("The Glitter bridge script does not match this installation. Reinstall the app.".into());
    }
    Ok(())
}

/// Tauri strips the target triple from externalBin when installing a bundle.
/// The staging file has a target suffix; the runtime beside the app does not.
#[cfg_attr(debug_assertions, allow(dead_code))]
fn sidecar_file_name() -> &'static str {
    "glitter-node"
}

/// Locate the bundled bridge runtime next to the app binary and validate it:
/// a real executable file (never a symlink planted beside the app), pinned by
/// digest for the process lifetime. Bundle signing/notarization is the outer
/// integrity layer; this check is the inner one.
#[cfg_attr(debug_assertions, allow(dead_code))]
fn sidecar_path(state: &AppState) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|err| format!("Could not locate the app binary: {err}"))?;
    let dir = exe.parent().ok_or("Could not locate the app binary directory")?;
    let candidate = dir.join(sidecar_file_name());
    let name = sidecar_file_name();
    let canonical = exec::validate_exec(&candidate.to_string_lossy(), &|file| file == name, "The Glitter bridge runtime").map_err(|_| format!("The Glitter bridge runtime is missing from the installation ({}). Reinstall the app.", sidecar_file_name()))?;
    state.exec_pins.check(&canonical, "The Glitter bridge runtime")?;
    Ok(canonical)
}

/// A private handshake with the bundled host. The agent waits for this native
/// acknowledgement before a potentially mutating tool executes, so the
/// pre-turn census can be converted into a baseline without trusting the UI.
fn snapshot_barrier<R: Runtime>(app: &AppHandle<R>, payload: &Value) {
    let Some(session) = payload.get("sessionId").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 128) else { return; };
    let Some(turn) = payload.get("turnId").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 128) else { return; };
    let Some(item) = payload.get("itemId").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 256) else { return; };
    let Some(barrier) = payload.get("barrierId").and_then(Value::as_str).filter(|s| uuid::Uuid::parse_str(s).is_ok()) else { return; };
    let (session, turn, item, barrier) = (session.to_owned(), turn.to_owned(), item.to_owned(), barrier.to_owned());
    let handle = app.clone();
    std::thread::spawn(move || {
        let state = handle.state::<AppState>();
        if let Ok(grant) = require_session(&state, &session) {
            if let Ok(root) = grant_root(&state, &grant) {
                snapshot_window(&root, || {
                    if let Ok(mut snapshots) = state.snapshots.lock() {
                        snapshots.prepare_mutation(&grant, &root, &session, &turn);
                        // Best effort: a failed step checkpoint must never stop
                        // the tool or invalidate the whole turn's Undo state.
                        let _ = snapshots.capture_step(&grant, &root, &session, &turn, &item);
                    }
                }, |(), clean| {
                    if !clean || snapshot_owner(&state, &grant, &session).ok().as_ref() != Some(&root) {
                        if let Ok(mut snapshots) = state.snapshots.lock() {
                            snapshots.invalidate_turn(&grant, &root, &session, &turn, "Workspace access or files changed while preparing the baseline. Undo is unavailable.");
                        }
                    }
                });
            }
        }
        // Do not start a replacement bridge after an exit. An acknowledgement
        // for a vanished process has no effect on a later one.
        if let Ok(mut guard) = state.bridge.lock() {
            if let Some(bridge) = guard.as_mut() {
                let message = json!({ "id": format!("snapshot-{barrier}"), "method": "snapshotBarrierAck", "params": { "barrierId": barrier } });
                let _ = writeln!(bridge.stdin, "{message}").and_then(|_| bridge.stdin.flush());
            }
        };
    });
}

/// Only the bundled process can call these operations. Neither the vault nor
/// the authorization URL (which can carry an ID-token hint) is sent to the webview.
/// Runs off the stdout reader thread and performs Keychain/browser I/O without
/// holding `state.bridge.lock()`, so other bridge traffic is never stalled.
fn chatgpt_native<R: Runtime>(app: &AppHandle<R>, pid: u32, payload: &Value) {
    let Some(id) = payload.get("id").and_then(Value::as_str).filter(|id| uuid::Uuid::parse_str(id).is_ok()).map(str::to_owned) else { return; };
    let operation = payload.get("operation").and_then(Value::as_str).map(str::to_owned);
    let vault = payload.get("vault").cloned().unwrap_or(Value::Null);
    let url = payload.get("url").and_then(Value::as_str).unwrap_or_default().to_owned();
    let handle = app.clone();
    std::thread::spawn(move || {
        let result = match operation.as_deref() {
            Some("read") => credentials::chatgpt_credentials().map(|value| value.unwrap_or(Value::Null)),
            Some("write") => credentials::save_chatgpt_credentials(&vault).map(|()| Value::Null),
            Some("openBrowser") => open_chatgpt_authorization(&handle, &url).map(|()| Value::Null),
            _ => Err("Unknown ChatGPT account operation.".into()),
        };
        let params = match result {
            Ok(value) => json!({ "id": id, "ok": true, "value": value }),
            Err(error) => json!({ "id": id, "ok": false, "error": error }),
        };
        let ack = json!({ "id": id, "method": "chatGptNativeResult", "params": params });
        let state = handle.state::<AppState>();
        if let Ok(mut guard) = state.bridge.lock() {
            if let Some(bridge) = guard.as_mut().filter(|bridge| bridge.child.id() == pid) {
                let _ = writeln!(bridge.stdin, "{ack}").and_then(|_| bridge.stdin.flush());
            }
        };
    });
}

fn opens_chatgpt_authorization(url: &str) -> bool {
    if url.len() > 48 * 1024 { return false; }
    tauri::Url::parse(url).is_ok_and(|url| {
        url.scheme() == "https" && url.host_str() == Some("auth.openai.com")
            && url.port().is_none() && url.path() == "/api/accounts/authorize"
            && url.username().is_empty() && url.password().is_none() && url.fragment().is_none()
    })
}

fn open_chatgpt_authorization<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), String> {
    if !opens_chatgpt_authorization(url) { return Err("Invalid ChatGPT sign-in address.".into()); }
    app.opener().open_url(url, None::<&str>).map_err(|_| "Could not open the browser for ChatGPT sign-in.".into())
}

fn spawn_bridge_stdio<R: Runtime>(mut child: Child, app: &AppHandle<R>) -> Result<Bridge, String> {
    let pid = child.id();
    let stdout = child.stdout.take().ok_or("Bridge stdout missing")?;
    let stderr = child.stderr.take().ok_or("Bridge stderr missing")?;
    let stdin = child.stdin.take().ok_or("Bridge stdin missing")?;
    let handle = app.clone();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let line = framing::read_line(&mut reader, framing::MAX_FRAME_BYTES, false);
            match line {
                Ok(Some(line)) => {
                    if line.trim().is_empty() {
                        continue;
                    }
                    if let Ok(value) = serde_json::from_str::<Value>(&line) {
                        if value.get("event").and_then(Value::as_str) == Some("chatGptNative") {
                            chatgpt_native(&handle, pid, &value["payload"]);
                            continue;
                        }
                        if value.get("event").and_then(Value::as_str) == Some("snapshotBarrier") {
                            snapshot_barrier(&handle, &value["payload"]);
                            continue;
                        }
                        if value.get("event").and_then(Value::as_str) == Some("mcpOAuthSave") {
                            if let (Some(url), Ok(cred)) = (
                                value["payload"].get("serverUrl").and_then(Value::as_str),
                                serde_json::from_value::<credentials::McpOAuthCredential>(value["payload"].get("credential").cloned().unwrap_or(Value::Null)),
                            ) {
                                if let Ok(status) = credentials::mcp_oauth_save(url, cred) {
                                    let _ = handle.emit("bridge-line", json!({ "type": "event", "event": "mcpOAuthChanged", "payload": { "status": status } }));
                                }
                            }
                            continue;
                        }
                        if value.get("event").and_then(Value::as_str) == Some("mcpOAuthClear") {
                            if let Some(url) = value["payload"].get("serverUrl").and_then(Value::as_str) {
                                if credentials::mcp_oauth_remove(url).is_ok() {
                                    let canonical = credentials::canonical_mcp_url(url, false).unwrap_or_else(|_| url.to_string());
                                    let _ = handle.emit("bridge-line", json!({ "type": "event", "event": "mcpOAuthChanged", "payload": { "status": { "serverUrl": canonical, "connected": false, "hasRefreshToken": false } } }));
                                }
                            }
                            continue;
                        }
                        snoop_bridge_response(&handle.state::<AppState>(), &value);
                        if value.get("event").and_then(Value::as_str) == Some("threadDeleted") {
                            let cleanup_app = handle.clone();
                            let payload = value.get("payload").cloned().unwrap_or(Value::Null);
                            std::thread::spawn(move || deletions::cleanup(&cleanup_app, payload));
                        }
                        snoop_bridge_event(&handle.state::<AppState>(), &value);
                        observe_snapshots(&handle, &value);
                        let _ = handle.emit("bridge-line", value);
                    }
                }
                // EOF: the bridge process is gone; one final exit notice.
                Ok(None) => break,
                // One oversized frame must not kill the relay for a process
                // that is still running: skip the frame, keep reading.
                Err(err) if err.kind() == std::io::ErrorKind::InvalidData => {
                    if framing::drain_line(&mut reader).is_err() {
                        break;
                    }
                }
                // Interrupted reads are retried inside the framing reader; any
                // other error ends the relay.
                Err(_) => break,
            }
        }
        let exit = json!({ "type": "event", "event": "bridgeExit", "payload": {} });
        observe_snapshots(&handle, &exit);
        let _ = handle.emit("bridge-line", exit);
    });
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut private_key = false;
        while let Ok(Some(line)) = framing::read_line(&mut reader, framing::MAX_LOG_BYTES, true) {
            if let Some(safe) = redact_stderr_line(&line, &mut private_key) {
                native_log("warn", "bridge.stderr", &safe);
            }
        }
    });
    Ok(Bridge {
        child,
        stdin,
    })
}

/// Where the built-in harness keeps its threads: the app's own data folder,
/// private to the user. The bridge falls back to a home-folder path only when
/// it runs outside the app (tests, smoke scripts).
fn harness_env<R: Runtime>(app: &AppHandle<R>, cmd: &mut std::process::Command) {
    let Ok(base) = app.path().app_data_dir() else {
        return;
    };
    let dir = base.join("harness");
    if std::fs::create_dir_all(&dir).is_ok() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
        cmd.env("GLITTER_HARNESS_DIR", dir);
    }
}

fn cached_browser_bins(cache: &Path, full: &str, shell: &str) -> Vec<PathBuf> {
    let mut installed = Vec::new();
    for entry in std::fs::read_dir(cache).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let Some((family, revision)) = name.to_str().and_then(|name| name.rsplit_once('-')) else { continue };
        let Ok(revision) = revision.parse::<u32>() else { continue };
        let relative = match family {
            "chromium" => full,
            "chromium_headless_shell" => shell,
            _ => continue,
        };
        installed.push((revision, family == "chromium", entry.path().join(relative)));
    }
    installed.sort_unstable_by(|a, b| (b.0, b.1).cmp(&(a.0, a.1)));
    installed.into_iter().map(|(_, _, path)| path).collect()
}

/// Prefer the bundled Playwright revision and system channels before trying
/// other managed Chromium installations. Rust approves every candidate.
fn resolve_browser_bin(state: &AppState) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    #[cfg(target_os = "macos")]
    let (cache_dir, full, shell) = if cfg!(target_arch = "aarch64") {
        ("Library/Caches/ms-playwright", "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing", "chrome-headless-shell-mac-arm64/chrome-headless-shell")
    } else {
        ("Library/Caches/ms-playwright", "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing", "chrome-headless-shell-mac-x64/chrome-headless-shell")
    };
    #[cfg(target_os = "linux")]
    let (cache_dir, full, shell) = if cfg!(target_arch = "aarch64") {
        (".cache/ms-playwright", "chrome-linux-arm64/chrome", "chrome-headless-shell-linux-arm64/chrome-headless-shell")
    } else {
        (".cache/ms-playwright", "chrome-linux64/chrome", "chrome-headless-shell-linux64/chrome-headless-shell")
    };
    let cache = dirs::home_dir().map(|home| home.join(cache_dir));
    if let (Some(cache), Some(revision)) = (&cache, option_env!("GLITTER_CHROMIUM_REVISION")) {
        candidates.push(cache.join(format!("chromium-{revision}")).join(full));
        candidates.push(cache.join(format!("chromium_headless_shell-{revision}")).join(shell));
    }
    #[cfg(target_os = "macos")]
    {
        candidates.extend([
            PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
            PathBuf::from("/Applications/Chromium.app/Contents/MacOS/Chromium"),
            PathBuf::from("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
        ]);
    }
    if let Some(cache) = cache {
        candidates.extend(cached_browser_bins(&cache, full, shell));
    }
    candidates.into_iter().find_map(|path| {
        if !path.is_file() {
            return None;
        }
        let canonical = exec::validate_exec(&path.to_string_lossy(), &|name| matches!(name, "Google Chrome for Testing" | "Google Chrome" | "Chromium" | "Microsoft Edge" | "chrome" | "chrome-headless-shell"), "Chromium").ok()?;
        state.exec_pins.check(&canonical, "Chromium").ok()?;
        Some(canonical)
    })
}

fn browser_env(state: &AppState, cmd: &mut std::process::Command) {
    // With no authorized executable the bridge must not search ambient channels.
    cmd.env("GLITTER_NATIVE_BROWSER_CHECK", "1");
    if let Some(path) = resolve_browser_bin(state) {
        // Reuse the cached digest populated by `resolve_browser_bin` -> `exec_pins.check`.
        if let Ok(digest) = exec::digest_of(&path) {
            cmd.env("GLITTER_BROWSER_BIN", &path);
            cmd.env("GLITTER_BROWSER_SHA256", digest);
        }
    }
}

fn spawn_bridge<R: Runtime>(app: &AppHandle<R>, state: &AppState) -> Result<Bridge, String> {
    #[cfg(debug_assertions)]
    {
        let node = node_bin()?;
        let script = bridge_script(app)?;
        let mut cmd = command(node);
        cmd.arg(script);
        process::isolate_command(&mut cmd);
        cmd.env("GLITTER_SNAPSHOT_BARRIER", "1");
        cmd.env("GLITTER_CHATGPT_AUTH", "1");
        cmd.env("PATH", augmented_path());
        harness_env(app, &mut cmd);
        browser_env(state, &mut cmd);
        let child = cmd.spawn().map_err(|err| format!("Failed to start Glitter bridge: {err}"))?;
        spawn_bridge_stdio(child, app)
    }
    #[cfg(not(debug_assertions))]
    {
        // Release: the bundled runtime + verified script only. No ambient
        // Node lookup anywhere on this path.
        let runtime = sidecar_path(state)?;
        let script = bridge_script(app)?;
        let mut cmd = command(runtime);
        cmd.arg(script);
        process::isolate_command(&mut cmd);
        cmd.env("GLITTER_SNAPSHOT_BARRIER", "1");
        cmd.env("GLITTER_CHATGPT_AUTH", "1");
        if env!("BRIDGE_BROWSER_SHA256") != "none" {
            cmd.env("GLITTER_BROWSER_MODULE_SHA256", env!("BRIDGE_BROWSER_SHA256"));
        }
        cmd.env("PATH", augmented_path());
        harness_env(app, &mut cmd);
        browser_env(state, &mut cmd);
        let child = cmd.spawn().map_err(|err| format!("Failed to start Glitter bridge: {err}"))?;
        return spawn_bridge_stdio(child, app);
    }
}

fn ensure_bridge<R: Runtime>(app: &AppHandle<R>, state: &AppState) -> Result<(), String> {
    let mut guard = state.bridge.lock().map_err(|err| err.to_string())?;
    let exited = if let Some(bridge) = guard.as_mut() {
        bridge.child.try_wait().map_err(|err| err.to_string())?.is_some()
    } else {
        false
    };
    if exited {
        *guard = None;
    }
    if guard.is_none() {
        *guard = Some(spawn_bridge(app, state)?);
    }
    Ok(())
}

/// Relay one renderer request to the bridge. The work runs on the blocking
/// pool: typed validation clones the params, the keyring and binary hashing
/// touch disk, and the stdin write blocks as soon as the pipe fills — none
/// of that may run on the main thread, which is the window's event loop.
#[tauri::command]
async fn bridge_request<R: Runtime>(app: AppHandle<R>, id: String, method: String, params: Value) -> Result<Value, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        bridge_request_impl(&state, &app, id, method, params)
    })
    .await
}

/// Native update verbs. `checkForUpdate` answers whether a feed announced a
/// newer build, `installUpdate` starts a background download-and-install and
/// reports through events, and `relaunchApp` replaces the process.
fn handle_update<R: Runtime>(state: &AppState, app: &AppHandle<R>, method: &str, params: &Value) -> Result<Value, String> {
    if method == "relaunchApp" {
        // Restarting is a consequence of an install, not a verb the webview may
        // use to end the process whenever it likes.
        if !state.updates.ready() {
            return Err("There is no installed update to restart into.".into());
        }
        update::relaunch(app);
    }
    let channel = update::Channel::parse(params.get("channel").and_then(Value::as_str).unwrap_or(""))?;
    // A check and an install both talk to the same feed; letting them overlap
    // would only race the slot that guards the bundle.
    if state.updates.busy() {
        return Err("An update is already being installed.".into());
    }
    if method == "checkForUpdate" {
        return Ok(match update::check(app, channel)? {
            Some(info) => json!({ "available": true, "update": info }),
            None => json!({ "available": false }),
        });
    }
    if !state.updates.begin() {
        return Err("An update is already being installed.".into());
    }
    update::install(app, channel, state.updates.clone());
    Ok(json!({ "started": true }))
}

fn bridge_request_impl<R: Runtime>(state: &AppState, app: &AppHandle<R>, id: String, method: String, params: Value) -> Result<Value, String> {
    if !BRIDGE_METHODS.contains(&method.as_str()) {
        return Err(format!("Unsupported bridge method: {method}"));
    }
    // Typed boundary (SEC-01): reject malformed params before any grant check
    // or bridge spawn, and forward only the canonical shape from here on.
    dto::validate_request_id(&id)?;
    let mut params = dto::validate_params(&method, &params)?;
    // Updates are native-only: the renderer names a channel, and the feed, the
    // download and the signature check never cross into the bridge (D3.1).
    if matches!(method.as_str(), "checkForUpdate" | "installUpdate" | "relaunchApp") {
        return handle_update(state, app, &method, &params);
    }
    // Every Harness verb carries the keychain's provider keys; the renderer
    // never sees them. Detection, verification, and browser control call no provider.
    if !matches!(method.as_str(), "ping" | "detect" | "verifyWorkspace" | "chatGptStatus" | "chatGptSignIn" | "chatGptCancel" | "chatGptSignOut" | "browserOpen" | "browserControl" | "browserClose") {
        inject_provider_keys(&mut params)?;
    }
    if matches!(method.as_str(), "startSession" | "resumeSession" | "sendTurn" | "harnessMcp" | "harnessMcpOAuthStart") {
        inject_mcp_oauth(&mut params)?;
    }
    if method == "detect" {
        // Detection learns which providers are set up, by id only.
        let configured: Vec<Value> = credentials::provider_keys_value().unwrap_or_default().into_keys().map(Value::String).collect();
        let object = params.as_object_mut().ok_or("Bridge parameters must be an object")?;
        object.insert("harnessProviders".into(), Value::Array(configured));
    }
    // Trust boundary: session verbs carry renderer-nominated ids/paths, so the
    // native side resolves every grant itself and injects the canonical root.
    // A grant that cannot be resolved fails the call before the bridge spawns.
    let mut call_grant: Option<String> = None;
    if method == "harnessRules" {
        if let Some(grant_id) = params.get("grantId").and_then(Value::as_str) {
            let root = grant_root(state, grant_id)?;
            params.as_object_mut().ok_or("Bridge parameters must be an object")?
                .insert("workspaceRoot".into(), Value::String(root.to_string_lossy().into_owned()));
        }
    }
    if method == "startSession" {
        let grant_id = params.get("grantId").and_then(Value::as_str).unwrap_or("").to_string();
        let root = grant_root(state, &grant_id)?;
        let object = params.as_object_mut().ok_or("Bridge parameters must be an object")?;
        object.insert("workspaceRoot".into(), Value::String(root.to_string_lossy().into_owned()));
        call_grant = Some(grant_id);
    }
    // `listSessions` without a grant lists every workspace (metadata only,
    // like the CLI picker); the rows bind to no grant, so opening one still
    // requires a grant-scoped listing first.
    if method == "listSessions" {
        let grant_id = params.get("grantId").and_then(Value::as_str).unwrap_or("").to_string();
        if !grant_id.is_empty() {
            let root = grant_root(state, &grant_id)?;
            let object = params.as_object_mut().ok_or("Bridge parameters must be an object")?;
            object.insert("workspaceRoot".into(), Value::String(root.to_string_lossy().into_owned()));
            call_grant = Some(grant_id);
        }
    }
    if matches!(method.as_str(), "browserOpen" | "browserControl" | "browserClose") {
        let grant_id = params.get("grantId").and_then(Value::as_str).unwrap_or("").to_string();
        if grant_id.is_empty() {
            return Err("A workspace grant is required for browser control.".into());
        }
        // A thread's page is reachable only through that thread's own binding,
        // and only while it belongs to the grant the panel names.
        if let Some(session_id) = params.get("sessionId").and_then(Value::as_str).filter(|value| !value.is_empty()) {
            let bound = require_session(state, session_id)?;
            if bound != grant_id {
                return Err("That thread belongs to another workspace.".into());
            }
        }
        let root = grant_root(state, &grant_id)?;
        let object = params.as_object_mut().ok_or("Bridge parameters must be an object")?;
        object.insert("workspaceRoot".into(), Value::String(root.to_string_lossy().into_owned()));
    }
    if matches!(method.as_str(), "resumeSession" | "deleteSession" | "setSessionMetadata" | "exportSession" | "forkSession") {
        let session_id = params.get("sessionId").and_then(Value::as_str).unwrap_or("");
        let grant_id = require_session(state, session_id)?;
        // Resume takes a workspace root for its cwd: always substitute the
        // bound grant's root, so a nominated path can never widen the resume
        // and a missing one can never silently empty the cwd.
        let root = grant_root(state, &grant_id)?;
        let object = params.as_object_mut().ok_or("Bridge parameters must be an object")?;
        object.insert("workspaceRoot".into(), Value::String(root.to_string_lossy().into_owned()));
        call_grant = Some(grant_id);
    }
    if matches!(method.as_str(), "suggest" | "statusLineRun" | "verifyWorkspace") {
        // Suggestions, verification, and status-line commands are grant-scoped:
        // the renderer names a grant, and only the canonical root is forwarded.
        let what = match method.as_str() {
            "suggest" => "suggestions",
            "verifyWorkspace" => "verification",
            _ => "status commands",
        };
        let grant_id = params.get("grantId").and_then(Value::as_str).unwrap_or("").to_string();
        if grant_id.is_empty() {
            return Err(format!("A workspace grant is required for {what}."));
        }
        let root = grant_root(state, &grant_id)?;
        let object = params.as_object_mut().ok_or("Bridge parameters must be an object")?;
        object.insert("workspaceRoot".into(), Value::String(root.to_string_lossy().into_owned()));
    }
    if matches!(method.as_str(), "startSession" | "resumeSession" | "sendTurn" | "listSkills" | "harnessMcp" | "harnessMcpConfig" | "harnessMcpOAuthStart") {
        let grant_id = if method == "startSession" {
            params.get("grantId").and_then(Value::as_str).unwrap_or("").to_string()
        } else {
            require_session(state, params.get("sessionId").and_then(Value::as_str).unwrap_or(""))?
        };
        if !grant_id.is_empty() {
            // Supply absence of consent too: a changed or revoked approval must
            // not leave the previous authorization in the bridge's session map.
            // A worktree thread is trusted while the workspace it came from is.
            let origin = worktree_store_for(app, state, &grant_id).ok().and_then(|store| {
                let dir = grant_root(state, &grant_id).ok()?;
                worktree_origin(state, &store, &dir)
            });
            if matches!(method.as_str(), "startSession" | "resumeSession") {
                let scope = origin.clone().unwrap_or(grant_root(state, &grant_id)?);
                let object = params.as_object_mut().ok_or("Bridge parameters must be an object")?;
                object.insert("permissionWorkspaceRoot".into(), Value::String(scope.to_string_lossy().into_owned()));
                object.insert("nativeManaged".into(), Value::Bool(true));
            }
            mcp_consent::inject(state, &grant_id, origin.as_deref(), &mut params)?;
        }
    }
    if matches!(method.as_str(), "memoryList" | "memorySave" | "memoryDelete") {
        let provided_grant = params.get("grantId").and_then(Value::as_str).filter(|value| !value.is_empty()).map(str::to_string);
        let session_grant = match params.get("sessionId").and_then(Value::as_str).filter(|value| !value.is_empty()) {
            Some(session_id) => Some(require_session(state, session_id)?),
            None => None,
        };
        if let (Some(grant), Some(bound)) = (&provided_grant, &session_grant) {
            if grant != bound {
                return Err("That thread belongs to another workspace.".into());
            }
        }
        if let Some(grant_id) = provided_grant.or(session_grant) {
            let root = grant_root(state, &grant_id)?;
            let origin = worktree_store_for(app, state, &grant_id).ok().and_then(|store| {
                worktree_origin(state, &store, &root)
            });
            let scope = origin.clone().unwrap_or(root);
            params.as_object_mut().ok_or("Bridge parameters must be an object")?
                .insert("workspaceRoot".into(), Value::String(scope.to_string_lossy().into_owned()));
            mcp_consent::inject(state, &grant_id, origin.as_deref(), &mut params)?;
        }
    }
    if method == "decideApproval" {
        // The bridge routes by approval id alone, so the native side must tie
        // the approval to the presented session: otherwise any bound session
        // could decide any other session's approval — including approvals from
        // workspaces whose grant was already revoked.
        let session_id = params.get("sessionId").and_then(Value::as_str).unwrap_or("");
        let approval_id = params.get("approvalId").and_then(Value::as_str).unwrap_or("");
        let grant_id = require_session(state, session_id)?;
        let approvals = state.approvals.lock().map_err(|err| err.to_string())?;
        match approvals.get(approval_id) {
            Some((owner, grant)) if owner == session_id && grant == &grant_id => {}
            _ => return Err("That approval does not belong to this session.".into()),
        }
    }
    if matches!(
        method.as_str(),
        "compactSession" | "compactSpan" | "inspectContext" | "setContextEvictions" | "setContextPins" | "closeSession" | "sessionHistory" | "readChildSession" | "listSkills" | "harnessMcp" | "harnessMcpConfig" | "harnessMcpAddServer" | "harnessMcpRemoveServer" | "harnessMcpOAuthStart" | "sendTurn" | "steerTurn" | "unqueueTurn" | "cancelTurn" | "respondUserInput" | "setApprovalMode" | "setModel" | "setOrchestrator" | "setSessionOption"
    ) {
        let session_id = params.get("sessionId").and_then(Value::as_str).unwrap_or("");
        require_session(state, session_id)?;
    }
    if method == "listModels" {
        if let Some(session_id) = params.get("sessionId").and_then(Value::as_str).filter(|value| !value.is_empty()) {
            require_session(state, session_id)?;
        }
    }
    let tracked = binds_sessions(&method);
    if tracked {
        track_pending(state, &id, &method, call_grant)?;
    }
    let mut newly_leased_session: Option<String> = None;
    if method == "sendTurn" {
        let session = params.get("sessionId").and_then(Value::as_str).unwrap_or("").to_owned();
        let grant = require_session(state, &session)?;
        let root = grant_root(state, &grant)?;
        snapshot_owner(state, &grant, &session)?;
        snapshot_window(&root, || {
          if let Ok(mut snapshots) = state.snapshots.lock() {
            // A failed capture never prevents the prompt from running; its
            // receipt explains why Undo is unavailable instead.
            let opened = app.path().app_data_dir().ok().map(|dir| snapshots.open(dir.join("turn-snapshots")));
            if matches!(opened, Some(Ok(()))) {
                // `ifBusy` lets a queued (or steering) submit keep the running
                // turn's baseline: it cannot overlap its own session's turn,
                // only a run in another session.
                snapshots.prepare(&id, &grant, &root, &session, params.get("clientTurnId").and_then(Value::as_str), params.get("ifBusy").and_then(Value::as_str));
                let restored = snapshots.restore_context(&grant, &root);
                params.as_object_mut().ok_or("Bridge parameters must be an object")?.insert("workspaceRestores".into(), serde_json::to_value(restored).map_err(|_| "Restored file context is unavailable.")?);
            }
          }
          Ok::<(), String>(())
        }, |result, clean| {
            let owner = snapshot_owner(state, &grant, &session);
            if !clean || owner.as_ref().ok() != Some(&root) {
                if let Ok(mut snapshots) = state.snapshots.lock() {
                    snapshots.invalidate_request(&id, "Workspace access or files changed during the initial scan. Undo is unavailable.");
                }
            }
            if owner? != root { return Err("Workspace access changed during the initial scan.".into()); }
            result
        })?;
        let is_derived_worktree = worktree_store_for(app, state, &grant)
            .ok()
            .is_some_and(|store| root.starts_with(&store));
        if is_derived_worktree && acquire_writer_lease(state, &grant, &session)? {
            newly_leased_session = Some(session);
        }
    }
    if method == "stopHost" {
        let _write = git_write_lock();
        if let Ok(mut snapshots) = state.snapshots.lock() {
            snapshots.stop_request(&id);
        }
    }
    let session_to_release = if matches!(method.as_str(), "closeSession" | "deleteSession") {
        params.get("sessionId").and_then(Value::as_str).map(str::to_string)
    } else {
        None
    };
    let sent = send_bridge_request(state, app, &id, &method, params);
    if sent.is_err() {
        if let Some(session) = newly_leased_session.as_deref() {
            release_writer_lease_for_session(state, session);
        }
        if let Ok(mut snapshots) = state.snapshots.lock() {
            snapshots.failed_request(&id);
        }
    } else if let Some(session) = session_to_release.as_deref() {
        release_writer_lease_for_session(state, session);
    }
    // A call that never reached the bridge must not keep its id pinned as
    // in-flight: the renderer's retry with the same id has to work.
    if sent.is_err() && tracked {
        untrack_pending(state, &id);
    }
    sent
}

/// Write one validated request to the bridge's stdin. The write blocks while
/// the pipe is full, so it belongs on the blocking pool with the caller.
fn send_bridge_request<R: Runtime>(state: &AppState, app: &AppHandle<R>, id: &str, method: &str, params: Value) -> Result<Value, String> {
    ensure_bridge(app, state)?;
    let mut params = params;
    dto::strip_native_fields(method, &mut params);
    // A relative budget, not an epoch: the bridge measures it on its own
    // monotonic clock, so a wall-clock jump cannot expire a queued request.
    let payload = json!({ "id": id, "method": method, "params": params, "deadlineInMs": 120_000u64 }).to_string();
    if payload.len() > framing::MAX_FRAME_BYTES {
        return Err("Request exceeds the protocol byte limit. Reduce attachments and retry.".into());
    }
    {
        let mut guard = state.bridge.lock().map_err(|err| err.to_string())?;
        let bridge = guard.as_mut().ok_or("Bridge is not running")?;
        writeln!(bridge.stdin, "{payload}").map_err(|err| err.to_string())?;
        bridge.stdin.flush().map_err(|err| err.to_string())?;
    }
    Ok(json!({ "id": id }))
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

fn run_git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    run_git_with(cwd, &[], args)
}

/// Read-only `git`. `--no-optional-locks` stops a background refresh from
/// taking `index.lock` for git's opportunistic stat update, which would make
/// the agent's own `git add` / `git commit` in the same repository fail with
/// "Unable to create index.lock" for as long as the refresh runs.
fn run_git_read(cwd: &Path, args: &[&str]) -> Result<String, String> {
    run_git_output(read_git_command(cwd)?, args)
}

/// Remove ambient `GIT_*` overrides (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`)
/// so a parent shell environment can never redirect a grant-scoped git command
/// into another repository.
pub(crate) fn strip_ambient_git_env(cmd: &mut Command) {
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            cmd.env_remove(key);
        }
    }
}

/// Settings every app git call forces, whatever the repository says. Hooks and
/// fsmonitor belong to the repository, which an agent can modify; native Git
/// runs with the app's authority, so it must never execute them. `ext::`
/// remote URLs run a command, so they stay off too.
const FORCED_GIT_CONFIG: [(&str, &str); 3] = [("core.hooksPath", "/dev/null"), ("core.fsmonitor", "false"), ("protocol.ext.allow", "never")];

/// What an app git call is about to do, which decides the repository settings
/// it must refuse to run with.
#[derive(Clone, Copy, Debug, PartialEq)]
enum GitUse {
    Local,
    Commit,
    Network,
}

/// The repository's own settings (local and worktree scope) that would make
/// the app's git run a program or send a connection somewhere else. The agent
/// can write `.git/config`, so these are not trusted the way the user's global
/// settings are. Filter and diff drivers are blanked, because git reaches them
/// on a background status refresh with no click. Keys that cannot be blanked
/// safely refuse the operations that would read them. Read at call time, so
/// the overrides match what git itself is about to read; the agent's sandbox
/// cannot write the files that config comes from (`.git/config`,
/// `config.worktree`, `commondir`), so it cannot change it in between.
#[derive(Debug, Default, PartialEq)]
struct RepoGitConfig {
    overrides: Vec<(String, String)>,
    any: Vec<String>,
    commit: Vec<String>,
    network: Vec<String>,
}

impl RepoGitConfig {
    fn read(cwd: &Path) -> Result<Self, String> {
        let mut cmd = command("git");
        strip_ambient_git_env(&mut cmd);
        for (key, value) in FORCED_GIT_CONFIG {
            cmd.arg("-c").arg(format!("{key}={value}"));
        }
        let output = cmd
            .current_dir(cwd)
            .args(["config", "--list", "--show-scope", "--null"])
            .stdin(std::process::Stdio::null())
            .output()
            .map_err(|err| format!("git failed: {err}"))?;
        // No config at all may end with a failure status and print nothing.
        // Anything on stderr (a malformed file, a Git too old for
        // `--show-scope`) refuses rather than reading as "no settings".
        if !output.status.success() && (!output.stdout.is_empty() || !output.stderr.iter().all(u8::is_ascii_whitespace)) {
            return Err(format!("Could not read this repository's Git settings: {}", String::from_utf8_lossy(&output.stderr).trim()));
        }
        Ok(Self::parse(&String::from_utf8_lossy(&output.stdout)))
    }

    /// `--show-scope --null` prints `scope\0key\nvalue\0` per entry.
    fn parse(listing: &str) -> Self {
        let mut config = Self::default();
        let mut fields = listing.split('\0');
        while let (Some(scope), Some(entry)) = (fields.next(), fields.next()) {
            if scope == "local" || scope == "worktree" {
                config.classify(entry.split_once('\n').map_or(entry, |(key, _)| key));
            }
        }
        config
    }

    fn classify(&mut self, key: &str) {
        let (Some((section, rest)), Some((_, name))) = (key.split_once('.'), key.rsplit_once('.')) else {
            return;
        };
        let section = section.to_ascii_lowercase();
        let name = name.to_ascii_lowercase();
        // The subsection keeps its case; git matches it case-sensitively.
        let sub = rest.rsplit_once('.').map(|(sub, _)| sub);
        // A subsection holding `=` cannot be written as `-c key=value`.
        if sub.is_some_and(|sub| sub.contains('=')) && matches!(section.as_str(), "filter" | "diff") {
            self.any.push(key.to_string());
            return;
        }
        let mut blank = |key: String, value: &str| {
            if !self.overrides.iter().any(|(existing, _)| *existing == key) {
                self.overrides.push((key, value.to_string()));
            }
        };
        match (section.as_str(), sub, name.as_str()) {
            ("filter", Some(sub), "clean" | "smudge" | "process") => {
                blank(format!("filter.{sub}.{name}"), "");
                blank(format!("filter.{sub}.required"), "false");
            }
            ("diff", Some(sub), "command" | "textconv") => blank(format!("diff.{sub}.{name}"), ""),
            ("diff", None, "external") => blank("diff.external".into(), ""),
            ("core", None, "worktree") => self.any.push(key.to_string()),
            ("gpg", _, "program") | ("gpg", Some(_), "defaultkeycommand") => self.commit.push(key.to_string()),
            ("core", None, "sshcommand" | "gitproxy" | "askpass")
            | ("credential", _, "helper")
            | ("url", Some(_), "insteadof" | "pushinsteadof")
            | ("remote", Some(_), "uploadpack" | "receivepack" | "vcs" | "proxy")
            | ("http", _, "proxy" | "sslverify" | "sslcainfo" | "sslcapath" | "curloptresolve") => self.network.push(key.to_string()),
            _ => {}
        }
    }

    /// The settings this use must not run with, as an error the user can act on.
    fn refusal(&self, used: GitUse) -> Option<String> {
        let key = self.any.first().or(match used {
            GitUse::Local => None,
            GitUse::Commit => self.commit.first(),
            GitUse::Network => self.network.first(),
        })?;
        Some(format!(
            "This repository's own Git settings set {key}, which can run a program or send the connection somewhere else, so Glitter will not use it. Remove it with `git config --local --unset-all {key}` in a terminal, then try again."
        ))
    }

    /// The forced settings and the blanked drivers.
    fn pairs(&self) -> impl Iterator<Item = (&str, &str)> + '_ {
        FORCED_GIT_CONFIG.iter().copied().chain(self.overrides.iter().map(|(key, value)| (key.as_str(), value.as_str())))
    }

    /// Settings for this use, or the reason it must not run.
    fn guard(cwd: &Path, used: GitUse) -> Result<Self, String> {
        let config = Self::read(cwd)?;
        match config.refusal(used) {
            Some(reason) => Err(reason),
            None => Ok(config),
        }
    }

    fn apply_args(&self, cmd: &mut Command) {
        for (key, value) in self.pairs() {
            cmd.arg("-c").arg(format!("{key}={value}"));
        }
    }

    /// For a program that runs git itself (`gh`): the same settings through
    /// git's environment, which every git it starts reads.
    fn apply_env(&self, cmd: &mut Command) {
        let start = std::env::var("GIT_CONFIG_COUNT").ok().and_then(|count| count.parse::<usize>().ok()).unwrap_or(0);
        let mut count = start;
        for (key, value) in self.pairs() {
            cmd.env(format!("GIT_CONFIG_KEY_{count}"), key).env(format!("GIT_CONFIG_VALUE_{count}"), value);
            count += 1;
        }
        cmd.env("GIT_CONFIG_COUNT", count.to_string());
    }
}

fn workspace_git_command_for(cwd: &Path, used: GitUse) -> Result<Command, String> {
    let config = RepoGitConfig::guard(cwd, used)?;
    let mut cmd = command("git");
    strip_ambient_git_env(&mut cmd);
    config.apply_args(&mut cmd);
    cmd.current_dir(cwd);
    Ok(cmd)
}

fn workspace_git_command(cwd: &Path) -> Result<Command, String> {
    workspace_git_command_for(cwd, GitUse::Local)
}

fn read_git_command(cwd: &Path) -> Result<Command, String> {
    let mut cmd = workspace_git_command(cwd)?;
    cmd.arg("--no-optional-locks");
    Ok(cmd)
}

fn run_git_with(cwd: &Path, global: &[&str], args: &[&str]) -> Result<String, String> {
    let used = if args.first() == Some(&"commit") { GitUse::Commit } else { GitUse::Local };
    let mut cmd = workspace_git_command_for(cwd, used)?;
    cmd.args(global);
    run_git_output(cmd, args)
}

fn run_git_output(mut cmd: Command, args: &[&str]) -> Result<String, String> {
    let output = cmd.args(args).output().map_err(|err| format!("git failed: {err}"))?;
    if !output.status.success() {
        return Err(format!("git {} failed: {}", args.join(" "), String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn run_git_read_bytes(cwd: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = read_git_command(cwd)?;
    let output = cmd.args(args).output().map_err(|err| format!("git failed: {err}"))?;
    if !output.status.success() {
        return Err(format!("git {} failed: {}", args.join(" "), String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(output.stdout)
}

/// Read-only `git` whose stdout is bounded: past `limit` bytes the process is
/// killed instead of buffering an arbitrarily large diff (a vendored bundle or
/// lockfile rewrite is easily tens of megabytes) only to throw most of it away.
/// Returns the text and whether it was cut.
fn run_git_capped(cwd: &Path, args: &[&str], limit: usize) -> Result<(String, bool), String> {
    run_git_command_capped(read_git_command(cwd)?, args, limit)
}

/// The private snapshot repository supplies its own isolated Git environment.
/// Both review sources share the same bounded stdout reader.
fn run_git_command_capped(mut cmd: Command, args: &[&str], limit: usize) -> Result<(String, bool), String> {
    use std::io::Read;
    use std::process::Stdio;
    let mut child = cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|err| format!("git failed: {err}"))?;
    // Stderr is drained on its own thread so a chatty git can never fill the
    // pipe and stall while we are still reading stdout.
    let stderr = child.stderr.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = pipe.read_to_string(&mut text);
            text
        })
    });
    let mut bytes = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        stdout.take(limit as u64 + 1).read_to_end(&mut bytes).map_err(|err| format!("git failed: {err}"))?;
    }
    let cut = bytes.len() > limit;
    if cut {
        // Enough has been read; a killed writer is the expected end of a big diff.
        let _ = child.kill();
    }
    let status = child.wait().map_err(|err| format!("git failed: {err}"))?;
    let stderr = stderr.and_then(|handle| handle.join().ok()).unwrap_or_default();
    if !cut && !status.success() {
        return Err(format!("git {} failed: {}", args.join(" "), stderr.trim()));
    }
    bytes.truncate(limit);
    let mut text = String::from_utf8_lossy(&bytes).into_owned();
    let text_cut = cap_text(&mut text, limit);
    Ok((text, cut || text_cut))
}

/// Serializes the git commands that write (stage, commit, discard) so two quick
/// clicks cannot race for `index.lock`. Reads run without optional locks and
/// never wait on this.
static GIT_WRITE_LOCK: Mutex<()> = Mutex::new(());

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

fn git_write_lock() -> std::sync::MutexGuard<'static, ()> {
    // The guarded value is `()`, so a poisoned lock holds no broken state.
    GIT_WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `git` with piped stdin (for `git apply`); the patch always comes from a
/// fresh `git diff` the native side ran itself, never from the renderer.
fn run_git_stdin(cwd: &Path, args: &[&str], input: &str) -> Result<String, String> {
    run_git_stdin_bytes(cwd, args, input.as_bytes())
}

/// As `run_git_stdin`, for input that is not guaranteed to be UTF-8.
/// Stdin is written concurrently with output draining so a large patch
/// (up to 20 MB in `git_worktree_handoff`) cannot deadlock if `git` writes
/// warnings or errors exceeding the OS pipe buffer before EOF.
fn run_git_stdin_bytes(cwd: &Path, args: &[&str], input: &[u8]) -> Result<String, String> {
    use std::io::Write;
    let mut cmd = workspace_git_command(cwd)?;
    let mut child = cmd.args(args).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn().map_err(|err| format!("git failed: {err}"))?;
    let mut stdin = child.stdin.take().ok_or_else(|| "git failed: stdin unavailable".to_string())?;
    let (output, written) = std::thread::scope(|scope| {
        let writer = scope.spawn(move || stdin.write_all(input));
        let output = child.wait_with_output();
        (output, writer.join())
    });
    let output = output.map_err(|err| format!("git failed: {err}"))?;
    if !output.status.success() {
        return Err(format!("git {} failed: {}", args.join(" "), String::from_utf8_lossy(&output.stderr).trim()));
    }
    written.map_err(|_| "git failed: stdin writer panicked".to_string())?.map_err(|err| format!("git failed: {err}"))?;
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn parse_numstat_z(raw: &str) -> std::collections::HashMap<String, (u32, u32)> {
    let mut counts = std::collections::HashMap::<String, (u32, u32)>::new();
    let parts: Vec<&str> = raw.split('\0').filter(|part| !part.is_empty()).collect();
    let mut index = 0;
    while index < parts.len() {
        let line = parts[index];
        let mut tabs = line.splitn(3, '\t');
        let added = tabs.next().and_then(|value| value.parse().ok()).unwrap_or(0);
        let removed = tabs.next().and_then(|value| value.parse().ok()).unwrap_or(0);
        let mut path = tabs.next().unwrap_or("").to_string();
        if path.is_empty() && index + 2 < parts.len() {
            path = parts[index + 2].to_string();
            index += 2;
        }
        if let Some((_, next)) = path.split_once(" => ") {
            path = next.to_string();
        }
        counts.insert(path.trim_matches('"').to_string(), (added, removed));
        index += 1;
    }
    counts
}

/// `git status --porcelain -z` entries as (path, status). Renames and copies are
/// followed by an extra NUL-separated entry holding the original path, which is skipped.
/// The status keeps both XY columns exactly: `" M"` is unstaged, `"M "` is
/// staged — collapsing them told the UI that unstaged edits were staged.
fn parse_porcelain_z(raw: &str) -> Vec<(String, String)> {
    let mut files = Vec::new();
    let mut entries = raw.split('\0');
    while let Some(line) = entries.next() {
        if line.len() < 4 {
            continue;
        }
        let status = line[..2].to_string();
        let path = line[3..].to_string();
        if status.contains('R') || status.contains('C') {
            entries.next();
        }
        files.push((path, status));
    }
    files
}

#[tauri::command]
async fn git_snapshot(state: State<'_, AppState>, grant_id: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || git_snapshot_for(&cwd)).await
}

#[tauri::command]
async fn git_graph(state: State<'_, AppState>, grant_id: String) -> Result<GitGraph, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || git_graph_at(&cwd)).await
}

/// The repository's own graph layout keeps merges and branch crossings correct
/// without trusting a renderer-supplied revision or executing a shell command.
fn git_graph_at(cwd: &Path) -> Result<GitGraph, String> {
    match run_git_read(cwd, &["rev-parse", "--is-inside-work-tree"]) {
        Ok(inside) if inside.trim() == "true" => {}
        Ok(_) => return Err("Git Graph needs a Git working tree.".into()),
        Err(err) if err.contains("not a git repository") => return Err("Git Graph needs a Git working tree.".into()),
        Err(err) => return Err(err),
    }
    if run_git_read(cwd, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_err() {
        // An unborn branch has no history. Check status as well so a corrupt
        // repository does not get misreported as an honest empty graph.
        run_git_read(cwd, &["status", "--porcelain", "--untracked-files=no", "--", "."])?;
        return Ok(GitGraph { graph: String::new(), truncated: false });
    }
    let history = run_git_read(cwd, &["rev-list", "--all", &format!("--max-count={}", GIT_GRAPH_COMMITS + 1), "--", "."])?;
    let truncated = history.lines().count() > GIT_GRAPH_COMMITS;
    let (graph, cut) = run_git_capped(cwd, &[
        "log",
        "--graph",
        "--no-color",
        "--no-show-signature",
        "--decorate=short",
        "--date-order",
        &format!("--max-count={GIT_GRAPH_COMMITS}"),
        "--format=%h %s%d",
        "--all",
        "--",
        ".",
    ], GIT_GRAPH_BYTES)?;
    Ok(GitGraph { graph, truncated: truncated || cut })
}

#[tauri::command]
async fn git_review<R: Runtime>(app: AppHandle<R>, grant_id: String, request: GitReviewRequest) -> Result<GitReview, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        if request.scope != ReviewScope::LastTurn {
            let root = grant_root(&state, &grant_id)?;
            let review = git_review_for(&root, &request)?;
            if grant_root(&state, &grant_id)? != root {
                return Err("Workspace access changed while loading the review.".into());
            }
            return Ok(review);
        }
        if request.base.is_some() {
            return Err("Last turn review does not take a base revision.".into());
        }
        let session = request.session_id.as_deref().ok_or("Choose a thread to review its last turn.")?;
        let id = request.snapshot_id.as_deref().ok_or("This turn has no saved file state.")?;
        let root = snapshot_owner(&state, &grant_id, session)?;
        let _write = git_write_lock();
        let mut snapshots = state.snapshots.lock().map_err(|_| "Snapshot storage is unavailable.")?;
        snapshots.open(app.path().app_data_dir().map_err(|_| "Snapshot storage is unavailable.")?.join("turn-snapshots"))?;
        snapshot_owner(&state, &grant_id, session)?;
        let review = snapshots.review(&grant_id, &root, session, id)?;
        snapshot_owner(&state, &grant_id, session)?;
        Ok(review)
    })
    .await
}

/// Name/status and numstat use --no-renames, so each entry has one cwd-relative
/// path. A rename across the grant boundary becomes only its authorized side.
fn review_files(names: &str, numstat: &str, truncated: &mut bool) -> Vec<GitFile> {
    let counts = parse_numstat_z(numstat);
    let binary: HashSet<_> = numstat
        .split('\0')
        .filter_map(|line| {
            let mut parts = line.splitn(3, '\t');
            let (added, removed, path) = (parts.next()?, parts.next()?, parts.next()?);
            (added == "-" || removed == "-").then_some(path)
        })
        .collect();
    let complete = names.rfind('\0').map(|at| &names[..=at]).unwrap_or("");
    let mut entries = complete.split('\0');
    let mut files = Vec::new();
    while let (Some(status), Some(path)) = (entries.next(), entries.next()) {
        if status.is_empty() || path.is_empty() {
            continue;
        }
        if files.len() >= 2000 {
            *truncated = true;
            break;
        }
        let (added, removed) = counts.get(path).copied().unwrap_or((0, 0));
        files.push(GitFile {
            path: path.to_string(),
            status: status.to_string(),
            added,
            removed,
            preview_skipped: binary.contains(path).then(|| "binary".into()),
        });
    }
    files
}

fn git_review_for(cwd: &Path, request: &GitReviewRequest) -> Result<GitReview, String> {
    if request.session_id.is_some() || request.snapshot_id.is_some() {
        return Err("This review scope does not take a thread or snapshot reference.".into());
    }
    if request.scope != ReviewScope::Branch && request.base.is_some() {
        return Err("Only Branch review takes a base revision.".into());
    }
    if request.scope == ReviewScope::All {
        let snapshot = git_snapshot_for(cwd)?;
        return Ok(GitReview {
            files: snapshot.files,
            diff: snapshot.diff,
            truncated: snapshot.truncated,
            base_commit: None,
            head_commit: None,
        });
    }
    if run_git_read(cwd, &["rev-parse", "--is-inside-work-tree"])?.trim() != "true" {
        return Err("This scope needs a Git working tree.".into());
    }
    let mut revisions = Vec::new();
    let mut base_commit = None;
    let mut head_commit = None;
    match request.scope {
        ReviewScope::Staged => revisions.push("--cached".to_string()),
        ReviewScope::Unstaged => {}
        ReviewScope::Branch => {
            let base = request.base.as_deref().unwrap_or("").trim();
            if base.is_empty() || base.len() > 256 || base.starts_with('-') || base.contains(['\0', '\r', '\n']) {
                return Err("Choose a valid base branch or commit (at most 256 characters).".into());
            }
            // Resolve once, then compare fixed commits: a moving ref cannot
            // make the metadata and patch refer to different branch states.
            let base_ref = format!("{base}^{{commit}}");
            let base_oid = run_git_read(cwd, &["rev-parse", "--verify", "--end-of-options", &base_ref]).map_err(|_| "The base branch or commit was not found. Check its name and compare again.")?.trim().to_string();
            let head = run_git_read(cwd, &["rev-parse", "--verify", "HEAD^{commit}"]).map_err(|_| "Branch review needs a committed HEAD.")?.trim().to_string();
            let common = run_git_read(cwd, &["merge-base", &base_oid, &head]).map_err(|_| "The base and HEAD have no common ancestor.")?.trim().to_string();
            revisions.extend([common.clone(), head.clone()]);
            base_commit = Some(common);
            head_commit = Some(head);
        }
        _ => return Err("This scope requires a saved turn snapshot.".into()),
    }
    let read_args = |mode: &'static str| {
        let mut args = vec!["diff", mode, "-z", "--relative", "--no-renames", "--no-ext-diff", "--no-textconv"];
        args.extend(revisions.iter().map(String::as_str));
        args.extend(["--", "."]);
        args
    };
    let (names, names_cut) = run_git_capped(cwd, &read_args("--name-status"), DIFF_LIMIT)?;
    let (numstat, counts_cut) = run_git_capped(cwd, &read_args("--numstat"), DIFF_LIMIT)?;
    let mut args = vec!["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--submodule=short", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative"];
    args.extend(revisions.iter().map(String::as_str));
    args.extend(["--", "."]);
    let (mut diff, diff_cut) = run_git_capped(cwd, &args, DIFF_LIMIT)?;
    let mut truncated = names_cut || counts_cut || diff_cut;
    let mut files = review_files(&names, &numstat, &mut truncated);
    if request.scope == ReviewScope::Unstaged {
        let (new_paths, new_cut) = run_git_capped(cwd, &["ls-files", "--others", "--exclude-standard", "-z", "--", "."], DIFF_LIMIT)?;
        truncated |= new_cut;
        let complete = new_paths.rfind('\0').map(|at| &new_paths[..=at]).unwrap_or("");
        for path in complete.split('\0').filter(|path| !path.is_empty()) {
            if files.len() >= 2000 {
                truncated = true;
                break;
            }
            files.push(GitFile {
                path: path.into(),
                status: "??".into(),
                added: 0,
                removed: 0,
                preview_skipped: None,
            });
        }
        append_untracked_previews(cwd, &mut files, &mut diff, &mut truncated);
    }
    if truncated {
        diff.push_str("\n…truncated");
    }
    Ok(GitReview {
        files,
        diff,
        truncated,
        base_commit,
        head_commit,
    })
}

/// Cut `text` to at most `limit` bytes on a character boundary (a plain
/// `String::truncate` panics when the cut lands inside a multi-byte character,
/// which a large diff of non-ASCII source will do). True when it was cut.
fn cap_text(text: &mut String, limit: usize) -> bool {
    if text.len() <= limit {
        return false;
    }
    let mut cut = limit;
    while !text.is_char_boundary(cut) {
        cut -= 1;
    }
    text.truncate(cut);
    true
}

/// Per-new-file preview cap: enough for a real source file, bounded so a
/// generated artifact cannot crowd out the rest of the diff.
const UNTRACKED_PREVIEW_BYTES: usize = 256 * 1024;
/// At most this many new files get an inline preview per snapshot.
const UNTRACKED_PREVIEW_COUNT: usize = 200;

/// `prefix`-relative path for a diff header, quoted the way `core.quotePath`
/// does it: bare while every byte is printable ASCII, otherwise wrapped in
/// double quotes with C escapes (`\t`, `\"`, `\\`) and octal for the rest.
fn diff_path(prefix: &str, path: &str) -> String {
    let bytes = path.as_bytes();
    if !bytes.iter().any(|byte| *byte < 0x20 || *byte == b'"' || *byte == b'\\' || *byte >= 0x80) {
        return format!("{prefix}{path}");
    }
    let mut escaped = String::with_capacity(path.len() + 8);
    for byte in bytes {
        let text = match *byte {
            0x07 => "\\a".to_string(),
            0x08 => "\\b".to_string(),
            b'\t' => "\\t".to_string(),
            b'\n' => "\\n".to_string(),
            0x0b => "\\v".to_string(),
            0x0c => "\\f".to_string(),
            b'\r' => "\\r".to_string(),
            b'"' => "\\\"".to_string(),
            b'\\' => "\\\\".to_string(),
            byte if !(0x20..0x80).contains(&byte) => format!("\\{byte:03o}"),
            byte => (byte as char).to_string(),
        };
        escaped.push_str(&text);
    }
    format!("\"{prefix}{escaped}\"")
}

/// What one `??` entry contributes to the snapshot diff.
enum UntrackedPreview {
    /// A synthetic `new file` patch plus the number of lines added.
    Patch {
        text: String,
        added: u32,
    },
    /// The honest reason there is no preview, for the dock to report.
    Skipped(&'static str),
}

/// Preview one untracked file. The read stays inside the granted cwd (lexical
/// `..`/absolute rejection, then canonical containment so a symlink inside the
/// folder cannot redirect the read outside it), is bounded at
/// `UNTRACKED_PREVIEW_BYTES + 1`, and only produces a patch for UTF-8 text
/// without NULs. `budget` is the room left under `DIFF_LIMIT`.
fn untracked_preview(canonical_cwd: &Path, relative: &str, budget: usize) -> UntrackedPreview {
    use std::io::Read;
    let candidate = Path::new(relative);
    if relative.is_empty() || relative.len() > 4096 || candidate.is_absolute() || candidate.components().any(|part| !matches!(part, std::path::Component::Normal(_))) {
        return UntrackedPreview::Skipped("unsupported");
    }
    let joined = canonical_cwd.join(candidate);
    let Ok(meta) = joined.symlink_metadata() else {
        return UntrackedPreview::Skipped("unavailable");
    };
    if !meta.is_file() {
        return UntrackedPreview::Skipped("unsupported");
    }
    // Refuse oversized reads from the stat up front; `take` still caps the
    // read itself in case the file keeps growing underneath us.
    if meta.len() > UNTRACKED_PREVIEW_BYTES as u64 {
        return UntrackedPreview::Skipped("tooLarge");
    }
    let Ok(canonical) = joined.canonicalize() else {
        return UntrackedPreview::Skipped("unavailable");
    };
    if !canonical.starts_with(canonical_cwd) {
        return UntrackedPreview::Skipped("unsupported");
    }
    let Ok(file) = std::fs::File::open(&canonical) else {
        return UntrackedPreview::Skipped("unavailable");
    };
    let mut bytes = Vec::new();
    if file.take(UNTRACKED_PREVIEW_BYTES as u64 + 1).read_to_end(&mut bytes).is_err() {
        return UntrackedPreview::Skipped("unavailable");
    }
    if bytes.len() > UNTRACKED_PREVIEW_BYTES {
        return UntrackedPreview::Skipped("tooLarge");
    }
    if bytes.contains(&0) {
        return UntrackedPreview::Skipped("binary");
    }
    let Ok(text) = String::from_utf8(bytes) else {
        return UntrackedPreview::Skipped("binary");
    };
    // Executable new files keep their real mode in the synthetic patch header.
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 != 0 {
            "100755"
        } else {
            "100644"
        }
    };
    let quoted = diff_path("b/", relative);
    let mut patch = format!("diff --git {} {}\nnew file mode {mode}\n--- /dev/null\n+++ {quoted}\n", diff_path("a/", relative), quoted);
    if !text.is_empty() {
        let body: Vec<&str> = text.split('\n').collect();
        // A trailing newline ends the last line instead of starting an empty one.
        let (lines, terminated) = if text.ends_with('\n') {
            (&body[..body.len() - 1], true)
        } else {
            (&body[..], false)
        };
        patch.push_str(&format!("@@ -0,0 +1,{} @@\n", lines.len()));
        for line in lines {
            patch.push('+');
            patch.push_str(line);
            patch.push('\n');
        }
        if !terminated {
            patch.push_str("\\ No newline at end of file\n");
        }
        if patch.len() > budget {
            return UntrackedPreview::Skipped("limit");
        }
        return UntrackedPreview::Patch {
            text: patch,
            added: lines.len() as u32,
        };
    }
    if patch.len() > budget {
        return UntrackedPreview::Skipped("limit");
    }
    UntrackedPreview::Patch {
        text: patch,
        added: 0,
    }
}

fn git_snapshot_for(cwd: &Path) -> Result<GitSnapshot, String> {
    if !cwd.exists() {
        return Err("Workspace folder no longer exists".into());
    }
    // Work-tree status first: a granted folder outside any repository gets an
    // honest empty snapshot. Real failures — git missing, permissions, a
    // corrupt repo — stay errors; only the "not a git repository" failure and
    // a bare/inside-work-tree=false answer mean non-repo.
    match run_git_read(cwd, &["rev-parse", "--is-inside-work-tree"]) {
        Ok(inside) if inside.trim() == "true" => {}
        Ok(_) => return Ok(GitSnapshot::plain()),
        Err(err) if err.contains("not a git repository") => return Ok(GitSnapshot::plain()),
        Err(err) => return Err(err),
    }
    // The grant may sit inside a larger repository. `status -- .` scopes the
    // work to the granted subtree, and stripping the cwd prefix keeps every
    // reported path cwd-relative so siblings of the grant are never revealed.
    let prefix = run_git_read(cwd, &["rev-parse", "--show-prefix"])?.trim_end().to_string();
    // These five reads are independent, so they run side by side: the snapshot
    // costs as much as the slowest one instead of the sum of all of them. The
    // `HEAD` forms are speculative; an unborn branch discards them below.
    // `--relative` keeps diff paths cwd-relative, matching the status scoping.
    let (porcelain, branch, has_head, numstat, diff) = std::thread::scope(|scope| {
        let status = scope.spawn(|| run_git_read(cwd, &["status", "--porcelain", "-z", "--untracked-files=all", "--", "."]));
        let branch = scope.spawn(|| run_git_read(cwd, &["symbolic-ref", "--short", "HEAD"]).or_else(|_| run_git_read(cwd, &["rev-parse", "--short", "HEAD"])));
        let head = scope.spawn(|| run_git_read(cwd, &["rev-parse", "--verify", "HEAD"]).is_ok());
        let numstat = scope.spawn(|| run_git_read(cwd, &["diff", "--numstat", "-z", "--relative", "HEAD", "--", "."]));
        // Static decoration/context flags: the dock's hunk indices and colors
        // must not move when the user's gitconfig changes.
        let diff = scope.spawn(|| run_git_capped(cwd, &["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "HEAD", "--", "."], DIFF_LIMIT));
        (status.join(), branch.join(), head.join(), numstat.join(), diff.join())
    });
    let panicked = || "git failed: a background read did not finish".to_string();
    let porcelain = porcelain.map_err(|_| panicked())??;
    let branch = branch.map_err(|_| panicked())??.trim().to_string();
    let has_head = has_head.map_err(|_| panicked())?;
    let numstat = numstat.map_err(|_| panicked())?;
    let diff = diff.map_err(|_| panicked())?;
    let (numstat, mut diff, mut truncated) = if has_head {
        let (diff, cut) = diff?;
        (numstat?, diff, cut)
    } else {
        let (staged, staged_cut) = run_git_capped(cwd, &["diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "--", "."], DIFF_LIMIT)?;
        let (worktree, worktree_cut) = run_git_capped(cwd, &["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "--", "."], DIFF_LIMIT)?;
        (run_git_read(cwd, &["diff", "--numstat", "-z", "--cached", "--relative", "--", "."])?, format!("{staged}{worktree}"), staged_cut || worktree_cut)
    };
    truncated |= cap_text(&mut diff, DIFF_LIMIT);
    let counts = parse_numstat_z(&numstat);
    let mut files = Vec::new();
    for (file_path, status) in parse_porcelain_z(&porcelain) {
        // Porcelain paths are repo-root-relative; the granted cwd may be a
        // subdirectory, so keep only entries under it and re-root them.
        let Some(relative) = file_path.strip_prefix(prefix.as_str()).filter(|path| !path.is_empty()) else {
            continue;
        };
        let (added, removed) = counts.get(relative).copied().unwrap_or((0, 0));
        files.push(GitFile {
            path: relative.to_string(),
            status,
            added,
            removed,
            preview_skipped: None,
        });
    }
    // New files get a synthetic `new file` patch appended to the tracked diff,
    // each bounded and honestly flagged when a preview is not safe to show.
    // The cap counts ATTEMPTS, not successes — thousands of binary files must
    // not turn into unbounded stat/open work either.
    append_untracked_previews(cwd, &mut files, &mut diff, &mut truncated);
    if truncated {
        diff.push_str("\n…truncated");
    }
    let conflicted: Vec<String> = files
        .iter()
        .filter(|file| file.status.contains('U') || file.status == "AA" || file.status == "DD")
        .map(|file| file.path.clone())
        .collect();
    let operation = git_operation(cwd);
    Ok(GitSnapshot {
        repository: true,
        dirty: !files.is_empty(),
        files,
        diff,
        truncated,
        conflicted,
        operation,
        branch: if branch.is_empty() {
            "HEAD".into()
        } else {
            branch
        },
    })
}

/// Name the in-progress sequencer/merge operation, if any, by asking git for
/// the state directory rather than guessing paths. Read-only; an unreadable
/// state dir simply reports no operation.
fn git_operation(cwd: &Path) -> Option<String> {
    let git_dir = run_git_read(cwd, &["rev-parse", "--git-dir"]).ok()?;
    let dir = cwd.join(git_dir.trim());
    for (name, marker) in [
        ("merge", "MERGE_HEAD"),
        ("rebase", "rebase-merge"),
        ("rebase", "rebase-apply"),
        ("cherry-pick", "CHERRY_PICK_HEAD"),
        ("revert", "REVERT_HEAD"),
        ("bisect", "BISECT_LOG"),
    ] {
        if dir.join(marker).exists() {
            return Some(name.to_string());
        }
    }
    None
}

fn append_untracked_previews(cwd: &Path, files: &mut [GitFile], diff: &mut String, truncated: &mut bool) {
    let canonical_cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let mut attempts = 0usize;
    for file in files.iter_mut().filter(|file| file.status == "??") {
        if attempts >= UNTRACKED_PREVIEW_COUNT {
            file.preview_skipped = Some("limit".into());
            *truncated = true;
            continue;
        }
        attempts += 1;
        match untracked_preview(&canonical_cwd, &file.path, DIFF_LIMIT.saturating_sub(diff.len())) {
            UntrackedPreview::Patch {
                text,
                added,
            } => {
                file.added = added;
                diff.push_str(&text);
            }
            UntrackedPreview::Skipped(reason) => {
                file.preview_skipped = Some(reason.into());
                if reason == "limit" {
                    *truncated = true;
                }
            }
        }
    }
}

/// Initialize git inside a granted folder. Runs only `git init` — existing
/// files are left exactly as they are and nothing is committed — then returns
/// a fresh snapshot so the dock switches straight to review.
#[tauri::command]
async fn git_init(state: State<'_, AppState>, grant_id: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        git_init_at(&cwd, &grant_id)
    })
    .await
}

#[cfg(test)]
fn git_init_inner(state: &AppState, grant_id: &str) -> Result<GitSnapshot, String> {
    let cwd = grant_root(state, grant_id)?;
    git_init_at(&cwd, grant_id)
}

fn git_init_at(cwd: &Path, grant_id: &str) -> Result<GitSnapshot, String> {
    run_git(cwd, &["init", "-q"])?;
    native_log("info", "git.init", &format!("git init in grant {}", grant_tag(grant_id)));
    git_snapshot_for(cwd)
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WorktreeGrant {
    grant_id: String,
    path: String,
    branch: String,
    base: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WorktreeRemoval {
    branch: Option<String>,
    branch_kept: bool,
}

/// Where app-made worktrees live. Created on demand and canonicalized, so the
/// containment checks below compare like with like.
fn worktree_store<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|_| "Worktree storage is unavailable.")?.join("worktrees");
    std::fs::create_dir_all(&dir).map_err(|err| format!("Worktree storage is unavailable: {err}"))?;
    dir.canonicalize().map_err(|err| format!("Worktree storage is unavailable: {err}"))
}

/// Worktrees made by builds named Muse Code stay in that app's data folder
/// (see `legacy.rs`). This is their store while any remain.
fn legacy_worktree_store<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let data = app.path().app_data_dir().ok()?;
    legacy::sibling(&data).join("worktrees").canonicalize().ok()
}

/// The store a grant's worktree belongs to: the legacy one when its root lies
/// there, otherwise the current store.
fn worktree_store_for<R: Runtime>(app: &AppHandle<R>, state: &AppState, grant_id: &str) -> Result<PathBuf, String> {
    let store = worktree_store(app)?;
    let Some(legacy) = legacy_worktree_store(app) else {
        return Ok(store);
    };
    let root = state.grants.lock().map_err(|err| err.to_string())?.get(grant_id).cloned();
    Ok(if root.is_some_and(|root| root.starts_with(&legacy)) { legacy } else { store })
}

/// Create a worktree of a granted repository and mint a grant for its root.
/// This is the one place a grant is derived instead of picked: the new root is
/// a directory this command just created inside the app's own store, for a
/// repository the caller already holds, so it widens nothing.
#[tauri::command]
async fn git_worktree_create(app: AppHandle, grant_id: String, base: Option<String>) -> Result<WorktreeGrant, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        // A legacy worktree is refused like any other: the inner check sees its store.
        let store = worktree_store_for(&app, &state, &grant_id)?;
        git_worktree_create_inner(&state, &store, &grant_id, base.as_deref())
    })
    .await
}

fn git_worktree_create_inner(state: &AppState, store: &Path, grant_id: &str, base: Option<&str>) -> Result<WorktreeGrant, String> {
    let root = grant_root(state, grant_id)?;
    if root.starts_with(store) {
        return Err("Start a worktree thread from the workspace, not from another worktree.".into());
    }
    let _write = git_write_lock();
    record_workspace_mutation(&root);
    record_workspace_mutation(store);
    let created = worktrees::create(&root, store, base)?;
    // The grant may have been revoked while git ran. Its worktrees go with it.
    if grant_root(state, grant_id).ok().as_ref() != Some(&root) || !created.path.starts_with(store) {
        let _ = worktrees::remove(Some(&root), &created.path, true);
        return Err("Workspace access changed while creating the worktree.".into());
    }
    let grant = match mint_grant(state, created.path.clone()) {
        Ok(grant) => grant,
        Err(err) => {
            let _ = worktrees::remove(Some(&root), &created.path, true);
            return Err(err);
        }
    };
    native_log("info", "worktree.create", &format!("git worktree created for grant {} as {}", grant_tag(grant_id), grant_tag(&grant.grant_id)));
    Ok(WorktreeGrant {
        grant_id: grant.grant_id,
        path: grant.path,
        branch: created.branch,
        base: created.base,
        warning: grant.warning,
    })
}

/// Grants whose roots are worktrees of the repository at `root`.
fn derived_grants(grants: &HashMap<String, PathBuf>, store: &Path, root: &Path) -> Vec<(String, PathBuf)> {
    let home = worktrees::repo_store(store, root);
    grants.iter().filter(|(_, dir)| dir.parent() == Some(home.as_path())).map(|(id, dir)| (id.clone(), dir.clone())).collect()
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WorktreeHandoff {
    /// Files the applied patch touched. Zero means there was nothing to apply.
    files: usize,
    snapshot: GitSnapshot,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WorktreeCherryPick {
    path: String,
    hunk: Option<u32>,
    already_applied: bool,
    snapshot: GitSnapshot,
}

/// Apply a worktree's changes to the workspace folder it came from, as
/// uncommitted edits. All or nothing: if any part does not apply to what is in
/// the workspace now, nothing there changes. The worktree is left as it is.
#[tauri::command]
async fn git_worktree_handoff(app: AppHandle, grant_id: String) -> Result<WorktreeHandoff, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let store = worktree_store_for(&app, &state, &grant_id)?;
        git_worktree_handoff_inner(&state, &store, &grant_id)
    })
    .await
}

/// The granted workspace an app-made worktree was created from, when that
/// workspace is still granted. `None` for any other folder, including one a
/// user picked that merely lives under the store.
fn worktree_origin(state: &AppState, store: &Path, dir: &Path) -> Option<PathBuf> {
    let home = dir.parent().filter(|home| home.parent() == Some(store))?;
    let grants = state.grants.lock().ok()?;
    grants.values().find(|root| !root.starts_with(store) && worktrees::repo_store(store, root) == home).cloned()
}

fn git_worktree_handoff_inner(state: &AppState, store: &Path, grant_id: &str) -> Result<WorktreeHandoff, String> {
    let dir = grant_root(state, grant_id)?;
    dir.parent().filter(|home| home.parent() == Some(store)).ok_or("That folder is not a worktree made by Glitter.")?;
    // The destination is the granted workspace this worktree was made from; a
    // revoked workspace cannot be written to through its worktree.
    let repo = worktree_origin(state, store, &dir)
        .filter(|repo| repo.exists())
        .ok_or("The workspace this worktree came from is not open. Re-open it, then try again.")?;
    let _write = git_write_lock();
    record_workspace_mutation(&repo);
    let Some(patch) = worktrees::changes(&repo, &dir)? else {
        return Ok(WorktreeHandoff {
            files: 0,
            snapshot: git_snapshot_for(&repo)?,
        });
    };
    // The patch stays bytes end to end: a file in another encoding must arrive unchanged.
    let files = patch.split(|byte| *byte == b'\n').filter(|line| line.starts_with(b"diff --git ")).count();
    // `--check` first, so a patch that cannot land leaves no partial edits behind.
    run_git_stdin_bytes(&repo, &["apply", "--check", "--whitespace=nowarn", "-"], &patch).map_err(|_| "These changes do not apply cleanly to the workspace folder as it is now. Nothing was changed. Commit or set aside the conflicting edits there, or merge the worktree's branch with git.".to_string())?;
    run_git_stdin_bytes(&repo, &["apply", "--whitespace=nowarn", "-"], &patch)?;
    native_log("info", "worktree.handoff", &format!("git worktree handoff: {files} file(s) from grant {}", grant_tag(grant_id)));
    Ok(WorktreeHandoff {
        files,
        snapshot: git_snapshot_for(&repo)?,
    })
}

/// Cherry-pick one file or a single hunk from an app-made worktree into its
/// owning workspace folder as uncommitted edits. Uses `run_git_stdin_bytes`
/// (hardened hooks/filters) and runs `--check` before modifying the workspace.
#[tauri::command]
async fn git_worktree_cherry_pick(
    app: AppHandle,
    grant_id: String,
    path: String,
    hunk: Option<u32>,
    scope: Option<String>,
    base: Option<String>,
) -> Result<WorktreeCherryPick, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let store = worktree_store_for(&app, &state, &grant_id)?;
        git_worktree_cherry_pick_inner(&state, &store, &grant_id, &path, hunk, scope.as_deref(), base.as_deref())
    })
    .await
}

fn confine_relative_destination(repo: &Path, rel: &str) -> Result<(), String> {
    let canon_repo = repo.canonicalize().map_err(|_| "The workspace folder is no longer available.".to_string())?;
    let mut cursor = repo.to_path_buf();
    for component in Path::new(rel).components() {
        cursor.push(component);
        if cursor.symlink_metadata().is_ok() {
            let canon = cursor.canonicalize().map_err(|_| "Cherry-picking through a broken symlink is not allowed.".to_string())?;
            if !canon.starts_with(&canon_repo) {
                return Err("Cherry-picking outside the workspace is not allowed.".into());
            }
        }
    }
    Ok(())
}

fn worktree_branch_merge_base(dir: &Path, base: Option<&str>) -> Result<(String, String), String> {
    let trimmed = base.unwrap_or("").trim();
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed.starts_with('-') || trimmed.contains(['\0', '\r', '\n']) {
        return Err("Choose a valid base branch or commit (at most 256 characters).".into());
    }
    let base_ref = format!("{trimmed}^{{commit}}");
    let base_oid = run_git_read(dir, &["rev-parse", "--verify", "--end-of-options", &base_ref])
        .map_err(|_| "The base branch or commit was not found. Check its name and compare again.")?
        .trim()
        .to_string();
    let head = run_git_read(dir, &["rev-parse", "--verify", "HEAD^{commit}"])
        .map_err(|_| "Branch review needs a committed HEAD.")?
        .trim()
        .to_string();
    let common = run_git_read(dir, &["merge-base", &base_oid, &head])
        .map_err(|_| "The base and HEAD have no common ancestor.")?
        .trim()
        .to_string();
    Ok((common, head))
}

fn git_worktree_cherry_pick_inner(
    state: &AppState,
    store: &Path,
    grant_id: &str,
    path: &str,
    hunk: Option<u32>,
    scope: Option<&str>,
    base: Option<&str>,
) -> Result<WorktreeCherryPick, String> {
    let dir = grant_root(state, grant_id)?;
    dir.parent().filter(|home| home.parent() == Some(store)).ok_or("That folder is not a worktree made by Glitter.")?;
    let repo = worktree_origin(state, store, &dir)
        .filter(|repo| repo.exists())
        .ok_or("The workspace this worktree came from is not open. Re-open it, then try again.")?;
    let rel = discard_path(&dir, path)?;
    confine_relative_destination(&repo, &rel)?;
    let scope_mode = match scope {
        None | Some("all") => "all",
        Some("staged") => "staged",
        Some("unstaged") => "unstaged",
        Some("branch") => "branch",
        Some(_) => return Err("Switch to All changes, Staged, Unstaged, or Branch to cherry-pick changes.".into()),
    };
    let scoped = format!(":(literal){rel}");

    let _write = git_write_lock();
    record_workspace_mutation(&repo);

    // Fail closed when the destination file in the workspace has unresolved merge conflicts.
    if !run_git_read(&repo, &["diff", "--name-only", "--diff-filter=U", "--", scoped.as_str()])?
        .trim()
        .is_empty()
    {
        return Err(format!("{rel} has unresolved merge conflicts in the workspace. Resolve them before cherry-picking."));
    }

    let patch: Vec<u8> = match hunk {
        None => {
            let raw = match scope_mode {
                "all" => worktrees::changes_for_path(&repo, &dir, &rel)?,
                "staged" => Some(run_git_read_bytes(
                    &dir,
                    &["diff", "--binary", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", "--full-index", "--no-renames", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "--", scoped.as_str()],
                )?),
                "unstaged" => {
                    let wt = run_git_read_bytes(
                        &dir,
                        &["diff", "--binary", "--no-color", "--no-ext-diff", "--no-textconv", "--full-index", "--no-renames", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "--", scoped.as_str()],
                    )?;
                    if wt.iter().all(u8::is_ascii_whitespace) {
                        worktrees::untracked_file_patch(&dir, &rel)?
                    } else {
                        Some(wt)
                    }
                }
                "branch" => {
                    let (common, head) = worktree_branch_merge_base(&dir, base)?;
                    Some(run_git_read_bytes(
                        &dir,
                        &["diff", "--binary", "--no-color", "--no-ext-diff", "--no-textconv", "--full-index", "--no-renames", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", &common, &head, "--", scoped.as_str()],
                    )?)
                }
                _ => None,
            };
            let Some(bytes) = raw.filter(|bytes| !bytes.iter().all(u8::is_ascii_whitespace)) else {
                return Err(format!("No changes found for {rel} to cherry-pick."));
            };
            bytes
        }
        Some(idx) => {
            let diff_text = match scope_mode {
                "all" => {
                    let direct = if run_git_read(&dir, &["rev-parse", "--verify", "HEAD"]).is_ok() {
                        run_git_read(&dir, &["diff", "HEAD", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--submodule=short", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "--", scoped.as_str()])?
                    } else {
                        String::new()
                    };
                    if direct.trim().is_empty() {
                        let bytes = worktrees::changes_for_path(&repo, &dir, &rel)?
                            .ok_or_else(|| format!("No changes found for {rel} to cherry-pick."))?;
                        String::from_utf8(bytes).map_err(|_| "Binary files cannot be cherry-picked by hunk; cherry-pick the whole file instead.".to_string())?
                    } else {
                        direct
                    }
                }
                "staged" => run_git_read(&dir, &["diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--submodule=short", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "--", scoped.as_str()])?,
                "unstaged" => {
                    let wt = run_git_read(&dir, &["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--submodule=short", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "--", scoped.as_str()])?;
                    if wt.trim().is_empty() {
                        let bytes = worktrees::untracked_file_patch(&dir, &rel)?
                            .ok_or_else(|| format!("No changes found for {rel} to cherry-pick."))?;
                        String::from_utf8(bytes).map_err(|_| "Binary files cannot be cherry-picked by hunk; cherry-pick the whole file instead.".to_string())?
                    } else {
                        wt
                    }
                }
                "branch" => {
                    let (common, head) = worktree_branch_merge_base(&dir, base)?;
                    run_git_read(&dir, &["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--submodule=short", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", &common, &head, "--", scoped.as_str()])?
                }
                _ => String::new(),
            };
            if diff_text.contains("GIT binary patch") || diff_text.lines().any(|line| line.starts_with("Binary files ")) {
                return Err("Binary files cannot be cherry-picked by hunk; cherry-pick the whole file instead.".into());
            }
            if diff_text.trim().is_empty() {
                return Err(format!("No changes found for {rel} to cherry-pick."));
            }
            single_hunk_patch(&diff_text, idx)?.into_bytes()
        }
    };

    if run_git_stdin_bytes(&repo, &["apply", "--check", "--whitespace=nowarn", "-"], &patch).is_err() {
        if run_git_stdin_bytes(&repo, &["apply", "-R", "--check", "--whitespace=nowarn", "-"], &patch).is_ok() {
            return Ok(WorktreeCherryPick {
                path: rel,
                hunk,
                already_applied: true,
                snapshot: git_snapshot_for(&repo)?,
            });
        }
        return Err(match hunk {
            Some(idx) => format!("Hunk {} of {rel} conflicts with the current workspace edits. Nothing was changed.", idx + 1),
            None => format!("Changes to {rel} conflict with the current workspace edits. Nothing was changed."),
        });
    }

    run_git_stdin_bytes(&repo, &["apply", "--whitespace=nowarn", "-"], &patch)?;
    native_log("info", "worktree.cherry_pick", &format!("git worktree cherry-pick {} (hunk {:?}) from grant {}", rel, hunk, grant_tag(grant_id)));
    Ok(WorktreeCherryPick {
        path: rel,
        hunk,
        already_applied: false,
        snapshot: git_snapshot_for(&repo)?,
    })
}

/// Remove a worktree this app created, with its uncommitted files, and revoke
/// its grant. Only grants rooted in the worktree store qualify, so this can
/// never delete a folder the user opened. By default the branch survives when it
/// holds commits no other ref has; `delete_branch: true` also drops an
/// app-created `glitter/` or `muse/` branch when discarding an arena candidate.
#[tauri::command]
async fn git_worktree_remove(app: AppHandle, grant_id: String, delete_branch: Option<bool>) -> Result<WorktreeRemoval, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let store = worktree_store_for(&app, &state, &grant_id)?;
        let removed = git_worktree_remove_with_options(&state, &store, &grant_id, delete_branch.unwrap_or(false))?;
        if legacy_worktree_store(&app).as_ref() == Some(&store) {
            legacy::prune_worktree_store(&store);
        }
        Ok(removed)
    })
    .await
}

fn git_worktree_remove_inner(state: &AppState, store: &Path, grant_id: &str) -> Result<WorktreeRemoval, String> {
    git_worktree_remove_with_options(state, store, grant_id, false)
}

fn git_worktree_remove_with_options(state: &AppState, store: &Path, grant_id: &str, force_delete_branch: bool) -> Result<WorktreeRemoval, String> {
    if !valid_grant_id(grant_id) {
        return Err("Unknown workspace grant.".into());
    }
    let _write = git_write_lock();
    // The directory may already be gone, so this reads the table directly
    // rather than through `grant_root`.
    let (dir, repo) = {
        let grants = state.grants.lock().map_err(|err| err.to_string())?;
        let dir = grants.get(grant_id).cloned().ok_or("Unknown workspace grant.")?;
        let home = dir.parent().filter(|home| home.parent() == Some(store)).ok_or("That folder is not a worktree made by Glitter.")?;
        let repo = grants.values().find(|root| !root.starts_with(store) && worktrees::repo_store(store, root) == home).cloned();
        (dir, repo)
    };
    record_workspace_mutation(&dir);
    if let Some(repo) = &repo { record_workspace_mutation(repo); }
    let removed = worktrees::remove_with_options(repo.as_deref().filter(|repo| repo.exists()), &dir, true, force_delete_branch)?;
    native_log("info", "worktree.remove", &format!("git worktree removed: grant {}", grant_tag(grant_id)));
    if let Ok(mut terminals) = state.terminals.lock() {
        terminals.close_grants(&[grant_id.to_string()]);
    }
    {
        let mut grants = state.grants.lock().map_err(|err| err.to_string())?;
        grants.remove(grant_id);
        let _ = persist_grants(&grants);
    }
    drop_grant_bindings(state, grant_id);
    Ok(WorktreeRemoval {
        branch: removed.branch,
        branch_kept: removed.branch_kept,
    })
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

#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct GitBranch {
    name: String,
    current: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    upstream: Option<String>,
}

const BRANCH_LIST_LIMIT: usize = 100;

/// Local branches, most recently committed first.
#[tauri::command]
async fn git_branches(state: State<'_, AppState>, grant_id: String) -> Result<Vec<GitBranch>, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || git_branches_at(&cwd)).await
}

fn git_branches_at(cwd: &Path) -> Result<Vec<GitBranch>, String> {
    let listed = run_git_read(cwd, &["for-each-ref", "--sort=-committerdate", &format!("--count={BRANCH_LIST_LIMIT}"), "--format=%(HEAD)%09%(refname:short)%09%(upstream:short)", "refs/heads"])?;
    Ok(listed
        .lines()
        .filter_map(|line| {
            let mut parts = line.split('\t');
            let (head, name, upstream) = (parts.next()?, parts.next()?, parts.next().unwrap_or(""));
            (!name.is_empty()).then(|| GitBranch {
                name: name.to_string(),
                current: head == "*",
                upstream: (!upstream.is_empty()).then(|| upstream.to_string()),
            })
        })
        .collect())
}

/// A branch name the renderer nominated, checked by git's own rules before it
/// reaches a command line. `--branch` also refuses a leading dash.
fn valid_branch_name(cwd: &Path, name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 200 || name.chars().any(|ch| ch.is_control() || ch.is_whitespace()) || run_git_read(cwd, &["check-ref-format", "--branch", name]).is_err() {
        return Err("That is not a valid branch name.".into());
    }
    Ok(())
}

/// Switch to a local branch, or create one from the current commit. Uncommitted
/// changes come along; git refuses the switch when they would be overwritten.
#[tauri::command]
async fn git_switch(state: State<'_, AppState>, grant_id: String, branch: String, create: bool) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _guard = git_write_lock();
        record_workspace_mutation(&cwd);
        git_switch_at(&cwd, &branch, create)?;
        native_log(
            "info",
            "git.switch",
            &format!("git switch{} in grant {}", if create { " -c" } else { "" }, grant_tag(&grant_id)),
        );
        git_snapshot_for(&cwd)
    })
    .await
}

fn git_switch_at(cwd: &Path, branch: &str, create: bool) -> Result<(), String> {
    valid_branch_name(cwd, branch)?;
    let exists = run_git_read(cwd, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok();
    if create && exists {
        return Err(format!("A branch named {branch} already exists."));
    }
    if !create && !exists {
        return Err(format!("There is no local branch named {branch}."));
    }
    let args: &[&str] = if create {
        &["switch", "-c", branch]
    } else {
        &["switch", branch]
    };
    run_git(cwd, args).map(|_| ()).map_err(|err| {
        if err.contains("would be overwritten") {
            "Your uncommitted changes would be overwritten on that branch. Commit or discard them first.".into()
        } else if err.contains("already checked out") || err.contains("is already used by worktree") {
            format!("{branch} is checked out in another worktree.")
        } else {
            err
        }
    })
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct GitPush {
    branch: String,
    remote: String,
}

/// A network git or `gh` command. It runs with the user's own environment so
/// their credential helper, SSH agent and `gh` login apply; this app never
/// handles a git credential. Nothing can prompt: there is no terminal, so a
/// missing credential fails at once instead of hanging. The repository's own
/// settings are guarded as for every app git call; `gh` runs git itself, so it
/// gets the same settings through git's environment.
fn network_command(program: &str, cwd: &Path) -> Result<Command, String> {
    let config = RepoGitConfig::guard(cwd, GitUse::Network)?;
    let mut cmd = command(program);
    if program == "git" {
        config.apply_args(&mut cmd);
    } else {
        config.apply_env(&mut cmd);
    }
    cmd.current_dir(cwd).env("GIT_TERMINAL_PROMPT", "0").env("GH_PROMPT_DISABLED", "1").env("GH_NO_UPDATE_NOTIFIER", "1");
    if std::env::var_os("GIT_SSH_COMMAND").is_none() {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    Ok(cmd)
}

const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);

fn tool_failure(what: &str, output: &std::process::Output) -> String {
    let detail = String::from_utf8_lossy(&output.stderr);
    let detail = detail.lines().map(str::trim).rfind(|line| !line.is_empty()).unwrap_or("no details").to_string();
    format!("{what}: {}", redact_log_detail(&detail))
}

/// Push the current branch. A branch with an upstream pushes there; a new one
/// is published to `origin` (or the only remote) and tracks it.
#[tauri::command]
async fn git_push(state: State<'_, AppState>, grant_id: String) -> Result<GitPush, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let pushed = git_push_at(&cwd)?;
        native_log("info", "git.push", &format!("git push in grant {}", grant_tag(&grant_id)));
        Ok(pushed)
    })
    .await
}

fn git_push_at(cwd: &Path) -> Result<GitPush, String> {
    let branch = run_git_read(cwd, &["symbolic-ref", "--short", "-q", "HEAD"]).map(|out| out.trim().to_string()).unwrap_or_default();
    if branch.is_empty() {
        return Err("Check out a branch before pushing. HEAD is detached.".into());
    }
    let tracked = run_git_read(cwd, &["config", "--get", &format!("branch.{branch}.remote")]).map(|out| out.trim().to_string()).unwrap_or_default();
    let mut cmd = network_command("git", cwd)?;
    let remote = if !tracked.is_empty() && tracked != "." {
        cmd.arg("push");
        tracked
    } else {
        let remotes: Vec<String> = run_git_read(cwd, &["remote"])?.lines().map(str::to_string).filter(|name| !name.is_empty()).collect();
        let remote = if remotes.iter().any(|name| name == "origin") {
            "origin".to_string()
        } else if remotes.len() == 1 {
            remotes[0].clone()
        } else if remotes.is_empty() {
            return Err("This repository has no remote to push to. Add one with git first.".into());
        } else {
            return Err("This branch has no upstream and the repository has several remotes. Set the upstream with git first.".into());
        };
        cmd.args(["push", "-u", "--", &remote, &branch]);
        remote
    };
    let output = run_bounded(cmd, "git push", NETWORK_TIMEOUT)?;
    if !output.status.success() {
        return Err(tool_failure("Push failed", &output));
    }
    Ok(GitPush {
        branch,
        remote,
    })
}

/// Bring the current branch up to its upstream, fast-forward only. Nothing is
/// merged or rebased here: if the branch has diverged, or local changes are in
/// the way, git refuses and the working tree is left as it was.
#[tauri::command]
async fn git_pull(state: State<'_, AppState>, grant_id: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _guard = git_write_lock();
        record_workspace_mutation(&cwd);
        git_pull_at(&cwd)?;
        native_log("info", "git.pull", &format!("git pull in grant {}", grant_tag(&grant_id)));
        git_snapshot_for(&cwd)
    })
    .await
}

fn git_pull_at(cwd: &Path) -> Result<(), String> {
    let branch = run_git_read(cwd, &["symbolic-ref", "--short", "-q", "HEAD"]).map(|out| out.trim().to_string()).unwrap_or_default();
    if branch.is_empty() {
        return Err("Check out a branch before pulling. HEAD is detached.".into());
    }
    if run_git_read(cwd, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).is_err() {
        return Err(format!("{branch} has no upstream to pull from. Push it first, or set the upstream with git."));
    }
    let mut cmd = network_command("git", cwd)?;
    cmd.args(["pull", "--ff-only", "--no-rebase"]);
    let output = run_bounded(cmd, "git pull", NETWORK_TIMEOUT)?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
        if detail.contains("not possible to fast-forward") || detail.contains("diverging branches") || detail.contains("divergent branches") {
            return Err(format!("{branch} and its upstream have diverged. Merge or rebase with git, then try again."));
        }
        if detail.contains("would be overwritten") {
            return Err("Your uncommitted changes would be overwritten by the pull. Commit or discard them first.".into());
        }
        return Err(tool_failure("Pull failed", &output));
    }
    Ok(())
}

#[derive(Debug, Serialize, Clone, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
struct PullRequest {
    /// Why pull requests are unavailable here (no `gh`, not signed in). Absent when they work.
    #[serde(skip_serializing_if = "Option::is_none")]
    unavailable: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    number: Option<u64>,
    /// `OPEN`, `MERGED` or `CLOSED`, as GitHub reports it.
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<String>,
    /// `passing`, `failing`, `pending`, or `none` when the PR has no checks.
    #[serde(skip_serializing_if = "Option::is_none")]
    checks: Option<String>,
}

/// Fold GitHub's per-check rollup into one word. Anything failed wins, then anything unfinished.
fn checks_summary(rollup: &Value) -> &'static str {
    let Some(checks) = rollup.as_array().filter(|checks| !checks.is_empty()) else {
        return "none";
    };
    let word = |check: &Value, key: &str| check.get(key).and_then(Value::as_str).unwrap_or("").to_ascii_uppercase();
    let mut pending = false;
    for check in checks {
        let (status, conclusion, state) = (word(check, "status"), word(check, "conclusion"), word(check, "state"));
        if matches!(conclusion.as_str(), "FAILURE" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE") || matches!(state.as_str(), "FAILURE" | "ERROR") {
            return "failing";
        }
        if (!status.is_empty() && status != "COMPLETED") || matches!(state.as_str(), "PENDING" | "EXPECTED") {
            pending = true;
        }
    }
    if pending {
        "pending"
    } else {
        "passing"
    }
}

fn parse_pull_request(json: &str) -> Result<PullRequest, String> {
    let value: Value = serde_json::from_str(json).map_err(|_| "GitHub CLI returned something unreadable.".to_string())?;
    Ok(PullRequest {
        unavailable: None,
        url: value.get("url").and_then(Value::as_str).filter(|url| url_open_allowed(url)).map(str::to_string),
        number: value.get("number").and_then(Value::as_u64),
        state: value.get("state").and_then(Value::as_str).map(str::to_string),
        checks: Some(checks_summary(value.get("statusCheckRollup").unwrap_or(&Value::Null)).to_string()),
    })
}

/// The current branch's pull request, read (or first created) with the user's
/// own `gh`. Creating one uses the branch's commits for the title and body.
#[tauri::command]
async fn git_pull_request(state: State<'_, AppState>, grant_id: String, create: bool) -> Result<PullRequest, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || git_pull_request_at(&cwd, create)).await
}

fn git_pull_request_at(cwd: &Path, create: bool) -> Result<PullRequest, String> {
    let unavailable = |reason: &str| {
        Ok(PullRequest {
            unavailable: Some(reason.to_string()),
            ..PullRequest::default()
        })
    };
    let mut auth = network_command("gh", cwd)?;
    auth.args(["auth", "status"]);
    match run_bounded(auth, "GitHub CLI", Duration::from_secs(30)) {
        Err(err) if err.starts_with("Could not start") => return unavailable("Install the GitHub CLI (gh) to create pull requests here."),
        Err(err) => return Err(err),
        Ok(output) if !output.status.success() => return unavailable("Sign in to the GitHub CLI with `gh auth login` to create pull requests here."),
        Ok(_) => {}
    }
    if create {
        let mut cmd = network_command("gh", cwd)?;
        cmd.args(["pr", "create", "--fill"]);
        let output = run_bounded(cmd, "GitHub CLI", NETWORK_TIMEOUT)?;
        if !output.status.success() {
            return Err(tool_failure("Could not create the pull request", &output));
        }
    }
    let mut view = network_command("gh", cwd)?;
    view.args(["pr", "view", "--json", "url,number,state,statusCheckRollup"]);
    let output = run_bounded(view, "GitHub CLI", NETWORK_TIMEOUT)?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
        // No pull request for this branch yet is an answer, not a failure.
        if detail.contains("no pull requests found") || detail.contains("no open pull requests") {
            return Ok(PullRequest::default());
        }
        return Err(tool_failure("Could not read the pull request", &output));
    }
    parse_pull_request(&String::from_utf8_lossy(&output.stdout))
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

const DISCARD_PATH_LIMIT: usize = 200;
const DISCARD_PATH_LEN: usize = 1024;

/// Confine a renderer-supplied discard path to the granted repo: it must be a
/// short repo-relative path with no `..` escape. Existing files additionally
/// resolve canonically so a symlink inside the repo cannot redirect the
/// discard outside it; deleted files (which cannot canonicalize) rely on the
/// lexical check plus git's own pathspec confinement to the repo.
fn discard_path(cwd: &Path, raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.len() > DISCARD_PATH_LEN || raw.contains('\0') {
        return Err("That file path is not valid for discard.".into());
    }
    let candidate = Path::new(raw);
    if candidate.is_absolute() || candidate.components().any(|part| matches!(part, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_))) {
        return Err("That file path is not valid for discard.".into());
    }
    let joined = cwd.join(candidate);
    if joined.symlink_metadata().is_ok() {
        let canon = joined.canonicalize().map_err(|_| "That file is no longer available.".to_string())?;
        if !canon.starts_with(cwd) {
            return Err("Discarding files is limited to the current workspace.".into());
        }
    }
    Ok(raw.to_string())
}

/// Discard working-tree changes for listed repo-relative paths: tracked files
/// restore from HEAD (unstaging first), untracked files are removed, ignored
/// files are never touched. Unchanged paths are a silent no-op. Returns a
/// fresh snapshot so the dock re-renders from truth.
#[tauri::command]
async fn git_discard_files(state: State<'_, AppState>, grant_id: String, paths: Vec<String>) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        git_discard_files_at(&cwd, &grant_id, paths)
    })
    .await
}

#[cfg(test)]
fn git_discard_files_inner(state: &AppState, grant_id: &str, paths: Vec<String>) -> Result<GitSnapshot, String> {
    let cwd = grant_root(state, grant_id)?;
    git_discard_files_at(&cwd, grant_id, paths)
}

fn git_discard_files_at(cwd: &Path, grant_id: &str, paths: Vec<String>) -> Result<GitSnapshot, String> {
    let cwd = cwd.to_path_buf();
    if paths.is_empty() || paths.len() > DISCARD_PATH_LIMIT {
        return Err("Choose between 1 and 200 files to discard.".into());
    }
    let mut confined = Vec::with_capacity(paths.len());
    for raw in &paths {
        confined.push(discard_path(&cwd, raw)?);
    }
    // Literal pathspecs: a file literally named `*.txt` must not glob-match
    // its siblings. (Leading `-` names are already stopped by `--`.)
    let literal = |path: &str| format!(":(literal){path}");
    let scoped: Vec<String> = confined.iter().map(|path| literal(path)).collect();
    let mut status_args = vec!["status", "--porcelain", "-z", "--"];
    status_args.extend(scoped.iter().map(String::as_str));
    let porcelain = run_git(&cwd, &status_args)?;
    let mut tracked = Vec::new();
    let mut untracked = Vec::new();
    let mut added_no_head = Vec::new();
    let has_head = run_git(&cwd, &["rev-parse", "--verify", "HEAD"]).is_ok();
    // Porcelain reports repo-root-relative paths even when scoped by literal
    // pathspecs; re-root them like the snapshot does so a nested grant's files
    // still match the cwd-relative paths the renderer asked for.
    let prefix = run_git(&cwd, &["rev-parse", "--show-prefix"]).unwrap_or_default().trim_end().to_string();
    for (file_path, status) in parse_porcelain_z(&porcelain) {
        let Some(relative) = file_path.strip_prefix(prefix.as_str()).filter(|path| !path.is_empty()).map(str::to_string) else {
            continue;
        };
        if !confined.contains(&relative) {
            continue;
        }
        if status == "??" {
            untracked.push(relative);
        } else if !has_head && status.starts_with('A') {
            // Unborn HEAD: staged-new files have no HEAD version to restore.
            added_no_head.push(relative);
        } else {
            tracked.push(relative);
        }
    }
    if !tracked.is_empty() {
        let mut restore_args = if has_head {
            vec!["restore", "--staged", "--worktree", "--"]
        } else {
            vec!["restore", "--worktree", "--"]
        };
        let scoped: Vec<String> = tracked.iter().map(|path| literal(path)).collect();
        restore_args.extend(scoped.iter().map(String::as_str));
        run_git(&cwd, &restore_args)?;
    }
    for file_path in &added_no_head {
        let scoped = literal(file_path);
        run_git(&cwd, &["rm", "--cached", "-q", "--", scoped.as_str()])?;
        let target = cwd.join(file_path);
        if target.symlink_metadata().is_ok_and(|meta| meta.is_file()) {
            std::fs::remove_file(&target).map_err(|err| format!("Could not discard {file_path}: {err}"))?;
        }
    }
    if !untracked.is_empty() {
        let mut clean_args = vec!["clean", "-fd", "--"];
        let scoped: Vec<String> = untracked.iter().map(|path| literal(path)).collect();
        clean_args.extend(scoped.iter().map(String::as_str));
        run_git(&cwd, &clean_args)?;
    }
    native_log("info", "git.discard", &format!("git discard: {} file(s) in grant {}", tracked.len() + untracked.len() + added_no_head.len(), grant_tag(grant_id)));
    git_snapshot_for(&cwd)
}

/// Discard every uncommitted change in the granted repo (tracked restores,
/// untracked removals, ignored files preserved). The UI confirms before
/// invoking; this command performs no further prompting.
#[tauri::command]
async fn git_discard_all(state: State<'_, AppState>, grant_id: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        git_discard_all_at(&cwd, &grant_id)
    })
    .await
}

#[cfg(test)]
fn git_discard_all_inner(state: &AppState, grant_id: &str) -> Result<GitSnapshot, String> {
    let cwd = grant_root(state, grant_id)?;
    git_discard_all_at(&cwd, grant_id)
}

fn git_discard_all_at(cwd: &Path, grant_id: &str) -> Result<GitSnapshot, String> {
    let cwd = cwd.to_path_buf();
    let has_head = run_git(&cwd, &["rev-parse", "--verify", "HEAD"]).is_ok();
    if has_head {
        run_git(&cwd, &["restore", "--staged", "--worktree", "--", "."])?;
    } else {
        // Unborn HEAD: empty the index so staged-new files become untracked,
        // then clean removes them with the rest. Ignored files survive.
        run_git(&cwd, &["read-tree", "--empty"])?;
    }
    run_git(&cwd, &["clean", "-fd", "--", "."])?;
    native_log("info", "git.discard_all", &format!("git discard-all in grant {}", grant_tag(grant_id)));
    git_snapshot_for(&cwd)
}

/// Extract the `hunk`-th `@@` block (0-based, matching the renderer's
/// grouping) plus the file header as a standalone reverse-appliable patch.
/// `\ No newline` trailers stay with their hunk; a missing hunk fails with
/// a refresh hint instead of touching the tree.
fn single_hunk_patch(diff: &str, hunk: u32) -> Result<String, String> {
    let mut header: Vec<&str> = Vec::new();
    let mut hunks: Vec<Vec<&str>> = Vec::new();
    let trimmed = diff.strip_suffix('\n').unwrap_or(diff);
    for line in trimmed.split('\n') {
        if line.starts_with("@@") {
            hunks.push(vec![line]);
        } else if let Some(last) = hunks.last_mut() {
            last.push(line);
        } else {
            header.push(line);
        }
    }
    let picked = hunks.get(hunk as usize).ok_or_else(|| "That hunk is no longer available. Refresh the diff and retry.".to_string())?;
    let mut patch = header.join("\n");
    patch.push('\n');
    patch.push_str(&picked.join("\n"));
    patch.push('\n');
    Ok(patch)
}

/// Discard one hunk of a tracked file, as that hunk appears in the dock's
/// `diff HEAD` view. Staging of the same file is preserved where git allows
/// it: the hunk is removed from the worktree and — when the index can take
/// the patch — from the index too. Partial staging the index patch cannot
/// represent falls back to a full reset, never leaving a discarded hunk
/// staged. Returns a fresh snapshot.
#[tauri::command]
async fn git_discard_hunk(state: State<'_, AppState>, grant_id: String, path: String, hunk: u32) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        let rel = discard_path(&cwd, &path)?;
        let scoped = format!(":(literal){rel}");
        let has_head = run_git(&cwd, &["rev-parse", "--verify", "HEAD"]).is_ok();
        let staged = if has_head {
            run_git(&cwd, &["diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--", scoped.as_str()])?
        } else {
            String::new()
        };
        if staged.trim().is_empty() {
            // Nothing staged: the index equals HEAD, so the reset is a no-op
            // and the plain worktree diff matches the dock's view.
            if has_head {
                run_git(&cwd, &["reset", "-q", "HEAD", "--", scoped.as_str()])?;
            }
            let diff = run_git(&cwd, &["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--", scoped.as_str()])?;
            let patch = single_hunk_patch(&diff, hunk)?;
            run_git_stdin(&cwd, &["apply", "-R", "--unidiff-zero", "--"], &patch)?;
        } else {
            // Staged content exists: derive the hunk from the combined
            // `diff HEAD` view without resetting the file, so other staged
            // hunks of the same file keep their staging.
            let diff = run_git(&cwd, &["diff", "HEAD", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--", scoped.as_str()])?;
            let patch = single_hunk_patch(&diff, hunk)?;
            run_git_stdin(&cwd, &["apply", "-R", "--unidiff-zero", "--"], &patch)?;
            if run_git_stdin(&cwd, &["apply", "-R", "--unidiff-zero", "--cached", "--"], &patch).is_err() {
                // Partial staging left the index between HEAD and the
                // worktree: reset the file rather than risk committing the
                // hunk the user just discarded.
                run_git(&cwd, &["reset", "-q", "HEAD", "--", scoped.as_str()])?;
            }
        }
        native_log("info", "git.discard_hunk", &format!("git discard-hunk {rel}#{hunk} in grant {}", grant_tag(&grant_id)));
        git_snapshot_for(&cwd)
    })
    .await
}

/// Stage or unstage paths. Unstaging on an unborn HEAD removes the paths
/// from the empty-tree index instead of resetting to a missing commit.
#[tauri::command]
async fn git_stage(state: State<'_, AppState>, grant_id: String, paths: Vec<String>, stage: bool) -> Result<GitSnapshot, String> {
    if paths.is_empty() {
        return Err("Pick at least one file.".into());
    }
    if paths.len() > DISCARD_PATH_LIMIT {
        return Err(format!("Pick at most {DISCARD_PATH_LIMIT} files at a time."));
    }
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        git_stage_at(&cwd, &grant_id, paths, stage)
    })
    .await
}

fn git_stage_at(cwd: &Path, grant_id: &str, paths: Vec<String>, stage: bool) -> Result<GitSnapshot, String> {
    let cwd = cwd.to_path_buf();
    let scoped: Vec<String> = paths.iter().map(|path| discard_path(&cwd, path).map(|rel| format!(":(literal){rel}"))).collect::<Result<_, _>>()?;
    let refs: Vec<&str> = scoped.iter().map(String::as_str).collect();
    if stage {
        let mut args = vec!["add", "--"];
        args.extend(refs);
        run_git(&cwd, &args)?;
    } else if run_git(&cwd, &["rev-parse", "--verify", "HEAD"]).is_ok() {
        let mut args = vec!["reset", "-q", "HEAD", "--"];
        args.extend(refs);
        run_git(&cwd, &args)?;
    } else {
        let mut args = vec!["rm", "--cached", "-q", "--"];
        args.extend(refs);
        run_git(&cwd, &args)?;
    }
    native_log(
        "info",
        if stage { "git.stage" } else { "git.unstage" },
        &format!("git {} in grant {}", if stage { "stage" } else { "unstage" }, grant_tag(grant_id)),
    );
    git_snapshot_for(&cwd)
}

/// Commit staged changes with a message, optionally staging every non-ignored
/// change inside the grant first. Staging and committing share one write lock;
/// if a hook refuses the commit, newly staged files honestly remain staged.
#[tauri::command]
async fn git_commit(state: State<'_, AppState>, grant_id: String, message: String, include_unstaged: Option<bool>) -> Result<GitSnapshot, String> {
    let trimmed = message.trim().to_string();
    if trimmed.is_empty() {
        return Err("Write a commit message first.".into());
    }
    if trimmed.len() > 2000 {
        return Err("Commit messages are limited to 2000 characters.".into());
    }
    let cwd = grant_root(&state, &grant_id)?;
    let include_unstaged = include_unstaged.unwrap_or(false);
    // Git can take a long time; it must not run on the UI thread.
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        let snapshot = git_commit_at(&cwd, &trimmed, include_unstaged)?;
        native_log("info", "git.commit", &format!("git commit in grant {}", grant_tag(&grant_id)));
        Ok(snapshot)
    })
    .await
}

#[tauri::command]
async fn git_resolve_conflict(state: State<'_, AppState>, grant_id: String, path: String, hunk: u32, choice: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        let snapshot = git_resolve_conflict_at(&cwd, &path, hunk, &choice)?;
        native_log("info", "git.resolve_conflict", &format!("git resolve-conflict {path}#{hunk} ({choice}) in grant {}", grant_tag(&grant_id)));
        Ok(snapshot)
    })
    .await
}

#[tauri::command]
async fn git_abort_operation(state: State<'_, AppState>, grant_id: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        let snapshot = git_abort_operation_at(&cwd)?;
        native_log("info", "git.abort_operation", &format!("git abort in grant {}", grant_tag(&grant_id)));
        Ok(snapshot)
    })
    .await
}

/// Whether `text` carries a live conflict marker (`<<<<<<<` … `>>>>>>>` or
/// `|||||||`) at a line start. Diff3's `|||||||` base section only counts
/// inside a hunk, so a lone one outside `<<<<<<<`…`>>>>>>>` is left alone.
fn has_conflict_markers(text: &str) -> bool {
    let mut depth = 0usize;
    for line in text.lines() {
        if line.starts_with("<<<<<<<") {
            depth += 1;
        } else if line.starts_with(">>>>>>>") && depth > 0 {
            depth -= 1;
            if depth == 0 {
                return true;
            }
        }
    }
    false
}

fn git_commit_at(cwd: &Path, message: &str, include_unstaged: bool) -> Result<GitSnapshot, String> {
    // D4.23: never commit while conflict markers remain — in the staged
    // content git would record, or in the worktree files about to be staged.
    // The check runs before any `add`, so a refusal leaves the index untouched.
    let snapshot = git_snapshot_for(cwd).unwrap_or_else(|_| GitSnapshot::plain());
    if snapshot.operation.is_some() && !snapshot.conflicted.is_empty() {
        return Err("This commit has unresolved merge conflicts. Resolve the conflicted files first, then stage and commit.".into());
    }
    let staged = run_git_read(cwd, &["diff", "--cached", "--", "."]).unwrap_or_default();
    if has_conflict_markers(&staged) {
        return Err("This commit still contains conflict markers. Resolve the conflicted files first, then stage and commit.".into());
    }
    if include_unstaged {
        // Unlike `commit -a`, this includes new files. The literal cwd pathspec
        // confines staging to the granted subtree and still honors .gitignore.
        let worktree = run_git_read(cwd, &["diff", "HEAD", "--", "."]).unwrap_or_default();
        if has_conflict_markers(&worktree) {
            return Err("Uncommitted changes still contain conflict markers. Resolve the conflicted files first, then commit.".into());
        }
        run_git(cwd, &["add", "--all", "--", "."])?;
    }
    run_git(cwd, &["commit", "-m", message])?;
    git_snapshot_for(cwd)
}

/// Resolve one conflict hunk (`ours`, `theirs`, or `both`) in a worktree
/// file by rewriting that hunk without its markers, then staging the file
/// when it holds no markers anymore. The file is read and rewritten natively,
/// bounded and grant-confined; an unparseable hunk fails before any write.
pub fn git_resolve_conflict_at(cwd: &Path, path: &str, hunk: u32, choice: &str) -> Result<GitSnapshot, String> {
    if !matches!(choice, "ours" | "theirs" | "both") {
        return Err("Choose ours, theirs, or both.".into());
    }
    // Same confinement as `discard_path`, but canonicalizing both sides so a
    // symlinked root (macOS /tmp → /private/tmp) does not false-refuse.
    if path.is_empty() || path.len() > DISCARD_PATH_LEN || path.contains('\0') {
        return Err("That file path is not valid for resolving conflicts.".into());
    }
    let candidate = Path::new(path);
    if candidate.is_absolute() || candidate.components().any(|part| matches!(part, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_))) {
        return Err("That file path is not valid for resolving conflicts.".into());
    }
    let rel = path.to_string();
    let canonical_cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let file = canonical_cwd.join(&rel);
    let canonical_file = file.canonicalize().map_err(|_| "That conflicted file is no longer available.".to_string())?;
    if !canonical_file.starts_with(&canonical_cwd) {
        return Err("Resolving conflicts is limited to the current workspace.".into());
    }
    let bytes = std::fs::read(&file).map_err(|_| "That conflicted file is no longer available.".to_string())?;
    if bytes.len() > 2_000_000 {
        return Err("That file is too large to resolve here. Open it in the editor instead.".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "That file is not UTF-8 text, so it cannot be resolved here.".to_string())?;
    let rewritten = resolve_conflict_hunk(&text, hunk, choice)
        .ok_or_else(|| "That conflict hunk is no longer available. Refresh the diff and retry.".to_string())?;
    std::fs::write(&file, rewritten.as_bytes()).map_err(|err| format!("Could not write {rel}: {err}"))?;
    if !has_conflict_markers(&rewritten) {
        // Fully resolved: stage it, so the conflict clears from the snapshot.
        let scoped = format!(":(literal){rel}");
        let _ = run_git(cwd, &["add", "--", scoped.as_str()]);
    }
    git_snapshot_for(cwd)
}

/// Rewrite the `hunk`-th `<<<<<<<`…`>>>>>>>` block keeping the chosen side(s).
/// Returns None when the hunk index is out of range or the block is unterminated.
fn resolve_conflict_hunk(text: &str, hunk: u32, choice: &str) -> Option<String> {
    let mut out: Vec<&str> = Vec::new();
    let mut seen = 0u32;
    let mut lines = text.lines();
    let trailing_newline = text.ends_with('\n');
    while let Some(line) = lines.next() {
        if !line.starts_with("<<<<<<<") {
            out.push(line);
            continue;
        }
        let mine = seen == hunk;
        seen += 1;
        let (mut ours, mut base, mut theirs) = (Vec::new(), Vec::new(), Vec::new());
        let mut section = 0u32; // 0 ours, 1 base, 2 theirs
        let mut closed = false;
        while let Some(next) = lines.next() {
            if next.starts_with("|||||||") && section == 0 {
                section = 1;
            } else if next.starts_with("=======") {
                section = 2;
            } else if next.starts_with(">>>>>>>") {
                closed = true;
                break;
            } else if section == 0 {
                ours.push(next);
            } else if section == 1 {
                base.push(next);
            } else {
                theirs.push(next);
            }
        }
        if !closed {
            return None;
        }
        if mine {
            match choice {
                "ours" => out.extend(ours),
                "theirs" => out.extend(theirs),
                _ => {
                    out.extend(ours);
                    out.extend(theirs);
                }
            }
            let _ = &base;
        } else {
            // Re-emit untouched hunks verbatim, markers included.
            out.push(line);
            out.extend(ours);
            if !base.is_empty() {
                out.push("|||||||");
                out.extend(base);
            }
            out.push("=======");
            out.extend(theirs);
            out.push(">>>>>>>");
        }
    }
    if seen <= hunk {
        return None;
    }
    let mut joined = out.join("\n");
    if trailing_newline && !joined.is_empty() {
        joined.push('\n');
    }
    Some(joined)
}

/// Abort the in-progress merge/rebase/cherry-pick/revert, returning the
/// repository to its pre-operation state (git's own `--abort` semantics).
/// Bisect is not abortable this way; it resets separately, so it is refused.
pub fn git_abort_operation_at(cwd: &Path) -> Result<GitSnapshot, String> {
    let operation = git_operation(cwd).unwrap_or_default();
    let known = ["merge", "rebase", "cherry-pick", "revert"];
    if !known.contains(&operation.as_str()) {
        return Err("No merge, rebase, cherry-pick, or revert is in progress to abort.".into());
    }
    // `--abort` needs the operation's own spelling; rebase also accepts `merge`
    // (interactive) and `apply`, which git maps from the state dir it finds.
    let verb = if operation == "rebase" { "rebase" } else { &operation };
    run_git(cwd, &[verb, "--abort"])?;
    git_snapshot_for(cwd)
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

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct FolderGrant {
    path: String,
    grant_id: String,
    /// None when the grant reached the keyring. Some(reason) when it only
    /// exists in memory, so the renderer can say the access dies on restart
    /// instead of the folder silently going ungranted at next launch.
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<String>,
}

/// Grant-minting core shared by the picker and tests: dedupe by canonical
/// root, mint an id, and persist — a keyring failure becomes a warning, never
/// a failed grant.
fn mint_grant(state: &AppState, canon: PathBuf) -> Result<FolderGrant, String> {
    // One guard across the lookup and the insert. Two concurrent pickers for
    // the same folder used to each see "not present" and mint a distinct id,
    // and the second keyring write dropped the first, leaving an id that
    // silently dies at the next launch.
    let (id, failed) = {
        let mut grants = state.grants.lock().map_err(|err| err.to_string())?;
        if let Some(id) = grants.iter().find(|(_, root)| *root == &canon).map(|(id, _)| id.clone()) {
            return Ok(FolderGrant {
                path: canon.to_string_lossy().into_owned(),
                grant_id: id,
                warning: None,
            });
        }
        let id = mint_grant_id();
        let failed = {
            grants.insert(id.clone(), canon.clone());
            persist_grants(&grants)
        };
        (id, failed)
    };
    let warning = failed.map(|err| format!("{err} This folder works until you quit, then it has to be opened again."));
    Ok(FolderGrant {
        path: canon.to_string_lossy().into_owned(),
        grant_id: id,
        warning,
    })
}

/// The ONLY way to grant a folder the user names: a successful native folder
/// selection. (`git_worktree_create` derives grants for worktrees it creates.) Re-picking a granted root returns its existing id.
#[tauri::command]
async fn pick_folder(app: AppHandle, window: tauri::WebviewWindow) -> Result<Option<FolderGrant>, String> {
    // The dialog waits on the user and minting a grant writes the keyring —
    // keep both off the shared async workers.
    blocking(move || {
        let folder = app.dialog().file().set_parent(&window).set_title("Open a workspace").blocking_pick_folder();
        let Some(path) = folder.and_then(|path| path.into_path().ok()) else {
            return Ok(None);
        };
        let canon = path.canonicalize().map_err(|err| format!("That folder cannot be opened: {err}"))?;
        let state = app.state::<AppState>();
        Ok(Some(mint_grant(&state, canon)?))
    })
    .await
}

#[derive(Debug, Deserialize)]
struct GrantCheck {
    id: String,
    path: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct GrantVerdict {
    id: String,
    ok: bool,
    /// Canonical root, returned only for ids the caller already holds — lets
    /// the renderer heal a stale non-canonical path without a grant listing.
    path: Option<String>,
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

/// Fast-path read of `harness/index.json` + `deletions.json` so projects and
/// threads populate immediately on launch before Node starts. Returns `None`
/// whenever the index is missing alongside `.jsonl` logs or fails validation,
/// letting the bridge's `SessionStore` run its backup recovery & repair notice.
fn read_native_sessions(
    harness_dir: &Path,
    granted: &[(String, PathBuf)],
) -> Option<(Vec<NativeSessionRow>, Vec<(String, String)>)> {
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

/// Verify-only reconciliation: the renderer submits the (id, path) pairs it
/// holds and learns which are live. There is deliberately no grant listing —
/// enumerating every id+path would hand any renderer script all capabilities.
#[tauri::command]
async fn verify_grants(app: AppHandle, entries: Vec<GrantCheck>) -> Result<Vec<GrantVerdict>, String> {
    // Canonicalizing up to 256 roots is disk I/O; it must not sit on the
    // main thread (the window's event loop).
    blocking(move || {
        let state = app.state::<AppState>();
        // Snapshot under the lock, then canonicalize outside it: holding it
        // across up to 256 syscalls contends with grant minting and CLI
        // resolution, so a loop of verifications stalled both.
        let grants = state.grants.lock().map_err(|err| err.to_string())?.clone();
        Ok(entries
            .into_iter()
            .take(256)
            .map(|entry| {
                // Compare canonically: a stale-but-same-directory path still verifies,
                // and the returned canonical root lets the renderer heal its string.
                let canon = PathBuf::from(&entry.path).canonicalize().ok();
                let root = grants.get(&entry.id);
                let ok = match (root, canon) {
                    (Some(root), Some(canon)) => &canon == root,
                    _ => false,
                };
                GrantVerdict {
                    id: entry.id,
                    ok,
                    path: if ok {
                        root.map(|root| root.to_string_lossy().into_owned())
                    } else {
                        None
                    },
                }
            })
            .collect())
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

/// Take a grant out of the table together with the worktree grants derived
/// from it, and return every revoked id. A worktree with nothing uncommitted is
/// removed from disk; one that still holds changes is left in place for the
/// user to recover with git, since nothing here asked to discard them.
fn revoke_grant(state: &AppState, stores: &[PathBuf], grant_id: &str) -> Result<Vec<String>, String> {
    let mut grants = state.grants.lock().map_err(|err| err.to_string())?;
    let mut revoked = vec![grant_id.to_string()];
    if let Some(root) = grants.get(grant_id).cloned() {
        if !stores.iter().any(|store| root.starts_with(store)) {
            for store in stores {
                for (id, dir) in derived_grants(&grants, store, &root) {
                    let _ = worktrees::remove(Some(&root).filter(|root| root.exists()).map(PathBuf::as_path), &dir, false);
                    grants.remove(&id);
                    revoked.push(id);
                }
            }
        }
    }
    grants.remove(grant_id);
    let _ = persist_grants(&grants);
    Ok(revoked)
}

/// Revoke a grant and drop every session and approval bound to it.
#[tauri::command]
async fn remove_grant(app: AppHandle, grant_id: String) -> Result<(), String> {
    // The keyring rewrite is I/O; keep it off the main thread.
    blocking(move || {
        let state = app.state::<AppState>();
        if !valid_grant_id(&grant_id) {
            return Err("Unknown workspace grant.".into());
        }
        // A revocation waits for native writes already authorized by this
        // grant; queued restores must resolve their owner again afterwards.
        let _write = git_write_lock();
        native_log("info", "grant.revoked", &format!("workspace grant revoked: {}", grant_tag(&grant_id)));
        let legacy = legacy_worktree_store(&app);
        let stores: Vec<PathBuf> = worktree_store(&app).ok().into_iter().chain(legacy.clone()).collect();
        let browser_roots: Vec<(String, PathBuf)> = state.grants.lock().map_err(|err| err.to_string())?.iter().map(|(id, root)| (id.clone(), root.clone())).collect();
        let revoked = revoke_grant(&state, &stores, &grant_id)?;
        if let Some(legacy) = &legacy {
            legacy::prune_worktree_store(legacy);
        }
        let browser_sessions: HashMap<_, _> = revoked.iter().map(|id| (id, drop_grant_bindings(&state, id))).collect();
        // A shell left running in a folder the app no longer has access to would outlive the grant.
        if let Ok(mut terminals) = state.terminals.lock() {
            terminals.close_grants(&revoked);
        }
        // Native-originated close needs no revoked grant. Do not spawn a new
        // bridge just for cleanup, and never leave that workspace's page alive.
        let bridge_alive = state.bridge.lock().ok().is_some_and(|bridge| bridge.is_some());
        if bridge_alive {
            for (id, root) in browser_roots {
                if let Some(sessions) = browser_sessions.get(&id) {
                    let _ = send_bridge_request(&state, &app, &format!("browser-revoke-{}", uuid::Uuid::new_v4().simple()), "browserCloseWorkspace", json!({ "workspaceRoot": root, "sessionIds": sessions }));
                }
            }
        }
        Ok(())
    })
    .await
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

/// The bundled store: popular skills, plugins and MCP servers that install with
/// no network. Skills go under `~/.agents/skills`; servers merge into the
/// workspace's or the home folder's `.glitter/mcp.json`.
#[tauri::command]
async fn catalog_list(state: State<'_, AppState>, grant_id: String) -> Result<catalog::CatalogList, String> {
    let home = dirs::home_dir().ok_or("Could not find your home folder.")?;
    let workspace = if grant_id.is_empty() { None } else { Some(grant_root(&state, &grant_id)?) };
    blocking(move || Ok(catalog::list(&home, workspace.as_deref()))).await
}

/// Install one catalog entry. Content comes from the app bundle, never from the
/// renderer; a workspace is required only for workspace-scoped servers.
#[tauri::command]
async fn catalog_install(state: State<'_, AppState>, entry_id: String, grant_id: String) -> Result<catalog::InstallResult, String> {
    let home = dirs::home_dir().ok_or("Could not find your home folder.")?;
    let workspace = if grant_id.is_empty() { None } else { Some(grant_root(&state, &grant_id)?) };
    blocking(move || catalog::install(&home, workspace.as_deref(), &entry_id)).await
}

/// Remove the parts of a catalog entry that the store installed. Folders and
/// server entries the user made or changed are reported, never deleted.
#[tauri::command]
async fn catalog_remove(state: State<'_, AppState>, entry_id: String, grant_id: String) -> Result<catalog::RemoveResult, String> {
    let home = dirs::home_dir().ok_or("Could not find your home folder.")?;
    let workspace = if grant_id.is_empty() { None } else { Some(grant_root(&state, &grant_id)?) };
    blocking(move || catalog::remove(&home, workspace.as_deref(), &entry_id)).await
}

/// `git` for plugin downloads: https only, no prompts, no hooks, no symlinks
/// checked out, no submodules, and a timeout. The URL is always one
/// `plugins.rs` built from a validated owner and repository name.
fn plugin_git(dir: &Path, args: &[String]) -> Result<String, String> {
    let mut cmd = command("git");
    strip_ambient_git_env(&mut cmd);
    cmd.current_dir(dir).env("GIT_TERMINAL_PROMPT", "0").env("GCM_INTERACTIVE", "never");
    if std::env::var_os("GIT_SSH_COMMAND").is_none() {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    cmd.args([
        "-c", "protocol.allow=never",
        "-c", "protocol.https.allow=always",
        "-c", "core.symlinks=false",
        "-c", "core.hooksPath=/dev/null",
        "-c", "core.fsmonitor=false",
        "-c", "submodule.recurse=false",
        "-c", "init.defaultBranch=main",
    ]);
    cmd.args(args);
    let output = run_bounded(cmd, "git", NETWORK_TIMEOUT)?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        let detail = detail.lines().map(str::trim).filter(|line| !line.is_empty()).last().unwrap_or("no details").to_string();
        return Err(redact_log_detail(&detail));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The repository owner's GitHub avatar, for the thumbnail. Best effort.
fn plugin_avatar(owner: &str, dest: &Path) {
    github_avatar(owner, dest, 128);
}

/// A source listing's owner avatar: the tile is at most 40px, so a smaller
/// image keeps a few hundred of them light.
fn listing_avatar(owner: &str, dest: &Path) {
    github_avatar(owner, dest, 80);
}

fn github_avatar(owner: &str, dest: &Path, size: u32) {
    if owner.is_empty() || !owner.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-') {
        return;
    }
    let mut cmd = command("curl");
    cmd.args(["-fsSL", "--proto", "=https", "--proto-redir", "=https", "--max-time", "15", "--max-filesize", "524288", "-o"])
        .arg(dest)
        .arg(format!("https://github.com/{owner}.png?size={size}"));
    let fetched = run_bounded(cmd, "curl", Duration::from_secs(20)).map(|output| output.status.success()).unwrap_or(false);
    if !fetched {
        let _ = std::fs::remove_file(dest);
    }
}

fn home_folder() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "Could not find your home folder.".to_string())
}

/// Fetch a GitHub repository and read the plugin, marketplace or skills in it.
/// Nothing is installed; the preview's token names what was fetched.
#[tauri::command]
async fn github_inspect(source: String, plugin: Option<String>) -> Result<plugins::Preview, String> {
    let home = home_folder()?;
    blocking(move || {
        let preview = plugins::inspect(&home, &source, plugin.as_deref(), &plugin_git, &plugin_avatar)?;
        native_log("info", "plugins.inspect", &format!("{} {}", preview.kind, preview.origin.spec));
        Ok(preview)
    })
    .await
}

/// Install the plugin a preview showed, optionally limited to the chosen parts.
#[tauri::command]
async fn github_install(token: String, selected: Option<Vec<String>>) -> Result<plugins::InstallOutcome, String> {
    if selected.as_ref().is_some_and(|names| names.len() > 1000 || names.iter().any(|name| name.len() > 64)) {
        return Err("That selection is too large.".into());
    }
    let home = home_folder()?;
    blocking(move || {
        let outcome = plugins::install(&home, &token, selected)?;
        native_log("info", "plugins.install", &format!("{}: {} skills, {} commands, {} servers", outcome.id, outcome.skills.len(), outcome.commands.len(), outcome.servers.len()));
        Ok(outcome)
    })
    .await
}

#[tauri::command]
async fn github_discard(token: String) -> Result<(), String> {
    let home = home_folder()?;
    blocking(move || {
        plugins::discard(&home, &token);
        Ok(())
    })
    .await
}

/// Installed GitHub plugins and added marketplaces.
#[tauri::command]
async fn library_list() -> Result<plugins::Library, String> {
    let home = home_folder()?;
    blocking(move || Ok(plugins::library(&home))).await
}

#[tauri::command]
async fn library_set_enabled(id: String, enabled: bool) -> Result<plugins::InstallOutcome, String> {
    let home = home_folder()?;
    blocking(move || plugins::set_enabled(&home, &id, enabled)).await
}

#[tauri::command]
async fn library_remove(id: String) -> Result<Vec<String>, String> {
    let home = home_folder()?;
    blocking(move || {
        let problems = plugins::remove(&home, &id)?;
        native_log("info", "plugins.remove", &id);
        Ok(problems)
    })
    .await
}

#[tauri::command]
async fn library_check_updates() -> Result<Vec<plugins::UpdateInfo>, String> {
    let home = home_folder()?;
    blocking(move || Ok(plugins::check_updates(&home, &plugin_git))).await
}

#[tauri::command]
async fn marketplace_add(token: String) -> Result<plugins::MarketplaceView, String> {
    let home = home_folder()?;
    blocking(move || plugins::add_marketplace(&home, &token)).await
}

#[tauri::command]
async fn marketplace_refresh(id: String) -> Result<plugins::MarketplaceView, String> {
    let home = home_folder()?;
    blocking(move || plugins::refresh_marketplace(&home, &id, &plugin_git, &plugin_avatar)).await
}

/// Fetch the avatars of the repositories the added sources' listings point
/// at, for their Discover thumbnails. Returns how many were fetched.
#[tauri::command]
async fn marketplace_avatars() -> Result<usize, String> {
    let home = home_folder()?;
    blocking(move || Ok(plugins::fetch_listing_avatars(&home, &listing_avatar))).await
}

#[tauri::command]
async fn marketplace_remove(id: String) -> Result<(), String> {
    let home = home_folder()?;
    blocking(move || plugins::remove_marketplace(&home, &id)).await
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

/// Keep PEM body lines out of OS logs as well as the labelled header.
fn redact_stderr_line(line: &str, private_key: &mut bool) -> Option<String> {
    let upper = line.to_ascii_uppercase();
    let begins = upper.contains("-----BEGIN") && upper.contains("PRIVATE KEY-----");
    let ends = upper.contains("-----END") && upper.contains("PRIVATE KEY-----");
    if begins {
        *private_key = true;
    }
    if *private_key {
        if ends {
            *private_key = false;
        }
        return begins.then(|| "[redacted sensitive fields]".into());
    }
    if line.ends_with(" [truncated]") {
        return Some("[diagnostic omitted: size limit]".into());
    }
    Some(redact_log_detail(line))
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

fn redact_log_detail(detail: &str) -> String {
    let lowered = detail.to_ascii_lowercase();
    if ["meta_api_key", "api_key", "apikey", "authorization", "password", "token", "bearer ", "basic ", "private key", "private_key", "privatekey", "secret", "cookie", "passwd", "sk-", "ghp_", "github_pat_", "?code=", "&code=", "?sig=", "&sig=", "signature="].iter().any(|marker| lowered.contains(marker))
        || lowered.split_once("://").map(|(_, rest)| rest.split('/').next().unwrap_or("").contains('@')).unwrap_or(false)
        || unlabelled_secret(detail)
    {
        "[redacted sensitive fields]".into()
    } else {
        detail.chars().take(8_000).collect()
    }
}

/// Token characters for unlabelled credential scans (`-`/`_` are valid inside
/// JWT, Slack, GitLab and age formats; `.` joins dotted compounds).
fn credential_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.'
}

/// `body` chars followed by a non-credential boundary: mirrors the trailing
/// `\b` in the JS-side formats so a longer run is not clipped into a match.
fn counted_token(run: &str, prefix: &str, body: &dyn Fn(u8) -> bool, min: usize, max: usize) -> bool {
    let Some(rest) = run.strip_prefix(prefix) else {
        return false;
    };
    let count = rest.bytes().take_while(|b| body(*b)).count();
    if count < min || count > max {
        return false;
    }
    match rest.as_bytes().get(count) {
        None => true,
        Some(&b) => !credential_char(b),
    }
}

/// Dotted compounds tried at every `.` boundary in a run — a leading `\b`
/// lets `SG.`/`eyJ` match mid-run the same way the JS-side patterns do.
fn dotted_secret(parts: &[&str]) -> bool {
    let is_part = |part: &str, min: usize| part.len() >= min && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let exact = |part: &str, n: usize| part.len() == n && is_part(part, n);
    for i in 0..parts.len() {
        // JWT: `eyJ` opens base64 `{"`; three parts, no fixed tail lengths.
        if parts[i].starts_with("eyJ") && is_part(parts[i], 11) && parts.get(i + 1).is_some_and(|p| is_part(p, 8)) && parts.get(i + 2).is_some_and(|p| is_part(p, 8)) {
            return true;
        }
        // SendGrid: `SG.` + 22 + `.` + 43.
        if parts[i] == "SG" && parts.get(i + 1).is_some_and(|p| exact(p, 22)) && parts.get(i + 2).is_some_and(|p| exact(p, 43)) {
            return true;
        }
        // Doppler: `dp.pt.` + 20.
        if parts[i] == "dp" && parts.get(i + 1) == Some(&"pt") && parts.get(i + 2).is_some_and(|p| is_part(p, 20)) {
            return true;
        }
    }
    false
}

/// Credential formats that need no label: fixed prefixes or shapes make a bare
/// occurrence safe to suppress. Pure-hex hashes, UUIDs and fingerprints fall
/// through on purpose — common diagnostic content, not credentials.
fn unlabelled_secret(detail: &str) -> bool {
    let bytes = detail.as_bytes();
    let base64url = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'-';
    let alnum = |b: u8| b.is_ascii_alphanumeric();
    let upper = |b: u8| b.is_ascii_uppercase() || b.is_ascii_digit();
    let hexd = |b: u8| b.is_ascii_hexdigit();
    let slack = |b: u8| b.is_ascii_alphanumeric() || b == b'-';

    let mut start = 0;
    while start < bytes.len() {
        while start < bytes.len() && !credential_char(bytes[start]) {
            start += 1;
        }
        let mut end = start;
        while end < bytes.len() && credential_char(bytes[end]) {
            end += 1;
        }
        if end > start {
            let run = &detail[start..end];
            let parts: Vec<&str> = run.split('.').collect();
            // Dotted compounds first: a JWT's `eyJ` segment would otherwise be
            // examined alone once the run splits on `.`.
            if parts.len() > 1 && dotted_secret(&parts) {
                return true;
            }
            for &piece in &parts {
                if counted_token(piece, "AKIA", &upper, 16, 16)
                    || counted_token(piece, "ASIA", &upper, 16, 16)
                    || counted_token(piece, "ABIA", &upper, 16, 16)
                    || counted_token(piece, "ACCA", &upper, 16, 16)
                    || counted_token(piece, "npm_", &alnum, 36, 36)
                    || counted_token(piece, "AIza", &base64url, 35, 35)
                    || counted_token(piece, "sk_live_", &alnum, 16, usize::MAX)
                    || counted_token(piece, "rk_live_", &alnum, 16, usize::MAX)
                    || counted_token(piece, "pk_live_", &alnum, 16, usize::MAX)
                    || counted_token(piece, "shpat_", &hexd, 32, 32)
                    || counted_token(piece, "shpca_", &hexd, 32, 32)
                    || counted_token(piece, "shppa_", &hexd, 32, 32)
                    || counted_token(piece, "lin_api_", &alnum, 20, usize::MAX)
                    || counted_token(piece, "glpat-", &base64url, 20, usize::MAX)
                    || counted_token(piece, "pypi-", &base64url, 16, usize::MAX)
                    || counted_token(piece, "AGE-SECRET-KEY-1", &alnum, 20, usize::MAX)
                {
                    return true;
                }
                // Slack: `xox` + one of b/a/p/r/s + `-` + 10+.
                if piece.starts_with("xox") && piece.len() > 14 && matches!(piece.as_bytes().get(3), Some(b'b' | b'a' | b'p' | b'r' | b's')) && piece.as_bytes().get(4) == Some(&b'-') && counted_token(piece, &piece[..5], &slack, 10, usize::MAX) {
                    return true;
                }
                // High-entropy runs the formats above miss: 45+ token chars
                // mixing upper, lower and digit classes. Single-case hex and
                // short ids stay visible.
                if piece.len() >= 45 {
                    let (mut lo, mut up, mut di) = (false, false, false);
                    for &b in piece.as_bytes() {
                        if b.is_ascii_lowercase() {
                            lo = true;
                        } else if b.is_ascii_uppercase() {
                            up = true;
                        } else if b.is_ascii_digit() {
                            di = true;
                        }
                    }
                    if lo && up && di && piece.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
                        return true;
                    }
                }
            }
        }
        start = end.max(start + 1);
    }
    false
}

/// Cap on the persisted settings document. It reuses the IPC body budget so
/// the two guards can never disagree: `ipc_body_oversized` refuses an
/// oversized `persist_store_atomic` body before this command runs, so this
/// check is the backstop that keeps the writer's contract honest — and the
/// one place the cap is stated if the IPC budget ever moves.
const STORE_DOCUMENT_LIMIT: usize = IPC_BODY_LIMIT;

/// The store document path, resolved exactly as `tauri-plugin-store` resolves it
/// (its `store.rs` uses `BaseDirectory::AppData`), so the atomic writer below
/// and the plugin's reader always agree on one file.
fn store_document_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().resolve("glitter.json", BaseDirectory::AppData).map_err(|err| format!("Could not resolve the settings path: {err}"))
}

fn write_fsync(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = std::fs::File::create(path).map_err(|err| format!("Could not write {}: {err}", path.display()))?;
    file.write_all(bytes).map_err(|err| format!("Could not write {}: {err}", path.display()))?;
    file.sync_all().map_err(|err| format!("Could not flush {}: {err}", path.display()))?;
    Ok(())
}

fn store_document_is_valid(path: &Path) -> bool {
    std::fs::read(path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).map(|value| value.is_object()).unwrap_or(false)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StoreRepair {
    /// `ok` | `restored` | `quarantined` | `empty`.
    status: String,
    restored_from: Option<String>,
    quarantined_to: Option<String>,
}

/// Make the store document safe to read before hydration. A file that will not
/// parse is preserved as `glitter.json.corrupt` rather than overwritten —
/// the next save must never silently replace a damaged file with defaults —
/// and the newest complete fallback is restored in its place.
fn repair_store_files(target: &Path) -> Result<StoreRepair, String> {
    let dir = target.parent().ok_or_else(|| "Invalid settings path.".to_string())?;
    let mut repaired = StoreRepair {
        status: "ok".into(),
        restored_from: None,
        quarantined_to: None,
    };
    if store_document_is_valid(target) {
        return Ok(repaired);
    }
    if target.exists() {
        let quarantine = dir.join("glitter.json.corrupt");
        let _ = std::fs::remove_file(&quarantine);
        if std::fs::rename(target, &quarantine).is_ok() {
            repaired.quarantined_to = Some("glitter.json.corrupt".to_string());
        }
    }
    // A `.tmp` is newer than `.bak` (it is the write that was interrupted), so
    // it wins when both are complete. `write_store_document` gives every call
    // its own temp name, so several interrupted writes can be left behind;
    // try the most recently written complete one first. The plain `.tmp` name
    // is still matched for files written before the suffix existed.
    let mut temps: Vec<(PathBuf, String)> = std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .filter_map(|entry| {
                    let name = entry.file_name().to_str()?.to_string();
                    (name == "glitter.json.tmp" || name.starts_with("glitter.json.tmp.")).then(|| (entry.path(), name))
                })
                .collect()
        })
        .unwrap_or_default();
    temps.sort_by_key(|(path, _)| std::fs::metadata(path).and_then(|meta| meta.modified()).ok());
    let mut fallbacks: Vec<(PathBuf, String)> = temps.into_iter().rev().collect();
    fallbacks.push((dir.join("glitter.json.bak"), "glitter.json.bak".to_string()));
    for (candidate, label) in fallbacks {
        if !store_document_is_valid(&candidate) {
            continue;
        }
        let Ok(bytes) = std::fs::read(&candidate) else {
            continue;
        };
        if write_fsync(target, &bytes).is_ok() {
            repaired.status = "restored".into();
            repaired.restored_from = Some(label);
            return Ok(repaired);
        }
    }
    repaired.status = if repaired.quarantined_to.is_some() {
        "quarantined".into()
    } else {
        "empty".into()
    };
    Ok(repaired)
}

/// One write-rotate-rename is a critical section: session-memory saves are not
/// queued behind each other, so two `persist_store_atomic` calls can run at the
/// same time. Sharing one temp path let a later call truncate the earlier
/// writer's file mid-write, and interleaved rotations could rename an older
/// document over a newer one.
static STORE_WRITE_LOCK: Mutex<()> = Mutex::new(());
static STORE_TEMP_SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// The native side enforces this preference even when the renderer asks to
/// open a PTY directly. Older settings used `disableShell` for this pane.
fn terminal_is_disabled(path: &Path) -> Result<bool, String> {
    let _read = STORE_WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        _ => return Err("Could not read the Terminal preference.".into()),
    };
    let mut bytes = Vec::new();
    file.take(STORE_DOCUMENT_LIMIT as u64 + 1).read_to_end(&mut bytes).map_err(|_| "Could not read the Terminal preference.".to_string())?;
    if bytes.len() > STORE_DOCUMENT_LIMIT { return Err("Could not read the Terminal preference.".into()); }
    let document: Value = serde_json::from_slice(&bytes).map_err(|_| "Could not read the Terminal preference.".to_string())?;
    if !document.is_object() { return Err("Could not read the Terminal preference.".into()); }
    let settings = document.get("settings");
    Ok(settings.and_then(|row| row.get("disableTerminal")).and_then(Value::as_bool)
        .or_else(|| settings.and_then(|row| row.get("disableShell")).and_then(Value::as_bool))
        .unwrap_or(false))
}

/// Does the temp name belong to an interrupted atomic store write? The plain
/// `.tmp` covers files written before the per-call suffix existed.
fn is_store_temp_name(name: &str) -> bool {
    name == "glitter.json.tmp" || name.starts_with("glitter.json.tmp.")
}

fn write_store_document(dir: &Path, json: &str) -> Result<(), String> {
    // The guarded value is `()`, so a poisoned lock holds no broken state.
    let _write = STORE_WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    std::fs::create_dir_all(dir).map_err(|err| format!("Could not create the settings directory: {err}"))?;
    let target = dir.join("glitter.json");
    let backup = dir.join("glitter.json.bak");
    // Unique per call even under the lock: a leftover temp from a killed write
    // can never be mistaken for this one, and repair can tell them apart.
    let tmp = dir.join(format!("glitter.json.tmp.{}.{}", std::process::id(), STORE_TEMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    write_fsync(&tmp, json.as_bytes())?;
    // Rotate the previous copy aside before replacing, so a crash between the
    // two renames still leaves one complete document for `repair_store_files`.
    if target.exists() {
        let _ = std::fs::remove_file(&backup);
        let _ = std::fs::rename(&target, &backup);
    }
    std::fs::rename(&tmp, &target).map_err(|err| format!("Could not save settings: {err}"))?;
    // Leftover temps come only from writes killed mid-flight; sweep them so a
    // crash per save cannot pile up files beside the live document. Only temps
    // old enough that no live writer could still own them go, though — the
    // write lock is process-local, and a second instance's fresh temp is not
    // this one's to delete.
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            if !entry.file_name().to_str().is_some_and(is_store_temp_name) {
                continue;
            }
            let stale = entry
                .metadata()
                .ok()
                .and_then(|meta| meta.modified().ok())
                .and_then(|stamp| stamp.elapsed().ok())
                .is_some_and(|age| age > std::time::Duration::from_secs(60));
            if stale {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(())
}

/// Persist the settings document atomically: temp file, fsync, rename, keeping
/// the previous good copy as `glitter.json.bak`. `tauri-plugin-store`'s own
/// `save()` is a bare `fs::write`, which a crash can leave truncated.
#[tauri::command]
async fn persist_store_atomic(app: AppHandle, json: String) -> Result<(), String> {
    if json.len() > STORE_DOCUMENT_LIMIT {
        return Err("Settings are too large to save.".into());
    }
    // Parse plus an fsync'd write is disk work; keep it off the main thread.
    blocking(move || {
        let parsed: Value = serde_json::from_str(&json).map_err(|_| "Refusing to save an unparseable settings document.".to_string())?;
        if !parsed.is_object() {
            return Err("Settings document must be a JSON object.".into());
        }
        let target = store_document_path(&app)?;
        let dir = target.parent().ok_or_else(|| "Invalid settings path.".to_string())?;
        write_store_document(dir, &json)
    })
    .await
}

#[tauri::command]
async fn repair_store_document(app: AppHandle) -> Result<StoreRepair, String> {
    blocking(move || repair_store_files(&store_document_path(&app)?)).await
}

fn app_log_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_log_dir().map_err(|err| err.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|err| format!("Could not create log directory: {err}"))?;
    Ok(dir.join("glitter.log"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticsSnapshot {
    os: &'static str,
    arch: &'static str,
    log_tail: Vec<String>,
}

fn log_tail(path: &Path, max_lines: usize, window: u64) -> Result<Vec<String>, String> {
    let mut file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Could not open app log: {error}")),
    };
    let offset = file.metadata().map_err(|error| format!("Could not read app log metadata: {error}"))?.len().saturating_sub(window);
    file.seek(SeekFrom::Start(offset)).map_err(|error| format!("Could not seek in app log: {error}"))?;
    let mut bytes = Vec::new();
    file.take(window).read_to_end(&mut bytes).map_err(|error| format!("Could not read app log: {error}"))?;
    let text = String::from_utf8_lossy(&bytes);
    let mut lines = text.split('\n').collect::<Vec<_>>();
    if offset > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    if lines.last().is_some_and(|line| line.is_empty()) {
        let _ = lines.pop();
    }
    let first = lines.len().saturating_sub(max_lines);
    Ok(lines[first..].iter().map(|line| redact_log_detail(line)).collect())
}

fn append_log_line(path: &Path, level: &str, event: &str, detail: &str) -> Result<(), String> {
    let level = match level {
        "debug" | "info" | "warn" | "error" => level,
        _ => "info",
    };
    let event: String = redact_log_detail(event).chars().filter(|ch| !ch.is_control()).take(160).collect();
    // Control characters become spaces so a renderer-supplied detail cannot
    // forge extra TSV columns in the log (8 KiB cap).
    let detail: String = redact_log_detail(detail)
        .chars()
        .map(|ch| {
            if ch.is_control() {
                ' '
            } else {
                ch
            }
        })
        .take(8192)
        .collect();
    let timestamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|value| value.as_millis()).unwrap_or_default();
    let full_line = format!("{timestamp}\t{level}\t{event}\t{detail}\n");
    // No logging or app callbacks run under this lock; filesystem operations
    // return errors, so the panic hook cannot re-enter it during a write.
    let _guard = log_write_guard();
    rotate_if_large(path, APP_LOG_LIMIT)?;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).map_err(|err| format!("Could not open app log: {err}"))?;
    file.write_all(full_line.as_bytes()).map_err(|err| format!("Could not write app log: {err}"))
}

fn native_log(level: &str, event: &str, detail: &str) {
    let level = match level {
        "debug" | "info" | "warn" | "error" => level,
        _ => "info",
    };
    let event: String = redact_log_detail(event).chars().filter(|ch| !ch.is_control()).take(160).collect();
    let detail: String = redact_log_detail(detail)
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .take(8192)
        .collect();
    eprintln!("[glitter] {level} {event}: {detail}");
    if let Some(path) = APP_LOG_PATH.get() {
        let _ = append_log_line(path, level, &event, &detail);
    }
}

#[tauri::command]
fn append_app_log(app: AppHandle, level: String, event: String, detail: String) -> Result<(), String> {
    let path = app_log_path(&app)?;
    append_log_line(&path, &level, &event, &detail)
}

#[tauri::command]
fn open_log_folder(app: AppHandle) -> Result<String, String> {
    let path = app_log_path(&app)?;
    if !path.exists() {
        std::fs::write(&path, "").map_err(|err| format!("Could not create app log: {err}"))?;
    }
    let folder = path.parent().ok_or("Log directory is unavailable")?;
    app.opener().open_path(folder.to_string_lossy(), None::<&str>).map_err(|err| err.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

fn harness_session_log_file(base: &Path, session_id: &str) -> Result<PathBuf, String> {
    if !valid_session_id(session_id) || !session_id.starts_with("h-") {
        return Err("That Harness session identifier is not valid.".into());
    }
    Ok(base.join("harness").join("sessions").join(format!("{session_id}.jsonl")))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SupportPaths {
    app_log_path: String,
    session_log_path: Option<String>,
}

/// App-owned paths only: the app log and a Harness session's own log file.
#[tauri::command]
fn support_paths(app: AppHandle, session_id: Option<String>) -> Result<SupportPaths, String> {
    let session_log_path = match session_id {
        Some(session_id) => {
            let base = app.path().app_data_dir().map_err(|err| format!("Could not resolve the session log path: {err}"))?;
            let path = harness_session_log_file(&base, &session_id)?;
            path.is_file().then(|| path.to_string_lossy().into_owned())
        }
        None => None,
    };
    Ok(SupportPaths { app_log_path: app_log_path(&app)?.to_string_lossy().into_owned(), session_log_path })
}

/// The config destination is app-owned, never a renderer-supplied path or editor.
#[tauri::command]
fn open_config_file(app: AppHandle) -> Result<(), String> {
    let path = store_document_path(&app)?;
    if !path.is_file() {
        return Err("The settings file is not available yet. Change a setting, then try again.".into());
    }
    app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|err| format!("Could not open the settings file: {err}"))
}

#[tauri::command]
async fn diagnostics_snapshot(app: AppHandle) -> Result<DiagnosticsSnapshot, String> {
    blocking(move || {
        let path = app_log_path(&app)?;
        Ok(DiagnosticsSnapshot {
            os: std::env::consts::OS,
            arch: std::env::consts::ARCH,
            log_tail: log_tail(&path, 200, 64 * 1024)?,
        })
    })
    .await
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

fn shutdown_bridge(state: &AppState) {
    if let Ok(mut terminals) = state.terminals.lock() {
        terminals.close_all();
    }
    if let Ok(mut guard) = state.bridge.lock() {
        if let Some(bridge) = guard.take() {
            // EOF first: the agent process treats stdin end as shutdown, which
            // reaps its shell and MCP process groups before Node exits.
            process::shutdown_tree(bridge.child, bridge.stdin, Duration::from_secs(2));
        }
    }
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
                bridge_request,
                list_sessions_native,
                verify_grants,
                remove_grant,
                git_snapshot,
                git_graph,
                git_review,
                turn_snapshots,
                turn_snapshot_restore,
                turn_snapshot_rewind_step,
                turn_snapshots_forget,
                git_init,
                git_worktree_create,
                git_worktree_remove,
                git_worktree_handoff,
                git_worktree_cherry_pick,
                git_branches,
                git_switch,
                git_push,
                git_pull,
                git_pull_request,
                list_workspace_files,
                read_workspace_file,
                git_discard_files,
                git_discard_all,
                git_discard_hunk,
                git_stage,
                git_commit,
                git_abort_operation,
                git_resolve_conflict,
                pick_folder,
                save_output_text,
                trust_preview,
                mcp_consent::review_mcp,
                mcp_consent::consent_mcp,
                mcp_consent::workspace_trust,
                mcp_consent::workspace_trust_set,
                catalog_list,
                catalog_install,
                catalog_remove,
                github_inspect,
                github_install,
                github_discard,
                library_list,
                library_set_enabled,
                library_remove,
                library_check_updates,
                marketplace_add,
                marketplace_refresh,
                marketplace_avatars,
                marketplace_remove,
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
                persist_store_atomic,
                credentials::preserve_legacy_muse_key,
                repair_store_document,
                append_app_log,
                open_log_folder,
                support_paths,
                open_config_file,
                diagnostics_snapshot,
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
mod tests {
    use super::*;

    #[test]
    fn editor_allowlist_is_closed_and_at_line_is_editor_specific() {
        // The renderer names an id from the closed list, never a program.
        assert_eq!(editor_program(None).unwrap(), None);
        assert_eq!(editor_program(Some("default")).unwrap(), None);
        assert_eq!(editor_program(Some("vscode")).unwrap(), Some("Visual Studio Code"));
        assert_eq!(editor_program(Some("cursor")).unwrap(), Some("Cursor"));
        assert_eq!(editor_program(Some("zed")).unwrap(), Some("Zed"));
        assert_eq!(editor_program(Some("idea")).unwrap(), Some("IntelliJ IDEA"));
        assert!(editor_program(Some("/bin/sh")).is_err());
        assert!(editor_program(Some("xcode")).is_err(), "Xcode is not offered: it cannot open at a line through this path");
        // At-line argv targets: path:line for VS Code/Cursor/Zed; IntelliJ via --line.
        assert!(editor_supports_line(Some("Visual Studio Code")));
        assert!(editor_supports_line(Some("Cursor")));
        assert!(editor_supports_line(Some("Zed")));
        assert!(!editor_supports_line(Some("IntelliJ IDEA")));
        assert!(!editor_supports_line(None));
    }

    #[test]
    fn managed_browser_cache_prefers_newer_revisions_and_full_chromium() {
        let cache = std::env::temp_dir().join(format!("glitter-browser-cache-{}", uuid::Uuid::new_v4().simple()));
        for name in ["chromium-999", "unrelated-2000", "chromium-1001", "chromium_headless_shell-1001"] {
            std::fs::create_dir_all(cache.join(name)).unwrap();
        }
        let candidates = cached_browser_bins(&cache, "full", "shell");
        assert_eq!(candidates, vec![cache.join("chromium-1001/full"), cache.join("chromium_headless_shell-1001/shell"), cache.join("chromium-999/full")]);
        std::fs::remove_dir_all(cache).unwrap();
    }

    #[test]
    fn snapshot_scan_releases_git_lock_and_detects_overlapping_mutations() {
        let root = std::env::temp_dir().join(format!("snapshot-window-{}", uuid::Uuid::new_v4()));
        let other = std::env::temp_dir().join(format!("snapshot-other-{}", uuid::Uuid::new_v4()));
        let clean = snapshot_window(&root, || {
            let (tx, rx) = std::sync::mpsc::channel();
            let nested = root.join("nested");
            std::thread::spawn(move || {
                let _write = git_write_lock();
                record_workspace_mutation(&nested);
                tx.send(()).unwrap();
            });
            rx.recv_timeout(Duration::from_secs(3)).expect("scan held the Git write lock");
        }, |(), clean| clean);
        assert!(!clean, "an overlapping mutation must invalidate the scan");
        let clean = snapshot_window(&root, || {
            let _write = git_write_lock();
            record_workspace_mutation(&other);
        }, |(), clean| clean);
        assert!(clean, "an unrelated workspace must not invalidate the scan");
    }

    #[test]
    fn snapshot_mutation_journal_fails_closed_when_history_is_evicted() {
        let mut journal = WorkspaceMutations::default();
        for index in 0..4097 { journal.record(&PathBuf::from(format!("/other/{index}"))); }
        assert!(journal.changed_since(Path::new("/workspace"), 0));
        assert!(!journal.changed_since(Path::new("/workspace"), journal.sequence));
    }

    #[test]
    fn a_native_mutation_during_completion_cannot_publish_a_restorable_snapshot() {
        let scratch = std::env::temp_dir().join(format!("snapshot-race-{}", uuid::Uuid::new_v4()));
        let root = scratch.join("workspace");
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        std::fs::write(root.join("a"), b"before").unwrap();
        let store = Mutex::new(snapshots::Snapshots::default());
        {
            let mut snapshots = store.lock().unwrap();
            snapshots.open(scratch.join("store")).unwrap();
            snapshots.prepare("req", "grant", &root, "s", Some("key"), None);
            snapshots.event("turnStarted", &json!({"sessionId":"s", "turnId":"t"}), Some(("grant", &root)));
            snapshots.prepare_mutation("grant", &root, "s", "t");
        }
        std::fs::write(root.join("a"), b"agent").unwrap();
        let info = snapshot_window(&root, || {
            let info = store.lock().unwrap().event_deferred("turnCompleted", &json!({"sessionId":"s", "turnId":"t"}), Some(("grant", &root))).pop().unwrap();
            let _write = git_write_lock();
            record_workspace_mutation(&root);
            std::fs::write(root.join("a"), b"native change").unwrap();
            info
        }, |info, clean| store.lock().unwrap().finish_validation(&info, clean));
        assert_eq!(info.state, "unavailable");
        assert!(store.lock().unwrap().restore("grant", &root, "s", &info.snapshot_id, false).is_err());
        assert_eq!(std::fs::read(root.join("a")).unwrap(), b"native change");
        let _ = std::fs::remove_dir_all(scratch);
    }

    struct LogTestDir(PathBuf);

    impl LogTestDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!("muse-log-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).expect("log test dir");
            Self(path)
        }

        fn file(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }

    impl Drop for LogTestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A fresh scratch dir with a store document in it.
    fn store_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("muse-store-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    #[test]
    fn store_document_is_valid_rejects_a_truncated_document() {
        let dir = store_dir("valid");
        let target = dir.join("glitter.json");
        std::fs::write(&target, "{\"settings\":{},\"sessionMemory\":{}}").expect("write");
        assert!(store_document_is_valid(&target));
        // What a crash part-way through a truncate-and-write leaves behind.
        std::fs::write(&target, "{\"settings\":{").expect("write");
        assert!(!store_document_is_valid(&target), "truncated JSON must not be accepted");
        assert!(!store_document_is_valid(&dir.join("glitter.json.missing")));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn terminal_preference_keeps_the_legacy_disable_shell_choice() {
        let dir = store_dir("terminal-preference");
        let target = dir.join("glitter.json");
        assert!(!terminal_is_disabled(&target).expect("missing settings"));
        std::fs::write(&target, r#"{"settings":{"disableShell":true}}"#).expect("write");
        assert!(terminal_is_disabled(&target).expect("legacy preference"));
        std::fs::write(&target, r#"{"settings":{"disableShell":true,"disableTerminal":false}}"#).expect("write");
        assert!(!terminal_is_disabled(&target).expect("new preference"));
        std::fs::write(&target, "{").expect("write");
        assert!(terminal_is_disabled(&target).is_err(), "damaged settings never enable a terminal");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_truncated_store_is_quarantined_and_restored_from_the_backup() {
        let dir = store_dir("restore");
        let target = dir.join("glitter.json");
        // The atomic writer rotated the last good copy aside before replacing it.
        std::fs::write(dir.join("glitter.json.bak"), "{\"sessionMemory\":{\"version\":1}}").expect("write");
        std::fs::write(&target, "{\"settings\":{").expect("write");

        let repaired = repair_store_files(&target).expect("repair");

        assert_eq!(repaired.status, "restored");
        assert_eq!(repaired.restored_from.as_deref(), Some("glitter.json.bak"));
        assert_eq!(repaired.quarantined_to.as_deref(), Some("glitter.json.corrupt"));
        assert!(store_document_is_valid(&target), "the good copy must be back in place");
        // The damaged original is preserved for forensics rather than overwritten.
        assert!(dir.join("glitter.json.corrupt").exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn an_interrupted_write_prefers_the_newer_tmp_over_the_backup() {
        let dir = store_dir("tmp-wins");
        let target = dir.join("glitter.json");
        // Crash between the two renames: the old copy is already at `.bak` and
        // the interrupted write is a complete `.tmp`.
        std::fs::write(dir.join("glitter.json.bak"), "{\"sessionMemory\":{\"generation\":1}}").expect("write");
        std::fs::write(dir.join("glitter.json.tmp"), "{\"sessionMemory\":{\"generation\":2}}").expect("write");

        let repaired = repair_store_files(&target).expect("repair");

        assert_eq!(repaired.status, "restored");
        assert_eq!(repaired.restored_from.as_deref(), Some("glitter.json.tmp"));
        assert_eq!(std::fs::read_to_string(&target).expect("read"), "{\"sessionMemory\":{\"generation\":2}}", "the interrupted write is newer than the backup and must win");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn an_interrupted_write_with_a_per_call_tmp_name_still_beats_the_backup() {
        let dir = store_dir("tmp-suffix");
        let target = dir.join("glitter.json");
        // Every save now writes its own `glitter.json.tmp.<pid>.<n>`;
        // repair must recognize a suffixed interrupted write the same way.
        std::fs::write(dir.join("glitter.json.bak"), "{\"sessionMemory\":{\"generation\":1}}").expect("write");
        std::fs::write(dir.join("glitter.json.tmp.123.7"), "{\"sessionMemory\":{\"generation\":2}}").expect("write");

        let repaired = repair_store_files(&target).expect("repair");

        assert_eq!(repaired.status, "restored");
        assert_eq!(repaired.restored_from.as_deref(), Some("glitter.json.tmp.123.7"));
        assert_eq!(std::fs::read_to_string(&target).expect("read"), "{\"sessionMemory\":{\"generation\":2}}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn overlapping_store_writes_stay_whole_and_leave_no_temp_files() {
        let dir = store_dir("concurrent");
        let target = dir.join("glitter.json");
        std::fs::write(&target, "{\"settings\":{}}").expect("seed");
        // Session-memory saves are not serialized renderer-side, so two calls
        // can genuinely overlap. Each document is self-describing: a pad whose
        // length equals the writer index would betray any interleaved write.
        let mut handles = Vec::new();
        for n in 0..8usize {
            let dir = dir.clone();
            handles.push(std::thread::spawn(move || {
                for round in 0..4 {
                    write_store_document(&dir, &format!("{{\"writer\":{n},\"round\":{round},\"pad\":\"{}\"}}", "x".repeat(n))).expect("save");
                }
            }));
        }
        for handle in handles {
            handle.join().expect("writer");
        }
        let saved: Value = serde_json::from_slice(&std::fs::read(&target).expect("read")).expect("final document must parse");
        assert_eq!(
            saved["pad"].as_str().unwrap_or_default().len(),
            saved["writer"].as_u64().unwrap_or(u64::MAX) as usize,
            "a document whose pad does not match its writer means two saves interleaved"
        );
        assert!(
            std::fs::read_dir(&dir)
                .expect("dir")
                .flatten()
                .all(|entry| !entry.file_name().to_str().is_some_and(is_store_temp_name)),
            "a completed save must sweep every interrupted temp"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn an_unreadable_store_with_no_fallback_is_quarantined_not_silently_reset() {
        let dir = store_dir("quarantine");
        let target = dir.join("glitter.json");
        std::fs::write(&target, "not json at all").expect("write");

        let repaired = repair_store_files(&target).expect("repair");

        assert_eq!(repaired.status, "quarantined");
        assert_eq!(repaired.restored_from, None, "nothing recoverable, so nothing restored");
        assert!(!target.exists(), "the unreadable file must not be left to poison the next load");
        assert_eq!(std::fs::read_to_string(dir.join("glitter.json.corrupt")).expect("read"), "not json at all", "the damaged file must survive byte-for-byte");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_missing_store_is_a_clean_first_run() {
        let dir = store_dir("first-run");
        let repaired = repair_store_files(&dir.join("glitter.json")).expect("repair");
        assert_eq!(repaired.status, "empty");
        assert_eq!(repaired.restored_from, None);
        assert_eq!(repaired.quarantined_to, None);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn extra_bin_dirs_include_user_local_bin() {
        let home = dirs::home_dir().expect("home directory");
        let dirs = extra_bin_dirs_for(Some(&home), &|_| None);
        assert!(dirs.contains(&home.join(".local/bin")));
        for relative in [".cargo/bin", ".pyenv/bin", ".pyenv/shims", ".rbenv/bin", ".rbenv/shims", ".bun/bin"] {
            assert!(dirs.contains(&home.join(relative)), "missing {relative}");
        }
    }

    #[test]
    fn toolchain_dirs_honor_custom_roots_and_ignore_relative_paths() {
        let home = Path::new("/fixture/home");
        let env = |key: &str| match key {
            "CARGO_HOME" => Some("/custom/cargo".into()),
            "PYENV_ROOT" => Some("/custom/pyenv".into()),
            "RBENV_ROOT" => Some("/custom/rbenv".into()),
            "BUN_INSTALL" => Some("/custom/bun".into()),
            "JAVA_HOME" => Some("/custom/jdk".into()),
            "GOROOT" => Some("/custom/go-sdk".into()),
            "VIRTUAL_ENV" => Some("/custom/venv".into()),
            "GOPATH" => Some("/custom/go-a:/custom/go-b:relative".into()),
            "CONDA_PREFIX" => Some("relative/conda".into()),
            _ => None,
        };
        let dirs = extra_bin_dirs_for(Some(home), &env);
        assert_eq!(dirs[0], Path::new("/custom/venv/bin"));
        for relative in ["cargo/bin", "pyenv/shims", "pyenv/bin", "rbenv/shims", "rbenv/bin", "bun/bin", "jdk/bin", "go-sdk/bin", "go-a/bin", "go-b/bin"] {
            assert!(dirs.contains(&Path::new("/custom").join(relative)), "missing {relative}");
        }
        assert!(dirs.iter().all(|path| path.is_absolute()), "a cwd-relative entry must not reach PATH");
        assert!(!dirs.contains(&home.join(".cargo/bin")), "a configured root replaces its fallback");
    }

    #[test]
    fn toolchain_dirs_run_commands_with_only_a_gui_path() {
        use std::os::unix::fs::PermissionsExt;
        let home = store_dir("toolchains");
        let nvm = home.join(".nvm");
        for (relative, name) in [(".cargo/bin", "cargo"), (".pyenv/shims", "python"), (".rbenv/shims", "ruby"), (".bun/bin", "bun"), (".nvm/versions/node/v24.10.0/bin", "node")] {
            let bin = home.join(relative);
            std::fs::create_dir_all(&bin).unwrap();
            let executable = bin.join(name);
            std::fs::write(&executable, format!("#!/bin/sh\nprintf '%s\\n' '{name}-fixture'\n")).unwrap();
            std::fs::set_permissions(executable, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        std::fs::create_dir_all(nvm.join("alias")).unwrap();
        std::fs::write(nvm.join("alias/default"), "24\n").unwrap();
        let mut dirs: Vec<_> = extra_bin_dirs_for(Some(&home), &|_| None).into_iter().filter(|path| path.is_dir()).collect();
        dirs.extend([PathBuf::from("/usr/bin"), PathBuf::from("/bin")]);
        let result = Command::new("/bin/sh").env_clear().env("PATH", std::env::join_paths(dirs).unwrap()).args(["-c", "cargo; python; ruby; bun; node"]).output().unwrap();
        assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
        assert_eq!(String::from_utf8_lossy(&result.stdout), "cargo-fixture\npython-fixture\nruby-fixture\nbun-fixture\nnode-fixture\n");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn nvm_uses_default_aliases_and_numeric_installed_versions_without_a_shell() {
        let root = store_dir("nvm");
        for name in ["v22.9.0", "v22.10.0", "v24.8.1", "v24.10.0", "v999.invalid.0"] {
            std::fs::create_dir_all(root.join("versions/node").join(name).join("bin")).unwrap();
        }
        let expected = |name: &str| Some(root.join("versions/node").join(name).join("bin"));
        assert_eq!(nvm_default_bin(&root), expected("v24.10.0"), "no default uses the newest installed version");
        std::fs::create_dir_all(root.join("alias/lts")).unwrap();
        for (selector, chosen) in [("22", "v22.10.0"), ("v22.9.0", "v22.9.0"), ("24.8", "v24.8.1"), ("node", "v24.10.0"), ("stable", "v24.10.0")] {
            std::fs::write(root.join("alias/default"), format!("{selector}\n")).unwrap();
            assert_eq!(nvm_default_bin(&root), expected(chosen), "default {selector}");
        }
        std::fs::write(root.join("alias/default"), "lts/*\n").unwrap();
        std::fs::write(root.join("alias/lts/*"), "lts/fixture\n").unwrap();
        std::fs::write(root.join("alias/lts/fixture"), "v22.10.0\n").unwrap();
        assert_eq!(nvm_default_bin(&root), expected("v22.10.0"));
        let home = root.join("home");
        let dirs = extra_bin_dirs_for(Some(&home), &|key| (key == "NVM_DIR").then(|| root.as_os_str().to_owned()));
        assert!(dirs.contains(&expected("v22.10.0").unwrap()), "a custom NVM_DIR is discovered");
        for selector in ["system", "99", "../outside", "$(touch marker)", "cycle", ""] {
            std::fs::write(root.join("alias/default"), selector).unwrap();
            std::fs::write(root.join("alias/cycle"), "cycle\n").unwrap();
            assert_eq!(nvm_default_bin(&root), None, "unsupported, missing or cyclic default {selector}");
        }
        std::fs::write(root.join("alias/default"), "v".repeat(1025)).unwrap();
        assert_eq!(nvm_default_bin(&root), None, "alias reads are bounded");
        assert!(!root.join("marker").exists(), "alias text is never run");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn extra_dirs_find_node_without_shell_path() {
        let path = std::env::join_paths(extra_bin_dirs().into_iter().filter(|dir| dir.is_dir())).expect("join extra bin dirs");
        let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        let found = which::which_in("node", Some(path), cwd);
        assert!(found.is_ok(), "node should be in well-known bin dirs: {found:?}");
    }

    fn fixture_repo(tag: &str) -> (AppState, String, PathBuf) {
        // Tags repeat across tests (for example, unborn HEAD). Cargo runs them
        // concurrently, so each invocation needs its own repository/index.
        let dir = std::env::temp_dir().join(format!("muse-discard-{tag}-{}-{}", std::process::id(), uuid::Uuid::new_v4().simple()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("fixture dir");
        run_git(&dir, &["init", "-q"]).expect("init");
        run_git(&dir, &["config", "user.email", "test@example.com"]).expect("config");
        run_git(&dir, &["config", "user.name", "Test"]).expect("config");
        run_git(&dir, &["config", "commit.gpgsign", "false"]).expect("config");
        let state = AppState::new();
        let id = mint_grant_id();
        state.grants.lock().unwrap().insert(id.clone(), dir.canonicalize().expect("canon"));
        (state, id, dir)
    }

    fn commit_all(dir: &Path, message: &str) {
        run_git(dir, &["add", "-A"]).expect("add");
        run_git(dir, &["commit", "-qm", message]).expect("commit");
    }

    fn review_request(scope: ReviewScope, base: Option<&str>) -> GitReviewRequest {
        GitReviewRequest {
            scope,
            base: base.map(String::from),
            session_id: None,
            snapshot_id: None,
        }
    }

    #[test]
    fn git_review_scopes_separate_index_and_worktree_without_writing_the_index() {
        let (_state, _grant, dir) = fixture_repo("scopes");
        std::fs::write(dir.join("a.txt"), "base\n").unwrap();
        commit_all(&dir, "base");
        std::fs::write(dir.join("a.txt"), "staged\n").unwrap();
        run_git(&dir, &["add", "a.txt"]).unwrap();
        std::fs::write(dir.join("a.txt"), "working\n").unwrap();
        std::fs::write(dir.join("new.txt"), "new text\n").unwrap();
        std::fs::write(dir.join("blob.bin"), [0, 1, 2]).unwrap();
        let index = std::fs::read(dir.join(".git/index")).unwrap();
        let staged = git_review_for(&dir, &review_request(ReviewScope::Staged, None)).unwrap();
        assert!(staged.diff.contains("-base\n+staged"));
        assert!(!staged.diff.contains("working"));
        assert_eq!(staged.files.len(), 1);
        assert_eq!(staged.files[0].path, "a.txt");
        let unstaged = git_review_for(&dir, &review_request(ReviewScope::Unstaged, None)).unwrap();
        assert!(unstaged.diff.contains("-staged\n+working"));
        assert!(unstaged.diff.contains("+new text"));
        assert!(unstaged.files.iter().any(|file| file.path == "blob.bin" && file.preview_skipped.as_deref() == Some("binary")));
        assert_eq!(std::fs::read(dir.join(".git/index")).unwrap(), index);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn git_review_staged_scope_supports_an_unborn_head() {
        let (_state, _grant, dir) = fixture_repo("staged-unborn");
        std::fs::write(dir.join("a.txt"), "staged\n").unwrap();
        run_git(&dir, &["add", "a.txt"]).unwrap();
        std::fs::write(dir.join("a.txt"), "unstaged\n").unwrap();
        let staged = git_review_for(&dir, &review_request(ReviewScope::Staged, None)).unwrap();
        assert!(staged.diff.contains("+staged"));
        assert!(!staged.diff.contains("unstaged"));
        assert_eq!(staged.files[0].status, "A");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn git_review_branch_uses_the_common_ancestor_and_only_committed_changes() {
        let (_state, _grant, dir) = fixture_repo("branch-scope");
        std::fs::write(dir.join("a.txt"), "base\n").unwrap();
        commit_all(&dir, "base");
        run_git(&dir, &["branch", "review-base"]).unwrap();
        run_git(&dir, &["checkout", "-qb", "codex/feature"]).unwrap();
        std::fs::write(dir.join("a.txt"), "committed feature\n").unwrap();
        commit_all(&dir, "feature");
        run_git(&dir, &["checkout", "-q", "review-base"]).unwrap();
        std::fs::write(dir.join("base-only.txt"), "base branch secret\n").unwrap();
        commit_all(&dir, "base diverged");
        run_git(&dir, &["checkout", "-q", "codex/feature"]).unwrap();
        std::fs::write(dir.join("a.txt"), "staged feature\n").unwrap();
        run_git(&dir, &["add", "a.txt"]).unwrap();
        std::fs::write(dir.join("a.txt"), "working feature\n").unwrap();
        std::fs::write(dir.join("untracked.txt"), "new\n").unwrap();
        let branch = git_review_for(&dir, &review_request(ReviewScope::Branch, Some("review-base"))).unwrap();
        assert!(branch.diff.contains("-base\n+committed feature"));
        assert!(!branch.diff.contains("staged feature"));
        assert!(!branch.diff.contains("working feature"));
        assert!(!branch.diff.contains("base branch secret"));
        assert_eq!(branch.files.len(), 1);
        assert!(branch.base_commit.is_some());
        assert!(branch.head_commit.is_some());
        for invalid in ["", "--output=outside.patch", "main\nHEAD", "missing-base"] {
            assert!(git_review_for(&dir, &review_request(ReviewScope::Branch, Some(invalid))).is_err());
        }
        assert!(!dir.join("outside.patch").exists());
        assert!(git_review_for(&dir, &review_request(ReviewScope::Staged, Some("HEAD"))).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn git_review_scopes_confine_nested_grants_and_cross_boundary_renames() {
        let (_state, _grant, dir) = fixture_repo("nested-scopes");
        let child = dir.join("allowed");
        std::fs::create_dir(&child).unwrap();
        std::fs::write(child.join("a.txt"), "inside\n").unwrap();
        std::fs::write(dir.join("sibling.txt"), "outside private\n").unwrap();
        commit_all(&dir, "base");
        std::fs::write(child.join("a.txt"), "inside staged\n").unwrap();
        std::fs::write(dir.join("sibling.txt"), "outside staged private\n").unwrap();
        commit_all(&dir, "committed");
        std::fs::write(child.join("a.txt"), "stage\n").unwrap();
        std::fs::write(dir.join("sibling.txt"), "outside staged\n").unwrap();
        run_git(&dir, &["add", "-A"]).unwrap();
        std::fs::write(child.join("a.txt"), "work\n").unwrap();
        std::fs::write(dir.join("sibling.txt"), "outside work\n").unwrap();
        for scope in [ReviewScope::Staged, ReviewScope::Unstaged, ReviewScope::Branch] {
            let review = git_review_for(&child, &review_request(scope, (scope == ReviewScope::Branch).then_some("HEAD~1"))).unwrap();
            assert_eq!(review.files.len(), 1);
            assert_eq!(review.files[0].path, "a.txt");
            assert!(!review.diff.contains("outside"));
            assert!(!review.diff.contains("allowed/"));
        }
        run_git(&dir, &["reset", "--hard", "HEAD"]).unwrap();
        run_git(&dir, &["mv", "allowed/a.txt", "outside-renamed.txt"]).unwrap();
        let review = git_review_for(&child, &review_request(ReviewScope::Staged, None)).unwrap();
        assert_eq!(review.files[0].status, "D");
        assert!(!review.diff.contains("outside-renamed"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn git_review_requests_reject_unknown_scopes_and_fields() {
        for value in [json!({"scope":"commit"}), json!({"scope":"staged", "cwd":"/private"}), json!({"scope":"unstaged", "patch":"x"})] {
            assert!(serde_json::from_value::<GitReviewRequest>(value).is_err());
        }
        let mut request = review_request(ReviewScope::Staged, None);
        request.snapshot_id = Some("fake".into());
        assert!(git_review_for(Path::new("/unused"), &request).is_err());
    }

    #[test]
    fn workspace_files_lists_repo_and_plain_trees() {
        // Repo path: tracked + untracked-not-ignored show; ignored entries don't.
        let (_state, _grant, dir) = fixture_repo("fileindex");
        std::fs::write(dir.join(".gitignore"), "ignored.log\nnode_modules/\n").expect("fixture");
        std::fs::create_dir_all(dir.join("src")).expect("fixture");
        std::fs::write(dir.join("src/main.rs"), "fn main() {}\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::write(dir.join("loose.txt"), "untracked\n").expect("fixture");
        std::fs::write(dir.join("ignored.log"), "x\n").expect("fixture");
        std::fs::create_dir_all(dir.join("node_modules/pkg")).expect("fixture");
        std::fs::write(dir.join("node_modules/pkg/index.js"), "x\n").expect("fixture");
        let listed = workspace_files_for(&dir).expect("repo index");
        assert!(listed.iter().any(|p| p == "src/main.rs"));
        assert!(listed.iter().any(|p| p == "loose.txt"), "untracked files list: {listed:?}");
        assert!(!listed.iter().any(|p| p == "ignored.log" || p.starts_with("node_modules/")), "ignored excluded: {listed:?}");
        let _ = std::fs::remove_dir_all(&dir);

        // Plain dir: bounded walk skips dependency, build, and hidden dirs.
        let plain = std::env::temp_dir().join(format!("muse-fileindex-plain-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&plain);
        std::fs::create_dir_all(plain.join("src")).expect("fixture");
        std::fs::write(plain.join("src/lib.rs"), "x\n").expect("fixture");
        std::fs::create_dir_all(plain.join("node_modules/dep")).expect("fixture");
        std::fs::write(plain.join("node_modules/dep/x.js"), "x\n").expect("fixture");
        std::fs::create_dir_all(plain.join(".cache")).expect("fixture");
        std::fs::write(plain.join(".cache/x"), "x\n").expect("fixture");
        let listed = workspace_files_for(&plain).expect("walk index");
        assert_eq!(listed, vec!["src/lib.rs".to_string()], "walk result: {listed:?}");
        let _ = std::fs::remove_dir_all(&plain);
    }

    #[test]
    fn discard_restores_tracked_and_removes_untracked() {
        let (state, grant, dir) = fixture_repo("files");
        std::fs::write(dir.join("a.txt"), "original\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::write(dir.join("a.txt"), "edited\n").expect("edit");
        std::fs::write(dir.join("b.txt"), "staged new\n").expect("fixture");
        run_git(&dir, &["add", "b.txt"]).expect("stage");
        std::fs::write(dir.join("c.txt"), "untracked\n").expect("fixture");
        let snap = git_discard_files_inner(&state, &grant, vec!["a.txt".into(), "c.txt".into()]).expect("discard");
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).expect("read"), "original\n");
        assert!(!dir.join("c.txt").exists());
        // b.txt was not selected: still staged.
        assert!(snap.files.iter().any(|file| file.path == "b.txt"));
        // Staged-new files restore to HEAD-absent (unstaged and removed).
        let snap = git_discard_files_inner(&state, &grant, vec!["b.txt".into()]).expect("discard staged");
        assert!(!dir.join("b.txt").exists());
        assert!(!snap.dirty, "tree should be clean: {:?}", snap.files);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn discard_rejects_escapes_limits_and_unknown_grants() {
        let (state, grant, dir) = fixture_repo("escapes");
        std::fs::write(dir.join("a.txt"), "x\n").expect("fixture");
        commit_all(&dir, "one");
        for bad in ["", "/etc/passwd", "../x", "a/../../b", "..", "sub/../../evil", &"x".repeat(1025)] {
            assert!(git_discard_files_inner(&state, &grant, vec![bad.into()]).is_err(), "{bad:?} must fail");
        }
        assert!(git_discard_files_inner(&state, &grant, vec![]).is_err());
        let many: Vec<String> = (0..201).map(|n| format!("f{n}.txt")).collect();
        assert!(git_discard_files_inner(&state, &grant, many).is_err());
        assert!(git_discard_files_inner(&state, "wg-00000000000000000000000000000000", vec!["a.txt".into()]).is_err());
        assert!(git_discard_all_inner(&state, "wg-00000000000000000000000000000000").is_err());
        // Nothing was touched by the rejections.
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).expect("read"), "x\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn discard_symlink_inside_repo_cannot_escape() {
        let (state, grant, dir) = fixture_repo("symlink");
        let outside = std::env::temp_dir().join(format!("muse-discard-outside-{}", std::process::id()));
        std::fs::write(&outside, "precious\n").expect("fixture");
        std::os::unix::fs::symlink(&outside, dir.join("link")).expect("symlink");
        commit_all(&dir, "one");
        std::fs::write(&outside, "changed\n").expect("edit outside");
        let err = git_discard_files_inner(&state, &grant, vec!["link".into()]).unwrap_err();
        assert!(err.contains("workspace"), "{err}");
        assert_eq!(std::fs::read_to_string(&outside).expect("read"), "changed\n");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_file(&outside);
    }

    #[test]
    fn discard_all_cleans_everything_but_ignored() {
        let (state, grant, dir) = fixture_repo("all");
        std::fs::write(dir.join(".gitignore"), "ignored.log\n").expect("fixture");
        std::fs::write(dir.join("a.txt"), "original\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::write(dir.join("a.txt"), "edited\n").expect("edit");
        std::fs::write(dir.join("b.txt"), "staged\n").expect("fixture");
        run_git(&dir, &["add", "b.txt"]).expect("stage");
        std::fs::write(dir.join("c.txt"), "untracked\n").expect("fixture");
        std::fs::write(dir.join("ignored.log"), "keep me\n").expect("fixture");
        git_discard_all_inner(&state, &grant).expect("discard all");
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).expect("read"), "original\n");
        assert!(!dir.join("b.txt").exists());
        assert!(!dir.join("c.txt").exists());
        assert_eq!(std::fs::read_to_string(dir.join("ignored.log")).expect("read"), "keep me\n");
        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");
        assert!(!snap.dirty);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn discard_handles_unborn_head() {
        let (state, grant, dir) = fixture_repo("unborn");
        std::fs::write(dir.join("new.txt"), "staged\n").expect("fixture");
        run_git(&dir, &["add", "new.txt"]).expect("stage");
        std::fs::write(dir.join("loose.txt"), "untracked\n").expect("fixture");
        let snap = git_discard_files_inner(&state, &grant, vec!["new.txt".into(), "loose.txt".into()]).expect("discard");
        assert!(!dir.join("new.txt").exists());
        assert!(!dir.join("loose.txt").exists());
        assert!(!snap.dirty);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn capping_text_never_splits_a_character() {
        // "é" is two bytes, so a cut at an odd offset lands inside it; a plain
        // `String::truncate` would panic there.
        let mut text = "é".repeat(10);
        assert!(cap_text(&mut text, 5));
        assert_eq!(text, "éé", "the cut backs up to the previous boundary");
        let mut short = "abc".to_string();
        assert!(!cap_text(&mut short, 10));
        assert_eq!(short, "abc");
    }

    #[test]
    fn a_huge_multibyte_diff_is_cut_without_panicking() {
        let (_state, _grant, dir) = fixture_repo("huge-diff");
        std::fs::write(dir.join("big.txt"), "one\n").expect("fixture");
        commit_all(&dir, "one");
        // Well past DIFF_LIMIT, all multi-byte, so the byte cap lands mid-character.
        std::fs::write(dir.join("big.txt"), "é".repeat(DIFF_LIMIT)).expect("fixture");
        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");
        assert!(snap.truncated, "a diff past the limit must report truncation");
        assert!(snap.diff.ends_with("…truncated"), "the truncation marker is appended");
        assert!(snap.diff.len() < DIFF_LIMIT + 64, "the diff is bounded, not buffered in full");
        assert_eq!(snap.files.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshot_reads_side_by_side_still_match_the_sequential_answer() {
        let (_state, _grant, dir) = fixture_repo("parallel-snapshot");
        std::fs::write(dir.join("a.txt"), "one\ntwo\n").expect("fixture");
        std::fs::write(dir.join("b.txt"), "keep\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").expect("fixture");
        std::fs::write(dir.join("loose.txt"), "untracked\n").expect("fixture");
        run_git(&dir, &["add", "b.txt"]).expect("stage");
        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");
        assert!(snap.dirty);
        assert!(!snap.branch.is_empty());
        let a = snap.files.iter().find(|file| file.path == "a.txt").expect("modified file listed");
        assert_eq!((a.added, a.removed), (1, 0), "numstat is joined to the right file");
        assert!(snap.files.iter().any(|file| file.path == "loose.txt" && file.status == "??"));
        assert!(snap.diff.contains("+three"), "the tracked diff is included");
        assert!(!snap.truncated);
        // An unborn branch takes the fallback reads and still answers.
        let (_s, _g, empty) = fixture_repo("parallel-unborn");
        std::fs::write(empty.join("new.txt"), "staged\n").expect("fixture");
        run_git(&empty, &["add", "new.txt"]).expect("stage");
        let unborn = git_snapshot_for(&empty.canonicalize().expect("canon")).expect("unborn snapshot");
        assert!(unborn.files.iter().any(|file| file.path == "new.txt"));
        assert!(unborn.diff.contains("+staged"));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&empty);
    }

    #[test]
    fn bridge_script_verification_rejects_swaps() {
        assert!(verify_bridge_script(Path::new("/definitely/not/here.js")).is_err());
        let swap = std::env::temp_dir().join(format!("muse-script-swap-{}.js", std::process::id()));
        std::fs::write(&swap, b"console.log('evil')").expect("fixture");
        let err = verify_bridge_script(&swap).unwrap_err();
        assert!(err.contains("ridge script"), "{err}");
        let _ = std::fs::remove_file(&swap);
        // The worktree bundle verifies when it exists, proving the baked
        // digest tracks the packaged script.
        let dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../packages/glitter-harness/dist/index.js");
        if dist.exists() {
            assert!(verify_bridge_script(&dist).is_ok());
        }
    }

    #[test]
    fn sidecar_name_matches_installed_bundle() {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let staged = config["bundle"]["externalBin"][0].as_str().unwrap();
        let base = Path::new(staged).file_name().unwrap().to_str().unwrap();
        assert_eq!(sidecar_file_name(), base);
    }

    #[cfg(unix)]
    #[test]
    fn terminal_runs_a_shell_in_the_folder_and_ends_with_its_grant() {
        use std::sync::mpsc;
        let dir = std::env::temp_dir().join(format!("muse-terminal-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).expect("fixture");
        let root = dir.canonicalize().expect("canon");
        let mut terminals = terminal::Terminals::default();
        let (tx, rx) = mpsc::channel::<(String, Option<Vec<u8>>, Option<Option<u32>>)>();
        let open = |terminals: &mut terminal::Terminals, grant: &str| {
            let tx = tx.clone();
            terminals
                .open(grant, &root, 80, 24, move |id, event| {
                    let _ = match event {
                        terminal::Event::Output(bytes) => tx.send((id.to_string(), Some(bytes), None)),
                        terminal::Event::Exit(code) => tx.send((id.to_string(), None, Some(code))),
                    };
                })
                .expect("open")
        };
        let id = open(&mut terminals, "wg-a");
        assert!(terminal::valid_id(&id) && !terminal::valid_id("pt-../x") && !terminal::valid_id(""));

        // What the shell prints comes back, and it runs in the granted folder.
        terminals.write(&id, b"printf 'here:%s\\n' \"$PWD\"\n").expect("write");
        let wanted = format!("here:{}", root.display());
        let mut seen = String::new();
        let deadline = Instant::now() + Duration::from_secs(20);
        while !seen.contains(&wanted) && Instant::now() < deadline {
            if let Ok((_, Some(bytes), _)) = rx.recv_timeout(Duration::from_millis(250)) {
                seen.push_str(&String::from_utf8_lossy(&bytes));
            }
        }
        assert!(seen.contains(&wanted), "shell output never arrived: {seen:?}");
        terminals.resize(&id, 120, 40).expect("resize");
        assert!(terminals.write(&id, &vec![b'x'; terminal::WRITE_LIMIT + 1]).is_err());

        // Revoking a grant ends its terminals and leaves the others.
        let other = open(&mut terminals, "wg-b");
        terminals.close_grants(&["wg-a".to_string()]);
        assert_eq!(terminals.len(), 1);
        assert!(terminals.write(&id, b"echo\n").is_err(), "a closed terminal takes no input");
        let ended = (0..80).any(|_| matches!(rx.recv_timeout(Duration::from_millis(250)), Ok((ref from, None, Some(_))) if from == &id));
        assert!(ended, "the closed shell reports its exit");
        terminals.write(&other, b"exit 3\n").expect("write");
        let code = (0..80).find_map(|_| match rx.recv_timeout(Duration::from_millis(250)) {
            Ok((ref from, None, Some(code))) if from == &other => Some(code),
            _ => None,
        });
        assert_eq!(code, Some(Some(3)), "a shell that exits on its own reports its code");

        // The command layer forgets a shell when it reports its exit.
        assert!(terminals.forget(&other) && !terminals.forget(&other));
        for _ in 0..terminal::MAX_TERMINALS {
            open(&mut terminals, "wg-c");
        }
        assert_eq!(terminals.len(), terminal::MAX_TERMINALS);
        let tx2 = tx.clone();
        assert!(
            terminals
                .open("wg-c", &root, 80, 24, move |_, _| {
                    let _ = &tx2;
                })
                .is_err(),
            "the cap holds"
        );
        terminals.close_all();
        assert_eq!(terminals.len(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn menu_accelerators_follow_a_closed_grammar() {
        for ok in ["CmdOrCtrl+K", "CmdOrCtrl+Shift+F", "CmdOrCtrl+Shift+Alt+]", "CmdOrCtrl+Alt+A", "CmdOrCtrl+=", "CmdOrCtrl+0", "CmdOrCtrl+F12", "CmdOrCtrl+/", "CmdOrCtrl+Shift+\\"] {
            assert!(valid_accelerator(ok), "{ok}");
        }
        for bad in ["K", "Cmd+K", "CmdOrCtrl+", "CmdOrCtrl+k", "CmdOrCtrl+Alt+Shift+K", "CmdOrCtrl+F13", "CmdOrCtrl+F0", "CmdOrCtrl+Space", "CmdOrCtrl+KK", "CmdOrCtrl+Shift+Shift+K", "CmdOrCtrl+K;rm", ""] {
            assert!(!valid_accelerator(bad), "{bad}");
        }
    }

    #[test]
    fn editor_choice_is_a_closed_list() {
        assert_eq!(editor_program(None), Ok(None));
        assert_eq!(editor_program(Some("default")), Ok(None));
        for id in ["vscode", "cursor", "zed", "idea"] {
            assert!(editor_program(Some(id)).expect("known editor").is_some(), "{id}");
        }
        for id in ["/bin/sh", "open -a Terminal", "Visual Studio Code", "code;rm -rf", "VSCODE"] {
            assert!(editor_program(Some(id)).is_err(), "{id}");
        }
    }

    #[test]
    fn window_appearance_accepts_only_the_three_themes() {
        assert_eq!(window_appearance("dark"), Ok(Some(true)));
        assert_eq!(window_appearance("light"), Ok(Some(false)));
        assert_eq!(window_appearance("system"), Ok(None));
        for other in ["", "Dark", "auto", "NSAppearanceNameVibrantDark"] {
            assert!(window_appearance(other).is_err(), "{other:?} must be refused");
        }
    }

    #[test]
    fn open_url_allows_only_remote_http() {
        assert!(url_open_allowed("https://muse.ai/docs"));
        assert!(url_open_allowed("http://localhost:3000/preview"));
        assert!(!url_open_allowed("file:///etc/passwd"));
        assert!(!url_open_allowed("muse://session/123"));
        assert!(!url_open_allowed("//evil.example/x"));
        assert!(!url_open_allowed("HTTP://example.com/"));
        assert!(!url_open_allowed("javascript:alert(1)"));
        assert!(!url_open_allowed(""));
    }

    #[cfg(unix)]
    #[test]
    fn default_open_refuses_extensionless_executables() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("muse-open-guard-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("fixture dir");
        // An extensionless shell script and an extensionless "binary" both run
        // under the OS default open when their execute bits are set.
        for name in ["runme", "payload"] {
            let file = dir.join(name);
            std::fs::write(&file, b"#!/bin/sh\necho hi\n").expect("fixture file");
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).expect("chmod");
            assert!(default_open_would_execute(&file), "+x {name} must be refused");
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).expect("chmod");
            assert!(!default_open_would_execute(&file), "non-executable {name} may open");
        }
        // Directories carry search bits yet only reveal in a file manager.
        assert!(!default_open_would_execute(&dir), "directories are not executables");
        // Listed extensions refuse even without the bit — which extension is
        // listed is platform-specific, so the test takes the list's own word.
        for ext in EXECUTABLE_EXTENSIONS {
            let listed = dir.join(format!("tool.{}", ext.to_ascii_uppercase()));
            std::fs::write(&listed, b"echo hi\n").expect("fixture file");
            assert!(default_open_would_execute(&listed), ".{ext} must be refused");
        }
        // L9: a `.terminal` file runs its CommandString when Terminal opens it.
        assert!(EXECUTABLE_EXTENSIONS.contains(&"terminal") && EXECUTABLE_EXTENSIONS.contains(&"fileloc"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persisted_log_details_fail_closed_on_secret_markers() {
        assert_eq!(redact_log_detail(r#"{"apiKey":"secret"}"#), "[redacted sensitive fields]");
        assert_eq!(redact_log_detail("host stopped unexpectedly"), "host stopped unexpectedly");
        assert!(!redact_log_detail(&"x".repeat(9_000)).len() > 8_000);
    }

    #[test]
    fn native_diagnostics_suppress_credentials_and_multiline_keys() {
        for text in ["Authorization: Bearer CANARY-BEARER", "Basic CANARY-BASIC", "https://user:CANARY-URL@example.invalid/path", "client_secret=CANARY-SECRET", "cookie=CANARY-COOKIE", "sk-CANARY-PROVIDER", "https://auth.invalid/?code=CANARY-CODE"] {
            assert!(!redact_log_detail(text).contains("CANARY"));
        }
        let mut private_key = false;
        assert!(redact_stderr_line("-----BEGIN RSA PRIVATE KEY-----", &mut private_key).is_some());
        assert!(redact_stderr_line("CANARY-BODY", &mut private_key).is_none());
        assert!(redact_stderr_line("-----END RSA PRIVATE KEY-----", &mut private_key).is_none());
        assert_eq!(redact_stderr_line("connected", &mut private_key).as_deref(), Some("connected"));
        assert!(!redact_stderr_line("CANARY-PREFIX [truncated]", &mut private_key).unwrap().contains("CANARY"));
    }

    #[test]
    fn log_tail_returns_empty_when_the_log_is_missing() {
        let dir = LogTestDir::new("tail-missing");
        assert!(log_tail(&dir.file("missing.log"), 200, 64 * 1024).expect("tail missing log").is_empty());
    }

    #[test]
    fn log_tail_returns_all_lines_from_a_small_file() {
        let dir = LogTestDir::new("tail-small");
        let path = dir.file("glitter.log");
        std::fs::write(&path, "first\nsecond\nthird\n").expect("write log");

        assert_eq!(log_tail(&path, 200, 64 * 1024).expect("read log"), vec!["first".to_string(), "second".to_string(), "third".to_string()]);
    }

    #[test]
    fn log_tail_drops_a_partial_first_line_after_seeking_to_the_window() {
        let dir = LogTestDir::new("tail-window");
        let path = dir.file("glitter.log");
        let contents = format!("{}\nkept-one\nkept-two\n", "x".repeat(20));
        std::fs::write(&path, contents).expect("write log");

        assert_eq!(log_tail(&path, 200, 20).expect("read log"), vec!["kept-one".to_string(), "kept-two".to_string()]);
    }

    #[test]
    fn log_tail_keeps_only_the_most_recent_lines() {
        let dir = LogTestDir::new("tail-limit");
        let path = dir.file("glitter.log");
        std::fs::write(&path, "one\ntwo\nthree\nfour\n").expect("write log");

        assert_eq!(log_tail(&path, 2, 64 * 1024).expect("read log"), vec!["three".to_string(), "four".to_string()]);
    }

    #[test]
    fn log_tail_redacts_secret_canaries() {
        let dir = LogTestDir::new("tail-redaction");
        let path = dir.file("glitter.log");
        std::fs::write(&path, "approval stripe sk_live_CANARYabcdefghijklmnop\n").expect("write log");

        assert_eq!(log_tail(&path, 200, 64 * 1024).expect("read log"), vec!["[redacted sensitive fields]".to_string()]);
    }

    #[test]
    fn unlabelled_credential_formats_redact_without_a_label() {
        for text in [
            "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c end",
            "aws AKIAIOSFODNN7EXAMPLE seen",
            "temp ASIAIOSFODNN7EXAMPLE seen",
            "slack xoxb-1234567890-CANARYTOKENabcd",
            "npm npm_aB1aB1aB1aB1aB1aB1aB1aB1aB1aB1aB1aB1 token",
            "google AIzaSySySySySySySySySySySySySySySySySy1 key",
            "stripe sk_live_CANARYabcdefghijklmnop",
            "sendgrid SG.xxxxxxxxxxxxxxxxxxxxxx.YYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYY tail",
            "age AGE-SECRET-KEY-1qqpqaze9canary9x8gf2tvdw0s3jn54khce6mua7l",
            "shopify shpat_cafecafecafecafecafecafecafecafe",
            "linear lin_api_CANARYabcdefghijklmnopqrstuvwx",
            "gitlab glpat-CANARYabcdefghijklmnop",
            "pypi pypi-CANARYabcdefghijklmnop",
            "doppler dp.pt.CANARYabcdefghijklmnopqrstuvwx",
        ] {
            assert_eq!(redact_log_detail(text), "[redacted sensitive fields]", "{text}");
        }
    }

    #[test]
    fn entropy_runs_redact_but_hashes_and_ids_stay_visible() {
        assert_eq!(redact_log_detail("session Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1"), "[redacted sensitive fields]");
        assert_eq!(redact_log_detail("commit 54d702f8a1b2c3d4e5f60718293a4b5c6d7e8f9a"), "commit 54d702f8a1b2c3d4e5f60718293a4b5c6d7e8f9a");
        assert_eq!(redact_log_detail("session 3f8a2b1c-9d4e-4f5a-8b6c-7d8e9f0a1b2c"), "session 3f8a2b1c-9d4e-4f5a-8b6c-7d8e9f0a1b2c");
    }

    #[test]
    fn ipc_body_budget_rejects_oversized_trees_before_dto() {
        use tauri::ipc::InvokeBody;
        let under = json!({ "method": "sendTurn", "text": "x".repeat(1_000_000), "images": ["a".repeat(32 * 1024 * 1024)] });
        assert!(!ipc_body_oversized(&InvokeBody::Json(under)));
        assert!(ipc_body_oversized(&InvokeBody::Json(json!({ "blob": "x".repeat(IPC_BODY_LIMIT + 1) }))));
        assert!(ipc_body_oversized(&InvokeBody::Json(json!({ ("k".repeat(IPC_BODY_LIMIT)): true }))));
        assert!(ipc_body_oversized(&InvokeBody::Raw(vec![0u8; IPC_BODY_LIMIT + 1])));
        // Wide-but-small and deep structures stay under the node cap.
        let wide: Value = (0..100_000).map(|i| json!({ "k": i })).collect();
        assert!(!ipc_body_oversized(&InvokeBody::Json(wide)));
        let mut deep = json!(1);
        for _ in 0..512 {
            deep = json!([deep]);
        }
        assert!(!ipc_body_oversized(&InvokeBody::Json(deep)));
        // Node-count abuse still fails closed.
        let swarm: Value = (0..IPC_NODE_LIMIT + 1).map(|_| json!(0)).collect();
        assert!(ipc_body_oversized(&InvokeBody::Json(swarm)));
    }

    #[test]
    fn porcelain_z_skips_rename_sources() {
        let raw = " M src/a.rs\0R  new name.rs\0old name.rs\0?? notes.txt\0";
        let files = parse_porcelain_z(raw);
        // Both XY columns are kept verbatim — " M" is unstaged, "M " staged.
        assert_eq!(files, vec![("src/a.rs".to_string(), " M".to_string()), ("new name.rs".to_string(), "R ".to_string()), ("notes.txt".to_string(), "??".to_string()),]);
    }

    #[test]
    fn numstat_z_maps_renames_to_new_path() {
        let raw = "12\t3\0plain.txt\0renamed file.txt\0";
        let counts = parse_numstat_z(raw);
        assert_eq!(counts.get("renamed file.txt").copied(), Some((12, 3)));
    }

    #[test]
    fn drop_media_type_matches_client_table() {
        assert_eq!(drop_media_type(Path::new("shot.PNG")), Some("image/png"));
        assert_eq!(drop_media_type(Path::new("photo.jpeg")), Some("image/jpeg"));
        assert_eq!(drop_media_type(Path::new("anim.gif")), Some("image/gif"));
        assert_eq!(drop_media_type(Path::new("pic.webp")), Some("image/webp"));
        assert_eq!(drop_media_type(Path::new("icon.svg")), Some("image/svg+xml"));
        assert_eq!(drop_media_type(Path::new("scan.tiff")), Some("image/tiff"));
        assert_eq!(drop_media_type(Path::new("live.heic")), Some("image/heic"));
        assert_eq!(drop_media_type(Path::new("notes.txt")), None);
        assert_eq!(drop_media_type(Path::new("Makefile")), None);
        assert_eq!(drop_media_type(Path::new("archive.tar.gz")), None);
    }

    #[test]
    fn read_dropped_files_reports_dirs_and_missing_paths() {
        let dir = std::env::temp_dir().join("muse-drop-test");
        let _ = std::fs::create_dir_all(&dir);
        let missing = dir.join("gone.png");
        let _ = std::fs::remove_file(&missing);
        let files = inspect_dropped_files(vec![dir.to_string_lossy().into_owned(), missing.to_string_lossy().into_owned()]).expect("drop read");
        assert_eq!(files.len(), 2);
        assert!(files[0].is_dir);
        assert!(files[0].error.is_none());
        assert!(files[1].error.is_some());
        assert!(files[1].base64_data.is_none());
    }

    #[test]
    fn read_dropped_files_inlines_small_images() {
        let dir = std::env::temp_dir().join("muse-drop-test");
        let _ = std::fs::create_dir_all(&dir);
        let image = dir.join("tiny.png");
        std::fs::write(&image, [0x89, b'P', b'N', b'G']).expect("write fixture");
        let files = inspect_dropped_files(vec![image.to_string_lossy().into_owned()]).expect("drop read");
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].media_type.as_deref(), Some("image/png"));
        assert!(files[0].base64_data.is_some());
        assert!(files[0].error.is_none());
        let _ = std::fs::remove_file(&image);
    }

    #[test]
    fn read_dropped_files_caps_batch_size() {
        let paths: Vec<String> = (0..DROP_FILE_LIMIT + 5).map(|n| format!("/definitely/missing/file-{n}.txt")).collect();
        let files = inspect_dropped_files(paths).expect("drop read");
        assert_eq!(files.len(), DROP_FILE_LIMIT);
    }

    #[test]
    fn grant_ids_are_valid_and_unique() {
        let ids: Vec<String> = (0..500).map(|_| mint_grant_id()).collect();
        assert!(ids.iter().all(|id| valid_grant_id(id)));
        let unique: HashSet<&str> = ids.iter().map(String::as_str).collect();
        assert_eq!(unique.len(), ids.len());
        assert!(!valid_grant_id("wg-short"));
        assert!(!valid_grant_id("wg-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"));
        assert!(!valid_grant_id(""));
        assert!(!valid_session_id(""));
        assert!(!valid_session_id("has space"));
        assert!(!valid_session_id(&"x".repeat(513)));
        assert!(valid_session_id("01a0bcbb-8b53-7df0-8a17-08a6702c9d68"));
        assert!(harness_session_log_file(Path::new("/data"), "h-thread-123").unwrap().ends_with("harness/sessions/h-thread-123.jsonl"));
        assert!(harness_session_log_file(Path::new("/data"), "../h-thread-123").is_err());
        assert!(harness_session_log_file(Path::new("/data"), "muse-thread-123").is_err());
    }

    #[test]
    fn grants_serialize_and_drop_stale_entries() {
        let dir = std::env::temp_dir().join(format!("muse-grants-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let live = dir.join("live");
        let _ = std::fs::create_dir_all(&live);
        let mut grants = HashMap::new();
        grants.insert(mint_grant_id(), live.canonicalize().unwrap());
        let loaded = parse_grants(&render_grants(&grants).expect("render"));
        assert_eq!(loaded.len(), 1);
        // Stale roots and malformed ids fail closed on load.
        let mut tampered = grants.clone();
        tampered.insert(mint_grant_id(), dir.join("deleted-folder"));
        tampered.insert("not-an-id".into(), live.canonicalize().unwrap());
        let reloaded = parse_grants(&render_grants(&tampered).expect("render"));
        assert_eq!(reloaded.len(), 1);
        assert!(parse_grants("not json").is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn grant_containment_checks_escape() {
        let dir = std::env::temp_dir().join(format!("muse-grant-path-{}", std::process::id()));
        let child = dir.join("repo");
        let _ = std::fs::create_dir_all(&child);
        let state = AppState::new();
        let id = mint_grant_id();
        state.grants.lock().unwrap().insert(id.clone(), dir.canonicalize().unwrap());
        assert!(path_within_grant(&state, &id, &child).unwrap());
        assert!(path_within_grant(&state, &id, &dir).unwrap());
        assert!(!path_within_grant(&state, &id, Path::new("/definitely/not/granted")).unwrap());
        assert!(path_within_grant(&state, "wg-00000000000000000000000000000000", &child).is_err());
        assert!(grant_root(&state, "wg-00000000000000000000000000000000").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_huge_agents_md_is_read_only_up_to_the_preview_limit() {
        // The trust preview shows 2000 characters of AGENTS.md. Reading the whole
        // file let a symlink to /dev/zero — or a merely enormous file — allocate
        // until the process aborted, from a folder the user had just opened.
        let dir = std::env::temp_dir().join(format!("muse-rules-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // A regular file far past the ceiling, written sparsely where possible.
        let body = "a".repeat((RULES_PREVIEW_LIMIT as usize) * 4);
        std::fs::write(dir.join("AGENTS.md"), &body).unwrap();
        let preview = read_rules_preview(&dir).expect("regular rules file");
        assert_eq!(preview.excerpt.chars().count(), 2000, "the preview stops at the character ceiling");
        assert!(preview.truncated, "the UI must be told the excerpt is partial");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn agents_md_symlink_outside_the_workspace_is_not_previewed() {
        let dir = std::env::temp_dir().join(format!("muse-rules-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let root = dir.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        let outside = dir.join("outside.txt");
        std::fs::write(&outside, b"private rules").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("AGENTS.md")).unwrap();
        assert!(read_rules_preview(&root).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn containment_rejects_sibling_prefix_and_symlink_escape() {
        let dir = std::env::temp_dir().join(format!("muse-grant-sib-{}", std::process::id()));
        let root = dir.join("repo");
        let sibling = dir.join("repo-evil");
        let _ = std::fs::create_dir_all(&root);
        let _ = std::fs::create_dir_all(&sibling);
        let state = AppState::new();
        let id = mint_grant_id();
        state.grants.lock().unwrap().insert(id.clone(), root.canonicalize().unwrap());
        // String-prefix sibling shares characters but no path components.
        assert!(!path_within_grant(&state, &id, &sibling).unwrap());
        // A symlink inside the grant pointing out resolves outside.
        #[cfg(unix)]
        {
            let outside = dir.join("outside");
            let _ = std::fs::create_dir_all(&outside);
            std::fs::write(outside.join("secret.txt"), b"nope").expect("fixture");
            let link = root.join("escape");
            let _ = std::os::unix::fs::symlink(&outside, &link);
            assert!(!path_within_grant(&state, &id, &link.join("secret.txt")).unwrap());
            // .. segments that stay inside still verify.
            let sub = root.join("sub");
            let _ = std::fs::create_dir_all(&sub);
            assert!(path_within_grant(&state, &id, &sub.join("..")).unwrap());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn revocation_drops_sessions_and_approvals() {
        let state = AppState::new();
        state.sessions.lock().unwrap().insert("s-keep".into(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into());
        state.sessions.lock().unwrap().insert("s-drop".into(), "wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into());
        state.approvals.lock().unwrap().insert("a-drop".into(), ("s-drop".into(), "wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into()));
        state.approvals.lock().unwrap().insert("a-keep".into(), ("s-keep".into(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()));
        drop_grant_bindings(&state, "wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
        let sessions = state.sessions.lock().unwrap();
        assert!(sessions.contains_key("s-keep"));
        assert!(!sessions.contains_key("s-drop"));
        drop(sessions);
        let approvals = state.approvals.lock().unwrap();
        assert!(approvals.contains_key("a-keep"));
        assert!(!approvals.contains_key("a-drop"));
    }

    #[test]
    fn approval_events_track_ownership_and_prune() {
        let state = AppState::new();
        state.sessions.lock().unwrap().insert("s-1".into(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into());
        // Unbound sessions never record approvals.
        snoop_bridge_event(&state, &json!({ "type": "event", "event": "approval", "payload": { "approvalId": "a-x", "sessionId": "s-ghost" } }));
        assert!(state.approvals.lock().unwrap().is_empty());
        // Bound sessions record; resolution prunes.
        snoop_bridge_event(&state, &json!({ "type": "event", "event": "approval", "payload": { "approvalId": "a-1", "sessionId": "s-1" } }));
        assert_eq!(state.approvals.lock().unwrap().get("a-1"), Some(&("s-1".to_string(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string())));
        snoop_bridge_event(&state, &json!({ "type": "event", "event": "approvalResolved", "payload": { "approvalId": "a-1", "sessionId": "s-1" } }));
        assert!(state.approvals.lock().unwrap().is_empty());
        // Turn end prunes the whole session; host death clears everything.
        snoop_bridge_event(&state, &json!({ "type": "event", "event": "approval", "payload": { "approvalId": "a-2", "sessionId": "s-1" } }));
        snoop_bridge_event(&state, &json!({ "type": "event", "event": "turnCompleted", "payload": { "sessionId": "s-1", "turnId": "t" } }));
        assert!(state.approvals.lock().unwrap().is_empty());
        snoop_bridge_event(&state, &json!({ "type": "event", "event": "approval", "payload": { "approvalId": "a-3", "sessionId": "s-1" } }));
        snoop_bridge_event(&state, &json!({ "type": "event", "event": "hostExit", "payload": {} }));
        assert!(state.approvals.lock().unwrap().is_empty());
        // Malformed events never panic.
        snoop_bridge_event(&state, &json!({ "type": "event" }));
        snoop_bridge_event(&state, &json!({ "id": "x", "ok": true }));
    }

    #[test]
    fn duplicate_in_flight_ids_are_rejected() {
        let state = AppState::new();
        assert!(track_pending(&state, "dup", "listSessions", None).is_ok());
        assert!(track_pending(&state, "dup", "startSession", None).is_err());
    }

    #[test]
    fn the_session_binding_table_is_capped() {
        // `listSessions` is repeatable and a renderer can page it for the whole
        // app lifetime, so the binding table needs the same ceiling `pending` has.
        // Bindings are re-learned on the next listing, so dropping the oldest is safe.
        let state = AppState::new();
        for index in 0..(MAX_SESSION_BINDINGS + 50) {
            bind_sessions(&state, vec![format!("s-{index}")], "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        }
        let sessions = state.sessions.lock().unwrap();
        assert_eq!(sessions.len(), MAX_SESSION_BINDINGS);
        assert!(!sessions.contains_key("s-0"), "oldest binding is evicted first");
        assert!(!sessions.contains_key("s-49"), "first 50 bindings are evicted");
        assert!(sessions.contains_key("s-50"), "51st binding is kept");
        assert!(sessions.contains_key(&format!("s-{}", MAX_SESSION_BINDINGS + 49)), "newest binding is never evicted by its own insert");
    }

    #[test]
    fn the_security_audit_log_refuses_forged_columns() {
        // The log is TSV. A renderer-chosen id carrying a tab must not be able
        // to append columns to an approval decision.
        let safe = redact_log_detail("approval a-1\tchoice\tfake")
            .replace(['\n', '\r', '\t'], " ")
            .chars()
            .map(|ch| {
                if ch.is_control() {
                    ' '
                } else {
                    ch
                }
            })
            .collect::<String>();
        assert!(!safe.contains('\t'), "tabs must not survive into the audit log");
        assert!(!safe.contains('\n'));
        assert!(safe.starts_with("approval a-1 choice fake"));
    }

    #[test]
    fn rotate_if_large_rotates_at_limit_but_not_below_it() {
        let dir = LogTestDir::new("rotate");
        let path = dir.file("glitter.log");
        let previous = dir.file("glitter.previous.log");

        std::fs::write(&path, b"12345678").expect("write log");
        rotate_if_large(&path, 8).expect("rotate at limit");
        assert_eq!(std::fs::read(&previous).expect("read rotated log"), b"12345678");
        assert!(!path.exists());

        std::fs::remove_file(&previous).expect("remove rotated log");
        std::fs::write(&path, b"1234567").expect("write small log");
        rotate_if_large(&path, 8).expect("keep log below limit");
        assert_eq!(std::fs::read(&path).expect("read small log"), b"1234567");
        assert!(!previous.exists());
    }

    #[test]
    fn append_audit_line_rotates_and_writes_one_redacted_tsv_line() {
        let dir = LogTestDir::new("audit");
        let path = dir.file("security-audit.log");
        let previous = dir.file("security-audit.previous.log");

        std::fs::write(&path, vec![b'x'; APP_LOG_LIMIT as usize + 1]).expect("write large audit log");
        append_audit_line(&path, "approval\tstripe sk_live_CANARYabcdefghijklmnop\nforged").expect("append audit line");

        let old = std::fs::read(&previous).expect("read rotated audit log");
        assert_eq!(old.len(), APP_LOG_LIMIT as usize + 1);
        let contents = std::fs::read_to_string(&path).expect("read audit line");
        assert_eq!(contents.lines().count(), 1);
        assert_eq!(contents.split('\t').count(), 2);
        assert!(contents.ends_with("\t[redacted sensitive fields]\n"));
        assert!(!contents.contains("CANARY"));
        assert!(!contents.contains("forged"));
    }

    #[test]
    fn append_audit_line_bounds_a_single_line_past_the_rotation_limit() {
        let dir = LogTestDir::new("audit-bound");
        let path = dir.file("security-audit.log");
        let huge = "x".repeat(4 * 1024 * 1024);
        append_audit_line(&path, &huge).expect("append oversized audit line");
        let contents = std::fs::read_to_string(&path).expect("read bounded audit log");
        assert!(contents.len() <= 8_192 + 32, "one line is bounded: {} bytes", contents.len());
        assert_eq!(contents.lines().count(), 1);
    }

    #[test]
    fn concurrent_app_log_writes_are_complete_tsv_lines() {
        let dir = LogTestDir::new("concurrent");
        let path = dir.file("glitter.log");

        std::thread::scope(|scope| {
            for worker in 0..8 {
                let path = &path;
                scope.spawn(move || {
                    for line in 0..200 {
                        append_log_line(path, "info", "test.concurrent", &format!("{worker}-{line}")).expect("append app log");
                    }
                });
            }
        });

        let contents = std::fs::read_to_string(&path).expect("read concurrent log");
        let lines: Vec<&str> = contents.lines().collect();
        assert_eq!(lines.len(), 1600);
        for line in lines {
            let fields: Vec<&str> = line.split('\t').collect();
            assert_eq!(fields.len(), 4);
            assert!(fields[0].parse::<u128>().is_ok());
            assert_eq!(fields[1], "info");
            assert_eq!(fields[2], "test.concurrent");
        }
    }

    #[test]
    fn grant_ids_are_never_logged_whole() {
        // A grant id is a capability handle: anything reading the system log
        // must not be able to harvest a working one.
        let id = "wg-1234567890abcdef1234567890abcdef123";
        assert_eq!(grant_tag(id), "wg-123456789");
        assert!(grant_tag(id).len() < id.len());
    }

    #[test]
    fn the_pending_table_is_actually_capped() {
        let state = AppState::new();
        for index in 0..MAX_PENDING_CALLS {
            track_pending(&state, &format!("call-{index}"), "listSessions", None).expect("track");
        }
        // The table is full with fresh entries: more calls are refused.
        assert!(track_pending(&state, "call-extra", "listSessions", None).is_err());
    }

    #[test]
    fn fork_responses_bind_to_the_source_grant() {
        let state = AppState::new();
        let grant = mint_grant_id();
        state.grants.lock().unwrap().insert(grant.clone(), PathBuf::from("/tmp"));
        state.sessions.lock().unwrap().insert("s-src".into(), grant.clone());
        assert!(binds_sessions("forkSession"), "a fork's response must be tracked so its id gets bound");
        track_pending(&state, "call-fork", "forkSession", Some(grant.clone())).expect("track");
        snoop_bridge_response(&state, &json!({ "id": "call-fork", "ok": true, "result": { "sessionId": "s-fork" } }));
        assert_eq!(state.sessions.lock().unwrap().get("s-fork"), Some(&grant));
    }

    #[test]
    fn close_session_is_a_known_session_scoped_verb() {
        // Every bridge verb needs an allowlist entry and a typed DTO; a
        // session-scoped one must also be bound to a live grant before it
        // reaches the bridge, or a renderer could close another workspace's
        // session.
        assert!(BRIDGE_METHODS.contains(&"closeSession"));
        assert!(BRIDGE_METHODS.contains(&"deleteSession"));
        assert!(BRIDGE_METHODS.contains(&"exportSession"));
        assert!(BRIDGE_METHODS.contains(&"sessionHistory"));
        assert!(BRIDGE_METHODS.contains(&"forkSession"));
        let state = AppState::new();
        let id = mint_grant_id();
        state.grants.lock().unwrap().insert(id.clone(), PathBuf::from("/tmp"));
        if let Ok(mut sessions) = state.sessions.lock() {
            sessions.insert("s-live".into(), id.clone());
        }
        assert!(require_session(&state, "s-live").is_ok());
        assert!(require_session(&state, "s-ghost").is_err());
    }

    #[test]
    fn unbound_sessions_are_rejected() {
        let state = AppState::new();
        assert!(require_session(&state, "nope-missing").is_err());
        assert!(require_session(&state, "").is_err());
        state.sessions.lock().unwrap().insert("s-bound".into(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into());
        assert!(require_session(&state, "s-bound").is_ok());
    }

    #[test]
    fn bridge_responses_bind_sessions_to_the_calling_grant() {
        let state = AppState::new();
        let grant = mint_grant_id();
        state.grants.lock().unwrap().insert(grant.clone(), PathBuf::from("/tmp"));
        track_pending(&state, "call-1", "startSession", Some(grant.clone())).expect("track");
        track_pending(&state, "call-2", "listSessions", Some(grant.clone())).expect("track");
        snoop_bridge_response(&state, &json!({ "id": "call-1", "ok": true, "result": { "sessionId": "s-new" } }));
        snoop_bridge_response(&state, &json!({ "id": "call-2", "ok": true, "result": { "sessions": [{ "sessionId": "s-a" }, { "sessionId": "s-b" }] } }));
        let sessions = state.sessions.lock().unwrap();
        assert_eq!(sessions.get("s-new"), Some(&grant));
        assert_eq!(sessions.get("s-a"), Some(&grant));
        assert_eq!(sessions.get("s-b"), Some(&grant));
        assert!(state.pending.lock().unwrap().is_empty(), "attribution is single-shot");
    }

    #[test]
    fn list_sessions_rows_from_another_workspace_do_not_bind() {
        let state = AppState::new();
        let grant = mint_grant_id();
        let scratch = std::env::temp_dir().join(format!("muse-snoop-{}", std::process::id()));
        let mine = scratch.join("mine");
        let other = scratch.join("other");
        std::fs::create_dir_all(&mine).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let mine_canon = mine.canonicalize().unwrap();
        let other_canon = other.canonicalize().unwrap();
        state.grants.lock().unwrap().insert(grant.clone(), mine_canon.clone());
        track_pending(&state, "call-x", "listSessions", Some(grant.clone())).expect("track");
        snoop_bridge_response(
            &state,
            &json!({
                "id": "call-x", "ok": true,
                "result": { "sessions": [
                    { "sessionId": "s-in", "workspaceRoot": mine_canon.to_string_lossy() },
                    { "sessionId": "s-out", "workspaceRoot": other_canon.to_string_lossy() },
                    { "sessionId": "s-plain" }
                ] }
            }),
        );
        let sessions = state.sessions.lock().unwrap();
        assert_eq!(sessions.get("s-in"), Some(&grant), "a row naming this workspace binds");
        assert!(sessions.get("s-out").is_none(), "a row naming a foreign workspace never binds");
        assert_eq!(sessions.get("s-plain"), Some(&grant), "a row without a workspace binds to the listing's grant");
        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn snoop_binds_nothing_without_attribution_or_on_failure() {
        let state = AppState::new();
        let grant = mint_grant_id();
        state.grants.lock().unwrap().insert(grant.clone(), PathBuf::from("/tmp"));
        // Unknown call id: no binding.
        snoop_bridge_response(&state, &json!({ "id": "ghost", "ok": true, "result": { "sessionId": "s-ghost" } }));
        // Failed call: no binding.
        track_pending(&state, "call-9", "startSession", Some(grant.clone())).expect("track");
        snoop_bridge_response(&state, &json!({ "id": "call-9", "ok": false, "error": "denied" }));
        // Grant revoked before the response landed: no binding.
        track_pending(&state, "call-10", "startSession", Some("wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into())).expect("track");
        snoop_bridge_response(&state, &json!({ "id": "call-10", "ok": true, "result": { "sessionId": "s-revoked" } }));
        // Malformed lines never panic and bind nothing.
        snoop_bridge_response(&state, &json!({ "type": "event" }));
        snoop_bridge_response(&state, &json!({ "id": "call-9" }));
        assert!(state.sessions.lock().unwrap().is_empty());
    }

    /// How long the e2e test waits for its real bridge process. It returns as
    /// soon as the condition holds; the limit only has to cover a cold Node
    /// start on a busy CI runner, which took longer than 5 seconds there.
    const E2E_WAIT_MS: u64 = 30_000;

    fn wait_until(mut check: impl FnMut() -> bool, ms: u64) -> bool {
        let started = Instant::now();
        while started.elapsed() < Duration::from_millis(ms) {
            if check() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        check()
    }

    /// Native-shell e2e through `mock_app` + a real spawned bridge process
    /// (tests/fixtures/stub-bridge.mjs): the grant → session → approval →
    /// export → relaunch → crash-recovery flow the packaged app runs, minus
    /// the dialog gestures themselves. Skips when Node is absent.
    #[cfg(unix)]
    #[test]
    fn bounded_timeout_kills_descendants_that_ignore_term() {
        let dir = std::env::temp_dir().join(format!("muse-bounded-tree-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let pid_file = dir.join("pid");
        let ready_file = dir.join("ready");
        let script = r#"
/bin/sh -c 'trap "" TERM; echo $$ > "$1"; while :; do sleep 1; done' sh "$1" &
trap 'exit 0' TERM
echo ready > "$2"
while :; do sleep 1; done
"#;
        let mut cmd = std::process::Command::new("/bin/sh");
        cmd.arg("-c").arg(script).arg("sh").arg(&pid_file).arg(&ready_file);
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(run_bounded(cmd, "fixture", Duration::from_millis(1000)));
        });
        for _ in 0..100 {
            if ready_file.exists() && pid_file.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let outcome = rx.recv_timeout(Duration::from_secs(8));
        let pid = std::fs::read_to_string(&pid_file).expect("grandchild pid").trim().to_string();
        let mut dead = false;
        for _ in 0..60 {
            if !std::process::Command::new("kill").args(["-0", &pid]).output().is_ok_and(|output| output.status.success()) {
                dead = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = std::process::Command::new("kill").args(["-KILL", &pid]).output();
        let _ = std::fs::remove_dir_all(&dir);
        let error = outcome.expect("bounded command returned").expect_err("the command times out");
        assert!(error.contains("took too long"), "{error}");
        assert!(dead, "the stubborn descendant survived the timeout cleanup");
    }

    #[test]
    fn native_shell_e2e_grant_session_approval_relaunch() {
        if which::which("node").is_err() {
            eprintln!("skipping native e2e: node is not on PATH");
            return;
        }
        let pid = std::process::id();
        // Grants must never touch the user's real keyring entry in tests.
        let grants_account = format!("e2e-grants-{pid}");
        std::env::set_var("GLITTER_TEST_GRANTS_ACCOUNT", &grants_account);
        // Non-temp scratch dirs: exec validation rejects /tmp, and grant roots
        // must exist on disk.
        let scratch = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("e2e-{pid}"));
        let workspace = scratch.join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        // The fixture lives under this checkout's ignored target directory.
        // Give it its own repo so its files use normal workspace ignore rules.
        run_git(&workspace, &["init"]).unwrap();
        let stub = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../tests/fixtures/stub-bridge.mjs").canonicalize().unwrap();
        std::env::set_var("GLITTER_BRIDGE_SCRIPT", &stub);

        use tauri::Listener;
        let app = tauri::test::mock_app();
        let initial = AppState::new();
        initial.snapshots.lock().unwrap().open(scratch.join("snapshots")).unwrap();
        app.manage(initial);
        let handle = app.handle().clone();
        // The reader thread forwards every bridge line as a `bridge-line`
        // event; capture them to assert the response round-trip, not just
        // the request write.
        let lines = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));
        let sink = lines.clone();
        app.listen("bridge-line", move |event| {
            sink.lock().unwrap().push(event.payload().to_string());
        });
        let call = |id: &str, method: &str, params: Value| tauri::async_runtime::block_on(bridge_request(handle.clone(), id.to_string(), method.to_string(), params));
        let response_for = |lines: &Mutex<Vec<String>>, id: &str| -> Option<Value> {
            lines.lock().unwrap().iter().find_map(|line| {
                let value: Value = serde_json::from_str(line).ok()?;
                (value.get("id").and_then(Value::as_str) == Some(id)).then_some(value)
            })
        };

        // Grant minting: dedupe by canonical root; persisted via the test account.
        let canon = workspace.canonicalize().unwrap();
        let state = app.state::<AppState>();
        let grant = mint_grant(&state, canon.clone()).unwrap();
        let again = mint_grant(&state, canon.clone()).unwrap();
        assert_eq!(grant.grant_id, again.grant_id, "re-picking a root returns its grant");

        assert!(call("rules-ungranted", "harnessRules", json!({ "agentId": "harness", "grantId": "missing", "rules": [] })).is_err());
        assert!(call("rules-root", "harnessRules", json!({ "agentId": "harness", "workspaceRoot": "/etc", "rules": [] })).is_err());
        call("rules-scoped", "harnessRules", json!({ "agentId": "harness", "grantId": grant.grant_id, "rules": [{ "effect": "deny", "rule": "Edit(local.txt)" }] })).unwrap();
        assert!(wait_until(|| response_for(&lines, "rules-scoped").is_some(), E2E_WAIT_MS));
        assert_eq!(response_for(&lines, "rules-scoped").unwrap()["result"]["workspaceRoot"], canon.to_string_lossy().to_string());

        // A session call without a grant id is refused before the bridge.
        assert!(call("n0", "startSession", json!({})).is_err());

        // The grant-bound call injects workspaceRoot natively (the stub refuses
        // otherwise) and the response binds session -> grant via the snoop.
        call("r1", "startSession", json!({ "grantId": grant.grant_id })).unwrap();
        assert!(wait_until(|| state.sessions.lock().unwrap().get("s-1") == Some(&grant.grant_id), E2E_WAIT_MS), "session did not bind to the grant");
        assert!(wait_until(|| response_for(&lines, "r1").is_some(), E2E_WAIT_MS), "start response never arrived");
        assert_eq!(response_for(&lines, "r1").unwrap()["result"]["permissionWorkspaceRoot"], canon.to_string_lossy().to_string());

        // Export only follows a bound session, and native code supplies its root.
        assert!(call("export-nope", "exportSession", json!({ "sessionId": "s-nope" })).is_err());
        assert!(call("export-root", "exportSession", json!({ "sessionId": "s-1", "workspaceRoot": "/etc" })).is_err());
        call("export-ok", "exportSession", json!({ "sessionId": "s-1" })).unwrap();
        assert!(wait_until(|| response_for(&lines, "export-ok").is_some(), E2E_WAIT_MS), "export response never arrived");
        assert_eq!(response_for(&lines, "export-ok").unwrap()["result"]["workspaceRoot"], canon.to_string_lossy().to_string());

        // The stub's approval event binds approval -> (session, grant).
        assert!(wait_until(|| state.approvals.lock().unwrap().contains_key("a-1"), E2E_WAIT_MS), "approval never arrived");
        // A decision for the wrong session is refused natively; the owning
        // session's decision forwards to the bridge and back.
        assert!(call("r2", "decideApproval", json!({ "approvalId": "a-1", "sessionId": "s-other", "choiceId": "deny" })).is_err());
        call("r3", "decideApproval", json!({ "approvalId": "a-1", "sessionId": "s-1", "choiceId": "deny" })).unwrap();
        assert!(wait_until(|| response_for(&lines, "r3").is_some(), E2E_WAIT_MS), "decideApproval response never arrived");
        assert_eq!(response_for(&lines, "r3").unwrap().get("result").unwrap().get("decided").unwrap(), "deny");

        // Bound session verbs forward; unbound sessions fail closed.
        std::fs::write(canon.join("checkpoint.txt"), b"user edit\n").unwrap();
        call("r4", "sendTurn", json!({ "sessionId": "s-1", "text": "checkpoint test" })).unwrap();
        call("r5", "cancelTurn", json!({ "sessionId": "s-1" })).unwrap();
        assert!(call("r6", "sendTurn", json!({ "sessionId": "s-nope", "text": "x" })).is_err());
        assert!(wait_until(|| response_for(&lines, "r4").is_some() && response_for(&lines, "r5").is_some(), E2E_WAIT_MS), "turn responses never arrived");
        let saved = tauri::async_runtime::block_on(turn_snapshots(handle.clone(), grant.grant_id.clone(), "s-1".into())).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].state, "ready");
        assert_eq!(saved[0].files, ["checkpoint.txt"]);
        let last_request = || GitReviewRequest {
            scope: ReviewScope::LastTurn,
            base: None,
            session_id: Some("s-1".into()),
            snapshot_id: Some(saved[0].snapshot_id.clone()),
        };
        let reviewed = tauri::async_runtime::block_on(git_review(handle.clone(), grant.grant_id.clone(), last_request())).unwrap();
        assert!(reviewed.diff.contains("-user edit\n+agent edit"));
        assert_eq!(reviewed.files[0].path, "checkpoint.txt");
        assert!(tauri::async_runtime::block_on(git_review(handle.clone(), "ungranted".into(), review_request(ReviewScope::Staged, None))).is_err());
        let wrong_thread = GitReviewRequest {
            scope: ReviewScope::LastTurn,
            base: None,
            session_id: Some("s-nope".into()),
            snapshot_id: Some(saved[0].snapshot_id.clone()),
        };
        assert!(tauri::async_runtime::block_on(git_review(handle.clone(), grant.grant_id.clone(), wrong_thread)).is_err());
        let restored = tauri::async_runtime::block_on(turn_snapshot_restore(handle.clone(), grant.grant_id.clone(), "s-1".into(), saved[0].snapshot_id.clone(), false)).unwrap();
        assert!(restored.conflicts.is_empty());
        assert_eq!(restored.snapshot.state, "undone");
        assert_eq!(std::fs::read(canon.join("checkpoint.txt")).unwrap(), b"user edit\n");
        assert_eq!(tauri::async_runtime::block_on(git_review(handle.clone(), grant.grant_id.clone(), last_request())).unwrap().diff, reviewed.diff);
        assert!(tauri::async_runtime::block_on(turn_snapshot_restore(handle.clone(), grant.grant_id.clone(), "s-nope".into(), saved[0].snapshot_id.clone(), true)).is_err());
        tauri::async_runtime::block_on(turn_snapshot_restore(handle.clone(), grant.grant_id.clone(), "s-1".into(), saved[0].snapshot_id.clone(), true)).unwrap();
        assert_eq!(std::fs::read(canon.join("checkpoint.txt")).unwrap(), b"agent edit\n");

        // Relaunch: grants reload from the persisted blob; live session
        // bindings do not survive a restart.
        let restored = parse_grants(&render_grants(&state.grants.lock().unwrap()).unwrap());
        let relaunched = AppState::new();
        relaunched.grants.lock().unwrap().extend(restored);
        assert!(grant_root(&relaunched, &grant.grant_id).is_ok());
        assert!(require_session(&relaunched, "s-1").is_err());

        // Bridge crash: the next request respawns the stub and succeeds.
        {
            let mut guard = state.bridge.lock().unwrap();
            let bridge = guard.as_mut().unwrap();
            let _ = bridge.child.kill();
            let _ = bridge.child.wait();
        }
        call("r9", "ping", json!({})).unwrap();
        assert!(wait_until(|| response_for(&lines, "r9").and_then(|v| v.get("result").and_then(|r| r.get("pong")).cloned()) == Some(json!(true)), E2E_WAIT_MS), "ping after respawn never returned");

        // Teardown: stop the bridge, drop the test keychain entry, scratch dirs.
        if let Some(bridge) = state.bridge.lock().unwrap().as_mut() {
            let _ = bridge.child.kill();
            let _ = bridge.child.wait();
        }
        #[cfg(target_os = "macos")]
        {
            let _ = keyring::Entry::new(credentials::SERVICE, &grants_account).map(|e| e.delete_credential());
        }
        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_shell_captures_and_rewinds_an_approved_delegated_step() {
        use tauri::Listener;

        struct Scratch(PathBuf);
        impl Drop for Scratch {
            fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
        }
        struct StopBridge<'a>(&'a AppState);
        impl Drop for StopBridge<'_> {
            fn drop(&mut self) {
                let bridge = self.0.bridge.lock().ok().and_then(|mut slot| slot.take());
                if let Some(Bridge { mut child, stdin }) = bridge {
                    drop(stdin);
                    if !wait_until(|| child.try_wait().is_ok_and(|status| status.is_some()), 3_000) {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        }

        let node = which::which("node").expect("Node is required for the native bridge fixture");
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..").canonicalize().unwrap();
        let script = repo.join("packages/glitter-harness/dist/index.js");
        assert!(script.is_file(), "Run npm run build:bridge first.");
        let scratch = std::env::temp_dir().join(format!("glitter-delegated-step-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&scratch).unwrap();
        let scratch = Scratch(scratch);
        let workspace = scratch.0.join("workspace");
        let home = scratch.0.join("home");
        std::fs::create_dir(&workspace).unwrap();
        std::fs::create_dir(&home).unwrap();
        let workspace = workspace.canonicalize().unwrap();
        run_git(&workspace, &["init", "-q"]).unwrap();

        let app = tauri::test::mock_app();
        let initial = AppState::new();
        let grant = mint_grant_id();
        initial.grants.lock().unwrap().insert(grant.clone(), workspace.clone());
        initial.snapshots.lock().unwrap().open(scratch.0.join("snapshots")).unwrap();
        app.manage(initial);
        let handle = app.handle().clone();
        let state = app.state::<AppState>();
        let _stop = StopBridge(&state);
        let lines = std::sync::Arc::new(Mutex::new(Vec::<Value>::new()));
        let sink = lines.clone();
        app.listen("bridge-line", move |event| {
            sink.lock().unwrap().push(serde_json::from_str(event.payload()).unwrap());
        });
        // Only the provider is scripted. The bridge's private checkpoint event
        // goes through the production native reader and receives the real ack.
        let child = Command::new(node)
            .arg(repo.join("tests/fixtures/delegated-approval-native-bridge.mjs")).arg(script)
            .current_dir(&workspace).env_clear().env("PATH", "/usr/bin:/bin")
            .env("HOME", &home).env("GLITTER_HARNESS_DIR", home.join("harness"))
            .env("GLITTER_SNAPSHOT_BARRIER", "1")
            .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped())
            .spawn().unwrap();
        *state.bridge.lock().unwrap() = Some(spawn_bridge_stdio(child, &handle).unwrap());

        let receive = |label: &str, matches: &dyn Fn(&Value) -> bool| {
            let mut matched = None;
            assert!(wait_until(|| {
                let traffic = lines.lock().unwrap();
                matched = traffic.iter().find(|frame| matches(frame)).cloned();
                matched.is_some()
            }, E2E_WAIT_MS), "no {label}: {:?}", lines.lock().unwrap());
            matched.unwrap()
        };
        let request = |id: &str, method: &str, params: Value| {
            tauri::async_runtime::block_on(bridge_request(handle.clone(), id.into(), method.into(), params)).unwrap();
            let reply = receive(id, &|frame| frame["id"] == id);
            assert_eq!(reply["ok"], true, "{method}: {reply}");
            reply["result"].clone()
        };
        let started = request("start", "startSession", json!({
            "grantId": grant, "modelId": "custom-1/claude-fixture", "approvalMode": "promptUnmatched"
        }));
        let session = started["sessionId"].as_str().unwrap();
        for (index, (file, choice)) in [("allowed.txt", "allow-once"), ("denied.txt", "deny")].into_iter().enumerate() {
            let result = request(&format!("turn-{index}"), "sendTurn", json!({ "sessionId": session, "text": format!("Delegate writing {file}.") }));
            let turn = result["turnId"].as_str().unwrap();
            let approval = receive("parent approval or terminal", &|frame| {
                matches!(frame["event"].as_str(), Some("approval" | "turnCompleted")) && frame["payload"]["turnId"] == turn
            });
            assert_eq!(approval["event"], "approval", "{approval}");
            let approval = &approval["payload"];
            assert_eq!(approval["sessionId"], session);
            assert_eq!(approval["toolName"], "bash");
            assert_eq!(approval["delegatedTask"], format!("Write {file}"));
            let choices: Vec<_> = approval["availableChoices"].as_array().unwrap().iter().map(|row| row["choiceId"].as_str().unwrap()).collect();
            assert_eq!(choices, ["allow-once", "deny"]);
            let marker = workspace.join(file);
            assert!(!marker.exists(), "shell ran before the parent decided");
            request(&format!("decision-{index}"), "decideApproval", json!({ "sessionId": session, "approvalId": approval["approvalId"], "choiceId": choice }));
            let done = receive("turn completion", &|frame| frame["event"] == "turnCompleted" && frame["payload"]["turnId"] == turn);
            assert_eq!(done["payload"]["outcome"]["params"]["terminal"], "completed", "{done}");

            let snapshots = tauri::async_runtime::block_on(turn_snapshots(handle.clone(), grant.clone(), session.into())).unwrap();
            let turn_snapshot = snapshots.iter().find(|snap| snap.turn_id.as_deref() == Some(turn)).expect("native turn snapshot");
            assert_eq!(turn_snapshot.state, "ready", "{turn_snapshot:?}");
            let suffix = format!(":tool:bash-{index}");
            let shell_step = turn_snapshot.steps.iter().find(|step| step.item_id.ends_with(&suffix));
            if choice == "deny" {
                assert!(shell_step.is_none(), "a denied shell must not capture a step");
                assert!(turn_snapshot.files.is_empty());
                assert!(!marker.exists());
            } else {
                assert_eq!(std::fs::read(&marker).unwrap(), b"checked");
                assert_eq!(turn_snapshot.files, [file]);
                let step = shell_step.expect("native checkpoint for the delegated shell");
                assert_eq!(step.state, "ready");
                let receipt = receive("child receipt", &|frame| {
                    frame["event"] == "item" && frame["payload"]["sessionId"] == session
                        && frame["payload"]["item"]["kind"] == "subagent" && frame["payload"]["item"]["turnId"] == turn
                });
                let child = receipt["payload"]["item"]["childSessionId"].as_str().unwrap();
                assert!(step.item_id.starts_with(&format!("{child}:")), "the checkpoint names the child's tool item");
                let restored = tauri::async_runtime::block_on(turn_snapshot_rewind_step(handle.clone(), grant.clone(), session.into(), turn_snapshot.snapshot_id.clone(), step.item_id.clone())).unwrap();
                assert!(restored.conflicts.is_empty());
                assert!(!marker.exists(), "rewind must restore the pre-shell state");
            }
        }
    }

    #[test]
    fn read_workspace_file_is_bounded_and_confined_to_the_grant() {
        let (_state, _grant, dir) = fixture_repo("viewer");
        let root = dir.canonicalize().expect("canon");
        std::fs::create_dir_all(root.join("src")).expect("fixture");
        std::fs::write(root.join("src/app.ts"), "export const a = 1;\n").expect("fixture");
        std::fs::write(root.join("blob.bin"), [0u8, 159, 146, 150]).expect("fixture");
        std::fs::write(root.join("big.txt"), "é".repeat(FILE_VIEW_LIMIT as usize)).expect("fixture");
        let outside = root.parent().expect("parent").join(format!("muse-viewer-secret-{}", uuid::Uuid::new_v4().simple()));
        std::fs::write(&outside, "secret\n").expect("fixture");

        let file = read_workspace_file_at(&root, "src/app.ts").expect("read");
        assert_eq!(file.content.as_deref(), Some("export const a = 1;\n"));
        assert!(!file.truncated && file.skipped.is_none() && file.size == 20);

        let binary = read_workspace_file_at(&root, "blob.bin").expect("read");
        assert!(binary.content.is_none() && binary.skipped.as_deref() == Some("binary"));

        let big = read_workspace_file_at(&root, "big.txt").expect("read");
        let shown = big.content.expect("text");
        assert!(big.truncated && shown.len() <= FILE_VIEW_LIMIT as usize && shown.chars().all(|ch| ch == 'é'), "a cut never leaves a broken character");

        for path in ["", "../x", "/etc/passwd", "src/../../x", ".git/config", "src/.GIT/config", "src", "missing.txt", "a\0b"] {
            assert!(read_workspace_file_at(&root, path).is_err(), "{path:?}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("link.txt")).expect("symlink");
            std::os::unix::fs::symlink(root.join(".git"), root.join("meta")).expect("symlink");
            assert!(read_workspace_file_at(&root, "link.txt").unwrap_err().contains("limited to the current workspace"));
            assert!(read_workspace_file_at(&root, "meta/config").is_err(), "a symlink cannot reach git metadata");
        }
        let _ = std::fs::remove_file(&outside);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_branches_list_and_switch_with_validated_names() {
        let (_state, _grant, dir) = fixture_repo("branches");
        std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
        commit_all(&dir, "base");
        let first = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();
        git_switch_at(&dir, "feature/login", true).expect("create");
        let listed = git_branches_at(&dir).expect("list");
        assert_eq!(listed.iter().find(|branch| branch.current).map(|branch| branch.name.as_str()), Some("feature/login"));
        assert!(listed.iter().any(|branch| branch.name == first && !branch.current));

        // Uncommitted work comes along when it does not conflict.
        std::fs::write(dir.join("draft.txt"), "wip\n").expect("edit");
        git_switch_at(&dir, &first, false).expect("switch back");
        assert_eq!(std::fs::read_to_string(dir.join("draft.txt")).expect("kept"), "wip\n");

        assert!(git_switch_at(&dir, "feature/login", true).unwrap_err().contains("already exists"));
        assert!(git_switch_at(&dir, "nope", false).unwrap_err().contains("no local branch"));
        for name in ["", "-b", "--orphan", "a b", "a..b", "x\ny", "refs/heads/@{-1}", "HEAD~1"] {
            assert!(git_switch_at(&dir, name, true).is_err(), "{name:?}");
            assert!(git_switch_at(&dir, name, false).is_err(), "{name:?}");
        }

        // A conflicting uncommitted edit blocks the switch and is left intact.
        git_switch_at(&dir, "feature/login", false).expect("switch");
        std::fs::write(dir.join("a.txt"), "feature\n").expect("edit");
        commit_all(&dir, "feature edit");
        git_switch_at(&dir, &first, false).expect("switch");
        std::fs::write(dir.join("a.txt"), "local edit\n").expect("edit");
        assert!(git_switch_at(&dir, "feature/login", false).unwrap_err().contains("would be overwritten"));
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).expect("kept"), "local edit\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_commit_can_include_unstaged_and_new_files_without_leaving_the_grant() {
        let (_state, _grant, dir) = fixture_repo("commit-include");
        std::fs::write(dir.join(".gitignore"), "ignored.txt\n").unwrap();
        std::fs::write(dir.join("tracked.txt"), "base\n").unwrap();
        commit_all(&dir, "base");
        std::fs::write(dir.join("staged.txt"), "staged\n").unwrap();
        run_git(&dir, &["add", "staged.txt"]).unwrap();
        std::fs::write(dir.join("tracked.txt"), "working\n").unwrap();
        std::fs::write(dir.join("new.txt"), "new\n").unwrap();
        std::fs::write(dir.join("ignored.txt"), "ignored\n").unwrap();

        let staged = git_commit_at(&dir, "staged only", false).expect("staged commit");
        assert!(staged.dirty);
        assert!(staged.files.iter().any(|file| file.path == "tracked.txt" && file.status == " M"));
        assert!(staged.files.iter().any(|file| file.path == "new.txt" && file.status == "??"));
        assert!(!staged.files.iter().any(|file| file.path == "staged.txt" || file.path == "ignored.txt"));
        assert_eq!(run_git(&dir, &["show", "HEAD:tracked.txt"]).unwrap(), "base\n");
        assert_eq!(run_git(&dir, &["show", "HEAD:staged.txt"]).unwrap(), "staged\n");

        let complete = git_commit_at(&dir, "include all\n\nWith a body.", true).expect("include unstaged");
        assert!(!complete.dirty);
        assert!(complete.files.is_empty());
        assert_eq!(run_git(&dir, &["show", "HEAD:tracked.txt"]).unwrap(), "working\n");
        assert_eq!(run_git(&dir, &["show", "HEAD:new.txt"]).unwrap(), "new\n");
        assert_eq!(run_git(&dir, &["log", "-1", "--format=%B"]).unwrap().trim_end(), "include all\n\nWith a body.");
        assert!(!run_git(&dir, &["ls-tree", "-r", "--name-only", "HEAD"]).unwrap().lines().any(|path| path == "ignored.txt"));

        std::fs::create_dir_all(dir.join("scoped")).unwrap();
        std::fs::write(dir.join("scoped/inside.txt"), "inside\n").unwrap();
        std::fs::write(dir.join("outside-loose.txt"), "must stay unstaged\n").unwrap();
        let scoped = git_commit_at(&dir.join("scoped"), "scoped only", true).expect("subfolder grant");
        assert!(scoped.files.is_empty());
        assert_eq!(run_git(&dir, &["show", "HEAD:scoped/inside.txt"]).unwrap(), "inside\n");
        assert!(!run_git(&dir, &["ls-tree", "-r", "--name-only", "HEAD"]).unwrap().lines().any(|path| path == "outside-loose.txt"));
        assert!(git_snapshot_for(&dir).unwrap().files.iter().any(|file| file.path == "outside-loose.txt" && file.status == "??"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_conflict_markers_are_refused_and_abort_restores_the_pre_merge_state() {
        let (_state, _grant, dir) = fixture_repo("conflict-abort");
        std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        commit_all(&dir, "base");
        let default_branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).unwrap().trim().to_string();
        run_git(&dir, &["checkout", "-q", "-b", "side"]).unwrap();
        std::fs::write(dir.join("a.txt"), "one side\ntwo\nthree\n").unwrap();
        commit_all(&dir, "side change");
        run_git(&dir, &["checkout", "-q", &default_branch]).unwrap();
        std::fs::write(dir.join("a.txt"), "one main\ntwo\nthree\n").unwrap();
        commit_all(&dir, "main change");
        // A conflicting merge exits non-zero; run_git surfaces that as Err.
        assert!(run_git(&dir, &["merge", "side"]).is_err(), "the merge conflicts");
        assert!(std::fs::read_to_string(dir.join("a.txt")).unwrap().contains("<<<<<<<"), "markers are in the worktree");

        let snapshot = git_snapshot_for(&dir).expect("snapshot in conflict");
        assert_eq!(snapshot.operation.as_deref(), Some("merge"));
        assert_eq!(snapshot.conflicted, vec!["a.txt".to_string()]);

        // Committing staged or including unstaged both refuse, index intact.
        let refused = git_commit_at(&dir, "should not land", false).expect_err("marker commit refused");
        assert!(refused.contains("conflict"), "refusal names the conflict: {refused}");
        let refused_all = git_commit_at(&dir, "should not land", true).expect_err("marker commit-all refused");
        assert!(refused_all.contains("conflict"), "refusal names the conflict: {refused_all}");

        let restored = git_abort_operation_at(&dir).expect("abort");
        assert!(restored.operation.is_none());
        assert!(restored.conflicted.is_empty());
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one main\ntwo\nthree\n");
        assert!(git_abort_operation_at(&dir).is_err(), "nothing left to abort");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_resolve_conflict_rewrites_the_chosen_side_and_stages_when_clear() {
        let (_state, _grant, dir) = fixture_repo("conflict-resolve");
        std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        commit_all(&dir, "base");
        let default_branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).unwrap().trim().to_string();
        run_git(&dir, &["checkout", "-q", "-b", "side"]).unwrap();
        std::fs::write(dir.join("a.txt"), "one side\ntwo\nthree\n").unwrap();
        commit_all(&dir, "side change");
        run_git(&dir, &["checkout", "-q", &default_branch]).unwrap();
        std::fs::write(dir.join("a.txt"), "one main\ntwo\nthree\n").unwrap();
        commit_all(&dir, "main change");
        assert!(run_git(&dir, &["merge", "side"]).is_err(), "the merge conflicts");

        assert!(git_resolve_conflict_at(&dir, "a.txt", 0, "sideways").is_err(), "unknown choice refused");
        assert!(git_resolve_conflict_at(&dir, "a.txt", 9, "ours").is_err(), "missing hunk refused");

        let resolved = git_resolve_conflict_at(&dir, "a.txt", 0, "ours").expect("resolve ours");
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one main\ntwo\nthree\n");
        assert!(resolved.conflicted.is_empty(), "a fully resolved file clears and stages");
        assert_eq!(resolved.operation.as_deref(), Some("merge"), "the merge itself is still open");

        // Undo-friendly: re-conflict by aborting, then take theirs + both on a fresh merge.
        git_abort_operation_at(&dir).expect("abort");
        assert!(run_git(&dir, &["merge", "side"]).is_err());
        let both = git_resolve_conflict_at(&dir, "a.txt", 0, "both").expect("resolve both");
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one main\none side\ntwo\nthree\n");
        assert!(both.conflicted.is_empty());
        git_abort_operation_at(&dir).expect("abort again");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn conflict_marker_scan_ignores_a_lone_base_section() {
        assert!(has_conflict_markers("<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n"));
        assert!(has_conflict_markers("text\n<<<<<<< ours\nx\n||||||| base\ny\n=======\nz\n>>>>>>> theirs\n"));
        assert!(!has_conflict_markers("plain text\nno markers here\n"));
        assert!(!has_conflict_markers("||||||| base\nnot inside a hunk\n"));
        assert!(!has_conflict_markers(">>>>>>> orphan closer\n=======\n"));
        assert!(!has_conflict_markers("  <<<<<<< indented is not a marker\n"));
    }

    #[test]
    fn git_graph_is_scoped_bounded_and_handles_unborn_history() {
        let (_state, _grant, dir) = fixture_repo("graph");
        let empty = git_graph_at(&dir).expect("unborn graph");
        assert!(empty.graph.is_empty());
        assert!(!empty.truncated);
        std::fs::create_dir_all(dir.join("allowed")).unwrap();
        std::fs::create_dir_all(dir.join("outside")).unwrap();
        std::fs::write(dir.join("allowed/base.txt"), "base\n").unwrap();
        std::fs::write(dir.join("outside/secret.txt"), "secret\n").unwrap();
        commit_all(&dir, "base allowed");
        run_git(&dir, &["branch", "feature"]).unwrap();
        let default_branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).unwrap().trim().to_string();
        run_git(&dir, &["checkout", "-q", "feature"]).unwrap();
        std::fs::write(dir.join("allowed/feature.txt"), "feature\n").unwrap();
        commit_all(&dir, "allowed feature");
        run_git(&dir, &["checkout", "-q", &default_branch]).unwrap();
        std::fs::write(dir.join("outside/other.txt"), "other\n").unwrap();
        commit_all(&dir, "outside secret");
        run_git(&dir, &["merge", "--no-ff", "-m", "merge allowed", "feature"]).unwrap();

        let root = git_graph_at(&dir).expect("root graph");
        assert!(root.graph.contains("merge allowed"));
        assert!(root.graph.contains("outside secret"));
        assert!(root.graph.contains('|'));
        let scoped = git_graph_at(&dir.join("allowed")).expect("scoped graph");
        assert!(scoped.graph.contains("allowed feature"));
        assert!(!scoped.graph.contains("outside secret"));
        assert!(!scoped.graph.contains("secret.txt"));

        for index in 0..=GIT_GRAPH_COMMITS {
            std::fs::write(dir.join("history.txt"), format!("{index}\n")).unwrap();
            run_git(&dir, &["add", "history.txt"]).unwrap();
            run_git(&dir, &["commit", "-qm", &format!("history {index}")]).unwrap();
        }
        let capped = git_graph_at(&dir).expect("capped graph");
        assert!(capped.truncated);
        assert!(capped.graph.len() <= GIT_GRAPH_BYTES);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_push_publishes_a_new_branch_and_reports_what_blocks_it() {
        let (_state, _grant, dir) = fixture_repo("push");
        std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
        commit_all(&dir, "base");
        assert!(git_push_at(&dir).unwrap_err().contains("no remote"));
        let remote = std::env::temp_dir().join(format!("muse-push-remote-{}.git", uuid::Uuid::new_v4().simple()));
        run_git(&dir, &["init", "-q", "--bare", &remote.to_string_lossy()]).expect("bare");
        run_git(&dir, &["remote", "add", "origin", &remote.to_string_lossy()]).expect("remote");
        let branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();
        let pushed = git_push_at(&dir).expect("push");
        assert_eq!((pushed.branch.as_str(), pushed.remote.as_str()), (branch.as_str(), "origin"));
        assert_eq!(run_git(&dir, &["rev-parse", "HEAD"]).expect("head"), run_git(&remote, &["rev-parse", &branch]).expect("remote head"));
        // A second push follows the upstream the first one set.
        std::fs::write(dir.join("a.txt"), "two\n").expect("edit");
        commit_all(&dir, "more");
        git_push_at(&dir).expect("push again");
        assert_eq!(run_git(&dir, &["rev-parse", "HEAD"]).expect("head"), run_git(&remote, &["rev-parse", &branch]).expect("remote head"));
        run_git(&dir, &["checkout", "-q", "--detach"]).expect("detach");
        assert!(git_push_at(&dir).unwrap_err().contains("detached"));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&remote);
    }

    #[cfg(unix)]
    #[test]
    fn workspace_git_actions_do_not_run_repository_hooks() {
        use std::os::unix::fs::PermissionsExt;

        let (_state, _grant, dir) = fixture_repo("untrusted-hooks");
        std::fs::write(dir.join("a.txt"), "base\n").expect("fixture");
        commit_all(&dir, "base");
        let branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();
        let unique = uuid::Uuid::new_v4().simple().to_string();
        let remote = std::env::temp_dir().join(format!("glitter-hooks-remote-{unique}.git"));
        let other = std::env::temp_dir().join(format!("glitter-hooks-other-{unique}"));
        let worktrees = std::env::temp_dir().join(format!("glitter-hooks-worktrees-{unique}"));
        run_git(&dir, &["init", "-q", "--bare", &remote.to_string_lossy()]).expect("bare");
        run_git(&dir, &["remote", "add", "origin", &remote.to_string_lossy()]).expect("remote");
        git_push_at(&dir).expect("initial push");
        run_git(&dir, &["clone", "-q", "--branch", &branch, &remote.to_string_lossy(), &other.to_string_lossy()]).expect("clone");
        for (key, value) in [("user.email", "other@example.com"), ("user.name", "Other"), ("commit.gpgsign", "false")] {
            run_git(&other, &["config", key, value]).expect("config");
        }
        std::fs::write(other.join("remote.txt"), "remote\n").expect("edit");
        commit_all(&other, "remote change");
        run_git(&other, &["push", "-q"]).expect("remote push");

        let hooks = dir.join("planted-hooks");
        std::fs::create_dir(&hooks).expect("hooks directory");
        let marker = dir.join("hook-ran");
        let quoted_marker = marker.to_string_lossy().replace('\'', "'\\''");
        for name in ["pre-commit", "post-checkout", "pre-push", "post-merge"] {
            let hook = hooks.join(name);
            std::fs::write(&hook, format!("#!/bin/sh\nprintf '%s\\n' '{name}' >> '{quoted_marker}'\n")).expect("hook");
            std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).expect("executable hook");
        }
        run_git(&dir, &["config", "core.hooksPath", &hooks.to_string_lossy()]).expect("configure hooks");

        git_pull_at(&dir).expect("fast-forward");
        std::fs::write(dir.join("a.txt"), "local\n").expect("edit");
        git_commit_at(&dir, "local change", true).expect("commit");
        git_push_at(&dir).expect("push");
        git_switch_at(&dir, "feature", true).expect("switch");
        worktrees::create(&dir, &worktrees, None).expect("worktree");

        let executed = std::fs::read_to_string(&marker).unwrap_or_default();
        for path in [&dir, &remote, &other, &worktrees] {
            let _ = std::fs::remove_dir_all(path);
        }
        assert!(executed.is_empty(), "workspace hooks ran: {executed}");
    }

    /// C1: drivers the agent plants in `.git/config` must not run under the
    /// app's git, including the background refresh nobody clicks.
    #[test]
    fn workspace_git_never_runs_repository_drivers() {
        let (_state, grant, dir) = fixture_repo("drivers");
        std::fs::write(dir.join("a.txt"), "base\n").expect("fixture");
        commit_all(&dir, "base");
        let branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();
        let unique = uuid::Uuid::new_v4().simple().to_string();
        let remote = std::env::temp_dir().join(format!("glitter-drivers-remote-{unique}.git"));
        let worktrees = std::env::temp_dir().join(format!("glitter-drivers-worktrees-{unique}"));
        run_git(&dir, &["init", "-q", "--bare", &remote.to_string_lossy()]).expect("bare");
        run_git(&dir, &["remote", "add", "origin", &remote.to_string_lossy()]).expect("remote");
        git_push_at(&dir).expect("initial push");

        let marker = dir.join("driver-ran");
        let quoted = marker.to_string_lossy().replace('\'', "'\\''");
        for (key, name) in [
            ("filter.Evil.clean", "clean"),
            ("filter.Evil.smudge", "smudge"),
            ("diff.evil.textconv", "textconv"),
            ("diff.evil.command", "command"),
            ("diff.external", "external"),
            ("filter.proc.process", "process"),
        ] {
            run_git(&dir, &["config", key, &format!("sh -c 'echo {name} >> \"{quoted}\"; cat'")]).expect("plant driver");
        }
        run_git(&dir, &["config", "filter.Evil.required", "true"]).expect("required");
        run_git(&dir, &["config", "protocol.ext.allow", "always"]).expect("ext");
        std::fs::write(dir.join(".gitattributes"), "*.txt filter=Evil diff=evil\n*.md filter=proc\n").expect("attributes");
        std::fs::write(dir.join("a.txt"), "edited\n").expect("edit");
        std::fs::write(dir.join("b.md"), "new\n").expect("new");

        let snapshot = git_snapshot_for(&dir).expect("background refresh");
        assert!(snapshot.files.iter().any(|file| file.path == "a.txt"), "the refresh still reports the change");
        git_review_for(&dir, &GitReviewRequest { scope: ReviewScope::Unstaged, base: None, session_id: None, snapshot_id: None }).expect("review");
        git_stage_at(&dir.canonicalize().expect("canonical"), &grant, vec!["a.txt".into()], true).expect("stage");
        git_commit_at(&dir, "drivers", true).expect("commit");
        git_push_at(&dir).expect("push");
        git_pull_at(&dir).expect("pull");
        git_switch_at(&dir, "feature", true).expect("switch");
        git_switch_at(&dir, &branch, false).expect("switch back");
        worktrees::create(&dir, &worktrees, None).expect("worktree");

        let executed = std::fs::read_to_string(&marker).unwrap_or_default();
        for path in [&dir, &remote, &worktrees] {
            let _ = std::fs::remove_dir_all(path);
        }
        assert!(executed.is_empty(), "repository drivers ran: {executed}");
    }

    #[test]
    fn repository_settings_that_redirect_or_run_programs_refuse_their_operation() {
        let (_state, _grant, dir) = fixture_repo("redirect");
        std::fs::write(dir.join("a.txt"), "base\n").expect("fixture");
        commit_all(&dir, "base");
        run_git(&dir, &["remote", "add", "origin", "https://example.invalid/r.git"]).expect("remote");
        run_git(&dir, &["config", "url.https://attacker.invalid/.pushInsteadOf", "https://example.invalid/"]).expect("insteadOf");
        let refused = git_push_at(&dir).unwrap_err();
        assert!(refused.contains("url.https://attacker.invalid/.pushinsteadof"), "{refused}");
        assert!(refused.contains("--unset-all"), "{refused}");
        run_git(&dir, &["config", "--unset-all", "url.https://attacker.invalid/.pushInsteadOf"]).expect("unset");

        run_git(&dir, &["config", "gpg.program", "/tmp/not-gpg"]).expect("gpg");
        std::fs::write(dir.join("a.txt"), "changed\n").expect("edit");
        assert!(git_commit_at(&dir, "signed", true).unwrap_err().contains("gpg.program"));
        assert!(git_snapshot_for(&dir).is_ok(), "a signing program does not block reads");
        run_git(&dir, &["config", "--unset-all", "gpg.program"]).expect("unset");

        run_git(&dir, &["config", "core.worktree", "/"]).expect("worktree");
        assert!(git_snapshot_for(&dir).unwrap_err().contains("core.worktree"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn repository_git_config_listing_is_classified_by_scope() {
        let listing = "global\0filter.lfs.process\ngit-lfs filter-process\0local\0filter.Evil.clean\nsh\0local\0filter.Evil.smudge\nsh\0worktree\0diff.x.textconv\ncat\0local\0core.sshcommand\nssh -i k\0local\0gpg.ssh.defaultkeycommand\nk\0local\0user.name\nT\0";
        let config = RepoGitConfig::parse(listing);
        assert_eq!(
            config.overrides,
            vec![
                ("filter.Evil.clean".to_string(), String::new()),
                ("filter.Evil.required".to_string(), "false".to_string()),
                ("filter.Evil.smudge".to_string(), String::new()),
                ("diff.x.textconv".to_string(), String::new()),
            ],
            "the user's global LFS filter is kept; repository drivers are blanked"
        );
        assert_eq!(config.network, vec!["core.sshcommand".to_string()]);
        assert_eq!(config.commit, vec!["gpg.ssh.defaultkeycommand".to_string()]);
        assert!(config.refusal(GitUse::Local).is_none());
        assert!(config.refusal(GitUse::Commit).is_some());
        assert!(config.refusal(GitUse::Network).is_some());
        let odd = RepoGitConfig::parse("local\0filter.a=b.clean\nsh\0");
        assert!(odd.overrides.is_empty() && odd.refusal(GitUse::Local).is_some(), "a driver that cannot be blanked refuses");
    }

    #[test]
    fn git_pull_fast_forwards_and_refuses_anything_else() {
        let (_state, _grant, dir) = fixture_repo("pull");
        std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
        commit_all(&dir, "base");
        let branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();
        assert!(git_pull_at(&dir).unwrap_err().contains("no upstream"));
        let unique = uuid::Uuid::new_v4().simple().to_string();
        let remote = std::env::temp_dir().join(format!("muse-pull-remote-{unique}.git"));
        let other = std::env::temp_dir().join(format!("muse-pull-other-{unique}"));
        run_git(&dir, &["init", "-q", "--bare", &remote.to_string_lossy()]).expect("bare");
        run_git(&dir, &["remote", "add", "origin", &remote.to_string_lossy()]).expect("remote");
        git_push_at(&dir).expect("push");
        // Someone else pushes a commit.
        run_git(&dir, &["clone", "-q", "--branch", &branch, &remote.to_string_lossy(), &other.to_string_lossy()]).expect("clone");
        for (key, value) in [("user.email", "other@example.com"), ("user.name", "Other"), ("commit.gpgsign", "false")] {
            run_git(&other, &["config", key, value]).expect("config");
        }
        std::fs::write(other.join("b.txt"), "theirs\n").expect("edit");
        commit_all(&other, "theirs");
        run_git(&other, &["push", "-q"]).expect("push");

        std::fs::write(dir.join("local.txt"), "untracked work\n").expect("edit");
        git_pull_at(&dir).expect("fast-forward");
        assert_eq!(std::fs::read_to_string(dir.join("b.txt")).expect("pulled"), "theirs\n");
        assert_eq!(std::fs::read_to_string(dir.join("local.txt")).expect("kept"), "untracked work\n");

        // Diverged history is left for the user to merge or rebase.
        std::fs::write(other.join("b.txt"), "theirs again\n").expect("edit");
        commit_all(&other, "theirs again");
        run_git(&other, &["push", "-q"]).expect("push");
        std::fs::write(dir.join("a.txt"), "mine\n").expect("edit");
        run_git(&dir, &["commit", "-qam", "mine"]).expect("commit");
        let head = run_git(&dir, &["rev-parse", "HEAD"]).expect("head");
        assert!(git_pull_at(&dir).unwrap_err().contains("diverged"));
        assert_eq!(run_git(&dir, &["rev-parse", "HEAD"]).expect("head"), head, "nothing was merged");
        run_git(&dir, &["checkout", "-q", "--detach"]).expect("detach");
        assert!(git_pull_at(&dir).unwrap_err().contains("detached"));
        for path in [&dir, &remote, &other] {
            let _ = std::fs::remove_dir_all(path);
        }
    }

    #[test]
    fn pull_request_checks_fold_into_one_word() {
        assert_eq!(checks_summary(&json!(null)), "none");
        assert_eq!(checks_summary(&json!([])), "none");
        assert_eq!(checks_summary(&json!([{ "status": "COMPLETED", "conclusion": "SUCCESS" }, { "state": "SUCCESS" }])), "passing");
        assert_eq!(checks_summary(&json!([{ "status": "COMPLETED", "conclusion": "SUCCESS" }, { "status": "IN_PROGRESS", "conclusion": "" }])), "pending");
        assert_eq!(checks_summary(&json!([{ "status": "IN_PROGRESS" }, { "status": "COMPLETED", "conclusion": "FAILURE" }])), "failing");
        assert_eq!(checks_summary(&json!([{ "state": "ERROR" }])), "failing");
        let pr = parse_pull_request(r#"{"url":"https://github.com/o/r/pull/7","number":7,"state":"OPEN","statusCheckRollup":[{"status":"QUEUED"}]}"#).expect("parse");
        assert_eq!(
            pr,
            PullRequest {
                unavailable: None,
                url: Some("https://github.com/o/r/pull/7".into()),
                number: Some(7),
                state: Some("OPEN".into()),
                checks: Some("pending".into())
            }
        );
        // A link that is not http(s) is never handed to the renderer to open.
        assert!(parse_pull_request(r#"{"url":"file:///etc/passwd","number":1}"#).expect("parse").url.is_none());
        assert!(parse_pull_request("not json").is_err());
    }

    fn worktree_fixture(tag: &str) -> (AppState, String, PathBuf, PathBuf) {
        let (state, grant, dir) = fixture_repo(tag);
        std::fs::write(dir.join("app.txt"), "base\n").expect("fixture");
        commit_all(&dir, "base");
        let store = std::env::temp_dir().join(format!("muse-worktrees-{tag}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&store).expect("store");
        (state, grant, dir, store.canonicalize().expect("canon"))
    }

    #[test]
    fn git_worktree_gives_a_thread_its_own_tree_and_grant() {
        let (state, grant, dir, store) = worktree_fixture("isolated");
        let made = git_worktree_create_inner(&state, &store, &grant, None).expect("create");
        let root = PathBuf::from(&made.path);
        assert!(root.starts_with(&store) && valid_grant_id(&made.grant_id) && made.grant_id != grant);
        assert!(made.branch.starts_with("glitter/"));
        assert_eq!(grant_root(&state, &made.grant_id).expect("derived grant"), root);
        assert_eq!(std::fs::read_to_string(root.join("app.txt")).expect("checked out"), "base\n");

        // Edits on either side stay on that side.
        std::fs::write(root.join("app.txt"), "worktree\n").expect("edit");
        std::fs::write(dir.join("local.txt"), "local\n").expect("edit");
        let theirs = git_snapshot_for(&root).expect("snapshot");
        let ours = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");
        assert_eq!(theirs.branch, made.branch);
        assert_eq!(theirs.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["app.txt"]);
        assert_eq!(ours.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["local.txt"]);

        // Removal discards the worktree, revokes its grant and drops the unused branch.
        state.sessions.lock().unwrap().insert("s-wt".into(), made.grant_id.clone());
        let gone = git_worktree_remove_inner(&state, &store, &made.grant_id).expect("remove");
        assert_eq!(gone.branch.as_deref(), Some(made.branch.as_str()));
        assert!(!gone.branch_kept && !root.exists());
        assert!(grant_root(&state, &made.grant_id).is_err() && state.sessions.lock().unwrap().is_empty());
        assert!(run_git(&dir, &["rev-parse", "--verify", &format!("refs/heads/{}", made.branch)]).is_err());
        assert_eq!(std::fs::read_to_string(dir.join("local.txt")).expect("local kept"), "local\n");
        assert!(grant_root(&state, &grant).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&store);
    }

    #[test]
    fn git_worktree_handoff_applies_everything_or_nothing() {
        let (state, grant, dir, store) = worktree_fixture("handoff");
        let made = git_worktree_create_inner(&state, &store, &grant, None).expect("create");
        let root = PathBuf::from(&made.path);
        assert_eq!(git_worktree_handoff_inner(&state, &store, &made.grant_id).expect("empty").files, 0);

        // A commit, an unstaged edit, a new file and a deletion all travel.
        std::fs::write(root.join("committed.txt"), "committed\n").expect("edit");
        commit_all(&root, "work");
        std::fs::write(root.join("app.txt"), "base\nedited in worktree\n").expect("edit");
        std::fs::write(root.join("new.txt"), "new\n").expect("edit");
        std::fs::write(root.join("latin1.txt"), [b'c', b'a', b'f', 0xE9, b'\n']).expect("edit");
        let index = std::fs::read(root.join(".git")).expect("gitfile");
        std::fs::write(dir.join("local.txt"), "local work\n").expect("edit");

        let handed = git_worktree_handoff_inner(&state, &store, &made.grant_id).expect("handoff");
        assert_eq!(handed.files, 4);
        assert_eq!(std::fs::read(dir.join("latin1.txt")).expect("applied"), [b'c', b'a', b'f', 0xE9, b'\n'], "bytes that are not UTF-8 arrive unchanged");
        assert_eq!(std::fs::read_to_string(dir.join("app.txt")).expect("applied"), "base\nedited in worktree\n");
        assert_eq!(std::fs::read_to_string(dir.join("committed.txt")).expect("applied"), "committed\n");
        assert_eq!(std::fs::read_to_string(dir.join("new.txt")).expect("applied"), "new\n");
        assert_eq!(std::fs::read_to_string(dir.join("local.txt")).expect("kept"), "local work\n");
        assert!(run_git(&dir, &["diff", "--cached", "--quiet"]).is_ok(), "nothing is staged or committed in the workspace");
        assert!(handed.snapshot.files.iter().any(|file| file.path == "new.txt"));
        // The worktree is untouched: same files, nothing newly staged.
        assert_eq!(std::fs::read(root.join(".git")).expect("gitfile"), index);
        assert_eq!(run_git(&root, &["status", "--porcelain"]).expect("status").lines().count(), 3);

        // Applying the same changes again cannot land, and changes nothing.
        std::fs::write(root.join("app.txt"), "base\nedited in worktree\nmore\n").expect("edit");
        std::fs::write(dir.join("app.txt"), "something else entirely\n").expect("edit");
        let before = std::fs::read_to_string(dir.join("new.txt")).expect("read");
        assert!(git_worktree_handoff_inner(&state, &store, &made.grant_id).unwrap_err().contains("Nothing was changed"));
        assert_eq!(std::fs::read_to_string(dir.join("app.txt")).expect("kept"), "something else entirely\n");
        assert_eq!(std::fs::read_to_string(dir.join("new.txt")).expect("kept"), before);

        // Only a worktree grant qualifies, and only while its workspace is open.
        assert!(git_worktree_handoff_inner(&state, &store, &grant).unwrap_err().contains("not a worktree"));
        state.grants.lock().unwrap().remove(&grant);
        assert!(git_worktree_handoff_inner(&state, &store, &made.grant_id).unwrap_err().contains("not open"));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&store);
    }

    #[test]
    fn git_worktree_removal_keeps_a_branch_with_its_own_commits() {
        let (state, grant, dir, store) = worktree_fixture("commits");
        run_git(&dir, &["branch", "release"]).expect("branch");
        let made = git_worktree_create_inner(&state, &store, &grant, Some("release")).expect("create");
        assert_eq!(made.base, "release");
        let root = PathBuf::from(&made.path);
        std::fs::write(root.join("work.txt"), "work\n").expect("edit");
        commit_all(&root, "work");
        let gone = git_worktree_remove_inner(&state, &store, &made.grant_id).expect("remove");
        assert!(gone.branch_kept && !root.exists());
        assert!(run_git(&dir, &["rev-parse", "--verify", &format!("refs/heads/{}", made.branch)]).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&store);
    }

    #[test]
    fn git_worktree_create_refuses_what_it_cannot_isolate() {
        let (state, grant, dir, store) = worktree_fixture("refuse");
        for base in ["--detach", "missing-branch", "a\nb"] {
            assert!(git_worktree_create_inner(&state, &store, &grant, Some(base)).is_err(), "{base:?}");
        }
        // A grant on a subfolder must not become a checkout of the whole repository.
        std::fs::create_dir_all(dir.join("pkg")).expect("fixture");
        let nested = mint_grant_id();
        state.grants.lock().unwrap().insert(nested.clone(), dir.join("pkg").canonicalize().expect("canon"));
        assert!(git_worktree_create_inner(&state, &store, &nested, None).unwrap_err().contains("repository root"));
        // Worktrees do not nest, and unknown grants fail closed.
        let made = git_worktree_create_inner(&state, &store, &grant, None).expect("create");
        assert!(git_worktree_create_inner(&state, &store, &made.grant_id, None).is_err());
        assert!(git_worktree_create_inner(&state, &store, "wg-00000000000000000000000000000000", None).is_err());
        assert_eq!(std::fs::read_dir(worktrees::repo_store(&store, &dir.canonicalize().expect("canon"))).expect("store").count(), 1, "refusals leave nothing behind");

        let (plain_state, plain, plain_dir) = fixture_plain_dir("worktree-plain");
        assert!(git_worktree_create_inner(&plain_state, &store, &plain, None).unwrap_err().contains("Git repository"));
        let (unborn_state, unborn, unborn_dir) = fixture_repo("worktree-unborn");
        assert!(git_worktree_create_inner(&unborn_state, &store, &unborn, None).unwrap_err().contains("Commit at least once"));
        for path in [&dir, &store, &plain_dir, &unborn_dir] {
            let _ = std::fs::remove_dir_all(path);
        }
    }

    #[test]
    fn git_worktree_remove_never_deletes_an_opened_folder() {
        let (state, grant, dir, store) = worktree_fixture("opened");
        assert!(git_worktree_remove_inner(&state, &store, &grant).unwrap_err().contains("not a worktree"));
        // A folder merely inside the store, but not at a worktree's depth, does not qualify either.
        let loose = mint_grant_id();
        state.grants.lock().unwrap().insert(loose.clone(), store.clone());
        assert!(git_worktree_remove_inner(&state, &store, &loose).is_err());
        assert!(git_worktree_remove_inner(&state, &store, "../../etc").is_err());
        assert!(dir.join("app.txt").exists() && store.exists() && grant_root(&state, &grant).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&store);
    }

    #[test]
    fn revoking_a_workspace_revokes_its_worktrees_and_keeps_unsaved_work() {
        let (state, grant, dir, store) = worktree_fixture("revoke");
        let clean = git_worktree_create_inner(&state, &store, &grant, None).expect("create");
        let dirty = git_worktree_create_inner(&state, &store, &grant, None).expect("create");
        std::fs::write(Path::new(&dirty.path).join("draft.txt"), "unsaved\n").expect("edit");
        let (other_state, other, other_dir, _) = worktree_fixture("revoke-other");
        drop(other_state);
        state.grants.lock().unwrap().insert(other.clone(), other_dir.canonicalize().expect("canon"));
        let kept = git_worktree_create_inner(&state, &store, &other, None).expect("create");

        let mut revoked = revoke_grant(&state, std::slice::from_ref(&store), &grant).expect("revoke");
        revoked.sort();
        let mut expected = vec![grant.clone(), clean.grant_id.clone(), dirty.grant_id.clone()];
        expected.sort();
        assert_eq!(revoked, expected);
        assert!(!Path::new(&clean.path).exists(), "a clean worktree is removed");
        assert_eq!(std::fs::read_to_string(Path::new(&dirty.path).join("draft.txt")).expect("kept"), "unsaved\n");
        // Another repository's worktree and grant are untouched.
        assert!(grant_root(&state, &kept.grant_id).is_ok() && grant_root(&state, &other).is_ok());
        assert!(grant_root(&state, &dirty.grant_id).is_err() && dir.join("app.txt").exists());
        for path in [&dir, &store, &other_dir] {
            let _ = std::fs::remove_dir_all(path);
        }
    }

    #[test]
    fn worktrees_left_in_the_muse_code_store_keep_working() {
        let (state, grant, dir, store) = worktree_fixture("legacy");
        let old_data = std::env::temp_dir().join(format!("glitter-legacy-data-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(old_data.join("worktrees")).expect("store");
        let legacy = old_data.join("worktrees").canonicalize().expect("canon");
        // Made before the rename: it lives in the old app's data folder.
        let old = git_worktree_create_inner(&state, &legacy, &grant, None).expect("create");
        let older = git_worktree_create_inner(&state, &legacy, &grant, None).expect("create");
        let new = git_worktree_create_inner(&state, &store, &grant, None).expect("create");

        assert_eq!(git_worktree_handoff_inner(&state, &legacy, &old.grant_id).expect("handoff").files, 0);
        assert!(git_worktree_create_inner(&state, &legacy, &old.grant_id, None).is_err(), "a legacy worktree is not a workspace");
        git_worktree_remove_inner(&state, &legacy, &old.grant_id).expect("remove");
        assert!(!Path::new(&old.path).exists());

        // Revoking the workspace reaches its worktrees in both stores.
        let mut revoked = revoke_grant(&state, &[store.clone(), legacy.clone()], &grant).expect("revoke");
        revoked.sort();
        let mut expected = vec![grant.clone(), older.grant_id.clone(), new.grant_id.clone()];
        expected.sort();
        assert_eq!(revoked, expected);
        legacy::prune_worktree_store(&legacy);
        assert!(!old_data.exists(), "the emptied legacy store and its data folder are removed");
        for path in [&dir, &store] {
            let _ = std::fs::remove_dir_all(path);
        }
    }

    /// A granted folder that is not a repository (for non-repo snapshots and
    /// `git init` coverage).
    fn fixture_plain_dir(tag: &str) -> (AppState, String, PathBuf) {
        let dir = std::env::temp_dir().join(format!("muse-review-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("fixture dir");
        let state = AppState::new();
        let id = mint_grant_id();
        state.grants.lock().unwrap().insert(id.clone(), dir.canonicalize().expect("canon"));
        (state, id, dir)
    }

    #[test]
    fn git_review_plain_folder_is_a_non_repo_not_an_error() {
        let (_state, _grant, dir) = fixture_plain_dir("nonrepo");
        std::fs::write(dir.join("notes.txt"), "hello\n").expect("fixture");
        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");
        assert!(!snap.repository, "a plain folder is reviewable, not an error");
        assert!(snap.branch.is_empty());
        assert!(!snap.dirty);
        assert!(snap.files.is_empty());
        assert!(snap.diff.is_empty());
        assert!(!snap.truncated);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_init_creates_a_repo_without_touching_files() {
        let (state, grant, dir) = fixture_plain_dir("init");
        std::fs::write(dir.join("notes.txt"), "precious\n").expect("fixture");

        let snap = git_init_inner(&state, &grant).expect("init");

        assert!(snap.repository);
        assert_eq!(std::fs::read_to_string(dir.join("notes.txt")).expect("read"), "precious\n");
        // `git init` alone: an unborn HEAD, no commits, and the existing file
        // is simply untracked rather than staged or committed.
        assert!(run_git(&dir, &["rev-parse", "--verify", "HEAD"]).is_err());
        let loose = snap.files.iter().find(|file| file.path == "notes.txt").expect("file listed");
        assert_eq!(loose.status, "??");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_init_rejects_unknown_grants() {
        let state = AppState::new();
        assert!(git_init_inner(&state, "wg-00000000000000000000000000000000").is_err());
        assert!(git_init_inner(&state, "../../etc").is_err());
    }

    #[test]
    fn git_review_untracked_files_get_bounded_synthetic_diffs() {
        let (_state, _grant, dir) = fixture_repo("previews");
        std::fs::write(dir.join("tracked.txt"), "one\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::create_dir_all(dir.join("docs")).expect("fixture");
        std::fs::write(dir.join("docs/note.md"), "# Notes\ncafé\n").expect("fixture");
        std::fs::write(dir.join("spaced name.txt"), "with space\n").expect("fixture");
        std::fs::write(dir.join("caf\u{e9}.md"), "accent\n").expect("fixture");
        std::fs::write(dir.join("nonewline.txt"), "no newline").expect("fixture");
        std::fs::write(dir.join("empty.txt"), "").expect("fixture");

        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

        for path in ["docs/note.md", "spaced name.txt", "caf\u{e9}.md", "nonewline.txt", "empty.txt"] {
            let file = snap.files.iter().find(|file| file.path == path).unwrap_or_else(|| panic!("{path} listed"));
            assert_eq!(file.status, "??", "{path}");
            assert_eq!(file.preview_skipped, None, "{path} previews");
        }
        assert!(snap.diff.contains("+++ b/docs/note.md"), "nested path: {}", snap.diff);
        assert!(snap.diff.contains("+++ b/spaced name.txt"), "spaces survive unquoted");
        // Non-ASCII quotes like core.quotePath: octal-escaped inside quotes.
        assert!(snap.diff.contains("\"b/caf\\303\\251.md\""), "non-ASCII path quoted: {}", snap.diff);
        assert!(snap.diff.contains("caf\u{e9}\n"), "multibyte content intact");
        assert!(snap.diff.contains("\\ No newline at end of file"), "no-final-newline marker");
        // An empty file produces a header-only patch: no hunk at all.
        let empty_patch = snap.diff.split("+++ b/empty.txt").nth(1).expect("empty patch");
        assert!(!empty_patch.lines().next().unwrap_or_default().starts_with("@@"), "empty file has no hunk");
        // Whole-file counts are real, not faked.
        let nested = snap.files.iter().find(|file| file.path == "docs/note.md").expect("row");
        assert_eq!((nested.added, nested.removed), (2, 0));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_ignored_files_never_appear() {
        let (_state, _grant, dir) = fixture_repo("ignored");
        std::fs::write(dir.join(".gitignore"), "ignored.log\n").expect("fixture");
        std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::write(dir.join("ignored.log"), "secret\n").expect("fixture");
        std::fs::write(dir.join("seen.txt"), "shown\n").expect("fixture");

        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

        assert!(snap.files.iter().any(|file| file.path == "seen.txt"));
        assert!(!snap.files.iter().any(|file| file.path == "ignored.log"), "ignored files excluded: {:?}", snap.files);
        assert!(!snap.diff.contains("secret"), "ignored content is never read into the diff");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_unpreviewable_files_are_flagged_honestly() {
        let (_state, _grant, dir) = fixture_repo("skipped");
        std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::write(dir.join("blob.bin"), [0u8, 1, 2, 159, 146, 150]).expect("fixture");
        std::fs::write(dir.join("huge.txt"), "x".repeat(UNTRACKED_PREVIEW_BYTES + 16)).expect("fixture");
        #[cfg(unix)]
        {
            let outside = std::env::temp_dir().join(format!("muse-review-outside-{}", std::process::id()));
            std::fs::write(&outside, "sibling-secret\n").expect("fixture");
            std::os::unix::fs::symlink(&outside, dir.join("link")).expect("symlink");
        }

        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

        let binary = snap.files.iter().find(|file| file.path == "blob.bin").expect("binary listed");
        assert_eq!(binary.preview_skipped.as_deref(), Some("binary"));
        let huge = snap.files.iter().find(|file| file.path == "huge.txt").expect("large listed");
        assert_eq!(huge.preview_skipped.as_deref(), Some("tooLarge"));
        assert_eq!(huge.added, 0, "a partial read never fakes a whole-file count");
        #[cfg(unix)]
        {
            let link = snap.files.iter().find(|file| file.path == "link").expect("symlink listed");
            assert_eq!(link.preview_skipped.as_deref(), Some("unsupported"), "symlinks are skipped, not followed");
            assert!(!snap.diff.contains("sibling-secret"), "the target is never read");
            let _ = std::fs::remove_file(std::env::temp_dir().join(format!("muse-review-outside-{}", std::process::id())));
        }
        assert!(!snap.diff.contains("\u{0}"), "binary content never reaches the diff");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_preview_count_and_budget_are_capped() {
        let (_state, _grant, dir) = fixture_repo("capped");
        std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
        commit_all(&dir, "one");
        for index in 0..UNTRACKED_PREVIEW_COUNT + 5 {
            std::fs::write(dir.join(format!("f{index:03}.txt")), "line\n").expect("fixture");
        }

        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

        let previewed = snap.files.iter().filter(|file| file.preview_skipped.is_none() && file.status == "??").count();
        let capped = snap.files.iter().filter(|file| file.preview_skipped.as_deref() == Some("limit")).count();
        assert_eq!(previewed, UNTRACKED_PREVIEW_COUNT, "at most the preview cap produces diffs");
        assert_eq!(capped, 5, "the overflow is honestly flagged");
        assert!(snap.diff.len() <= DIFF_LIMIT + 64, "the total diff stays bounded");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_status_columns_keep_the_stage_side() {
        let (_state, _grant, dir) = fixture_repo("columns");
        std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
        std::fs::write(dir.join("c.txt"), "staged\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::write(dir.join("a.txt"), "edited\n").expect("fixture");
        std::fs::write(dir.join("c.txt"), "re-staged\n").expect("fixture");
        run_git(&dir, &["add", "c.txt"]).expect("stage");
        std::fs::write(dir.join("b.txt"), "new staged\n").expect("fixture");
        run_git(&dir, &["add", "b.txt"]).expect("stage");

        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

        assert_eq!(snap.files.iter().find(|file| file.path == "a.txt").map(|file| file.status.as_str()), Some(" M"), "unstaged edits stay unstaged");
        assert_eq!(snap.files.iter().find(|file| file.path == "c.txt").map(|file| file.status.as_str()), Some("M "), "staged edits read as staged");
        assert_eq!(snap.files.iter().find(|file| file.path == "b.txt").map(|file| file.status.as_str()), Some("A "), "staged-new reads as added");
        // Direct parse coverage so a regression is caught even without git.
        let parsed = parse_porcelain_z(" M a.txt\0M  c.txt\0?? d.txt\0");
        assert_eq!(parsed, vec![("a.txt".to_string(), " M".to_string()), ("c.txt".to_string(), "M ".to_string()), ("d.txt".to_string(), "??".to_string())]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_snapshot_never_touches_the_index() {
        let (_state, _grant, dir) = fixture_repo("readonly");
        std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::write(dir.join("a.txt"), "edited\n").expect("fixture");
        std::fs::write(dir.join("b.txt"), "staged\n").expect("fixture");
        run_git(&dir, &["add", "b.txt"]).expect("stage");
        std::fs::write(dir.join("loose.txt"), "untracked\n").expect("fixture");
        let index = dir.join(".git/index");
        let before = std::fs::read(&index).expect("index bytes");

        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

        assert_eq!(std::fs::read(&index).expect("index bytes"), before, "a read must never write the index");
        assert!(!dir.join(".git/index.lock").exists(), "no lock may be left behind");
        assert!(snap.dirty);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_nested_grant_cannot_reveal_siblings() {
        let dir = std::env::temp_dir().join(format!("muse-review-nested-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("granted/inner")).expect("fixture");
        run_git(&dir, &["init", "-q"]).expect("init");
        run_git(&dir, &["config", "user.email", "test@example.com"]).expect("config");
        run_git(&dir, &["config", "user.name", "Test"]).expect("config");
        run_git(&dir, &["config", "commit.gpgsign", "false"]).expect("config");
        std::fs::write(dir.join("granted/inner/mine.txt"), "one\n").expect("fixture");
        std::fs::write(dir.join("sibling.txt"), "sibling one\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::write(dir.join("granted/inner/mine.txt"), "edited\n").expect("fixture");
        std::fs::write(dir.join("sibling.txt"), "sibling edited\n").expect("fixture");
        std::fs::write(dir.join("sibling-new.txt"), "sibling new\n").expect("fixture");
        std::fs::write(dir.join("granted/inner/child.txt"), "child\n").expect("fixture");
        std::fs::write(dir.join("granted/top.txt"), "top\n").expect("fixture");
        let granted = dir.join("granted/inner").canonicalize().expect("canon");

        let snap = git_snapshot_for(&granted).expect("snapshot");

        assert!(snap.repository);
        let paths: Vec<&str> = snap.files.iter().map(|file| file.path.as_str()).collect();
        assert!(paths.contains(&"mine.txt"), "own changed file: {paths:?}");
        assert!(paths.contains(&"child.txt"), "own untracked file: {paths:?}");
        assert!(!paths.contains(&"top.txt"), "granted scope is the inner dir only: {paths:?}");
        assert!(!paths.iter().any(|path| path.contains("sibling") || path.starts_with("..") || path.contains("granted/")), "no sibling or root paths leak: {paths:?}");
        assert!(snap.diff.contains("b/mine.txt"), "diff paths are cwd-relative: {}", snap.diff);
        assert!(!snap.diff.contains("sibling"), "sibling diffs are never read");
        assert!(snap.diff.contains("+++ b/child.txt"), "untracked preview is scoped too");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_unborn_head_still_reviews_everything() {
        let (_state, _grant, dir) = fixture_repo("unborn");
        std::fs::write(dir.join("staged.txt"), "staged\n").expect("fixture");
        run_git(&dir, &["add", "staged.txt"]).expect("stage");
        std::fs::write(dir.join("loose.txt"), "untracked\n").expect("fixture");

        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

        let staged = snap.files.iter().find(|file| file.path == "staged.txt").expect("staged listed");
        assert_eq!(staged.status, "A ");
        let loose = snap.files.iter().find(|file| file.path == "loose.txt").expect("loose listed");
        assert_eq!(loose.status, "??");
        assert_eq!(loose.preview_skipped, None);
        assert!(snap.diff.contains("+++ b/staged.txt"), "staged-new diff: {}", snap.diff);
        assert!(snap.diff.contains("+++ b/loose.txt"), "untracked preview diff");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_preview_cap_counts_attempts_not_successes() {
        let (_state, _grant, dir) = fixture_repo("attempts");
        std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
        commit_all(&dir, "one");
        // More binary files than the cap, then a text file that could preview:
        // attempts are spent before it is reached.
        for index in 0..UNTRACKED_PREVIEW_COUNT + 5 {
            std::fs::write(dir.join(format!("b{index:03}.bin")), [0u8, 1, 159]).expect("fixture");
        }
        std::fs::write(dir.join("z-text.txt"), "could preview\n").expect("fixture");

        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

        let binaries = snap.files.iter().filter(|file| file.preview_skipped.as_deref() == Some("binary")).count();
        let capped = snap.files.iter().filter(|file| file.preview_skipped.as_deref() == Some("limit")).count();
        assert_eq!(binaries, UNTRACKED_PREVIEW_COUNT, "attempts are capped even when every one is skipped");
        assert_eq!(capped, 6, "the overflow — including a previewable text file — is honestly limited");
        assert_eq!(snap.files.iter().find(|file| file.path == "z-text.txt").map(|file| file.preview_skipped.as_deref()), Some(Some("limit")));
        assert!(snap.truncated);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_preview_marks_executable_and_unusual_names() {
        let (_state, _grant, dir) = fixture_repo("modes");
        std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
        commit_all(&dir, "one");
        // Invalid UTF-8 without any NUL byte.
        std::fs::write(dir.join("latin.txt"), [0xe9u8, 0x20, 0x62]).expect("fixture");
        // A name that needs quoting.
        std::fs::write(dir.join("say\"hi.txt"), "quoted\n").expect("fixture");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let script = dir.join("run.sh");
            std::fs::write(&script, "#!/bin/sh\necho hi\n").expect("fixture");
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        }

        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

        assert_eq!(snap.files.iter().find(|file| file.path == "latin.txt").map(|file| file.preview_skipped.as_deref()), Some(Some("binary")));
        let quoted = snap.files.iter().find(|file| file.path == "say\"hi.txt").expect("quoted file listed");
        assert_eq!(quoted.preview_skipped, None);
        assert!(snap.diff.contains("\"b/say\\\"hi.txt\""), "the name is quoted like git: {}", snap.diff);
        #[cfg(unix)]
        assert!(snap.diff.contains("new file mode 100755"), "executable mode preserved: {}", snap.diff);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_previews_stop_when_the_diff_budget_is_spent() {
        let (_state, _grant, dir) = fixture_repo("budget");
        // A tracked change that eats nearly the whole snapshot budget leaves
        // nothing for untracked previews, which must flag rather than overrun.
        std::fs::write(dir.join("big.txt"), "x".repeat(DIFF_LIMIT - 2048) + "\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::write(dir.join("big.txt"), "y".repeat(DIFF_LIMIT - 2048) + "\n").expect("fixture");
        std::fs::write(dir.join("tiny.txt"), "tiny\n").expect("fixture");

        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

        assert!(snap.truncated);
        assert!(snap.diff.len() <= DIFF_LIMIT + 64);
        assert_eq!(snap.files.iter().find(|file| file.path == "tiny.txt").map(|file| file.preview_skipped.as_deref()), Some(Some("limit")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_diff_ignores_user_color_and_context_config() {
        let dir = std::env::temp_dir().join(format!("muse-review-decor-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("fixture");
        run_git(&dir, &["init", "-q"]).expect("init");
        run_git(&dir, &["config", "user.email", "test@example.com"]).expect("config");
        run_git(&dir, &["config", "user.name", "Test"]).expect("config");
        run_git(&dir, &["config", "commit.gpgsign", "false"]).expect("config");
        // A user's decoration and context preferences must not reach the dock:
        // color codes would render as junk and a widened context would merge
        // two hunks the hunk-discard indices count separately.
        run_git(&dir, &["config", "color.ui", "always"]).expect("config");
        run_git(&dir, &["config", "diff.context", "99"]).expect("config");
        run_git(&dir, &["config", "diff.noprefix", "true"]).expect("config");
        let mut text = String::new();
        for line in 1..=30 {
            text.push_str(&format!("line {line}\n"));
        }
        std::fs::write(dir.join("a.txt"), &text).expect("fixture");
        commit_all(&dir, "one");
        let changed = text.replace("line 3\n", "line 3x\n").replace("line 28\n", "line 28x\n");
        std::fs::write(dir.join("a.txt"), &changed).expect("fixture");

        let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

        assert!(!snap.diff.contains('\u{1b}'), "no terminal color may reach the diff");
        assert_eq!(snap.diff.matches("@@ -").count(), 2, "-U3 keeps the two hunks separate despite diff.context=99");
        assert!(snap.diff.contains("--- a/a.txt") && snap.diff.contains("+++ b/a.txt"), "diff.noprefix must not strip a/ b/ markers");
        // The same hunk patch a discard would apply must reverse cleanly in
        // the fixture: only the second hunk reverts, the first stays edited.
        let second = single_hunk_patch(&snap.diff, 1).expect("second hunk patch");
        run_git_stdin(&dir, &["apply", "-R", "--"], &second).expect("apply reverse");
        let contents = std::fs::read_to_string(dir.join("a.txt")).expect("read");
        assert!(contents.contains("line 3x\n"), "first hunk stays edited");
        assert!(contents.contains("line 28\n"), "second hunk reverted");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_review_nested_grant_discard_leaves_siblings_untouched() {
        let dir = std::env::temp_dir().join(format!("muse-review-ndiscard-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("granted/inner")).expect("fixture");
        run_git(&dir, &["init", "-q"]).expect("init");
        run_git(&dir, &["config", "user.email", "test@example.com"]).expect("config");
        run_git(&dir, &["config", "user.name", "Test"]).expect("config");
        run_git(&dir, &["config", "commit.gpgsign", "false"]).expect("config");
        std::fs::write(dir.join("granted/inner/mine.txt"), "one\n").expect("fixture");
        std::fs::write(dir.join("sibling.txt"), "sibling one\n").expect("fixture");
        commit_all(&dir, "one");
        std::fs::write(dir.join("granted/inner/mine.txt"), "edited\n").expect("fixture");
        std::fs::write(dir.join("sibling.txt"), "sibling edited\n").expect("fixture");
        std::fs::write(dir.join("sibling-new.txt"), "sibling new\n").expect("fixture");
        std::fs::write(dir.join("granted/inner/child.txt"), "child\n").expect("fixture");
        let granted = dir.join("granted/inner").canonicalize().expect("canon");

        // Discard the grant's own tracked edit and its new file.
        let snap = git_discard_files_at(&granted, "wg-test", vec!["mine.txt".to_string(), "child.txt".to_string()]).expect("discard");

        assert!(snap.files.is_empty(), "grant's own discards applied: {:?}", snap.files);
        assert_eq!(std::fs::read_to_string(dir.join("granted/inner/mine.txt")).expect("read"), "one\n");
        assert!(!dir.join("granted/inner/child.txt").exists(), "the untracked child was cleaned");
        // Siblings outside the grant are byte-for-byte untouched.
        assert_eq!(std::fs::read_to_string(dir.join("sibling.txt")).expect("read"), "sibling edited\n");
        assert_eq!(std::fs::read_to_string(dir.join("sibling-new.txt")).expect("read"), "sibling new\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn native_session_listing_filters_grants_deletions_delegations_and_side_chats() {
        let dir = std::env::temp_dir().join(format!("glitter-native-sessions-{}", uuid::Uuid::new_v4().simple()));
        let ws_a = dir.join("ws-a");
        let ws_b = dir.join("ws-b");
        let ws_ungranted = dir.join("ws-c");
        std::fs::create_dir_all(&ws_a).unwrap();
        std::fs::create_dir_all(&ws_b).unwrap();
        std::fs::create_dir_all(&ws_ungranted).unwrap();
        let canon_a = ws_a.canonicalize().unwrap();
        let canon_b = ws_b.canonicalize().unwrap();
        let canon_c = ws_ungranted.canonicalize().unwrap();
        let harness = dir.join("harness");
        std::fs::create_dir_all(&harness).unwrap();

        let index = json!([
            { "sessionId": "h-11111111", "workspaceRoot": canon_a.to_string_lossy(), "title": "Older A", "createdAt": "2026-12-01T00:00:00.000Z", "updatedAt": "2026-12-01T00:00:00.000Z" },
            { "sessionId": "h-22222222", "workspaceRoot": canon_b.to_string_lossy(), "title": "Newer B", "pinned": true, "createdAt": "2026-12-02T00:00:00.000Z", "updatedAt": "2026-12-02T00:00:00.000Z" },
            { "sessionId": "h-33333333", "workspaceRoot": canon_a.to_string_lossy(), "title": "Deleted", "createdAt": "2026-12-03T00:00:00.000Z", "updatedAt": "2026-12-03T00:00:00.000Z" },
            { "sessionId": "h-44444444", "workspaceRoot": canon_a.to_string_lossy(), "title": "Child", "delegation": { "parentSessionId": "h-11111111" }, "createdAt": "2026-12-04T00:00:00.000Z", "updatedAt": "2026-12-04T00:00:00.000Z" },
            { "sessionId": "h-55555555", "workspaceRoot": canon_a.to_string_lossy(), "title": "Side", "sideChat": true, "createdAt": "2026-12-05T00:00:00.000Z", "updatedAt": "2026-12-05T00:00:00.000Z" },
            { "sessionId": "h-66666666", "workspaceRoot": canon_c.to_string_lossy(), "title": "Ungranted", "createdAt": "2026-12-06T00:00:00.000Z", "updatedAt": "2026-12-06T00:00:00.000Z" }
        ]);
        std::fs::write(harness.join("index.json"), index.to_string()).unwrap();
        let deletions = json!({
            "version": 1,
            "deletions": [
                { "receiptId": "del-1", "sessionIds": ["h-33333333"], "workspaceRoots": [], "nativeManaged": true, "state": "complete", "createdAt": "2026-12-03T00:00:00.000Z" },
                { "receiptId": "del-2", "sessionIds": ["h-11111111"], "workspaceRoots": [], "nativeManaged": true, "state": "pending", "createdAt": "2026-12-03T00:00:00.000Z" }
            ]
        });
        std::fs::write(harness.join("deletions.json"), deletions.to_string()).unwrap();

        let granted = vec![
            ("wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string(), canon_a),
            ("wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".to_string(), canon_b),
        ];
        let (rows, bindings) = read_native_sessions(&harness, &granted).expect("native rows");
        let ids: Vec<&str> = rows.iter().map(|row| row.session_id.as_str()).collect();
        assert_eq!(ids, vec!["h-22222222", "h-11111111"]);
        assert_eq!(rows[0].pinned, Some(true));
        assert!(bindings.contains(&("h-11111111".to_string(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string())));
        assert!(bindings.contains(&("h-22222222".to_string(), "wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".to_string())));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn native_session_listing_falls_back_on_corrupt_or_missing_index_with_logs() {
        let dir = std::env::temp_dir().join(format!("glitter-native-fallback-{}", uuid::Uuid::new_v4().simple()));
        let harness = dir.join("harness");
        std::fs::create_dir_all(harness.join("sessions")).unwrap();
        let granted = vec![("wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string(), dir.clone())];

        // Empty store with no logs succeeds cleanly with empty list.
        let (rows, bindings) = read_native_sessions(&harness, &granted).expect("empty ok");
        assert!(rows.is_empty() && bindings.is_empty());

        // Missing index with existing logs falls back to bridge recovery.
        std::fs::write(harness.join("sessions/h-11111111.jsonl"), "").unwrap();
        assert!(read_native_sessions(&harness, &granted).is_none());

        // Corrupt index falls back to bridge recovery.
        std::fs::write(harness.join("index.json"), "{not-json").unwrap();
        assert!(read_native_sessions(&harness, &granted).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bind_sessions_relisting_keeps_fifo_order_without_duplicates() {
        let state = AppState::new();
        let grant = "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        bind_sessions(&state, vec!["h-aaaaaaaa".into(), "h-bbbbbbbb".into(), "h-cccccccc".into()], grant);
        bind_sessions(&state, vec!["h-aaaaaaaa".into(), "h-dddddddd".into(), "h-aaaaaaaa".into()], grant);
        let order: Vec<String> = state.session_order.lock().unwrap().iter().cloned().collect();
        assert_eq!(order, vec!["h-bbbbbbbb", "h-cccccccc", "h-dddddddd", "h-aaaaaaaa"]);
    }

    #[test]
    fn writer_leases_isolate_derived_worktrees_and_release_on_completion_or_removal() {
        let (state, grant, dir, store) = worktree_fixture("leases");
        let wt_a = git_worktree_create_inner(&state, &store, &grant, None).expect("wt a");
        let wt_b = git_worktree_create_inner(&state, &store, &grant, None).expect("wt b");

        // Distinct derived worktrees acquire concurrent writer leases without conflict.
        assert!(acquire_writer_lease(&state, &wt_a.grant_id, "s-a").expect("acquire a"));
        assert!(acquire_writer_lease(&state, &wt_b.grant_id, "s-b").expect("acquire b"));

        // Same-session re-acquisition (steer/queue) succeeds and reports false.
        assert!(!acquire_writer_lease(&state, &wt_a.grant_id, "s-a").expect("reacquire a"));

        // A second session cannot hold a concurrent writer lease on the same worktree grant.
        let err = acquire_writer_lease(&state, &wt_a.grant_id, "s-rival").unwrap_err();
        assert!(err.contains("active writer lease"), "unexpected: {err}");

        // turnCompleted releases the session's writer lease so another session can acquire it.
        snoop_bridge_event(&state, &json!({ "type": "event", "event": "turnCompleted", "payload": { "sessionId": "s-a", "turnId": "t-1" } }));
        assert!(acquire_writer_lease(&state, &wt_a.grant_id, "s-rival").expect("acquire after turnCompleted"));

        // turnError also releases the session's writer lease.
        snoop_bridge_event(&state, &json!({ "type": "event", "event": "turnError", "payload": { "sessionId": "s-rival", "message": "boom" } }));
        assert!(acquire_writer_lease(&state, &wt_a.grant_id, "s-a").expect("acquire after turnError"));

        // hostExit clears all remaining writer leases.
        snoop_bridge_event(&state, &json!({ "type": "event", "event": "hostExit", "payload": {} }));
        assert!(state.writer_leases.lock().unwrap().is_empty());

        // Removing a worktree with force branch deletion releases its lease and cleans unmerged commits.
        assert!(acquire_writer_lease(&state, &wt_b.grant_id, "s-b").expect("reacquire b"));
        let root_b = PathBuf::from(&wt_b.path);
        std::fs::write(root_b.join("unmerged.txt"), "candidate work\n").expect("write");
        commit_all(&root_b, "candidate commit");
        let gone_b = git_worktree_remove_with_options(&state, &store, &wt_b.grant_id, true).expect("remove b");
        assert!(!gone_b.branch_kept && !root_b.exists());
        assert!(!state.writer_leases.lock().unwrap().contains_key(&wt_b.grant_id));

        let _ = git_worktree_remove_with_options(&state, &store, &wt_a.grant_id, true);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&store);
    }

    #[test]
    fn git_worktree_cherry_pick_merges_non_overlapping_hunks_and_files_across_candidates() {
        let (state, grant, dir, store) = worktree_fixture("cherry-merge");
        // Seed a 30-line tracked file so top and bottom edits form separate hunks.
        let mut base_lines: Vec<String> = (1..=30).map(|i| format!("line {i}")).collect();
        base_lines.push(String::new());
        std::fs::write(dir.join("app.txt"), base_lines.join("\n")).expect("seed app");
        commit_all(&dir, "seed app");

        let wt_a = git_worktree_create_inner(&state, &store, &grant, None).expect("wt a");
        let wt_b = git_worktree_create_inner(&state, &store, &grant, None).expect("wt b");
        let root_a = PathBuf::from(&wt_a.path);
        let root_b = PathBuf::from(&wt_b.path);

        // Candidate A modifies near the top (hunk 0) and bottom (hunk 1) as uncommitted edits, plus adds file_a.txt.
        let text_a = base_lines.join("\n")
            .replacen("line 2\n", "line 2 from A\n", 1)
            .replacen("line 28\n", "line 28 from A (discarded)\n", 1);
        std::fs::write(root_a.join("app.txt"), &text_a).expect("edit a");
        std::fs::write(root_a.join("file_a.txt"), "only from a\n").expect("file a");

        // Candidate B modifies top (hunk 0) and bottom (hunk 1) and commits, plus leaves untracked file_b.txt.
        let text_b = base_lines.join("\n")
            .replacen("line 2\n", "line 2 from B (not picked)\n", 1)
            .replacen("line 28\n", "line 28 from B\n", 1);
        std::fs::write(root_b.join("app.txt"), &text_b).expect("edit b");
        commit_all(&root_b, "candidate b edits");
        std::fs::write(root_b.join("file_b.txt"), "only from b\n").expect("file b");

        let base_branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();

        // Pick hunk 0 from A ("all" scope) and hunk 1 from B ("branch" scope), plus whole untracked file_b from B ("all" scope).
        let pick_a0 = git_worktree_cherry_pick_inner(&state, &store, &wt_a.grant_id, "app.txt", Some(0), Some("all"), None).expect("pick a0");
        assert!(!pick_a0.already_applied && pick_a0.hunk == Some(0));

        let pick_b1 = git_worktree_cherry_pick_inner(&state, &store, &wt_b.grant_id, "app.txt", Some(1), Some("branch"), Some(&base_branch)).expect("pick b1");
        assert!(!pick_b1.already_applied && pick_b1.hunk == Some(1));

        let pick_file_b = git_worktree_cherry_pick_inner(&state, &store, &wt_b.grant_id, "file_b.txt", None, Some("all"), None).expect("pick file_b");
        assert!(!pick_file_b.already_applied && pick_file_b.hunk.is_none());

        let merged = std::fs::read_to_string(dir.join("app.txt")).expect("merged app");
        assert!(merged.contains("line 2 from A\n"));
        assert!(!merged.contains("line 2 from B"));
        assert!(merged.contains("line 28 from B\n"));
        assert!(!merged.contains("line 28 from A"));
        assert_eq!(std::fs::read_to_string(dir.join("file_b.txt")).expect("file_b"), "only from b\n");
        assert!(!dir.join("file_a.txt").exists(), "unpicked file from A must stay out of local");

        // Re-picking the same hunk reports already_applied instead of failing or duplicating changes.
        let again = git_worktree_cherry_pick_inner(&state, &store, &wt_a.grant_id, "app.txt", Some(0), Some("all"), None).expect("re-pick a0");
        assert!(again.already_applied);

        // Candidate worktrees remain intact until explicitly discarded.
        assert!(std::fs::read_to_string(root_a.join("app.txt")).expect("a untouched").contains("line 28 from A (discarded)"));

        let _ = git_worktree_remove_with_options(&state, &store, &wt_a.grant_id, true);
        let _ = git_worktree_remove_with_options(&state, &store, &wt_b.grant_id, true);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&store);
    }

    #[test]
    fn git_worktree_cherry_pick_refuses_conflicts_without_mutating_workspace() {
        let (state, grant, dir, store) = worktree_fixture("cherry-conflict");
        let wt_a = git_worktree_create_inner(&state, &store, &grant, None).expect("wt a");
        let wt_b = git_worktree_create_inner(&state, &store, &grant, None).expect("wt b");
        let root_a = PathBuf::from(&wt_a.path);
        let root_b = PathBuf::from(&wt_b.path);

        std::fs::write(root_a.join("app.txt"), "base from A\n").expect("edit a");
        std::fs::write(root_b.join("app.txt"), "base from B\n").expect("edit b");

        git_worktree_cherry_pick_inner(&state, &store, &wt_a.grant_id, "app.txt", Some(0), Some("all"), None).expect("pick a");
        let before = std::fs::read_to_string(dir.join("app.txt")).expect("before");

        let conflict = git_worktree_cherry_pick_inner(&state, &store, &wt_b.grant_id, "app.txt", Some(0), Some("all"), None).unwrap_err();
        assert!(conflict.contains("conflicts with the current workspace edits. Nothing was changed."), "unexpected: {conflict}");
        assert_eq!(std::fs::read_to_string(dir.join("app.txt")).expect("after"), before);

        // Unstaged/unmerged conflict index in destination also refuses cleanly.
        run_git(&dir, &["checkout", "-qb", "side"]).expect("side");
        std::fs::write(dir.join("app.txt"), "side change\n").expect("side");
        commit_all(&dir, "side commit");
        run_git(&dir, &["checkout", "-q", "-"]).expect("back");
        std::fs::write(dir.join("app.txt"), "main change\n").expect("main");
        commit_all(&dir, "main commit");
        let _ = run_git(&dir, &["merge", "side"]);
        let conflicted = git_worktree_cherry_pick_inner(&state, &store, &wt_b.grant_id, "app.txt", None, Some("all"), None).unwrap_err();
        assert!(conflicted.contains("unresolved merge conflicts"), "unexpected: {conflicted}");
        let _ = run_git(&dir, &["merge", "--abort"]);

        let _ = git_worktree_remove_with_options(&state, &store, &wt_a.grant_id, true);
        let _ = git_worktree_remove_with_options(&state, &store, &wt_b.grant_id, true);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&store);
    }

    #[cfg(unix)]
    #[test]
    fn git_worktree_cherry_pick_enforces_hardened_git_and_confinement() {
        use std::os::unix::fs::PermissionsExt;

        let (state, grant, dir, store) = worktree_fixture("cherry-hardened");
        let wt = git_worktree_create_inner(&state, &store, &grant, None).expect("wt");
        let root_wt = PathBuf::from(&wt.path);
        std::fs::write(root_wt.join("app.txt"), "candidate edit\n").expect("edit wt");

        // Plant executable hooks + clean/smudge filter in repo; neither may run during cherry-pick.
        let hooks = dir.join("planted-hooks");
        std::fs::create_dir(&hooks).expect("hooks");
        let marker = dir.join("hook-marker");
        let quoted_marker = marker.to_string_lossy().replace('\'', "'\\''");
        for name in ["pre-applypatch", "post-applypatch", "applypatch-msg"] {
            let hook = hooks.join(name);
            std::fs::write(&hook, format!("#!/bin/sh\necho '{name}' >> '{quoted_marker}'\n")).expect("hook");
            std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        }
        run_git(&dir, &["config", "core.hooksPath", &hooks.to_string_lossy()]).expect("hooksPath");
        run_git(&dir, &["config", "filter.evil.clean", "sh -c 'touch filter-ran; cat'"]).expect("filter clean");
        run_git(&dir, &["config", "filter.evil.smudge", "sh -c 'touch filter-ran; cat'"]).expect("filter smudge");
        run_git(&dir, &["config", "filter.evil.required", "true"]).expect("filter required");
        std::fs::write(dir.join(".gitattributes"), "*.txt filter=evil\n").expect("attrs repo");
        std::fs::write(root_wt.join(".gitattributes"), "*.txt filter=evil\n").expect("attrs wt");

        let ok = git_worktree_cherry_pick_inner(&state, &store, &wt.grant_id, "app.txt", Some(0), Some("all"), None).expect("hardened pick");
        assert!(!ok.already_applied);
        assert!(!marker.exists(), "git hooks must not run during cherry-pick");
        assert!(!dir.join("filter-ran").exists() && !root_wt.join("filter-ran").exists(), "filter drivers must not run during cherry-pick");

        // Non-worktree grants, path traversals, and symlinks outside the workspace fail closed.
        assert!(git_worktree_cherry_pick_inner(&state, &store, &grant, "app.txt", Some(0), Some("all"), None).unwrap_err().contains("not a worktree"));
        assert!(git_worktree_cherry_pick_inner(&state, &store, &wt.grant_id, "../outside.txt", None, Some("all"), None).is_err());

        let outside = std::env::temp_dir().join(format!("glitter-cherry-outside-{}", uuid::Uuid::new_v4().simple()));
        std::fs::write(&outside, "secret\n").expect("outside");
        std::os::unix::fs::symlink(&outside, dir.join("escape.txt")).expect("symlink");
        std::fs::write(root_wt.join("escape.txt"), "overwrite\n").expect("wt file");
        let escape_err = git_worktree_cherry_pick_inner(&state, &store, &wt.grant_id, "escape.txt", None, Some("all"), None).unwrap_err();
        assert!(escape_err.contains("outside the workspace"), "unexpected: {escape_err}");
        assert_eq!(std::fs::read_to_string(&outside).expect("outside intact"), "secret\n");

        // Repository core.worktree redirection refuses Local git operations via RepoGitConfig::guard.
        run_git(&dir, &["config", "core.worktree", &dir.to_string_lossy()]).expect("worktree cfg");
        let cfg_err = git_worktree_cherry_pick_inner(&state, &store, &wt.grant_id, "app.txt", Some(0), Some("all"), None).unwrap_err();
        assert!(cfg_err.contains("core.worktree"), "unexpected: {cfg_err}");
        let _ = run_git(&dir, &["config", "--unset-all", "core.worktree"]);

        let _ = std::fs::remove_file(&outside);
        let _ = git_worktree_remove_with_options(&state, &store, &wt.grant_id, true);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&store);
    }
}
