//! Installed plugins.

use super::*;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct InstalledServer {
    pub(super) name: String,
    pub(super) value: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PluginRecord {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) origin: Origin,
    #[serde(default)]
    pub(super) entry: Option<Value>,
    pub(super) fallback_name: String,
    pub(super) enabled: bool,
    /// The skills the user chose; `None` is all of them.
    #[serde(default)]
    pub(super) selected: Option<Vec<String>>,
    pub(super) installed_at: u64,
    pub(super) updated_at: u64,
    #[serde(default)]
    pub(super) skills: Vec<String>,
    #[serde(default)]
    pub(super) commands: Vec<String>,
    #[serde(default)]
    pub(super) servers: Vec<InstalledServer>,
    /// The hooks this plugin converted at install, exactly as written, so
    /// withdrawal takes back only what it installed (D4.17).
    #[serde(default)]
    pub(super) hooks: Vec<crate::hook_convert::ConvertedHook>,
    #[serde(default)]
    pub(super) icon: Option<String>,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InstallOutcome {
    pub id: String,
    pub skills: Vec<String>,
    pub commands: Vec<String>,
    pub servers: Vec<String>,
    pub agents: Vec<String>,
    /// Converted hooks installed, as "tool (when)" labels.
    pub hooks: Vec<String>,
    pub problems: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPlugin {
    pub id: String,
    pub name: String,
    pub display_name: Option<String>,
    pub description: Option<String>,
    pub long_description: Option<String>,
    pub version: Option<String>,
    pub author: Option<String>,
    pub homepage: Option<String>,
    pub license: Option<String>,
    pub category: Option<String>,
    pub keywords: Vec<String>,
    pub brand_color: Option<String>,
    pub formats: Vec<String>,
    pub icon: Option<String>,
    pub avatar: Option<String>,
    pub origin: OriginView,
    pub enabled: bool,
    pub installed_at: u64,
    pub updated_at: u64,
    /// Skills it can offer, and which of them are installed now.
    pub available_skills: Vec<SkillInfo>,
    pub skills: Vec<String>,
    pub commands: Vec<String>,
    pub servers: Vec<String>,
    pub server_details: Vec<ServerInfo>,
    pub agents: Vec<String>,
    pub hooks: bool,
    /// Converted hooks installed now, as "tool (when)" labels (D4.17).
    #[serde(default)]
    pub installed_hooks: Vec<String>,
    pub lsp: bool,
    pub notes: Vec<String>,
    pub folder: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MarketplaceRecord {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) description: Option<String>,
    pub(super) owner: Option<String>,
    pub(super) origin: Origin,
    pub(super) added_at: u64,
    pub(super) refreshed_at: u64,
    pub(super) plugins: Vec<MarketplacePlugin>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketplaceView {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub owner: Option<String>,
    pub origin: OriginView,
    pub added_at: u64,
    pub refreshed_at: u64,
    pub avatar: Option<String>,
    pub plugins: Vec<MarketplacePlugin>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub plugins: Vec<InstalledPlugin>,
    pub marketplaces: Vec<MarketplaceView>,
    pub plugins_root: String,
    pub problems: Vec<String>,
    /// Data URLs by lowercase GitHub owner: the avatar of each repository a
    /// source's listings point at, other than the source's own.
    pub avatars: BTreeMap<String, String>,
    /// Some of those owners have not been fetched yet (`marketplace_avatars`).
    pub avatars_pending: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub id: String,
    pub kind: String,
    pub commit: String,
    pub latest: String,
}

pub(super) fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|duration| duration.as_millis() as u64).unwrap_or(0)
}

pub(super) fn read_record(home: &Path, id: &str) -> Result<Option<PluginRecord>, String> {
    if !valid_id(id) {
        return Err("That plugin id is not valid.".into());
    }
    match read_json(&plugins_root(home).join(id).join(RECORD))? {
        Some(value) => serde_json::from_value(value).map(Some).map_err(|error| format!("The record for {id} is damaged: {error}")),
        None => Ok(None),
    }
}

pub(super) fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }
    let body = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    fs::write(&temp, body).map_err(|error| format!("Could not write {}: {error}", temp.display()))?;
    fs::rename(&temp, path).map_err(|error| {
        let _ = fs::remove_file(&temp);
        format!("Could not write {}: {error}", path.display())
    })
}

