//! Reading what a repository holds.

use super::*;

/// The `key: value` pairs between `---` lines at the top of a Markdown file,
/// and the byte offset where its body starts. Folded and literal block values
/// are joined from their indented lines.
pub fn frontmatter(text: &str) -> (Map<String, Value>, usize) {
    let source = text.strip_prefix('\u{feff}').unwrap_or(text);
    let offset = text.len() - source.len();
    let mut fields = Map::new();
    let Some(first_break) = source.find('\n') else { return (fields, 0) };
    if source[..first_break].trim_end() != "---" {
        return (fields, 0);
    }
    let mut position = first_break + 1;
    let mut lines: Vec<&str> = Vec::new();
    let mut closed = None;
    while position <= source.len() {
        let end = source[position..].find('\n').map(|index| position + index).unwrap_or(source.len());
        let line = source[position..end].trim_end_matches('\r');
        if line.trim_end() == "---" {
            closed = Some((end + 1).min(source.len()));
            break;
        }
        lines.push(line);
        if end == source.len() {
            break;
        }
        position = end + 1;
    }
    let Some(body) = closed else { return (Map::new(), 0) };
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index];
        index += 1;
        if line.starts_with([' ', '\t']) || line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else { continue };
        let key = key.trim();
        if key.is_empty() || !key.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')) {
            continue;
        }
        let value = value.trim();
        let text = if matches!(value, ">" | "|" | ">-" | "|-" | ">+" | "|+") {
            let mut parts = Vec::new();
            while index < lines.len() && (lines[index].starts_with([' ', '\t']) || lines[index].trim().is_empty()) {
                parts.push(lines[index].trim());
                index += 1;
            }
            let joiner = if value.starts_with('>') { " " } else { "\n" };
            parts.join(joiner).trim().to_string()
        } else {
            unquote(value)
        };
        fields.insert(key.to_string(), Value::String(text));
    }
    (fields, offset + body)
}

pub(super) fn unquote(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2 && ((trimmed.starts_with('"') && trimmed.ends_with('"')) || (trimmed.starts_with('\'') && trimmed.ends_with('\''))) {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

pub(super) fn read_text(path: &Path, limit: u64) -> Option<String> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > limit {
        return None;
    }
    fs::read_to_string(path).ok()
}

pub(super) fn read_json(path: &Path) -> Result<Option<Value>, String> {
    let Ok(metadata) = fs::symlink_metadata(path) else { return Ok(None) };
    if !metadata.is_file() {
        return Ok(None);
    }
    if metadata.len() > MAX_MANIFEST_BYTES {
        return Err(format!("{} is too large to read.", display_name(path)));
    }
    let raw = fs::read_to_string(path).map_err(|error| format!("Could not read {}: {error}", display_name(path)))?;
    let value: Value = serde_json::from_str(&raw).map_err(|error| format!("{} is not valid JSON: {error}", display_name(path)))?;
    Ok(Some(value))
}

pub(super) fn display_name(path: &Path) -> String {
    let parts: Vec<String> = path.components().rev().take(2).map(|part| part.as_os_str().to_string_lossy().into_owned()).collect();
    parts.into_iter().rev().collect::<Vec<_>>().join("/")
}

pub(super) fn text_field(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty()).map(|text| clip(text, 2000))
}

pub(super) fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_string()
    } else {
        let mut out: String = text.chars().take(max).collect();
        out.push('…');
        out
    }
}

pub(super) fn author_name(value: &Value) -> Option<String> {
    match value.get("author") {
        Some(Value::String(name)) => Some(clip(name.trim(), 120)).filter(|name| !name.is_empty()),
        Some(object @ Value::Object(_)) => text_field(object, "name").map(|name| clip(&name, 120)),
        _ => None,
    }
}

pub(super) fn string_list(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::String(text)) => vec![text.clone()],
        Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

/// Inside `root`, refusing anything that resolves outside it.
pub(super) fn inside(root: &Path, relative: &str) -> Option<PathBuf> {
    let cleaned = clean_path(relative).ok()?;
    let candidate = if cleaned.is_empty() { root.to_path_buf() } else { root.join(&cleaned) };
    let real_root = fs::canonicalize(root).ok()?;
    let real = fs::canonicalize(&candidate).ok()?;
    real.starts_with(&real_root).then_some(candidate)
}

