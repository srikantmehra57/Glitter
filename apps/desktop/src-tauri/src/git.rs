//! Git for granted workspaces: hardened git invocation, status, diffs and review,
//! branches, push/pull and pull requests, discard/stage/commit, conflict
//! resolution, and per-thread worktree commands.

use super::*;

pub(crate) const DIFF_LIMIT: usize = 1_500_000;

pub(crate) const GIT_GRAPH_COMMITS: usize = 200;

pub(crate) const GIT_GRAPH_BYTES: usize = 512 * 1024;

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    pub path: String,
    /// Exact two-column porcelain XY status: `" M"` is unstaged, `"M "` staged.
    pub status: String,
    pub added: u32,
    pub removed: u32,
    /// Why a new file has no diff preview: binary, tooLarge, unavailable,
    /// unsupported, or limit. Absent when the preview was produced.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_skipped: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitSnapshot {
    /// False when the granted folder is not inside a git working tree; the
    /// dock shows an initialize action instead of pretending git failed.
    pub repository: bool,
    pub branch: String,
    pub dirty: bool,
    pub files: Vec<GitFile>,
    pub diff: String,
    pub truncated: bool,
    /// Repo-relative paths with unresolved merge conflicts (porcelain XY
    /// contains `U`, or is `AA`/`DD`). Empty outside a conflicted operation.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub conflicted: Vec<String>,
    /// The in-progress operation git named: `merge`, `rebase`, `cherry-pick`,
    /// `revert`, or `bisect`. Absent when no operation is in progress.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation: Option<String>,
}

impl GitSnapshot {
    /// A granted folder outside any repository: an honest "no repo" answer,
    /// not a git error.
    pub(crate) fn plain() -> Self {
        GitSnapshot { repository: false, branch: String::new(), dirty: false, files: Vec::new(), diff: String::new(), truncated: false, conflicted: Vec::new(), operation: None }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitGraph {
    pub graph: String,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitReview {
    pub files: Vec<GitFile>,
    pub diff: String,
    pub truncated: bool,
    pub base_commit: Option<String>,
    pub head_commit: Option<String>,
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ReviewScope {
    All,
    LastTurn,
    Staged,
    Unstaged,
    Branch,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GitReviewRequest {
    pub(crate) scope: ReviewScope,
    pub(crate) base: Option<String>,
    pub(crate) session_id: Option<String>,
    pub(crate) snapshot_id: Option<String>,
}

pub(crate) fn run_git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    run_git_with(cwd, &[], args)
}

/// Read-only `git`. `--no-optional-locks` stops a background refresh from
/// taking `index.lock` for git's opportunistic stat update, which would make
/// the agent's own `git add` / `git commit` in the same repository fail with
/// "Unable to create index.lock" for as long as the refresh runs.
pub(crate) fn run_git_read(cwd: &Path, args: &[&str]) -> Result<String, String> {
    run_git_output(read_git_command(cwd)?, args)
}

/// Remove ambient `GIT_*` overrides (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`)
/// so a parent shell environment can never redirect a grant-scoped git command
/// into another repository.
pub(crate) fn strip_ambient_git_env(cmd: &mut Command) {
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            cmd.env_remove(key);
        }
    }
}

/// Settings every app git call forces, whatever the repository says. Hooks and
/// fsmonitor belong to the repository, which an agent can modify; native Git
/// runs with the app's authority, so it must never execute them. `ext::`
/// remote URLs run a command, so they stay off too.
pub(crate) const FORCED_GIT_CONFIG: [(&str, &str); 3] = [("core.hooksPath", "/dev/null"), ("core.fsmonitor", "false"), ("protocol.ext.allow", "never")];

/// What an app git call is about to do, which decides the repository settings
/// it must refuse to run with.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum GitUse {
    Local,
    Commit,
    Network,
}

/// The repository's own settings (local and worktree scope) that would make
/// the app's git run a program or send a connection somewhere else. The agent
/// can write `.git/config`, so these are not trusted the way the user's global
/// settings are. Filter and diff drivers are blanked, because git reaches them
/// on a background status refresh with no click. Keys that cannot be blanked
/// safely refuse the operations that would read them. Read at call time, so
/// the overrides match what git itself is about to read; the agent's sandbox
/// cannot write the files that config comes from (`.git/config`,
/// `config.worktree`, `commondir`), so it cannot change it in between.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct RepoGitConfig {
    pub(crate) overrides: Vec<(String, String)>,
    pub(crate) any: Vec<String>,
    pub(crate) commit: Vec<String>,
    pub(crate) network: Vec<String>,
}

impl RepoGitConfig {
    pub(crate) fn read(cwd: &Path) -> Result<Self, String> {
        let mut cmd = command("git");
        strip_ambient_git_env(&mut cmd);
        for (key, value) in FORCED_GIT_CONFIG {
            cmd.arg("-c").arg(format!("{key}={value}"));
        }
        let output = cmd.current_dir(cwd).args(["config", "--list", "--show-scope", "--null"]).stdin(std::process::Stdio::null()).output().map_err(|err| format!("git failed: {err}"))?;
        // No config at all may end with a failure status and print nothing.
        // Anything on stderr (a malformed file, a Git too old for
        // `--show-scope`) refuses rather than reading as "no settings".
        if !output.status.success() && (!output.stdout.is_empty() || !output.stderr.iter().all(u8::is_ascii_whitespace)) {
            return Err(format!("Could not read this repository's Git settings: {}", String::from_utf8_lossy(&output.stderr).trim()));
        }
        Ok(Self::parse(&String::from_utf8_lossy(&output.stdout)))
    }

    /// `--show-scope --null` prints `scope\0key\nvalue\0` per entry.
    pub(crate) fn parse(listing: &str) -> Self {
        let mut config = Self::default();
        let mut fields = listing.split('\0');
        while let (Some(scope), Some(entry)) = (fields.next(), fields.next()) {
            if scope == "local" || scope == "worktree" {
                config.classify(entry.split_once('\n').map_or(entry, |(key, _)| key));
            }
        }
        config
    }

    pub(crate) fn classify(&mut self, key: &str) {
        let (Some((section, rest)), Some((_, name))) = (key.split_once('.'), key.rsplit_once('.')) else {
            return;
        };
        let section = section.to_ascii_lowercase();
        let name = name.to_ascii_lowercase();
        // The subsection keeps its case; git matches it case-sensitively.
        let sub = rest.rsplit_once('.').map(|(sub, _)| sub);
        // A subsection holding `=` cannot be written as `-c key=value`.
        if sub.is_some_and(|sub| sub.contains('=')) && matches!(section.as_str(), "filter" | "diff") {
            self.any.push(key.to_string());
            return;
        }
        let mut blank = |key: String, value: &str| {
            if !self.overrides.iter().any(|(existing, _)| *existing == key) {
                self.overrides.push((key, value.to_string()));
            }
        };
        match (section.as_str(), sub, name.as_str()) {
            ("filter", Some(sub), "clean" | "smudge" | "process") => {
                blank(format!("filter.{sub}.{name}"), "");
                blank(format!("filter.{sub}.required"), "false");
            }
            ("diff", Some(sub), "command" | "textconv") => blank(format!("diff.{sub}.{name}"), ""),
            ("diff", None, "external") => blank("diff.external".into(), ""),
            ("core", None, "worktree") => self.any.push(key.to_string()),
            ("gpg", _, "program") | ("gpg", Some(_), "defaultkeycommand") => self.commit.push(key.to_string()),
            ("core", None, "sshcommand" | "gitproxy" | "askpass")
            | ("credential", _, "helper")
            | ("url", Some(_), "insteadof" | "pushinsteadof")
            | ("remote", Some(_), "uploadpack" | "receivepack" | "vcs" | "proxy")
            | ("http", _, "proxy" | "sslverify" | "sslcainfo" | "sslcapath" | "curloptresolve") => self.network.push(key.to_string()),
            _ => {}
        }
    }

    /// The settings this use must not run with, as an error the user can act on.
    pub(crate) fn refusal(&self, used: GitUse) -> Option<String> {
        let key = self.any.first().or(match used {
            GitUse::Local => None,
            GitUse::Commit => self.commit.first(),
            GitUse::Network => self.network.first(),
        })?;
        Some(format!(
            "This repository's own Git settings set {key}, which can run a program or send the connection somewhere else, so Glitter will not use it. Remove it with `git config --local --unset-all {key}` in a terminal, then try again."
        ))
    }

    /// The forced settings and the blanked drivers.
    pub(crate) fn pairs(&self) -> impl Iterator<Item = (&str, &str)> + '_ {
        FORCED_GIT_CONFIG.iter().copied().chain(self.overrides.iter().map(|(key, value)| (key.as_str(), value.as_str())))
    }

    /// Settings for this use, or the reason it must not run.
    pub(crate) fn guard(cwd: &Path, used: GitUse) -> Result<Self, String> {
        let config = Self::read(cwd)?;
        match config.refusal(used) {
            Some(reason) => Err(reason),
            None => Ok(config),
        }
    }

    /// `git` in `cwd` under these settings. One read can back several
    /// commands: a status refresh runs eight, and reading the settings again
    /// before each one doubled its process count.
    pub(crate) fn command(&self, cwd: &Path) -> Command {
        let mut cmd = command("git");
        strip_ambient_git_env(&mut cmd);
        self.apply_args(&mut cmd);
        cmd.current_dir(cwd);
        cmd
    }

    /// The read-only form: never takes an optional lock, so it cannot race a write.
    pub(crate) fn read_command(&self, cwd: &Path) -> Command {
        let mut cmd = self.command(cwd);
        cmd.arg("--no-optional-locks");
        cmd
    }

    pub(crate) fn apply_args(&self, cmd: &mut Command) {
        for (key, value) in self.pairs() {
            cmd.arg("-c").arg(format!("{key}={value}"));
        }
    }

    /// For a program that runs git itself (`gh`): the same settings through
    /// git's environment, which every git it starts reads.
    pub(crate) fn apply_env(&self, cmd: &mut Command) {
        let start = std::env::var("GIT_CONFIG_COUNT").ok().and_then(|count| count.parse::<usize>().ok()).unwrap_or(0);
        let mut count = start;
        for (key, value) in self.pairs() {
            cmd.env(format!("GIT_CONFIG_KEY_{count}"), key).env(format!("GIT_CONFIG_VALUE_{count}"), value);
            count += 1;
        }
        cmd.env("GIT_CONFIG_COUNT", count.to_string());
    }
}

pub(crate) fn workspace_git_command_for(cwd: &Path, used: GitUse) -> Result<Command, String> {
    Ok(RepoGitConfig::guard(cwd, used)?.command(cwd))
}

pub(crate) fn workspace_git_command(cwd: &Path) -> Result<Command, String> {
    workspace_git_command_for(cwd, GitUse::Local)
}

pub(crate) fn read_git_command(cwd: &Path) -> Result<Command, String> {
    let mut cmd = workspace_git_command(cwd)?;
    cmd.arg("--no-optional-locks");
    Ok(cmd)
}

pub(crate) fn run_git_with(cwd: &Path, global: &[&str], args: &[&str]) -> Result<String, String> {
    let used = if args.first() == Some(&"commit") { GitUse::Commit } else { GitUse::Local };
    let mut cmd = workspace_git_command_for(cwd, used)?;
    cmd.args(global);
    run_git_output(cmd, args)
}

