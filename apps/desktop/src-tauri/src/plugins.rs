//! Plugins and marketplaces from GitHub.
//!
//! The user names a repository (`owner/repo`, a github.com URL, or a `tree/…`
//! link into one). The native side builds the clone URL itself, fetches one
//! commit into a staging folder with git, and reads what is there:
//!
//! - a Claude Code plugin (`.claude-plugin/plugin.json`) or a Codex plugin
//!   (`.codex-plugin/plugin.json`): skills, commands, MCP servers, agents
//!   (copied to `~/.glitter/agents/<id>` as delegation profiles), and the
//!   parts the built-in agent cannot run (hooks, LSP servers);
//! - a marketplace (`.claude-plugin/marketplace.json` or
//!   `.agents/plugins/marketplace.json`) listing plugins in this or other
//!   repositories;
//! - a plain collection of Agent Skills (folders holding `SKILL.md`), or a
//!   bare `.mcp.json`.
//!
//! Inspecting returns a preview and a token naming the staging folder. Install
//! reads that same folder again, so what is installed is what the user saw;
//! the renderer never supplies file content or a path. An installed plugin
//! keeps its files under `~/.glitter/plugins/<id>/source`, copies its skills
//! into `~/.agents/skills` with an ownership marker (commands become skills
//! there too), and merges its servers into `~/.glitter/mcp.json`, recording
//! each exact entry so removal never touches one the user changed.
use crate::catalog::{config_path, document_servers_mut, read_config, safe_relative, skills_root, valid_id, write_config, MARKER};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const PLUGINS_DIR: [&str; 2] = [".glitter", "plugins"];
const MARKETPLACES_DIR: [&str; 2] = [".glitter", "marketplaces"];
const STAGING_DIR: [&str; 3] = [".glitter", "cache", "github"];
/// GitHub avatars of the owners whose repositories a source's listings point at.
const AVATARS_DIR: [&str; 3] = [".glitter", "cache", "avatars"];
/// Agents imported from plugins: `~/.glitter/agents/<plugin id>/*.md`, read
/// by the harness as user-level delegation profiles (D4.17).
const AGENTS_DIR: [&str; 2] = [".glitter", "agents"];
/// The harness reads at most 32 definitions of at most 32 KB each.
const MAX_AGENTS: usize = 32;
const MAX_AGENT_BYTES: u64 = 32 * 1024;
/// A failed avatar fetch is not retried for a week.
const AVATAR_RETRY: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_LISTING_AVATARS: usize = 400;
const AVATAR_WORKERS: usize = 8;
const RECORD: &str = "plugin.json";
const META: &str = "meta.json";
const MAX_FILES: usize = 4000;
const MAX_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ICON_BYTES: u64 = 512 * 1024;
const MAX_SKILLS: usize = 300;
const MAX_MARKETPLACE_PLUGINS: usize = 2000;
const MAX_SOURCE_CHARS: usize = 512;
const STAGING_TTL: Duration = Duration::from_secs(60 * 60);
const ICON_NAMES: [&str; 6] = ["assets/icon.png", "assets/logo.png", "assets/icon.svg", "assets/logo.svg", "icon.png", "logo.png"];

/// One install, enable, disable or removal at a time: they all rewrite the
/// same `mcp.json` and skill folders.
static MUTATION: Mutex<()> = Mutex::new(());

/// Runs `git` with the given arguments in a folder. The caller supplies the
/// hardened invocation (no prompts, https only, no symlinks, a timeout).
pub type Git<'a> = &'a dyn Fn(&Path, &[String]) -> Result<String, String>;
/// Fetches a GitHub owner's avatar into a file. Best effort: a failure only
/// means the thumbnail falls back to the generated tile.
pub type Avatar<'a> = &'a dyn Fn(&str, &Path);

mod inspect;
mod installed;
mod marketplaces;
mod reading;
mod sources;