pub(super) fn is_plain_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).map(|metadata| metadata.is_dir()).unwrap_or(false)
}

pub(super) fn is_plain_file(path: &Path) -> bool {
    fs::symlink_metadata(path).map(|metadata| metadata.is_file()).unwrap_or(false)
}

pub(super) fn sorted_children(dir: &Path) -> Vec<PathBuf> {
    let mut children: Vec<PathBuf> = fs::read_dir(dir).map(|entries| entries.filter_map(Result::ok).map(|entry| entry.path()).collect()).unwrap_or_default();
    children.sort();
    children
}

pub(super) fn valid_name(name: &str) -> bool {
    valid_id(name)
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SkillInfo {
    pub name: String,
    pub description: String,
    /// Relative to the plugin's root.
    pub folder: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CommandInfo {
    pub name: String,
    pub description: String,
    /// The Markdown file, relative to the plugin's root.
    pub file: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub name: String,
    pub transport: String,
    /// The command line or URL, as it will run.
    pub display: String,
    /// Variables the configuration expects but cannot be given at install.
    pub needs_env: Vec<String>,
    #[serde(skip)]
    pub value: Value,
}

#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PluginAnalysis {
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
    /// Claude Code, Codex, Agent Skills, MCP.
    pub formats: Vec<String>,
    pub skills: Vec<SkillInfo>,
    pub commands: Vec<CommandInfo>,
    pub servers: Vec<ServerInfo>,
    pub agents: Vec<String>,
    pub hooks: bool,
    pub lsp: bool,
    pub notes: Vec<String>,
    #[serde(skip)]
    pub icon: Option<PathBuf>,
    /// Each agent's file, relative to the plugin root, in `agents` order.
    #[serde(skip)]
    pub agent_files: Vec<String>,
    /// What converting this plugin's hooks could not carry, for the preview.
    #[serde(skip)]
    pub hook_notes: Vec<String>,
}

impl PluginAnalysis {
    pub(super) fn usable(&self) -> bool {
        !self.skills.is_empty() || !self.commands.is_empty() || !self.servers.is_empty() || !self.agents.is_empty()
    }
}

pub(super) fn skill_at(root: &Path, folder: &Path) -> Option<SkillInfo> {
    let file = folder.join("SKILL.md");
    let text = read_text(&file, 512 * 1024)?;
    let (fields, _) = frontmatter(&text);
    let folder_name = folder.file_name()?.to_string_lossy().into_owned();
    let name = fields.get("name").and_then(Value::as_str).map(str::trim).filter(|name| !name.is_empty()).unwrap_or(&folder_name).to_string();
    let description = fields.get("description").and_then(Value::as_str).map(str::trim).unwrap_or("").to_string();
    let relative = folder.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/");
    Some(SkillInfo { name, description: clip(&description, 1024), folder: relative })
}

/// Skill folders under `dir`: `dir` itself when it holds a `SKILL.md`, else
/// its descendants, at most `depth` levels down, without entering a skill.
pub(super) fn find_skills(root: &Path, dir: &Path, depth: usize, out: &mut Vec<SkillInfo>, notes: &mut Vec<String>) {
    if out.len() >= MAX_SKILLS || !is_plain_dir(dir) {
        return;
    }
    if is_plain_file(&dir.join("SKILL.md")) {
        match skill_at(root, dir) {
            Some(skill) if !valid_name(&skill.name) => notes.push(format!("Skipped the skill in {}: “{}” is not a usable skill name.", skill.folder, skill.name)),
            Some(skill) if skill.description.is_empty() => notes.push(format!("Skipped {}: its SKILL.md has no description.", skill.name)),
            Some(skill) if !out.iter().any(|existing| existing.name.eq_ignore_ascii_case(&skill.name)) => out.push(skill),
            _ => {}
        }
        return;
    }
    if depth == 0 {
        return;
    }
    for child in sorted_children(dir) {
        let name = child.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        if matches!(name.as_str(), ".git" | "node_modules" | ".github") {
            continue;
        }
        find_skills(root, &child, depth - 1, out, notes);
    }
}

pub(super) fn find_commands(root: &Path, dir: &Path, prefix: &str, depth: usize, out: &mut Vec<CommandInfo>) {
    for child in sorted_children(dir) {
        let file_name = child.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        if is_plain_dir(&child) && depth > 0 {
            let nested = if prefix.is_empty() { file_name.clone() } else { format!("{prefix}-{file_name}") };
            find_commands(root, &child, &nested, depth - 1, out);
            continue;
        }
        let Some(stem) = file_name.strip_suffix(".md") else { continue };
        if !is_plain_file(&child) {
            continue;
        }
        let name = if prefix.is_empty() { stem.to_string() } else { format!("{prefix}-{stem}") };
        if !valid_name(&name) || out.iter().any(|existing| existing.name == name) {
            continue;
        }
        let Some(text) = read_text(&child, 256 * 1024) else { continue };
        let (fields, body) = frontmatter(&text);
        let description = fields
            .get("description")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| text[body..].lines().map(|line| line.trim().trim_start_matches('#').trim()).find(|line| !line.is_empty()).map(str::to_string))
            .unwrap_or_else(|| format!("The /{name} command."));
        let relative = child.strip_prefix(root).map(|path| path.to_string_lossy().replace('\\', "/")).unwrap_or_default();
        out.push(CommandInfo { name, description: clip(&description, 400), file: relative });
    }
}