/// Copy regular files only: no symlinks, no `.git`, bounded in count and size.
pub(super) fn copy_tree(from: &Path, to: &Path) -> Result<(), String> {
    let mut files = 0usize;
    let mut bytes = 0u64;
    copy_dir(from, to, &mut files, &mut bytes)
}

pub(super) fn copy_dir(from: &Path, to: &Path, files: &mut usize, bytes: &mut u64) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|error| format!("Could not create {}: {error}", to.display()))?;
    for child in sorted_children(from) {
        let name = child.file_name().map(|name| name.to_os_string()).unwrap_or_default();
        if name == ".git" {
            continue;
        }
        let Ok(metadata) = fs::symlink_metadata(&child) else { continue };
        if metadata.is_dir() {
            copy_dir(&child, &to.join(&name), files, bytes)?;
        } else if metadata.is_file() {
            if metadata.len() > MAX_FILE_BYTES {
                continue;
            }
            *files += 1;
            *bytes += metadata.len();
            if *files > MAX_FILES || *bytes > MAX_TOTAL_BYTES {
                return Err(format!("The plugin is larger than {MAX_FILES} files or {} MB.", MAX_TOTAL_BYTES / 1024 / 1024));
            }
            fs::copy(&child, to.join(&name)).map_err(|error| format!("Could not copy {}: {error}", display_name(&child)))?;
        }
    }
    Ok(())
}

pub(super) fn skill_marker(home: &Path, name: &str) -> Option<Value> {
    let text = read_text(&skills_root(home).join(name).join(MARKER), 64 * 1024)?;
    serde_json::from_str(&text).ok()
}

pub(super) fn owned_by(home: &Path, name: &str, id: &str) -> bool {
    skill_marker(home, name).is_some_and(|marker| marker.get("plugin").and_then(Value::as_str) == Some(id))
}

pub(super) fn configured_server(home: &Path, name: &str) -> Option<Value> {
    let document = read_config(&config_path(home)).ok()?;
    let servers = document.get("mcpServers").and_then(Value::as_object).or_else(|| document.as_object())?;
    servers.get(name).cloned()
}

pub(super) fn conflicts_for(home: &Path, id: &str, analysis: &PluginAnalysis) -> Vec<String> {
    let mut conflicts = Vec::new();
    let names = analysis.skills.iter().map(|skill| &skill.name).chain(analysis.commands.iter().map(|command| &command.name));
    for name in names {
        let folder = skills_root(home).join(name);
        if folder.exists() && !owned_by(home, name, id) {
            conflicts.push(format!("A skill called {name} is already in ~/.agents/skills; this plugin's copy is skipped."));
        }
    }
    let previous = read_record(home, id).ok().flatten();
    for server in &analysis.servers {
        if let Some(existing) = configured_server(home, &server.name) {
            let ours = previous.as_ref().is_some_and(|record| record.servers.iter().any(|known| known.name == server.name && known.value == existing));
            if !ours && existing != server.value {
                conflicts.push(format!("An MCP server called {} is already configured; this plugin's server is skipped.", server.name));
            }
        }
    }
    conflicts
}

