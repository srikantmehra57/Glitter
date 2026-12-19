//! The renderer's settings document on disk: bounded, fsync'd atomic writes through
//! temp files under one write lock, repair from the last good copy, and the
//! native read of the Terminal preference.

use super::*;

/// Cap on the persisted settings document. It reuses the IPC body budget so
/// the two guards can never disagree: `ipc_body_oversized` refuses an
/// oversized `persist_store_atomic` body before this command runs, so this
/// check is the backstop that keeps the writer's contract honest — and the
/// one place the cap is stated if the IPC budget ever moves.
pub(crate) const STORE_DOCUMENT_LIMIT: usize = IPC_BODY_LIMIT;

/// The store document path, resolved exactly as `tauri-plugin-store` resolves it
/// (its `store.rs` uses `BaseDirectory::AppData`), so the atomic writer below
/// and the plugin's reader always agree on one file.
pub(crate) fn store_document_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().resolve("glitter.json", BaseDirectory::AppData).map_err(|err| format!("Could not resolve the settings path: {err}"))
}

pub(crate) fn write_fsync(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = std::fs::File::create(path).map_err(|err| format!("Could not write {}: {err}", path.display()))?;
    file.write_all(bytes).map_err(|err| format!("Could not write {}: {err}", path.display()))?;
    file.sync_all().map_err(|err| format!("Could not flush {}: {err}", path.display()))?;
    Ok(())
}

pub(crate) fn store_document_is_valid(path: &Path) -> bool {
    std::fs::read(path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).map(|value| value.is_object()).unwrap_or(false)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoreRepair {
    /// `ok` | `restored` | `quarantined` | `empty`.
    pub(crate) status: String,
    pub(crate) restored_from: Option<String>,
    pub(crate) quarantined_to: Option<String>,
}

/// Make the store document safe to read before hydration. A file that will not
/// parse is preserved as `glitter.json.corrupt` rather than overwritten —
/// the next save must never silently replace a damaged file with defaults —
/// and the newest complete fallback is restored in its place.
pub(crate) fn repair_store_files(target: &Path) -> Result<StoreRepair, String> {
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
pub(crate) static STORE_WRITE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) static STORE_TEMP_SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// The native side enforces this preference even when the renderer asks to
/// open a PTY directly. Older settings used `disableShell` for this pane.
pub(crate) fn terminal_is_disabled(path: &Path) -> Result<bool, String> {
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
pub(crate) fn is_store_temp_name(name: &str) -> bool {
    name == "glitter.json.tmp" || name.starts_with("glitter.json.tmp.")
}

pub(crate) fn write_store_document(dir: &Path, json: &str) -> Result<(), String> {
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
pub async fn persist_store_atomic(app: AppHandle, json: String) -> Result<(), String> {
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
pub async fn repair_store_document(app: AppHandle) -> Result<StoreRepair, String> {
    blocking(move || repair_store_files(&store_document_path(&app)?)).await
}