pub(crate) fn run_git_output(mut cmd: Command, args: &[&str]) -> Result<String, String> {
    let output = cmd.args(args).output().map_err(|err| format!("git failed: {err}"))?;
    if !output.status.success() {
        return Err(format!("git {} failed: {}", args.join(" "), String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

pub(crate) fn run_git_read_bytes(cwd: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = read_git_command(cwd)?;
    let output = cmd.args(args).output().map_err(|err| format!("git failed: {err}"))?;
    if !output.status.success() {
        return Err(format!("git {} failed: {}", args.join(" "), String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(output.stdout)
}

/// Read-only `git` whose stdout is bounded: past `limit` bytes the process is
/// killed instead of buffering an arbitrarily large diff (a vendored bundle or
/// lockfile rewrite is easily tens of megabytes) only to throw most of it away.
/// Returns the text and whether it was cut.
pub(crate) fn run_git_capped(cwd: &Path, args: &[&str], limit: usize) -> Result<(String, bool), String> {
    run_git_command_capped(read_git_command(cwd)?, args, limit)
}

/// The private snapshot repository supplies its own isolated Git environment.
/// Both review sources share the same bounded stdout reader.
pub(crate) fn run_git_command_capped(mut cmd: Command, args: &[&str], limit: usize) -> Result<(String, bool), String> {
    use std::io::Read;
    use std::process::Stdio;
    let mut child = cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|err| format!("git failed: {err}"))?;
    // Stderr is drained on its own thread so a chatty git can never fill the
    // pipe and stall while we are still reading stdout.
    let stderr = child.stderr.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = pipe.read_to_string(&mut text);
            text
        })
    });
    let mut bytes = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        stdout.take(limit as u64 + 1).read_to_end(&mut bytes).map_err(|err| format!("git failed: {err}"))?;
    }
    let cut = bytes.len() > limit;
    if cut {
        // Enough has been read; a killed writer is the expected end of a big diff.
        let _ = child.kill();
    }
    let status = child.wait().map_err(|err| format!("git failed: {err}"))?;
    let stderr = stderr.and_then(|handle| handle.join().ok()).unwrap_or_default();
    if !cut && !status.success() {
        return Err(format!("git {} failed: {}", args.join(" "), stderr.trim()));
    }
    bytes.truncate(limit);
    let mut text = String::from_utf8_lossy(&bytes).into_owned();
    let text_cut = cap_text(&mut text, limit);
    Ok((text, cut || text_cut))
}

/// Serializes the git commands that write (stage, commit, discard) so two quick
/// clicks cannot race for `index.lock`. Reads run without optional locks and
/// never wait on this.
pub(crate) static GIT_WRITE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn git_write_lock() -> std::sync::MutexGuard<'static, ()> {
    // The guarded value is `()`, so a poisoned lock holds no broken state.
    GIT_WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `git` with piped stdin (for `git apply`); the patch always comes from a
/// fresh `git diff` the native side ran itself, never from the renderer.
pub(crate) fn run_git_stdin(cwd: &Path, args: &[&str], input: &str) -> Result<String, String> {
    run_git_stdin_bytes(cwd, args, input.as_bytes())
}

/// As `run_git_stdin`, for input that is not guaranteed to be UTF-8.
/// Stdin is written concurrently with output draining so a large patch
/// (up to 20 MB in `git_worktree_handoff`) cannot deadlock if `git` writes
/// warnings or errors exceeding the OS pipe buffer before EOF.
pub(crate) fn run_git_stdin_bytes(cwd: &Path, args: &[&str], input: &[u8]) -> Result<String, String> {
    use std::io::Write;
    let mut cmd = workspace_git_command(cwd)?;
    let mut child = cmd.args(args).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn().map_err(|err| format!("git failed: {err}"))?;
    let mut stdin = child.stdin.take().ok_or_else(|| "git failed: stdin unavailable".to_string())?;
    let (output, written) = std::thread::scope(|scope| {
        let writer = scope.spawn(move || stdin.write_all(input));
        let output = child.wait_with_output();
        (output, writer.join())
    });
    let output = output.map_err(|err| format!("git failed: {err}"))?;
    if !output.status.success() {
        return Err(format!("git {} failed: {}", args.join(" "), String::from_utf8_lossy(&output.stderr).trim()));
    }
    written.map_err(|_| "git failed: stdin writer panicked".to_string())?.map_err(|err| format!("git failed: {err}"))?;
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

pub(crate) fn parse_numstat_z(raw: &str) -> std::collections::HashMap<String, (u32, u32)> {
    let mut counts = std::collections::HashMap::<String, (u32, u32)>::new();
    let parts: Vec<&str> = raw.split('\0').filter(|part| !part.is_empty()).collect();
    let mut index = 0;
    while index < parts.len() {
        let line = parts[index];
        let mut tabs = line.splitn(3, '\t');
        let added = tabs.next().and_then(|value| value.parse().ok()).unwrap_or(0);
        let removed = tabs.next().and_then(|value| value.parse().ok()).unwrap_or(0);
        let mut path = tabs.next().unwrap_or("").to_string();
        if path.is_empty() && index + 2 < parts.len() {
            path = parts[index + 2].to_string();
            index += 2;
        }
        if let Some((_, next)) = path.split_once(" => ") {
            path = next.to_string();
        }
        counts.insert(path.trim_matches('"').to_string(), (added, removed));
        index += 1;
    }
    counts
}

/// `git status --porcelain -z` entries as (path, status). Renames and copies are
/// followed by an extra NUL-separated entry holding the original path, which is skipped.
/// The status keeps both XY columns exactly: `" M"` is unstaged, `"M "` is
/// staged — collapsing them told the UI that unstaged edits were staged.
pub(crate) fn parse_porcelain_z(raw: &str) -> Vec<(String, String)> {
    let mut files = Vec::new();
    let mut entries = raw.split('\0');
    while let Some(line) = entries.next() {
        if line.len() < 4 {
            continue;
        }
        let status = line[..2].to_string();
        let path = line[3..].to_string();
        if status.contains('R') || status.contains('C') {
            entries.next();
        }
        files.push((path, status));
    }
    files
}

#[tauri::command]
pub async fn git_snapshot(state: State<'_, AppState>, grant_id: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || git_snapshot_for(&cwd)).await
}

#[tauri::command]
pub async fn git_graph(state: State<'_, AppState>, grant_id: String) -> Result<GitGraph, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || git_graph_at(&cwd)).await
}

/// The repository's own graph layout keeps merges and branch crossings correct
/// without trusting a renderer-supplied revision or executing a shell command.
pub(crate) fn git_graph_at(cwd: &Path) -> Result<GitGraph, String> {
    match run_git_read(cwd, &["rev-parse", "--is-inside-work-tree"]) {
        Ok(inside) if inside.trim() == "true" => {}
        Ok(_) => return Err("Git Graph needs a Git working tree.".into()),
        Err(err) if err.contains("not a git repository") => return Err("Git Graph needs a Git working tree.".into()),
        Err(err) => return Err(err),
    }
    if run_git_read(cwd, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_err() {
        // An unborn branch has no history. Check status as well so a corrupt
        // repository does not get misreported as an honest empty graph.
        run_git_read(cwd, &["status", "--porcelain", "--untracked-files=no", "--", "."])?;
        return Ok(GitGraph { graph: String::new(), truncated: false });
    }
    let history = run_git_read(cwd, &["rev-list", "--all", &format!("--max-count={}", GIT_GRAPH_COMMITS + 1), "--", "."])?;
    let truncated = history.lines().count() > GIT_GRAPH_COMMITS;
    let (graph, cut) = run_git_capped(
        cwd,
        &["log", "--graph", "--no-color", "--no-show-signature", "--decorate=short", "--date-order", &format!("--max-count={GIT_GRAPH_COMMITS}"), "--format=%h %s%d", "--all", "--", "."],
        GIT_GRAPH_BYTES,
    )?;
    Ok(GitGraph { graph, truncated: truncated || cut })
}

#[tauri::command]
pub async fn git_review<R: Runtime>(app: AppHandle<R>, grant_id: String, request: GitReviewRequest) -> Result<GitReview, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        if request.scope != ReviewScope::LastTurn {
            let root = grant_root(&state, &grant_id)?;
            let review = git_review_for(&root, &request)?;
            if grant_root(&state, &grant_id)? != root {
                return Err("Workspace access changed while loading the review.".into());
            }
            return Ok(review);
        }
        if request.base.is_some() {
            return Err("Last turn review does not take a base revision.".into());
        }
        let session = request.session_id.as_deref().ok_or("Choose a thread to review its last turn.")?;
        let id = request.snapshot_id.as_deref().ok_or("This turn has no saved file state.")?;
        let root = snapshot_owner(&state, &grant_id, session)?;
        let _write = git_write_lock();
        let mut snapshots = state.snapshots.lock().map_err(|_| "Snapshot storage is unavailable.")?;
        snapshots.open(app.path().app_data_dir().map_err(|_| "Snapshot storage is unavailable.")?.join("turn-snapshots"))?;
        snapshot_owner(&state, &grant_id, session)?;
        let review = snapshots.review(&grant_id, &root, session, id)?;
        snapshot_owner(&state, &grant_id, session)?;
        Ok(review)
    })
    .await
}

/// Name/status and numstat use --no-renames, so each entry has one cwd-relative
/// path. A rename across the grant boundary becomes only its authorized side.
pub(crate) fn review_files(names: &str, numstat: &str, truncated: &mut bool) -> Vec<GitFile> {
    let counts = parse_numstat_z(numstat);
    let binary: HashSet<_> = numstat
        .split('\0')
        .filter_map(|line| {
            let mut parts = line.splitn(3, '\t');
            let (added, removed, path) = (parts.next()?, parts.next()?, parts.next()?);
            (added == "-" || removed == "-").then_some(path)
        })
        .collect();
    let complete = names.rfind('\0').map(|at| &names[..=at]).unwrap_or("");
    let mut entries = complete.split('\0');
    let mut files = Vec::new();
    while let (Some(status), Some(path)) = (entries.next(), entries.next()) {
        if status.is_empty() || path.is_empty() {
            continue;
        }
        if files.len() >= 2000 {
            *truncated = true;
            break;
        }
        let (added, removed) = counts.get(path).copied().unwrap_or((0, 0));
        files.push(GitFile { path: path.to_string(), status: status.to_string(), added, removed, preview_skipped: binary.contains(path).then(|| "binary".into()) });
    }
    files
}

pub(crate) fn git_review_for(cwd: &Path, request: &GitReviewRequest) -> Result<GitReview, String> {
    if request.session_id.is_some() || request.snapshot_id.is_some() {
        return Err("This review scope does not take a thread or snapshot reference.".into());
    }
    if request.scope != ReviewScope::Branch && request.base.is_some() {
        return Err("Only Branch review takes a base revision.".into());
    }
    if request.scope == ReviewScope::All {
        let snapshot = git_snapshot_for(cwd)?;
        return Ok(GitReview { files: snapshot.files, diff: snapshot.diff, truncated: snapshot.truncated, base_commit: None, head_commit: None });
    }
    if run_git_read(cwd, &["rev-parse", "--is-inside-work-tree"])?.trim() != "true" {
        return Err("This scope needs a Git working tree.".into());
    }
    let mut revisions = Vec::new();
    let mut base_commit = None;
    let mut head_commit = None;
    match request.scope {
        ReviewScope::Staged => revisions.push("--cached".to_string()),
        ReviewScope::Unstaged => {}
        ReviewScope::Branch => {
            let base = request.base.as_deref().unwrap_or("").trim();
            if base.is_empty() || base.len() > 256 || base.starts_with('-') || base.contains(['\0', '\r', '\n']) {
                return Err("Choose a valid base branch or commit (at most 256 characters).".into());
            }
            // Resolve once, then compare fixed commits: a moving ref cannot
            // make the metadata and patch refer to different branch states.
            let base_ref = format!("{base}^{{commit}}");
            let base_oid = run_git_read(cwd, &["rev-parse", "--verify", "--end-of-options", &base_ref])
                .map_err(|_| "The base branch or commit was not found. Check its name and compare again.")?
                .trim()
                .to_string();
            let head = run_git_read(cwd, &["rev-parse", "--verify", "HEAD^{commit}"]).map_err(|_| "Branch review needs a committed HEAD.")?.trim().to_string();
            let common = run_git_read(cwd, &["merge-base", &base_oid, &head]).map_err(|_| "The base and HEAD have no common ancestor.")?.trim().to_string();
            revisions.extend([common.clone(), head.clone()]);
            base_commit = Some(common);
            head_commit = Some(head);
        }
        _ => return Err("This scope requires a saved turn snapshot.".into()),
    }
    let read_args = |mode: &'static str| {
        let mut args = vec!["diff", mode, "-z", "--relative", "--no-renames", "--no-ext-diff", "--no-textconv"];
        args.extend(revisions.iter().map(String::as_str));
        args.extend(["--", "."]);
        args
    };
    let (names, names_cut) = run_git_capped(cwd, &read_args("--name-status"), DIFF_LIMIT)?;
    let (numstat, counts_cut) = run_git_capped(cwd, &read_args("--numstat"), DIFF_LIMIT)?;
    let mut args = vec!["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--submodule=short", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative"];
    args.extend(revisions.iter().map(String::as_str));
    args.extend(["--", "."]);
    let (mut diff, diff_cut) = run_git_capped(cwd, &args, DIFF_LIMIT)?;
    let mut truncated = names_cut || counts_cut || diff_cut;
    let mut files = review_files(&names, &numstat, &mut truncated);
    if request.scope == ReviewScope::Unstaged {
        let (new_paths, new_cut) = run_git_capped(cwd, &["ls-files", "--others", "--exclude-standard", "-z", "--", "."], DIFF_LIMIT)?;
        truncated |= new_cut;
        let complete = new_paths.rfind('\0').map(|at| &new_paths[..=at]).unwrap_or("");
        for path in complete.split('\0').filter(|path| !path.is_empty()) {
            if files.len() >= 2000 {
                truncated = true;
                break;
            }
            files.push(GitFile { path: path.into(), status: "??".into(), added: 0, removed: 0, preview_skipped: None });
        }
        append_untracked_previews(cwd, &mut files, &mut diff, &mut truncated);
    }
    if truncated {
        diff.push_str("\n…truncated");
    }
    Ok(GitReview { files, diff, truncated, base_commit, head_commit })
}