pub use inspect::*;
pub use installed::*;
pub use marketplaces::*;
pub use reading::*;
pub use sources::*;

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!("glitter-plugins-{}-{tag}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write(root: &Path, relative: &str, content: &str) {
        let path = root.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    const SHA: &str = "0123456789abcdef0123456789abcdef01234567";

    /// A fake `git` that "fetches" by copying a fixture folder per repository.
    fn fake_git(fixtures: PathBuf) -> impl Fn(&Path, &[String]) -> Result<String, String> {
        move |dir: &Path, args: &[String]| -> Result<String, String> {
            match args.first().map(String::as_str) {
                Some("init") => Ok(String::new()),
                Some("fetch") => {
                    let url = args.iter().find(|arg| arg.starts_with("https://")).unwrap();
                    let name = url.trim_start_matches("https://github.com/").trim_end_matches(".git").replace('/', "_");
                    let fixture = fixtures.join(&name);
                    if !fixture.is_dir() {
                        return Err("fatal: repository not found".into());
                    }
                    copy_tree(&fixture, dir).map(|_| String::new())
                }
                Some("-c") | Some("checkout") => Ok(String::new()),
                Some("rev-parse") => Ok(format!("{SHA}\n")),
                Some("ls-remote") => Ok(format!("{SHA}\trefs/heads/main\n{SHA}\trefs/heads/feature/x\n")),
                _ => Err(format!("unexpected git {args:?}")),
            }
        }
    }

    fn no_avatar(_: &str, _: &Path) {}

    fn claude_plugin(root: &Path) {
        write(root, ".claude-plugin/plugin.json", r#"{"name":"Review Kit","version":"1.2.0","description":"Reviews","author":{"name":"Ada"},"keywords":["review"]}"#);
        write(root, "skills/review/SKILL.md", "---\nname: review\ndescription: Review a diff\n---\nBody");
        write(root, "skills/review/checklist.md", "- one");
        write(root, "skills/nodesc/SKILL.md", "---\nname: nodesc\n---\nBody");
        write(root, "commands/ship.md", "---\ndescription: Ship it\nallowed-tools: Bash\n---\nRun the release.");
        write(root, "agents/helper.md", "---\nname: helper\n---\n");
        write(
            root,
            "hooks/hooks.json",
            r#"{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"${CLAUDE_PLUGIN_ROOT}/bin/guard.sh"}]}],"PostToolUse":[{"matcher":"Edit","hooks":[{"type":"command","command":"npm run format"}]}]}"#,
        );
        write(
            root,
            ".mcp.json",
            r#"{"mcpServers":{"docs":{"command":"${CLAUDE_PLUGIN_ROOT}/bin/docs","args":["--token","${DOCS_TOKEN}","--port","${PORT:-8080}"]},"remote":{"type":"http","url":"https://example.com/mcp"},"old":{"type":"sse","url":"https://example.com/sse"}}}"#,
        );
    }

    #[test]
    fn sources_parse_from_every_common_spelling() {
        let plain = parse_source("anthropics/skills").unwrap();
        assert_eq!((plain.owner.as_str(), plain.repo.as_str(), plain.reference.clone(), plain.path.as_str()), ("anthropics", "skills", None, ""));
        assert_eq!(parse_source("https://github.com/obra/superpowers.git").unwrap().repo, "superpowers");
        assert_eq!(parse_source("github.com/obra/superpowers/").unwrap().owner, "obra");
        assert_eq!(parse_source("git@github.com:obra/superpowers.git").unwrap().repo, "superpowers");
        let pinned = parse_source("owner/repo@v1.2:plugins/x").unwrap();
        assert_eq!(pinned.reference.as_deref(), Some("v1.2"));
        assert_eq!(pinned.path, "plugins/x");
        let tree = parse_source("https://github.com/o/r/tree/feature/x/plugins/kit").unwrap();
        assert_eq!(tree.tree, vec!["feature", "x", "plugins", "kit"]);
        let blob = parse_source("https://github.com/o/r/blob/main/skills/a/SKILL.md").unwrap();
        assert_eq!(blob.tree, vec!["main", "skills", "a"]);
        for bad in ["", "repo", "https://gitlab.com/o/r", "o/r/issues/1", "-o/r", "o/r@--upload-pack=x", "o/r:../../etc", "o/r@a..b", "https://evil.example/o/r", "file:///tmp/o/r"] {
            assert!(parse_source(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn a_tree_link_splits_on_the_longest_known_ref() {
        let refs = vec!["main".to_string(), "feature/x".to_string()];
        let tree: Vec<String> = ["feature", "x", "plugins", "kit"].iter().map(|part| part.to_string()).collect();
        assert_eq!(split_tree(&tree, &refs).unwrap(), (Some("feature/x".into()), "plugins/kit".into()));
        let unknown: Vec<String> = ["v9", "a"].iter().map(|part| part.to_string()).collect();
        assert_eq!(split_tree(&unknown, &refs).unwrap(), (Some("v9".into()), "a".into()));
    }

    #[test]
    fn frontmatter_reads_quoted_and_folded_values() {
        let (fields, body) = frontmatter("---\nname: \"x\"\ndescription: >\n  one\n  two\n---\nBody");
        assert_eq!(fields["name"], "x");
        assert_eq!(fields["description"], "one two");
        assert_eq!(&"---\nname: \"x\"\ndescription: >\n  one\n  two\n---\nBody"[body..], "Body");
        assert!(frontmatter("no frontmatter").0.is_empty());
    }

    #[test]
    fn a_claude_code_plugin_is_read_with_its_unsupported_parts_named() {
        let root = TempDir::new("analyze");
        claude_plugin(&root.0);
        let analysis = analyze_plugin(&root.0, None, "fallback", "/installed").unwrap();
        assert_eq!(analysis.name, "Review Kit");
        assert_eq!(analysis.author.as_deref(), Some("Ada"));
        assert_eq!(analysis.skills.iter().map(|skill| skill.name.as_str()).collect::<Vec<_>>(), vec!["review"]);
        assert!(analysis.notes.iter().any(|note| note.contains("nodesc")));
        assert_eq!(analysis.commands[0].name, "ship");
        assert_eq!(analysis.commands[0].description, "Ship it");
        let docs = analysis.servers.iter().find(|server| server.name == "docs").unwrap();
        assert_eq!(docs.value["command"], "/installed/bin/docs");
        assert_eq!(docs.value["args"], json!(["--token", "${DOCS_TOKEN}", "--port", "8080"]));
        assert_eq!(docs.needs_env, vec!["DOCS_TOKEN"]);
        assert_eq!(analysis.servers.iter().find(|server| server.name == "remote").unwrap().value["transport"], "http");
        assert!(analysis.servers.iter().all(|server| server.name != "old"), "SSE is reported, not installed");
        assert!(analysis.notes.iter().any(|note| note.contains("SSE")));
        assert_eq!(analysis.agents, vec!["helper"]);
        assert!(analysis.hooks);
        assert!(analysis.formats.contains(&"Claude Code".to_string()));
    }

    #[test]
    fn a_repository_of_skills_is_found_a_few_levels_down() {
        let root = TempDir::new("skills");
        write(&root.0, "skills/.curated/pdf/SKILL.md", "---\nname: pdf\ndescription: PDFs\n---\n");
        write(&root.0, "skills/.system/creator/SKILL.md", "---\nname: creator\ndescription: Make skills\n---\n");
        write(&root.0, "README.md", "hi");
        let analysis = analyze_plugin(&root.0, None, "skills", "").unwrap();
        let mut names: Vec<_> = analysis.skills.iter().map(|skill| skill.name.clone()).collect();
        names.sort();
        assert_eq!(names, vec!["creator", "pdf"]);
        assert_eq!(analysis.name, "skills");
    }

    #[test]
    fn marketplace_sources_resolve_local_github_and_unsupported() {
        let root = TempDir::new("market");
        write(
            &root.0,
            ".claude-plugin/marketplace.json",
            r#"{"name":"Team Tools","owner":{"name":"Team"},"plugins":[
            {"name":"local-kit","source":"./plugins/local","description":"Local"},
            {"name":"remote-kit","source":{"source":"git-subdir","url":"https://github.com/acme/tools.git","path":"plugins/r","sha":"0123456789abcdef0123456789abcdef01234567"}},
            {"name":"gh-kit","source":{"source":"github","repo":"acme/gh"}},
            {"name":"npm-kit","source":{"source":"npm","package":"x"}},
            {"name":"bad name!","source":"./x"}
        ]}"#,
        );
        let market = analyze_marketplace(&root.0).unwrap().unwrap();
        assert_eq!(market.name, "Team Tools");
        assert_eq!(market.owner.as_deref(), Some("Team"));
        let rows: Vec<_> = market.plugins.iter().map(|row| (row.name.as_str(), row.location.as_str(), row.supported)).collect();
        assert_eq!(rows, vec![("local-kit", "This repository", true), ("remote-kit", "acme/tools", true), ("gh-kit", "acme/gh", true), ("npm-kit", "Not on GitHub", false)]);
    }

    #[test]
    fn install_disable_enable_and_remove_keep_ownership() {
        let home = TempDir::new("home");
        let fixtures = TempDir::new("fixtures");
        claude_plugin(&fixtures.0.join("ada_review-kit"));
        // Something the user already has with the same name as one of the plugin's skills.
        write(&home.0, ".agents/skills/ship/SKILL.md", "---\nname: ship\ndescription: mine\n---\n");
        write(&home.0, ".glitter/mcp.json", r#"{"mcpServers":{"mine":{"transport":"stdio","command":"x"}}}"#);
        let git = fake_git(fixtures.0.clone());

        let preview = inspect(&home.0, "ada/review-kit", None, &git, &no_avatar).unwrap();
        assert_eq!(preview.kind, "plugin");
        assert_eq!(preview.plugin_id.as_deref(), Some("review-kit"));
        assert!(!preview.installed);
        assert!(preview.conflicts.iter().any(|conflict| conflict.contains("ship")));

        let outcome = install(&home.0, &preview.token, None).unwrap();
        assert_eq!(outcome.skills, vec!["review"]);
        assert_eq!(outcome.hooks.len(), 2, "{outcome:?}");
        let installed_hooks: Value = serde_json::from_str(&fs::read_to_string(home.0.join(".glitter/plugin-hooks.json")).unwrap()).unwrap();
        let hook_entries = installed_hooks.as_array().unwrap();
        assert_eq!(hook_entries.len(), 2);
        let guard = hook_entries.iter().find(|entry| entry["when"] == "pre").expect("the pre hook");
        assert_eq!(guard["tool"], "bash");
        assert_eq!(guard["plugin"], "review-kit");
        assert!(guard["command"].as_str().unwrap().ends_with("/bin/guard.sh"), "the plugin root is expanded: {}", guard["command"]);
        assert!(hook_entries.iter().any(|entry| entry["tool"] == "edit_file" && entry["when"] == "post"));
        assert!(outcome.problems.iter().any(|problem| problem.contains("ship")));
        assert_eq!(outcome.servers, vec!["docs", "remote"]);
        let skill = home.0.join(".agents/skills/review");
        assert!(skill.join("SKILL.md").is_file() && skill.join("checklist.md").is_file());
        assert_eq!(fs::read_to_string(home.0.join(".agents/skills/ship/SKILL.md")).unwrap(), "---\nname: ship\ndescription: mine\n---\n");
        let config: Value = serde_json::from_str(&fs::read_to_string(home.0.join(".glitter/mcp.json")).unwrap()).unwrap();
        assert_eq!(config["mcpServers"]["mine"]["command"], "x");
        let installed_root = home.0.join(".glitter/plugins/review-kit/source");
        assert_eq!(config["mcpServers"]["docs"]["command"], format!("{}/bin/docs", installed_root.display()));
        assert!(!staging_root(&home.0).join(&preview.token).exists(), "the preview is cleared after install");

        let listed = library(&home.0);
        assert_eq!(listed.plugins.len(), 1);
        assert_eq!(listed.plugins[0].origin.commit, SHA);
        assert_eq!(listed.plugins[0].agents, vec!["helper"]);

        assert_eq!(outcome.agents, vec!["helper"]);
        let agent = home.0.join(".glitter/agents/review-kit/helper.md");
        assert_eq!(fs::read_to_string(&agent).unwrap(), "---\nname: helper\n---\n", "the agent file is copied as written");

        set_enabled(&home.0, "review-kit", false).unwrap();
        assert!(!skill.exists());
        assert!(!agent.exists(), "turning the plugin off takes its agents back");
        let remaining_hooks: Value = serde_json::from_str(&fs::read_to_string(home.0.join(".glitter/plugin-hooks.json")).unwrap()).unwrap();
        assert_eq!(remaining_hooks.as_array().unwrap().len(), 0, "turning the plugin off takes its hooks back");
        let config: Value = serde_json::from_str(&fs::read_to_string(home.0.join(".glitter/mcp.json")).unwrap()).unwrap();
        assert!(config["mcpServers"].get("docs").is_none());
        assert_eq!(config["mcpServers"]["mine"]["command"], "x");
        assert!(!library(&home.0).plugins[0].enabled);

        let back = set_enabled(&home.0, "review-kit", true).unwrap();
        assert_eq!(back.skills, vec!["review"]);
        assert_eq!(back.agents, vec!["helper"]);
        assert_eq!(back.hooks.len(), 2, "turning it back on reinstalls its hooks");
        assert!(skill.join("SKILL.md").is_file() && agent.is_file());

        // A server the user edited after install is kept on removal.
        let mut config: Value = serde_json::from_str(&fs::read_to_string(home.0.join(".glitter/mcp.json")).unwrap()).unwrap();
        config["mcpServers"]["remote"]["url"] = json!("https://changed.example/mcp");
        fs::write(home.0.join(".glitter/mcp.json"), serde_json::to_string(&config).unwrap()).unwrap();
        let problems = remove(&home.0, "review-kit").unwrap();
        assert!(problems.iter().any(|problem| problem.contains("remote")));
        assert!(!skill.exists());
        assert!(!home.0.join(".glitter/plugins/review-kit").exists());
        assert!(!home.0.join(".glitter/agents/review-kit").exists(), "removal takes the agents folder too");
        let after_remove: Value = serde_json::from_str(&fs::read_to_string(home.0.join(".glitter/plugin-hooks.json")).unwrap()).unwrap();
        assert_eq!(after_remove.as_array().unwrap().len(), 0, "removal takes the hooks too");
        let config: Value = serde_json::from_str(&fs::read_to_string(home.0.join(".glitter/mcp.json")).unwrap()).unwrap();
        assert!(config["mcpServers"].get("docs").is_none());
        assert_eq!(config["mcpServers"]["remote"]["url"], "https://changed.example/mcp");
        assert!(home.0.join(".agents/skills/ship/SKILL.md").is_file());
    }

    #[test]
    fn a_selection_installs_only_the_chosen_skills() {
        let home = TempDir::new("select-home");
        let fixtures = TempDir::new("select-fixtures");
        write(&fixtures.0.join("o_many"), "skills/a/SKILL.md", "---\nname: a\ndescription: A\n---\n");
        write(&fixtures.0.join("o_many"), "skills/b/SKILL.md", "---\nname: b\ndescription: B\n---\n");
        let git = fake_git(fixtures.0.clone());
        let preview = inspect(&home.0, "o/many", None, &git, &no_avatar).unwrap();
        let outcome = install(&home.0, &preview.token, Some(vec!["b".into()])).unwrap();
        assert_eq!(outcome.skills, vec!["b"]);
        assert!(!home.0.join(".agents/skills/a").exists());
    }

    #[test]
    fn a_plugin_of_only_agents_installs_them_as_delegation_profiles() {
        let home = TempDir::new("agents-home");
        let fixtures = TempDir::new("agents-fixtures");
        let root = fixtures.0.join("o_crew");
        write(&root, ".claude-plugin/plugin.json", r#"{"name":"crew"}"#);
        write(&root, "agents/auditor.md", "---\nname: code-auditor\ndescription: Audits\n---\nAudit only.\n");
        write(&root, "agents/tester.md", "---\nname: tester\n---\nTest only.\n");
        write(&root, "agents/notes.txt", "not an agent");
        let git = fake_git(fixtures.0.clone());
        let preview = inspect(&home.0, "o/crew", None, &git, &no_avatar).unwrap();
        let plugin = preview.plugin.as_ref().unwrap();
        assert_eq!(plugin.agents, vec!["code-auditor", "tester"], "the frontmatter name is the profile name");

        let outcome = install(&home.0, &preview.token, Some(vec!["code-auditor".into()])).unwrap();
        assert_eq!(outcome.agents, vec!["code-auditor"], "a selection limits agents like any other part");
        let folder = home.0.join(".glitter/agents/crew");
        assert_eq!(fs::read_to_string(folder.join("auditor.md")).unwrap(), "---\nname: code-auditor\ndescription: Audits\n---\nAudit only.\n");
        assert!(!folder.join("tester.md").exists() && !folder.join("notes.txt").exists());
        assert!(fs::read_dir(home.0.join(".glitter/agents")).unwrap().all(|entry| !entry.unwrap().file_name().to_string_lossy().starts_with('.')), "no staging folder is left behind");
        remove(&home.0, "crew").unwrap();
        assert!(!folder.exists());
    }

    #[test]
    fn marketplaces_are_added_and_their_plugins_installed_from_their_own_repository() {
        let home = TempDir::new("mkt-home");
        let fixtures = TempDir::new("mkt-fixtures");
        let market = fixtures.0.join("team_market");
        write(
            &market,
            ".claude-plugin/marketplace.json",
            r#"{"name":"Team Tools","plugins":[
            {"name":"local-kit","source":"./plugins/local","description":"Local"},
            {"name":"docs-kit","description":"Doc skills","source":"./","strict":false,"skills":["./skills/docx"]},
            {"name":"remote-kit","source":{"source":"git-subdir","url":"https://github.com/acme/tools.git","path":"plugins/r"}}
        ]}"#,
        );
        write(&market, "plugins/local/.claude-plugin/plugin.json", r#"{"name":"local-kit"}"#);
        write(&market, "plugins/local/skills/lint/SKILL.md", "---\nname: lint\ndescription: Lint\n---\n");
        write(&market, "skills/docx/SKILL.md", "---\nname: docx\ndescription: Word\n---\n");
        write(&market, "skills/xlsx/SKILL.md", "---\nname: xlsx\ndescription: Excel\n---\n");
        write(&fixtures.0.join("acme_tools"), "plugins/r/skills/remote/SKILL.md", "---\nname: remote\ndescription: Remote\n---\n");
        let git = fake_git(fixtures.0.clone());

        let preview = inspect(&home.0, "team/market", None, &git, &no_avatar).unwrap();
        assert_eq!(preview.kind, "marketplace");
        assert!(install(&home.0, &preview.token, None).is_err(), "a marketplace is added, not installed");
        let added = add_marketplace(&home.0, &preview.token).unwrap();
        assert_eq!(added.id, "team-tools");
        assert_eq!(added.plugins.len(), 3);
        assert_eq!(library(&home.0).marketplaces.len(), 1);

        let local = inspect(&home.0, "team/market", Some("local-kit"), &git, &no_avatar).unwrap();
        assert_eq!(local.plugin.as_ref().unwrap().skills[0].name, "lint");
        install(&home.0, &local.token, None).unwrap();

        let strict = inspect(&home.0, "team/market", Some("docs-kit"), &git, &no_avatar).unwrap();
        let names: Vec<_> = strict.plugin.as_ref().unwrap().skills.iter().map(|skill| skill.name.clone()).collect();
        assert_eq!(names, vec!["docx"], "a strict:false listing names its own skills");

        let remote = inspect(&home.0, "team/market", Some("remote-kit"), &git, &no_avatar).unwrap();
        assert_eq!(remote.plugin.as_ref().unwrap().skills[0].name, "remote");
        let outcome = install(&home.0, &remote.token, None).unwrap();
        assert_eq!(outcome.skills, vec!["remote"]);
        let listed = library(&home.0);
        let remote_row = listed.plugins.iter().find(|plugin| plugin.id == "remote-kit").unwrap();
        assert_eq!(remote_row.origin.plugin.as_deref(), Some("remote-kit"));
        assert!(remote_row.origin.url.contains("acme/tools"));

        remove_marketplace(&home.0, "team-tools").unwrap();
        assert!(library(&home.0).marketplaces.is_empty());
    }

    #[test]
    fn listings_in_other_repositories_get_their_owners_avatars() {
        let home = TempDir::new("avatar-home");
        let fixtures = TempDir::new("avatar-fixtures");
        write(
            &fixtures.0.join("team_market"),
            ".claude-plugin/marketplace.json",
            r#"{"name":"Team","plugins":[
            {"name":"local-kit","source":"./plugins/local"},
            {"name":"own-kit","source":{"source":"github","repo":"Team/other"}},
            {"name":"acme-kit","source":{"source":"github","repo":"Acme/tools"}},
            {"name":"ghost-kit","source":{"source":"github","repo":"ghost/kit"}}
        ]}"#,
        );
        let git = fake_git(fixtures.0.clone());
        let preview = inspect(&home.0, "team/market", None, &git, &no_avatar).unwrap();
        add_marketplace(&home.0, &preview.token).unwrap();

        let before = library(&home.0);
        assert!(before.avatars.is_empty());
        assert!(before.avatars_pending, "acme and ghost are not fetched yet");

        let asked = Mutex::new(Vec::new());
        let png = |owner: &str, dest: &Path| {
            asked.lock().unwrap().push(owner.to_string());
            if owner == "acme" {
                fs::write(dest, b"\x89PNG\r\n\x1a\nrest").unwrap();
            } else {
                fs::write(dest, b"<html>not found</html>").unwrap();
            }
        };
        assert_eq!(fetch_listing_avatars(&home.0, &png), 1);
        let mut owners = asked.lock().unwrap().clone();
        owners.sort();
        assert_eq!(owners, vec!["acme", "ghost"], "the source's own owner and in-repo listings are skipped");

        let after = library(&home.0);
        assert!(after.avatars.get("acme").is_some_and(|url| url.starts_with("data:image/png;base64,")));
        assert!(!after.avatars.contains_key("ghost"));
        assert!(!after.avatars_pending, "a failed fetch is remembered, not retried at once");
        assert!(!avatars_root(&home.0).join("ghost.png").exists());
        assert_eq!(fetch_listing_avatars(&home.0, &png), 0);
    }

    #[test]
    fn a_plugin_from_another_repository_with_the_same_name_is_refused() {
        let home = TempDir::new("clash-home");
        let fixtures = TempDir::new("clash-fixtures");
        write(&fixtures.0.join("a_kit"), "skills/x/SKILL.md", "---\nname: x\ndescription: X\n---\n");
        write(&fixtures.0.join("b_kit"), "skills/y/SKILL.md", "---\nname: y\ndescription: Y\n---\n");
        let git = fake_git(fixtures.0.clone());
        let first = inspect(&home.0, "a/kit", None, &git, &no_avatar).unwrap();
        install(&home.0, &first.token, None).unwrap();
        let second = inspect(&home.0, "b/kit", None, &git, &no_avatar).unwrap();
        assert!(install(&home.0, &second.token, None).unwrap_err().contains("already installed"));
        // Reinstalling from the same repository is an update.
        let again = inspect(&home.0, "a/kit", None, &git, &no_avatar).unwrap();
        assert!(again.installed);
        assert_eq!(install(&home.0, &again.token, None).unwrap().skills, vec!["x"]);
    }

    #[test]
    fn a_missing_repository_and_an_empty_one_explain_themselves() {
        let home = TempDir::new("missing-home");
        let fixtures = TempDir::new("missing-fixtures");
        write(&fixtures.0.join("o_empty"), "README.md", "nothing");
        let git = fake_git(fixtures.0.clone());
        assert!(inspect(&home.0, "o/nope", None, &git, &no_avatar).unwrap_err().contains("Could not reach o/nope"));
        assert!(inspect(&home.0, "o/empty", None, &git, &no_avatar).unwrap_err().contains("No plugin"));
        assert!(sorted_children(&staging_root(&home.0)).is_empty(), "failed previews leave nothing behind");
    }

    #[test]
    fn store_markers_never_claim_a_plugin_skill() {
        let home = TempDir::new("marker");
        write(&home.0, ".agents/skills/code-review/SKILL.md", "---\nname: code-review\ndescription: x\n---\n");
        write(&home.0, &format!(".agents/skills/code-review/{MARKER}"), r#"{"id":"code-review","plugin":"kit"}"#);
        let result = crate::catalog::remove(&home.0, None, "code-review").unwrap();
        assert_eq!(result.errors.len(), 1, "the store refuses to delete a plugin's skill");
        assert!(home.0.join(".agents/skills/code-review/SKILL.md").is_file());
    }

    #[test]
    fn slugs_are_safe_folder_names() {
        assert_eq!(slug("Review Kit"), "review-kit");
        assert_eq!(slug("../../etc"), "etc");
        assert_eq!(slug("!!!"), "plugin");
        assert!(valid_id(&slug(&"x".repeat(200))));
    }
}