pub(super) fn write_skill_folder(home: &Path, id: &str, commit: &str, name: &str, fill: impl FnOnce(&Path) -> Result<(), String>) -> Result<bool, String> {
    let folder = skills_root(home).join(name);
    if folder.exists() {
        if !owned_by(home, name, id) {
            return Err(format!("{name} was skipped: a skill with that name is already in {}.", skills_root(home).display()));
        }
        fs::remove_dir_all(&folder).map_err(|error| format!("Could not replace {}: {error}", folder.display()))?;
    }
    let staging = skills_root(home).join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4().simple()));
    let result = (|| {
        fill(&staging)?;
        let marker = json!({ "id": name, "plugin": id, "commit": commit });
        fs::write(staging.join(MARKER), serde_json::to_vec_pretty(&marker).map_err(|error| error.to_string())?).map_err(|error| format!("Could not write the install marker: {error}"))?;
        fs::rename(&staging, &folder).map_err(|error| format!("Could not install {name}: {error}"))
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result.map(|_| true)
}

/// A command file as a skill: its frontmatter is replaced with the name and
/// description the skill catalog needs; the body is kept as written.
pub(super) fn command_skill(command: &CommandInfo, text: &str) -> String {
    let (_, body) = frontmatter(text);
    let description = command.description.replace(['\n', '\r'], " ").replace('"', "'");
    format!("---\nname: {}\ndescription: \"{}\"\n---\n\n{}", command.name, description, text[body..].trim_start())
}

/// Install a plugin's skills, commands and servers from its installed folder.
pub(super) fn apply(home: &Path, record: &mut PluginRecord, analysis: &PluginAnalysis, source: &Path) -> InstallOutcome {
    let mut outcome = InstallOutcome { id: record.id.clone(), ..Default::default() };
    record.skills.clear();
    record.commands.clear();
    record.servers.clear();
    record.hooks.clear();
    let selected = record.selected.clone();
    let wanted = |name: &str| selected.as_ref().is_none_or(|selected| selected.iter().any(|item| item == name));
    for skill in &analysis.skills {
        if !wanted(&skill.name) {
            continue;
        }
        let Some(from) = inside(source, &skill.folder) else {
            outcome.problems.push(format!("{} was skipped: its folder is missing.", skill.name));
            continue;
        };
        match write_skill_folder(home, &record.id, &record.origin.commit, &skill.name, |to| copy_tree(&from, to)) {
            Ok(_) => {
                record.skills.push(skill.name.clone());
                outcome.skills.push(skill.name.clone());
            }
            Err(problem) => outcome.problems.push(problem),
        }
    }
    for command in &analysis.commands {
        if !wanted(&command.name) {
            continue;
        }
        let Some(text) = inside(source, &command.file).and_then(|file| read_text(&file, 256 * 1024)) else {
            outcome.problems.push(format!("/{} was skipped: its file is missing.", command.name));
            continue;
        };
        let content = command_skill(command, &text);
        match write_skill_folder(home, &record.id, &record.origin.commit, &command.name, |to| {
            fs::create_dir_all(to).map_err(|error| error.to_string())?;
            fs::write(to.join("SKILL.md"), content).map_err(|error| format!("Could not write {}: {error}", command.name))
        }) {
            Ok(_) => {
                record.commands.push(command.name.clone());
                outcome.commands.push(command.name.clone());
            }
            Err(problem) => outcome.problems.push(problem),
        }
    }
    if !analysis.servers.is_empty() {
        let file = config_path(home);
        match read_config(&file) {
            Ok(mut document) => {
                let mut changed = false;
                match document_servers_mut(&mut document, &file) {
                    Ok(servers) => {
                        for server in &analysis.servers {
                            if !wanted(&server.name) {
                                continue;
                            }
                            match servers.get(&server.name) {
                                Some(existing) if existing == &server.value => {}
                                Some(_) => {
                                    outcome.problems.push(format!("{} was skipped: an MCP server with that name is already configured.", server.name));
                                    continue;
                                }
                                None => {
                                    servers.insert(server.name.clone(), server.value.clone());
                                    changed = true;
                                }
                            }
                            record.servers.push(InstalledServer { name: server.name.clone(), value: server.value.clone() });
                            outcome.servers.push(server.name.clone());
                        }
                    }
                    Err(problem) => outcome.problems.push(problem),
                }
                if changed {
                    if let Err(problem) = write_config(&file, &document) {
                        outcome.problems.push(problem);
                        record.servers.clear();
                        outcome.servers.clear();
                    }
                }
            }
            Err(problem) => outcome.problems.push(problem),
        }
    }
    let agents: Vec<(&String, &String)> = analysis.agents.iter().zip(analysis.agent_files.iter()).filter(|(name, _)| wanted(name)).collect();
    if !agents.is_empty() {
        match write_agents(home, &record.id, source, &agents) {
            Ok(installed) => outcome.agents = installed,
            Err(problem) => outcome.problems.push(problem),
        }
    }
    // Hooks (D4.17): re-read the Claude Code hooks documents from the
    // installed tree — never the preview — convert them with absolute paths
    // under that tree, and stamp them with this plugin's id.
    let mut hook_documents: Vec<Value> = Vec::new();
    if let Some(manifest) = read_json(&source.join(".claude-plugin/plugin.json")).ok().flatten().and_then(|value| value.get("hooks").filter(|value| value.is_object()).cloned()) {
        hook_documents.push(manifest);
    }
    if is_plain_file(&source.join("hooks/hooks.json")) {
        if let Ok(Some(document)) = read_json(&source.join("hooks/hooks.json")) {
            hook_documents.push(document);
        }
    }
    let mut converted: Vec<crate::hook_convert::ConvertedHook> = Vec::new();
    for document in &hook_documents {
        let (mut hooks, conversion_notes) = crate::hook_convert::convert_hooks(document, &record.id, source);
        outcome.problems.extend(conversion_notes);
        converted.append(&mut hooks);
    }
    if !converted.is_empty() {
        match write_plugin_hooks(home, &record.id, &converted) {
            Ok(()) => {
                record.hooks = converted;
                outcome.hooks = record.hooks.iter().map(|hook| format!("{} ({})", hook.tool, hook.when)).collect();
            }
            Err(problem) => outcome.problems.push(problem),
        }
    }
    outcome
}

pub(super) fn agents_root(home: &Path) -> PathBuf {
    join(home, &AGENTS_DIR)
}

/// Claude Code plugin hooks (D4.17): converted command hooks live, owned by
/// the installing plugin, in one shared file the harness reads beside the
/// user's own hooks. Turning a plugin off takes exactly its recorded
/// entries back out; an entry the user edited since install is kept, like
/// a server the user changed.
pub(super) const PLUGIN_HOOKS_FILE: &str = "plugin-hooks.json";

pub(super) fn plugin_hooks_path(home: &Path) -> PathBuf {
    home.join(".glitter").join(PLUGIN_HOOKS_FILE)
}

pub(super) fn read_plugin_hooks(home: &Path) -> Vec<Value> {
    let Some(text) = read_text(&plugin_hooks_path(home), crate::hook_convert::MAX_HOOKS_BYTES * 4) else { return Vec::new() };
    serde_json::from_str::<Value>(&text).ok().and_then(|value| value.as_array().cloned()).unwrap_or_default()
}

pub(super) fn write_plugin_hooks(home: &Path, id: &str, hooks: &[crate::hook_convert::ConvertedHook]) -> Result<(), String> {
    let mut entries: Vec<Value> = read_plugin_hooks(home).into_iter().filter(|entry| entry.get("plugin").and_then(Value::as_str) != Some(id)).collect();
    for hook in hooks {
        entries.push(serde_json::to_value(hook).map_err(|error| error.to_string())?);
    }
    let file = plugin_hooks_path(home);
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }
    let staging = file.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let text = serde_json::to_string_pretty(&Value::Array(entries)).map_err(|error| error.to_string())?;
    fs::write(&staging, text).map_err(|error| format!("Could not write {}: {error}", file.display()))?;
    fs::rename(&staging, &file).map_err(|error| format!("Could not install the hooks: {error}"))?;
    Ok(())
}

