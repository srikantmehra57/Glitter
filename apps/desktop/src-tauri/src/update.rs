//! D3.1 — in-app updates.
//!
//! The renderer names a channel, never a URL or an artifact. Both feeds are
//! constants here, the payload is fetched and installed by
//! `tauri-plugin-updater`, and its signature is verified against the public key
//! in `tauri.conf.json` before anything replaces the bundle. The plugin's own
//! commands are registered but no capability grants them, so the webview cannot
//! reach them directly: every update goes through the bridge allowlist below.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime};
use tauri_plugin_updater::{Error as UpdaterError, UpdaterExt};

use crate::native_log;

/// Rolling releases the release workflow rewrites on every tag. Fixed HTTPS
/// URLs, so the renderer can never point the updater at another host.
pub const FEED_STABLE: &str =
    "https://github.com/srikantmehra57/Glitter/releases/download/update-stable/latest.json";
pub const FEED_BETA: &str =
    "https://github.com/srikantmehra57/Glitter/releases/download/update-beta/latest.json";

/// Download progress: `{ downloaded, total }` (total is absent when the server
/// sends no length).
pub const EVENT_PROGRESS: &str = "update:progress";
/// Lifecycle: `{ phase: "downloading" | "installing" | "ready" | "failed", version?, message? }`.
pub const EVENT_STATE: &str = "update:state";

/// Release notes are shown in Settings, so they stay bounded.
const NOTES_MAX: usize = 4_000;
/// A check resolves a couple of HTTPS requests; this keeps a hung feed from
/// pinning a bridge thread for longer than the renderer is willing to wait.
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Channel {
    Stable,
    Beta,
}

impl Channel {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "stable" => Ok(Self::Stable),
            "beta" => Ok(Self::Beta),
            _ => Err("The update channel must be stable or beta.".into()),
        }
    }

    pub fn feed(self) -> &'static str {
        match self {
            Self::Stable => FEED_STABLE,
            Self::Beta => FEED_BETA,
        }
    }
}

/// Which version a feed announced, for Settings → About.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

/// One install at a time; a second request while one runs is refused rather
/// than racing the bundle.
#[derive(Default)]
pub struct Updates {
    running: AtomicBool,
    /// An install finished; the bundle on disk is newer than this process.
    ready: AtomicBool,
    /// Running total for the listener, since the plugin reports chunk lengths.
    downloaded: AtomicU64,
}

impl Updates {
    /// Reserves the install slot, or reports that one is already running.
    pub fn begin(&self) -> bool {
        if self.running.swap(true, Ordering::SeqCst) {
            return false;
        }
        self.ready.store(false, Ordering::SeqCst);
        true
    }

    /// The installed bundle is now newer than the running process.
    pub fn mark_ready(&self) {
        self.ready.store(true, Ordering::SeqCst);
    }

    pub fn ready(&self) -> bool {
        self.ready.load(Ordering::SeqCst)
    }

    pub fn finish(&self) {
        self.running.store(false, Ordering::SeqCst);
        self.downloaded.store(0, Ordering::SeqCst);
    }

    pub fn busy(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }
}

/// Copy for a failed check or install. Plugin errors are mostly transparent
/// wrappers around a URL, a path or a decoder, so each class gets one sentence
/// a person can act on instead; the detail goes to the log, not the UI.
pub fn reason(error: &UpdaterError) -> String {
    match error {
        UpdaterError::Minisign(_) | UpdaterError::Base64(_) | UpdaterError::SignatureUtf8(_) => {
            "The downloaded update failed its signature check, so nothing was installed.".into()
        }
        UpdaterError::ReleaseNotFound | UpdaterError::Serialization(_) => {
            "The update feed did not offer a build for this version.".into()
        }
        UpdaterError::TargetNotFound(_) | UpdaterError::TargetsNotFound(_) => {
            "The update feed has no build for this Mac.".into()
        }
        UpdaterError::UnsupportedArch | UpdaterError::UnsupportedOs => {
            "This update does not support this Mac.".into()
        }
        UpdaterError::EmptyEndpoints => "No update feed is configured.".into(),
        UpdaterError::PreviousAppNotRestored(_) => {
            "The update could not be installed and the previous copy could not be put back. Reinstall Glitter from the release page.".into()
        }
        UpdaterError::Io(_) | UpdaterError::Reqwest(_) | UpdaterError::Network(_) => {
            "The update could not be downloaded. Check the connection and try again.".into()
        }
        _ => "The update failed. Try again, or download the latest release by hand.".into(),
    }
}

/// A found release, or none. Runs the check on a worker future and waits a
/// bounded time, so a stalled feed never pins the calling bridge thread forever.
pub fn check<R: Runtime>(app: &AppHandle<R>, channel: Channel) -> Result<Option<UpdateInfo>, String> {
    let (send, receive) = mpsc::channel();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = send.send(ready(&handle, channel).await);
    });
    match receive.recv_timeout(CHECK_TIMEOUT) {
        Ok(found) => found,
        Err(_) => {
            native_log("warn", "update.check", "timed out");
            Err("The update feed did not answer in time.".into())
        }
    }
}