/// `${CLAUDE_PLUGIN_ROOT}` and its kin become the installed folder; `${VAR:-x}`
/// becomes `x`; any other `${VAR}` is kept and reported.
pub(super) fn expand(text: &str, plugin_root: &str, needs: &mut Vec<String>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let inner = &after[..end];
        let (name, default) = match inner.split_once(":-") {
            Some((name, default)) => (name, Some(default)),
            None => (inner, None),
        };
        if matches!(name, "CLAUDE_PLUGIN_ROOT" | "PLUGIN_ROOT" | "CODEX_PLUGIN_ROOT" | "GLITTER_PLUGIN_ROOT") {
            out.push_str(plugin_root);
        } else if let Some(default) = default {
            out.push_str(default);
        } else {
            if !needs.iter().any(|known| known == name) {
                needs.push(name.to_string());
            }
            out.push_str(&rest[start..start + 2 + end + 1]);
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

pub(super) fn convert_server(name: &str, raw: &Value, plugin_root: &str) -> Result<ServerInfo, String> {
    if !valid_name(name) {
        return Err(format!("“{name}” is not a usable MCP server name."));
    }
    let object = raw.as_object().ok_or_else(|| format!("The {name} server is not an object."))?;
    let declared = object.get("type").or_else(|| object.get("transport")).and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
    let url = object.get("url").and_then(Value::as_str);
    let mut needs = Vec::new();
    let mut value = Map::new();
    if declared == "sse" {
        return Err(format!("{name} uses the SSE transport, which the built-in agent does not support."));
    }
    let (transport, display) = if matches!(declared.as_str(), "http" | "streamable-http" | "streamablehttp") || (declared.is_empty() && url.is_some()) {
        let url = url.ok_or_else(|| format!("The {name} server has no url."))?;
        let url = expand(url, plugin_root, &mut needs);
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            return Err(format!("The {name} server's url must be http or https."));
        }
        value.insert("transport".into(), json!("http"));
        value.insert("url".into(), json!(url));
        if let Some(headers) = object.get("headers").and_then(Value::as_object) {
            let headers: Map<String, Value> = headers.iter().filter_map(|(key, value)| value.as_str().map(|text| (key.clone(), json!(expand(text, plugin_root, &mut needs))))).collect();
            if !headers.is_empty() {
                value.insert("headers".into(), Value::Object(headers));
            }
        }
        ("http", url)
    } else {
        let command = object.get("command").and_then(Value::as_str).map(str::trim).filter(|command| !command.is_empty()).ok_or_else(|| format!("The {name} server has no command."))?;
        let command = expand(command, plugin_root, &mut needs);
        let args: Vec<String> =
            object.get("args").and_then(Value::as_array).map(|items| items.iter().filter_map(Value::as_str).map(|arg| expand(arg, plugin_root, &mut needs)).collect()).unwrap_or_default();
        if args.len() > 64 {
            return Err(format!("The {name} server has more than 64 arguments."));
        }
        value.insert("transport".into(), json!("stdio"));
        value.insert("command".into(), json!(command));
        value.insert("args".into(), json!(args));
        if let Some(env) = object.get("env").and_then(Value::as_object) {
            let env: Map<String, Value> = env
                .iter()
                .filter(|(key, _)| key.as_str() != "NODE_OPTIONS")
                .filter_map(|(key, value)| value.as_str().map(|text| (key.clone(), json!(expand(text, plugin_root, &mut needs)))))
                .collect();
            if !env.is_empty() {
                value.insert("env".into(), Value::Object(env));
            }
        }
        ("stdio", std::iter::once(command).chain(args).collect::<Vec<_>>().join(" "))
    };
    Ok(ServerInfo { name: name.to_string(), transport: transport.into(), display, needs_env: needs, value: Value::Object(value) })
}

pub(super) fn servers_from(document: &Value, plugin_root: &str, out: &mut Vec<ServerInfo>, notes: &mut Vec<String>) {
    let Some(object) = document.as_object() else { return };
    let block = object.get("mcpServers").and_then(Value::as_object).unwrap_or(object);
    for (name, raw) in block {
        if out.iter().any(|server| &server.name == name) {
            continue;
        }
        match convert_server(name, raw, plugin_root) {
            Ok(server) => out.push(server),
            Err(problem) => notes.push(problem),
        }
    }
}

pub(super) fn read_manifest(root: &Path) -> Result<(Option<Value>, Option<Value>), String> {
    Ok((read_json(&root.join(".claude-plugin/plugin.json"))?, read_json(&root.join(".codex-plugin/plugin.json"))?))
}

pub(super) fn has_plugin_manifest(root: &Path) -> bool {
    is_plain_file(&root.join(".claude-plugin/plugin.json")) || is_plain_file(&root.join(".codex-plugin/plugin.json"))
}

pub(super) fn icon_in(root: &Path, relative: &str) -> Option<PathBuf> {
    let path = inside(root, relative)?;
    let ext = path.extension()?.to_string_lossy().to_ascii_lowercase();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "svg" | "webp" | "gif") {
        return None;
    }
    let metadata = fs::symlink_metadata(&path).ok()?;
    (metadata.is_file() && metadata.len() <= MAX_ICON_BYTES).then_some(path)
}

