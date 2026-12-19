//! The app log and security audit log: rotation, a shared write guard, redaction of
//! secrets before anything is written, diagnostics and support paths.

use super::*;

pub(crate) static SECURITY_AUDIT: OnceLock<PathBuf> = OnceLock::new();

pub(crate) static APP_LOG_PATH: OnceLock<PathBuf> = OnceLock::new();

pub(crate) static LOG_WRITE: Mutex<()> = Mutex::new(());

/// A grant id is a capability handle, so logs carry only a prefix: a log reader
/// (crash reporter, `log show`, support bundle) must not harvest working ids.
pub(crate) fn grant_tag(grant_id: &str) -> &str {
    &grant_id[..grant_id.len().min(12)]
}

pub(crate) fn log_write_guard() -> std::sync::MutexGuard<'static, ()> {
    LOG_WRITE.lock().unwrap_or_else(|error| error.into_inner())
}

pub(crate) fn rotate_if_large(path: &Path, limit: u64) -> Result<(), String> {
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

pub(crate) fn append_audit_line(path: &Path, line: &str) -> Result<(), String> {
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

pub(crate) fn write_security_audit(line: &str) -> Result<(), String> {
    let path = SECURITY_AUDIT.get().ok_or("Security audit log is unavailable")?;
    append_audit_line(path, line)
}

pub(crate) const APP_LOG_LIMIT: u64 = 2 * 1024 * 1024;

/// Keep PEM body lines out of OS logs as well as the labelled header.
pub(crate) fn redact_stderr_line(line: &str, private_key: &mut bool) -> Option<String> {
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

pub(crate) fn redact_log_detail(detail: &str) -> String {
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
pub(crate) fn credential_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.'
}

/// `body` chars followed by a non-credential boundary: mirrors the trailing
/// `\b` in the JS-side formats so a longer run is not clipped into a match.
pub(crate) fn counted_token(run: &str, prefix: &str, body: &dyn Fn(u8) -> bool, min: usize, max: usize) -> bool {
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
pub(crate) fn dotted_secret(parts: &[&str]) -> bool {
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
pub(crate) fn unlabelled_secret(detail: &str) -> bool {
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

pub(crate) fn app_log_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_log_dir().map_err(|err| err.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|err| format!("Could not create log directory: {err}"))?;
    Ok(dir.join("glitter.log"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiagnosticsSnapshot {
    pub(crate) os: &'static str,
    pub(crate) arch: &'static str,
    pub(crate) log_tail: Vec<String>,
}

pub(crate) fn log_tail(path: &Path, max_lines: usize, window: u64) -> Result<Vec<String>, String> {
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

pub(crate) fn append_log_line(path: &Path, level: &str, event: &str, detail: &str) -> Result<(), String> {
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

pub(crate) fn native_log(level: &str, event: &str, detail: &str) {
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
pub fn append_app_log(app: AppHandle, level: String, event: String, detail: String) -> Result<(), String> {
    let path = app_log_path(&app)?;
    append_log_line(&path, &level, &event, &detail)
}

#[tauri::command]
pub fn open_log_folder(app: AppHandle) -> Result<String, String> {
    let path = app_log_path(&app)?;
    if !path.exists() {
        std::fs::write(&path, "").map_err(|err| format!("Could not create app log: {err}"))?;
    }
    let folder = path.parent().ok_or("Log directory is unavailable")?;
    app.opener().open_path(folder.to_string_lossy(), None::<&str>).map_err(|err| err.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

pub(crate) fn harness_session_log_file(base: &Path, session_id: &str) -> Result<PathBuf, String> {
    if !valid_session_id(session_id) || !session_id.starts_with("h-") {
        return Err("That Harness session identifier is not valid.".into());
    }
    Ok(base.join("harness").join("sessions").join(format!("{session_id}.jsonl")))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SupportPaths {
    pub(crate) app_log_path: String,
    pub(crate) session_log_path: Option<String>,
}

/// App-owned paths only: the app log and a Harness session's own log file.
#[tauri::command]
pub fn support_paths(app: AppHandle, session_id: Option<String>) -> Result<SupportPaths, String> {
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
pub fn open_config_file(app: AppHandle) -> Result<(), String> {
    let path = store_document_path(&app)?;
    if !path.is_file() {
        return Err("The settings file is not available yet. Change a setting, then try again.".into());
    }
    app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|err| format!("Could not open the settings file: {err}"))
}

#[tauri::command]
pub async fn diagnostics_snapshot(app: AppHandle) -> Result<DiagnosticsSnapshot, String> {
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
