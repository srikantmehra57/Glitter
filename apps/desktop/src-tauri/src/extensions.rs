//! Commands behind Settings -> Extensions: the bundled store (`catalog.rs`) and
//! GitHub plugins, the plugin library and marketplaces (`plugins.rs`), with the
//! hardened `git` they fetch through and the avatar thumbnails they show.

use super::*;

/// The bundled store: popular skills, plugins and MCP servers that install with
/// no network. Skills go under `~/.agents/skills`; servers merge into the
/// workspace's or the home folder's `.glitter/mcp.json`.
#[tauri::command]
pub async fn catalog_list(state: State<'_, AppState>, grant_id: String) -> Result<catalog::CatalogList, String> {
    let home = dirs::home_dir().ok_or("Could not find your home folder.")?;
    let workspace = if grant_id.is_empty() { None } else { Some(grant_root(&state, &grant_id)?) };
    blocking(move || Ok(catalog::list(&home, workspace.as_deref()))).await
}

/// Install one catalog entry. Content comes from the app bundle, never from the
/// renderer; a workspace is required only for workspace-scoped servers.
#[tauri::command]
pub async fn catalog_install(state: State<'_, AppState>, entry_id: String, grant_id: String) -> Result<catalog::InstallResult, String> {
    let home = dirs::home_dir().ok_or("Could not find your home folder.")?;
    let workspace = if grant_id.is_empty() { None } else { Some(grant_root(&state, &grant_id)?) };
    blocking(move || catalog::install(&home, workspace.as_deref(), &entry_id)).await
}

/// Remove the parts of a catalog entry that the store installed. Folders and
/// server entries the user made or changed are reported, never deleted.
#[tauri::command]
pub async fn catalog_remove(state: State<'_, AppState>, entry_id: String, grant_id: String) -> Result<catalog::RemoveResult, String> {
    let home = dirs::home_dir().ok_or("Could not find your home folder.")?;
    let workspace = if grant_id.is_empty() { None } else { Some(grant_root(&state, &grant_id)?) };
    blocking(move || catalog::remove(&home, workspace.as_deref(), &entry_id)).await
}

/// `git` for plugin downloads: https only, no prompts, no hooks, no symlinks
/// checked out, no submodules, and a timeout. The URL is always one
/// `plugins.rs` built from a validated owner and repository name.
pub(crate) fn plugin_git(dir: &Path, args: &[String]) -> Result<String, String> {
    let mut cmd = command("git");
    strip_ambient_git_env(&mut cmd);
    cmd.current_dir(dir).env("GIT_TERMINAL_PROMPT", "0").env("GCM_INTERACTIVE", "never");
    if std::env::var_os("GIT_SSH_COMMAND").is_none() {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    cmd.args([
        "-c",
        "protocol.allow=never",
        "-c",
        "protocol.https.allow=always",
        "-c",
        "core.symlinks=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "submodule.recurse=false",
        "-c",
        "init.defaultBranch=main",
    ]);
    cmd.args(args);
    let output = run_bounded(cmd, "git", NETWORK_TIMEOUT)?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        let detail = detail.lines().map(str::trim).rfind(|line| !line.is_empty()).unwrap_or("no details").to_string();
        return Err(redact_log_detail(&detail));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The repository owner's GitHub avatar, for the thumbnail. Best effort.
pub(crate) fn plugin_avatar(owner: &str, dest: &Path) {
    github_avatar(owner, dest, 128);
}

/// A source listing's owner avatar: the tile is at most 40px, so a smaller
/// image keeps a few hundred of them light.
pub(crate) fn listing_avatar(owner: &str, dest: &Path) {
    github_avatar(owner, dest, 80);
}

pub(crate) fn github_avatar(owner: &str, dest: &Path, size: u32) {
    if owner.is_empty() || !owner.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-') {
        return;
    }
    let mut cmd = command("curl");
    cmd.args(["-fsSL", "--proto", "=https", "--proto-redir", "=https", "--max-time", "15", "--max-filesize", "524288", "-o"]).arg(dest).arg(format!("https://github.com/{owner}.png?size={size}"));
    let fetched = run_bounded(cmd, "curl", Duration::from_secs(20)).map(|output| output.status.success()).unwrap_or(false);
    if !fetched {
        let _ = std::fs::remove_file(dest);
    }
}

pub(crate) fn home_folder() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "Could not find your home folder.".to_string())
}

/// Fetch a GitHub repository and read the plugin, marketplace or skills in it.
/// Nothing is installed; the preview's token names what was fetched.
#[tauri::command]
pub async fn github_inspect(source: String, plugin: Option<String>) -> Result<plugins::Preview, String> {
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
pub async fn github_install(token: String, selected: Option<Vec<String>>) -> Result<plugins::InstallOutcome, String> {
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
pub async fn github_discard(token: String) -> Result<(), String> {
    let home = home_folder()?;
    blocking(move || {
        plugins::discard(&home, &token);
        Ok(())
    })
    .await
}

/// Installed GitHub plugins and added marketplaces.
#[tauri::command]
pub async fn library_list() -> Result<plugins::Library, String> {
    let home = home_folder()?;
    blocking(move || Ok(plugins::library(&home))).await
}

#[tauri::command]
pub async fn library_set_enabled(id: String, enabled: bool) -> Result<plugins::InstallOutcome, String> {
    let home = home_folder()?;
    blocking(move || plugins::set_enabled(&home, &id, enabled)).await
}

#[tauri::command]
pub async fn library_remove(id: String) -> Result<Vec<String>, String> {
    let home = home_folder()?;
    blocking(move || {
        let problems = plugins::remove(&home, &id)?;
        native_log("info", "plugins.remove", &id);
        Ok(problems)
    })
    .await
}

#[tauri::command]
pub async fn library_check_updates() -> Result<Vec<plugins::UpdateInfo>, String> {
    let home = home_folder()?;
    blocking(move || Ok(plugins::check_updates(&home, &plugin_git))).await
}

#[tauri::command]
pub async fn marketplace_add(token: String) -> Result<plugins::MarketplaceView, String> {
    let home = home_folder()?;
    blocking(move || plugins::add_marketplace(&home, &token)).await
}

#[tauri::command]
pub async fn marketplace_refresh(id: String) -> Result<plugins::MarketplaceView, String> {
    let home = home_folder()?;
    blocking(move || plugins::refresh_marketplace(&home, &id, &plugin_git, &plugin_avatar)).await
}

/// Fetch the avatars of the repositories the added sources' listings point
/// at, for their Discover thumbnails. Returns how many were fetched.
#[tauri::command]
pub async fn marketplace_avatars() -> Result<usize, String> {
    let home = home_folder()?;
    blocking(move || Ok(plugins::fetch_listing_avatars(&home, &listing_avatar))).await
}

#[tauri::command]
pub async fn marketplace_remove(id: String) -> Result<(), String> {
    let home = home_folder()?;
    blocking(move || plugins::remove_marketplace(&home, &id)).await
}
