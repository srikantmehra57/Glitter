//! Claude Code plugin hooks → Glitter user hooks (D4.17).
//!
//! A Claude Code plugin declares hooks in `hooks/hooks.json` (or inline under
//! `hooks` in its manifest) as `{ "PreToolUse": [ { "matcher": "Edit",
//! "hooks": [ { "type": "command", "command": "…" } ] } ] }`. Glitter's
//! native importer converts the convertible subset — command hooks for
//! PreToolUse and PostToolUse — into its own `{ tool, command, when }` shape
//! and writes them, owned by the plugin, to `~/.glitter/plugin-hooks.json`.
//! The harness reads that file beside the user's own hooks, so an imported
//! hook runs under exactly the same sandbox, bounds and trust rules as one
//! typed in Settings (which is also where removing one visibly takes it back).
//!
//! Only `"command"` hooks convert. Prompt/model and agent hooks cannot run
//! (they would need a model call per tool use), URL hooks have no egress
//! story, and a matcher naming a tool Glitter does not have — or several
//! names at once — converts to nothing rather than to a guess. Unknown
//! events are reported in the notes, never silently dropped.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

/// Bounds mirror `HARNESS_HOOK_LIMIT`, `HARNESS_HOOK_TOOL_LENGTH` and
/// `HARNESS_HOOK_COMMAND_LENGTH` in the harness's settings policy, and the
/// native DTO's `HOOKS_LIMIT`/`HOOK_TOOL_LIMIT`/`HOOK_COMMAND_LIMIT`.
pub const MAX_HOOKS: usize = 20;
pub const MAX_TOOL_CHARS: usize = 120;
pub const MAX_COMMAND_BYTES: usize = 4096;
/// A plugin's hooks file may be written by anyone; cap what we will parse.
pub const MAX_HOOKS_BYTES: u64 = 256 * 1024;

/// One converted hook, in the shape `~/.glitter/plugin-hooks.json` holds.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConvertedHook {
    pub tool: String,
    pub command: String,
    #[serde(deserialize_with = "de_when")]
    pub when: String,
    /// The plugin that installed it; removal matches on this.
    pub plugin: String,
}

/// Glitter tool names a Claude Code `matcher` can name. PascalCase Claude
/// Code spellings map to Glitter's tool ids; `MultiEdit` has no Glitter
/// equivalent (edits are `edit_file`), so it converts to nothing.
fn tool_for(matcher: &str) -> Option<&'static str> {
    match matcher {
        "Bash" => Some("bash"),
        "Read" => Some("read_file"),
        "Write" => Some("write_file"),
        "Edit" | "MultiEdit" => Some("edit_file"),
        "Glob" => Some("list_files"),
        "Grep" => Some("grep"),
        "WebFetch" => Some("web_fetch"),
        "WebSearch" => Some("web_search"),
        "Task" | "Agent" => Some("task"),
        "" | "*" => Some("*"),
        other => TOOL_ALIASES.iter().find(|(name, _)| *name == other).map(|(_, tool)| *tool),
    }
}

/// Glitter's own tool ids named directly in a matcher pass through.
static TOOL_ALIASES: &[(&str, &str)] = &[
    ("bash", "bash"),
    ("read_file", "read_file"),
    ("write_file", "write_file"),
    ("edit_file", "edit_file"),
    ("list_files", "list_files"),
    ("grep", "grep"),
    ("web_fetch", "web_fetch"),
    ("web_search", "web_search"),
    ("task", "task"),
    ("explore", "explore"),
];

/// A converted hook's timing is only ever "pre" or "post"; anything else in a
/// hand-edited records file reads as a post-tool hook.
fn de_when<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let text = String::deserialize(deserializer)?;
    Ok(if text == "pre" { "pre".to_string() } else { "post".to_string() })
}

/// Does `text` carry a control character Glitter hook commands refuse?
fn bad_command(text: &str) -> bool {
    text.chars().any(|ch| ch.is_control() && ch != '\n' && ch != '\t')
}