/// Cut `text` to at most `limit` bytes on a character boundary (a plain
/// `String::truncate` panics when the cut lands inside a multi-byte character,
/// which a large diff of non-ASCII source will do). True when it was cut.
pub(crate) fn cap_text(text: &mut String, limit: usize) -> bool {
    if text.len() <= limit {
        return false;
    }
    let mut cut = limit;
    while !text.is_char_boundary(cut) {
        cut -= 1;
    }
    text.truncate(cut);
    true
}

/// Per-new-file preview cap: enough for a real source file, bounded so a
/// generated artifact cannot crowd out the rest of the diff.
pub(crate) const UNTRACKED_PREVIEW_BYTES: usize = 256 * 1024;

/// At most this many new files get an inline preview per snapshot.
pub(crate) const UNTRACKED_PREVIEW_COUNT: usize = 200;

/// `prefix`-relative path for a diff header, quoted the way `core.quotePath`
/// does it: bare while every byte is printable ASCII, otherwise wrapped in
/// double quotes with C escapes (`\t`, `\"`, `\\`) and octal for the rest.
pub(crate) fn diff_path(prefix: &str, path: &str) -> String {
    let bytes = path.as_bytes();
    if !bytes.iter().any(|byte| *byte < 0x20 || *byte == b'"' || *byte == b'\\' || *byte >= 0x80) {
        return format!("{prefix}{path}");
    }
    let mut escaped = String::with_capacity(path.len() + 8);
    for byte in bytes {
        let text = match *byte {
            0x07 => "\\a".to_string(),
            0x08 => "\\b".to_string(),
            b'\t' => "\\t".to_string(),
            b'\n' => "\\n".to_string(),
            0x0b => "\\v".to_string(),
            0x0c => "\\f".to_string(),
            b'\r' => "\\r".to_string(),
            b'"' => "\\\"".to_string(),
            b'\\' => "\\\\".to_string(),
            byte if !(0x20..0x80).contains(&byte) => format!("\\{byte:03o}"),
            byte => (byte as char).to_string(),
        };
        escaped.push_str(&text);
    }
    format!("\"{prefix}{escaped}\"")
}

/// What one `??` entry contributes to the snapshot diff.
pub(crate) enum UntrackedPreview {
    /// A synthetic `new file` patch plus the number of lines added.
    Patch { text: String, added: u32 },
    /// The honest reason there is no preview, for the dock to report.
    Skipped(&'static str),
}

/// Preview one untracked file. The read stays inside the granted cwd (lexical
/// `..`/absolute rejection, then canonical containment so a symlink inside the
/// folder cannot redirect the read outside it), is bounded at
/// `UNTRACKED_PREVIEW_BYTES + 1`, and only produces a patch for UTF-8 text
/// without NULs. `budget` is the room left under `DIFF_LIMIT`.
pub(crate) fn untracked_preview(canonical_cwd: &Path, relative: &str, budget: usize) -> UntrackedPreview {
    use std::io::Read;
    let candidate = Path::new(relative);
    if relative.is_empty() || relative.len() > 4096 || candidate.is_absolute() || candidate.components().any(|part| !matches!(part, std::path::Component::Normal(_))) {
        return UntrackedPreview::Skipped("unsupported");
    }
    let joined = canonical_cwd.join(candidate);
    let Ok(meta) = joined.symlink_metadata() else {
        return UntrackedPreview::Skipped("unavailable");
    };
    if !meta.is_file() {
        return UntrackedPreview::Skipped("unsupported");
    }
    // Refuse oversized reads from the stat up front; `take` still caps the
    // read itself in case the file keeps growing underneath us.
    if meta.len() > UNTRACKED_PREVIEW_BYTES as u64 {
        return UntrackedPreview::Skipped("tooLarge");
    }
    let Ok(canonical) = joined.canonicalize() else {
        return UntrackedPreview::Skipped("unavailable");
    };
    if !canonical.starts_with(canonical_cwd) {
        return UntrackedPreview::Skipped("unsupported");
    }
    let Ok(file) = std::fs::File::open(&canonical) else {
        return UntrackedPreview::Skipped("unavailable");
    };
    let mut bytes = Vec::new();
    if file.take(UNTRACKED_PREVIEW_BYTES as u64 + 1).read_to_end(&mut bytes).is_err() {
        return UntrackedPreview::Skipped("unavailable");
    }
    if bytes.len() > UNTRACKED_PREVIEW_BYTES {
        return UntrackedPreview::Skipped("tooLarge");
    }
    if bytes.contains(&0) {
        return UntrackedPreview::Skipped("binary");
    }
    let Ok(text) = String::from_utf8(bytes) else {
        return UntrackedPreview::Skipped("binary");
    };
    // Executable new files keep their real mode in the synthetic patch header.
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 != 0 {
            "100755"
        } else {
            "100644"
        }
    };
    let quoted = diff_path("b/", relative);
    let mut patch = format!("diff --git {} {}\nnew file mode {mode}\n--- /dev/null\n+++ {quoted}\n", diff_path("a/", relative), quoted);
    if !text.is_empty() {
        let body: Vec<&str> = text.split('\n').collect();
        // A trailing newline ends the last line instead of starting an empty one.
        let (lines, terminated) = if text.ends_with('\n') { (&body[..body.len() - 1], true) } else { (&body[..], false) };
        patch.push_str(&format!("@@ -0,0 +1,{} @@\n", lines.len()));
        for line in lines {
            patch.push('+');
            patch.push_str(line);
            patch.push('\n');
        }
        if !terminated {
            patch.push_str("\\ No newline at end of file\n");
        }
        if patch.len() > budget {
            return UntrackedPreview::Skipped("limit");
        }
        return UntrackedPreview::Patch { text: patch, added: lines.len() as u32 };
    }
    if patch.len() > budget {
        return UntrackedPreview::Skipped("limit");
    }
    UntrackedPreview::Patch { text: patch, added: 0 }
}

