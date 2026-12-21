//! The Harness bridge: the sidecar process, its environment, the allowlisted
//! request path, session/approval snooping and per-worktree writer leases.

use super::*;

pub(crate) struct Bridge {
    pub(crate) child: Child,
    pub(crate) stdin: ChildStdin,
}

pub(crate) struct PendingCall {
    pub(crate) method: String,
    pub(crate) grant_id: Option<String>,
    pub(crate) sent_at: Instant,
}

pub(crate) const BRIDGE_METHODS: &[&str] = &[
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
    "harnessDoneContract",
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

pub(crate) const MAX_PENDING_CALLS: usize = 512;

/// Session-to-grant bindings kept natively; older ones are re-learned on the next listing.
pub(crate) const MAX_SESSION_BINDINGS: usize = 4096;

/// Session verbs take a renderer-nominated id; only bound ids may proceed.
pub(crate) fn require_session(state: &AppState, session_id: &str) -> Result<String, String> {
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
pub(crate) fn track_pending(state: &AppState, id: &str, method: &str, grant_id: Option<String>) -> Result<(), String> {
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
    pending.insert(id.to_string(), PendingCall { method: method.to_string(), grant_id, sent_at: Instant::now() });
    Ok(())
}

/// Verbs whose responses carry session ids that must be bound to the call's
/// grant. A fork's new id is bound here too: without it the fork could never
/// be resumed, and edit-and-resend would fail with "Thread is not open".
pub(crate) fn binds_sessions(method: &str) -> bool {
    matches!(method, "startSession" | "resumeSession" | "forkSession" | "listSessions")
}

/// Drop a tracked call that never made it to the bridge, so a retry with the
/// same renderer id is not refused as a duplicate.
pub(crate) fn untrack_pending(state: &AppState, id: &str) {
    if let Ok(mut pending) = state.pending.lock() {
        pending.remove(id);
    }
}

/// Attribute one bridge response line to its authorized call and bind any
/// sessions it carries. Best-effort by design: a malformed line must never
/// break the event relay, and a missing attribution binds nothing.
/// Lock order is grants -> sessions everywhere (see `remove_grant`), so the
/// liveness check and the insert below are atomic against revocation.
pub(crate) fn snoop_bridge_response(state: &AppState, value: &Value) {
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
                        let allowed =
                            *root_cache.entry(root).or_insert_with(|| Path::new(root) == grant_root.as_path() || PathBuf::from(root).canonicalize().is_ok_and(|canon| canon.starts_with(grant_root)));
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
    let resumed_running = resumed
        .filter(|session| session.get("status").and_then(Value::as_str) == Some("running"))
        .and_then(|session| Some((session.get("sessionId")?.as_str()?.to_string(), session.get("activeTurnId")?.as_str()?.to_string())));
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
pub(crate) fn bind_sessions(state: &AppState, session_ids: Vec<String>, grant_id: &str) {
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
pub(crate) fn snoop_bridge_event(state: &AppState, value: &Value) {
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
pub(crate) fn acquire_writer_lease(state: &AppState, grant_id: &str, session_id: &str) -> Result<bool, String> {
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

pub(crate) fn release_writer_lease_for_session(state: &AppState, session_id: &str) {
    if let Ok(mut leases) = state.writer_leases.lock() {
        leases.retain(|_, owner| owner != session_id);
    }
}

pub(crate) fn release_writer_lease_for_grant(state: &AppState, grant_id: &str) {
    if let Ok(mut leases) = state.writer_leases.lock() {
        leases.remove(grant_id);
    }
}

/// The built-in harness runs in the bridge (a trusted native-side process) and
/// calls providers itself, so its requests carry the keychain's provider keys.
/// The renderer never sees them: it reads masks through `provider_keys_get`.
pub(crate) fn inject_provider_keys(params: &mut Value) -> Result<(), String> {
    let keys = credentials::provider_keys_value()?;
    let object = params.as_object_mut().ok_or("Bridge parameters must be an object")?;
    object.insert("providerKeys".into(), serde_json::to_value(&keys).map_err(|err| err.to_string())?);
    Ok(())
}

pub(crate) fn inject_mcp_oauth(params: &mut Value) -> Result<(), String> {
    let tokens = credentials::mcp_oauth_tokens_value()?;
    let object = params.as_object_mut().ok_or("Bridge parameters must be an object")?;
    object.insert("mcpOAuthTokens".into(), serde_json::to_value(&tokens).map_err(|err| err.to_string())?);
    Ok(())
}

/// Debug builds run the bridge from the working tree through the developer's
/// Node; release builds never touch an ambient runtime (SEC-02).
#[cfg(debug_assertions)]
pub(crate) fn node_bin() -> Result<PathBuf, String> {
    which::which("node")
        .or_else(|_| {
            let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
            which::which_in("node", Some(augmented_path()), cwd)
        })
        .map_err(|_| "Node.js 24 or newer is required to run the Glitter bridge in development. Install Node and restart the app.".to_string())
}

#[cfg(debug_assertions)]
pub(crate) fn bridge_script<R: Runtime>(_app: &AppHandle<R>) -> Result<PathBuf, String> {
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
pub(crate) fn bridge_script<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let script = app.path().resolve("glitter-harness/index.js", BaseDirectory::Resource).map_err(|err| err.to_string())?;
    verify_bridge_script(&script)?;
    Ok(script)
}

#[cfg_attr(debug_assertions, allow(dead_code))]
pub(crate) fn verify_bridge_script(script: &Path) -> Result<(), String> {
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
pub(crate) fn sidecar_file_name() -> &'static str {
    "glitter-node"
}

/// Locate the bundled bridge runtime next to the app binary and validate it:
/// a real executable file (never a symlink planted beside the app), pinned by
/// digest for the process lifetime. Bundle signing/notarization is the outer
/// integrity layer; this check is the inner one.
#[cfg_attr(debug_assertions, allow(dead_code))]
pub(crate) fn sidecar_path(state: &AppState) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|err| format!("Could not locate the app binary: {err}"))?;
    let dir = exe.parent().ok_or("Could not locate the app binary directory")?;
    let candidate = dir.join(sidecar_file_name());
    let name = sidecar_file_name();
    let canonical = exec::validate_exec(&candidate.to_string_lossy(), &|file| file == name, "The Glitter bridge runtime")
        .map_err(|_| format!("The Glitter bridge runtime is missing from the installation ({}). Reinstall the app.", sidecar_file_name()))?;
    state.exec_pins.check(&canonical, "The Glitter bridge runtime")?;
    Ok(canonical)
}

/// A private handshake with the bundled host. The agent waits for this native
/// acknowledgement before a potentially mutating tool executes, so the
/// pre-turn census can be converted into a baseline without trusting the UI.
pub(crate) fn snapshot_barrier<R: Runtime>(app: &AppHandle<R>, payload: &Value) {
    let Some(session) = payload.get("sessionId").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 128) else {
        return;
    };
    let Some(turn) = payload.get("turnId").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 128) else {
        return;
    };
    let Some(item) = payload.get("itemId").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 256) else {
        return;
    };
    let Some(barrier) = payload.get("barrierId").and_then(Value::as_str).filter(|s| uuid::Uuid::parse_str(s).is_ok()) else {
        return;
    };
    let (session, turn, item, barrier) = (session.to_owned(), turn.to_owned(), item.to_owned(), barrier.to_owned());
    let handle = app.clone();
    std::thread::spawn(move || {
        let state = handle.state::<AppState>();
        if let Ok(grant) = require_session(&state, &session) {
            if let Ok(root) = grant_root(&state, &grant) {
                snapshot_window(
                    &root,
                    || {
                        if let Ok(mut snapshots) = state.snapshots.lock() {
                            snapshots.prepare_mutation(&grant, &root, &session, &turn);
                            // Best effort: a failed step checkpoint must never stop
                            // the tool or invalidate the whole turn's Undo state.
                            let _ = snapshots.capture_step(&grant, &root, &session, &turn, &item);
                        }
                    },
                    |(), clean| {
                        if !clean || snapshot_owner(&state, &grant, &session).ok().as_ref() != Some(&root) {
                            if let Ok(mut snapshots) = state.snapshots.lock() {
                                snapshots.invalidate_turn(&grant, &root, &session, &turn, "Workspace access or files changed while preparing the baseline. Undo is unavailable.");
                            }
                        }
                    },
                );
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
pub(crate) fn chatgpt_native<R: Runtime>(app: &AppHandle<R>, pid: u32, payload: &Value) {
    let Some(id) = payload.get("id").and_then(Value::as_str).filter(|id| uuid::Uuid::parse_str(id).is_ok()).map(str::to_owned) else {
        return;
    };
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

pub(crate) fn opens_chatgpt_authorization(url: &str) -> bool {
    if url.len() > 48 * 1024 {
        return false;
    }
    tauri::Url::parse(url).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("auth.openai.com")
            && url.port().is_none()
            && url.path() == "/api/accounts/authorize"
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
    })
}

pub(crate) fn open_chatgpt_authorization<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), String> {
    if !opens_chatgpt_authorization(url) {
        return Err("Invalid ChatGPT sign-in address.".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|_| "Could not open the browser for ChatGPT sign-in.".into())
}

pub(crate) fn spawn_bridge_stdio<R: Runtime>(mut child: Child, app: &AppHandle<R>) -> Result<Bridge, String> {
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
                                    let _ = handle.emit(
                                        "bridge-line",
                                        json!({ "type": "event", "event": "mcpOAuthChanged", "payload": { "status": { "serverUrl": canonical, "connected": false, "hasRefreshToken": false } } }),
                                    );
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
    Ok(Bridge { child, stdin })
}

/// Where the built-in harness keeps its threads: the app's own data folder,
/// private to the user. The bridge falls back to a home-folder path only when
/// it runs outside the app (tests, smoke scripts).
pub(crate) fn harness_env<R: Runtime>(app: &AppHandle<R>, cmd: &mut std::process::Command) {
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

pub(crate) fn cached_browser_bins(cache: &Path, full: &str, shell: &str) -> Vec<PathBuf> {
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
    installed.sort_unstable_by_key(|a| std::cmp::Reverse((a.0, a.1)));
    installed.into_iter().map(|(_, _, path)| path).collect()
}

/// Prefer the bundled Playwright revision and system channels before trying
/// other managed Chromium installations. Rust approves every candidate.
pub(crate) fn resolve_browser_bin(state: &AppState) -> Option<PathBuf> {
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
        let canonical = exec::validate_exec(
            &path.to_string_lossy(),
            &|name| matches!(name, "Google Chrome for Testing" | "Google Chrome" | "Chromium" | "Microsoft Edge" | "chrome" | "chrome-headless-shell"),
            "Chromium",
        )
        .ok()?;
        state.exec_pins.check(&canonical, "Chromium").ok()?;
        Some(canonical)
    })
}

pub(crate) fn browser_env(state: &AppState, cmd: &mut std::process::Command) {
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

pub(crate) fn spawn_bridge<R: Runtime>(app: &AppHandle<R>, state: &AppState) -> Result<Bridge, String> {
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

pub(crate) fn ensure_bridge<R: Runtime>(app: &AppHandle<R>, state: &AppState) -> Result<(), String> {
    let mut guard = state.bridge.lock().map_err(|err| err.to_string())?;
    let exited = if let Some(bridge) = guard.as_mut() { bridge.child.try_wait().map_err(|err| err.to_string())?.is_some() } else { false };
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
pub async fn bridge_request<R: Runtime>(app: AppHandle<R>, id: String, method: String, params: Value) -> Result<Value, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        bridge_request_impl(&state, &app, id, method, params)
    })
    .await
}

/// Native update verbs. `checkForUpdate` answers whether a feed announced a
/// newer build, `installUpdate` starts a background download-and-install and
/// reports through events, and `relaunchApp` replaces the process.
pub(crate) fn handle_update<R: Runtime>(state: &AppState, app: &AppHandle<R>, method: &str, params: &Value) -> Result<Value, String> {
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

pub(crate) fn bridge_request_impl<R: Runtime>(state: &AppState, app: &AppHandle<R>, id: String, method: String, params: Value) -> Result<Value, String> {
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
            params.as_object_mut().ok_or("Bridge parameters must be an object")?.insert("workspaceRoot".into(), Value::String(root.to_string_lossy().into_owned()));
        }
    }
    if method == "harnessDoneContract" {
        let grant_id = params.get("grantId").and_then(Value::as_str).unwrap_or("").to_string();
        let root = grant_root(state, &grant_id)?;
        params.as_object_mut().ok_or("Bridge parameters must be an object")?.insert("workspaceRoot".into(), Value::String(root.to_string_lossy().into_owned()));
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
        let mut bound_grant = grant_id.clone();
        if method == "forkSession" {
            if let Some(target_grant) = object.remove("targetGrantId").and_then(|value| value.as_str().map(str::to_string)) {
                let store = worktree_store_for(app, state, &target_grant)?;
                if !is_same_repo_worktree(state, &store, &grant_id, &target_grant) {
                    return Err("A branched thread must target a worktree derived from the same repository.".into());
                }
                let target_root = grant_root(state, &target_grant)?;
                object.insert("targetWorkspaceRoot".into(), Value::String(target_root.to_string_lossy().into_owned()));
                bound_grant = target_grant;
            }
        }
        call_grant = Some(bound_grant);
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
            let origin = worktree_store_for(app, state, &grant_id).ok().and_then(|store| worktree_origin(state, &store, &root));
            let scope = origin.clone().unwrap_or(root);
            params.as_object_mut().ok_or("Bridge parameters must be an object")?.insert("workspaceRoot".into(), Value::String(scope.to_string_lossy().into_owned()));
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
        "compactSession"
            | "compactSpan"
            | "inspectContext"
            | "setContextEvictions"
            | "setContextPins"
            | "closeSession"
            | "sessionHistory"
            | "readChildSession"
            | "listSkills"
            | "harnessMcp"
            | "harnessMcpConfig"
            | "harnessMcpAddServer"
            | "harnessMcpRemoveServer"
            | "harnessMcpOAuthStart"
            | "sendTurn"
            | "steerTurn"
            | "unqueueTurn"
            | "cancelTurn"
            | "respondUserInput"
            | "setApprovalMode"
            | "setModel"
            | "setOrchestrator"
            | "setSessionOption"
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
        snapshot_window(
            &root,
            || {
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
                        params
                            .as_object_mut()
                            .ok_or("Bridge parameters must be an object")?
                            .insert("workspaceRestores".into(), serde_json::to_value(restored).map_err(|_| "Restored file context is unavailable.")?);
                    }
                }
                Ok::<(), String>(())
            },
            |result, clean| {
                let owner = snapshot_owner(state, &grant, &session);
                if !clean || owner.as_ref().ok() != Some(&root) {
                    if let Ok(mut snapshots) = state.snapshots.lock() {
                        snapshots.invalidate_request(&id, "Workspace access or files changed during the initial scan. Undo is unavailable.");
                    }
                }
                if owner? != root {
                    return Err("Workspace access changed during the initial scan.".into());
                }
                result
            },
        )?;
        let is_derived_worktree = worktree_store_for(app, state, &grant).ok().is_some_and(|store| root.starts_with(&store));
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
    let session_to_release = if matches!(method.as_str(), "closeSession" | "deleteSession") { params.get("sessionId").and_then(Value::as_str).map(str::to_string) } else { None };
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
pub(crate) fn send_bridge_request<R: Runtime>(state: &AppState, app: &AppHandle<R>, id: &str, method: &str, params: Value) -> Result<Value, String> {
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

pub(crate) fn shutdown_bridge(state: &AppState) {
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
