//! Inspect: fetch, read, stage.

use super::*;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    /// What was asked for: the repository, ref and folder.
    pub source: GithubSource,
    /// The commit that was fetched.
    pub commit: String,
    /// The plugin's name in that repository's marketplace, when it came from one.
    #[serde(default)]
    pub plugin: Option<String>,
    /// Where the plugin's own files came from, when not `source` itself.
    #[serde(default)]
    pub files: Option<GithubSource>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OriginView {
    pub owner: String,
    pub repo: String,
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    pub path: String,
    pub commit: String,
    pub plugin: Option<String>,
    /// What to inspect again to update: `owner/repo[@ref][:path]`.
    pub spec: String,
    pub url: String,
}

impl Origin {
    pub(super) fn view(&self) -> OriginView {
        let files = self.files.as_ref().unwrap_or(&self.source);
        OriginView {
            owner: self.source.owner.clone(),
            repo: self.source.repo.clone(),
            reference: self.source.reference.clone(),
            path: self.source.path.clone(),
            commit: self.commit.clone(),
            plugin: self.plugin.clone(),
            spec: self.source.spec(),
            url: files.web_url(if self.files.is_some() { None } else { Some(&self.commit) }),
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StageMeta {
    pub(super) origin: Origin,
    pub(super) kind: String,
    /// The plugin's folder, relative to the staging folder.
    pub(super) plugin_root: String,
    pub(super) entry: Option<Value>,
    pub(super) fallback_name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub token: String,
    pub kind: String,
    pub origin: OriginView,
    pub plugin: Option<PluginAnalysis>,
    pub marketplace: Option<MarketplaceAnalysis>,
    /// A data URL for the plugin's own logo.
    pub icon: Option<String>,
    /// A data URL for the repository owner's avatar.
    pub avatar: Option<String>,
    /// The id it will be installed as, and whether that is already installed.
    pub plugin_id: Option<String>,
    pub installed: bool,
    /// Skills and servers with the same names that something else already owns.
    pub conflicts: Vec<String>,
}

pub(super) fn join(home: &Path, parts: &[&str]) -> PathBuf {
    parts.iter().fold(home.to_path_buf(), |path, part| path.join(part))
}

pub(super) fn plugins_root(home: &Path) -> PathBuf {
    join(home, &PLUGINS_DIR)
}

pub(super) fn marketplaces_root(home: &Path) -> PathBuf {
    join(home, &MARKETPLACES_DIR)
}

pub(super) fn staging_root(home: &Path) -> PathBuf {
    join(home, &STAGING_DIR)
}

pub(super) fn avatars_root(home: &Path) -> PathBuf {
    join(home, &AVATARS_DIR)
}

/// A folder name for a plugin or marketplace: lowercase, safe, stable.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for char in name.chars().flat_map(char::to_lowercase) {
        if char.is_ascii_alphanumeric() || matches!(char, '.' | '_' | '-') {
            out.push(char);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches(|char: char| !char.is_ascii_alphanumeric());
    let mut slug: String = trimmed.chars().take(64).collect();
    while slug.ends_with(|char: char| !char.is_ascii_alphanumeric()) {
        slug.pop();
    }
    if slug.is_empty() {
        "plugin".into()
    } else {
        slug
    }
}

pub(super) fn data_url(path: &Path) -> Option<String> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_ICON_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    // Sniff the bytes: GitHub serves JPEG avatars at a `.png` address.
    let svg = path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("svg"));
    let mime = if bytes.starts_with(b"\x89PNG") {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.len() > 12 && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if svg && String::from_utf8_lossy(&bytes[..bytes.len().min(2048)]).contains("<svg") {
        "image/svg+xml"
    } else {
        return None;
    };
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
}

pub(super) fn clear_stale_staging(home: &Path) {
    let root = staging_root(home);
    let now = SystemTime::now();
    for child in sorted_children(&root) {
        let old = fs::metadata(&child).and_then(|metadata| metadata.modified()).ok().and_then(|modified| now.duration_since(modified).ok()).is_some_and(|age| age > STAGING_TTL);
        if old {
            let _ = fs::remove_dir_all(&child);
        }
    }
}

pub(super) fn valid_token(token: &str) -> bool {
    token.len() == 32 && token.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(super) fn staged(home: &Path, token: &str) -> Result<(PathBuf, StageMeta), String> {
    if !valid_token(token) {
        return Err("That preview is not valid. Inspect the repository again.".into());
    }
    let dir = staging_root(home).join(token);
    let meta: StageMeta = match read_json(&dir.join(META))? {
        Some(value) => serde_json::from_value(value).map_err(|_| "That preview is damaged. Inspect the repository again.".to_string())?,
        None => return Err("That preview has expired. Inspect the repository again.".into()),
    };
    Ok((dir, meta))
}

pub(super) fn resolve_request(request: SourceRequest, dir: &Path, git: Git<'_>) -> Result<GithubSource, String> {
    let SourceRequest { owner, repo, reference, path, tree } = request;
    if tree.is_empty() {
        return Ok(GithubSource { owner, repo, reference, path });
    }
    let probe = GithubSource { owner: owner.clone(), repo: repo.clone(), reference: None, path: String::new() };
    fs::create_dir_all(dir).map_err(|error| format!("Could not create {}: {error}", dir.display()))?;
    let listed = git(dir, &["ls-remote".into(), "--heads".into(), "--tags".into(), probe.clone_url()]).map_err(|error| fetch_problem(&probe, &error))?;
    let refs: Vec<String> = parse_ls_remote(&listed).into_iter().map(|(_, name)| name).collect();
    let (reference, tree_path) = split_tree(&tree, &refs)?;
    let path = if path.is_empty() { tree_path } else { clean_path(&format!("{tree_path}/{path}"))? };
    Ok(GithubSource { owner, repo, reference, path })
}

/// Fetch a repository and read it. With `plugin`, read that plugin from the
/// repository's marketplace, fetching its own repository when it lives elsewhere.
pub fn inspect(home: &Path, input: &str, plugin: Option<&str>, git: Git<'_>, avatar: Avatar<'_>) -> Result<Preview, String> {
    let request = parse_source(input)?;
    if let Some(name) = plugin {
        if !valid_name(name) {
            return Err("That plugin name is not valid.".into());
        }
    }
    clear_stale_staging(home);
    let token = uuid::Uuid::new_v4().simple().to_string();
    let dir = staging_root(home).join(&token);
    let result = inspect_into(home, &dir, &token, request, plugin, git, avatar);
    if result.is_err() {
        let _ = fs::remove_dir_all(&dir);
    }
    result
}

pub(super) fn inspect_into(home: &Path, dir: &Path, token: &str, request: SourceRequest, plugin: Option<&str>, git: Git<'_>, avatar: Avatar<'_>) -> Result<Preview, String> {
    let source = resolve_request(request, &dir.join("refs"), git)?;
    let repo_dir = dir.join("repo");
    let commit = fetch_commit(&repo_dir, &source, git)?;
    let root = inside(&repo_dir, &source.path).filter(|root| is_plain_dir(root)).ok_or_else(|| format!("{} has no folder called {}.", source.spec(), source.path))?;
    let mut origin = Origin { source: source.clone(), commit, plugin: plugin.map(str::to_string), files: None };
    avatar(&source.owner, &dir.join("avatar.png"));

    let (kind, plugin_root, entry, fallback) = if let Some(name) = plugin {
        let document = marketplace_document(&root)?.ok_or_else(|| format!("{} has no marketplace.", source.spec()))?;
        let entry = document
            .get("plugins")
            .and_then(Value::as_array)
            .and_then(|plugins| plugins.iter().find(|entry| entry.get("name").and_then(Value::as_str) == Some(name)))
            .cloned()
            .ok_or_else(|| format!("The marketplace has no plugin called {name}."))?;
        match entry_source(&entry) {
            EntrySource::Local(relative) => {
                let folder = inside(&root, &relative).filter(|folder| is_plain_dir(folder)).ok_or_else(|| format!("The marketplace points {name} at a folder that is not there."))?;
                let relative = folder.strip_prefix(dir).map_err(|_| "The plugin folder is outside the download.".to_string())?.to_string_lossy().into_owned();
                let in_repo = folder.strip_prefix(&repo_dir).map(|path| path.to_string_lossy().replace('\\', "/")).unwrap_or_default();
                origin.files = Some(GithubSource { owner: source.owner.clone(), repo: source.repo.clone(), reference: Some(origin.commit.clone()), path: in_repo });
                ("plugin", relative, Some(entry), name.to_string())
            }
            EntrySource::Github(files) => {
                let files_dir = dir.join("files");
                let files_commit = fetch_commit(&files_dir, &files, git)?;
                let folder = inside(&files_dir, &files.path).filter(|folder| is_plain_dir(folder)).ok_or_else(|| format!("{} has no folder called {}.", files.spec(), files.path))?;
                let relative = folder.strip_prefix(dir).map_err(|_| "The plugin folder is outside the download.".to_string())?.to_string_lossy().into_owned();
                origin.files = Some(GithubSource { reference: Some(files_commit), ..files });
                ("plugin", relative, Some(entry), name.to_string())
            }
            EntrySource::Unsupported(what) => return Err(format!("{name} is not hosted on GitHub ({what}), so it cannot be installed from here.")),
        }
    } else if has_plugin_manifest(&root) {
        ("plugin", root.strip_prefix(dir).unwrap_or(&root).to_string_lossy().into_owned(), None, source.repo.clone())
    } else if marketplace_document(&root)?.is_some() {
        ("marketplace", root.strip_prefix(dir).unwrap_or(&root).to_string_lossy().into_owned(), None, source.repo.clone())
    } else {
        let fallback = match source.path.rsplit('/').next().filter(|last| !last.is_empty()) {
            None => source.repo.clone(),
            // A hidden folder such as `.curated` reads better with its repository's name.
            Some(last) if last.starts_with('.') => format!("{}-{}", source.repo, last.trim_start_matches('.')),
            Some(last) => last.to_string(),
        };
        ("plugin", root.strip_prefix(dir).unwrap_or(&root).to_string_lossy().into_owned(), None, fallback)
    };

    let meta = StageMeta { origin: origin.clone(), kind: kind.into(), plugin_root: plugin_root.clone(), entry: entry.clone(), fallback_name: fallback.clone() };
    fs::write(dir.join(META), serde_json::to_vec_pretty(&meta).map_err(|error| error.to_string())?).map_err(|error| format!("Could not save the preview: {error}"))?;

    let avatar_url = data_url(&dir.join("avatar.png"));
    if kind == "marketplace" {
        let marketplace = analyze_marketplace(&dir.join(&plugin_root))?.ok_or("The marketplace could not be read.")?;
        return Ok(Preview {
            token: token.into(),
            kind: kind.into(),
            origin: origin.view(),
            plugin: None,
            marketplace: Some(marketplace),
            icon: None,
            avatar: avatar_url,
            plugin_id: None,
            installed: false,
            conflicts: Vec::new(),
        });
    }
    let folder = dir.join(&plugin_root);
    let id = slug(&analyze_plugin(&folder, entry.as_ref(), &fallback, "")?.name);
    let install_root = plugins_root(home).join(&id).join("source");
    let analysis = analyze_plugin(&folder, entry.as_ref(), &fallback, &install_root.to_string_lossy())?;
    if !analysis.usable() {
        let mut parts: Vec<String> = Vec::new();
        if analysis.hooks {
            parts.push("hooks".into());
        }
        if analysis.lsp {
            parts.push("language servers".into());
        }
        return Err(if parts.is_empty() {
            format!("No plugin, marketplace, skills or MCP servers were found in {}.", source.spec())
        } else {
            format!("{} only has {}, which the built-in agent cannot run.", analysis.name, parts.join(" and "))
        });
    }
    let record = read_record(home, &id).ok().flatten();
    let conflicts = conflicts_for(home, &id, &analysis);
    let icon = analysis.icon.as_deref().and_then(data_url);
    Ok(Preview {
        token: token.into(),
        kind: kind.into(),
        origin: origin.view(),
        installed: record.is_some(),
        plugin_id: Some(id),
        plugin: Some(analysis),
        marketplace: None,
        icon,
        avatar: avatar_url,
        conflicts,
    })
}