pub(super) fn withdraw_plugin_hooks(home: &Path, id: &str, owned: &[crate::hook_convert::ConvertedHook]) -> Vec<String> {
    let owned_values: Vec<Value> = owned.iter().map(|hook| serde_json::to_value(hook).unwrap_or(Value::Null)).collect();
    let entries = read_plugin_hooks(home);
    let kept_count = entries.iter().filter(|entry| entry.get("plugin").and_then(Value::as_str) == Some(id) && !owned_values.contains(entry)).count();
    let remaining: Vec<Value> = entries.into_iter().filter(|entry| entry.get("plugin").and_then(Value::as_str) != Some(id) || !owned_values.contains(entry)).collect();
    let file = plugin_hooks_path(home);
    let mut problems = Vec::new();
    if kept_count > 0 {
        let plural = kept_count != 1;
        problems.push(format!(
            "{} hook{} in {} {} changed after installing, so {} kept.",
            kept_count,
            if plural { "s" } else { "" },
            file.display(),
            if plural { "were" } else { "was" },
            if plural { "they were" } else { "it was" }
        ));
    }
    let write = (|| -> Result<(), String> {
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let staging = file.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
        let text = serde_json::to_string_pretty(&Value::Array(remaining)).map_err(|error| error.to_string())?;
        fs::write(&staging, text).map_err(|error| error.to_string())?;
        fs::rename(&staging, &file).map_err(|error| error.to_string())?;
        Ok(())
    })();
    if let Err(problem) = write {
        problems.push(format!("Could not remove the plugin's hooks from {}: {problem}", file.display()));
    }
    problems
}