pub(crate) fn git_snapshot_for(cwd: &Path) -> Result<GitSnapshot, String> {
    if !cwd.exists() {
        return Err("Workspace folder no longer exists".into());
    }
    // Work-tree status first: a granted folder outside any repository gets an
    // honest empty snapshot. Real failures — git missing, permissions, a
    // corrupt repo — stay errors; only the "not a git repository" failure and
    // a bare/inside-work-tree=false answer mean non-repo.
    // The repository's settings are read once for the whole snapshot. Every
    // read below runs under that one answer instead of asking again first,
    // which halves the processes a refresh starts (16 to 9). The settings are
    // still read at call time, immediately before the commands they guard.
    let not_a_repo = |err: &str| err.contains("not a git repository");
    let config = match RepoGitConfig::guard(cwd, GitUse::Local) {
        Ok(config) => config,
        Err(err) if not_a_repo(&err) => return Ok(GitSnapshot::plain()),
        Err(err) => return Err(err),
    };
    let read = |args: &[&str]| run_git_output(config.read_command(cwd), args);
    let capped = |args: &[&str]| run_git_command_capped(config.read_command(cwd), args, DIFF_LIMIT);
    match read(&["rev-parse", "--is-inside-work-tree"]) {
        Ok(inside) if inside.trim() == "true" => {}
        Ok(_) => return Ok(GitSnapshot::plain()),
        Err(err) if not_a_repo(&err) => return Ok(GitSnapshot::plain()),
        Err(err) => return Err(err),
    }
    // The grant may sit inside a larger repository. `status -- .` scopes the
    // work to the granted subtree, and stripping the cwd prefix keeps every
    // reported path cwd-relative so siblings of the grant are never revealed.
    let prefix = read(&["rev-parse", "--show-prefix"])?.trim_end().to_string();
    // These five reads are independent, so they run side by side: the snapshot
    // costs as much as the slowest one instead of the sum of all of them. The
    // `HEAD` forms are speculative; an unborn branch discards them below.
    // `--relative` keeps diff paths cwd-relative, matching the status scoping.
    let (porcelain, branch, has_head, numstat, diff) = std::thread::scope(|scope| {
        let status = scope.spawn(|| read(&["status", "--porcelain", "-z", "--untracked-files=all", "--", "."]));
        let branch = scope.spawn(|| read(&["symbolic-ref", "--short", "HEAD"]).or_else(|_| read(&["rev-parse", "--short", "HEAD"])));
        let head = scope.spawn(|| read(&["rev-parse", "--verify", "HEAD"]).is_ok());
        let numstat = scope.spawn(|| read(&["diff", "--numstat", "-z", "--relative", "HEAD", "--", "."]));
        // Static decoration/context flags: the dock's hunk indices and colors
        // must not move when the user's gitconfig changes.
        let diff = scope.spawn(|| capped(&["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "HEAD", "--", "."]));
        (status.join(), branch.join(), head.join(), numstat.join(), diff.join())
    });
    let panicked = || "git failed: a background read did not finish".to_string();
    let porcelain = porcelain.map_err(|_| panicked())??;
    let branch = branch.map_err(|_| panicked())??.trim().to_string();
    let has_head = has_head.map_err(|_| panicked())?;
    let numstat = numstat.map_err(|_| panicked())?;
    let diff = diff.map_err(|_| panicked())?;
    let (numstat, mut diff, mut truncated) = if has_head {
        let (diff, cut) = diff?;
        (numstat?, diff, cut)
    } else {
        let (staged, staged_cut) = capped(&["diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "--", "."])?;
        let (worktree, worktree_cut) = capped(&["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "--", "."])?;
        (read(&["diff", "--numstat", "-z", "--cached", "--relative", "--", "."])?, format!("{staged}{worktree}"), staged_cut || worktree_cut)
    };
    truncated |= cap_text(&mut diff, DIFF_LIMIT);
    let counts = parse_numstat_z(&numstat);
    let mut files = Vec::new();
    for (file_path, status) in parse_porcelain_z(&porcelain) {
        // Porcelain paths are repo-root-relative; the granted cwd may be a
        // subdirectory, so keep only entries under it and re-root them.
        let Some(relative) = file_path.strip_prefix(prefix.as_str()).filter(|path| !path.is_empty()) else {
            continue;
        };
        let (added, removed) = counts.get(relative).copied().unwrap_or((0, 0));
        files.push(GitFile { path: relative.to_string(), status, added, removed, preview_skipped: None });
    }
    // New files get a synthetic `new file` patch appended to the tracked diff,
    // each bounded and honestly flagged when a preview is not safe to show.
    // The cap counts ATTEMPTS, not successes — thousands of binary files must
    // not turn into unbounded stat/open work either.
    append_untracked_previews(cwd, &mut files, &mut diff, &mut truncated);
    if truncated {
        diff.push_str("\n…truncated");
    }
    let conflicted: Vec<String> = files.iter().filter(|file| file.status.contains('U') || file.status == "AA" || file.status == "DD").map(|file| file.path.clone()).collect();
    let operation = git_operation_in(cwd, read(&["rev-parse", "--git-dir"]).ok());
    Ok(GitSnapshot { repository: true, dirty: !files.is_empty(), files, diff, truncated, conflicted, operation, branch: if branch.is_empty() { "HEAD".into() } else { branch } })
}

/// Name the in-progress sequencer/merge operation, if any, by asking git for
/// the state directory rather than guessing paths. Read-only; an unreadable
/// state dir simply reports no operation.
pub(crate) fn git_operation(cwd: &Path) -> Option<String> {
    git_operation_in(cwd, run_git_read(cwd, &["rev-parse", "--git-dir"]).ok())
}

/// The same answer from a `rev-parse --git-dir` the caller already ran.
fn git_operation_in(cwd: &Path, git_dir: Option<String>) -> Option<String> {
    let dir = cwd.join(git_dir?.trim());
    for (name, marker) in [("merge", "MERGE_HEAD"), ("rebase", "rebase-merge"), ("rebase", "rebase-apply"), ("cherry-pick", "CHERRY_PICK_HEAD"), ("revert", "REVERT_HEAD"), ("bisect", "BISECT_LOG")] {
        if dir.join(marker).exists() {
            return Some(name.to_string());
        }
    }
    None
}

pub(crate) fn append_untracked_previews(cwd: &Path, files: &mut [GitFile], diff: &mut String, truncated: &mut bool) {
    let canonical_cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let mut attempts = 0usize;
    for file in files.iter_mut().filter(|file| file.status == "??") {
        if attempts >= UNTRACKED_PREVIEW_COUNT {
            file.preview_skipped = Some("limit".into());
            *truncated = true;
            continue;
        }
        attempts += 1;
        match untracked_preview(&canonical_cwd, &file.path, DIFF_LIMIT.saturating_sub(diff.len())) {
            UntrackedPreview::Patch { text, added } => {
                file.added = added;
                diff.push_str(&text);
            }
            UntrackedPreview::Skipped(reason) => {
                file.preview_skipped = Some(reason.into());
                if reason == "limit" {
                    *truncated = true;
                }
            }
        }
    }
}

/// Initialize git inside a granted folder. Runs only `git init` — existing
/// files are left exactly as they are and nothing is committed — then returns
/// a fresh snapshot so the dock switches straight to review.
#[tauri::command]
pub async fn git_init(state: State<'_, AppState>, grant_id: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        git_init_at(&cwd, &grant_id)
    })
    .await
}

#[cfg(test)]
pub(crate) fn git_init_inner(state: &AppState, grant_id: &str) -> Result<GitSnapshot, String> {
    let cwd = grant_root(state, grant_id)?;
    git_init_at(&cwd, grant_id)
}

pub(crate) fn git_init_at(cwd: &Path, grant_id: &str) -> Result<GitSnapshot, String> {
    run_git(cwd, &["init", "-q"])?;
    native_log("info", "git.init", &format!("git init in grant {}", grant_tag(grant_id)));
    git_snapshot_for(cwd)
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeGrant {
    pub(crate) grant_id: String,
    pub(crate) path: String,
    pub(crate) branch: String,
    pub(crate) base: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) warning: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeRemoval {
    pub(crate) branch: Option<String>,
    pub(crate) branch_kept: bool,
}

/// Where app-made worktrees live. Created on demand and canonicalized, so the
/// containment checks below compare like with like.
pub(crate) fn worktree_store<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|_| "Worktree storage is unavailable.")?.join("worktrees");
    std::fs::create_dir_all(&dir).map_err(|err| format!("Worktree storage is unavailable: {err}"))?;
    dir.canonicalize().map_err(|err| format!("Worktree storage is unavailable: {err}"))
}

/// Worktrees made by builds named Muse Code stay in that app's data folder
/// (see `legacy.rs`). This is their store while any remain.
pub(crate) fn legacy_worktree_store<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let data = app.path().app_data_dir().ok()?;
    legacy::sibling(&data).join("worktrees").canonicalize().ok()
}

/// The store a grant's worktree belongs to: the legacy one when its root lies
/// there, otherwise the current store.
pub(crate) fn worktree_store_for<R: Runtime>(app: &AppHandle<R>, state: &AppState, grant_id: &str) -> Result<PathBuf, String> {
    let store = worktree_store(app)?;
    let Some(legacy) = legacy_worktree_store(app) else {
        return Ok(store);
    };
    let root = state.grants.lock().map_err(|err| err.to_string())?.get(grant_id).cloned();
    Ok(if root.is_some_and(|root| root.starts_with(&legacy)) { legacy } else { store })
}

/// Create a worktree of a granted repository and mint a grant for its root.
/// This is the one place a grant is derived instead of picked: the new root is
/// a directory this command just created inside the app's own store, for a
/// repository the caller already holds, so it widens nothing.
#[tauri::command]
pub async fn git_worktree_create(app: AppHandle, grant_id: String, base: Option<String>) -> Result<WorktreeGrant, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        // A legacy worktree is refused like any other: the inner check sees its store.
        let store = worktree_store_for(&app, &state, &grant_id)?;
        git_worktree_create_inner(&state, &store, &grant_id, base.as_deref())
    })
    .await
}

pub(crate) fn git_worktree_create_inner(state: &AppState, store: &Path, grant_id: &str, base: Option<&str>) -> Result<WorktreeGrant, String> {
    let root = grant_root(state, grant_id)?;
    if root.starts_with(store) {
        return Err("Start a worktree thread from the workspace, not from another worktree.".into());
    }
    let _write = git_write_lock();
    record_workspace_mutation(&root);
    record_workspace_mutation(store);
    let created = worktrees::create(&root, store, base)?;
    // The grant may have been revoked while git ran. Its worktrees go with it.
    if grant_root(state, grant_id).ok().as_ref() != Some(&root) || !created.path.starts_with(store) {
        let _ = worktrees::remove(Some(&root), &created.path, true);
        return Err("Workspace access changed while creating the worktree.".into());
    }
    let grant = match mint_grant(state, created.path.clone()) {
        Ok(grant) => grant,
        Err(err) => {
            let _ = worktrees::remove(Some(&root), &created.path, true);
            return Err(err);
        }
    };
    native_log("info", "worktree.create", &format!("git worktree created for grant {} as {}", grant_tag(grant_id), grant_tag(&grant.grant_id)));
    Ok(WorktreeGrant { grant_id: grant.grant_id, path: grant.path, branch: created.branch, base: created.base, warning: grant.warning })
}

/// True when `target_grant_id` is a derived worktree of the same repository as
/// `source_grant_id` (which may itself be the repository or a sibling worktree).
pub(crate) fn is_same_repo_worktree(state: &AppState, store: &Path, source_grant_id: &str, target_grant_id: &str) -> bool {
    let Ok(source_root) = grant_root(state, source_grant_id) else {
        return false;
    };
    let Ok(target_root) = grant_root(state, target_grant_id) else {
        return false;
    };
    let origin = if source_root.starts_with(store) {
        let Some(repo) = worktree_origin(state, store, &source_root) else {
            return false;
        };
        repo
    } else {
        source_root
    };
    let home = worktrees::repo_store(store, &origin);
    target_root.parent() == Some(home.as_path())
}

/// Create a linked worktree checked out at one saved tool step's file state
/// and mint a derived grant for it. The source workspace, index, and HEAD are
/// never modified.
#[tauri::command]
pub async fn git_worktree_branch_step(app: AppHandle, grant_id: String, session_id: String, snapshot_id: String, item_id: String) -> Result<WorktreeGrant, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let store = worktree_store_for(&app, &state, &grant_id)?;
        let snapshots_dir = app.path().app_data_dir().map_err(|_| "Snapshot storage is unavailable.")?.join("turn-snapshots");
        git_worktree_branch_step_inner(&state, &store, &snapshots_dir, &grant_id, &session_id, &snapshot_id, &item_id)
    })
    .await
}

pub(crate) fn git_worktree_branch_step_inner(
    state: &AppState,
    store: &Path,
    snapshots_dir: &Path,
    grant_id: &str,
    session_id: &str,
    snapshot_id: &str,
    item_id: &str,
) -> Result<WorktreeGrant, String> {
    let source_root = snapshot_owner(state, grant_id, session_id)?;
    let repo_root = if source_root.starts_with(store) {
        worktree_origin(state, store, &source_root).ok_or("The workspace this worktree came from is not open. Re-open it, then try again.")?
    } else {
        source_root.clone()
    };
    let _write = git_write_lock();
    snapshot_owner(state, grant_id, session_id)?;
    if run_git_read(&source_root, &["rev-parse", "--is-inside-work-tree"]).map(|out| out.trim() == "true") != Ok(true) {
        return Err("Branching from a step needs a Git repository. Initialize one in Changes first.".into());
    }
    if !run_git_read(&source_root, &["rev-parse", "--show-prefix"])?.trim().is_empty() {
        return Err("Branching from a step needs the workspace folder to be the repository root.".into());
    }
    let patch = {
        let mut snapshots = state.snapshots.lock().map_err(|_| "Snapshot storage is unavailable.")?;
        snapshots.open(snapshots_dir.to_path_buf())?;
        snapshots.step_patch(grant_id, &source_root, session_id, snapshot_id, item_id)?
    };
    let source_head = run_git_read(&source_root, &["rev-parse", "--verify", "HEAD^{commit}"]).map_err(|_| "Commit at least once before branching from a step.")?.trim().to_string();
    let source_dirty = worktrees::dirty_patch(&source_root)?;
    record_workspace_mutation(&repo_root);
    record_workspace_mutation(store);
    let created = worktrees::create(&repo_root, store, Some(&source_head))?;
    if grant_root(state, grant_id).ok().as_ref() != Some(&source_root) || !created.path.starts_with(store) {
        let _ = worktrees::remove_with_options(Some(&repo_root), &created.path, true, true);
        return Err("Workspace access changed while creating the worktree.".into());
    }
    if let Some(dirty) = source_dirty {
        if let Err(err) = run_git_stdin_bytes(&created.path, &["apply", "--binary", "--whitespace=nowarn", "-"], &dirty) {
            let _ = worktrees::remove_with_options(Some(&repo_root), &created.path, true, true);
            return Err(format!("Could not copy the workspace state into the new worktree: {err}"));
        }
    }
    if !patch.is_empty() {
        if run_git_stdin_bytes(&created.path, &["apply", "--check", "--binary", "--whitespace=nowarn", "-"], &patch).is_err() {
            let _ = worktrees::remove_with_options(Some(&repo_root), &created.path, true, true);
            return Err("Files changed since this turn finished, so this step cannot be branched cleanly. The workspace was not changed.".into());
        }
        if let Err(err) = run_git_stdin_bytes(&created.path, &["apply", "--binary", "--whitespace=nowarn", "-"], &patch) {
            let _ = worktrees::remove_with_options(Some(&repo_root), &created.path, true, true);
            return Err(format!("Could not apply the step checkpoint to the new worktree: {err}"));
        }
    }
    let grant = match mint_grant(state, created.path.clone()) {
        Ok(grant) => grant,
        Err(err) => {
            let _ = worktrees::remove_with_options(Some(&repo_root), &created.path, true, true);
            return Err(err);
        }
    };
    native_log("info", "worktree.branch_step", &format!("git worktree branched from step for grant {} as {}", grant_tag(grant_id), grant_tag(&grant.grant_id)));
    Ok(WorktreeGrant { grant_id: grant.grant_id, path: grant.path, branch: created.branch, base: created.base, warning: grant.warning })
}

