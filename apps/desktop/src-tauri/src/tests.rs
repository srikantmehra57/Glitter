use super::*;

#[test]
fn editor_allowlist_is_closed_and_at_line_is_editor_specific() {
    // The renderer names an id from the closed list, never a program.
    assert_eq!(editor_program(None).unwrap(), None);
    assert_eq!(editor_program(Some("default")).unwrap(), None);
    assert_eq!(editor_program(Some("vscode")).unwrap(), Some("Visual Studio Code"));
    assert_eq!(editor_program(Some("cursor")).unwrap(), Some("Cursor"));
    assert_eq!(editor_program(Some("zed")).unwrap(), Some("Zed"));
    assert_eq!(editor_program(Some("idea")).unwrap(), Some("IntelliJ IDEA"));
    assert!(editor_program(Some("/bin/sh")).is_err());
    assert!(editor_program(Some("xcode")).is_err(), "Xcode is not offered: it cannot open at a line through this path");
    // At-line argv targets: path:line for VS Code/Cursor/Zed; IntelliJ via --line.
    assert!(editor_supports_line(Some("Visual Studio Code")));
    assert!(editor_supports_line(Some("Cursor")));
    assert!(editor_supports_line(Some("Zed")));
    assert!(!editor_supports_line(Some("IntelliJ IDEA")));
    assert!(!editor_supports_line(None));
}

#[test]
fn managed_browser_cache_prefers_newer_revisions_and_full_chromium() {
    let cache = std::env::temp_dir().join(format!("glitter-browser-cache-{}", uuid::Uuid::new_v4().simple()));
    for name in ["chromium-999", "unrelated-2000", "chromium-1001", "chromium_headless_shell-1001"] {
        std::fs::create_dir_all(cache.join(name)).unwrap();
    }
    let candidates = cached_browser_bins(&cache, "full", "shell");
    assert_eq!(candidates, vec![cache.join("chromium-1001/full"), cache.join("chromium_headless_shell-1001/shell"), cache.join("chromium-999/full")]);
    std::fs::remove_dir_all(cache).unwrap();
}

#[test]
fn snapshot_scan_releases_git_lock_and_detects_overlapping_mutations() {
    let root = std::env::temp_dir().join(format!("snapshot-window-{}", uuid::Uuid::new_v4()));
    let other = std::env::temp_dir().join(format!("snapshot-other-{}", uuid::Uuid::new_v4()));
    let clean = snapshot_window(
        &root,
        || {
            let (tx, rx) = std::sync::mpsc::channel();
            let nested = root.join("nested");
            std::thread::spawn(move || {
                let _write = git_write_lock();
                record_workspace_mutation(&nested);
                tx.send(()).unwrap();
            });
            rx.recv_timeout(Duration::from_secs(3)).expect("scan held the Git write lock");
        },
        |(), clean| clean,
    );
    assert!(!clean, "an overlapping mutation must invalidate the scan");
    let clean = snapshot_window(
        &root,
        || {
            let _write = git_write_lock();
            record_workspace_mutation(&other);
        },
        |(), clean| clean,
    );
    assert!(clean, "an unrelated workspace must not invalidate the scan");
}

#[test]
fn snapshot_mutation_journal_fails_closed_when_history_is_evicted() {
    let mut journal = WorkspaceMutations::default();
    for index in 0..4097 {
        journal.record(&PathBuf::from(format!("/other/{index}")));
    }
    assert!(journal.changed_since(Path::new("/workspace"), 0));
    assert!(!journal.changed_since(Path::new("/workspace"), journal.sequence));
}

#[test]
fn a_native_mutation_during_completion_cannot_publish_a_restorable_snapshot() {
    let scratch = std::env::temp_dir().join(format!("snapshot-race-{}", uuid::Uuid::new_v4()));
    let root = scratch.join("workspace");
    std::fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    std::fs::write(root.join("a"), b"before").unwrap();
    let store = Mutex::new(snapshots::Snapshots::default());
    {
        let mut snapshots = store.lock().unwrap();
        snapshots.open(scratch.join("store")).unwrap();
        snapshots.prepare("req", "grant", &root, "s", Some("key"), None);
        snapshots.event("turnStarted", &json!({"sessionId":"s", "turnId":"t"}), Some(("grant", &root)));
        snapshots.prepare_mutation("grant", &root, "s", "t");
    }
    std::fs::write(root.join("a"), b"agent").unwrap();
    let info = snapshot_window(
        &root,
        || {
            let info = store.lock().unwrap().event_deferred("turnCompleted", &json!({"sessionId":"s", "turnId":"t"}), Some(("grant", &root))).pop().unwrap();
            let _write = git_write_lock();
            record_workspace_mutation(&root);
            std::fs::write(root.join("a"), b"native change").unwrap();
            info
        },
        |info, clean| store.lock().unwrap().finish_validation(&info, clean),
    );
    assert_eq!(info.state, "unavailable");
    assert!(store.lock().unwrap().restore("grant", &root, "s", &info.snapshot_id, false).is_err());
    assert_eq!(std::fs::read(root.join("a")).unwrap(), b"native change");
    let _ = std::fs::remove_dir_all(scratch);
}

struct LogTestDir(PathBuf);

impl LogTestDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!("muse-log-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("log test dir");
        Self(path)
    }

    fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for LogTestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A fresh scratch dir with a store document in it.
fn store_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("muse-store-{}-{}", tag, std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("scratch dir");
    dir
}