/// Copy a plugin's agent files into its own folder under `~/.glitter/agents`,
/// staged and swapped in so a failed copy leaves nothing half-written. The
/// folder belongs to the plugin alone, so `withdraw` removes it whole.
pub(super) fn write_agents(home: &Path, id: &str, source: &Path, agents: &[(&String, &String)]) -> Result<Vec<String>, String> {
    let root = agents_root(home);
    fs::create_dir_all(&root).map_err(|error| format!("Could not create {}: {error}", root.display()))?;
    let folder = root.join(id);
    let staging = root.join(format!(".{id}.{}.tmp", uuid::Uuid::new_v4().simple()));
    let result = (|| {
        fs::create_dir_all(&staging).map_err(|error| error.to_string())?;
        let mut installed = Vec::new();
        for (name, file) in agents {
            let Some(from) = inside(source, file).filter(|path| is_plain_file(path)) else { continue };
            let Some(text) = read_text(&from, MAX_AGENT_BYTES) else { continue };
            let Some(file_name) = from.file_name() else { continue };
            fs::write(staging.join(file_name), text).map_err(|error| format!("Could not write the agent {name}: {error}"))?;
            installed.push((*name).clone());
        }
        if folder.exists() {
            fs::remove_dir_all(&folder).map_err(|error| format!("Could not replace {}: {error}", folder.display()))?;
        }
        fs::rename(&staging, &folder).map_err(|error| format!("Could not install the agents: {error}"))?;
        Ok(installed)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result
}

/// Take back what `apply` installed: owned skill folders and server entries
/// that still hold exactly what was written.
pub(super) fn withdraw(home: &Path, record: &mut PluginRecord) -> Vec<String> {
    let mut problems = Vec::new();
    let agents = agents_root(home).join(&record.id);
    if agents.exists() {
        if let Err(error) = fs::remove_dir_all(&agents) {
            problems.push(format!("Could not remove {}: {error}", agents.display()));
        }
    }
    for name in record.skills.iter().chain(record.commands.iter()) {
        let folder = skills_root(home).join(name);
        if folder.exists() && owned_by(home, name, &record.id) {
            if let Err(error) = fs::remove_dir_all(&folder) {
                problems.push(format!("Could not remove {}: {error}", folder.display()));
            }
        }
    }
    if !record.servers.is_empty() {
        let file = config_path(home);
        match read_config(&file) {
            Ok(mut document) => {
                let mut changed = false;
                if let Some(servers) = document.get_mut("mcpServers").and_then(Value::as_object_mut) {
                    for server in &record.servers {
                        match servers.get(&server.name) {
                            Some(existing) if existing == &server.value => {
                                servers.remove(&server.name);
                                changed = true;
                            }
                            Some(_) => problems.push(format!("{} in {} was changed after installing, so it was kept.", server.name, file.display())),
                            None => {}
                        }
                    }
                }
                if changed {
                    if let Err(problem) = write_config(&file, &document) {
                        problems.push(problem);
                    }
                }
            }
            Err(problem) => problems.push(problem),
        }
    }
    problems.extend(withdraw_plugin_hooks(home, &record.id, &record.hooks));
    record.skills.clear();
    record.commands.clear();
    record.servers.clear();
    record.hooks.clear();
    problems
}

pub(super) fn analyze_installed(home: &Path, record: &PluginRecord) -> Result<PluginAnalysis, String> {
    let source = plugins_root(home).join(&record.id).join("source");
    analyze_plugin(&source, record.entry.as_ref(), &record.fallback_name, &source.to_string_lossy())
}

/// Install what a preview showed. `selected` limits which skills, commands and
/// servers are installed; `None` installs all of them.
pub fn install(home: &Path, token: &str, selected: Option<Vec<String>>) -> Result<InstallOutcome, String> {
    let _guard = MUTATION.lock().map_err(|_| "Another install is still finishing.".to_string())?;
    let (dir, meta) = staged(home, token)?;
    if meta.kind != "plugin" {
        return Err("That preview is a marketplace. Add it as a source instead.".into());
    }
    let folder = safe_relative(&meta.plugin_root).map(|relative| dir.join(relative)).ok_or("That preview is damaged. Inspect the repository again.")?;
    let first = analyze_plugin(&folder, meta.entry.as_ref(), &meta.fallback_name, "")?;
    let id = slug(&first.name);
    if !valid_id(&id) {
        return Err("The plugin's name cannot be used as a folder name.".into());
    }
    let plugin_dir = plugins_root(home).join(&id);
    let previous = read_record(home, &id)?;
    if let Some(previous) = &previous {
        let same = previous.origin.source.owner.eq_ignore_ascii_case(&meta.origin.source.owner) && previous.origin.source.repo.eq_ignore_ascii_case(&meta.origin.source.repo);
        if !same {
            return Err(format!("A plugin called {} from {}/{} is already installed. Remove it first.", previous.name, previous.origin.source.owner, previous.origin.source.repo));
        }
    } else if plugin_dir.exists() {
        return Err(format!("{} already exists and was not installed by Glitter.", plugin_dir.display()));
    }

    // Copy the files beside the old ones, then swap, so a failed copy leaves
    // an installed plugin as it was.
    let fresh = plugins_root(home).join(format!(".{id}.{}.tmp", uuid::Uuid::new_v4().simple()));
    if let Err(error) = copy_tree(&folder, &fresh.join("source")) {
        let _ = fs::remove_dir_all(&fresh);
        return Err(error);
    }
    if let Some(icon) = &first.icon {
        if let Some(ext) = icon.extension() {
            let _ = fs::copy(icon, fresh.join(format!("icon.{}", ext.to_string_lossy())));
        }
    }
    let _ = fs::copy(dir.join("avatar.png"), fresh.join("avatar.png"));

    let mut record = match previous {
        Some(mut previous) => {
            let problems = withdraw(home, &mut previous);
            if !problems.is_empty() {
                let _ = fs::remove_dir_all(&fresh);
                return Err(problems.join(" "));
            }
            write_json(&plugin_dir.join(RECORD), &previous)?;
            previous.origin = meta.origin.clone();
            previous.entry = meta.entry.clone();
            previous.fallback_name = meta.fallback_name.clone();
            previous.updated_at = now();
            previous
        }
        None => PluginRecord {
            id: id.clone(),
            name: first.name.clone(),
            origin: meta.origin.clone(),
            entry: meta.entry.clone(),
            fallback_name: meta.fallback_name.clone(),
            enabled: true,
            selected: None,
            installed_at: now(),
            updated_at: now(),
            skills: Vec::new(),
            commands: Vec::new(),
            servers: Vec::new(),
            hooks: Vec::new(),
            icon: None,
        },
    };
    record.name = first.name.clone();
    record.enabled = true;
    record.selected = selected.filter(|names| !names.is_empty());
    record.icon = first.icon.as_ref().and_then(|icon| icon.extension()).map(|ext| format!("icon.{}", ext.to_string_lossy()));

    if plugin_dir.exists() {
        let old = plugins_root(home).join(format!(".{id}.{}.old", uuid::Uuid::new_v4().simple()));
        fs::rename(&plugin_dir, &old).map_err(|error| format!("Could not replace {}: {error}", plugin_dir.display()))?;
        if let Err(error) = fs::rename(&fresh, &plugin_dir) {
            let _ = fs::rename(&old, &plugin_dir);
            return Err(format!("Could not install {}: {error}", record.name));
        }
        let _ = fs::remove_dir_all(&old);
    } else {
        fs::create_dir_all(plugins_root(home)).map_err(|error| error.to_string())?;
        fs::rename(&fresh, &plugin_dir).map_err(|error| format!("Could not install {}: {error}", record.name))?;
    }
    let analysis = analyze_installed(home, &record)?;
    let outcome = apply(home, &mut record, &analysis, &plugin_dir.join("source"));
    write_json(&plugin_dir.join(RECORD), &record)?;
    let _ = fs::remove_dir_all(&dir);
    Ok(outcome)
}

pub fn set_enabled(home: &Path, id: &str, enabled: bool) -> Result<InstallOutcome, String> {
    let _guard = MUTATION.lock().map_err(|_| "Another install is still finishing.".to_string())?;
    let mut record = read_record(home, id)?.ok_or("That plugin is not installed.")?;
    let plugin_dir = plugins_root(home).join(id);
    let outcome = if enabled {
        let problems = withdraw(home, &mut record);
        let analysis = analyze_installed(home, &record)?;
        let mut outcome = apply(home, &mut record, &analysis, &plugin_dir.join("source"));
        outcome.problems.splice(0..0, problems);
        outcome
    } else {
        InstallOutcome { id: id.into(), problems: withdraw(home, &mut record), ..Default::default() }
    };
    record.enabled = enabled;
    write_json(&plugin_dir.join(RECORD), &record)?;
    Ok(outcome)
}

pub fn remove(home: &Path, id: &str) -> Result<Vec<String>, String> {
    let _guard = MUTATION.lock().map_err(|_| "Another install is still finishing.".to_string())?;
    let mut record = read_record(home, id)?.ok_or("That plugin is not installed.")?;
    let problems = withdraw(home, &mut record);
    let plugin_dir = plugins_root(home).join(id);
    fs::remove_dir_all(&plugin_dir).map_err(|error| format!("Could not remove {}: {error}", plugin_dir.display()))?;
    Ok(problems)
}

pub(super) fn installed_view(home: &Path, record: &PluginRecord) -> InstalledPlugin {
    let folder = plugins_root(home).join(&record.id);
    let analysis = analyze_installed(home, record);
    let mut notes = Vec::new();
    let analysis = analysis.unwrap_or_else(|problem| {
        notes.push(problem);
        PluginAnalysis { name: record.name.clone(), ..Default::default() }
    });
    notes.extend(analysis.notes.iter().cloned());
    if record.enabled {
        for name in record.skills.iter().chain(record.commands.iter()) {
            if !owned_by(home, name, &record.id) {
                notes.push(format!("{name} is no longer in ~/.agents/skills. Turn the plugin off and on to restore it."));
            }
        }
    }
    let mut available = analysis.skills.clone();
    available.extend(analysis.commands.iter().map(|command| SkillInfo { name: command.name.clone(), description: command.description.clone(), folder: command.file.clone() }));
    InstalledPlugin {
        id: record.id.clone(),
        name: analysis.name.clone(),
        display_name: analysis.display_name.clone(),
        description: analysis.description.clone(),
        long_description: analysis.long_description.clone(),
        version: analysis.version.clone(),
        author: analysis.author.clone(),
        homepage: analysis.homepage.clone(),
        license: analysis.license.clone(),
        category: analysis.category.clone(),
        keywords: analysis.keywords.clone(),
        brand_color: analysis.brand_color.clone(),
        formats: analysis.formats.clone(),
        icon: record.icon.as_ref().and_then(|name| data_url(&folder.join(name))),
        avatar: data_url(&folder.join("avatar.png")),
        origin: record.origin.view(),
        enabled: record.enabled,
        installed_at: record.installed_at,
        updated_at: record.updated_at,
        available_skills: available,
        skills: record.skills.clone(),
        commands: record.commands.clone(),
        servers: record.servers.iter().map(|server| server.name.clone()).collect(),
        server_details: analysis.servers.clone(),
        agents: analysis.agents.clone(),
        hooks: analysis.hooks,
        installed_hooks: record.hooks.iter().map(|hook| format!("{} ({})", hook.tool, hook.when)).collect(),
        lsp: analysis.lsp,
        notes,
        folder: folder.to_string_lossy().into_owned(),
    }
}

pub(super) fn marketplace_view(home: &Path, record: &MarketplaceRecord) -> MarketplaceView {
    MarketplaceView {
        id: record.id.clone(),
        name: record.name.clone(),
        description: record.description.clone(),
        owner: record.owner.clone(),
        origin: record.origin.view(),
        added_at: record.added_at,
        refreshed_at: record.refreshed_at,
        avatar: data_url(&marketplaces_root(home).join(format!("{}.png", record.id))),
        plugins: record.plugins.clone(),
    }
}

pub fn library(home: &Path) -> Library {
    let mut problems = Vec::new();
    let mut plugins = Vec::new();
    for child in sorted_children(&plugins_root(home)) {
        let Some(id) = child.file_name().and_then(|name| name.to_str()).map(str::to_string) else { continue };
        if id.starts_with('.') || !is_plain_dir(&child) {
            continue;
        }
        match read_record(home, &id) {
            Ok(Some(record)) => plugins.push(installed_view(home, &record)),
            Ok(None) => {}
            Err(problem) => problems.push(problem),
        }
    }
    let mut marketplaces = Vec::new();
    for child in sorted_children(&marketplaces_root(home)) {
        if child.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        match read_json(&child).and_then(|value| value.map(serde_json::from_value::<MarketplaceRecord>).transpose().map_err(|error| error.to_string())) {
            Ok(Some(record)) => marketplaces.push(marketplace_view(home, &record)),
            Ok(None) => {}
            Err(problem) => problems.push(format!("{}: {problem}", display_name(&child))),
        }
    }
    let mut avatars = BTreeMap::new();
    let mut avatars_pending = false;
    let root = avatars_root(home);
    for owner in listing_owners(marketplaces.iter().map(|market| (market.origin.owner.as_str(), market.plugins.as_slice()))) {
        match avatar_state(&root, &owner) {
            AvatarState::Cached(file) => {
                if let Some(url) = data_url(&file) {
                    avatars.insert(owner, url);
                }
            }
            AvatarState::Pending => avatars_pending = true,
            AvatarState::Missing => {}
        }
    }
    Library { plugins, marketplaces, plugins_root: plugins_root(home).to_string_lossy().into_owned(), problems, avatars, avatars_pending }
}

/// The GitHub owner of a listing that lives in another repository.
pub(super) fn listing_owner(location: &str) -> Option<String> {
    let (owner, repo) = location.split_once('/')?;
    let valid = !owner.is_empty() && owner.len() <= 39 && owner.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
    (valid && !repo.is_empty() && !repo.contains('/')).then(|| owner.to_ascii_lowercase())
}

/// Every owner the given sources' listings point at, without each source's
/// own owner (its avatar is already the corner badge), sorted and capped.
pub(super) fn listing_owners<'a>(sources: impl Iterator<Item = (&'a str, &'a [MarketplacePlugin])>) -> Vec<String> {
    let mut owners = BTreeSet::new();
    for (source_owner, plugins) in sources {
        for plugin in plugins {
            if let Some(owner) = listing_owner(&plugin.location).filter(|owner| !owner.eq_ignore_ascii_case(source_owner)) {
                owners.insert(owner);
            }
        }
    }
    owners.into_iter().take(MAX_LISTING_AVATARS).collect()
}

pub(super) enum AvatarState {
    Cached(PathBuf),
    /// Fetched without success recently; tried again after `AVATAR_RETRY`.
    Missing,
    Pending,
}

pub(super) fn avatar_state(root: &Path, owner: &str) -> AvatarState {
    let file = root.join(format!("{owner}.png"));
    if is_plain_file(&file) {
        return AvatarState::Cached(file);
    }
    let marker = root.join(format!("{owner}.missing"));
    let recent = fs::symlink_metadata(&marker)
        .ok()
        .filter(|meta| meta.is_file())
        .and_then(|meta| meta.modified().ok())
        .and_then(|at| SystemTime::now().duration_since(at).ok())
        .is_some_and(|age| age < AVATAR_RETRY);
    if recent {
        AvatarState::Missing
    } else {
        AvatarState::Pending
    }
}

/// Fetch the avatars `library` reports as pending, a few at a time. Best
/// effort: an owner whose avatar cannot be fetched keeps the generated tile
/// and is not asked for again for a week. Returns how many were fetched.
pub fn fetch_listing_avatars(home: &Path, avatar: &(dyn Fn(&str, &Path) + Sync)) -> usize {
    let records: Vec<MarketplaceRecord> = sorted_children(&marketplaces_root(home))
        .into_iter()
        .filter(|child| child.extension().and_then(|ext| ext.to_str()) == Some("json"))
        .filter_map(|child| read_json(&child).ok().flatten().and_then(|value| serde_json::from_value(value).ok()))
        .collect();
    let root = avatars_root(home);
    let pending: Vec<String> = listing_owners(records.iter().map(|record| (record.origin.source.owner.as_str(), record.plugins.as_slice())))
        .into_iter()
        .filter(|owner| matches!(avatar_state(&root, owner), AvatarState::Pending))
        .collect();
    if pending.is_empty() || fs::create_dir_all(&root).is_err() {
        return 0;
    }
    let fetched = std::sync::atomic::AtomicUsize::new(0);
    let per_worker = pending.len().div_ceil(AVATAR_WORKERS);
    std::thread::scope(|scope| {
        for chunk in pending.chunks(per_worker) {
            let (root, fetched) = (&root, &fetched);
            scope.spawn(move || {
                for owner in chunk {
                    let file = root.join(format!("{owner}.png"));
                    let marker = root.join(format!("{owner}.missing"));
                    avatar(owner, &file);
                    // Keep only a real image; anything else is a failed fetch.
                    if is_plain_file(&file) && data_url(&file).is_some() {
                        let _ = fs::remove_file(&marker);
                        fetched.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    } else {
                        let _ = fs::remove_file(&file);
                        let _ = fs::write(&marker, b"");
                    }
                }
            });
        }
    });
    fetched.into_inner()
}