/// Grants whose roots are worktrees of the repository at `root`.
pub(crate) fn derived_grants(grants: &HashMap<String, PathBuf>, store: &Path, root: &Path) -> Vec<(String, PathBuf)> {
    let home = worktrees::repo_store(store, root);
    grants.iter().filter(|(_, dir)| dir.parent() == Some(home.as_path())).map(|(id, dir)| (id.clone(), dir.clone())).collect()
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeHandoff {
    /// Files the applied patch touched. Zero means there was nothing to apply.
    pub(crate) files: usize,
    pub(crate) snapshot: GitSnapshot,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeCherryPick {
    pub(crate) path: String,
    pub(crate) hunk: Option<u32>,
    pub(crate) already_applied: bool,
    pub(crate) snapshot: GitSnapshot,
}

/// Apply a worktree's changes to the workspace folder it came from, as
/// uncommitted edits. All or nothing: if any part does not apply to what is in
/// the workspace now, nothing there changes. The worktree is left as it is.
#[tauri::command]
pub async fn git_worktree_handoff(app: AppHandle, grant_id: String) -> Result<WorktreeHandoff, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let store = worktree_store_for(&app, &state, &grant_id)?;
        git_worktree_handoff_inner(&state, &store, &grant_id)
    })
    .await
}

/// The granted workspace an app-made worktree was created from, when that
/// workspace is still granted. `None` for any other folder, including one a
/// user picked that merely lives under the store.
pub(crate) fn worktree_origin(state: &AppState, store: &Path, dir: &Path) -> Option<PathBuf> {
    let home = dir.parent().filter(|home| home.parent() == Some(store))?;
    let grants = state.grants.lock().ok()?;
    grants.values().find(|root| !root.starts_with(store) && worktrees::repo_store(store, root) == home).cloned()
}

pub(crate) fn git_worktree_handoff_inner(state: &AppState, store: &Path, grant_id: &str) -> Result<WorktreeHandoff, String> {
    let dir = grant_root(state, grant_id)?;
    dir.parent().filter(|home| home.parent() == Some(store)).ok_or("That folder is not a worktree made by Glitter.")?;
    // The destination is the granted workspace this worktree was made from; a
    // revoked workspace cannot be written to through its worktree.
    let repo = worktree_origin(state, store, &dir).filter(|repo| repo.exists()).ok_or("The workspace this worktree came from is not open. Re-open it, then try again.")?;
    let _write = git_write_lock();
    record_workspace_mutation(&repo);
    let Some(patch) = worktrees::changes(&repo, &dir)? else {
        return Ok(WorktreeHandoff { files: 0, snapshot: git_snapshot_for(&repo)? });
    };
    // The patch stays bytes end to end: a file in another encoding must arrive unchanged.
    let files = patch.split(|byte| *byte == b'\n').filter(|line| line.starts_with(b"diff --git ")).count();
    // `--check` first, so a patch that cannot land leaves no partial edits behind.
    run_git_stdin_bytes(&repo, &["apply", "--check", "--whitespace=nowarn", "-"], &patch).map_err(|_| {
        "These changes do not apply cleanly to the workspace folder as it is now. Nothing was changed. Commit or set aside the conflicting edits there, or merge the worktree's branch with git."
            .to_string()
    })?;
    run_git_stdin_bytes(&repo, &["apply", "--whitespace=nowarn", "-"], &patch)?;
    native_log("info", "worktree.handoff", &format!("git worktree handoff: {files} file(s) from grant {}", grant_tag(grant_id)));
    Ok(WorktreeHandoff { files, snapshot: git_snapshot_for(&repo)? })
}

/// Cherry-pick one file or a single hunk from an app-made worktree into its
/// owning workspace folder as uncommitted edits. Uses `run_git_stdin_bytes`
/// (hardened hooks/filters) and runs `--check` before modifying the workspace.
#[tauri::command]
pub async fn git_worktree_cherry_pick(app: AppHandle, grant_id: String, path: String, hunk: Option<u32>, scope: Option<String>, base: Option<String>) -> Result<WorktreeCherryPick, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let store = worktree_store_for(&app, &state, &grant_id)?;
        git_worktree_cherry_pick_inner(&state, &store, &grant_id, &path, hunk, scope.as_deref(), base.as_deref())
    })
    .await
}

pub(crate) fn confine_relative_destination(repo: &Path, rel: &str) -> Result<(), String> {
    let canon_repo = repo.canonicalize().map_err(|_| "The workspace folder is no longer available.".to_string())?;
    let mut cursor = repo.to_path_buf();
    for component in Path::new(rel).components() {
        cursor.push(component);
        if cursor.symlink_metadata().is_ok() {
            let canon = cursor.canonicalize().map_err(|_| "Cherry-picking through a broken symlink is not allowed.".to_string())?;
            if !canon.starts_with(&canon_repo) {
                return Err("Cherry-picking outside the workspace is not allowed.".into());
            }
        }
    }
    Ok(())
}

pub(crate) fn worktree_branch_merge_base(dir: &Path, base: Option<&str>) -> Result<(String, String), String> {
    let trimmed = base.unwrap_or("").trim();
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed.starts_with('-') || trimmed.contains(['\0', '\r', '\n']) {
        return Err("Choose a valid base branch or commit (at most 256 characters).".into());
    }
    let base_ref = format!("{trimmed}^{{commit}}");
    let base_oid =
        run_git_read(dir, &["rev-parse", "--verify", "--end-of-options", &base_ref]).map_err(|_| "The base branch or commit was not found. Check its name and compare again.")?.trim().to_string();
    let head = run_git_read(dir, &["rev-parse", "--verify", "HEAD^{commit}"]).map_err(|_| "Branch review needs a committed HEAD.")?.trim().to_string();
    let common = run_git_read(dir, &["merge-base", &base_oid, &head]).map_err(|_| "The base and HEAD have no common ancestor.")?.trim().to_string();
    Ok((common, head))
}

pub(crate) fn git_worktree_cherry_pick_inner(
    state: &AppState,
    store: &Path,
    grant_id: &str,
    path: &str,
    hunk: Option<u32>,
    scope: Option<&str>,
    base: Option<&str>,
) -> Result<WorktreeCherryPick, String> {
    let dir = grant_root(state, grant_id)?;
    dir.parent().filter(|home| home.parent() == Some(store)).ok_or("That folder is not a worktree made by Glitter.")?;
    let repo = worktree_origin(state, store, &dir).filter(|repo| repo.exists()).ok_or("The workspace this worktree came from is not open. Re-open it, then try again.")?;
    let rel = discard_path(&dir, path)?;
    confine_relative_destination(&repo, &rel)?;
    let scope_mode = match scope {
        None | Some("all") => "all",
        Some("staged") => "staged",
        Some("unstaged") => "unstaged",
        Some("branch") => "branch",
        Some(_) => return Err("Switch to All changes, Staged, Unstaged, or Branch to cherry-pick changes.".into()),
    };
    let scoped = format!(":(literal){rel}");

    let _write = git_write_lock();
    record_workspace_mutation(&repo);

    // Fail closed when the destination file in the workspace has unresolved merge conflicts.
    if !run_git_read(&repo, &["diff", "--name-only", "--diff-filter=U", "--", scoped.as_str()])?.trim().is_empty() {
        return Err(format!("{rel} has unresolved merge conflicts in the workspace. Resolve them before cherry-picking."));
    }

    let patch: Vec<u8> = match hunk {
        None => {
            let raw = match scope_mode {
                "all" => worktrees::changes_for_path(&repo, &dir, &rel)?,
                "staged" => Some(run_git_read_bytes(
                    &dir,
                    &[
                        "diff",
                        "--binary",
                        "--cached",
                        "--no-color",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--full-index",
                        "--no-renames",
                        "-U3",
                        "--src-prefix=a/",
                        "--dst-prefix=b/",
                        "--relative",
                        "--",
                        scoped.as_str(),
                    ],
                )?),
                "unstaged" => {
                    let wt = run_git_read_bytes(
                        &dir,
                        &[
                            "diff",
                            "--binary",
                            "--no-color",
                            "--no-ext-diff",
                            "--no-textconv",
                            "--full-index",
                            "--no-renames",
                            "-U3",
                            "--src-prefix=a/",
                            "--dst-prefix=b/",
                            "--relative",
                            "--",
                            scoped.as_str(),
                        ],
                    )?;
                    if wt.iter().all(u8::is_ascii_whitespace) {
                        worktrees::untracked_file_patch(&dir, &rel)?
                    } else {
                        Some(wt)
                    }
                }
                "branch" => {
                    let (common, head) = worktree_branch_merge_base(&dir, base)?;
                    Some(run_git_read_bytes(
                        &dir,
                        &[
                            "diff",
                            "--binary",
                            "--no-color",
                            "--no-ext-diff",
                            "--no-textconv",
                            "--full-index",
                            "--no-renames",
                            "-U3",
                            "--src-prefix=a/",
                            "--dst-prefix=b/",
                            "--relative",
                            &common,
                            &head,
                            "--",
                            scoped.as_str(),
                        ],
                    )?)
                }
                _ => None,
            };
            let Some(bytes) = raw.filter(|bytes| !bytes.iter().all(u8::is_ascii_whitespace)) else {
                return Err(format!("No changes found for {rel} to cherry-pick."));
            };
            bytes
        }
        Some(idx) => {
            let diff_text = match scope_mode {
                "all" => {
                    let direct = if run_git_read(&dir, &["rev-parse", "--verify", "HEAD"]).is_ok() {
                        run_git_read(
                            &dir,
                            &[
                                "diff",
                                "HEAD",
                                "--no-color",
                                "--no-ext-diff",
                                "--no-textconv",
                                "--no-renames",
                                "--submodule=short",
                                "-U3",
                                "--src-prefix=a/",
                                "--dst-prefix=b/",
                                "--relative",
                                "--",
                                scoped.as_str(),
                            ],
                        )?
                    } else {
                        String::new()
                    };
                    if direct.trim().is_empty() {
                        let bytes = worktrees::changes_for_path(&repo, &dir, &rel)?.ok_or_else(|| format!("No changes found for {rel} to cherry-pick."))?;
                        String::from_utf8(bytes).map_err(|_| "Binary files cannot be cherry-picked by hunk; cherry-pick the whole file instead.".to_string())?
                    } else {
                        direct
                    }
                }
                "staged" => run_git_read(
                    &dir,
                    &[
                        "diff",
                        "--cached",
                        "--no-color",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--no-renames",
                        "--submodule=short",
                        "-U3",
                        "--src-prefix=a/",
                        "--dst-prefix=b/",
                        "--relative",
                        "--",
                        scoped.as_str(),
                    ],
                )?,
                "unstaged" => {
                    let wt = run_git_read(
                        &dir,
                        &[
                            "diff",
                            "--no-color",
                            "--no-ext-diff",
                            "--no-textconv",
                            "--no-renames",
                            "--submodule=short",
                            "-U3",
                            "--src-prefix=a/",
                            "--dst-prefix=b/",
                            "--relative",
                            "--",
                            scoped.as_str(),
                        ],
                    )?;
                    if wt.trim().is_empty() {
                        let bytes = worktrees::untracked_file_patch(&dir, &rel)?.ok_or_else(|| format!("No changes found for {rel} to cherry-pick."))?;
                        String::from_utf8(bytes).map_err(|_| "Binary files cannot be cherry-picked by hunk; cherry-pick the whole file instead.".to_string())?
                    } else {
                        wt
                    }
                }
                "branch" => {
                    let (common, head) = worktree_branch_merge_base(&dir, base)?;
                    run_git_read(
                        &dir,
                        &[
                            "diff",
                            "--no-color",
                            "--no-ext-diff",
                            "--no-textconv",
                            "--no-renames",
                            "--submodule=short",
                            "-U3",
                            "--src-prefix=a/",
                            "--dst-prefix=b/",
                            "--relative",
                            &common,
                            &head,
                            "--",
                            scoped.as_str(),
                        ],
                    )?
                }
                _ => String::new(),
            };
            if diff_text.contains("GIT binary patch") || diff_text.lines().any(|line| line.starts_with("Binary files ")) {
                return Err("Binary files cannot be cherry-picked by hunk; cherry-pick the whole file instead.".into());
            }
            if diff_text.trim().is_empty() {
                return Err(format!("No changes found for {rel} to cherry-pick."));
            }
            single_hunk_patch(&diff_text, idx)?.into_bytes()
        }
    };

    if run_git_stdin_bytes(&repo, &["apply", "--check", "--whitespace=nowarn", "-"], &patch).is_err() {
        if run_git_stdin_bytes(&repo, &["apply", "-R", "--check", "--whitespace=nowarn", "-"], &patch).is_ok() {
            return Ok(WorktreeCherryPick { path: rel, hunk, already_applied: true, snapshot: git_snapshot_for(&repo)? });
        }
        return Err(match hunk {
            Some(idx) => format!("Hunk {} of {rel} conflicts with the current workspace edits. Nothing was changed.", idx + 1),
            None => format!("Changes to {rel} conflict with the current workspace edits. Nothing was changed."),
        });
    }

    run_git_stdin_bytes(&repo, &["apply", "--whitespace=nowarn", "-"], &patch)?;
    native_log("info", "worktree.cherry_pick", &format!("git worktree cherry-pick {} (hunk {:?}) from grant {}", rel, hunk, grant_tag(grant_id)));
    Ok(WorktreeCherryPick { path: rel, hunk, already_applied: false, snapshot: git_snapshot_for(&repo)? })
}