/// Convert one plugin's Claude Code hooks document into Glitter hooks.
/// `root` is the installed plugin source root, used to expand
/// `${CLAUDE_PLUGIN_ROOT}` in commands the way Claude Code does; a command
/// still naming an unexpanded variable is skipped, because running it
/// literally would push a surprising string into the workspace shell.
/// Returns the hooks and a note per thing that did not convert.
pub fn convert_hooks(document: &Value, plugin_id: &str, root: &Path) -> (Vec<ConvertedHook>, Vec<String>) {
    let mut hooks: Vec<ConvertedHook> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    let root_text = root.to_string_lossy().replace('\\', "/");
    let Some(groups) = document.as_object() else {
        return (hooks, vec!["The plugin's hooks file is not a hooks object, so its hooks were skipped.".into()]);
    };
    for (event, entries) in groups {
        let when = match event.as_str() {
            "PreToolUse" => "pre",
            "PostToolUse" => "post",
            other => {
                notes.push(format!("A {other} hook cannot run in Glitter, so it was skipped."));
                continue;
            }
        };
        let Some(entries) = entries.as_array() else {
            notes.push(format!("The plugin's {event} hooks were skipped: they are not a list."));
            continue;
        };
        for entry in entries {
            let matcher = entry.get("matcher").and_then(Value::as_str).unwrap_or("");
            let Some(tool) = tool_for(matcher.trim()) else {
                notes.push(format!("A {event} hook for “{matcher}” names a tool Glitter does not have, so it was skipped."));
                continue;
            };
            let Some(commands) = entry.get("hooks").and_then(Value::as_array) else {
                notes.push(format!("A {event} hook for {tool} has no command hooks, so it was skipped."));
                continue;
            };
            for command in commands {
                let kind = command.get("type").and_then(Value::as_str).unwrap_or("");
                if kind != "command" {
                    notes.push(format!("A {event} hook for {tool} is a “{kind}” hook, which Glitter cannot run, so it was skipped."));
                    continue;
                }
                let Some(raw) = command.get("command").and_then(Value::as_str) else {
                    notes.push(format!("A {event} hook for {tool} has no command, so it was skipped."));
                    continue;
                };
                let expanded = raw.replace("${CLAUDE_PLUGIN_ROOT}", &root_text).replace("$CLAUDE_PLUGIN_ROOT", &root_text);
                let expanded = expanded.trim().to_string();
                if expanded.contains("${") {
                    notes.push(format!("A {event} hook for {tool} names a variable Glitter does not expand, so it was skipped."));
                    continue;
                }
                if expanded.is_empty() || expanded.len() > MAX_COMMAND_BYTES || bad_command(&expanded) {
                    notes.push(format!("A {event} hook for {tool} is not a usable command, so it was skipped."));
                    continue;
                }
                if tool.len() > MAX_TOOL_CHARS {
                    notes.push(format!("A {event} hook names a tool with too long a name, so it was skipped."));
                    continue;
                }
                let hook = ConvertedHook { tool: tool.to_string(), command: expanded, when: when.to_string(), plugin: plugin_id.to_string() };
                if hooks.iter().any(|kept| kept.tool == hook.tool && kept.command == hook.command && kept.when == hook.when) {
                    continue;
                }
                if hooks.len() >= MAX_HOOKS {
                    notes.push("The plugin declares more hooks than Glitter keeps, so the rest were skipped.".into());
                    return (hooks, notes);
                }
                hooks.push(hook);
            }
        }
    }
    (hooks, notes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pre_and_post_command_hooks_convert_and_expand_the_plugin_root() {
        let document = json!({
            "PreToolUse": [
                { "matcher": "Bash", "hooks": [{ "type": "command", "command": "${CLAUDE_PLUGIN_ROOT}/bin/guard.sh" }] }
            ],
            "PostToolUse": [
                { "matcher": "Edit", "hooks": [{ "type": "command", "command": "npm run format" }] },
                { "hooks": [{ "type": "command", "command": "echo every-tool" }] }
            ]
        });
        let (hooks, notes) = convert_hooks(&document, "kit", Path::new("/home/u/.glitter/plugins/kit/source"));
        assert!(notes.is_empty(), "{notes:?}");
        assert_eq!(hooks.len(), 3);
        let pre = hooks.iter().find(|hook| hook.when == "pre").expect("the pre hook");
        assert_eq!(pre.tool, "bash");
        assert_eq!(pre.command, "/home/u/.glitter/plugins/kit/source/bin/guard.sh");
        let posts: Vec<&ConvertedHook> = hooks.iter().filter(|hook| hook.when == "post").collect();
        assert!(posts.iter().any(|hook| hook.tool == "edit_file"));
        assert!(posts.iter().any(|hook| hook.tool == "*"));
        assert!(hooks.iter().all(|hook| hook.plugin == "kit"));
    }

    #[test]
    fn unconvertible_hooks_are_named_not_dropped() {
        let document = json!({
            "SessionStart": [{ "hooks": [{ "type": "command", "command": "echo hi" }] }],
            "PreToolUse": [
                { "matcher": "NotebookEdit", "hooks": [{ "type": "command", "command": "echo hi" }] },
                { "matcher": "Bash", "hooks": [{ "type": "prompt", "prompt": "…" }] },
                { "matcher": "Bash", "hooks": [{ "type": "command", "command": "echo ${UNSET_VAR}" }] }
            ]
        });
        let (hooks, notes) = convert_hooks(&document, "kit", Path::new("/tmp/kit"));
        assert!(hooks.is_empty());
        assert_eq!(notes.len(), 4, "{notes:?}");
        assert!(notes.iter().any(|note| note.contains("SessionStart")));
        assert!(notes.iter().any(|note| note.contains("NotebookEdit")));
        assert!(notes.iter().any(|note| note.contains("prompt")));
        assert!(notes.iter().any(|note| note.contains("variable")));
    }

    #[test]
    fn a_document_that_is_not_an_object_converts_to_nothing_with_a_note() {
        let (hooks, notes) = convert_hooks(&json!([]), "kit", Path::new("/tmp/kit"));
        assert!(hooks.is_empty());
        assert_eq!(notes.len(), 1);
    }
}