#[test]
fn store_document_is_valid_rejects_a_truncated_document() {
    let dir = store_dir("valid");
    let target = dir.join("glitter.json");
    std::fs::write(&target, "{\"settings\":{},\"sessionMemory\":{}}").expect("write");
    assert!(store_document_is_valid(&target));
    // What a crash part-way through a truncate-and-write leaves behind.
    std::fs::write(&target, "{\"settings\":{").expect("write");
    assert!(!store_document_is_valid(&target), "truncated JSON must not be accepted");
    assert!(!store_document_is_valid(&dir.join("glitter.json.missing")));
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn terminal_preference_keeps_the_legacy_disable_shell_choice() {
    let dir = store_dir("terminal-preference");
    let target = dir.join("glitter.json");
    assert!(!terminal_is_disabled(&target).expect("missing settings"));
    std::fs::write(&target, r#"{"settings":{"disableShell":true}}"#).expect("write");
    assert!(terminal_is_disabled(&target).expect("legacy preference"));
    std::fs::write(&target, r#"{"settings":{"disableShell":true,"disableTerminal":false}}"#).expect("write");
    assert!(!terminal_is_disabled(&target).expect("new preference"));
    std::fs::write(&target, "{").expect("write");
    assert!(terminal_is_disabled(&target).is_err(), "damaged settings never enable a terminal");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn a_truncated_store_is_quarantined_and_restored_from_the_backup() {
    let dir = store_dir("restore");
    let target = dir.join("glitter.json");
    // The atomic writer rotated the last good copy aside before replacing it.
    std::fs::write(dir.join("glitter.json.bak"), "{\"sessionMemory\":{\"version\":1}}").expect("write");
    std::fs::write(&target, "{\"settings\":{").expect("write");

    let repaired = repair_store_files(&target).expect("repair");

    assert_eq!(repaired.status, "restored");
    assert_eq!(repaired.restored_from.as_deref(), Some("glitter.json.bak"));
    assert_eq!(repaired.quarantined_to.as_deref(), Some("glitter.json.corrupt"));
    assert!(store_document_is_valid(&target), "the good copy must be back in place");
    // The damaged original is preserved for forensics rather than overwritten.
    assert!(dir.join("glitter.json.corrupt").exists());
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn an_interrupted_write_prefers_the_newer_tmp_over_the_backup() {
    let dir = store_dir("tmp-wins");
    let target = dir.join("glitter.json");
    // Crash between the two renames: the old copy is already at `.bak` and
    // the interrupted write is a complete `.tmp`.
    std::fs::write(dir.join("glitter.json.bak"), "{\"sessionMemory\":{\"generation\":1}}").expect("write");
    std::fs::write(dir.join("glitter.json.tmp"), "{\"sessionMemory\":{\"generation\":2}}").expect("write");

    let repaired = repair_store_files(&target).expect("repair");

    assert_eq!(repaired.status, "restored");
    assert_eq!(repaired.restored_from.as_deref(), Some("glitter.json.tmp"));
    assert_eq!(std::fs::read_to_string(&target).expect("read"), "{\"sessionMemory\":{\"generation\":2}}", "the interrupted write is newer than the backup and must win");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn an_interrupted_write_with_a_per_call_tmp_name_still_beats_the_backup() {
    let dir = store_dir("tmp-suffix");
    let target = dir.join("glitter.json");
    // Every save now writes its own `glitter.json.tmp.<pid>.<n>`;
    // repair must recognize a suffixed interrupted write the same way.
    std::fs::write(dir.join("glitter.json.bak"), "{\"sessionMemory\":{\"generation\":1}}").expect("write");
    std::fs::write(dir.join("glitter.json.tmp.123.7"), "{\"sessionMemory\":{\"generation\":2}}").expect("write");

    let repaired = repair_store_files(&target).expect("repair");

    assert_eq!(repaired.status, "restored");
    assert_eq!(repaired.restored_from.as_deref(), Some("glitter.json.tmp.123.7"));
    assert_eq!(std::fs::read_to_string(&target).expect("read"), "{\"sessionMemory\":{\"generation\":2}}");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn overlapping_store_writes_stay_whole_and_leave_no_temp_files() {
    let dir = store_dir("concurrent");
    let target = dir.join("glitter.json");
    std::fs::write(&target, "{\"settings\":{}}").expect("seed");
    // Session-memory saves are not serialized renderer-side, so two calls
    // can genuinely overlap. Each document is self-describing: a pad whose
    // length equals the writer index would betray any interleaved write.
    let mut handles = Vec::new();
    for n in 0..8usize {
        let dir = dir.clone();
        handles.push(std::thread::spawn(move || {
            for round in 0..4 {
                write_store_document(&dir, &format!("{{\"writer\":{n},\"round\":{round},\"pad\":\"{}\"}}", "x".repeat(n))).expect("save");
            }
        }));
    }
    for handle in handles {
        handle.join().expect("writer");
    }
    let saved: Value = serde_json::from_slice(&std::fs::read(&target).expect("read")).expect("final document must parse");
    assert_eq!(saved["pad"].as_str().unwrap_or_default().len(), saved["writer"].as_u64().unwrap_or(u64::MAX) as usize, "a document whose pad does not match its writer means two saves interleaved");
    assert!(std::fs::read_dir(&dir).expect("dir").flatten().all(|entry| !entry.file_name().to_str().is_some_and(is_store_temp_name)), "a completed save must sweep every interrupted temp");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn an_unreadable_store_with_no_fallback_is_quarantined_not_silently_reset() {
    let dir = store_dir("quarantine");
    let target = dir.join("glitter.json");
    std::fs::write(&target, "not json at all").expect("write");

    let repaired = repair_store_files(&target).expect("repair");

    assert_eq!(repaired.status, "quarantined");
    assert_eq!(repaired.restored_from, None, "nothing recoverable, so nothing restored");
    assert!(!target.exists(), "the unreadable file must not be left to poison the next load");
    assert_eq!(std::fs::read_to_string(dir.join("glitter.json.corrupt")).expect("read"), "not json at all", "the damaged file must survive byte-for-byte");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn a_missing_store_is_a_clean_first_run() {
    let dir = store_dir("first-run");
    let repaired = repair_store_files(&dir.join("glitter.json")).expect("repair");
    assert_eq!(repaired.status, "empty");
    assert_eq!(repaired.restored_from, None);
    assert_eq!(repaired.quarantined_to, None);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn extra_bin_dirs_include_user_local_bin() {
    let home = dirs::home_dir().expect("home directory");
    let dirs = extra_bin_dirs_for(Some(&home), &|_| None);
    assert!(dirs.contains(&home.join(".local/bin")));
    for relative in [".cargo/bin", ".pyenv/bin", ".pyenv/shims", ".rbenv/bin", ".rbenv/shims", ".bun/bin"] {
        assert!(dirs.contains(&home.join(relative)), "missing {relative}");
    }
}

#[test]
fn toolchain_dirs_honor_custom_roots_and_ignore_relative_paths() {
    let home = Path::new("/fixture/home");
    let env = |key: &str| match key {
        "CARGO_HOME" => Some("/custom/cargo".into()),
        "PYENV_ROOT" => Some("/custom/pyenv".into()),
        "RBENV_ROOT" => Some("/custom/rbenv".into()),
        "BUN_INSTALL" => Some("/custom/bun".into()),
        "JAVA_HOME" => Some("/custom/jdk".into()),
        "GOROOT" => Some("/custom/go-sdk".into()),
        "VIRTUAL_ENV" => Some("/custom/venv".into()),
        "GOPATH" => Some("/custom/go-a:/custom/go-b:relative".into()),
        "CONDA_PREFIX" => Some("relative/conda".into()),
        _ => None,
    };
    let dirs = extra_bin_dirs_for(Some(home), &env);
    assert_eq!(dirs[0], Path::new("/custom/venv/bin"));
    for relative in ["cargo/bin", "pyenv/shims", "pyenv/bin", "rbenv/shims", "rbenv/bin", "bun/bin", "jdk/bin", "go-sdk/bin", "go-a/bin", "go-b/bin"] {
        assert!(dirs.contains(&Path::new("/custom").join(relative)), "missing {relative}");
    }
    assert!(dirs.iter().all(|path| path.is_absolute()), "a cwd-relative entry must not reach PATH");
    assert!(!dirs.contains(&home.join(".cargo/bin")), "a configured root replaces its fallback");
}

#[test]
fn toolchain_dirs_run_commands_with_only_a_gui_path() {
    use std::os::unix::fs::PermissionsExt;
    let home = store_dir("toolchains");
    let nvm = home.join(".nvm");
    for (relative, name) in [(".cargo/bin", "cargo"), (".pyenv/shims", "python"), (".rbenv/shims", "ruby"), (".bun/bin", "bun"), (".nvm/versions/node/v24.10.0/bin", "node")] {
        let bin = home.join(relative);
        std::fs::create_dir_all(&bin).unwrap();
        let executable = bin.join(name);
        std::fs::write(&executable, format!("#!/bin/sh\nprintf '%s\\n' '{name}-fixture'\n")).unwrap();
        std::fs::set_permissions(executable, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    std::fs::create_dir_all(nvm.join("alias")).unwrap();
    std::fs::write(nvm.join("alias/default"), "24\n").unwrap();
    let mut dirs: Vec<_> = extra_bin_dirs_for(Some(&home), &|_| None).into_iter().filter(|path| path.is_dir()).collect();
    dirs.extend([PathBuf::from("/usr/bin"), PathBuf::from("/bin")]);
    let result = Command::new("/bin/sh").env_clear().env("PATH", std::env::join_paths(dirs).unwrap()).args(["-c", "cargo; python; ruby; bun; node"]).output().unwrap();
    assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    assert_eq!(String::from_utf8_lossy(&result.stdout), "cargo-fixture\npython-fixture\nruby-fixture\nbun-fixture\nnode-fixture\n");
    std::fs::remove_dir_all(home).unwrap();
}

#[test]
fn nvm_uses_default_aliases_and_numeric_installed_versions_without_a_shell() {
    let root = store_dir("nvm");
    for name in ["v22.9.0", "v22.10.0", "v24.8.1", "v24.10.0", "v999.invalid.0"] {
        std::fs::create_dir_all(root.join("versions/node").join(name).join("bin")).unwrap();
    }
    let expected = |name: &str| Some(root.join("versions/node").join(name).join("bin"));
    assert_eq!(nvm_default_bin(&root), expected("v24.10.0"), "no default uses the newest installed version");
    std::fs::create_dir_all(root.join("alias/lts")).unwrap();
    for (selector, chosen) in [("22", "v22.10.0"), ("v22.9.0", "v22.9.0"), ("24.8", "v24.8.1"), ("node", "v24.10.0"), ("stable", "v24.10.0")] {
        std::fs::write(root.join("alias/default"), format!("{selector}\n")).unwrap();
        assert_eq!(nvm_default_bin(&root), expected(chosen), "default {selector}");
    }
    std::fs::write(root.join("alias/default"), "lts/*\n").unwrap();
    std::fs::write(root.join("alias/lts/*"), "lts/fixture\n").unwrap();
    std::fs::write(root.join("alias/lts/fixture"), "v22.10.0\n").unwrap();
    assert_eq!(nvm_default_bin(&root), expected("v22.10.0"));
    let home = root.join("home");
    let dirs = extra_bin_dirs_for(Some(&home), &|key| (key == "NVM_DIR").then(|| root.as_os_str().to_owned()));
    assert!(dirs.contains(&expected("v22.10.0").unwrap()), "a custom NVM_DIR is discovered");
    for selector in ["system", "99", "../outside", "$(touch marker)", "cycle", ""] {
        std::fs::write(root.join("alias/default"), selector).unwrap();
        std::fs::write(root.join("alias/cycle"), "cycle\n").unwrap();
        assert_eq!(nvm_default_bin(&root), None, "unsupported, missing or cyclic default {selector}");
    }
    std::fs::write(root.join("alias/default"), "v".repeat(1025)).unwrap();
    assert_eq!(nvm_default_bin(&root), None, "alias reads are bounded");
    assert!(!root.join("marker").exists(), "alias text is never run");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn extra_dirs_find_node_without_shell_path() {
    let path = std::env::join_paths(extra_bin_dirs().into_iter().filter(|dir| dir.is_dir())).expect("join extra bin dirs");
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let found = which::which_in("node", Some(path), cwd);
    assert!(found.is_ok(), "node should be in well-known bin dirs: {found:?}");
}

fn fixture_repo(tag: &str) -> (AppState, String, PathBuf) {
    // Tags repeat across tests (for example, unborn HEAD). Cargo runs them
    // concurrently, so each invocation needs its own repository/index.
    let dir = std::env::temp_dir().join(format!("muse-discard-{tag}-{}-{}", std::process::id(), uuid::Uuid::new_v4().simple()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("fixture dir");
    run_git(&dir, &["init", "-q"]).expect("init");
    run_git(&dir, &["config", "user.email", "test@example.com"]).expect("config");
    run_git(&dir, &["config", "user.name", "Test"]).expect("config");
    run_git(&dir, &["config", "commit.gpgsign", "false"]).expect("config");
    let state = AppState::new();
    let id = mint_grant_id();
    state.grants.lock().unwrap().insert(id.clone(), dir.canonicalize().expect("canon"));
    (state, id, dir)
}

fn commit_all(dir: &Path, message: &str) {
    run_git(dir, &["add", "-A"]).expect("add");
    run_git(dir, &["commit", "-qm", message]).expect("commit");
}

fn review_request(scope: ReviewScope, base: Option<&str>) -> GitReviewRequest {
    GitReviewRequest { scope, base: base.map(String::from), session_id: None, snapshot_id: None }
}

#[test]
fn git_review_scopes_separate_index_and_worktree_without_writing_the_index() {
    let (_state, _grant, dir) = fixture_repo("scopes");
    std::fs::write(dir.join("a.txt"), "base\n").unwrap();
    commit_all(&dir, "base");
    std::fs::write(dir.join("a.txt"), "staged\n").unwrap();
    run_git(&dir, &["add", "a.txt"]).unwrap();
    std::fs::write(dir.join("a.txt"), "working\n").unwrap();
    std::fs::write(dir.join("new.txt"), "new text\n").unwrap();
    std::fs::write(dir.join("blob.bin"), [0, 1, 2]).unwrap();
    let index = std::fs::read(dir.join(".git/index")).unwrap();
    let staged = git_review_for(&dir, &review_request(ReviewScope::Staged, None)).unwrap();
    assert!(staged.diff.contains("-base\n+staged"));
    assert!(!staged.diff.contains("working"));
    assert_eq!(staged.files.len(), 1);
    assert_eq!(staged.files[0].path, "a.txt");
    let unstaged = git_review_for(&dir, &review_request(ReviewScope::Unstaged, None)).unwrap();
    assert!(unstaged.diff.contains("-staged\n+working"));
    assert!(unstaged.diff.contains("+new text"));
    assert!(unstaged.files.iter().any(|file| file.path == "blob.bin" && file.preview_skipped.as_deref() == Some("binary")));
    assert_eq!(std::fs::read(dir.join(".git/index")).unwrap(), index);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn git_review_staged_scope_supports_an_unborn_head() {
    let (_state, _grant, dir) = fixture_repo("staged-unborn");
    std::fs::write(dir.join("a.txt"), "staged\n").unwrap();
    run_git(&dir, &["add", "a.txt"]).unwrap();
    std::fs::write(dir.join("a.txt"), "unstaged\n").unwrap();
    let staged = git_review_for(&dir, &review_request(ReviewScope::Staged, None)).unwrap();
    assert!(staged.diff.contains("+staged"));
    assert!(!staged.diff.contains("unstaged"));
    assert_eq!(staged.files[0].status, "A");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn git_review_branch_uses_the_common_ancestor_and_only_committed_changes() {
    let (_state, _grant, dir) = fixture_repo("branch-scope");
    std::fs::write(dir.join("a.txt"), "base\n").unwrap();
    commit_all(&dir, "base");
    run_git(&dir, &["branch", "review-base"]).unwrap();
    run_git(&dir, &["checkout", "-qb", "codex/feature"]).unwrap();
    std::fs::write(dir.join("a.txt"), "committed feature\n").unwrap();
    commit_all(&dir, "feature");
    run_git(&dir, &["checkout", "-q", "review-base"]).unwrap();
    std::fs::write(dir.join("base-only.txt"), "base branch secret\n").unwrap();
    commit_all(&dir, "base diverged");
    run_git(&dir, &["checkout", "-q", "codex/feature"]).unwrap();
    std::fs::write(dir.join("a.txt"), "staged feature\n").unwrap();
    run_git(&dir, &["add", "a.txt"]).unwrap();
    std::fs::write(dir.join("a.txt"), "working feature\n").unwrap();
    std::fs::write(dir.join("untracked.txt"), "new\n").unwrap();
    let branch = git_review_for(&dir, &review_request(ReviewScope::Branch, Some("review-base"))).unwrap();
    assert!(branch.diff.contains("-base\n+committed feature"));
    assert!(!branch.diff.contains("staged feature"));
    assert!(!branch.diff.contains("working feature"));
    assert!(!branch.diff.contains("base branch secret"));
    assert_eq!(branch.files.len(), 1);
    assert!(branch.base_commit.is_some());
    assert!(branch.head_commit.is_some());
    for invalid in ["", "--output=outside.patch", "main\nHEAD", "missing-base"] {
        assert!(git_review_for(&dir, &review_request(ReviewScope::Branch, Some(invalid))).is_err());
    }
    assert!(!dir.join("outside.patch").exists());
    assert!(git_review_for(&dir, &review_request(ReviewScope::Staged, Some("HEAD"))).is_err());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn git_review_scopes_confine_nested_grants_and_cross_boundary_renames() {
    let (_state, _grant, dir) = fixture_repo("nested-scopes");
    let child = dir.join("allowed");
    std::fs::create_dir(&child).unwrap();
    std::fs::write(child.join("a.txt"), "inside\n").unwrap();
    std::fs::write(dir.join("sibling.txt"), "outside private\n").unwrap();
    commit_all(&dir, "base");
    std::fs::write(child.join("a.txt"), "inside staged\n").unwrap();
    std::fs::write(dir.join("sibling.txt"), "outside staged private\n").unwrap();
    commit_all(&dir, "committed");
    std::fs::write(child.join("a.txt"), "stage\n").unwrap();
    std::fs::write(dir.join("sibling.txt"), "outside staged\n").unwrap();
    run_git(&dir, &["add", "-A"]).unwrap();
    std::fs::write(child.join("a.txt"), "work\n").unwrap();
    std::fs::write(dir.join("sibling.txt"), "outside work\n").unwrap();
    for scope in [ReviewScope::Staged, ReviewScope::Unstaged, ReviewScope::Branch] {
        let review = git_review_for(&child, &review_request(scope, (scope == ReviewScope::Branch).then_some("HEAD~1"))).unwrap();
        assert_eq!(review.files.len(), 1);
        assert_eq!(review.files[0].path, "a.txt");
        assert!(!review.diff.contains("outside"));
        assert!(!review.diff.contains("allowed/"));
    }
    run_git(&dir, &["reset", "--hard", "HEAD"]).unwrap();
    run_git(&dir, &["mv", "allowed/a.txt", "outside-renamed.txt"]).unwrap();
    let review = git_review_for(&child, &review_request(ReviewScope::Staged, None)).unwrap();
    assert_eq!(review.files[0].status, "D");
    assert!(!review.diff.contains("outside-renamed"));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn git_review_requests_reject_unknown_scopes_and_fields() {
    for value in [json!({"scope":"commit"}), json!({"scope":"staged", "cwd":"/private"}), json!({"scope":"unstaged", "patch":"x"})] {
        assert!(serde_json::from_value::<GitReviewRequest>(value).is_err());
    }
    let mut request = review_request(ReviewScope::Staged, None);
    request.snapshot_id = Some("fake".into());
    assert!(git_review_for(Path::new("/unused"), &request).is_err());
}

#[test]
fn workspace_files_lists_repo_and_plain_trees() {
    // Repo path: tracked + untracked-not-ignored show; ignored entries don't.
    let (_state, _grant, dir) = fixture_repo("fileindex");
    std::fs::write(dir.join(".gitignore"), "ignored.log\nnode_modules/\n").expect("fixture");
    std::fs::create_dir_all(dir.join("src")).expect("fixture");
    std::fs::write(dir.join("src/main.rs"), "fn main() {}\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::write(dir.join("loose.txt"), "untracked\n").expect("fixture");
    std::fs::write(dir.join("ignored.log"), "x\n").expect("fixture");
    std::fs::create_dir_all(dir.join("node_modules/pkg")).expect("fixture");
    std::fs::write(dir.join("node_modules/pkg/index.js"), "x\n").expect("fixture");
    let listed = workspace_files_for(&dir).expect("repo index");
    assert!(listed.iter().any(|p| p == "src/main.rs"));
    assert!(listed.iter().any(|p| p == "loose.txt"), "untracked files list: {listed:?}");
    assert!(!listed.iter().any(|p| p == "ignored.log" || p.starts_with("node_modules/")), "ignored excluded: {listed:?}");
    let _ = std::fs::remove_dir_all(&dir);

    // Plain dir: bounded walk skips dependency, build, and hidden dirs.
    let plain = std::env::temp_dir().join(format!("muse-fileindex-plain-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&plain);
    std::fs::create_dir_all(plain.join("src")).expect("fixture");
    std::fs::write(plain.join("src/lib.rs"), "x\n").expect("fixture");
    std::fs::create_dir_all(plain.join("node_modules/dep")).expect("fixture");
    std::fs::write(plain.join("node_modules/dep/x.js"), "x\n").expect("fixture");
    std::fs::create_dir_all(plain.join(".cache")).expect("fixture");
    std::fs::write(plain.join(".cache/x"), "x\n").expect("fixture");
    let listed = workspace_files_for(&plain).expect("walk index");
    assert_eq!(listed, vec!["src/lib.rs".to_string()], "walk result: {listed:?}");
    let _ = std::fs::remove_dir_all(&plain);
}

#[test]
fn discard_restores_tracked_and_removes_untracked() {
    let (state, grant, dir) = fixture_repo("files");
    std::fs::write(dir.join("a.txt"), "original\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::write(dir.join("a.txt"), "edited\n").expect("edit");
    std::fs::write(dir.join("b.txt"), "staged new\n").expect("fixture");
    run_git(&dir, &["add", "b.txt"]).expect("stage");
    std::fs::write(dir.join("c.txt"), "untracked\n").expect("fixture");
    let snap = git_discard_files_inner(&state, &grant, vec!["a.txt".into(), "c.txt".into()]).expect("discard");
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).expect("read"), "original\n");
    assert!(!dir.join("c.txt").exists());
    // b.txt was not selected: still staged.
    assert!(snap.files.iter().any(|file| file.path == "b.txt"));
    // Staged-new files restore to HEAD-absent (unstaged and removed).
    let snap = git_discard_files_inner(&state, &grant, vec!["b.txt".into()]).expect("discard staged");
    assert!(!dir.join("b.txt").exists());
    assert!(!snap.dirty, "tree should be clean: {:?}", snap.files);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn discard_rejects_escapes_limits_and_unknown_grants() {
    let (state, grant, dir) = fixture_repo("escapes");
    std::fs::write(dir.join("a.txt"), "x\n").expect("fixture");
    commit_all(&dir, "one");
    for bad in ["", "/etc/passwd", "../x", "a/../../b", "..", "sub/../../evil", &"x".repeat(1025)] {
        assert!(git_discard_files_inner(&state, &grant, vec![bad.into()]).is_err(), "{bad:?} must fail");
    }
    assert!(git_discard_files_inner(&state, &grant, vec![]).is_err());
    let many: Vec<String> = (0..201).map(|n| format!("f{n}.txt")).collect();
    assert!(git_discard_files_inner(&state, &grant, many).is_err());
    assert!(git_discard_files_inner(&state, "wg-00000000000000000000000000000000", vec!["a.txt".into()]).is_err());
    assert!(git_discard_all_inner(&state, "wg-00000000000000000000000000000000").is_err());
    // Nothing was touched by the rejections.
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).expect("read"), "x\n");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn discard_symlink_inside_repo_cannot_escape() {
    let (state, grant, dir) = fixture_repo("symlink");
    let outside = std::env::temp_dir().join(format!("muse-discard-outside-{}", std::process::id()));
    std::fs::write(&outside, "precious\n").expect("fixture");
    std::os::unix::fs::symlink(&outside, dir.join("link")).expect("symlink");
    commit_all(&dir, "one");
    std::fs::write(&outside, "changed\n").expect("edit outside");
    let err = git_discard_files_inner(&state, &grant, vec!["link".into()]).unwrap_err();
    assert!(err.contains("workspace"), "{err}");
    assert_eq!(std::fs::read_to_string(&outside).expect("read"), "changed\n");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_file(&outside);
}

#[test]
fn discard_all_cleans_everything_but_ignored() {
    let (state, grant, dir) = fixture_repo("all");
    std::fs::write(dir.join(".gitignore"), "ignored.log\n").expect("fixture");
    std::fs::write(dir.join("a.txt"), "original\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::write(dir.join("a.txt"), "edited\n").expect("edit");
    std::fs::write(dir.join("b.txt"), "staged\n").expect("fixture");
    run_git(&dir, &["add", "b.txt"]).expect("stage");
    std::fs::write(dir.join("c.txt"), "untracked\n").expect("fixture");
    std::fs::write(dir.join("ignored.log"), "keep me\n").expect("fixture");
    git_discard_all_inner(&state, &grant).expect("discard all");
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).expect("read"), "original\n");
    assert!(!dir.join("b.txt").exists());
    assert!(!dir.join("c.txt").exists());
    assert_eq!(std::fs::read_to_string(dir.join("ignored.log")).expect("read"), "keep me\n");
    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");
    assert!(!snap.dirty);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn discard_handles_unborn_head() {
    let (state, grant, dir) = fixture_repo("unborn");
    std::fs::write(dir.join("new.txt"), "staged\n").expect("fixture");
    run_git(&dir, &["add", "new.txt"]).expect("stage");
    std::fs::write(dir.join("loose.txt"), "untracked\n").expect("fixture");
    let snap = git_discard_files_inner(&state, &grant, vec!["new.txt".into(), "loose.txt".into()]).expect("discard");
    assert!(!dir.join("new.txt").exists());
    assert!(!dir.join("loose.txt").exists());
    assert!(!snap.dirty);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn capping_text_never_splits_a_character() {
    // "é" is two bytes, so a cut at an odd offset lands inside it; a plain
    // `String::truncate` would panic there.
    let mut text = "é".repeat(10);
    assert!(cap_text(&mut text, 5));
    assert_eq!(text, "éé", "the cut backs up to the previous boundary");
    let mut short = "abc".to_string();
    assert!(!cap_text(&mut short, 10));
    assert_eq!(short, "abc");
}

#[test]
fn a_huge_multibyte_diff_is_cut_without_panicking() {
    let (_state, _grant, dir) = fixture_repo("huge-diff");
    std::fs::write(dir.join("big.txt"), "one\n").expect("fixture");
    commit_all(&dir, "one");
    // Well past DIFF_LIMIT, all multi-byte, so the byte cap lands mid-character.
    std::fs::write(dir.join("big.txt"), "é".repeat(DIFF_LIMIT)).expect("fixture");
    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");
    assert!(snap.truncated, "a diff past the limit must report truncation");
    assert!(snap.diff.ends_with("…truncated"), "the truncation marker is appended");
    assert!(snap.diff.len() < DIFF_LIMIT + 64, "the diff is bounded, not buffered in full");
    assert_eq!(snap.files.len(), 1);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn snapshot_reads_side_by_side_still_match_the_sequential_answer() {
    let (_state, _grant, dir) = fixture_repo("parallel-snapshot");
    std::fs::write(dir.join("a.txt"), "one\ntwo\n").expect("fixture");
    std::fs::write(dir.join("b.txt"), "keep\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").expect("fixture");
    std::fs::write(dir.join("loose.txt"), "untracked\n").expect("fixture");
    run_git(&dir, &["add", "b.txt"]).expect("stage");
    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");
    assert!(snap.dirty);
    assert!(!snap.branch.is_empty());
    let a = snap.files.iter().find(|file| file.path == "a.txt").expect("modified file listed");
    assert_eq!((a.added, a.removed), (1, 0), "numstat is joined to the right file");
    assert!(snap.files.iter().any(|file| file.path == "loose.txt" && file.status == "??"));
    assert!(snap.diff.contains("+three"), "the tracked diff is included");
    assert!(!snap.truncated);
    // An unborn branch takes the fallback reads and still answers.
    let (_s, _g, empty) = fixture_repo("parallel-unborn");
    std::fs::write(empty.join("new.txt"), "staged\n").expect("fixture");
    run_git(&empty, &["add", "new.txt"]).expect("stage");
    let unborn = git_snapshot_for(&empty.canonicalize().expect("canon")).expect("unborn snapshot");
    assert!(unborn.files.iter().any(|file| file.path == "new.txt"));
    assert!(unborn.diff.contains("+staged"));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&empty);
}

#[test]
fn bridge_script_verification_rejects_swaps() {
    assert!(verify_bridge_script(Path::new("/definitely/not/here.js")).is_err());
    let swap = std::env::temp_dir().join(format!("muse-script-swap-{}.js", std::process::id()));
    std::fs::write(&swap, b"console.log('evil')").expect("fixture");
    let err = verify_bridge_script(&swap).unwrap_err();
    assert!(err.contains("ridge script"), "{err}");
    let _ = std::fs::remove_file(&swap);
    // The worktree bundle verifies when it exists, proving the baked
    // digest tracks the packaged script.
    let dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../packages/glitter-harness/dist/index.js");
    if dist.exists() {
        assert!(verify_bridge_script(&dist).is_ok());
    }
}

#[test]
fn sidecar_name_matches_installed_bundle() {
    let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let staged = config["bundle"]["externalBin"][0].as_str().unwrap();
    let base = Path::new(staged).file_name().unwrap().to_str().unwrap();
    assert_eq!(sidecar_file_name(), base);
}

#[cfg(unix)]
#[test]
fn terminal_runs_a_shell_in_the_folder_and_ends_with_its_grant() {
    use std::sync::mpsc;
    let dir = std::env::temp_dir().join(format!("muse-terminal-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).expect("fixture");
    let root = dir.canonicalize().expect("canon");
    let mut terminals = terminal::Terminals::default();
    let (tx, rx) = mpsc::channel::<(String, Option<Vec<u8>>, Option<Option<u32>>)>();
    let open = |terminals: &mut terminal::Terminals, grant: &str| {
        let tx = tx.clone();
        terminals
            .open(grant, &root, 80, 24, move |id, event| {
                let _ = match event {
                    terminal::Event::Output(bytes) => tx.send((id.to_string(), Some(bytes), None)),
                    terminal::Event::Exit(code) => tx.send((id.to_string(), None, Some(code))),
                };
            })
            .expect("open")
    };
    let id = open(&mut terminals, "wg-a");
    assert!(terminal::valid_id(&id) && !terminal::valid_id("pt-../x") && !terminal::valid_id(""));

    // What the shell prints comes back, and it runs in the granted folder.
    terminals.write(&id, b"printf 'here:%s\\n' \"$PWD\"\n").expect("write");
    let wanted = format!("here:{}", root.display());
    let mut seen = String::new();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !seen.contains(&wanted) && Instant::now() < deadline {
        if let Ok((_, Some(bytes), _)) = rx.recv_timeout(Duration::from_millis(250)) {
            seen.push_str(&String::from_utf8_lossy(&bytes));
        }
    }
    assert!(seen.contains(&wanted), "shell output never arrived: {seen:?}");
    terminals.resize(&id, 120, 40).expect("resize");
    assert!(terminals.write(&id, &vec![b'x'; terminal::WRITE_LIMIT + 1]).is_err());

    // Revoking a grant ends its terminals and leaves the others.
    let other = open(&mut terminals, "wg-b");
    terminals.close_grants(&["wg-a".to_string()]);
    assert_eq!(terminals.len(), 1);
    assert!(terminals.write(&id, b"echo\n").is_err(), "a closed terminal takes no input");
    let ended = (0..80).any(|_| matches!(rx.recv_timeout(Duration::from_millis(250)), Ok((ref from, None, Some(_))) if from == &id));
    assert!(ended, "the closed shell reports its exit");
    terminals.write(&other, b"exit 3\n").expect("write");
    let code = (0..80).find_map(|_| match rx.recv_timeout(Duration::from_millis(250)) {
        Ok((ref from, None, Some(code))) if from == &other => Some(code),
        _ => None,
    });
    assert_eq!(code, Some(Some(3)), "a shell that exits on its own reports its code");

    // The command layer forgets a shell when it reports its exit.
    assert!(terminals.forget(&other) && !terminals.forget(&other));
    for _ in 0..terminal::MAX_TERMINALS {
        open(&mut terminals, "wg-c");
    }
    assert_eq!(terminals.len(), terminal::MAX_TERMINALS);
    let tx2 = tx.clone();
    assert!(
        terminals
            .open("wg-c", &root, 80, 24, move |_, _| {
                let _ = &tx2;
            })
            .is_err(),
        "the cap holds"
    );
    terminals.close_all();
    assert_eq!(terminals.len(), 0);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn menu_accelerators_follow_a_closed_grammar() {
    for ok in ["CmdOrCtrl+K", "CmdOrCtrl+Shift+F", "CmdOrCtrl+Shift+Alt+]", "CmdOrCtrl+Alt+A", "CmdOrCtrl+=", "CmdOrCtrl+0", "CmdOrCtrl+F12", "CmdOrCtrl+/", "CmdOrCtrl+Shift+\\"] {
        assert!(valid_accelerator(ok), "{ok}");
    }
    for bad in ["K", "Cmd+K", "CmdOrCtrl+", "CmdOrCtrl+k", "CmdOrCtrl+Alt+Shift+K", "CmdOrCtrl+F13", "CmdOrCtrl+F0", "CmdOrCtrl+Space", "CmdOrCtrl+KK", "CmdOrCtrl+Shift+Shift+K", "CmdOrCtrl+K;rm", ""]
    {
        assert!(!valid_accelerator(bad), "{bad}");
    }
}

#[test]
fn editor_choice_is_a_closed_list() {
    assert_eq!(editor_program(None), Ok(None));
    assert_eq!(editor_program(Some("default")), Ok(None));
    for id in ["vscode", "cursor", "zed", "idea"] {
        assert!(editor_program(Some(id)).expect("known editor").is_some(), "{id}");
    }
    for id in ["/bin/sh", "open -a Terminal", "Visual Studio Code", "code;rm -rf", "VSCODE"] {
        assert!(editor_program(Some(id)).is_err(), "{id}");
    }
}

#[test]
fn window_appearance_accepts_only_the_three_themes() {
    assert_eq!(window_appearance("dark"), Ok(Some(true)));
    assert_eq!(window_appearance("light"), Ok(Some(false)));
    assert_eq!(window_appearance("system"), Ok(None));
    for other in ["", "Dark", "auto", "NSAppearanceNameVibrantDark"] {
        assert!(window_appearance(other).is_err(), "{other:?} must be refused");
    }
}

#[test]
fn open_url_allows_only_remote_http() {
    assert!(url_open_allowed("https://muse.ai/docs"));
    assert!(url_open_allowed("http://localhost:3000/preview"));
    assert!(!url_open_allowed("file:///etc/passwd"));
    assert!(!url_open_allowed("muse://session/123"));
    assert!(!url_open_allowed("//evil.example/x"));
    assert!(!url_open_allowed("HTTP://example.com/"));
    assert!(!url_open_allowed("javascript:alert(1)"));
    assert!(!url_open_allowed(""));
}

#[cfg(unix)]
#[test]
fn default_open_refuses_extensionless_executables() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!("muse-open-guard-{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("fixture dir");
    // An extensionless shell script and an extensionless "binary" both run
    // under the OS default open when their execute bits are set.
    for name in ["runme", "payload"] {
        let file = dir.join(name);
        std::fs::write(&file, b"#!/bin/sh\necho hi\n").expect("fixture file");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        assert!(default_open_would_execute(&file), "+x {name} must be refused");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).expect("chmod");
        assert!(!default_open_would_execute(&file), "non-executable {name} may open");
    }
    // Directories carry search bits yet only reveal in a file manager.
    assert!(!default_open_would_execute(&dir), "directories are not executables");
    // Listed extensions refuse even without the bit — which extension is
    // listed is platform-specific, so the test takes the list's own word.
    for ext in EXECUTABLE_EXTENSIONS {
        let listed = dir.join(format!("tool.{}", ext.to_ascii_uppercase()));
        std::fs::write(&listed, b"echo hi\n").expect("fixture file");
        assert!(default_open_would_execute(&listed), ".{ext} must be refused");
    }
    // L9: a `.terminal` file runs its CommandString when Terminal opens it.
    assert!(EXECUTABLE_EXTENSIONS.contains(&"terminal") && EXECUTABLE_EXTENSIONS.contains(&"fileloc"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn persisted_log_details_fail_closed_on_secret_markers() {
    assert_eq!(redact_log_detail(r#"{"apiKey":"secret"}"#), "[redacted sensitive fields]");
    assert_eq!(redact_log_detail("host stopped unexpectedly"), "host stopped unexpectedly");
    assert!(!redact_log_detail(&"x".repeat(9_000)).len() > 8_000);
}

#[test]
fn native_diagnostics_suppress_credentials_and_multiline_keys() {
    for text in [
        "Authorization: Bearer CANARY-BEARER",
        "Basic CANARY-BASIC",
        "https://user:CANARY-URL@example.invalid/path",
        "client_secret=CANARY-SECRET",
        "cookie=CANARY-COOKIE",
        "sk-CANARY-PROVIDER",
        "https://auth.invalid/?code=CANARY-CODE",
    ] {
        assert!(!redact_log_detail(text).contains("CANARY"));
    }
    let mut private_key = false;
    assert!(redact_stderr_line("-----BEGIN RSA PRIVATE KEY-----", &mut private_key).is_some());
    assert!(redact_stderr_line("CANARY-BODY", &mut private_key).is_none());
    assert!(redact_stderr_line("-----END RSA PRIVATE KEY-----", &mut private_key).is_none());
    assert_eq!(redact_stderr_line("connected", &mut private_key).as_deref(), Some("connected"));
    assert!(!redact_stderr_line("CANARY-PREFIX [truncated]", &mut private_key).unwrap().contains("CANARY"));
}

#[test]
fn log_tail_returns_empty_when_the_log_is_missing() {
    let dir = LogTestDir::new("tail-missing");
    assert!(log_tail(&dir.file("missing.log"), 200, 64 * 1024).expect("tail missing log").is_empty());
}

#[test]
fn log_tail_returns_all_lines_from_a_small_file() {
    let dir = LogTestDir::new("tail-small");
    let path = dir.file("glitter.log");
    std::fs::write(&path, "first\nsecond\nthird\n").expect("write log");

    assert_eq!(log_tail(&path, 200, 64 * 1024).expect("read log"), vec!["first".to_string(), "second".to_string(), "third".to_string()]);
}

#[test]
fn log_tail_drops_a_partial_first_line_after_seeking_to_the_window() {
    let dir = LogTestDir::new("tail-window");
    let path = dir.file("glitter.log");
    let contents = format!("{}\nkept-one\nkept-two\n", "x".repeat(20));
    std::fs::write(&path, contents).expect("write log");

    assert_eq!(log_tail(&path, 200, 20).expect("read log"), vec!["kept-one".to_string(), "kept-two".to_string()]);
}

#[test]
fn log_tail_keeps_only_the_most_recent_lines() {
    let dir = LogTestDir::new("tail-limit");
    let path = dir.file("glitter.log");
    std::fs::write(&path, "one\ntwo\nthree\nfour\n").expect("write log");

    assert_eq!(log_tail(&path, 2, 64 * 1024).expect("read log"), vec!["three".to_string(), "four".to_string()]);
}

#[test]
fn log_tail_redacts_secret_canaries() {
    let dir = LogTestDir::new("tail-redaction");
    let path = dir.file("glitter.log");
    std::fs::write(&path, "approval stripe sk_live_CANARYabcdefghijklmnop\n").expect("write log");

    assert_eq!(log_tail(&path, 200, 64 * 1024).expect("read log"), vec!["[redacted sensitive fields]".to_string()]);
}

#[test]
fn unlabelled_credential_formats_redact_without_a_label() {
    for text in [
        "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c end",
        "aws AKIAIOSFODNN7EXAMPLE seen",
        "temp ASIAIOSFODNN7EXAMPLE seen",
        "slack xoxb-1234567890-CANARYTOKENabcd",
        "npm npm_aB1aB1aB1aB1aB1aB1aB1aB1aB1aB1aB1aB1 token",
        "google AIzaSySySySySySySySySySySySySySySySySy1 key",
        "stripe sk_live_CANARYabcdefghijklmnop",
        "sendgrid SG.xxxxxxxxxxxxxxxxxxxxxx.YYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYY tail",
        "age AGE-SECRET-KEY-1qqpqaze9canary9x8gf2tvdw0s3jn54khce6mua7l",
        "shopify shpat_cafecafecafecafecafecafecafecafe",
        "linear lin_api_CANARYabcdefghijklmnopqrstuvwx",
        "gitlab glpat-CANARYabcdefghijklmnop",
        "pypi pypi-CANARYabcdefghijklmnop",
        "doppler dp.pt.CANARYabcdefghijklmnopqrstuvwx",
    ] {
        assert_eq!(redact_log_detail(text), "[redacted sensitive fields]", "{text}");
    }
}

#[test]
fn entropy_runs_redact_but_hashes_and_ids_stay_visible() {
    assert_eq!(redact_log_detail("session Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1Ab1"), "[redacted sensitive fields]");
    assert_eq!(redact_log_detail("commit 54d702f8a1b2c3d4e5f60718293a4b5c6d7e8f9a"), "commit 54d702f8a1b2c3d4e5f60718293a4b5c6d7e8f9a");
    assert_eq!(redact_log_detail("session 3f8a2b1c-9d4e-4f5a-8b6c-7d8e9f0a1b2c"), "session 3f8a2b1c-9d4e-4f5a-8b6c-7d8e9f0a1b2c");
}

#[test]
fn ipc_body_budget_rejects_oversized_trees_before_dto() {
    use tauri::ipc::InvokeBody;
    let under = json!({ "method": "sendTurn", "text": "x".repeat(1_000_000), "images": ["a".repeat(32 * 1024 * 1024)] });
    assert!(!ipc_body_oversized(&InvokeBody::Json(under)));
    assert!(ipc_body_oversized(&InvokeBody::Json(json!({ "blob": "x".repeat(IPC_BODY_LIMIT + 1) }))));
    assert!(ipc_body_oversized(&InvokeBody::Json(json!({ ("k".repeat(IPC_BODY_LIMIT)): true }))));
    assert!(ipc_body_oversized(&InvokeBody::Raw(vec![0u8; IPC_BODY_LIMIT + 1])));
    // Wide-but-small and deep structures stay under the node cap.
    let wide: Value = (0..100_000).map(|i| json!({ "k": i })).collect();
    assert!(!ipc_body_oversized(&InvokeBody::Json(wide)));
    let mut deep = json!(1);
    for _ in 0..512 {
        deep = json!([deep]);
    }
    assert!(!ipc_body_oversized(&InvokeBody::Json(deep)));
    // Node-count abuse still fails closed.
    let swarm: Value = (0..IPC_NODE_LIMIT + 1).map(|_| json!(0)).collect();
    assert!(ipc_body_oversized(&InvokeBody::Json(swarm)));
}

#[test]
fn porcelain_z_skips_rename_sources() {
    let raw = " M src/a.rs\0R  new name.rs\0old name.rs\0?? notes.txt\0";
    let files = parse_porcelain_z(raw);
    // Both XY columns are kept verbatim — " M" is unstaged, "M " staged.
    assert_eq!(files, vec![("src/a.rs".to_string(), " M".to_string()), ("new name.rs".to_string(), "R ".to_string()), ("notes.txt".to_string(), "??".to_string()),]);
}

#[test]
fn numstat_z_maps_renames_to_new_path() {
    let raw = "12\t3\0plain.txt\0renamed file.txt\0";
    let counts = parse_numstat_z(raw);
    assert_eq!(counts.get("renamed file.txt").copied(), Some((12, 3)));
}

#[test]
fn drop_media_type_matches_client_table() {
    assert_eq!(drop_media_type(Path::new("shot.PNG")), Some("image/png"));
    assert_eq!(drop_media_type(Path::new("photo.jpeg")), Some("image/jpeg"));
    assert_eq!(drop_media_type(Path::new("anim.gif")), Some("image/gif"));
    assert_eq!(drop_media_type(Path::new("pic.webp")), Some("image/webp"));
    assert_eq!(drop_media_type(Path::new("icon.svg")), Some("image/svg+xml"));
    assert_eq!(drop_media_type(Path::new("scan.tiff")), Some("image/tiff"));
    assert_eq!(drop_media_type(Path::new("live.heic")), Some("image/heic"));
    assert_eq!(drop_media_type(Path::new("notes.txt")), None);
    assert_eq!(drop_media_type(Path::new("Makefile")), None);
    assert_eq!(drop_media_type(Path::new("archive.tar.gz")), None);
}

#[test]
fn read_dropped_files_reports_dirs_and_missing_paths() {
    let dir = std::env::temp_dir().join("muse-drop-test");
    let _ = std::fs::create_dir_all(&dir);
    let missing = dir.join("gone.png");
    let _ = std::fs::remove_file(&missing);
    let files = inspect_dropped_files(vec![dir.to_string_lossy().into_owned(), missing.to_string_lossy().into_owned()]).expect("drop read");
    assert_eq!(files.len(), 2);
    assert!(files[0].is_dir);
    assert!(files[0].error.is_none());
    assert!(files[1].error.is_some());
    assert!(files[1].base64_data.is_none());
}

#[test]
fn read_dropped_files_inlines_small_images() {
    let dir = std::env::temp_dir().join("muse-drop-test");
    let _ = std::fs::create_dir_all(&dir);
    let image = dir.join("tiny.png");
    std::fs::write(&image, [0x89, b'P', b'N', b'G']).expect("write fixture");
    let files = inspect_dropped_files(vec![image.to_string_lossy().into_owned()]).expect("drop read");
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].media_type.as_deref(), Some("image/png"));
    assert!(files[0].base64_data.is_some());
    assert!(files[0].error.is_none());
    let _ = std::fs::remove_file(&image);
}

#[test]
fn read_dropped_files_caps_batch_size() {
    let paths: Vec<String> = (0..DROP_FILE_LIMIT + 5).map(|n| format!("/definitely/missing/file-{n}.txt")).collect();
    let files = inspect_dropped_files(paths).expect("drop read");
    assert_eq!(files.len(), DROP_FILE_LIMIT);
}

#[test]
fn grant_ids_are_valid_and_unique() {
    let ids: Vec<String> = (0..500).map(|_| mint_grant_id()).collect();
    assert!(ids.iter().all(|id| valid_grant_id(id)));
    let unique: HashSet<&str> = ids.iter().map(String::as_str).collect();
    assert_eq!(unique.len(), ids.len());
    assert!(!valid_grant_id("wg-short"));
    assert!(!valid_grant_id("wg-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"));
    assert!(!valid_grant_id(""));
    assert!(!valid_session_id(""));
    assert!(!valid_session_id("has space"));
    assert!(!valid_session_id(&"x".repeat(513)));
    assert!(valid_session_id("01a0bcbb-8b53-7df0-8a17-08a6702c9d68"));
    assert!(harness_session_log_file(Path::new("/data"), "h-thread-123").unwrap().ends_with("harness/sessions/h-thread-123.jsonl"));
    assert!(harness_session_log_file(Path::new("/data"), "../h-thread-123").is_err());
    assert!(harness_session_log_file(Path::new("/data"), "muse-thread-123").is_err());
}

#[test]
fn grants_serialize_and_drop_stale_entries() {
    let dir = std::env::temp_dir().join(format!("muse-grants-test-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let live = dir.join("live");
    let _ = std::fs::create_dir_all(&live);
    let mut grants = HashMap::new();
    grants.insert(mint_grant_id(), live.canonicalize().unwrap());
    let loaded = parse_grants(&render_grants(&grants).expect("render"));
    assert_eq!(loaded.len(), 1);
    // Stale roots and malformed ids fail closed on load.
    let mut tampered = grants.clone();
    tampered.insert(mint_grant_id(), dir.join("deleted-folder"));
    tampered.insert("not-an-id".into(), live.canonicalize().unwrap());
    let reloaded = parse_grants(&render_grants(&tampered).expect("render"));
    assert_eq!(reloaded.len(), 1);
    assert!(parse_grants("not json").is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn grant_containment_checks_escape() {
    let dir = std::env::temp_dir().join(format!("muse-grant-path-{}", std::process::id()));
    let child = dir.join("repo");
    let _ = std::fs::create_dir_all(&child);
    let state = AppState::new();
    let id = mint_grant_id();
    state.grants.lock().unwrap().insert(id.clone(), dir.canonicalize().unwrap());
    assert!(path_within_grant(&state, &id, &child).unwrap());
    assert!(path_within_grant(&state, &id, &dir).unwrap());
    assert!(!path_within_grant(&state, &id, Path::new("/definitely/not/granted")).unwrap());
    assert!(path_within_grant(&state, "wg-00000000000000000000000000000000", &child).is_err());
    assert!(grant_root(&state, "wg-00000000000000000000000000000000").is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_huge_agents_md_is_read_only_up_to_the_preview_limit() {
    // The trust preview shows 2000 characters of AGENTS.md. Reading the whole
    // file let a symlink to /dev/zero — or a merely enormous file — allocate
    // until the process aborted, from a folder the user had just opened.
    let dir = std::env::temp_dir().join(format!("muse-rules-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // A regular file far past the ceiling, written sparsely where possible.
    let body = "a".repeat((RULES_PREVIEW_LIMIT as usize) * 4);
    std::fs::write(dir.join("AGENTS.md"), &body).unwrap();
    let preview = read_rules_preview(&dir).expect("regular rules file");
    assert_eq!(preview.excerpt.chars().count(), 2000, "the preview stops at the character ceiling");
    assert!(preview.truncated, "the UI must be told the excerpt is partial");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn agents_md_symlink_outside_the_workspace_is_not_previewed() {
    let dir = std::env::temp_dir().join(format!("muse-rules-link-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let root = dir.join("repo");
    std::fs::create_dir_all(&root).unwrap();
    let outside = dir.join("outside.txt");
    std::fs::write(&outside, b"private rules").unwrap();
    std::os::unix::fs::symlink(&outside, root.join("AGENTS.md")).unwrap();
    assert!(read_rules_preview(&root).is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn containment_rejects_sibling_prefix_and_symlink_escape() {
    let dir = std::env::temp_dir().join(format!("muse-grant-sib-{}", std::process::id()));
    let root = dir.join("repo");
    let sibling = dir.join("repo-evil");
    let _ = std::fs::create_dir_all(&root);
    let _ = std::fs::create_dir_all(&sibling);
    let state = AppState::new();
    let id = mint_grant_id();
    state.grants.lock().unwrap().insert(id.clone(), root.canonicalize().unwrap());
    // String-prefix sibling shares characters but no path components.
    assert!(!path_within_grant(&state, &id, &sibling).unwrap());
    // A symlink inside the grant pointing out resolves outside.
    #[cfg(unix)]
    {
        let outside = dir.join("outside");
        let _ = std::fs::create_dir_all(&outside);
        std::fs::write(outside.join("secret.txt"), b"nope").expect("fixture");
        let link = root.join("escape");
        let _ = std::os::unix::fs::symlink(&outside, &link);
        assert!(!path_within_grant(&state, &id, &link.join("secret.txt")).unwrap());
        // .. segments that stay inside still verify.
        let sub = root.join("sub");
        let _ = std::fs::create_dir_all(&sub);
        assert!(path_within_grant(&state, &id, &sub.join("..")).unwrap());
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn revocation_drops_sessions_and_approvals() {
    let state = AppState::new();
    state.sessions.lock().unwrap().insert("s-keep".into(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into());
    state.sessions.lock().unwrap().insert("s-drop".into(), "wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into());
    state.approvals.lock().unwrap().insert("a-drop".into(), ("s-drop".into(), "wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into()));
    state.approvals.lock().unwrap().insert("a-keep".into(), ("s-keep".into(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()));
    drop_grant_bindings(&state, "wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    let sessions = state.sessions.lock().unwrap();
    assert!(sessions.contains_key("s-keep"));
    assert!(!sessions.contains_key("s-drop"));
    drop(sessions);
    let approvals = state.approvals.lock().unwrap();
    assert!(approvals.contains_key("a-keep"));
    assert!(!approvals.contains_key("a-drop"));
}

#[test]
fn approval_events_track_ownership_and_prune() {
    let state = AppState::new();
    state.sessions.lock().unwrap().insert("s-1".into(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into());
    // Unbound sessions never record approvals.
    snoop_bridge_event(&state, &json!({ "type": "event", "event": "approval", "payload": { "approvalId": "a-x", "sessionId": "s-ghost" } }));
    assert!(state.approvals.lock().unwrap().is_empty());
    // Bound sessions record; resolution prunes.
    snoop_bridge_event(&state, &json!({ "type": "event", "event": "approval", "payload": { "approvalId": "a-1", "sessionId": "s-1" } }));
    assert_eq!(state.approvals.lock().unwrap().get("a-1"), Some(&("s-1".to_string(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string())));
    snoop_bridge_event(&state, &json!({ "type": "event", "event": "approvalResolved", "payload": { "approvalId": "a-1", "sessionId": "s-1" } }));
    assert!(state.approvals.lock().unwrap().is_empty());
    // Turn end prunes the whole session; host death clears everything.
    snoop_bridge_event(&state, &json!({ "type": "event", "event": "approval", "payload": { "approvalId": "a-2", "sessionId": "s-1" } }));
    snoop_bridge_event(&state, &json!({ "type": "event", "event": "turnCompleted", "payload": { "sessionId": "s-1", "turnId": "t" } }));
    assert!(state.approvals.lock().unwrap().is_empty());
    snoop_bridge_event(&state, &json!({ "type": "event", "event": "approval", "payload": { "approvalId": "a-3", "sessionId": "s-1" } }));
    snoop_bridge_event(&state, &json!({ "type": "event", "event": "hostExit", "payload": {} }));
    assert!(state.approvals.lock().unwrap().is_empty());
    // Malformed events never panic.
    snoop_bridge_event(&state, &json!({ "type": "event" }));
    snoop_bridge_event(&state, &json!({ "id": "x", "ok": true }));
}

#[test]
fn duplicate_in_flight_ids_are_rejected() {
    let state = AppState::new();
    assert!(track_pending(&state, "dup", "listSessions", None).is_ok());
    assert!(track_pending(&state, "dup", "startSession", None).is_err());
}

#[test]
fn the_session_binding_table_is_capped() {
    // `listSessions` is repeatable and a renderer can page it for the whole
    // app lifetime, so the binding table needs the same ceiling `pending` has.
    // Bindings are re-learned on the next listing, so dropping the oldest is safe.
    let state = AppState::new();
    for index in 0..(MAX_SESSION_BINDINGS + 50) {
        bind_sessions(&state, vec![format!("s-{index}")], "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    }
    let sessions = state.sessions.lock().unwrap();
    assert_eq!(sessions.len(), MAX_SESSION_BINDINGS);
    assert!(!sessions.contains_key("s-0"), "oldest binding is evicted first");
    assert!(!sessions.contains_key("s-49"), "first 50 bindings are evicted");
    assert!(sessions.contains_key("s-50"), "51st binding is kept");
    assert!(sessions.contains_key(&format!("s-{}", MAX_SESSION_BINDINGS + 49)), "newest binding is never evicted by its own insert");
}

#[test]
fn the_security_audit_log_refuses_forged_columns() {
    // The log is TSV. A renderer-chosen id carrying a tab must not be able
    // to append columns to an approval decision.
    let safe = redact_log_detail("approval a-1\tchoice\tfake").replace(['\n', '\r', '\t'], " ").chars().map(|ch| if ch.is_control() { ' ' } else { ch }).collect::<String>();
    assert!(!safe.contains('\t'), "tabs must not survive into the audit log");
    assert!(!safe.contains('\n'));
    assert!(safe.starts_with("approval a-1 choice fake"));
}

#[test]
fn rotate_if_large_rotates_at_limit_but_not_below_it() {
    let dir = LogTestDir::new("rotate");
    let path = dir.file("glitter.log");
    let previous = dir.file("glitter.previous.log");

    std::fs::write(&path, b"12345678").expect("write log");
    rotate_if_large(&path, 8).expect("rotate at limit");
    assert_eq!(std::fs::read(&previous).expect("read rotated log"), b"12345678");
    assert!(!path.exists());

    std::fs::remove_file(&previous).expect("remove rotated log");
    std::fs::write(&path, b"1234567").expect("write small log");
    rotate_if_large(&path, 8).expect("keep log below limit");
    assert_eq!(std::fs::read(&path).expect("read small log"), b"1234567");
    assert!(!previous.exists());
}

#[test]
fn append_audit_line_rotates_and_writes_one_redacted_tsv_line() {
    let dir = LogTestDir::new("audit");
    let path = dir.file("security-audit.log");
    let previous = dir.file("security-audit.previous.log");

    std::fs::write(&path, vec![b'x'; APP_LOG_LIMIT as usize + 1]).expect("write large audit log");
    append_audit_line(&path, "approval\tstripe sk_live_CANARYabcdefghijklmnop\nforged").expect("append audit line");

    let old = std::fs::read(&previous).expect("read rotated audit log");
    assert_eq!(old.len(), APP_LOG_LIMIT as usize + 1);
    let contents = std::fs::read_to_string(&path).expect("read audit line");
    assert_eq!(contents.lines().count(), 1);
    assert_eq!(contents.split('\t').count(), 2);
    assert!(contents.ends_with("\t[redacted sensitive fields]\n"));
    assert!(!contents.contains("CANARY"));
    assert!(!contents.contains("forged"));
}

#[test]
fn append_audit_line_bounds_a_single_line_past_the_rotation_limit() {
    let dir = LogTestDir::new("audit-bound");
    let path = dir.file("security-audit.log");
    let huge = "x".repeat(4 * 1024 * 1024);
    append_audit_line(&path, &huge).expect("append oversized audit line");
    let contents = std::fs::read_to_string(&path).expect("read bounded audit log");
    assert!(contents.len() <= 8_192 + 32, "one line is bounded: {} bytes", contents.len());
    assert_eq!(contents.lines().count(), 1);
}

#[test]
fn concurrent_app_log_writes_are_complete_tsv_lines() {
    let dir = LogTestDir::new("concurrent");
    let path = dir.file("glitter.log");

    std::thread::scope(|scope| {
        for worker in 0..8 {
            let path = &path;
            scope.spawn(move || {
                for line in 0..200 {
                    append_log_line(path, "info", "test.concurrent", &format!("{worker}-{line}")).expect("append app log");
                }
            });
        }
    });

    let contents = std::fs::read_to_string(&path).expect("read concurrent log");
    let lines: Vec<&str> = contents.lines().collect();
    assert_eq!(lines.len(), 1600);
    for line in lines {
        let fields: Vec<&str> = line.split('\t').collect();
        assert_eq!(fields.len(), 4);
        assert!(fields[0].parse::<u128>().is_ok());
        assert_eq!(fields[1], "info");
        assert_eq!(fields[2], "test.concurrent");
    }
}

#[test]
fn grant_ids_are_never_logged_whole() {
    // A grant id is a capability handle: anything reading the system log
    // must not be able to harvest a working one.
    let id = "wg-1234567890abcdef1234567890abcdef123";
    assert_eq!(grant_tag(id), "wg-123456789");
    assert!(grant_tag(id).len() < id.len());
}

#[test]
fn the_pending_table_is_actually_capped() {
    let state = AppState::new();
    for index in 0..MAX_PENDING_CALLS {
        track_pending(&state, &format!("call-{index}"), "listSessions", None).expect("track");
    }
    // The table is full with fresh entries: more calls are refused.
    assert!(track_pending(&state, "call-extra", "listSessions", None).is_err());
}

#[test]
fn fork_responses_bind_to_the_source_grant() {
    let state = AppState::new();
    let grant = mint_grant_id();
    state.grants.lock().unwrap().insert(grant.clone(), PathBuf::from("/tmp"));
    state.sessions.lock().unwrap().insert("s-src".into(), grant.clone());
    assert!(binds_sessions("forkSession"), "a fork's response must be tracked so its id gets bound");
    track_pending(&state, "call-fork", "forkSession", Some(grant.clone())).expect("track");
    snoop_bridge_response(&state, &json!({ "id": "call-fork", "ok": true, "result": { "sessionId": "s-fork" } }));
    assert_eq!(state.sessions.lock().unwrap().get("s-fork"), Some(&grant));
}

#[test]
fn close_session_is_a_known_session_scoped_verb() {
    // Every bridge verb needs an allowlist entry and a typed DTO; a
    // session-scoped one must also be bound to a live grant before it
    // reaches the bridge, or a renderer could close another workspace's
    // session.
    assert!(BRIDGE_METHODS.contains(&"closeSession"));
    assert!(BRIDGE_METHODS.contains(&"deleteSession"));
    assert!(BRIDGE_METHODS.contains(&"exportSession"));
    assert!(BRIDGE_METHODS.contains(&"sessionHistory"));
    assert!(BRIDGE_METHODS.contains(&"forkSession"));
    let state = AppState::new();
    let id = mint_grant_id();
    state.grants.lock().unwrap().insert(id.clone(), PathBuf::from("/tmp"));
    if let Ok(mut sessions) = state.sessions.lock() {
        sessions.insert("s-live".into(), id.clone());
    }
    assert!(require_session(&state, "s-live").is_ok());
    assert!(require_session(&state, "s-ghost").is_err());
}

#[test]
fn unbound_sessions_are_rejected() {
    let state = AppState::new();
    assert!(require_session(&state, "nope-missing").is_err());
    assert!(require_session(&state, "").is_err());
    state.sessions.lock().unwrap().insert("s-bound".into(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into());
    assert!(require_session(&state, "s-bound").is_ok());
}

#[test]
fn bridge_responses_bind_sessions_to_the_calling_grant() {
    let state = AppState::new();
    let grant = mint_grant_id();
    state.grants.lock().unwrap().insert(grant.clone(), PathBuf::from("/tmp"));
    track_pending(&state, "call-1", "startSession", Some(grant.clone())).expect("track");
    track_pending(&state, "call-2", "listSessions", Some(grant.clone())).expect("track");
    snoop_bridge_response(&state, &json!({ "id": "call-1", "ok": true, "result": { "sessionId": "s-new" } }));
    snoop_bridge_response(&state, &json!({ "id": "call-2", "ok": true, "result": { "sessions": [{ "sessionId": "s-a" }, { "sessionId": "s-b" }] } }));
    let sessions = state.sessions.lock().unwrap();
    assert_eq!(sessions.get("s-new"), Some(&grant));
    assert_eq!(sessions.get("s-a"), Some(&grant));
    assert_eq!(sessions.get("s-b"), Some(&grant));
    assert!(state.pending.lock().unwrap().is_empty(), "attribution is single-shot");
}

#[test]
fn list_sessions_rows_from_another_workspace_do_not_bind() {
    let state = AppState::new();
    let grant = mint_grant_id();
    let scratch = std::env::temp_dir().join(format!("muse-snoop-{}", std::process::id()));
    let mine = scratch.join("mine");
    let other = scratch.join("other");
    std::fs::create_dir_all(&mine).unwrap();
    std::fs::create_dir_all(&other).unwrap();
    let mine_canon = mine.canonicalize().unwrap();
    let other_canon = other.canonicalize().unwrap();
    state.grants.lock().unwrap().insert(grant.clone(), mine_canon.clone());
    track_pending(&state, "call-x", "listSessions", Some(grant.clone())).expect("track");
    snoop_bridge_response(
        &state,
        &json!({
            "id": "call-x", "ok": true,
            "result": { "sessions": [
                { "sessionId": "s-in", "workspaceRoot": mine_canon.to_string_lossy() },
                { "sessionId": "s-out", "workspaceRoot": other_canon.to_string_lossy() },
                { "sessionId": "s-plain" }
            ] }
        }),
    );
    let sessions = state.sessions.lock().unwrap();
    assert_eq!(sessions.get("s-in"), Some(&grant), "a row naming this workspace binds");
    assert!(sessions.get("s-out").is_none(), "a row naming a foreign workspace never binds");
    assert_eq!(sessions.get("s-plain"), Some(&grant), "a row without a workspace binds to the listing's grant");
    let _ = std::fs::remove_dir_all(&scratch);
}

#[test]
fn snoop_binds_nothing_without_attribution_or_on_failure() {
    let state = AppState::new();
    let grant = mint_grant_id();
    state.grants.lock().unwrap().insert(grant.clone(), PathBuf::from("/tmp"));
    // Unknown call id: no binding.
    snoop_bridge_response(&state, &json!({ "id": "ghost", "ok": true, "result": { "sessionId": "s-ghost" } }));
    // Failed call: no binding.
    track_pending(&state, "call-9", "startSession", Some(grant.clone())).expect("track");
    snoop_bridge_response(&state, &json!({ "id": "call-9", "ok": false, "error": "denied" }));
    // Grant revoked before the response landed: no binding.
    track_pending(&state, "call-10", "startSession", Some("wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into())).expect("track");
    snoop_bridge_response(&state, &json!({ "id": "call-10", "ok": true, "result": { "sessionId": "s-revoked" } }));
    // Malformed lines never panic and bind nothing.
    snoop_bridge_response(&state, &json!({ "type": "event" }));
    snoop_bridge_response(&state, &json!({ "id": "call-9" }));
    assert!(state.sessions.lock().unwrap().is_empty());
}

/// How long the e2e test waits for its real bridge process. It returns as
/// soon as the condition holds; the limit only has to cover a cold Node
/// start on a busy CI runner, which took longer than 5 seconds there.
const E2E_WAIT_MS: u64 = 30_000;

fn wait_until(mut check: impl FnMut() -> bool, ms: u64) -> bool {
    let started = Instant::now();
    while started.elapsed() < Duration::from_millis(ms) {
        if check() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    check()
}

/// Native-shell e2e through `mock_app` + a real spawned bridge process
/// (tests/fixtures/stub-bridge.mjs): the grant → session → approval →
/// export → relaunch → crash-recovery flow the packaged app runs, minus
/// the dialog gestures themselves. Skips when Node is absent.
#[cfg(unix)]
#[test]
fn bounded_timeout_kills_descendants_that_ignore_term() {
    let dir = std::env::temp_dir().join(format!("muse-bounded-tree-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let pid_file = dir.join("pid");
    let ready_file = dir.join("ready");
    let script = r#"
/bin/sh -c 'trap "" TERM; echo $$ > "$1"; while :; do sleep 1; done' sh "$1" &
trap 'exit 0' TERM
echo ready > "$2"
while :; do sleep 1; done
"#;
    let mut cmd = std::process::Command::new("/bin/sh");
    cmd.arg("-c").arg(script).arg("sh").arg(&pid_file).arg(&ready_file);
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(run_bounded(cmd, "fixture", Duration::from_millis(1000)));
    });
    for _ in 0..100 {
        if ready_file.exists() && pid_file.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let outcome = rx.recv_timeout(Duration::from_secs(8));
    let pid = std::fs::read_to_string(&pid_file).expect("grandchild pid").trim().to_string();
    let mut dead = false;
    for _ in 0..60 {
        if !std::process::Command::new("kill").args(["-0", &pid]).output().is_ok_and(|output| output.status.success()) {
            dead = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = std::process::Command::new("kill").args(["-KILL", &pid]).output();
    let _ = std::fs::remove_dir_all(&dir);
    let error = outcome.expect("bounded command returned").expect_err("the command times out");
    assert!(error.contains("took too long"), "{error}");
    assert!(dead, "the stubborn descendant survived the timeout cleanup");
}

#[test]
fn native_shell_e2e_grant_session_approval_relaunch() {
    if which::which("node").is_err() {
        eprintln!("skipping native e2e: node is not on PATH");
        return;
    }
    let pid = std::process::id();
    // Grants must never touch the user's real keyring entry in tests.
    let grants_account = format!("e2e-grants-{pid}");
    std::env::set_var("GLITTER_TEST_GRANTS_ACCOUNT", &grants_account);
    // Non-temp scratch dirs: exec validation rejects /tmp, and grant roots
    // must exist on disk.
    let scratch = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("e2e-{pid}"));
    let workspace = scratch.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    // The fixture lives under this checkout's ignored target directory.
    // Give it its own repo so its files use normal workspace ignore rules.
    run_git(&workspace, &["init"]).unwrap();
    let stub = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../tests/fixtures/stub-bridge.mjs").canonicalize().unwrap();
    std::env::set_var("GLITTER_BRIDGE_SCRIPT", &stub);

    use tauri::Listener;
    let app = tauri::test::mock_app();
    let initial = AppState::new();
    initial.snapshots.lock().unwrap().open(scratch.join("snapshots")).unwrap();
    app.manage(initial);
    let handle = app.handle().clone();
    // The reader thread forwards every bridge line as a `bridge-line`
    // event; capture them to assert the response round-trip, not just
    // the request write.
    let lines = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = lines.clone();
    app.listen("bridge-line", move |event| {
        sink.lock().unwrap().push(event.payload().to_string());
    });
    let call = |id: &str, method: &str, params: Value| tauri::async_runtime::block_on(bridge_request(handle.clone(), id.to_string(), method.to_string(), params));
    let response_for = |lines: &Mutex<Vec<String>>, id: &str| -> Option<Value> {
        lines.lock().unwrap().iter().find_map(|line| {
            let value: Value = serde_json::from_str(line).ok()?;
            (value.get("id").and_then(Value::as_str) == Some(id)).then_some(value)
        })
    };

    // Grant minting: dedupe by canonical root; persisted via the test account.
    let canon = workspace.canonicalize().unwrap();
    let state = app.state::<AppState>();
    let grant = mint_grant(&state, canon.clone()).unwrap();
    let again = mint_grant(&state, canon.clone()).unwrap();
    assert_eq!(grant.grant_id, again.grant_id, "re-picking a root returns its grant");

    assert!(call("rules-ungranted", "harnessRules", json!({ "agentId": "harness", "grantId": "missing", "rules": [] })).is_err());
    assert!(call("rules-root", "harnessRules", json!({ "agentId": "harness", "workspaceRoot": "/etc", "rules": [] })).is_err());
    call("rules-scoped", "harnessRules", json!({ "agentId": "harness", "grantId": grant.grant_id, "rules": [{ "effect": "deny", "rule": "Edit(local.txt)" }] })).unwrap();
    assert!(wait_until(|| response_for(&lines, "rules-scoped").is_some(), E2E_WAIT_MS));
    assert_eq!(response_for(&lines, "rules-scoped").unwrap()["result"]["workspaceRoot"], canon.to_string_lossy().to_string());

    // A session call without a grant id is refused before the bridge.
    assert!(call("n0", "startSession", json!({})).is_err());

    // The grant-bound call injects workspaceRoot natively (the stub refuses
    // otherwise) and the response binds session -> grant via the snoop.
    call("r1", "startSession", json!({ "grantId": grant.grant_id })).unwrap();
    assert!(wait_until(|| state.sessions.lock().unwrap().get("s-1") == Some(&grant.grant_id), E2E_WAIT_MS), "session did not bind to the grant");
    assert!(wait_until(|| response_for(&lines, "r1").is_some(), E2E_WAIT_MS), "start response never arrived");
    assert_eq!(response_for(&lines, "r1").unwrap()["result"]["permissionWorkspaceRoot"], canon.to_string_lossy().to_string());

    // Export only follows a bound session, and native code supplies its root.
    assert!(call("export-nope", "exportSession", json!({ "sessionId": "s-nope" })).is_err());
    assert!(call("export-root", "exportSession", json!({ "sessionId": "s-1", "workspaceRoot": "/etc" })).is_err());
    call("export-ok", "exportSession", json!({ "sessionId": "s-1" })).unwrap();
    assert!(wait_until(|| response_for(&lines, "export-ok").is_some(), E2E_WAIT_MS), "export response never arrived");
    assert_eq!(response_for(&lines, "export-ok").unwrap()["result"]["workspaceRoot"], canon.to_string_lossy().to_string());

    // The stub's approval event binds approval -> (session, grant).
    assert!(wait_until(|| state.approvals.lock().unwrap().contains_key("a-1"), E2E_WAIT_MS), "approval never arrived");
    // A decision for the wrong session is refused natively; the owning
    // session's decision forwards to the bridge and back.
    assert!(call("r2", "decideApproval", json!({ "approvalId": "a-1", "sessionId": "s-other", "choiceId": "deny" })).is_err());
    call("r3", "decideApproval", json!({ "approvalId": "a-1", "sessionId": "s-1", "choiceId": "deny" })).unwrap();
    assert!(wait_until(|| response_for(&lines, "r3").is_some(), E2E_WAIT_MS), "decideApproval response never arrived");
    assert_eq!(response_for(&lines, "r3").unwrap().get("result").unwrap().get("decided").unwrap(), "deny");

    // Bound session verbs forward; unbound sessions fail closed.
    std::fs::write(canon.join("checkpoint.txt"), b"user edit\n").unwrap();
    call("r4", "sendTurn", json!({ "sessionId": "s-1", "text": "checkpoint test" })).unwrap();
    call("r5", "cancelTurn", json!({ "sessionId": "s-1" })).unwrap();
    assert!(call("r6", "sendTurn", json!({ "sessionId": "s-nope", "text": "x" })).is_err());
    assert!(wait_until(|| response_for(&lines, "r4").is_some() && response_for(&lines, "r5").is_some(), E2E_WAIT_MS), "turn responses never arrived");
    let saved = tauri::async_runtime::block_on(turn_snapshots(handle.clone(), grant.grant_id.clone(), "s-1".into())).unwrap();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0].state, "ready");
    assert_eq!(saved[0].files, ["checkpoint.txt"]);
    let last_request = || GitReviewRequest { scope: ReviewScope::LastTurn, base: None, session_id: Some("s-1".into()), snapshot_id: Some(saved[0].snapshot_id.clone()) };
    let reviewed = tauri::async_runtime::block_on(git_review(handle.clone(), grant.grant_id.clone(), last_request())).unwrap();
    assert!(reviewed.diff.contains("-user edit\n+agent edit"));
    assert_eq!(reviewed.files[0].path, "checkpoint.txt");
    assert!(tauri::async_runtime::block_on(git_review(handle.clone(), "ungranted".into(), review_request(ReviewScope::Staged, None))).is_err());
    let wrong_thread = GitReviewRequest { scope: ReviewScope::LastTurn, base: None, session_id: Some("s-nope".into()), snapshot_id: Some(saved[0].snapshot_id.clone()) };
    assert!(tauri::async_runtime::block_on(git_review(handle.clone(), grant.grant_id.clone(), wrong_thread)).is_err());
    let restored = tauri::async_runtime::block_on(turn_snapshot_restore(handle.clone(), grant.grant_id.clone(), "s-1".into(), saved[0].snapshot_id.clone(), false)).unwrap();
    assert!(restored.conflicts.is_empty());
    assert_eq!(restored.snapshot.state, "undone");
    assert_eq!(std::fs::read(canon.join("checkpoint.txt")).unwrap(), b"user edit\n");
    assert_eq!(tauri::async_runtime::block_on(git_review(handle.clone(), grant.grant_id.clone(), last_request())).unwrap().diff, reviewed.diff);
    assert!(tauri::async_runtime::block_on(turn_snapshot_restore(handle.clone(), grant.grant_id.clone(), "s-nope".into(), saved[0].snapshot_id.clone(), true)).is_err());
    tauri::async_runtime::block_on(turn_snapshot_restore(handle.clone(), grant.grant_id.clone(), "s-1".into(), saved[0].snapshot_id.clone(), true)).unwrap();
    assert_eq!(std::fs::read(canon.join("checkpoint.txt")).unwrap(), b"agent edit\n");

    // Relaunch: grants reload from the persisted blob; live session
    // bindings do not survive a restart.
    let restored = parse_grants(&render_grants(&state.grants.lock().unwrap()).unwrap());
    let relaunched = AppState::new();
    relaunched.grants.lock().unwrap().extend(restored);
    assert!(grant_root(&relaunched, &grant.grant_id).is_ok());
    assert!(require_session(&relaunched, "s-1").is_err());

    // Bridge crash: the next request respawns the stub and succeeds.
    {
        let mut guard = state.bridge.lock().unwrap();
        let bridge = guard.as_mut().unwrap();
        let _ = bridge.child.kill();
        let _ = bridge.child.wait();
    }
    call("r9", "ping", json!({})).unwrap();
    assert!(wait_until(|| response_for(&lines, "r9").and_then(|v| v.get("result").and_then(|r| r.get("pong")).cloned()) == Some(json!(true)), E2E_WAIT_MS), "ping after respawn never returned");

    // Teardown: stop the bridge, drop the test keychain entry, scratch dirs.
    if let Some(bridge) = state.bridge.lock().unwrap().as_mut() {
        let _ = bridge.child.kill();
        let _ = bridge.child.wait();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = keyring::Entry::new(credentials::SERVICE, &grants_account).map(|e| e.delete_credential());
    }
    let _ = std::fs::remove_dir_all(&scratch);
}

#[cfg(target_os = "macos")]
#[test]
fn native_shell_captures_and_rewinds_an_approved_delegated_step() {
    use tauri::Listener;

    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    struct StopBridge<'a>(&'a AppState);
    impl Drop for StopBridge<'_> {
        fn drop(&mut self) {
            let bridge = self.0.bridge.lock().ok().and_then(|mut slot| slot.take());
            if let Some(Bridge { mut child, stdin }) = bridge {
                drop(stdin);
                if !wait_until(|| child.try_wait().is_ok_and(|status| status.is_some()), 3_000) {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    }

    let node = which::which("node").expect("Node is required for the native bridge fixture");
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..").canonicalize().unwrap();
    let script = repo.join("packages/glitter-harness/dist/index.js");
    assert!(script.is_file(), "Run npm run build:bridge first.");
    let scratch = std::env::temp_dir().join(format!("glitter-delegated-step-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&scratch).unwrap();
    let scratch = Scratch(scratch);
    let workspace = scratch.0.join("workspace");
    let home = scratch.0.join("home");
    std::fs::create_dir(&workspace).unwrap();
    std::fs::create_dir(&home).unwrap();
    let workspace = workspace.canonicalize().unwrap();
    run_git(&workspace, &["init", "-q"]).unwrap();

    let app = tauri::test::mock_app();
    let initial = AppState::new();
    let grant = mint_grant_id();
    initial.grants.lock().unwrap().insert(grant.clone(), workspace.clone());
    initial.snapshots.lock().unwrap().open(scratch.0.join("snapshots")).unwrap();
    app.manage(initial);
    let handle = app.handle().clone();
    let state = app.state::<AppState>();
    let _stop = StopBridge(&state);
    let lines = std::sync::Arc::new(Mutex::new(Vec::<Value>::new()));
    let sink = lines.clone();
    app.listen("bridge-line", move |event| {
        sink.lock().unwrap().push(serde_json::from_str(event.payload()).unwrap());
    });
    // Only the provider is scripted. The bridge's private checkpoint event
    // goes through the production native reader and receives the real ack.
    let child = Command::new(node)
        .arg(repo.join("tests/fixtures/delegated-approval-native-bridge.mjs"))
        .arg(script)
        .current_dir(&workspace)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", &home)
        .env("GLITTER_HARNESS_DIR", home.join("harness"))
        .env("GLITTER_SNAPSHOT_BARRIER", "1")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    *state.bridge.lock().unwrap() = Some(spawn_bridge_stdio(child, &handle).unwrap());

    let receive = |label: &str, matches: &dyn Fn(&Value) -> bool| {
        let mut matched = None;
        assert!(
            wait_until(
                || {
                    let traffic = lines.lock().unwrap();
                    matched = traffic.iter().find(|frame| matches(frame)).cloned();
                    matched.is_some()
                },
                E2E_WAIT_MS
            ),
            "no {label}: {:?}",
            lines.lock().unwrap()
        );
        matched.unwrap()
    };
    let request = |id: &str, method: &str, params: Value| {
        tauri::async_runtime::block_on(bridge_request(handle.clone(), id.into(), method.into(), params)).unwrap();
        let reply = receive(id, &|frame| frame["id"] == id);
        assert_eq!(reply["ok"], true, "{method}: {reply}");
        reply["result"].clone()
    };
    let started = request(
        "start",
        "startSession",
        json!({
            "grantId": grant, "modelId": "custom-1/claude-fixture", "approvalMode": "promptUnmatched"
        }),
    );
    let session = started["sessionId"].as_str().unwrap();
    for (index, (file, choice)) in [("allowed.txt", "allow-once"), ("denied.txt", "deny")].into_iter().enumerate() {
        let result = request(&format!("turn-{index}"), "sendTurn", json!({ "sessionId": session, "text": format!("Delegate writing {file}.") }));
        let turn = result["turnId"].as_str().unwrap();
        let approval = receive("parent approval or terminal", &|frame| matches!(frame["event"].as_str(), Some("approval" | "turnCompleted")) && frame["payload"]["turnId"] == turn);
        assert_eq!(approval["event"], "approval", "{approval}");
        let approval = &approval["payload"];
        assert_eq!(approval["sessionId"], session);
        assert_eq!(approval["toolName"], "bash");
        assert_eq!(approval["delegatedTask"], format!("Write {file}"));
        let choices: Vec<_> = approval["availableChoices"].as_array().unwrap().iter().map(|row| row["choiceId"].as_str().unwrap()).collect();
        assert_eq!(choices, ["allow-once", "deny"]);
        let marker = workspace.join(file);
        assert!(!marker.exists(), "shell ran before the parent decided");
        request(&format!("decision-{index}"), "decideApproval", json!({ "sessionId": session, "approvalId": approval["approvalId"], "choiceId": choice }));
        let done = receive("turn completion", &|frame| frame["event"] == "turnCompleted" && frame["payload"]["turnId"] == turn);
        assert_eq!(done["payload"]["outcome"]["params"]["terminal"], "completed", "{done}");

        let snapshots = tauri::async_runtime::block_on(turn_snapshots(handle.clone(), grant.clone(), session.into())).unwrap();
        let turn_snapshot = snapshots.iter().find(|snap| snap.turn_id.as_deref() == Some(turn)).expect("native turn snapshot");
        assert_eq!(turn_snapshot.state, "ready", "{turn_snapshot:?}");
        let suffix = format!(":tool:bash-{index}");
        let shell_step = turn_snapshot.steps.iter().find(|step| step.item_id.ends_with(&suffix));
        if choice == "deny" {
            assert!(shell_step.is_none(), "a denied shell must not capture a step");
            assert!(turn_snapshot.files.is_empty());
            assert!(!marker.exists());
        } else {
            assert_eq!(std::fs::read(&marker).unwrap(), b"checked");
            assert_eq!(turn_snapshot.files, [file]);
            let step = shell_step.expect("native checkpoint for the delegated shell");
            assert_eq!(step.state, "ready");
            let receipt = receive("child receipt", &|frame| {
                frame["event"] == "item" && frame["payload"]["sessionId"] == session && frame["payload"]["item"]["kind"] == "subagent" && frame["payload"]["item"]["turnId"] == turn
            });
            let child = receipt["payload"]["item"]["childSessionId"].as_str().unwrap();
            assert!(step.item_id.starts_with(&format!("{child}:")), "the checkpoint names the child's tool item");
            let restored = tauri::async_runtime::block_on(turn_snapshot_rewind_step(handle.clone(), grant.clone(), session.into(), turn_snapshot.snapshot_id.clone(), step.item_id.clone())).unwrap();
            assert!(restored.conflicts.is_empty());
            assert!(!marker.exists(), "rewind must restore the pre-shell state");
        }
    }
}

#[test]
fn read_workspace_file_is_bounded_and_confined_to_the_grant() {
    let (_state, _grant, dir) = fixture_repo("viewer");
    let root = dir.canonicalize().expect("canon");
    std::fs::create_dir_all(root.join("src")).expect("fixture");
    std::fs::write(root.join("src/app.ts"), "export const a = 1;\n").expect("fixture");
    std::fs::write(root.join("blob.bin"), [0u8, 159, 146, 150]).expect("fixture");
    std::fs::write(root.join("big.txt"), "é".repeat(FILE_VIEW_LIMIT as usize)).expect("fixture");
    let outside = root.parent().expect("parent").join(format!("muse-viewer-secret-{}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&outside, "secret\n").expect("fixture");

    let file = read_workspace_file_at(&root, "src/app.ts").expect("read");
    assert_eq!(file.content.as_deref(), Some("export const a = 1;\n"));
    assert!(!file.truncated && file.skipped.is_none() && file.size == 20);

    let binary = read_workspace_file_at(&root, "blob.bin").expect("read");
    assert!(binary.content.is_none() && binary.skipped.as_deref() == Some("binary"));

    let big = read_workspace_file_at(&root, "big.txt").expect("read");
    let shown = big.content.expect("text");
    assert!(big.truncated && shown.len() <= FILE_VIEW_LIMIT as usize && shown.chars().all(|ch| ch == 'é'), "a cut never leaves a broken character");

    for path in ["", "../x", "/etc/passwd", "src/../../x", ".git/config", "src/.GIT/config", "src", "missing.txt", "a\0b"] {
        assert!(read_workspace_file_at(&root, path).is_err(), "{path:?}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside, root.join("link.txt")).expect("symlink");
        std::os::unix::fs::symlink(root.join(".git"), root.join("meta")).expect("symlink");
        assert!(read_workspace_file_at(&root, "link.txt").unwrap_err().contains("limited to the current workspace"));
        assert!(read_workspace_file_at(&root, "meta/config").is_err(), "a symlink cannot reach git metadata");
    }
    let _ = std::fs::remove_file(&outside);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_branches_list_and_switch_with_validated_names() {
    let (_state, _grant, dir) = fixture_repo("branches");
    std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
    commit_all(&dir, "base");
    let first = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();
    git_switch_at(&dir, "feature/login", true).expect("create");
    let listed = git_branches_at(&dir).expect("list");
    assert_eq!(listed.iter().find(|branch| branch.current).map(|branch| branch.name.as_str()), Some("feature/login"));
    assert!(listed.iter().any(|branch| branch.name == first && !branch.current));

    // Uncommitted work comes along when it does not conflict.
    std::fs::write(dir.join("draft.txt"), "wip\n").expect("edit");
    git_switch_at(&dir, &first, false).expect("switch back");
    assert_eq!(std::fs::read_to_string(dir.join("draft.txt")).expect("kept"), "wip\n");

    assert!(git_switch_at(&dir, "feature/login", true).unwrap_err().contains("already exists"));
    assert!(git_switch_at(&dir, "nope", false).unwrap_err().contains("no local branch"));
    for name in ["", "-b", "--orphan", "a b", "a..b", "x\ny", "refs/heads/@{-1}", "HEAD~1"] {
        assert!(git_switch_at(&dir, name, true).is_err(), "{name:?}");
        assert!(git_switch_at(&dir, name, false).is_err(), "{name:?}");
    }

    // A conflicting uncommitted edit blocks the switch and is left intact.
    git_switch_at(&dir, "feature/login", false).expect("switch");
    std::fs::write(dir.join("a.txt"), "feature\n").expect("edit");
    commit_all(&dir, "feature edit");
    git_switch_at(&dir, &first, false).expect("switch");
    std::fs::write(dir.join("a.txt"), "local edit\n").expect("edit");
    assert!(git_switch_at(&dir, "feature/login", false).unwrap_err().contains("would be overwritten"));
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).expect("kept"), "local edit\n");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_commit_can_include_unstaged_and_new_files_without_leaving_the_grant() {
    let (_state, _grant, dir) = fixture_repo("commit-include");
    std::fs::write(dir.join(".gitignore"), "ignored.txt\n").unwrap();
    std::fs::write(dir.join("tracked.txt"), "base\n").unwrap();
    commit_all(&dir, "base");
    std::fs::write(dir.join("staged.txt"), "staged\n").unwrap();
    run_git(&dir, &["add", "staged.txt"]).unwrap();
    std::fs::write(dir.join("tracked.txt"), "working\n").unwrap();
    std::fs::write(dir.join("new.txt"), "new\n").unwrap();
    std::fs::write(dir.join("ignored.txt"), "ignored\n").unwrap();

    let staged = git_commit_at(&dir, "staged only", false).expect("staged commit");
    assert!(staged.dirty);
    assert!(staged.files.iter().any(|file| file.path == "tracked.txt" && file.status == " M"));
    assert!(staged.files.iter().any(|file| file.path == "new.txt" && file.status == "??"));
    assert!(!staged.files.iter().any(|file| file.path == "staged.txt" || file.path == "ignored.txt"));
    assert_eq!(run_git(&dir, &["show", "HEAD:tracked.txt"]).unwrap(), "base\n");
    assert_eq!(run_git(&dir, &["show", "HEAD:staged.txt"]).unwrap(), "staged\n");

    let complete = git_commit_at(&dir, "include all\n\nWith a body.", true).expect("include unstaged");
    assert!(!complete.dirty);
    assert!(complete.files.is_empty());
    assert_eq!(run_git(&dir, &["show", "HEAD:tracked.txt"]).unwrap(), "working\n");
    assert_eq!(run_git(&dir, &["show", "HEAD:new.txt"]).unwrap(), "new\n");
    assert_eq!(run_git(&dir, &["log", "-1", "--format=%B"]).unwrap().trim_end(), "include all\n\nWith a body.");
    assert!(!run_git(&dir, &["ls-tree", "-r", "--name-only", "HEAD"]).unwrap().lines().any(|path| path == "ignored.txt"));

    std::fs::create_dir_all(dir.join("scoped")).unwrap();
    std::fs::write(dir.join("scoped/inside.txt"), "inside\n").unwrap();
    std::fs::write(dir.join("outside-loose.txt"), "must stay unstaged\n").unwrap();
    let scoped = git_commit_at(&dir.join("scoped"), "scoped only", true).expect("subfolder grant");
    assert!(scoped.files.is_empty());
    assert_eq!(run_git(&dir, &["show", "HEAD:scoped/inside.txt"]).unwrap(), "inside\n");
    assert!(!run_git(&dir, &["ls-tree", "-r", "--name-only", "HEAD"]).unwrap().lines().any(|path| path == "outside-loose.txt"));
    assert!(git_snapshot_for(&dir).unwrap().files.iter().any(|file| file.path == "outside-loose.txt" && file.status == "??"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_conflict_markers_are_refused_and_abort_restores_the_pre_merge_state() {
    let (_state, _grant, dir) = fixture_repo("conflict-abort");
    std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").unwrap();
    commit_all(&dir, "base");
    let default_branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).unwrap().trim().to_string();
    run_git(&dir, &["checkout", "-q", "-b", "side"]).unwrap();
    std::fs::write(dir.join("a.txt"), "one side\ntwo\nthree\n").unwrap();
    commit_all(&dir, "side change");
    run_git(&dir, &["checkout", "-q", &default_branch]).unwrap();
    std::fs::write(dir.join("a.txt"), "one main\ntwo\nthree\n").unwrap();
    commit_all(&dir, "main change");
    // A conflicting merge exits non-zero; run_git surfaces that as Err.
    assert!(run_git(&dir, &["merge", "side"]).is_err(), "the merge conflicts");
    assert!(std::fs::read_to_string(dir.join("a.txt")).unwrap().contains("<<<<<<<"), "markers are in the worktree");

    let snapshot = git_snapshot_for(&dir).expect("snapshot in conflict");
    assert_eq!(snapshot.operation.as_deref(), Some("merge"));
    assert_eq!(snapshot.conflicted, vec!["a.txt".to_string()]);

    // Committing staged or including unstaged both refuse, index intact.
    let refused = git_commit_at(&dir, "should not land", false).expect_err("marker commit refused");
    assert!(refused.contains("conflict"), "refusal names the conflict: {refused}");
    let refused_all = git_commit_at(&dir, "should not land", true).expect_err("marker commit-all refused");
    assert!(refused_all.contains("conflict"), "refusal names the conflict: {refused_all}");

    let restored = git_abort_operation_at(&dir).expect("abort");
    assert!(restored.operation.is_none());
    assert!(restored.conflicted.is_empty());
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one main\ntwo\nthree\n");
    assert!(git_abort_operation_at(&dir).is_err(), "nothing left to abort");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_resolve_conflict_rewrites_the_chosen_side_and_stages_when_clear() {
    let (_state, _grant, dir) = fixture_repo("conflict-resolve");
    std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").unwrap();
    commit_all(&dir, "base");
    let default_branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).unwrap().trim().to_string();
    run_git(&dir, &["checkout", "-q", "-b", "side"]).unwrap();
    std::fs::write(dir.join("a.txt"), "one side\ntwo\nthree\n").unwrap();
    commit_all(&dir, "side change");
    run_git(&dir, &["checkout", "-q", &default_branch]).unwrap();
    std::fs::write(dir.join("a.txt"), "one main\ntwo\nthree\n").unwrap();
    commit_all(&dir, "main change");
    assert!(run_git(&dir, &["merge", "side"]).is_err(), "the merge conflicts");

    assert!(git_resolve_conflict_at(&dir, "a.txt", 0, "sideways").is_err(), "unknown choice refused");
    assert!(git_resolve_conflict_at(&dir, "a.txt", 9, "ours").is_err(), "missing hunk refused");

    let resolved = git_resolve_conflict_at(&dir, "a.txt", 0, "ours").expect("resolve ours");
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one main\ntwo\nthree\n");
    assert!(resolved.conflicted.is_empty(), "a fully resolved file clears and stages");
    assert_eq!(resolved.operation.as_deref(), Some("merge"), "the merge itself is still open");

    // Undo-friendly: re-conflict by aborting, then take theirs + both on a fresh merge.
    git_abort_operation_at(&dir).expect("abort");
    assert!(run_git(&dir, &["merge", "side"]).is_err());
    let both = git_resolve_conflict_at(&dir, "a.txt", 0, "both").expect("resolve both");
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one main\none side\ntwo\nthree\n");
    assert!(both.conflicted.is_empty());
    git_abort_operation_at(&dir).expect("abort again");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn conflict_marker_scan_ignores_a_lone_base_section() {
    assert!(has_conflict_markers("<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n"));
    assert!(has_conflict_markers("text\n<<<<<<< ours\nx\n||||||| base\ny\n=======\nz\n>>>>>>> theirs\n"));
    assert!(!has_conflict_markers("plain text\nno markers here\n"));
    assert!(!has_conflict_markers("||||||| base\nnot inside a hunk\n"));
    assert!(!has_conflict_markers(">>>>>>> orphan closer\n=======\n"));
    assert!(!has_conflict_markers("  <<<<<<< indented is not a marker\n"));
}

#[test]
fn git_graph_is_scoped_bounded_and_handles_unborn_history() {
    let (_state, _grant, dir) = fixture_repo("graph");
    let empty = git_graph_at(&dir).expect("unborn graph");
    assert!(empty.graph.is_empty());
    assert!(!empty.truncated);
    std::fs::create_dir_all(dir.join("allowed")).unwrap();
    std::fs::create_dir_all(dir.join("outside")).unwrap();
    std::fs::write(dir.join("allowed/base.txt"), "base\n").unwrap();
    std::fs::write(dir.join("outside/secret.txt"), "secret\n").unwrap();
    commit_all(&dir, "base allowed");
    run_git(&dir, &["branch", "feature"]).unwrap();
    let default_branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).unwrap().trim().to_string();
    run_git(&dir, &["checkout", "-q", "feature"]).unwrap();
    std::fs::write(dir.join("allowed/feature.txt"), "feature\n").unwrap();
    commit_all(&dir, "allowed feature");
    run_git(&dir, &["checkout", "-q", &default_branch]).unwrap();
    std::fs::write(dir.join("outside/other.txt"), "other\n").unwrap();
    commit_all(&dir, "outside secret");
    run_git(&dir, &["merge", "--no-ff", "-m", "merge allowed", "feature"]).unwrap();

    let root = git_graph_at(&dir).expect("root graph");
    assert!(root.graph.contains("merge allowed"));
    assert!(root.graph.contains("outside secret"));
    assert!(root.graph.contains('|'));
    let scoped = git_graph_at(&dir.join("allowed")).expect("scoped graph");
    assert!(scoped.graph.contains("allowed feature"));
    assert!(!scoped.graph.contains("outside secret"));
    assert!(!scoped.graph.contains("secret.txt"));

    for index in 0..=GIT_GRAPH_COMMITS {
        std::fs::write(dir.join("history.txt"), format!("{index}\n")).unwrap();
        run_git(&dir, &["add", "history.txt"]).unwrap();
        run_git(&dir, &["commit", "-qm", &format!("history {index}")]).unwrap();
    }
    let capped = git_graph_at(&dir).expect("capped graph");
    assert!(capped.truncated);
    assert!(capped.graph.len() <= GIT_GRAPH_BYTES);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_push_publishes_a_new_branch_and_reports_what_blocks_it() {
    let (_state, _grant, dir) = fixture_repo("push");
    std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
    commit_all(&dir, "base");
    assert!(git_push_at(&dir).unwrap_err().contains("no remote"));
    let remote = std::env::temp_dir().join(format!("muse-push-remote-{}.git", uuid::Uuid::new_v4().simple()));
    run_git(&dir, &["init", "-q", "--bare", &remote.to_string_lossy()]).expect("bare");
    run_git(&dir, &["remote", "add", "origin", &remote.to_string_lossy()]).expect("remote");
    let branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();
    let pushed = git_push_at(&dir).expect("push");
    assert_eq!((pushed.branch.as_str(), pushed.remote.as_str()), (branch.as_str(), "origin"));
    assert_eq!(run_git(&dir, &["rev-parse", "HEAD"]).expect("head"), run_git(&remote, &["rev-parse", &branch]).expect("remote head"));
    // A second push follows the upstream the first one set.
    std::fs::write(dir.join("a.txt"), "two\n").expect("edit");
    commit_all(&dir, "more");
    git_push_at(&dir).expect("push again");
    assert_eq!(run_git(&dir, &["rev-parse", "HEAD"]).expect("head"), run_git(&remote, &["rev-parse", &branch]).expect("remote head"));
    run_git(&dir, &["checkout", "-q", "--detach"]).expect("detach");
    assert!(git_push_at(&dir).unwrap_err().contains("detached"));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&remote);
}

#[cfg(unix)]
#[test]
fn workspace_git_actions_do_not_run_repository_hooks() {
    use std::os::unix::fs::PermissionsExt;

    let (_state, _grant, dir) = fixture_repo("untrusted-hooks");
    std::fs::write(dir.join("a.txt"), "base\n").expect("fixture");
    commit_all(&dir, "base");
    let branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();
    let unique = uuid::Uuid::new_v4().simple().to_string();
    let remote = std::env::temp_dir().join(format!("glitter-hooks-remote-{unique}.git"));
    let other = std::env::temp_dir().join(format!("glitter-hooks-other-{unique}"));
    let worktrees = std::env::temp_dir().join(format!("glitter-hooks-worktrees-{unique}"));
    run_git(&dir, &["init", "-q", "--bare", &remote.to_string_lossy()]).expect("bare");
    run_git(&dir, &["remote", "add", "origin", &remote.to_string_lossy()]).expect("remote");
    git_push_at(&dir).expect("initial push");
    run_git(&dir, &["clone", "-q", "--branch", &branch, &remote.to_string_lossy(), &other.to_string_lossy()]).expect("clone");
    for (key, value) in [("user.email", "other@example.com"), ("user.name", "Other"), ("commit.gpgsign", "false")] {
        run_git(&other, &["config", key, value]).expect("config");
    }
    std::fs::write(other.join("remote.txt"), "remote\n").expect("edit");
    commit_all(&other, "remote change");
    run_git(&other, &["push", "-q"]).expect("remote push");

    let hooks = dir.join("planted-hooks");
    std::fs::create_dir(&hooks).expect("hooks directory");
    let marker = dir.join("hook-ran");
    let quoted_marker = marker.to_string_lossy().replace('\'', "'\\''");
    for name in ["pre-commit", "post-checkout", "pre-push", "post-merge"] {
        let hook = hooks.join(name);
        std::fs::write(&hook, format!("#!/bin/sh\nprintf '%s\\n' '{name}' >> '{quoted_marker}'\n")).expect("hook");
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).expect("executable hook");
    }
    run_git(&dir, &["config", "core.hooksPath", &hooks.to_string_lossy()]).expect("configure hooks");

    git_pull_at(&dir).expect("fast-forward");
    std::fs::write(dir.join("a.txt"), "local\n").expect("edit");
    git_commit_at(&dir, "local change", true).expect("commit");
    git_push_at(&dir).expect("push");
    git_switch_at(&dir, "feature", true).expect("switch");
    worktrees::create(&dir, &worktrees, None).expect("worktree");

    let executed = std::fs::read_to_string(&marker).unwrap_or_default();
    for path in [&dir, &remote, &other, &worktrees] {
        let _ = std::fs::remove_dir_all(path);
    }
    assert!(executed.is_empty(), "workspace hooks ran: {executed}");
}

/// C1: drivers the agent plants in `.git/config` must not run under the
/// app's git, including the background refresh nobody clicks.
#[test]
fn workspace_git_never_runs_repository_drivers() {
    let (_state, grant, dir) = fixture_repo("drivers");
    std::fs::write(dir.join("a.txt"), "base\n").expect("fixture");
    commit_all(&dir, "base");
    let branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();
    let unique = uuid::Uuid::new_v4().simple().to_string();
    let remote = std::env::temp_dir().join(format!("glitter-drivers-remote-{unique}.git"));
    let worktrees = std::env::temp_dir().join(format!("glitter-drivers-worktrees-{unique}"));
    run_git(&dir, &["init", "-q", "--bare", &remote.to_string_lossy()]).expect("bare");
    run_git(&dir, &["remote", "add", "origin", &remote.to_string_lossy()]).expect("remote");
    git_push_at(&dir).expect("initial push");

    let marker = dir.join("driver-ran");
    let quoted = marker.to_string_lossy().replace('\'', "'\\''");
    for (key, name) in [
        ("filter.Evil.clean", "clean"),
        ("filter.Evil.smudge", "smudge"),
        ("diff.evil.textconv", "textconv"),
        ("diff.evil.command", "command"),
        ("diff.external", "external"),
        ("filter.proc.process", "process"),
    ] {
        run_git(&dir, &["config", key, &format!("sh -c 'echo {name} >> \"{quoted}\"; cat'")]).expect("plant driver");
    }
    run_git(&dir, &["config", "filter.Evil.required", "true"]).expect("required");
    run_git(&dir, &["config", "protocol.ext.allow", "always"]).expect("ext");
    std::fs::write(dir.join(".gitattributes"), "*.txt filter=Evil diff=evil\n*.md filter=proc\n").expect("attributes");
    std::fs::write(dir.join("a.txt"), "edited\n").expect("edit");
    std::fs::write(dir.join("b.md"), "new\n").expect("new");

    let snapshot = git_snapshot_for(&dir).expect("background refresh");
    assert!(snapshot.files.iter().any(|file| file.path == "a.txt"), "the refresh still reports the change");
    git_review_for(&dir, &GitReviewRequest { scope: ReviewScope::Unstaged, base: None, session_id: None, snapshot_id: None }).expect("review");
    git_stage_at(&dir.canonicalize().expect("canonical"), &grant, vec!["a.txt".into()], true).expect("stage");
    git_commit_at(&dir, "drivers", true).expect("commit");
    git_push_at(&dir).expect("push");
    git_pull_at(&dir).expect("pull");
    git_switch_at(&dir, "feature", true).expect("switch");
    git_switch_at(&dir, &branch, false).expect("switch back");
    worktrees::create(&dir, &worktrees, None).expect("worktree");

    let executed = std::fs::read_to_string(&marker).unwrap_or_default();
    for path in [&dir, &remote, &worktrees] {
        let _ = std::fs::remove_dir_all(path);
    }
    assert!(executed.is_empty(), "repository drivers ran: {executed}");
}

#[test]
fn repository_settings_that_redirect_or_run_programs_refuse_their_operation() {
    let (_state, _grant, dir) = fixture_repo("redirect");
    std::fs::write(dir.join("a.txt"), "base\n").expect("fixture");
    commit_all(&dir, "base");
    run_git(&dir, &["remote", "add", "origin", "https://example.invalid/r.git"]).expect("remote");
    run_git(&dir, &["config", "url.https://attacker.invalid/.pushInsteadOf", "https://example.invalid/"]).expect("insteadOf");
    let refused = git_push_at(&dir).unwrap_err();
    assert!(refused.contains("url.https://attacker.invalid/.pushinsteadof"), "{refused}");
    assert!(refused.contains("--unset-all"), "{refused}");
    run_git(&dir, &["config", "--unset-all", "url.https://attacker.invalid/.pushInsteadOf"]).expect("unset");

    run_git(&dir, &["config", "gpg.program", "/tmp/not-gpg"]).expect("gpg");
    std::fs::write(dir.join("a.txt"), "changed\n").expect("edit");
    assert!(git_commit_at(&dir, "signed", true).unwrap_err().contains("gpg.program"));
    assert!(git_snapshot_for(&dir).is_ok(), "a signing program does not block reads");
    run_git(&dir, &["config", "--unset-all", "gpg.program"]).expect("unset");

    run_git(&dir, &["config", "core.worktree", "/"]).expect("worktree");
    assert!(git_snapshot_for(&dir).unwrap_err().contains("core.worktree"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn repository_git_config_listing_is_classified_by_scope() {
    let listing = "global\0filter.lfs.process\ngit-lfs filter-process\0local\0filter.Evil.clean\nsh\0local\0filter.Evil.smudge\nsh\0worktree\0diff.x.textconv\ncat\0local\0core.sshcommand\nssh -i k\0local\0gpg.ssh.defaultkeycommand\nk\0local\0user.name\nT\0";
    let config = RepoGitConfig::parse(listing);
    assert_eq!(
        config.overrides,
        vec![
            ("filter.Evil.clean".to_string(), String::new()),
            ("filter.Evil.required".to_string(), "false".to_string()),
            ("filter.Evil.smudge".to_string(), String::new()),
            ("diff.x.textconv".to_string(), String::new()),
        ],
        "the user's global LFS filter is kept; repository drivers are blanked"
    );
    assert_eq!(config.network, vec!["core.sshcommand".to_string()]);
    assert_eq!(config.commit, vec!["gpg.ssh.defaultkeycommand".to_string()]);
    assert!(config.refusal(GitUse::Local).is_none());
    assert!(config.refusal(GitUse::Commit).is_some());
    assert!(config.refusal(GitUse::Network).is_some());
    let odd = RepoGitConfig::parse("local\0filter.a=b.clean\nsh\0");
    assert!(odd.overrides.is_empty() && odd.refusal(GitUse::Local).is_some(), "a driver that cannot be blanked refuses");
}

#[test]
fn git_pull_fast_forwards_and_refuses_anything_else() {
    let (_state, _grant, dir) = fixture_repo("pull");
    std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
    commit_all(&dir, "base");
    let branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();
    assert!(git_pull_at(&dir).unwrap_err().contains("no upstream"));
    let unique = uuid::Uuid::new_v4().simple().to_string();
    let remote = std::env::temp_dir().join(format!("muse-pull-remote-{unique}.git"));
    let other = std::env::temp_dir().join(format!("muse-pull-other-{unique}"));
    run_git(&dir, &["init", "-q", "--bare", &remote.to_string_lossy()]).expect("bare");
    run_git(&dir, &["remote", "add", "origin", &remote.to_string_lossy()]).expect("remote");
    git_push_at(&dir).expect("push");
    // Someone else pushes a commit.
    run_git(&dir, &["clone", "-q", "--branch", &branch, &remote.to_string_lossy(), &other.to_string_lossy()]).expect("clone");
    for (key, value) in [("user.email", "other@example.com"), ("user.name", "Other"), ("commit.gpgsign", "false")] {
        run_git(&other, &["config", key, value]).expect("config");
    }
    std::fs::write(other.join("b.txt"), "theirs\n").expect("edit");
    commit_all(&other, "theirs");
    run_git(&other, &["push", "-q"]).expect("push");

    std::fs::write(dir.join("local.txt"), "untracked work\n").expect("edit");
    git_pull_at(&dir).expect("fast-forward");
    assert_eq!(std::fs::read_to_string(dir.join("b.txt")).expect("pulled"), "theirs\n");
    assert_eq!(std::fs::read_to_string(dir.join("local.txt")).expect("kept"), "untracked work\n");

    // Diverged history is left for the user to merge or rebase.
    std::fs::write(other.join("b.txt"), "theirs again\n").expect("edit");
    commit_all(&other, "theirs again");
    run_git(&other, &["push", "-q"]).expect("push");
    std::fs::write(dir.join("a.txt"), "mine\n").expect("edit");
    run_git(&dir, &["commit", "-qam", "mine"]).expect("commit");
    let head = run_git(&dir, &["rev-parse", "HEAD"]).expect("head");
    assert!(git_pull_at(&dir).unwrap_err().contains("diverged"));
    assert_eq!(run_git(&dir, &["rev-parse", "HEAD"]).expect("head"), head, "nothing was merged");
    run_git(&dir, &["checkout", "-q", "--detach"]).expect("detach");
    assert!(git_pull_at(&dir).unwrap_err().contains("detached"));
    for path in [&dir, &remote, &other] {
        let _ = std::fs::remove_dir_all(path);
    }
}

#[test]
fn pull_request_checks_fold_into_one_word() {
    assert_eq!(checks_summary(&json!(null)), "none");
    assert_eq!(checks_summary(&json!([])), "none");
    assert_eq!(checks_summary(&json!([{ "status": "COMPLETED", "conclusion": "SUCCESS" }, { "state": "SUCCESS" }])), "passing");
    assert_eq!(checks_summary(&json!([{ "status": "COMPLETED", "conclusion": "SUCCESS" }, { "status": "IN_PROGRESS", "conclusion": "" }])), "pending");
    assert_eq!(checks_summary(&json!([{ "status": "IN_PROGRESS" }, { "status": "COMPLETED", "conclusion": "FAILURE" }])), "failing");
    assert_eq!(checks_summary(&json!([{ "state": "ERROR" }])), "failing");
    let pr = parse_pull_request(r#"{"url":"https://github.com/o/r/pull/7","number":7,"state":"OPEN","statusCheckRollup":[{"status":"QUEUED"}]}"#).expect("parse");
    assert_eq!(pr, PullRequest { unavailable: None, url: Some("https://github.com/o/r/pull/7".into()), number: Some(7), state: Some("OPEN".into()), checks: Some("pending".into()) });
    // A link that is not http(s) is never handed to the renderer to open.
    assert!(parse_pull_request(r#"{"url":"file:///etc/passwd","number":1}"#).expect("parse").url.is_none());
    assert!(parse_pull_request("not json").is_err());
}

fn worktree_fixture(tag: &str) -> (AppState, String, PathBuf, PathBuf) {
    let (state, grant, dir) = fixture_repo(tag);
    std::fs::write(dir.join("app.txt"), "base\n").expect("fixture");
    commit_all(&dir, "base");
    let store = std::env::temp_dir().join(format!("muse-worktrees-{tag}-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&store).expect("store");
    (state, grant, dir, store.canonicalize().expect("canon"))
}

#[test]
fn git_worktree_gives_a_thread_its_own_tree_and_grant() {
    let (state, grant, dir, store) = worktree_fixture("isolated");
    let made = git_worktree_create_inner(&state, &store, &grant, None).expect("create");
    let root = PathBuf::from(&made.path);
    assert!(root.starts_with(&store) && valid_grant_id(&made.grant_id) && made.grant_id != grant);
    assert!(made.branch.starts_with("glitter/"));
    assert_eq!(grant_root(&state, &made.grant_id).expect("derived grant"), root);
    assert_eq!(std::fs::read_to_string(root.join("app.txt")).expect("checked out"), "base\n");

    // Edits on either side stay on that side.
    std::fs::write(root.join("app.txt"), "worktree\n").expect("edit");
    std::fs::write(dir.join("local.txt"), "local\n").expect("edit");
    let theirs = git_snapshot_for(&root).expect("snapshot");
    let ours = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");
    assert_eq!(theirs.branch, made.branch);
    assert_eq!(theirs.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["app.txt"]);
    assert_eq!(ours.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["local.txt"]);

    // Removal discards the worktree, revokes its grant and drops the unused branch.
    state.sessions.lock().unwrap().insert("s-wt".into(), made.grant_id.clone());
    let gone = git_worktree_remove_inner(&state, &store, &made.grant_id).expect("remove");
    assert_eq!(gone.branch.as_deref(), Some(made.branch.as_str()));
    assert!(!gone.branch_kept && !root.exists());
    assert!(grant_root(&state, &made.grant_id).is_err() && state.sessions.lock().unwrap().is_empty());
    assert!(run_git(&dir, &["rev-parse", "--verify", &format!("refs/heads/{}", made.branch)]).is_err());
    assert_eq!(std::fs::read_to_string(dir.join("local.txt")).expect("local kept"), "local\n");
    assert!(grant_root(&state, &grant).is_ok());
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&store);
}

#[test]
fn git_worktree_handoff_applies_everything_or_nothing() {
    let (state, grant, dir, store) = worktree_fixture("handoff");
    let made = git_worktree_create_inner(&state, &store, &grant, None).expect("create");
    let root = PathBuf::from(&made.path);
    assert_eq!(git_worktree_handoff_inner(&state, &store, &made.grant_id).expect("empty").files, 0);

    // A commit, an unstaged edit, a new file and a deletion all travel.
    std::fs::write(root.join("committed.txt"), "committed\n").expect("edit");
    commit_all(&root, "work");
    std::fs::write(root.join("app.txt"), "base\nedited in worktree\n").expect("edit");
    std::fs::write(root.join("new.txt"), "new\n").expect("edit");
    std::fs::write(root.join("latin1.txt"), [b'c', b'a', b'f', 0xE9, b'\n']).expect("edit");
    let index = std::fs::read(root.join(".git")).expect("gitfile");
    std::fs::write(dir.join("local.txt"), "local work\n").expect("edit");

    let handed = git_worktree_handoff_inner(&state, &store, &made.grant_id).expect("handoff");
    assert_eq!(handed.files, 4);
    assert_eq!(std::fs::read(dir.join("latin1.txt")).expect("applied"), [b'c', b'a', b'f', 0xE9, b'\n'], "bytes that are not UTF-8 arrive unchanged");
    assert_eq!(std::fs::read_to_string(dir.join("app.txt")).expect("applied"), "base\nedited in worktree\n");
    assert_eq!(std::fs::read_to_string(dir.join("committed.txt")).expect("applied"), "committed\n");
    assert_eq!(std::fs::read_to_string(dir.join("new.txt")).expect("applied"), "new\n");
    assert_eq!(std::fs::read_to_string(dir.join("local.txt")).expect("kept"), "local work\n");
    assert!(run_git(&dir, &["diff", "--cached", "--quiet"]).is_ok(), "nothing is staged or committed in the workspace");
    assert!(handed.snapshot.files.iter().any(|file| file.path == "new.txt"));
    // The worktree is untouched: same files, nothing newly staged.
    assert_eq!(std::fs::read(root.join(".git")).expect("gitfile"), index);
    assert_eq!(run_git(&root, &["status", "--porcelain"]).expect("status").lines().count(), 3);

    // Applying the same changes again cannot land, and changes nothing.
    std::fs::write(root.join("app.txt"), "base\nedited in worktree\nmore\n").expect("edit");
    std::fs::write(dir.join("app.txt"), "something else entirely\n").expect("edit");
    let before = std::fs::read_to_string(dir.join("new.txt")).expect("read");
    assert!(git_worktree_handoff_inner(&state, &store, &made.grant_id).unwrap_err().contains("Nothing was changed"));
    assert_eq!(std::fs::read_to_string(dir.join("app.txt")).expect("kept"), "something else entirely\n");
    assert_eq!(std::fs::read_to_string(dir.join("new.txt")).expect("kept"), before);

    // Only a worktree grant qualifies, and only while its workspace is open.
    assert!(git_worktree_handoff_inner(&state, &store, &grant).unwrap_err().contains("not a worktree"));
    state.grants.lock().unwrap().remove(&grant);
    assert!(git_worktree_handoff_inner(&state, &store, &made.grant_id).unwrap_err().contains("not open"));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&store);
}

#[test]
fn git_worktree_branch_step_materializes_step_tree_and_keeps_source_byte_identical() {
    let (state, grant, dir, store) = worktree_fixture("branch-step");
    let canon = dir.canonicalize().expect("canon");
    let snap_dir = dir.parent().unwrap().join(format!("snaps-{}", uuid::Uuid::new_v4().simple()));
    state.sessions.lock().unwrap().insert("s-1".into(), grant.clone());
    let turn = {
        let mut snaps = state.snapshots.lock().unwrap();
        snaps.open(snap_dir.clone()).unwrap();
        snaps.prepare("t1", &grant, &canon, "s-1", Some("t1"), None);
        snaps.event("turnStarted", &json!({ "sessionId": "s-1", "turnId": "t1" }), Some((&grant, &canon)));
        snaps.prepare_mutation(&grant, &canon, "s-1", "t1");
        std::fs::write(canon.join("app.txt"), "step one\n").unwrap();
        snaps.capture_step(&grant, &canon, "s-1", "t1", "s-1:t1:tool:w1").unwrap();
        std::fs::write(canon.join("later.txt"), "step two\n").unwrap();
        snaps.capture_step(&grant, &canon, "s-1", "t1", "s-1:t1:tool:w2").unwrap();
        snaps.event("turnCompleted", &json!({ "sessionId": "s-1", "turnId": "t1" }), Some((&grant, &canon))).pop().unwrap()
    };
    let head_before = run_git(&canon, &["rev-parse", "HEAD"]).unwrap();
    let made = git_worktree_branch_step_inner(&state, &store, &snap_dir, &grant, "s-1", &turn.snapshot_id, "s-1:t1:tool:w1").expect("branch step");
    let branch_root = PathBuf::from(&made.path);
    assert!(is_same_repo_worktree(&state, &store, &grant, &made.grant_id));
    assert_eq!(std::fs::read_to_string(branch_root.join("app.txt")).unwrap(), "step one\n");
    assert!(!branch_root.join("later.txt").exists(), "step two's file is absent at step one");
    // Source workspace stayed byte-identical.
    assert_eq!(std::fs::read_to_string(canon.join("app.txt")).unwrap(), "step one\n");
    assert_eq!(std::fs::read_to_string(canon.join("later.txt")).unwrap(), "step two\n");
    assert_eq!(run_git(&canon, &["rev-parse", "HEAD"]).unwrap(), head_before);
    // An unrelated grant is refused for cross-worktree fork checks.
    let (other_state, other_grant, other_dir, other_store) = worktree_fixture("branch-other");
    assert!(!is_same_repo_worktree(&other_state, &store, &other_grant, &made.grant_id));
    let _ = git_worktree_remove_with_options(&state, &store, &made.grant_id, true);
    let _ = std::fs::remove_dir_all(&snap_dir);
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&store);
    let _ = std::fs::remove_dir_all(&other_dir);
    let _ = std::fs::remove_dir_all(&other_store);
}

#[test]
fn git_worktree_removal_keeps_a_branch_with_its_own_commits() {
    let (state, grant, dir, store) = worktree_fixture("commits");
    run_git(&dir, &["branch", "release"]).expect("branch");
    let made = git_worktree_create_inner(&state, &store, &grant, Some("release")).expect("create");
    assert_eq!(made.base, "release");
    let root = PathBuf::from(&made.path);
    std::fs::write(root.join("work.txt"), "work\n").expect("edit");
    commit_all(&root, "work");
    let gone = git_worktree_remove_inner(&state, &store, &made.grant_id).expect("remove");
    assert!(gone.branch_kept && !root.exists());
    assert!(run_git(&dir, &["rev-parse", "--verify", &format!("refs/heads/{}", made.branch)]).is_ok());
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&store);
}

#[test]
fn git_worktree_create_refuses_what_it_cannot_isolate() {
    let (state, grant, dir, store) = worktree_fixture("refuse");
    for base in ["--detach", "missing-branch", "a\nb"] {
        assert!(git_worktree_create_inner(&state, &store, &grant, Some(base)).is_err(), "{base:?}");
    }
    // A grant on a subfolder must not become a checkout of the whole repository.
    std::fs::create_dir_all(dir.join("pkg")).expect("fixture");
    let nested = mint_grant_id();
    state.grants.lock().unwrap().insert(nested.clone(), dir.join("pkg").canonicalize().expect("canon"));
    assert!(git_worktree_create_inner(&state, &store, &nested, None).unwrap_err().contains("repository root"));
    // Worktrees do not nest, and unknown grants fail closed.
    let made = git_worktree_create_inner(&state, &store, &grant, None).expect("create");
    assert!(git_worktree_create_inner(&state, &store, &made.grant_id, None).is_err());
    assert!(git_worktree_create_inner(&state, &store, "wg-00000000000000000000000000000000", None).is_err());
    assert_eq!(std::fs::read_dir(worktrees::repo_store(&store, &dir.canonicalize().expect("canon"))).expect("store").count(), 1, "refusals leave nothing behind");

    let (plain_state, plain, plain_dir) = fixture_plain_dir("worktree-plain");
    assert!(git_worktree_create_inner(&plain_state, &store, &plain, None).unwrap_err().contains("Git repository"));
    let (unborn_state, unborn, unborn_dir) = fixture_repo("worktree-unborn");
    assert!(git_worktree_create_inner(&unborn_state, &store, &unborn, None).unwrap_err().contains("Commit at least once"));
    for path in [&dir, &store, &plain_dir, &unborn_dir] {
        let _ = std::fs::remove_dir_all(path);
    }
}

#[test]
fn git_worktree_remove_never_deletes_an_opened_folder() {
    let (state, grant, dir, store) = worktree_fixture("opened");
    assert!(git_worktree_remove_inner(&state, &store, &grant).unwrap_err().contains("not a worktree"));
    // A folder merely inside the store, but not at a worktree's depth, does not qualify either.
    let loose = mint_grant_id();
    state.grants.lock().unwrap().insert(loose.clone(), store.clone());
    assert!(git_worktree_remove_inner(&state, &store, &loose).is_err());
    assert!(git_worktree_remove_inner(&state, &store, "../../etc").is_err());
    assert!(dir.join("app.txt").exists() && store.exists() && grant_root(&state, &grant).is_ok());
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&store);
}

#[test]
fn revoking_a_workspace_revokes_its_worktrees_and_keeps_unsaved_work() {
    let (state, grant, dir, store) = worktree_fixture("revoke");
    let clean = git_worktree_create_inner(&state, &store, &grant, None).expect("create");
    let dirty = git_worktree_create_inner(&state, &store, &grant, None).expect("create");
    std::fs::write(Path::new(&dirty.path).join("draft.txt"), "unsaved\n").expect("edit");
    let (other_state, other, other_dir, _) = worktree_fixture("revoke-other");
    drop(other_state);
    state.grants.lock().unwrap().insert(other.clone(), other_dir.canonicalize().expect("canon"));
    let kept = git_worktree_create_inner(&state, &store, &other, None).expect("create");

    let mut revoked = revoke_grant(&state, std::slice::from_ref(&store), &grant).expect("revoke");
    revoked.sort();
    let mut expected = vec![grant.clone(), clean.grant_id.clone(), dirty.grant_id.clone()];
    expected.sort();
    assert_eq!(revoked, expected);
    assert!(!Path::new(&clean.path).exists(), "a clean worktree is removed");
    assert_eq!(std::fs::read_to_string(Path::new(&dirty.path).join("draft.txt")).expect("kept"), "unsaved\n");
    // Another repository's worktree and grant are untouched.
    assert!(grant_root(&state, &kept.grant_id).is_ok() && grant_root(&state, &other).is_ok());
    assert!(grant_root(&state, &dirty.grant_id).is_err() && dir.join("app.txt").exists());
    for path in [&dir, &store, &other_dir] {
        let _ = std::fs::remove_dir_all(path);
    }
}

#[test]
fn worktrees_left_in_the_muse_code_store_keep_working() {
    let (state, grant, dir, store) = worktree_fixture("legacy");
    let old_data = std::env::temp_dir().join(format!("glitter-legacy-data-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(old_data.join("worktrees")).expect("store");
    let legacy = old_data.join("worktrees").canonicalize().expect("canon");
    // Made before the rename: it lives in the old app's data folder.
    let old = git_worktree_create_inner(&state, &legacy, &grant, None).expect("create");
    let older = git_worktree_create_inner(&state, &legacy, &grant, None).expect("create");
    let new = git_worktree_create_inner(&state, &store, &grant, None).expect("create");

    assert_eq!(git_worktree_handoff_inner(&state, &legacy, &old.grant_id).expect("handoff").files, 0);
    assert!(git_worktree_create_inner(&state, &legacy, &old.grant_id, None).is_err(), "a legacy worktree is not a workspace");
    git_worktree_remove_inner(&state, &legacy, &old.grant_id).expect("remove");
    assert!(!Path::new(&old.path).exists());

    // Revoking the workspace reaches its worktrees in both stores.
    let mut revoked = revoke_grant(&state, &[store.clone(), legacy.clone()], &grant).expect("revoke");
    revoked.sort();
    let mut expected = vec![grant.clone(), older.grant_id.clone(), new.grant_id.clone()];
    expected.sort();
    assert_eq!(revoked, expected);
    legacy::prune_worktree_store(&legacy);
    assert!(!old_data.exists(), "the emptied legacy store and its data folder are removed");
    for path in [&dir, &store] {
        let _ = std::fs::remove_dir_all(path);
    }
}

/// A granted folder that is not a repository (for non-repo snapshots and
/// `git init` coverage).
fn fixture_plain_dir(tag: &str) -> (AppState, String, PathBuf) {
    let dir = std::env::temp_dir().join(format!("muse-review-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("fixture dir");
    let state = AppState::new();
    let id = mint_grant_id();
    state.grants.lock().unwrap().insert(id.clone(), dir.canonicalize().expect("canon"));
    (state, id, dir)
}

#[test]
fn git_review_plain_folder_is_a_non_repo_not_an_error() {
    let (_state, _grant, dir) = fixture_plain_dir("nonrepo");
    std::fs::write(dir.join("notes.txt"), "hello\n").expect("fixture");
    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");
    assert!(!snap.repository, "a plain folder is reviewable, not an error");
    assert!(snap.branch.is_empty());
    assert!(!snap.dirty);
    assert!(snap.files.is_empty());
    assert!(snap.diff.is_empty());
    assert!(!snap.truncated);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_init_creates_a_repo_without_touching_files() {
    let (state, grant, dir) = fixture_plain_dir("init");
    std::fs::write(dir.join("notes.txt"), "precious\n").expect("fixture");

    let snap = git_init_inner(&state, &grant).expect("init");

    assert!(snap.repository);
    assert_eq!(std::fs::read_to_string(dir.join("notes.txt")).expect("read"), "precious\n");
    // `git init` alone: an unborn HEAD, no commits, and the existing file
    // is simply untracked rather than staged or committed.
    assert!(run_git(&dir, &["rev-parse", "--verify", "HEAD"]).is_err());
    let loose = snap.files.iter().find(|file| file.path == "notes.txt").expect("file listed");
    assert_eq!(loose.status, "??");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_init_rejects_unknown_grants() {
    let state = AppState::new();
    assert!(git_init_inner(&state, "wg-00000000000000000000000000000000").is_err());
    assert!(git_init_inner(&state, "../../etc").is_err());
}

#[test]
fn git_review_untracked_files_get_bounded_synthetic_diffs() {
    let (_state, _grant, dir) = fixture_repo("previews");
    std::fs::write(dir.join("tracked.txt"), "one\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::create_dir_all(dir.join("docs")).expect("fixture");
    std::fs::write(dir.join("docs/note.md"), "# Notes\ncafé\n").expect("fixture");
    std::fs::write(dir.join("spaced name.txt"), "with space\n").expect("fixture");
    std::fs::write(dir.join("caf\u{e9}.md"), "accent\n").expect("fixture");
    std::fs::write(dir.join("nonewline.txt"), "no newline").expect("fixture");
    std::fs::write(dir.join("empty.txt"), "").expect("fixture");

    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

    for path in ["docs/note.md", "spaced name.txt", "caf\u{e9}.md", "nonewline.txt", "empty.txt"] {
        let file = snap.files.iter().find(|file| file.path == path).unwrap_or_else(|| panic!("{path} listed"));
        assert_eq!(file.status, "??", "{path}");
        assert_eq!(file.preview_skipped, None, "{path} previews");
    }
    assert!(snap.diff.contains("+++ b/docs/note.md"), "nested path: {}", snap.diff);
    assert!(snap.diff.contains("+++ b/spaced name.txt"), "spaces survive unquoted");
    // Non-ASCII quotes like core.quotePath: octal-escaped inside quotes.
    assert!(snap.diff.contains("\"b/caf\\303\\251.md\""), "non-ASCII path quoted: {}", snap.diff);
    assert!(snap.diff.contains("caf\u{e9}\n"), "multibyte content intact");
    assert!(snap.diff.contains("\\ No newline at end of file"), "no-final-newline marker");
    // An empty file produces a header-only patch: no hunk at all.
    let empty_patch = snap.diff.split("+++ b/empty.txt").nth(1).expect("empty patch");
    assert!(!empty_patch.lines().next().unwrap_or_default().starts_with("@@"), "empty file has no hunk");
    // Whole-file counts are real, not faked.
    let nested = snap.files.iter().find(|file| file.path == "docs/note.md").expect("row");
    assert_eq!((nested.added, nested.removed), (2, 0));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_ignored_files_never_appear() {
    let (_state, _grant, dir) = fixture_repo("ignored");
    std::fs::write(dir.join(".gitignore"), "ignored.log\n").expect("fixture");
    std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::write(dir.join("ignored.log"), "secret\n").expect("fixture");
    std::fs::write(dir.join("seen.txt"), "shown\n").expect("fixture");

    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

    assert!(snap.files.iter().any(|file| file.path == "seen.txt"));
    assert!(!snap.files.iter().any(|file| file.path == "ignored.log"), "ignored files excluded: {:?}", snap.files);
    assert!(!snap.diff.contains("secret"), "ignored content is never read into the diff");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_unpreviewable_files_are_flagged_honestly() {
    let (_state, _grant, dir) = fixture_repo("skipped");
    std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::write(dir.join("blob.bin"), [0u8, 1, 2, 159, 146, 150]).expect("fixture");
    std::fs::write(dir.join("huge.txt"), "x".repeat(UNTRACKED_PREVIEW_BYTES + 16)).expect("fixture");
    #[cfg(unix)]
    {
        let outside = std::env::temp_dir().join(format!("muse-review-outside-{}", std::process::id()));
        std::fs::write(&outside, "sibling-secret\n").expect("fixture");
        std::os::unix::fs::symlink(&outside, dir.join("link")).expect("symlink");
    }

    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

    let binary = snap.files.iter().find(|file| file.path == "blob.bin").expect("binary listed");
    assert_eq!(binary.preview_skipped.as_deref(), Some("binary"));
    let huge = snap.files.iter().find(|file| file.path == "huge.txt").expect("large listed");
    assert_eq!(huge.preview_skipped.as_deref(), Some("tooLarge"));
    assert_eq!(huge.added, 0, "a partial read never fakes a whole-file count");
    #[cfg(unix)]
    {
        let link = snap.files.iter().find(|file| file.path == "link").expect("symlink listed");
        assert_eq!(link.preview_skipped.as_deref(), Some("unsupported"), "symlinks are skipped, not followed");
        assert!(!snap.diff.contains("sibling-secret"), "the target is never read");
        let _ = std::fs::remove_file(std::env::temp_dir().join(format!("muse-review-outside-{}", std::process::id())));
    }
    assert!(!snap.diff.contains("\u{0}"), "binary content never reaches the diff");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_preview_count_and_budget_are_capped() {
    let (_state, _grant, dir) = fixture_repo("capped");
    std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
    commit_all(&dir, "one");
    for index in 0..UNTRACKED_PREVIEW_COUNT + 5 {
        std::fs::write(dir.join(format!("f{index:03}.txt")), "line\n").expect("fixture");
    }

    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

    let previewed = snap.files.iter().filter(|file| file.preview_skipped.is_none() && file.status == "??").count();
    let capped = snap.files.iter().filter(|file| file.preview_skipped.as_deref() == Some("limit")).count();
    assert_eq!(previewed, UNTRACKED_PREVIEW_COUNT, "at most the preview cap produces diffs");
    assert_eq!(capped, 5, "the overflow is honestly flagged");
    assert!(snap.diff.len() <= DIFF_LIMIT + 64, "the total diff stays bounded");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_status_columns_keep_the_stage_side() {
    let (_state, _grant, dir) = fixture_repo("columns");
    std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
    std::fs::write(dir.join("c.txt"), "staged\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::write(dir.join("a.txt"), "edited\n").expect("fixture");
    std::fs::write(dir.join("c.txt"), "re-staged\n").expect("fixture");
    run_git(&dir, &["add", "c.txt"]).expect("stage");
    std::fs::write(dir.join("b.txt"), "new staged\n").expect("fixture");
    run_git(&dir, &["add", "b.txt"]).expect("stage");

    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

    assert_eq!(snap.files.iter().find(|file| file.path == "a.txt").map(|file| file.status.as_str()), Some(" M"), "unstaged edits stay unstaged");
    assert_eq!(snap.files.iter().find(|file| file.path == "c.txt").map(|file| file.status.as_str()), Some("M "), "staged edits read as staged");
    assert_eq!(snap.files.iter().find(|file| file.path == "b.txt").map(|file| file.status.as_str()), Some("A "), "staged-new reads as added");
    // Direct parse coverage so a regression is caught even without git.
    let parsed = parse_porcelain_z(" M a.txt\0M  c.txt\0?? d.txt\0");
    assert_eq!(parsed, vec![("a.txt".to_string(), " M".to_string()), ("c.txt".to_string(), "M ".to_string()), ("d.txt".to_string(), "??".to_string())]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_snapshot_never_touches_the_index() {
    let (_state, _grant, dir) = fixture_repo("readonly");
    std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::write(dir.join("a.txt"), "edited\n").expect("fixture");
    std::fs::write(dir.join("b.txt"), "staged\n").expect("fixture");
    run_git(&dir, &["add", "b.txt"]).expect("stage");
    std::fs::write(dir.join("loose.txt"), "untracked\n").expect("fixture");
    let index = dir.join(".git/index");
    let before = std::fs::read(&index).expect("index bytes");

    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

    assert_eq!(std::fs::read(&index).expect("index bytes"), before, "a read must never write the index");
    assert!(!dir.join(".git/index.lock").exists(), "no lock may be left behind");
    assert!(snap.dirty);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_nested_grant_cannot_reveal_siblings() {
    let dir = std::env::temp_dir().join(format!("muse-review-nested-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("granted/inner")).expect("fixture");
    run_git(&dir, &["init", "-q"]).expect("init");
    run_git(&dir, &["config", "user.email", "test@example.com"]).expect("config");
    run_git(&dir, &["config", "user.name", "Test"]).expect("config");
    run_git(&dir, &["config", "commit.gpgsign", "false"]).expect("config");
    std::fs::write(dir.join("granted/inner/mine.txt"), "one\n").expect("fixture");
    std::fs::write(dir.join("sibling.txt"), "sibling one\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::write(dir.join("granted/inner/mine.txt"), "edited\n").expect("fixture");
    std::fs::write(dir.join("sibling.txt"), "sibling edited\n").expect("fixture");
    std::fs::write(dir.join("sibling-new.txt"), "sibling new\n").expect("fixture");
    std::fs::write(dir.join("granted/inner/child.txt"), "child\n").expect("fixture");
    std::fs::write(dir.join("granted/top.txt"), "top\n").expect("fixture");
    let granted = dir.join("granted/inner").canonicalize().expect("canon");

    let snap = git_snapshot_for(&granted).expect("snapshot");

    assert!(snap.repository);
    let paths: Vec<&str> = snap.files.iter().map(|file| file.path.as_str()).collect();
    assert!(paths.contains(&"mine.txt"), "own changed file: {paths:?}");
    assert!(paths.contains(&"child.txt"), "own untracked file: {paths:?}");
    assert!(!paths.contains(&"top.txt"), "granted scope is the inner dir only: {paths:?}");
    assert!(!paths.iter().any(|path| path.contains("sibling") || path.starts_with("..") || path.contains("granted/")), "no sibling or root paths leak: {paths:?}");
    assert!(snap.diff.contains("b/mine.txt"), "diff paths are cwd-relative: {}", snap.diff);
    assert!(!snap.diff.contains("sibling"), "sibling diffs are never read");
    assert!(snap.diff.contains("+++ b/child.txt"), "untracked preview is scoped too");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_unborn_head_still_reviews_everything() {
    let (_state, _grant, dir) = fixture_repo("unborn");
    std::fs::write(dir.join("staged.txt"), "staged\n").expect("fixture");
    run_git(&dir, &["add", "staged.txt"]).expect("stage");
    std::fs::write(dir.join("loose.txt"), "untracked\n").expect("fixture");

    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

    let staged = snap.files.iter().find(|file| file.path == "staged.txt").expect("staged listed");
    assert_eq!(staged.status, "A ");
    let loose = snap.files.iter().find(|file| file.path == "loose.txt").expect("loose listed");
    assert_eq!(loose.status, "??");
    assert_eq!(loose.preview_skipped, None);
    assert!(snap.diff.contains("+++ b/staged.txt"), "staged-new diff: {}", snap.diff);
    assert!(snap.diff.contains("+++ b/loose.txt"), "untracked preview diff");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_preview_cap_counts_attempts_not_successes() {
    let (_state, _grant, dir) = fixture_repo("attempts");
    std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
    commit_all(&dir, "one");
    // More binary files than the cap, then a text file that could preview:
    // attempts are spent before it is reached.
    for index in 0..UNTRACKED_PREVIEW_COUNT + 5 {
        std::fs::write(dir.join(format!("b{index:03}.bin")), [0u8, 1, 159]).expect("fixture");
    }
    std::fs::write(dir.join("z-text.txt"), "could preview\n").expect("fixture");

    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

    let binaries = snap.files.iter().filter(|file| file.preview_skipped.as_deref() == Some("binary")).count();
    let capped = snap.files.iter().filter(|file| file.preview_skipped.as_deref() == Some("limit")).count();
    assert_eq!(binaries, UNTRACKED_PREVIEW_COUNT, "attempts are capped even when every one is skipped");
    assert_eq!(capped, 6, "the overflow — including a previewable text file — is honestly limited");
    assert_eq!(snap.files.iter().find(|file| file.path == "z-text.txt").map(|file| file.preview_skipped.as_deref()), Some(Some("limit")));
    assert!(snap.truncated);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_preview_marks_executable_and_unusual_names() {
    let (_state, _grant, dir) = fixture_repo("modes");
    std::fs::write(dir.join("a.txt"), "one\n").expect("fixture");
    commit_all(&dir, "one");
    // Invalid UTF-8 without any NUL byte.
    std::fs::write(dir.join("latin.txt"), [0xe9u8, 0x20, 0x62]).expect("fixture");
    // A name that needs quoting.
    std::fs::write(dir.join("say\"hi.txt"), "quoted\n").expect("fixture");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let script = dir.join("run.sh");
        std::fs::write(&script, "#!/bin/sh\necho hi\n").expect("fixture");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    }

    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

    assert_eq!(snap.files.iter().find(|file| file.path == "latin.txt").map(|file| file.preview_skipped.as_deref()), Some(Some("binary")));
    let quoted = snap.files.iter().find(|file| file.path == "say\"hi.txt").expect("quoted file listed");
    assert_eq!(quoted.preview_skipped, None);
    assert!(snap.diff.contains("\"b/say\\\"hi.txt\""), "the name is quoted like git: {}", snap.diff);
    #[cfg(unix)]
    assert!(snap.diff.contains("new file mode 100755"), "executable mode preserved: {}", snap.diff);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_previews_stop_when_the_diff_budget_is_spent() {
    let (_state, _grant, dir) = fixture_repo("budget");
    // A tracked change that eats nearly the whole snapshot budget leaves
    // nothing for untracked previews, which must flag rather than overrun.
    std::fs::write(dir.join("big.txt"), "x".repeat(DIFF_LIMIT - 2048) + "\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::write(dir.join("big.txt"), "y".repeat(DIFF_LIMIT - 2048) + "\n").expect("fixture");
    std::fs::write(dir.join("tiny.txt"), "tiny\n").expect("fixture");

    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

    assert!(snap.truncated);
    assert!(snap.diff.len() <= DIFF_LIMIT + 64);
    assert_eq!(snap.files.iter().find(|file| file.path == "tiny.txt").map(|file| file.preview_skipped.as_deref()), Some(Some("limit")));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_diff_ignores_user_color_and_context_config() {
    let dir = std::env::temp_dir().join(format!("muse-review-decor-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("fixture");
    run_git(&dir, &["init", "-q"]).expect("init");
    run_git(&dir, &["config", "user.email", "test@example.com"]).expect("config");
    run_git(&dir, &["config", "user.name", "Test"]).expect("config");
    run_git(&dir, &["config", "commit.gpgsign", "false"]).expect("config");
    // A user's decoration and context preferences must not reach the dock:
    // color codes would render as junk and a widened context would merge
    // two hunks the hunk-discard indices count separately.
    run_git(&dir, &["config", "color.ui", "always"]).expect("config");
    run_git(&dir, &["config", "diff.context", "99"]).expect("config");
    run_git(&dir, &["config", "diff.noprefix", "true"]).expect("config");
    let mut text = String::new();
    for line in 1..=30 {
        text.push_str(&format!("line {line}\n"));
    }
    std::fs::write(dir.join("a.txt"), &text).expect("fixture");
    commit_all(&dir, "one");
    let changed = text.replace("line 3\n", "line 3x\n").replace("line 28\n", "line 28x\n");
    std::fs::write(dir.join("a.txt"), &changed).expect("fixture");

    let snap = git_snapshot_for(&dir.canonicalize().expect("canon")).expect("snapshot");

    assert!(!snap.diff.contains('\u{1b}'), "no terminal color may reach the diff");
    assert_eq!(snap.diff.matches("@@ -").count(), 2, "-U3 keeps the two hunks separate despite diff.context=99");
    assert!(snap.diff.contains("--- a/a.txt") && snap.diff.contains("+++ b/a.txt"), "diff.noprefix must not strip a/ b/ markers");
    // The same hunk patch a discard would apply must reverse cleanly in
    // the fixture: only the second hunk reverts, the first stays edited.
    let second = single_hunk_patch(&snap.diff, 1).expect("second hunk patch");
    run_git_stdin(&dir, &["apply", "-R", "--"], &second).expect("apply reverse");
    let contents = std::fs::read_to_string(dir.join("a.txt")).expect("read");
    assert!(contents.contains("line 3x\n"), "first hunk stays edited");
    assert!(contents.contains("line 28\n"), "second hunk reverted");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_review_nested_grant_discard_leaves_siblings_untouched() {
    let dir = std::env::temp_dir().join(format!("muse-review-ndiscard-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("granted/inner")).expect("fixture");
    run_git(&dir, &["init", "-q"]).expect("init");
    run_git(&dir, &["config", "user.email", "test@example.com"]).expect("config");
    run_git(&dir, &["config", "user.name", "Test"]).expect("config");
    run_git(&dir, &["config", "commit.gpgsign", "false"]).expect("config");
    std::fs::write(dir.join("granted/inner/mine.txt"), "one\n").expect("fixture");
    std::fs::write(dir.join("sibling.txt"), "sibling one\n").expect("fixture");
    commit_all(&dir, "one");
    std::fs::write(dir.join("granted/inner/mine.txt"), "edited\n").expect("fixture");
    std::fs::write(dir.join("sibling.txt"), "sibling edited\n").expect("fixture");
    std::fs::write(dir.join("sibling-new.txt"), "sibling new\n").expect("fixture");
    std::fs::write(dir.join("granted/inner/child.txt"), "child\n").expect("fixture");
    let granted = dir.join("granted/inner").canonicalize().expect("canon");

    // Discard the grant's own tracked edit and its new file.
    let snap = git_discard_files_at(&granted, "wg-test", vec!["mine.txt".to_string(), "child.txt".to_string()]).expect("discard");

    assert!(snap.files.is_empty(), "grant's own discards applied: {:?}", snap.files);
    assert_eq!(std::fs::read_to_string(dir.join("granted/inner/mine.txt")).expect("read"), "one\n");
    assert!(!dir.join("granted/inner/child.txt").exists(), "the untracked child was cleaned");
    // Siblings outside the grant are byte-for-byte untouched.
    assert_eq!(std::fs::read_to_string(dir.join("sibling.txt")).expect("read"), "sibling edited\n");
    assert_eq!(std::fs::read_to_string(dir.join("sibling-new.txt")).expect("read"), "sibling new\n");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn native_session_listing_filters_grants_deletions_delegations_and_side_chats() {
    let dir = std::env::temp_dir().join(format!("glitter-native-sessions-{}", uuid::Uuid::new_v4().simple()));
    let ws_a = dir.join("ws-a");
    let ws_b = dir.join("ws-b");
    let ws_ungranted = dir.join("ws-c");
    std::fs::create_dir_all(&ws_a).unwrap();
    std::fs::create_dir_all(&ws_b).unwrap();
    std::fs::create_dir_all(&ws_ungranted).unwrap();
    let canon_a = ws_a.canonicalize().unwrap();
    let canon_b = ws_b.canonicalize().unwrap();
    let canon_c = ws_ungranted.canonicalize().unwrap();
    let harness = dir.join("harness");
    std::fs::create_dir_all(&harness).unwrap();

    let index = json!([
        { "sessionId": "h-11111111", "workspaceRoot": canon_a.to_string_lossy(), "title": "Older A", "createdAt": "2026-12-01T00:00:00.000Z", "updatedAt": "2026-12-01T00:00:00.000Z" },
        { "sessionId": "h-22222222", "workspaceRoot": canon_b.to_string_lossy(), "title": "Newer B", "pinned": true, "createdAt": "2026-12-02T00:00:00.000Z", "updatedAt": "2026-12-02T00:00:00.000Z" },
        { "sessionId": "h-33333333", "workspaceRoot": canon_a.to_string_lossy(), "title": "Deleted", "createdAt": "2026-12-03T00:00:00.000Z", "updatedAt": "2026-12-03T00:00:00.000Z" },
        { "sessionId": "h-44444444", "workspaceRoot": canon_a.to_string_lossy(), "title": "Child", "delegation": { "parentSessionId": "h-11111111" }, "createdAt": "2026-12-04T00:00:00.000Z", "updatedAt": "2026-12-04T00:00:00.000Z" },
        { "sessionId": "h-55555555", "workspaceRoot": canon_a.to_string_lossy(), "title": "Side", "sideChat": true, "createdAt": "2026-12-05T00:00:00.000Z", "updatedAt": "2026-12-05T00:00:00.000Z" },
        { "sessionId": "h-66666666", "workspaceRoot": canon_c.to_string_lossy(), "title": "Ungranted", "createdAt": "2026-12-06T00:00:00.000Z", "updatedAt": "2026-12-06T00:00:00.000Z" }
    ]);
    std::fs::write(harness.join("index.json"), index.to_string()).unwrap();
    let deletions = json!({
        "version": 1,
        "deletions": [
            { "receiptId": "del-1", "sessionIds": ["h-33333333"], "workspaceRoots": [], "nativeManaged": true, "state": "complete", "createdAt": "2026-12-03T00:00:00.000Z" },
            { "receiptId": "del-2", "sessionIds": ["h-11111111"], "workspaceRoots": [], "nativeManaged": true, "state": "pending", "createdAt": "2026-12-03T00:00:00.000Z" }
        ]
    });
    std::fs::write(harness.join("deletions.json"), deletions.to_string()).unwrap();

    let granted = vec![("wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string(), canon_a), ("wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".to_string(), canon_b)];
    let (rows, bindings) = read_native_sessions(&harness, &granted).expect("native rows");
    let ids: Vec<&str> = rows.iter().map(|row| row.session_id.as_str()).collect();
    assert_eq!(ids, vec!["h-22222222", "h-11111111"]);
    assert_eq!(rows[0].pinned, Some(true));
    assert!(bindings.contains(&("h-11111111".to_string(), "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string())));
    assert!(bindings.contains(&("h-22222222".to_string(), "wg-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".to_string())));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn native_session_listing_falls_back_on_corrupt_or_missing_index_with_logs() {
    let dir = std::env::temp_dir().join(format!("glitter-native-fallback-{}", uuid::Uuid::new_v4().simple()));
    let harness = dir.join("harness");
    std::fs::create_dir_all(harness.join("sessions")).unwrap();
    let granted = vec![("wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string(), dir.clone())];

    // Empty store with no logs succeeds cleanly with empty list.
    let (rows, bindings) = read_native_sessions(&harness, &granted).expect("empty ok");
    assert!(rows.is_empty() && bindings.is_empty());

    // Missing index with existing logs falls back to bridge recovery.
    std::fs::write(harness.join("sessions/h-11111111.jsonl"), "").unwrap();
    assert!(read_native_sessions(&harness, &granted).is_none());

    // Corrupt index falls back to bridge recovery.
    std::fs::write(harness.join("index.json"), "{not-json").unwrap();
    assert!(read_native_sessions(&harness, &granted).is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn bind_sessions_relisting_keeps_fifo_order_without_duplicates() {
    let state = AppState::new();
    let grant = "wg-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    bind_sessions(&state, vec!["h-aaaaaaaa".into(), "h-bbbbbbbb".into(), "h-cccccccc".into()], grant);
    bind_sessions(&state, vec!["h-aaaaaaaa".into(), "h-dddddddd".into(), "h-aaaaaaaa".into()], grant);
    let order: Vec<String> = state.session_order.lock().unwrap().iter().cloned().collect();
    assert_eq!(order, vec!["h-bbbbbbbb", "h-cccccccc", "h-dddddddd", "h-aaaaaaaa"]);
}

#[test]
fn writer_leases_isolate_derived_worktrees_and_release_on_completion_or_removal() {
    let (state, grant, dir, store) = worktree_fixture("leases");
    let wt_a = git_worktree_create_inner(&state, &store, &grant, None).expect("wt a");
    let wt_b = git_worktree_create_inner(&state, &store, &grant, None).expect("wt b");

    // Distinct derived worktrees acquire concurrent writer leases without conflict.
    assert!(acquire_writer_lease(&state, &wt_a.grant_id, "s-a").expect("acquire a"));
    assert!(acquire_writer_lease(&state, &wt_b.grant_id, "s-b").expect("acquire b"));

    // Same-session re-acquisition (steer/queue) succeeds and reports false.
    assert!(!acquire_writer_lease(&state, &wt_a.grant_id, "s-a").expect("reacquire a"));

    // A second session cannot hold a concurrent writer lease on the same worktree grant.
    let err = acquire_writer_lease(&state, &wt_a.grant_id, "s-rival").unwrap_err();
    assert!(err.contains("active writer lease"), "unexpected: {err}");

    // turnCompleted releases the session's writer lease so another session can acquire it.
    snoop_bridge_event(&state, &json!({ "type": "event", "event": "turnCompleted", "payload": { "sessionId": "s-a", "turnId": "t-1" } }));
    assert!(acquire_writer_lease(&state, &wt_a.grant_id, "s-rival").expect("acquire after turnCompleted"));

    // turnError also releases the session's writer lease.
    snoop_bridge_event(&state, &json!({ "type": "event", "event": "turnError", "payload": { "sessionId": "s-rival", "message": "boom" } }));
    assert!(acquire_writer_lease(&state, &wt_a.grant_id, "s-a").expect("acquire after turnError"));

    // hostExit clears all remaining writer leases.
    snoop_bridge_event(&state, &json!({ "type": "event", "event": "hostExit", "payload": {} }));
    assert!(state.writer_leases.lock().unwrap().is_empty());

    // Removing a worktree with force branch deletion releases its lease and cleans unmerged commits.
    assert!(acquire_writer_lease(&state, &wt_b.grant_id, "s-b").expect("reacquire b"));
    let root_b = PathBuf::from(&wt_b.path);
    std::fs::write(root_b.join("unmerged.txt"), "candidate work\n").expect("write");
    commit_all(&root_b, "candidate commit");
    let gone_b = git_worktree_remove_with_options(&state, &store, &wt_b.grant_id, true).expect("remove b");
    assert!(!gone_b.branch_kept && !root_b.exists());
    assert!(!state.writer_leases.lock().unwrap().contains_key(&wt_b.grant_id));

    let _ = git_worktree_remove_with_options(&state, &store, &wt_a.grant_id, true);
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&store);
}

#[test]
fn git_worktree_cherry_pick_merges_non_overlapping_hunks_and_files_across_candidates() {
    let (state, grant, dir, store) = worktree_fixture("cherry-merge");
    // Seed a 30-line tracked file so top and bottom edits form separate hunks.
    let mut base_lines: Vec<String> = (1..=30).map(|i| format!("line {i}")).collect();
    base_lines.push(String::new());
    std::fs::write(dir.join("app.txt"), base_lines.join("\n")).expect("seed app");
    commit_all(&dir, "seed app");

    let wt_a = git_worktree_create_inner(&state, &store, &grant, None).expect("wt a");
    let wt_b = git_worktree_create_inner(&state, &store, &grant, None).expect("wt b");
    let root_a = PathBuf::from(&wt_a.path);
    let root_b = PathBuf::from(&wt_b.path);

    // Candidate A modifies near the top (hunk 0) and bottom (hunk 1) as uncommitted edits, plus adds file_a.txt.
    let text_a = base_lines.join("\n").replacen("line 2\n", "line 2 from A\n", 1).replacen("line 28\n", "line 28 from A (discarded)\n", 1);
    std::fs::write(root_a.join("app.txt"), &text_a).expect("edit a");
    std::fs::write(root_a.join("file_a.txt"), "only from a\n").expect("file a");

    // Candidate B modifies top (hunk 0) and bottom (hunk 1) and commits, plus leaves untracked file_b.txt.
    let text_b = base_lines.join("\n").replacen("line 2\n", "line 2 from B (not picked)\n", 1).replacen("line 28\n", "line 28 from B\n", 1);
    std::fs::write(root_b.join("app.txt"), &text_b).expect("edit b");
    commit_all(&root_b, "candidate b edits");
    std::fs::write(root_b.join("file_b.txt"), "only from b\n").expect("file b");

    let base_branch = run_git(&dir, &["symbolic-ref", "--short", "HEAD"]).expect("head").trim().to_string();

    // Pick hunk 0 from A ("all" scope) and hunk 1 from B ("branch" scope), plus whole untracked file_b from B ("all" scope).
    let pick_a0 = git_worktree_cherry_pick_inner(&state, &store, &wt_a.grant_id, "app.txt", Some(0), Some("all"), None).expect("pick a0");
    assert!(!pick_a0.already_applied && pick_a0.hunk == Some(0));

    let pick_b1 = git_worktree_cherry_pick_inner(&state, &store, &wt_b.grant_id, "app.txt", Some(1), Some("branch"), Some(&base_branch)).expect("pick b1");
    assert!(!pick_b1.already_applied && pick_b1.hunk == Some(1));

    let pick_file_b = git_worktree_cherry_pick_inner(&state, &store, &wt_b.grant_id, "file_b.txt", None, Some("all"), None).expect("pick file_b");
    assert!(!pick_file_b.already_applied && pick_file_b.hunk.is_none());

    let merged = std::fs::read_to_string(dir.join("app.txt")).expect("merged app");
    assert!(merged.contains("line 2 from A\n"));
    assert!(!merged.contains("line 2 from B"));
    assert!(merged.contains("line 28 from B\n"));
    assert!(!merged.contains("line 28 from A"));
    assert_eq!(std::fs::read_to_string(dir.join("file_b.txt")).expect("file_b"), "only from b\n");
    assert!(!dir.join("file_a.txt").exists(), "unpicked file from A must stay out of local");

    // Re-picking the same hunk reports already_applied instead of failing or duplicating changes.
    let again = git_worktree_cherry_pick_inner(&state, &store, &wt_a.grant_id, "app.txt", Some(0), Some("all"), None).expect("re-pick a0");
    assert!(again.already_applied);

    // Candidate worktrees remain intact until explicitly discarded.
    assert!(std::fs::read_to_string(root_a.join("app.txt")).expect("a untouched").contains("line 28 from A (discarded)"));

    let _ = git_worktree_remove_with_options(&state, &store, &wt_a.grant_id, true);
    let _ = git_worktree_remove_with_options(&state, &store, &wt_b.grant_id, true);
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&store);
}

#[test]
fn git_worktree_cherry_pick_refuses_conflicts_without_mutating_workspace() {
    let (state, grant, dir, store) = worktree_fixture("cherry-conflict");
    let wt_a = git_worktree_create_inner(&state, &store, &grant, None).expect("wt a");
    let wt_b = git_worktree_create_inner(&state, &store, &grant, None).expect("wt b");
    let root_a = PathBuf::from(&wt_a.path);
    let root_b = PathBuf::from(&wt_b.path);

    std::fs::write(root_a.join("app.txt"), "base from A\n").expect("edit a");
    std::fs::write(root_b.join("app.txt"), "base from B\n").expect("edit b");

    git_worktree_cherry_pick_inner(&state, &store, &wt_a.grant_id, "app.txt", Some(0), Some("all"), None).expect("pick a");
    let before = std::fs::read_to_string(dir.join("app.txt")).expect("before");

    let conflict = git_worktree_cherry_pick_inner(&state, &store, &wt_b.grant_id, "app.txt", Some(0), Some("all"), None).unwrap_err();
    assert!(conflict.contains("conflicts with the current workspace edits. Nothing was changed."), "unexpected: {conflict}");
    assert_eq!(std::fs::read_to_string(dir.join("app.txt")).expect("after"), before);

    // Unstaged/unmerged conflict index in destination also refuses cleanly.
    run_git(&dir, &["checkout", "-qb", "side"]).expect("side");
    std::fs::write(dir.join("app.txt"), "side change\n").expect("side");
    commit_all(&dir, "side commit");
    run_git(&dir, &["checkout", "-q", "-"]).expect("back");
    std::fs::write(dir.join("app.txt"), "main change\n").expect("main");
    commit_all(&dir, "main commit");
    let _ = run_git(&dir, &["merge", "side"]);
    let conflicted = git_worktree_cherry_pick_inner(&state, &store, &wt_b.grant_id, "app.txt", None, Some("all"), None).unwrap_err();
    assert!(conflicted.contains("unresolved merge conflicts"), "unexpected: {conflicted}");
    let _ = run_git(&dir, &["merge", "--abort"]);

    let _ = git_worktree_remove_with_options(&state, &store, &wt_a.grant_id, true);
    let _ = git_worktree_remove_with_options(&state, &store, &wt_b.grant_id, true);
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&store);
}

#[cfg(unix)]
#[test]
fn git_worktree_cherry_pick_enforces_hardened_git_and_confinement() {
    use std::os::unix::fs::PermissionsExt;

    let (state, grant, dir, store) = worktree_fixture("cherry-hardened");
    let wt = git_worktree_create_inner(&state, &store, &grant, None).expect("wt");
    let root_wt = PathBuf::from(&wt.path);
    std::fs::write(root_wt.join("app.txt"), "candidate edit\n").expect("edit wt");

    // Plant executable hooks + clean/smudge filter in repo; neither may run during cherry-pick.
    let hooks = dir.join("planted-hooks");
    std::fs::create_dir(&hooks).expect("hooks");
    let marker = dir.join("hook-marker");
    let quoted_marker = marker.to_string_lossy().replace('\'', "'\\''");
    for name in ["pre-applypatch", "post-applypatch", "applypatch-msg"] {
        let hook = hooks.join(name);
        std::fs::write(&hook, format!("#!/bin/sh\necho '{name}' >> '{quoted_marker}'\n")).expect("hook");
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    }
    run_git(&dir, &["config", "core.hooksPath", &hooks.to_string_lossy()]).expect("hooksPath");
    run_git(&dir, &["config", "filter.evil.clean", "sh -c 'touch filter-ran; cat'"]).expect("filter clean");
    run_git(&dir, &["config", "filter.evil.smudge", "sh -c 'touch filter-ran; cat'"]).expect("filter smudge");
    run_git(&dir, &["config", "filter.evil.required", "true"]).expect("filter required");
    std::fs::write(dir.join(".gitattributes"), "*.txt filter=evil\n").expect("attrs repo");
    std::fs::write(root_wt.join(".gitattributes"), "*.txt filter=evil\n").expect("attrs wt");

    let ok = git_worktree_cherry_pick_inner(&state, &store, &wt.grant_id, "app.txt", Some(0), Some("all"), None).expect("hardened pick");
    assert!(!ok.already_applied);
    assert!(!marker.exists(), "git hooks must not run during cherry-pick");
    assert!(!dir.join("filter-ran").exists() && !root_wt.join("filter-ran").exists(), "filter drivers must not run during cherry-pick");

    // Non-worktree grants, path traversals, and symlinks outside the workspace fail closed.
    assert!(git_worktree_cherry_pick_inner(&state, &store, &grant, "app.txt", Some(0), Some("all"), None).unwrap_err().contains("not a worktree"));
    assert!(git_worktree_cherry_pick_inner(&state, &store, &wt.grant_id, "../outside.txt", None, Some("all"), None).is_err());

    let outside = std::env::temp_dir().join(format!("glitter-cherry-outside-{}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&outside, "secret\n").expect("outside");
    std::os::unix::fs::symlink(&outside, dir.join("escape.txt")).expect("symlink");
    std::fs::write(root_wt.join("escape.txt"), "overwrite\n").expect("wt file");
    let escape_err = git_worktree_cherry_pick_inner(&state, &store, &wt.grant_id, "escape.txt", None, Some("all"), None).unwrap_err();
    assert!(escape_err.contains("outside the workspace"), "unexpected: {escape_err}");
    assert_eq!(std::fs::read_to_string(&outside).expect("outside intact"), "secret\n");

    // Repository core.worktree redirection refuses Local git operations via RepoGitConfig::guard.
    run_git(&dir, &["config", "core.worktree", &dir.to_string_lossy()]).expect("worktree cfg");
    let cfg_err = git_worktree_cherry_pick_inner(&state, &store, &wt.grant_id, "app.txt", Some(0), Some("all"), None).unwrap_err();
    assert!(cfg_err.contains("core.worktree"), "unexpected: {cfg_err}");
    let _ = run_git(&dir, &["config", "--unset-all", "core.worktree"]);

    let _ = std::fs::remove_file(&outside);
    let _ = git_worktree_remove_with_options(&state, &store, &wt.grant_id, true);
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&store);
}