/// Remove a worktree this app created, with its uncommitted files, and revoke
/// its grant. Only grants rooted in the worktree store qualify, so this can
/// never delete a folder the user opened. By default the branch survives when it
/// holds commits no other ref has; `delete_branch: true` also drops an
/// app-created `glitter/` or `muse/` branch when discarding an arena candidate.
#[tauri::command]
pub async fn git_worktree_remove(app: AppHandle, grant_id: String, delete_branch: Option<bool>) -> Result<WorktreeRemoval, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let store = worktree_store_for(&app, &state, &grant_id)?;
        let removed = git_worktree_remove_with_options(&state, &store, &grant_id, delete_branch.unwrap_or(false))?;
        if legacy_worktree_store(&app).as_ref() == Some(&store) {
            legacy::prune_worktree_store(&store);
        }
        Ok(removed)
    })
    .await
}

pub(crate) fn git_worktree_remove_inner(state: &AppState, store: &Path, grant_id: &str) -> Result<WorktreeRemoval, String> {
    git_worktree_remove_with_options(state, store, grant_id, false)
}

pub(crate) fn git_worktree_remove_with_options(state: &AppState, store: &Path, grant_id: &str, force_delete_branch: bool) -> Result<WorktreeRemoval, String> {
    if !valid_grant_id(grant_id) {
        return Err("Unknown workspace grant.".into());
    }
    let _write = git_write_lock();
    // The directory may already be gone, so this reads the table directly
    // rather than through `grant_root`.
    let (dir, repo) = {
        let grants = state.grants.lock().map_err(|err| err.to_string())?;
        let dir = grants.get(grant_id).cloned().ok_or("Unknown workspace grant.")?;
        let home = dir.parent().filter(|home| home.parent() == Some(store)).ok_or("That folder is not a worktree made by Glitter.")?;
        let repo = grants.values().find(|root| !root.starts_with(store) && worktrees::repo_store(store, root) == home).cloned();
        (dir, repo)
    };
    record_workspace_mutation(&dir);
    if let Some(repo) = &repo {
        record_workspace_mutation(repo);
    }
    let removed = worktrees::remove_with_options(repo.as_deref().filter(|repo| repo.exists()), &dir, true, force_delete_branch)?;
    native_log("info", "worktree.remove", &format!("git worktree removed: grant {}", grant_tag(grant_id)));
    if let Ok(mut terminals) = state.terminals.lock() {
        terminals.close_grants(&[grant_id.to_string()]);
    }
    {
        let mut grants = state.grants.lock().map_err(|err| err.to_string())?;
        grants.remove(grant_id);
        let _ = persist_grants(&grants);
    }
    drop_grant_bindings(state, grant_id);
    Ok(WorktreeRemoval { branch: removed.branch, branch_kept: removed.branch_kept })
}

#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitBranch {
    pub(crate) name: String,
    pub(crate) current: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) upstream: Option<String>,
}

pub(crate) const BRANCH_LIST_LIMIT: usize = 100;

/// Local branches, most recently committed first.
#[tauri::command]
pub async fn git_branches(state: State<'_, AppState>, grant_id: String) -> Result<Vec<GitBranch>, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || git_branches_at(&cwd)).await
}

pub(crate) fn git_branches_at(cwd: &Path) -> Result<Vec<GitBranch>, String> {
    let listed = run_git_read(cwd, &["for-each-ref", "--sort=-committerdate", &format!("--count={BRANCH_LIST_LIMIT}"), "--format=%(HEAD)%09%(refname:short)%09%(upstream:short)", "refs/heads"])?;
    Ok(listed
        .lines()
        .filter_map(|line| {
            let mut parts = line.split('\t');
            let (head, name, upstream) = (parts.next()?, parts.next()?, parts.next().unwrap_or(""));
            (!name.is_empty()).then(|| GitBranch { name: name.to_string(), current: head == "*", upstream: (!upstream.is_empty()).then(|| upstream.to_string()) })
        })
        .collect())
}

/// A branch name the renderer nominated, checked by git's own rules before it
/// reaches a command line. `--branch` also refuses a leading dash.
pub(crate) fn valid_branch_name(cwd: &Path, name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 200 || name.chars().any(|ch| ch.is_control() || ch.is_whitespace()) || run_git_read(cwd, &["check-ref-format", "--branch", name]).is_err() {
        return Err("That is not a valid branch name.".into());
    }
    Ok(())
}

/// Switch to a local branch, or create one from the current commit. Uncommitted
/// changes come along; git refuses the switch when they would be overwritten.
#[tauri::command]
pub async fn git_switch(state: State<'_, AppState>, grant_id: String, branch: String, create: bool) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _guard = git_write_lock();
        record_workspace_mutation(&cwd);
        git_switch_at(&cwd, &branch, create)?;
        native_log("info", "git.switch", &format!("git switch{} in grant {}", if create { " -c" } else { "" }, grant_tag(&grant_id)));
        git_snapshot_for(&cwd)
    })
    .await
}

pub(crate) fn git_switch_at(cwd: &Path, branch: &str, create: bool) -> Result<(), String> {
    valid_branch_name(cwd, branch)?;
    let exists = run_git_read(cwd, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok();
    if create && exists {
        return Err(format!("A branch named {branch} already exists."));
    }
    if !create && !exists {
        return Err(format!("There is no local branch named {branch}."));
    }
    let args: &[&str] = if create { &["switch", "-c", branch] } else { &["switch", branch] };
    run_git(cwd, args).map(|_| ()).map_err(|err| {
        if err.contains("would be overwritten") {
            "Your uncommitted changes would be overwritten on that branch. Commit or discard them first.".into()
        } else if err.contains("already checked out") || err.contains("is already used by worktree") {
            format!("{branch} is checked out in another worktree.")
        } else {
            err
        }
    })
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitPush {
    pub(crate) branch: String,
    pub(crate) remote: String,
}

/// A network git or `gh` command. It runs with the user's own environment so
/// their credential helper, SSH agent and `gh` login apply; this app never
/// handles a git credential. Nothing can prompt: there is no terminal, so a
/// missing credential fails at once instead of hanging. The repository's own
/// settings are guarded as for every app git call; `gh` runs git itself, so it
/// gets the same settings through git's environment.
pub(crate) fn network_command(program: &str, cwd: &Path) -> Result<Command, String> {
    let config = RepoGitConfig::guard(cwd, GitUse::Network)?;
    let mut cmd = command(program);
    if program == "git" {
        config.apply_args(&mut cmd);
    } else {
        config.apply_env(&mut cmd);
    }
    cmd.current_dir(cwd).env("GIT_TERMINAL_PROMPT", "0").env("GH_PROMPT_DISABLED", "1").env("GH_NO_UPDATE_NOTIFIER", "1");
    if std::env::var_os("GIT_SSH_COMMAND").is_none() {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    Ok(cmd)
}

pub(crate) const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);

pub(crate) fn tool_failure(what: &str, output: &std::process::Output) -> String {
    let detail = String::from_utf8_lossy(&output.stderr);
    let detail = detail.lines().map(str::trim).rfind(|line| !line.is_empty()).unwrap_or("no details").to_string();
    format!("{what}: {}", redact_log_detail(&detail))
}

/// Push the current branch. A branch with an upstream pushes there; a new one
/// is published to `origin` (or the only remote) and tracks it.
#[tauri::command]
pub async fn git_push(state: State<'_, AppState>, grant_id: String) -> Result<GitPush, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let pushed = git_push_at(&cwd)?;
        native_log("info", "git.push", &format!("git push in grant {}", grant_tag(&grant_id)));
        Ok(pushed)
    })
    .await
}

pub(crate) fn git_push_at(cwd: &Path) -> Result<GitPush, String> {
    let branch = run_git_read(cwd, &["symbolic-ref", "--short", "-q", "HEAD"]).map(|out| out.trim().to_string()).unwrap_or_default();
    if branch.is_empty() {
        return Err("Check out a branch before pushing. HEAD is detached.".into());
    }
    let tracked = run_git_read(cwd, &["config", "--get", &format!("branch.{branch}.remote")]).map(|out| out.trim().to_string()).unwrap_or_default();
    let mut cmd = network_command("git", cwd)?;
    let remote = if !tracked.is_empty() && tracked != "." {
        cmd.arg("push");
        tracked
    } else {
        let remotes: Vec<String> = run_git_read(cwd, &["remote"])?.lines().map(str::to_string).filter(|name| !name.is_empty()).collect();
        let remote = if remotes.iter().any(|name| name == "origin") {
            "origin".to_string()
        } else if remotes.len() == 1 {
            remotes[0].clone()
        } else if remotes.is_empty() {
            return Err("This repository has no remote to push to. Add one with git first.".into());
        } else {
            return Err("This branch has no upstream and the repository has several remotes. Set the upstream with git first.".into());
        };
        cmd.args(["push", "-u", "--", &remote, &branch]);
        remote
    };
    let output = run_bounded(cmd, "git push", NETWORK_TIMEOUT)?;
    if !output.status.success() {
        return Err(tool_failure("Push failed", &output));
    }
    Ok(GitPush { branch, remote })
}

/// Bring the current branch up to its upstream, fast-forward only. Nothing is
/// merged or rebased here: if the branch has diverged, or local changes are in
/// the way, git refuses and the working tree is left as it was.
#[tauri::command]
pub async fn git_pull(state: State<'_, AppState>, grant_id: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _guard = git_write_lock();
        record_workspace_mutation(&cwd);
        git_pull_at(&cwd)?;
        native_log("info", "git.pull", &format!("git pull in grant {}", grant_tag(&grant_id)));
        git_snapshot_for(&cwd)
    })
    .await
}

pub(crate) fn git_pull_at(cwd: &Path) -> Result<(), String> {
    let branch = run_git_read(cwd, &["symbolic-ref", "--short", "-q", "HEAD"]).map(|out| out.trim().to_string()).unwrap_or_default();
    if branch.is_empty() {
        return Err("Check out a branch before pulling. HEAD is detached.".into());
    }
    if run_git_read(cwd, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).is_err() {
        return Err(format!("{branch} has no upstream to pull from. Push it first, or set the upstream with git."));
    }
    let mut cmd = network_command("git", cwd)?;
    cmd.args(["pull", "--ff-only", "--no-rebase"]);
    let output = run_bounded(cmd, "git pull", NETWORK_TIMEOUT)?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
        if detail.contains("not possible to fast-forward") || detail.contains("diverging branches") || detail.contains("divergent branches") {
            return Err(format!("{branch} and its upstream have diverged. Merge or rebase with git, then try again."));
        }
        if detail.contains("would be overwritten") {
            return Err("Your uncommitted changes would be overwritten by the pull. Commit or discard them first.".into());
        }
        return Err(tool_failure("Pull failed", &output));
    }
    Ok(())
}

#[derive(Debug, Serialize, Clone, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullRequest {
    /// Why pull requests are unavailable here (no `gh`, not signed in). Absent when they work.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) unavailable: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) number: Option<u64>,
    /// `OPEN`, `MERGED` or `CLOSED`, as GitHub reports it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) state: Option<String>,
    /// `passing`, `failing`, `pending`, or `none` when the PR has no checks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) checks: Option<String>,
}

