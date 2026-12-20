//! Sources.

use super::*;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubSource {
    pub owner: String,
    pub repo: String,
    /// A branch, tag or commit; `None` is the default branch.
    #[serde(rename = "ref", default)]
    pub reference: Option<String>,
    /// A folder inside the repository, `""` for its root.
    #[serde(default)]
    pub path: String,
}

impl GithubSource {
    pub(super) fn clone_url(&self) -> String {
        format!("https://github.com/{}/{}.git", self.owner, self.repo)
    }

    pub(super) fn web_url(&self, commit: Option<&str>) -> String {
        let base = format!("https://github.com/{}/{}", self.owner, self.repo);
        if self.path.is_empty() && self.reference.is_none() && commit.is_none() {
            return base;
        }
        let at = commit.or(self.reference.as_deref()).unwrap_or("HEAD");
        if self.path.is_empty() {
            format!("{base}/tree/{at}")
        } else {
            format!("{base}/tree/{at}/{}", self.path)
        }
    }

    /// What the user would type to get this source again.
    pub(super) fn spec(&self) -> String {
        let mut out = format!("{}/{}", self.owner, self.repo);
        if let Some(reference) = &self.reference {
            out.push('@');
            out.push_str(reference);
        }
        if !self.path.is_empty() {
            out.push(':');
            out.push_str(&self.path);
        }
        out
    }
}

/// A parsed request before a `tree/<ref>/<path>` link has been split: a branch
/// name may contain slashes, so the split waits for the remote's ref list.
#[derive(Debug, PartialEq, Eq)]
pub struct SourceRequest {
    pub owner: String,
    pub repo: String,
    pub reference: Option<String>,
    pub path: String,
    pub tree: Vec<String>,
}

pub(super) fn valid_owner(owner: &str) -> bool {
    !owner.is_empty() && owner.len() <= 39 && owner.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-') && !owner.starts_with('-')
}

pub(super) fn valid_repo(repo: &str) -> bool {
    !repo.is_empty() && repo.len() <= 100 && repo != "." && repo != ".." && repo.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

pub(super) fn valid_reference(reference: &str) -> bool {
    !reference.is_empty()
        && reference.len() <= 200
        && !reference.starts_with('-')
        && !reference.starts_with('/')
        && !reference.ends_with('/')
        && !reference.contains("..")
        && !reference.contains("//")
        && !reference.ends_with(".lock")
        && reference.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b'/'))
}

pub(super) fn is_commit(reference: &str) -> bool {
    reference.len() == 40 && reference.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(super) fn clean_path(path: &str) -> Result<String, String> {
    let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty() && *part != ".").collect();
    if parts.is_empty() {
        return Ok(String::new());
    }
    let joined = parts.join("/");
    if parts.contains(&"..") || safe_relative(&joined).is_none() {
        return Err(format!("{path} is not a folder inside the repository."));
    }
    Ok(joined)
}

/// Read what the user typed: `owner/repo`, `owner/repo@ref`, `owner/repo@ref:path`,
/// `github.com/owner/repo`, an https or ssh clone URL, or a `tree/`/`blob/` link.
pub fn parse_source(input: &str) -> Result<SourceRequest, String> {
    let text = input.trim();
    if text.is_empty() {
        return Err("Paste a GitHub repository link, such as github.com/owner/repo.".into());
    }
    if text.len() > MAX_SOURCE_CHARS || text.chars().any(char::is_whitespace) {
        return Err("That does not look like a GitHub repository link.".into());
    }
    let without_fragment = text.split(['#', '?']).next().unwrap_or(text);
    let rest = if let Some(rest) = without_fragment.strip_prefix("git@github.com:") {
        rest
    } else if let Some(rest) = without_fragment.strip_prefix("github:") {
        rest
    } else {
        let (had_scheme, after) = match without_fragment.find("://") {
            Some(index) => {
                let scheme = without_fragment[..index].to_ascii_lowercase();
                if !matches!(scheme.as_str(), "https" | "http" | "ssh" | "git") {
                    return Err("Only github.com repositories can be added.".into());
                }
                (true, &without_fragment[index + 3..])
            }
            None => (false, without_fragment),
        };
        let after = after.strip_prefix("git@").unwrap_or(after);
        let lowered = after.to_ascii_lowercase();
        if let Some(host) = ["www.github.com/", "github.com/"].iter().find(|host| lowered.starts_with(*host)) {
            &after[host.len()..]
        } else if had_scheme || after.split('/').next().is_some_and(|first| first.contains('.') || first.contains(':')) {
            // An owner never contains a dot, so `gitlab.com/o/r` is a host.
            return Err("Only github.com repositories can be added.".into());
        } else {
            after
        }
    };
    let (rest, inline_path) = match rest.split_once(':') {
        Some((head, path)) => (head, Some(path)),
        None => (rest, None),
    };
    let (rest, inline_ref) = match rest.split_once('@') {
        Some((head, reference)) => (head, Some(reference)),
        None => (rest, None),
    };
    let mut segments: Vec<&str> = rest.split('/').filter(|segment| !segment.is_empty()).collect();
    if segments.len() < 2 {
        return Err("Name the repository as owner/repo.".into());
    }
    let owner = segments.remove(0).to_string();
    let repo = segments.remove(0).trim_end_matches(".git").to_string();
    if !valid_owner(&owner) || !valid_repo(&repo) {
        return Err(format!("{owner}/{repo} is not a valid GitHub repository name."));
    }
    let mut tree = Vec::new();
    if !segments.is_empty() {
        match segments[0] {
            "tree" | "blob" if segments.len() > 1 => {
                tree = segments[1..].iter().map(|segment| segment.to_string()).collect();
                // A `blob/` link points at a file; its folder is what holds the plugin.
                if segments[0] == "blob" && tree.len() > 1 {
                    tree.pop();
                }
            }
            _ => return Err("Paste the repository's address, or a tree/ link into one of its folders.".into()),
        }
    }
    let reference = match inline_ref {
        Some(reference) if valid_reference(reference) => Some(reference.to_string()),
        Some(_) => return Err("That branch, tag or commit name is not valid.".into()),
        None => None,
    };
    if reference.is_some() && !tree.is_empty() {
        return Err("Name the branch either with @ or in the tree/ link, not both.".into());
    }
    for segment in &tree {
        if segment == ".." || segment == "." || segment.contains('\\') {
            return Err("That link leaves the repository.".into());
        }
    }
    let path = clean_path(inline_path.unwrap_or(""))?;
    Ok(SourceRequest { owner, repo, reference, path, tree })
}

