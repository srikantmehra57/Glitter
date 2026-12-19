//! Workspace grants: unguessable handles to folders the user picked, their
//! keyring persistence, path confinement, verification and revocation.

use super::*;

/// Unguessable grant handle: `wg-` + a v4 UUID from the OS CSPRNG.
pub(crate) fn mint_grant_id() -> String {
    format!("wg-{}", uuid::Uuid::new_v4().simple())
}

pub(crate) fn valid_grant_id(id: &str) -> bool {
    id.len() == 35 && id.starts_with("wg-") && id[3..].chars().all(|ch| ch.is_ascii_hexdigit())
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct StoredGrants {
    #[serde(default)]
    pub(crate) grants: Vec<StoredGrant>,
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct StoredGrant {
    pub(crate) id: String,
    pub(crate) path: String,
}

pub(crate) fn parse_grants(raw: &str) -> HashMap<String, PathBuf> {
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

pub(crate) fn render_grants(grants: &HashMap<String, PathBuf>) -> Result<String, String> {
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

pub(crate) fn load_grants() -> HashMap<String, PathBuf> {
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
pub(crate) fn persist_grants(grants: &HashMap<String, PathBuf>) -> Option<String> {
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
pub(crate) fn grant_root(state: &AppState, grant_id: &str) -> Result<PathBuf, String> {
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
pub(crate) fn path_within_grant(state: &AppState, grant_id: &str, path: &Path) -> Result<bool, String> {
    let root = grant_root(state, grant_id)?;
    let Ok(canon) = path.canonicalize() else {
        return Ok(false);
    };
    Ok(canon.starts_with(&root))
}

/// Drop every binding owned (directly or via its session) by a revoked grant.
/// Called after the grant leaves the map; the snoop path holds the grants
/// lock across its check+insert, so a response racing revocation either lands
/// first (and is dropped here) or sees the grant gone (and binds nothing).
pub(crate) fn drop_grant_bindings(state: &AppState, grant_id: &str) -> Vec<String> {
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

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderGrant {
    pub(crate) path: String,
    pub(crate) grant_id: String,
    /// None when the grant reached the keyring. Some(reason) when it only
    /// exists in memory, so the renderer can say the access dies on restart
    /// instead of the folder silently going ungranted at next launch.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) warning: Option<String>,
}

/// Grant-minting core shared by the picker and tests: dedupe by canonical
/// root, mint an id, and persist — a keyring failure becomes a warning, never
/// a failed grant.
pub(crate) fn mint_grant(state: &AppState, canon: PathBuf) -> Result<FolderGrant, String> {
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
pub async fn pick_folder(app: AppHandle, window: tauri::WebviewWindow) -> Result<Option<FolderGrant>, String> {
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
pub(crate) struct GrantCheck {
    pub(crate) id: String,
    pub(crate) path: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GrantVerdict {
    pub(crate) id: String,
    pub(crate) ok: bool,
    /// Canonical root, returned only for ids the caller already holds — lets
    /// the renderer heal a stale non-canonical path without a grant listing.
    pub(crate) path: Option<String>,
}

/// Verify-only reconciliation: the renderer submits the (id, path) pairs it
/// holds and learns which are live. There is deliberately no grant listing —
/// enumerating every id+path would hand any renderer script all capabilities.
#[tauri::command]
pub async fn verify_grants(app: AppHandle, entries: Vec<GrantCheck>) -> Result<Vec<GrantVerdict>, String> {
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

/// Take a grant out of the table together with the worktree grants derived
/// from it, and return every revoked id. A worktree with nothing uncommitted is
/// removed from disk; one that still holds changes is left in place for the
/// user to recover with git, since nothing here asked to discard them.
pub(crate) fn revoke_grant(state: &AppState, stores: &[PathBuf], grant_id: &str) -> Result<Vec<String>, String> {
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
pub async fn remove_grant(app: AppHandle, grant_id: String) -> Result<(), String> {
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