/// Fold GitHub's per-check rollup into one word. Anything failed wins, then anything unfinished.
pub(crate) fn checks_summary(rollup: &Value) -> &'static str {
    let Some(checks) = rollup.as_array().filter(|checks| !checks.is_empty()) else {
        return "none";
    };
    let word = |check: &Value, key: &str| check.get(key).and_then(Value::as_str).unwrap_or("").to_ascii_uppercase();
    let mut pending = false;
    for check in checks {
        let (status, conclusion, state) = (word(check, "status"), word(check, "conclusion"), word(check, "state"));
        if matches!(conclusion.as_str(), "FAILURE" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE") || matches!(state.as_str(), "FAILURE" | "ERROR") {
            return "failing";
        }
        if (!status.is_empty() && status != "COMPLETED") || matches!(state.as_str(), "PENDING" | "EXPECTED") {
            pending = true;
        }
    }
    if pending {
        "pending"
    } else {
        "passing"
    }
}

pub(crate) fn parse_pull_request(json: &str) -> Result<PullRequest, String> {
    let value: Value = serde_json::from_str(json).map_err(|_| "GitHub CLI returned something unreadable.".to_string())?;
    Ok(PullRequest {
        unavailable: None,
        url: value.get("url").and_then(Value::as_str).filter(|url| url_open_allowed(url)).map(str::to_string),
        number: value.get("number").and_then(Value::as_u64),
        state: value.get("state").and_then(Value::as_str).map(str::to_string),
        checks: Some(checks_summary(value.get("statusCheckRollup").unwrap_or(&Value::Null)).to_string()),
    })
}

/// The current branch's pull request, read (or first created) with the user's
/// own `gh`. Creating one uses the branch's commits for the title and body.
#[tauri::command]
pub async fn git_pull_request(state: State<'_, AppState>, grant_id: String, create: bool) -> Result<PullRequest, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || git_pull_request_at(&cwd, create)).await
}

pub(crate) fn git_pull_request_at(cwd: &Path, create: bool) -> Result<PullRequest, String> {
    let unavailable = |reason: &str| Ok(PullRequest { unavailable: Some(reason.to_string()), ..PullRequest::default() });
    let mut auth = network_command("gh", cwd)?;
    auth.args(["auth", "status"]);
    match run_bounded(auth, "GitHub CLI", Duration::from_secs(30)) {
        Err(err) if err.starts_with("Could not start") => return unavailable("Install the GitHub CLI (gh) to create pull requests here."),
        Err(err) => return Err(err),
        Ok(output) if !output.status.success() => return unavailable("Sign in to the GitHub CLI with `gh auth login` to create pull requests here."),
        Ok(_) => {}
    }
    if create {
        let mut cmd = network_command("gh", cwd)?;
        cmd.args(["pr", "create", "--fill"]);
        let output = run_bounded(cmd, "GitHub CLI", NETWORK_TIMEOUT)?;
        if !output.status.success() {
            return Err(tool_failure("Could not create the pull request", &output));
        }
    }
    let mut view = network_command("gh", cwd)?;
    view.args(["pr", "view", "--json", "url,number,state,statusCheckRollup"]);
    let output = run_bounded(view, "GitHub CLI", NETWORK_TIMEOUT)?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
        // No pull request for this branch yet is an answer, not a failure.
        if detail.contains("no pull requests found") || detail.contains("no open pull requests") {
            return Ok(PullRequest::default());
        }
        return Err(tool_failure("Could not read the pull request", &output));
    }
    parse_pull_request(&String::from_utf8_lossy(&output.stdout))
}

pub(crate) const DISCARD_PATH_LIMIT: usize = 200;

pub(crate) const DISCARD_PATH_LEN: usize = 1024;

/// Confine a renderer-supplied discard path to the granted repo: it must be a
/// short repo-relative path with no `..` escape. Existing files additionally
/// resolve canonically so a symlink inside the repo cannot redirect the
/// discard outside it; deleted files (which cannot canonicalize) rely on the
/// lexical check plus git's own pathspec confinement to the repo.
pub(crate) fn discard_path(cwd: &Path, raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.len() > DISCARD_PATH_LEN || raw.contains('\0') {
        return Err("That file path is not valid for discard.".into());
    }
    let candidate = Path::new(raw);
    if candidate.is_absolute() || candidate.components().any(|part| matches!(part, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_))) {
        return Err("That file path is not valid for discard.".into());
    }
    let joined = cwd.join(candidate);
    if joined.symlink_metadata().is_ok() {
        let canon = joined.canonicalize().map_err(|_| "That file is no longer available.".to_string())?;
        if !canon.starts_with(cwd) {
            return Err("Discarding files is limited to the current workspace.".into());
        }
    }
    Ok(raw.to_string())
}

/// Discard working-tree changes for listed repo-relative paths: tracked files
/// restore from HEAD (unstaging first), untracked files are removed, ignored
/// files are never touched. Unchanged paths are a silent no-op. Returns a
/// fresh snapshot so the dock re-renders from truth.
#[tauri::command]
pub async fn git_discard_files(state: State<'_, AppState>, grant_id: String, paths: Vec<String>) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        git_discard_files_at(&cwd, &grant_id, paths)
    })
    .await
}

#[cfg(test)]
pub(crate) fn git_discard_files_inner(state: &AppState, grant_id: &str, paths: Vec<String>) -> Result<GitSnapshot, String> {
    let cwd = grant_root(state, grant_id)?;
    git_discard_files_at(&cwd, grant_id, paths)
}

pub(crate) fn git_discard_files_at(cwd: &Path, grant_id: &str, paths: Vec<String>) -> Result<GitSnapshot, String> {
    let cwd = cwd.to_path_buf();
    if paths.is_empty() || paths.len() > DISCARD_PATH_LIMIT {
        return Err("Choose between 1 and 200 files to discard.".into());
    }
    let mut confined = Vec::with_capacity(paths.len());
    for raw in &paths {
        confined.push(discard_path(&cwd, raw)?);
    }
    // Literal pathspecs: a file literally named `*.txt` must not glob-match
    // its siblings. (Leading `-` names are already stopped by `--`.)
    let literal = |path: &str| format!(":(literal){path}");
    let scoped: Vec<String> = confined.iter().map(|path| literal(path)).collect();
    let mut status_args = vec!["status", "--porcelain", "-z", "--"];
    status_args.extend(scoped.iter().map(String::as_str));
    let porcelain = run_git(&cwd, &status_args)?;
    let mut tracked = Vec::new();
    let mut untracked = Vec::new();
    let mut added_no_head = Vec::new();
    let has_head = run_git(&cwd, &["rev-parse", "--verify", "HEAD"]).is_ok();
    // Porcelain reports repo-root-relative paths even when scoped by literal
    // pathspecs; re-root them like the snapshot does so a nested grant's files
    // still match the cwd-relative paths the renderer asked for.
    let prefix = run_git(&cwd, &["rev-parse", "--show-prefix"]).unwrap_or_default().trim_end().to_string();
    for (file_path, status) in parse_porcelain_z(&porcelain) {
        let Some(relative) = file_path.strip_prefix(prefix.as_str()).filter(|path| !path.is_empty()).map(str::to_string) else {
            continue;
        };
        if !confined.contains(&relative) {
            continue;
        }
        if status == "??" {
            untracked.push(relative);
        } else if !has_head && status.starts_with('A') {
            // Unborn HEAD: staged-new files have no HEAD version to restore.
            added_no_head.push(relative);
        } else {
            tracked.push(relative);
        }
    }
    if !tracked.is_empty() {
        let mut restore_args = if has_head { vec!["restore", "--staged", "--worktree", "--"] } else { vec!["restore", "--worktree", "--"] };
        let scoped: Vec<String> = tracked.iter().map(|path| literal(path)).collect();
        restore_args.extend(scoped.iter().map(String::as_str));
        run_git(&cwd, &restore_args)?;
    }
    for file_path in &added_no_head {
        let scoped = literal(file_path);
        run_git(&cwd, &["rm", "--cached", "-q", "--", scoped.as_str()])?;
        let target = cwd.join(file_path);
        if target.symlink_metadata().is_ok_and(|meta| meta.is_file()) {
            std::fs::remove_file(&target).map_err(|err| format!("Could not discard {file_path}: {err}"))?;
        }
    }
    if !untracked.is_empty() {
        let mut clean_args = vec!["clean", "-fd", "--"];
        let scoped: Vec<String> = untracked.iter().map(|path| literal(path)).collect();
        clean_args.extend(scoped.iter().map(String::as_str));
        run_git(&cwd, &clean_args)?;
    }
    native_log("info", "git.discard", &format!("git discard: {} file(s) in grant {}", tracked.len() + untracked.len() + added_no_head.len(), grant_tag(grant_id)));
    git_snapshot_for(&cwd)
}

/// Discard every uncommitted change in the granted repo (tracked restores,
/// untracked removals, ignored files preserved). The UI confirms before
/// invoking; this command performs no further prompting.
#[tauri::command]
pub async fn git_discard_all(state: State<'_, AppState>, grant_id: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        git_discard_all_at(&cwd, &grant_id)
    })
    .await
}

#[cfg(test)]
pub(crate) fn git_discard_all_inner(state: &AppState, grant_id: &str) -> Result<GitSnapshot, String> {
    let cwd = grant_root(state, grant_id)?;
    git_discard_all_at(&cwd, grant_id)
}

pub(crate) fn git_discard_all_at(cwd: &Path, grant_id: &str) -> Result<GitSnapshot, String> {
    let cwd = cwd.to_path_buf();
    let has_head = run_git(&cwd, &["rev-parse", "--verify", "HEAD"]).is_ok();
    if has_head {
        run_git(&cwd, &["restore", "--staged", "--worktree", "--", "."])?;
    } else {
        // Unborn HEAD: empty the index so staged-new files become untracked,
        // then clean removes them with the rest. Ignored files survive.
        run_git(&cwd, &["read-tree", "--empty"])?;
    }
    run_git(&cwd, &["clean", "-fd", "--", "."])?;
    native_log("info", "git.discard_all", &format!("git discard-all in grant {}", grant_tag(grant_id)));
    git_snapshot_for(&cwd)
}

/// Extract the `hunk`-th `@@` block (0-based, matching the renderer's
/// grouping) plus the file header as a standalone reverse-appliable patch.
/// `\ No newline` trailers stay with their hunk; a missing hunk fails with
/// a refresh hint instead of touching the tree.
pub(crate) fn single_hunk_patch(diff: &str, hunk: u32) -> Result<String, String> {
    let mut header: Vec<&str> = Vec::new();
    let mut hunks: Vec<Vec<&str>> = Vec::new();
    let trimmed = diff.strip_suffix('\n').unwrap_or(diff);
    for line in trimmed.split('\n') {
        if line.starts_with("@@") {
            hunks.push(vec![line]);
        } else if let Some(last) = hunks.last_mut() {
            last.push(line);
        } else {
            header.push(line);
        }
    }
    let picked = hunks.get(hunk as usize).ok_or_else(|| "That hunk is no longer available. Refresh the diff and retry.".to_string())?;
    let mut patch = header.join("\n");
    patch.push('\n');
    patch.push_str(&picked.join("\n"));
    patch.push('\n');
    Ok(patch)
}

/// Discard one hunk of a tracked file, as that hunk appears in the dock's
/// `diff HEAD` view. Staging of the same file is preserved where git allows
/// it: the hunk is removed from the worktree and — when the index can take
/// the patch — from the index too. Partial staging the index patch cannot
/// represent falls back to a full reset, never leaving a discarded hunk
/// staged. Returns a fresh snapshot.
#[tauri::command]
pub async fn git_discard_hunk(state: State<'_, AppState>, grant_id: String, path: String, hunk: u32) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        let rel = discard_path(&cwd, &path)?;
        let scoped = format!(":(literal){rel}");
        let has_head = run_git(&cwd, &["rev-parse", "--verify", "HEAD"]).is_ok();
        let staged = if has_head {
            run_git(&cwd, &["diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--", scoped.as_str()])?
        } else {
            String::new()
        };
        if staged.trim().is_empty() {
            // Nothing staged: the index equals HEAD, so the reset is a no-op
            // and the plain worktree diff matches the dock's view.
            if has_head {
                run_git(&cwd, &["reset", "-q", "HEAD", "--", scoped.as_str()])?;
            }
            let diff = run_git(&cwd, &["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--", scoped.as_str()])?;
            let patch = single_hunk_patch(&diff, hunk)?;
            run_git_stdin(&cwd, &["apply", "-R", "--unidiff-zero", "--"], &patch)?;
        } else {
            // Staged content exists: derive the hunk from the combined
            // `diff HEAD` view without resetting the file, so other staged
            // hunks of the same file keep their staging.
            let diff = run_git(&cwd, &["diff", "HEAD", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "--", scoped.as_str()])?;
            let patch = single_hunk_patch(&diff, hunk)?;
            run_git_stdin(&cwd, &["apply", "-R", "--unidiff-zero", "--"], &patch)?;
            if run_git_stdin(&cwd, &["apply", "-R", "--unidiff-zero", "--cached", "--"], &patch).is_err() {
                // Partial staging left the index between HEAD and the
                // worktree: reset the file rather than risk committing the
                // hunk the user just discarded.
                run_git(&cwd, &["reset", "-q", "HEAD", "--", scoped.as_str()])?;
            }
        }
        native_log("info", "git.discard_hunk", &format!("git discard-hunk {rel}#{hunk} in grant {}", grant_tag(&grant_id)));
        git_snapshot_for(&cwd)
    })
    .await
}