/// Split `tree/<segments>` into a ref and a folder: the longest leading run of
/// segments that names a branch or tag wins, then a full commit id, then the
/// first segment.
pub fn split_tree(tree: &[String], refs: &[String]) -> Result<(Option<String>, String), String> {
    if tree.is_empty() {
        return Ok((None, String::new()));
    }
    for take in (1..=tree.len()).rev() {
        let candidate = tree[..take].join("/");
        if refs.iter().any(|name| name == &candidate) {
            return Ok((Some(candidate), clean_path(&tree[take..].join("/"))?));
        }
    }
    let first = &tree[0];
    if !valid_reference(first) {
        return Err("That branch, tag or commit name is not valid.".into());
    }
    Ok((Some(first.clone()), clean_path(&tree[1..].join("/"))?))
}

pub(super) fn parse_ls_remote(output: &str) -> Vec<(String, String)> {
    output
        .lines()
        .filter_map(|line| {
            let (sha, name) = line.split_once('\t')?;
            let short = name.strip_prefix("refs/heads/").or_else(|| name.strip_prefix("refs/tags/")).unwrap_or(name);
            let short = short.strip_suffix("^{}").unwrap_or(short);
            Some((sha.trim().to_string(), short.to_string()))
        })
        .collect()
}

pub(super) fn fetch_commit(dir: &Path, source: &GithubSource, git: Git<'_>) -> Result<String, String> {
    fs::create_dir_all(dir).map_err(|error| format!("Could not create {}: {error}", dir.display()))?;
    let reference = source.reference.clone().unwrap_or_else(|| "HEAD".into());
    git(dir, &["init".into(), "-q".into()])?;
    git(dir, &["fetch".into(), "--depth".into(), "1".into(), "--no-tags".into(), "--no-recurse-submodules".into(), "-q".into(), source.clone_url(), reference])
        .map_err(|error| fetch_problem(source, &error))?;
    git(dir, &["-c".into(), "advice.detachedHead=false".into(), "checkout".into(), "-q".into(), "--detach".into(), "FETCH_HEAD".into()])?;
    let commit = git(dir, &["rev-parse".into(), "HEAD".into()])?.trim().to_string();
    if !is_commit(&commit) {
        return Err("git did not report the fetched commit.".into());
    }
    Ok(commit)
}

pub(super) fn fetch_problem(source: &GithubSource, error: &str) -> String {
    let lowered = error.to_ascii_lowercase();
    let name = format!("{}/{}", source.owner, source.repo);
    if lowered.contains("not found") || lowered.contains("could not read username") || lowered.contains("authentication") || lowered.contains("403") {
        format!("Could not reach {name} on GitHub. Check the name; a private repository needs git credentials for github.com on this Mac.")
    } else if lowered.contains("couldn't find remote ref") || lowered.contains("not our ref") {
        format!("{name} has no branch, tag or commit called {}.", source.reference.as_deref().unwrap_or("HEAD"))
    } else if lowered.contains("timed out") || lowered.contains("could not resolve host") || lowered.contains("unable to access") {
        format!("Could not download {name}. Check your internet connection and try again.")
    } else {
        format!("Could not download {name}: {error}")
    }
}
