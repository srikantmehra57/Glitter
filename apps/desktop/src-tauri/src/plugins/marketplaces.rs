//! Marketplaces.

use super::*;

pub fn add_marketplace(home: &Path, token: &str) -> Result<MarketplaceView, String> {
    let _guard = MUTATION.lock().map_err(|_| "Another install is still finishing.".to_string())?;
    let (dir, meta) = staged(home, token)?;
    if meta.kind != "marketplace" {
        return Err("That preview is a plugin. Install it instead.".into());
    }
    let folder = safe_relative(&meta.plugin_root).map(|relative| dir.join(relative)).ok_or("That preview is damaged. Inspect the repository again.")?;
    let analysis = analyze_marketplace(&folder)?.ok_or("The marketplace could not be read.")?;
    let id = slug(&analysis.name);
    let file = marketplaces_root(home).join(format!("{id}.json"));
    let previous: Option<MarketplaceRecord> = read_json(&file)?.and_then(|value| serde_json::from_value(value).ok());
    if let Some(previous) = &previous {
        let same = previous.origin.source.owner.eq_ignore_ascii_case(&meta.origin.source.owner) && previous.origin.source.repo.eq_ignore_ascii_case(&meta.origin.source.repo);
        if !same {
            return Err(format!("A source called {} from {}/{} is already added. Remove it first.", previous.name, previous.origin.source.owner, previous.origin.source.repo));
        }
    }
    let record = MarketplaceRecord {
        id: id.clone(),
        name: analysis.name,
        description: analysis.description,
        owner: analysis.owner,
        origin: meta.origin,
        added_at: previous.as_ref().map(|previous| previous.added_at).unwrap_or_else(now),
        refreshed_at: now(),
        plugins: analysis.plugins,
    };
    write_json(&file, &record)?;
    let avatar = dir.join("avatar.png");
    if avatar.is_file() {
        let _ = fs::copy(&avatar, marketplaces_root(home).join(format!("{id}.png")));
    }
    let _ = fs::remove_dir_all(&dir);
    Ok(marketplace_view(home, &record))
}

pub fn refresh_marketplace(home: &Path, id: &str, git: Git<'_>, avatar: Avatar<'_>) -> Result<MarketplaceView, String> {
    if !valid_id(id) {
        return Err("That source id is not valid.".into());
    }
    let file = marketplaces_root(home).join(format!("{id}.json"));
    let record: MarketplaceRecord = read_json(&file)?.and_then(|value| serde_json::from_value(value).ok()).ok_or("That source is not added.")?;
    let preview = inspect(home, &record.origin.source.spec(), None, git, avatar)?;
    if preview.kind != "marketplace" {
        let _ = fs::remove_dir_all(staging_root(home).join(&preview.token));
        return Err(format!("{} no longer has a marketplace.", record.origin.source.spec()));
    }
    add_marketplace(home, &preview.token)
}

pub fn remove_marketplace(home: &Path, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("That source id is not valid.".into());
    }
    let root = marketplaces_root(home);
    let file = root.join(format!("{id}.json"));
    if !file.is_file() {
        return Err("That source is not added.".into());
    }
    fs::remove_file(&file).map_err(|error| format!("Could not remove {}: {error}", file.display()))?;
    let _ = fs::remove_file(root.join(format!("{id}.png")));
    Ok(())
}

/// Compare each installed plugin and source with its branch on GitHub. A
/// plugin installed at a fixed commit has nothing to compare and is skipped.
pub fn check_updates(home: &Path, git: Git<'_>) -> Vec<UpdateInfo> {
    let probe_dir = staging_root(home).join("updates");
    if fs::create_dir_all(&probe_dir).is_err() {
        return Vec::new();
    }
    let library = library(home);
    let mut seen: Vec<(String, String)> = Vec::new();
    let mut latest = |source: &GithubSource| -> Option<String> {
        let reference = source.reference.clone().unwrap_or_else(|| "HEAD".into());
        if is_commit(&reference) {
            return None;
        }
        let key = format!("{}/{}@{reference}", source.owner, source.repo);
        if let Some((_, sha)) = seen.iter().find(|(known, _)| known == &key) {
            return Some(sha.clone());
        }
        let listed = git(&probe_dir, &["ls-remote".into(), source.clone_url(), reference.clone()]).ok()?;
        let sha = parse_ls_remote(&listed).into_iter().map(|(sha, _)| sha).find(|sha| is_commit(sha))?;
        seen.push((key, sha.clone()));
        Some(sha)
    };
    let mut updates = Vec::new();
    for plugin in &library.plugins {
        let source = GithubSource { owner: plugin.origin.owner.clone(), repo: plugin.origin.repo.clone(), reference: plugin.origin.reference.clone(), path: plugin.origin.path.clone() };
        if let Some(sha) = latest(&source) {
            if sha != plugin.origin.commit {
                updates.push(UpdateInfo { id: plugin.id.clone(), kind: "plugin".into(), commit: plugin.origin.commit.clone(), latest: sha });
            }
        }
    }
    for marketplace in &library.marketplaces {
        let source =
            GithubSource { owner: marketplace.origin.owner.clone(), repo: marketplace.origin.repo.clone(), reference: marketplace.origin.reference.clone(), path: marketplace.origin.path.clone() };
        if let Some(sha) = latest(&source) {
            if sha != marketplace.origin.commit {
                updates.push(UpdateInfo { id: marketplace.id.clone(), kind: "marketplace".into(), commit: marketplace.origin.commit.clone(), latest: sha });
            }
        }
    }
    let _ = fs::remove_dir_all(&probe_dir);
    updates
}

/// Remove a preview the user closed without installing.
pub fn discard(home: &Path, token: &str) {
    if valid_token(token) {
        let _ = fs::remove_dir_all(staging_root(home).join(token));
    }
}