/// Builds an updater for one fixed feed. The endpoint is chosen here, never by
/// the caller, and the public key comes from `tauri.conf.json`.
async fn ready<R: Runtime>(
    app: &AppHandle<R>,
    channel: Channel,
) -> Result<Option<UpdateInfo>, String> {
    let endpoint = channel
        .feed()
        .parse()
        .map_err(|_| "The update feed is not a valid URL.".to_string())?;
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|error| reason(&error))?
        .build()
        .map_err(|error| reason(&error))?;
    let found = updater.check().await;
    match found {
        Ok(update) => {
            native_log("info", "update.check", &format!("{channel:?}: {}", update.as_ref().map(|update| update.version.as_str()).unwrap_or("current")));
            Ok(update.map(|update| UpdateInfo {
                version: update.version,
                current_version: update.current_version,
                notes: update.body.map(|body| body.chars().take(NOTES_MAX).collect()),
                date: update.date.map(|date| date.to_string()),
            }))
        }
        Err(error) => {
            native_log("warn", "update.check", &error.to_string());
            Err(reason(&error))
        }
    }
}

/// Downloads, verifies and installs the announced release in the background,
/// reporting through `update:progress` and `update:state`. The caller owns the
/// `Updates` slot and releases it here when the attempt ends.
pub fn install<R: Runtime>(app: &AppHandle<R>, channel: Channel, updates: Arc<Updates>) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        emit_state(&handle, serde_json::json!({ "phase": "downloading" }));
        let outcome = run_install(&handle, channel, &updates).await;
        match outcome {
            Ok(version) => {
                updates.mark_ready();
                native_log("info", "update.install", &format!("{version} installed; waiting for a restart"));
                emit_state(&handle, serde_json::json!({ "phase": "ready", "version": version }));
            }
            Err(message) => {
                native_log("warn", "update.install", &message);
                emit_state(&handle, serde_json::json!({ "phase": "failed", "message": message }));
            }
        }
        updates.finish();
    });
}

async fn run_install<R: Runtime>(
    app: &AppHandle<R>,
    channel: Channel,
    updates: &Updates,
) -> Result<String, String> {
    let endpoint = channel
        .feed()
        .parse()
        .map_err(|_| "The update feed is not a valid URL.".to_string())?;
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|error| reason(&error))?
        .build()
        .map_err(|error| reason(&error))?;
    // Re-check at install time: the manifest is fetched over TLS but is not
    // itself signed, so an artifact is only installed while the feed announces
    // it now, and `requireSignedVersion` binds the signature to that version.
    let update = updater
        .check()
        .await
        .map_err(|error| reason(&error))?
        .ok_or_else(|| "That update is no longer offered.".to_string())?;
    let version = update.version.clone();
    updates.downloaded.store(0, Ordering::SeqCst);
    let progress = app.clone();
    let installing = app.clone();
    let installing_version = version.clone();
    let mut last = u64::MAX;
    update
        .download_and_install(
            move |chunk: usize, total: Option<u64>| {
                let downloaded = progress_tick(updates, chunk);
                // Report whole percentages, or every 256 KiB when the feed sends
                // no length: a fast download would otherwise emit an event per
                // chunk for a bar that only steps ~100 times.
                let step = match total {
                    Some(total) if total > 0 => downloaded.saturating_mul(100) / total,
                    _ => downloaded / (256 * 1024),
                };
                if step != last {
                    last = step;
                    let _ = progress.emit(
                        EVENT_PROGRESS,
                        serde_json::json!({ "downloaded": downloaded, "total": total }),
                    );
                }
            },
            move || {
                let _ = installing.emit(
                    EVENT_STATE,
                    serde_json::json!({ "phase": "installing", "version": installing_version }),
                );
            },
        )
        .await
        .map_err(|error| reason(&error))?;
    Ok(version)
}

fn progress_tick(updates: &Updates, chunk: usize) -> u64 {
    updates.downloaded.fetch_add(chunk as u64, Ordering::SeqCst) + chunk as u64
}

/// Relaunches into the installed build. Never returns: the process is replaced.
pub fn relaunch<R: Runtime>(app: &AppHandle<R>) -> ! {
    app.restart()
}

fn emit_state<R: Runtime>(app: &AppHandle<R>, payload: serde_json::Value) {
    let _ = app.emit(EVENT_STATE, payload);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_install_runs_at_a_time() {
        let updates = Updates::default();
        assert!(updates.begin());
        assert!(updates.busy());
        // A second press while the first is downloading is refused, not raced.
        assert!(!updates.begin());
        updates.finish();
        assert!(!updates.busy());
        assert!(updates.begin());
    }

    #[test]
    fn only_a_finished_install_offers_a_restart() {
        let updates = Updates::default();
        assert!(!updates.ready());
        assert!(updates.begin());
        assert!(!updates.ready(), "starting an install must clear a stale restart");
        updates.mark_ready();
        assert!(updates.ready());
        updates.finish();
        assert!(updates.ready(), "finishing the download keeps the restart available");
        // A new attempt withdraws the old restart until it installs its own.
        assert!(updates.begin());
        assert!(!updates.ready());
    }

    #[test]
    fn failures_get_actionable_copy_and_never_echo_the_raw_error() {
        let signature = reason(&UpdaterError::SignatureUtf8("provider-looking-secret".into()));
        assert!(signature.contains("signature check"), "{signature}");
        assert!(signature.contains("nothing was installed"), "{signature}");
        assert!(!signature.contains("provider-looking-secret"), "{signature}");

        let feed = reason(&UpdaterError::EmptyEndpoints);
        assert!(feed.contains("feed"), "{feed}");
        assert!(reason(&UpdaterError::TargetNotFound("darwin-aarch64".into())).contains("this Mac"));
        assert!(reason(&UpdaterError::Io(std::io::Error::other("/Users/someone/secret-path"))).contains("could not be downloaded"));
    }
}