/// Stage or unstage paths. Unstaging on an unborn HEAD removes the paths
/// from the empty-tree index instead of resetting to a missing commit.
#[tauri::command]
pub async fn git_stage(state: State<'_, AppState>, grant_id: String, paths: Vec<String>, stage: bool) -> Result<GitSnapshot, String> {
    if paths.is_empty() {
        return Err("Pick at least one file.".into());
    }
    if paths.len() > DISCARD_PATH_LIMIT {
        return Err(format!("Pick at most {DISCARD_PATH_LIMIT} files at a time."));
    }
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        git_stage_at(&cwd, &grant_id, paths, stage)
    })
    .await
}

pub(crate) fn git_stage_at(cwd: &Path, grant_id: &str, paths: Vec<String>, stage: bool) -> Result<GitSnapshot, String> {
    let cwd = cwd.to_path_buf();
    let scoped: Vec<String> = paths.iter().map(|path| discard_path(&cwd, path).map(|rel| format!(":(literal){rel}"))).collect::<Result<_, _>>()?;
    let refs: Vec<&str> = scoped.iter().map(String::as_str).collect();
    if stage {
        let mut args = vec!["add", "--"];
        args.extend(refs);
        run_git(&cwd, &args)?;
    } else if run_git(&cwd, &["rev-parse", "--verify", "HEAD"]).is_ok() {
        let mut args = vec!["reset", "-q", "HEAD", "--"];
        args.extend(refs);
        run_git(&cwd, &args)?;
    } else {
        let mut args = vec!["rm", "--cached", "-q", "--"];
        args.extend(refs);
        run_git(&cwd, &args)?;
    }
    native_log("info", if stage { "git.stage" } else { "git.unstage" }, &format!("git {} in grant {}", if stage { "stage" } else { "unstage" }, grant_tag(grant_id)));
    git_snapshot_for(&cwd)
}

/// Commit staged changes with a message, optionally staging every non-ignored
/// change inside the grant first. Staging and committing share one write lock;
/// if a hook refuses the commit, newly staged files honestly remain staged.
#[tauri::command]
pub async fn git_commit(state: State<'_, AppState>, grant_id: String, message: String, include_unstaged: Option<bool>) -> Result<GitSnapshot, String> {
    let trimmed = message.trim().to_string();
    if trimmed.is_empty() {
        return Err("Write a commit message first.".into());
    }
    if trimmed.len() > 2000 {
        return Err("Commit messages are limited to 2000 characters.".into());
    }
    let cwd = grant_root(&state, &grant_id)?;
    let include_unstaged = include_unstaged.unwrap_or(false);
    // Git can take a long time; it must not run on the UI thread.
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        let snapshot = git_commit_at(&cwd, &trimmed, include_unstaged)?;
        native_log("info", "git.commit", &format!("git commit in grant {}", grant_tag(&grant_id)));
        Ok(snapshot)
    })
    .await
}

#[tauri::command]
pub async fn git_resolve_conflict(state: State<'_, AppState>, grant_id: String, path: String, hunk: u32, choice: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        let snapshot = git_resolve_conflict_at(&cwd, &path, hunk, &choice)?;
        native_log("info", "git.resolve_conflict", &format!("git resolve-conflict {path}#{hunk} ({choice}) in grant {}", grant_tag(&grant_id)));
        Ok(snapshot)
    })
    .await
}

#[tauri::command]
pub async fn git_abort_operation(state: State<'_, AppState>, grant_id: String) -> Result<GitSnapshot, String> {
    let cwd = grant_root(&state, &grant_id)?;
    blocking(move || {
        let _write = git_write_lock();
        record_workspace_mutation(&cwd);
        let snapshot = git_abort_operation_at(&cwd)?;
        native_log("info", "git.abort_operation", &format!("git abort in grant {}", grant_tag(&grant_id)));
        Ok(snapshot)
    })
    .await
}

/// Whether `text` carries a live conflict marker (`<<<<<<<` … `>>>>>>>` or
/// `|||||||`) at a line start. Diff3's `|||||||` base section only counts
/// inside a hunk, so a lone one outside `<<<<<<<`…`>>>>>>>` is left alone.
pub(crate) fn has_conflict_markers(text: &str) -> bool {
    let mut depth = 0usize;
    for line in text.lines() {
        if line.starts_with("<<<<<<<") {
            depth += 1;
        } else if line.starts_with(">>>>>>>") && depth > 0 {
            depth -= 1;
            if depth == 0 {
                return true;
            }
        }
    }
    false
}

pub(crate) fn git_commit_at(cwd: &Path, message: &str, include_unstaged: bool) -> Result<GitSnapshot, String> {
    // D4.23: never commit while conflict markers remain — in the staged
    // content git would record, or in the worktree files about to be staged.
    // The check runs before any `add`, so a refusal leaves the index untouched.
    let snapshot = git_snapshot_for(cwd).unwrap_or_else(|_| GitSnapshot::plain());
    if snapshot.operation.is_some() && !snapshot.conflicted.is_empty() {
        return Err("This commit has unresolved merge conflicts. Resolve the conflicted files first, then stage and commit.".into());
    }
    let staged = run_git_read(cwd, &["diff", "--cached", "--", "."]).unwrap_or_default();
    if has_conflict_markers(&staged) {
        return Err("This commit still contains conflict markers. Resolve the conflicted files first, then stage and commit.".into());
    }
    if include_unstaged {
        // Unlike `commit -a`, this includes new files. The literal cwd pathspec
        // confines staging to the granted subtree and still honors .gitignore.
        let worktree = run_git_read(cwd, &["diff", "HEAD", "--", "."]).unwrap_or_default();
        if has_conflict_markers(&worktree) {
            return Err("Uncommitted changes still contain conflict markers. Resolve the conflicted files first, then commit.".into());
        }
        run_git(cwd, &["add", "--all", "--", "."])?;
    }
    run_git(cwd, &["commit", "-m", message])?;
    git_snapshot_for(cwd)
}

/// Resolve one conflict hunk (`ours`, `theirs`, or `both`) in a worktree
/// file by rewriting that hunk without its markers, then staging the file
/// when it holds no markers anymore. The file is read and rewritten natively,
/// bounded and grant-confined; an unparseable hunk fails before any write.
pub fn git_resolve_conflict_at(cwd: &Path, path: &str, hunk: u32, choice: &str) -> Result<GitSnapshot, String> {
    if !matches!(choice, "ours" | "theirs" | "both") {
        return Err("Choose ours, theirs, or both.".into());
    }
    // Same confinement as `discard_path`, but canonicalizing both sides so a
    // symlinked root (macOS /tmp → /private/tmp) does not false-refuse.
    if path.is_empty() || path.len() > DISCARD_PATH_LEN || path.contains('\0') {
        return Err("That file path is not valid for resolving conflicts.".into());
    }
    let candidate = Path::new(path);
    if candidate.is_absolute() || candidate.components().any(|part| matches!(part, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_))) {
        return Err("That file path is not valid for resolving conflicts.".into());
    }
    let rel = path.to_string();
    let canonical_cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let file = canonical_cwd.join(&rel);
    let canonical_file = file.canonicalize().map_err(|_| "That conflicted file is no longer available.".to_string())?;
    if !canonical_file.starts_with(&canonical_cwd) {
        return Err("Resolving conflicts is limited to the current workspace.".into());
    }
    let bytes = std::fs::read(&file).map_err(|_| "That conflicted file is no longer available.".to_string())?;
    if bytes.len() > 2_000_000 {
        return Err("That file is too large to resolve here. Open it in the editor instead.".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "That file is not UTF-8 text, so it cannot be resolved here.".to_string())?;
    let rewritten = resolve_conflict_hunk(&text, hunk, choice).ok_or_else(|| "That conflict hunk is no longer available. Refresh the diff and retry.".to_string())?;
    std::fs::write(&file, rewritten.as_bytes()).map_err(|err| format!("Could not write {rel}: {err}"))?;
    if !has_conflict_markers(&rewritten) {
        // Fully resolved: stage it, so the conflict clears from the snapshot.
        let scoped = format!(":(literal){rel}");
        let _ = run_git(cwd, &["add", "--", scoped.as_str()]);
    }
    git_snapshot_for(cwd)
}

/// Rewrite the `hunk`-th `<<<<<<<`…`>>>>>>>` block keeping the chosen side(s).
/// Returns None when the hunk index is out of range or the block is unterminated.
pub(crate) fn resolve_conflict_hunk(text: &str, hunk: u32, choice: &str) -> Option<String> {
    let mut out: Vec<&str> = Vec::new();
    let mut seen = 0u32;
    let mut lines = text.lines();
    let trailing_newline = text.ends_with('\n');
    while let Some(line) = lines.next() {
        if !line.starts_with("<<<<<<<") {
            out.push(line);
            continue;
        }
        let mine = seen == hunk;
        seen += 1;
        let (mut ours, mut base, mut theirs) = (Vec::new(), Vec::new(), Vec::new());
        let mut section = 0u32; // 0 ours, 1 base, 2 theirs
        let mut closed = false;
        for next in lines.by_ref() {
            if next.starts_with("|||||||") && section == 0 {
                section = 1;
            } else if next.starts_with("=======") {
                section = 2;
            } else if next.starts_with(">>>>>>>") {
                closed = true;
                break;
            } else if section == 0 {
                ours.push(next);
            } else if section == 1 {
                base.push(next);
            } else {
                theirs.push(next);
            }
        }
        if !closed {
            return None;
        }
        if mine {
            match choice {
                "ours" => out.extend(ours),
                "theirs" => out.extend(theirs),
                _ => {
                    out.extend(ours);
                    out.extend(theirs);
                }
            }
            let _ = &base;
        } else {
            // Re-emit untouched hunks verbatim, markers included.
            out.push(line);
            out.extend(ours);
            if !base.is_empty() {
                out.push("|||||||");
                out.extend(base);
            }
            out.push("=======");
            out.extend(theirs);
            out.push(">>>>>>>");
        }
    }
    if seen <= hunk {
        return None;
    }
    let mut joined = out.join("\n");
    if trailing_newline && !joined.is_empty() {
        joined.push('\n');
    }
    Some(joined)
}

/// Abort the in-progress merge/rebase/cherry-pick/revert, returning the
/// repository to its pre-operation state (git's own `--abort` semantics).
/// Bisect is not abortable this way; it resets separately, so it is refused.
pub fn git_abort_operation_at(cwd: &Path) -> Result<GitSnapshot, String> {
    let operation = git_operation(cwd).unwrap_or_default();
    let known = ["merge", "rebase", "cherry-pick", "revert"];
    if !known.contains(&operation.as_str()) {
        return Err("No merge, rebase, cherry-pick, or revert is in progress to abort.".into());
    }
    // `--abort` needs the operation's own spelling; rebase also accepts `merge`
    // (interactive) and `apply`, which git maps from the state dir it finds.
    let verb = if operation == "rebase" { "rebase" } else { &operation };
    run_git(cwd, &[verb, "--abort"])?;
    git_snapshot_for(cwd)
}