/// Read one plugin folder. `entry` is its marketplace listing when it came
/// from one: a `strict: false` listing names the components itself.
/// `install_root` is the path its servers will see as the plugin root.
pub fn analyze_plugin(root: &Path, entry: Option<&Value>, fallback_name: &str, install_root: &str) -> Result<PluginAnalysis, String> {
    if !is_plain_dir(root) {
        return Err("That folder is not in the repository.".into());
    }
    let (claude, codex) = read_manifest(root)?;
    let empty = Value::Null;
    let interface = codex.as_ref().and_then(|value| value.get("interface")).unwrap_or(&empty);
    let sources: Vec<&Value> = [entry, claude.as_ref(), codex.as_ref()].into_iter().flatten().collect();
    let first = |key: &str| sources.iter().find_map(|value| text_field(value, key));
    let mut analysis = PluginAnalysis::default();
    let raw_name = first("name").unwrap_or_else(|| fallback_name.to_string());
    analysis.name = clip(&raw_name, 80);
    analysis.display_name = text_field(interface, "displayName").or_else(|| entry.and_then(|value| text_field(value, "displayName")));
    analysis.description = text_field(interface, "shortDescription").or_else(|| first("description"));
    analysis.long_description = text_field(interface, "longDescription");
    analysis.version = first("version").map(|version| clip(&version, 40));
    analysis.author = sources.iter().find_map(|value| author_name(value)).or_else(|| text_field(interface, "developerName"));
    analysis.homepage = first("homepage").or_else(|| text_field(interface, "websiteURL")).filter(|url| url.starts_with("https://") || url.starts_with("http://"));
    analysis.license = first("license").map(|license| clip(&license, 60));
    analysis.category = first("category").or_else(|| text_field(interface, "category")).map(|category| clip(&category, 40));
    analysis.keywords = sources.iter().flat_map(|value| string_list(value.get("keywords")).into_iter().chain(string_list(value.get("tags")))).fold(Vec::new(), |mut all, word| {
        let word = clip(word.trim(), 32);
        if !word.is_empty() && all.len() < 12 && !all.iter().any(|known: &String| known.eq_ignore_ascii_case(&word)) {
            all.push(word);
        }
        all
    });
    analysis.brand_color = text_field(interface, "brandColor").filter(|color| color.len() == 7 && color.starts_with('#') && color[1..].bytes().all(|byte| byte.is_ascii_hexdigit()));
    if claude.is_some() {
        analysis.formats.push("Claude Code".into());
    }
    if codex.is_some() {
        analysis.formats.push("Codex".into());
    }
    let manifest_present = claude.is_some() || codex.is_some() || entry.is_some();

    // Skills: the listing's or manifest's paths, else the conventional folder,
    // else (for a repository with no manifest) anywhere a few levels down.
    let mut skill_paths: Vec<String> = Vec::new();
    for value in &sources {
        skill_paths.extend(string_list(value.get("skills")));
    }
    let mut notes = Vec::new();
    let mut skills = Vec::new();
    if !skill_paths.is_empty() {
        for path in &skill_paths {
            match inside(root, path) {
                Some(dir) => find_skills(root, &dir, 3, &mut skills, &mut notes),
                None => notes.push(format!("Skipped {path}: it is not a folder in the plugin.")),
            }
        }
    } else if is_plain_dir(&root.join("skills")) {
        find_skills(root, &root.join("skills"), 3, &mut skills, &mut notes);
    } else if !manifest_present {
        find_skills(root, root, 3, &mut skills, &mut notes);
    }
    if skills.len() >= MAX_SKILLS {
        notes.push(format!("Only the first {MAX_SKILLS} skills are offered."));
    }
    if !skills.is_empty() {
        analysis.formats.push("Agent Skills".into());
    }
    analysis.skills = skills;

    // Commands become skills the user can call with /name.
    let mut command_paths: Vec<String> = Vec::new();
    for value in &sources {
        command_paths.extend(string_list(value.get("commands")));
    }
    if command_paths.is_empty() && manifest_present {
        command_paths.push("commands".into());
    }
    let mut commands = Vec::new();
    for path in &command_paths {
        let Some(location) = inside(root, path) else { continue };
        if is_plain_dir(&location) {
            find_commands(root, &location, "", 1, &mut commands);
        } else if is_plain_file(&location) {
            if let Some(parent) = location.parent() {
                let mut single = Vec::new();
                find_commands(root, parent, "", 0, &mut single);
                commands.extend(single.into_iter().filter(|command| location.ends_with(&command.file)));
            }
        }
    }
    commands.retain(|command| !analysis.skills.iter().any(|skill| skill.name.eq_ignore_ascii_case(&command.name)));
    analysis.commands = commands;

    // MCP servers: inline in a manifest, a path from it, or `.mcp.json`.
    let mut servers = Vec::new();
    let mut declared_mcp = false;
    for value in &sources {
        match value.get("mcpServers") {
            Some(inline @ Value::Object(_)) => {
                declared_mcp = true;
                servers_from(inline, install_root, &mut servers, &mut notes);
            }
            Some(other) => {
                for path in string_list(Some(other)) {
                    declared_mcp = true;
                    if let Some(file) = inside(root, &path) {
                        if let Some(document) = read_json(&file)? {
                            servers_from(&document, install_root, &mut servers, &mut notes);
                        }
                    }
                }
            }
            None => {}
        }
    }
    if !declared_mcp {
        if let Some(document) = read_json(&root.join(".mcp.json"))? {
            servers_from(&document, install_root, &mut servers, &mut notes);
        }
    }
    for server in &servers {
        if !server.needs_env.is_empty() {
            notes.push(format!(
                "{} expects {} from the environment. Add {} to its entry in ~/.glitter/mcp.json after installing.",
                server.name,
                server.needs_env.join(", "),
                if server.needs_env.len() == 1 { "it" } else { "them" }
            ));
        }
    }
    if !servers.is_empty() {
        analysis.formats.push("MCP".into());
    }
    analysis.servers = servers;

    // Agent definitions become delegation profiles the built-in agent can
    // choose; each one only narrows the tools of the thread that starts it.
    let mut agents: Vec<String> = Vec::new();
    let mut agent_files = Vec::new();
    let mut agent_paths: Vec<String> = sources.iter().flat_map(|value| string_list(value.get("agents"))).collect();
    if agent_paths.is_empty() {
        agent_paths.push("agents".into());
    }
    'paths: for path in agent_paths {
        let Ok(path) = clean_path(&path) else { continue };
        let Some(dir) = inside(root, &path).filter(|dir| is_plain_dir(dir)) else { continue };
        for child in sorted_children(&dir) {
            let Some(file_name) = child.file_name().and_then(|name| name.to_str()).map(str::to_string) else { continue };
            let Some(stem) = file_name.strip_suffix(".md") else { continue };
            if !is_plain_file(&child) {
                continue;
            }
            let name = read_text(&child, MAX_AGENT_BYTES)
                .and_then(|text| frontmatter(&text).0.get("name").and_then(Value::as_str).map(str::to_string))
                .filter(|name| valid_name(name))
                .unwrap_or_else(|| stem.to_string());
            if agents.iter().any(|known| known.eq_ignore_ascii_case(&name)) {
                continue;
            }
            if agents.len() >= MAX_AGENTS {
                notes.push(format!("Only the first {MAX_AGENTS} agents are offered."));
                break 'paths;
            }
            agents.push(name);
            agent_files.push(if path.is_empty() { file_name } else { format!("{path}/{file_name}") });
        }
    }
    analysis.agents = agents;
    analysis.agent_files = agent_files;
    analysis.hooks = is_plain_file(&root.join("hooks/hooks.json"))
        || sources.iter().any(|value| match value.get("hooks") {
            Some(Value::Object(map)) => !map.is_empty(),
            Some(Value::String(_)) | Some(Value::Array(_)) => true,
            _ => false,
        });
    // Claude Code command hooks for PreToolUse/PostToolUse convert into
    // Glitter hooks at install time (D4.17, closing D3.2's residual). The
    // preview names what did not convert; the converted commands themselves
    // carry absolute paths under the installed source root and are written
    // only by `apply`, which re-reads the hooks document from that tree and
    // stamps ownership with the plugin id.
    let mut hook_documents: Vec<Value> = sources.iter().filter_map(|value| value.get("hooks").filter(|value| value.is_object()).cloned()).collect();
    if is_plain_file(&root.join("hooks/hooks.json")) {
        if let Some(document) = read_json(&root.join("hooks/hooks.json"))? {
            hook_documents.push(document);
        }
    }
    for document in &hook_documents {
        let (_, conversion_notes) = crate::hook_convert::convert_hooks(document, "", Path::new(install_root));
        analysis.hook_notes.extend(conversion_notes);
    }
    analysis.lsp = is_plain_file(&root.join(".lsp.json")) || sources.iter().any(|value| value.get("lspServers").is_some());
    analysis.icon = [text_field(interface, "logo"), text_field(interface, "composerIcon")]
        .into_iter()
        .flatten()
        .chain(ICON_NAMES.iter().map(|name| name.to_string()))
        .find_map(|relative| icon_in(root, &relative));
    analysis.notes = notes;
    Ok(analysis)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketplacePlugin {
    pub name: String,
    pub description: Option<String>,
    pub version: Option<String>,
    pub category: Option<String>,
    pub author: Option<String>,
    pub homepage: Option<String>,
    pub keywords: Vec<String>,
    /// Where its files live: this repository, or `owner/repo`.
    pub location: String,
    /// False for a source this app cannot fetch (another host, a package).
    pub supported: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketplaceAnalysis {
    pub name: String,
    pub description: Option<String>,
    pub owner: Option<String>,
    pub plugins: Vec<MarketplacePlugin>,
}

pub(super) fn marketplace_document(root: &Path) -> Result<Option<Value>, String> {
    if let Some(document) = read_json(&root.join(".claude-plugin/marketplace.json"))? {
        return Ok(Some(document));
    }
    read_json(&root.join(".agents/plugins/marketplace.json"))
}

pub(super) enum EntrySource {
    Local(String),
    Github(GithubSource),
    Unsupported(String),
}

pub(super) fn github_from_url(url: &str) -> Option<SourceRequest> {
    parse_source(url).ok()
}

pub(super) fn entry_source(entry: &Value) -> EntrySource {
    let pinned = |object: &Value| -> Option<String> {
        object.get("sha").and_then(Value::as_str).filter(|sha| is_commit(sha)).or_else(|| object.get("ref").and_then(Value::as_str).filter(|reference| valid_reference(reference))).map(str::to_string)
    };
    match entry.get("source") {
        None => EntrySource::Local(String::new()),
        Some(Value::String(text)) => {
            if text.starts_with("./") || text == "." || text.starts_with("../") || !text.contains('/') && !text.contains(':') {
                EntrySource::Local(text.clone())
            } else {
                match github_from_url(text) {
                    Some(request) if request.tree.is_empty() => EntrySource::Github(GithubSource { owner: request.owner, repo: request.repo, reference: request.reference, path: request.path }),
                    _ => EntrySource::Unsupported(text.clone()),
                }
            }
        }
        Some(object @ Value::Object(_)) => {
            let kind = object.get("source").and_then(Value::as_str).unwrap_or("");
            let path = object.get("path").and_then(Value::as_str).unwrap_or("");
            let reference = pinned(object);
            let target = match kind {
                "github" => object.get("repo").and_then(Value::as_str).map(str::to_string),
                "url" | "git" | "git-subdir" => object.get("url").and_then(Value::as_str).map(str::to_string),
                _ => None,
            };
            let Some(target) = target else {
                return EntrySource::Unsupported(kind.to_string());
            };
            if target.starts_with("./") || target == "." {
                return EntrySource::Local(format!("{}/{}", target.trim_end_matches('/'), path));
            }
            match github_from_url(&target) {
                Some(request) if request.tree.is_empty() => match clean_path(path) {
                    Ok(path) => EntrySource::Github(GithubSource { owner: request.owner, repo: request.repo, reference: reference.or(request.reference), path }),
                    Err(_) => EntrySource::Unsupported(target),
                },
                _ => EntrySource::Unsupported(target),
            }
        }
        Some(_) => EntrySource::Unsupported("unknown".into()),
    }
}

pub fn analyze_marketplace(root: &Path) -> Result<Option<MarketplaceAnalysis>, String> {
    let Some(document) = marketplace_document(root)? else { return Ok(None) };
    let plugins = document.get("plugins").and_then(Value::as_array).ok_or("The marketplace lists no plugins.")?;
    let mut rows = Vec::new();
    for entry in plugins.iter().take(MAX_MARKETPLACE_PLUGINS) {
        let Some(name) = text_field(entry, "name").filter(|name| valid_name(name)) else { continue };
        if rows.iter().any(|row: &MarketplacePlugin| row.name == name) {
            continue;
        }
        let (location, supported) = match entry_source(entry) {
            EntrySource::Local(_) => ("This repository".to_string(), true),
            EntrySource::Github(source) => (format!("{}/{}", source.owner, source.repo), true),
            EntrySource::Unsupported(_) => ("Not on GitHub".to_string(), false),
        };
        rows.push(MarketplacePlugin {
            name,
            description: text_field(entry, "description").map(|text| clip(&text, 600)),
            version: text_field(entry, "version").map(|text| clip(&text, 40)),
            category: text_field(entry, "category").map(|text| clip(&text, 40)),
            author: author_name(entry),
            homepage: text_field(entry, "homepage").filter(|url| url.starts_with("https://")),
            keywords: string_list(entry.get("keywords")).into_iter().chain(string_list(entry.get("tags"))).take(8).collect(),
            location,
            supported,
        });
    }
    let owner = document.get("owner").and_then(|owner| owner.get("name")).and_then(Value::as_str).map(|name| clip(name, 120));
    let description = text_field(&document, "description").or_else(|| document.get("metadata").and_then(|meta| text_field(meta, "description")));
    let name = text_field(&document, "name").or_else(|| document.get("interface").and_then(|meta| text_field(meta, "displayName"))).unwrap_or_else(|| "marketplace".into());
    Ok(Some(MarketplaceAnalysis { name: clip(&name, 80), description, owner, plugins: rows }))
}
