use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::{git_worktree_remove_inner, worktree_store_for, AppState};

static CLEANUP_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    receipt_id: String,
    session_ids: Vec<String>,
    workspace_roots: Vec<String>,
    native_managed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Payload {
    receipt: Receipt,
    #[serde(default)]
    remaining_workspace_roots: Vec<String>,
}

fn grants_for_root(state: &AppState, root: &Path) -> Vec<String> {
    let Ok(grants) = state.grants.lock() else { return Vec::new() };
    grants
        .iter()
        .filter(|(_, path)| match (path.canonicalize(), root.canonicalize()) {
            (Ok(path), Ok(root)) => path == root,
            _ => false,
        })
        .map(|(id, _)| id.clone())
        .collect()
}

fn notice<R: Runtime>(app: &AppHandle<R>, receipt_id: &str, level: &str, message: &str) {
    let _ = app.emit(
        "bridge-line",
        json!({ "type": "event", "event": "threadCleanup", "payload": { "receiptId": receipt_id, "level": level, "message": message } }),
    );
}

/// Drain one completed deletion receipt. Conversation deletion has already
/// committed; every operation here is idempotent and safe to replay.
pub fn cleanup<R: Runtime>(app: &AppHandle<R>, payload: Value) {
    let Ok(payload) = serde_json::from_value::<Payload>(payload) else { return };
    if !payload.receipt.native_managed {
        return;
    }
    let _guard = CLEANUP_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let state = app.state::<AppState>();
    let mut failures = Vec::new();

    for root in &payload.receipt.workspace_roots {
        let root = PathBuf::from(root);
        for grant in grants_for_root(&state, &root) {
            let _write = super::git_write_lock();
            if let Ok(mut snapshots) = state.snapshots.lock() {
                if let Ok(directory) = app.path().app_data_dir() {
                    let storage = directory.join("turn-snapshots");
                    if !storage.exists() { continue; }
                    if let Err(error) = snapshots.open(storage) {
                        failures.push(format!("saved file states: {error}"));
                        continue;
                    }
                    for session in &payload.receipt.session_ids {
                        if let Err(error) = snapshots.forget(&grant, session) {
                            failures.push(format!("saved file states: {error}"));
                        }
                    }
                }
            }
        }
    }

    let remaining: HashSet<PathBuf> = payload
        .remaining_workspace_roots
        .iter()
        .map(PathBuf::from)
        .collect();
    for root in &payload.receipt.workspace_roots {
        let root = PathBuf::from(root);
        if remaining.contains(&root) {
            continue;
        }
        let Some(grant) = grants_for_root(&state, &root).into_iter().next() else { continue };
        let Ok(store) = worktree_store_for(app, &state, &grant) else { continue };
        match git_worktree_remove_inner(&state, &store, &grant) {
            Ok(removed) => {
                if removed.branch_kept {
                    notice(
                        app,
                        &payload.receipt.receipt_id,
                        "info",
                        &format!("Worktree removed. Branch {} was kept because it has commits that are not on another branch.", removed.branch.unwrap_or_else(|| "the thread branch".into())),
                    );
                }
            }
            Err(error) => failures.push(format!("worktree: {error}")),
        }
    }

    if !failures.is_empty() {
        notice(
            app,
            &payload.receipt.receipt_id,
            "warning",
            &format!("The conversation was deleted, but native cleanup needs another pass: {}", failures.join("; ")),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn receipt_payload_is_bounded_to_the_deleted_ids_and_roots() {
        let payload: Payload = serde_json::from_value(json!({
            "receipt": {
                "receiptId": "del-1",
                "sessionIds": ["h-one", "h-child"],
                "workspaceRoots": ["/repo/worktree"],
                "nativeManaged": true
            },
            "remainingWorkspaceRoots": ["/repo"]
        }))
        .unwrap();
        assert_eq!(payload.receipt.session_ids, ["h-one", "h-child"]);
        assert_eq!(payload.remaining_workspace_roots, [PathBuf::from("/repo")]);
    }

    #[test]
    fn grants_match_only_the_same_canonical_root() {
        let root = std::env::temp_dir().join(format!("glitter-delete-root-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let state = AppState::new();
        state.grants.lock().unwrap().insert("wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(), root.clone());
        state.grants.lock().unwrap().insert("wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into(), root.join("missing"));
        assert_eq!(grants_for_root(&state, &root), ["wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]);
        assert!(grants_for_root(&state, &root.join("other-missing")).is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }
}
