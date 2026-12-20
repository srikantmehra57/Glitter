use std::sync::Mutex;

// Serialize access: some platform credential stores do not support concurrent writes.
static CREDENTIAL_LOCK: Mutex<()> = Mutex::new(());

/// The keychain service every entry lives under: the bundle identifier.
pub const SERVICE: &str = "com.glitter.desktop";

/// Workspace grants live in the OS keyring — NOT in a file under AppData,
/// where the store plugin (renderer-reachable, unscopable) could rewrite them.
/// The renderer has no command that writes this entry; it only ever holds ids.
#[cfg(target_os = "macos")]
fn grants_entry() -> Result<keyring::Entry, String> {
    // Test seam (debug builds only): the e2e suite reroutes grants to a
    // throwaway account so the user's real entry is never touched.
    #[cfg(debug_assertions)]
    let account = std::env::var("GLITTER_TEST_GRANTS_ACCOUNT").unwrap_or_else(|_| "workspace-grants".into());
    #[cfg(not(debug_assertions))]
    let account = "workspace-grants";
    keyring::Entry::new(SERVICE, &account).map_err(|_| "Could not access the system credential store".into())
}

pub fn grants_value() -> Result<Option<String>, String> {
    let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "Credential store lock failed")?;
    #[cfg(target_os = "macos")]
    match grants_entry()?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Could not read workspace grants from the system credential store.".into()),
    }
    #[cfg(not(target_os = "macos"))]
    Err("Secure credential storage is unavailable on this platform".into())
}

pub fn grants_store(raw: &str) -> Result<(), String> {
    let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "Credential store lock failed")?;
    #[cfg(target_os = "macos")]
    {
        grants_entry()?.set_password(raw).map_err(|_| "Could not save workspace grants in the system credential store.".into())
    }
    #[cfg(not(target_os = "macos"))]
    Err("Secure credential storage is unavailable on this platform".into())
}

/// A single Keychain record keeps ChatGPT registrations and rotating tokens
/// atomic. These functions are only used by the bundled bridge handshake.
pub fn chatgpt_credentials() -> Result<Option<serde_json::Value>, String> {
    let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "Credential store lock failed")?;
    #[cfg(target_os = "macos")]
    match chatgpt_entry()?.get_password() {
        Ok(value) => serde_json::from_str(&value).map(Some).map_err(|_| "Saved ChatGPT accounts could not be read.".into()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Could not read ChatGPT accounts from the Keychain. Unlock it and try again.".into()),
    }
    #[cfg(not(target_os = "macos"))]
    Err("Secure credential storage is unavailable on this platform".into())
}

pub fn save_chatgpt_credentials(value: &serde_json::Value) -> Result<(), String> {
    let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "Credential store lock failed")?;
    let raw = value.to_string();
    if !value.is_object() || raw.len() > 512 * 1024 {
        return Err("The ChatGPT account record is invalid or too large.".into());
    }
    #[cfg(target_os = "macos")]
    return chatgpt_entry()?.set_password(&raw).map_err(|_| "Could not save the ChatGPT accounts in the Keychain.".into());
    #[cfg(not(target_os = "macos"))]
    Err("Secure credential storage is unavailable on this platform".into())
}

#[cfg(target_os = "macos")]
fn chatgpt_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, "chatgpt-accounts").map_err(|_| "Could not access the system credential store".into())
}

/// Model providers the built-in harness may hold a key for. The bridge's
/// `harness/providers.ts` is the catalog; this list only bounds what the
/// renderer may store, so a forged id can never mint a new entry. Custom
/// endpoints live outside it, under minted `custom-N` ids.
pub const PROVIDER_IDS: &[&str] = &["anthropic", "openai", "google", "openrouter", "cline", "kilo", "meta", "xai", "deepseek", "groq", "mistral", "nvidia", "ollama", "lmstudio"];
/// Web search providers the harness's `web_search` tool may hold a key for
/// (`harness/web.ts`). Stored and masked like model provider keys; each key
/// only ever goes to its own provider's fixed address.
pub const SEARCH_PROVIDER_IDS: &[&str] = &["tavily", "brave", "exa"];

/// A fixed id this app stores a key for: a model provider or a search provider.
fn known_provider(id: &str) -> bool {
    PROVIDER_IDS.contains(&id) || SEARCH_PROVIDER_IDS.contains(&id)
}
/// The id the renderer sends to create a custom provider; the stored id is
/// minted here, so the renderer can never choose one.
const CUSTOM_CREATE_ID: &str = "custom";
const CUSTOM_ID_PREFIX: &str = "custom-";
const PROVIDER_NAME_LIMIT: usize = 40;
/// Providers whose address the user sets: custom endpoints, and local servers
/// that may listen on another port.
const PROVIDER_URL_IDS: &[&str] = &["ollama", "lmstudio"];
const PROVIDER_KEY_LIMIT: usize = 4_096;
const PROVIDER_URL_LIMIT: usize = 2_048;

/// A stored custom endpoint id (`custom-1`, `custom-2`…). Only ids this
/// process minted pass, so a forged id can never read or write one.
fn is_custom_provider(id: &str) -> bool {
    match id.strip_prefix(CUSTOM_ID_PREFIX) {
        Some(rest) => !rest.is_empty() && rest.len() <= 4 && rest.bytes().all(|b| b.is_ascii_digit()),
        None => false,
    }
}

/// The next free custom id, refusing to mint one past the id pattern's bound.
fn mint_custom_id(keys: &std::collections::BTreeMap<String, ProviderCredential>) -> Result<String, String> {
    let mut n = 1u32;
    while keys.contains_key(&format!("{CUSTOM_ID_PREFIX}{n}")) {
        n += 1;
        if n > 9999 {
            return Err("Remove a custom endpoint before adding another.".into());
        }
    }
    Ok(format!("{CUSTOM_ID_PREFIX}{n}"))
}

/// One provider's saved credential. The URL is stored with the key, so a key
/// is only ever sent to the address it was saved for. Custom endpoints add the
/// name the user gave them and the wire their API speaks; neither is secret,
/// but they live in the same entry so they cannot drift from the key.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCredential {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// `openai` (Chat Completions) or `anthropic` (Messages).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wire: Option<String>,
}

/// What the renderer may see of a provider: whether it is set up, the last
/// four characters of its key, its (non-secret) address and, for a custom
/// endpoint, its name and API type.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub id: String,
    pub configured: bool,
    pub key_hint: Option<String>,
    pub base_url: Option<String>,
    pub name: Option<String>,
    pub wire: Option<String>,
}

#[cfg(not(test))]
fn provider_keys_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, "provider-keys").map_err(|_| "Could not access the system credential store".into())
}

/// The keychain entry is read once and cached: every harness request injects
/// the keys, and a keyring round trip each time would cost the UI.
static PROVIDER_KEYS: Mutex<Option<std::collections::BTreeMap<String, ProviderCredential>>> = Mutex::new(None);
#[cfg(test)]
static TEST_PROVIDER_STORE: Mutex<Option<std::collections::BTreeMap<String, ProviderCredential>>> = Mutex::new(None);
#[cfg(test)]
static PROVIDER_UPDATE_DELAY: Mutex<Option<std::time::Duration>> = Mutex::new(None);

/// Reads the raw map. `CREDENTIAL_LOCK` must already be held.
fn provider_keys_read_locked() -> Result<std::collections::BTreeMap<String, ProviderCredential>, String> {
    #[cfg(test)]
    {
        return Ok(TEST_PROVIDER_STORE.lock().map_err(|_| "Credential store lock failed")?.clone().unwrap_or_default());
    }
    #[cfg(not(test))]
    {
        match provider_keys_entry()?.get_password() {
            Ok(raw) => Ok(serde_json::from_str::<std::collections::BTreeMap<String, ProviderCredential>>(&raw).unwrap_or_default()),
            Err(keyring::Error::NoEntry) => Ok(Default::default()),
            Err(_) => Err("Could not read provider keys from the system credential store. Unlock it and try again.".into()),
        }
    }
}

/// Writes the raw map and refreshes the cache. `CREDENTIAL_LOCK` must already be held.
fn provider_keys_write_locked(keys: &std::collections::BTreeMap<String, ProviderCredential>) -> Result<(), String> {
    #[cfg(test)]
    {
        *TEST_PROVIDER_STORE.lock().map_err(|_| "Credential store lock failed")? = Some(keys.clone());
    }
    #[cfg(not(test))]
    #[cfg(target_os = "macos")]
    {
        let entry = provider_keys_entry()?;
        if keys.is_empty() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(_) => return Err("Could not clear provider keys.".into()),
            }
        } else {
            let raw = serde_json::to_string(keys).map_err(|err| err.to_string())?;
            entry.set_password(&raw).map_err(|_| "Could not save the key in the system credential store.".to_string())?;
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        return Err("Secure credential storage is unavailable on this platform".into());
    }
    if let Ok(mut cached) = PROVIDER_KEYS.lock() {
        *cached = Some(keys.clone());
    }
    Ok(())
}

/// Carries a pre-rename install's single `custom` entry into the minted-id
/// scheme, keeping its key and address. Returns whether the map changed.
fn migrate_legacy_custom(keys: &mut std::collections::BTreeMap<String, ProviderCredential>) -> Result<bool, String> {
    let Some(legacy) = keys.remove(CUSTOM_CREATE_ID) else { return Ok(false) };
    let id = mint_custom_id(keys)?;
    keys.insert(id, ProviderCredential { name: legacy.name.or_else(|| Some("Custom endpoint".into())), wire: legacy.wire.or_else(|| Some("openai".into())), ..legacy });
    Ok(true)
}

/// Read-time shaping: keep the ids this app knows (the legacy single `custom`
/// included, until the migration below carries it into the minted scheme) and
/// return whether the map changed and should be persisted.
fn retain_known_and_migrate(keys: &mut std::collections::BTreeMap<String, ProviderCredential>) -> Result<bool, String> {
    keys.retain(|id, _| known_provider(id) || is_custom_provider(id) || id == CUSTOM_CREATE_ID);
    migrate_legacy_custom(keys)
}

fn provider_keys_value_locked() -> Result<std::collections::BTreeMap<String, ProviderCredential>, String> {
    if let Some(known) = PROVIDER_KEYS.lock().ok().and_then(|cached| cached.clone()) {
        return Ok(known);
    }
    #[cfg(target_os = "macos")]
    let keys = {
        let mut keys = provider_keys_read_locked()?;
        // The migration is persisted on first read, so every later reader —
        // the harness request injection included — sees the minted id.
        if retain_known_and_migrate(&mut keys)? {
            provider_keys_write_locked(&keys)?;
        }
        keys
    };
    #[cfg(not(target_os = "macos"))]
    let keys: std::collections::BTreeMap<String, ProviderCredential> = return Err("Secure credential storage is unavailable on this platform".into());
    if let Ok(mut cached) = PROVIDER_KEYS.lock() {
        *cached = Some(keys.clone());
    }
    Ok(keys)
}

pub fn provider_keys_value() -> Result<std::collections::BTreeMap<String, ProviderCredential>, String> {
    if let Some(known) = PROVIDER_KEYS.lock().ok().and_then(|cached| cached.clone()) {
        return Ok(known);
    }
    let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "Credential store lock failed")?;
    provider_keys_value_locked()
}

/// An address a key may be sent to: https anywhere, or plain http only to this
/// machine (local model servers).
fn check_provider_url(raw: &str) -> Result<String, String> {
    let url = raw.trim().trim_end_matches('/').to_string();
    if url.len() > PROVIDER_URL_LIMIT || url.chars().any(char::is_control) {
        return Err("That address is not valid.".into());
    }
    let rest = if let Some(rest) = url.strip_prefix("https://") {
        rest
    } else if let Some(rest) = url.strip_prefix("http://") {
        let host = rest.split(['/', ':']).next().unwrap_or("");
        let bracketed = rest.starts_with("[::1]");
        if !(host == "localhost" || host == "127.0.0.1" || bracketed) {
            return Err("Use https, or http only for a server on this Mac (localhost).".into());
        }
        rest
    } else {
        return Err("The address must start with https:// (or http://localhost).".into());
    };
    let host = rest.split('/').next().unwrap_or("");
    if host.is_empty() || host.contains('@') {
        return Err("That address is not valid.".into());
    }
    Ok(url)
}

fn provider_status(keys: &std::collections::BTreeMap<String, ProviderCredential>) -> Vec<ProviderStatus> {
    let row = |id: &str, saved: Option<&ProviderCredential>| ProviderStatus {
        id: id.to_string(),
        configured: saved.is_some(),
        key_hint: saved.and_then(|credential| credential.key.as_ref()).map(|key| {
            let tail: String = key.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
            format!("••••{tail}")
        }),
        base_url: saved.and_then(|credential| credential.base_url.clone()),
        name: saved.and_then(|credential| credential.name.clone()),
        wire: saved.and_then(|credential| credential.wire.clone()),
    };
    let mut rows: Vec<ProviderStatus> = PROVIDER_IDS.iter().chain(SEARCH_PROVIDER_IDS.iter()).map(|id| row(id, keys.get(*id))).collect();
    // Custom endpoints exist only while configured, in minted-id order.
    for id in keys.keys().filter(|id| is_custom_provider(id)) {
        rows.push(row(id, keys.get(id)));
    }
    rows
}

/// A name the user chose for a custom endpoint: visible, so bounded and
/// control-character free, but free-form otherwise.
fn check_provider_name(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > PROVIDER_NAME_LIMIT || name.chars().any(char::is_control) {
        return Err(format!("The name must be 1–{PROVIDER_NAME_LIMIT} characters."));
    }
    Ok(name.to_string())
}

fn check_provider_wire(raw: &str) -> Result<String, String> {
    match raw {
        "openai" | "anthropic" => Ok(raw.to_string()),
        _ => Err("The API type must be OpenAI-compatible or Anthropic.".into()),
    }
}

/// Apply one change to the saved credentials. `custom` creates a new custom
/// endpoint under a minted id; a minted id edits that endpoint. A changed
/// address without a new key drops the old key, so a key is never re-pointed
/// at a server it was not entered for.
fn apply_provider_change(
    keys: &mut std::collections::BTreeMap<String, ProviderCredential>,
    provider: &str,
    key: Option<String>,
    base_url: Option<String>,
    name: Option<String>,
    wire: Option<String>,
    clear: bool,
) -> Result<(), String> {
    let create = provider == CUSTOM_CREATE_ID;
    let custom = create || is_custom_provider(provider);
    if !custom && !known_provider(provider) {
        return Err("Unknown provider.".into());
    }
    if custom && !create && !keys.contains_key(provider) {
        return Err("Unknown provider.".into());
    }
    if clear {
        keys.remove(provider);
        return Ok(());
    }
    if (name.is_some() || wire.is_some()) && !custom {
        return Err("This provider has no name or API type of its own.".into());
    }
    let key = key.map(|key| key.trim().to_string()).filter(|key| !key.is_empty());
    if let Some(key) = &key {
        if key.len() > PROVIDER_KEY_LIMIT || key.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
            return Err("That key is not valid.".into());
        }
    }
    let name = name.map(|name| check_provider_name(&name)).transpose()?;
    let wire = wire.map(|wire| check_provider_wire(&wire)).transpose()?;
    let url_allowed = custom || PROVIDER_URL_IDS.contains(&provider);
    let base_url = match base_url.map(|url| url.trim().to_string()).filter(|url| !url.is_empty()) {
        Some(url) if url_allowed => Some(check_provider_url(&url)?),
        Some(_) => return Err("This provider's address is fixed.".into()),
        None => None,
    };

    if create {
        let name = name.ok_or_else(|| "Enter a name.".to_string())?;
        let wire = wire.ok_or_else(|| "Choose the API type.".to_string())?;
        let base_url = base_url.ok_or_else(|| "Enter the endpoint address.".to_string())?;
        let id = mint_custom_id(keys)?;
        keys.insert(id, ProviderCredential { key, base_url: Some(base_url), name: Some(name), wire: Some(wire) });
        return Ok(());
    }

    let previous = keys.get(provider).cloned().unwrap_or_default();
    let url_changed = base_url.is_some() && base_url != previous.base_url;
    let next = ProviderCredential { key: key.or(if url_changed { None } else { previous.key }), base_url: base_url.or(previous.base_url), name: name.or(previous.name), wire: wire.or(previous.wire) };
    let local = provider == "ollama" || provider == "lmstudio";
    // A custom endpoint may run without a key (a local vLLM, an internal
    // gateway); every hosted provider needs one.
    if next.key.is_none() && !local && !is_custom_provider(provider) {
        return Err("Enter the API key.".into());
    }
    if is_custom_provider(provider) && (next.base_url.is_none() || next.name.is_none() || next.wire.is_none()) {
        return Err("A custom endpoint needs its name, API type and address.".into());
    }
    keys.insert(provider.to_string(), next);
    Ok(())
}

#[tauri::command]
pub async fn provider_keys_get() -> Result<Vec<ProviderStatus>, String> {
    tauri::async_runtime::spawn_blocking(|| provider_keys_value().map(|keys| provider_status(&keys))).await.map_err(|_| "Credential store task failed".to_string())?
}

/// Save, update or remove one provider's credential. `custom` creates a new
/// custom endpoint under an id this side mints. The renderer can write a key
/// but never read one back: the answer is the masked status list.
#[tauri::command]
pub async fn provider_key_set(provider: String, key: Option<String>, base_url: Option<String>, name: Option<String>, wire: Option<String>, clear: Option<bool>) -> Result<Vec<ProviderStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "Credential store lock failed")?;
        let mut keys = provider_keys_value_locked()?;
        #[cfg(test)]
        if PROVIDER_UPDATE_DELAY.lock().map_err(|_| "Credential store lock failed")?.is_some() {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        apply_provider_change(&mut keys, &provider, key, base_url, name, wire, clear == Some(true))?;
        provider_keys_write_locked(&keys)?;
        Ok(provider_status(&keys))
    })
    .await
    .map_err(|_| "Credential store task failed".to_string())?
}

#[cfg(not(test))]
const MCP_OAUTH_ACCOUNT: &str = "mcp-oauth-tokens";
const MCP_OAUTH_TOKEN_LIMIT: usize = 16_384;
const MCP_OAUTH_MAX_SERVERS: usize = 64;

/// OAuth credential for one remote MCP server, keyed by its canonical resource
/// URL (`https://host[:port]/path`). Tokens live only in the OS keychain and
/// are injected into the bridge; the renderer ever only receives `McpOAuthStatus`.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpOAuthCredential {
    pub access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_secret: Option<String>,
    pub token_endpoint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization_server: Option<String>,
}

/// Non-secret OAuth status surfaced to the renderer for a configured MCP URL.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpOAuthStatus {
    pub server_url: String,
    pub connected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    pub has_refresh_token: bool,
}

static MCP_OAUTH_TOKENS: Mutex<Option<std::collections::BTreeMap<String, McpOAuthCredential>>> = Mutex::new(None);
#[cfg(test)]
static TEST_MCP_OAUTH_STORE: Mutex<Option<std::collections::BTreeMap<String, McpOAuthCredential>>> = Mutex::new(None);

#[cfg(not(test))]
fn mcp_oauth_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, MCP_OAUTH_ACCOUNT).map_err(|_| "Could not access the system credential store".into())
}

/// Canonicalize an MCP or OAuth endpoint URL to `scheme://host[:port]/path`,
/// refusing non-HTTPS remote endpoints, userinfo, and control characters.
pub fn canonical_mcp_url(raw: &str, keep_query: bool) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > PROVIDER_URL_LIMIT || trimmed.chars().any(char::is_control) {
        return Err("That MCP URL is not valid.".into());
    }
    let (scheme, rest) = if let Some(rest) = trimmed.strip_prefix("https://") {
        ("https", rest)
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        ("http", rest)
    } else {
        return Err("An MCP OAuth URL must use https:// (or http://localhost).".into());
    };
    let rest_no_frag = rest.split('#').next().unwrap_or("");
    let (authority, path_and_query) = match rest_no_frag.find('/') {
        Some(idx) => (&rest_no_frag[..idx], &rest_no_frag[idx..]),
        None => match rest_no_frag.find('?') {
            Some(idx) => (&rest_no_frag[..idx], &rest_no_frag[idx..]),
            None => (rest_no_frag, "/"),
        },
    };
    if authority.is_empty() || authority.contains('@') {
        return Err("That MCP URL is not valid.".into());
    }
    let (host, port) = if authority.starts_with('[') {
        match authority.find(']') {
            Some(end) => {
                let host = &authority[..=end];
                let tail = &authority[end + 1..];
                let port = tail.strip_prefix(':');
                if !tail.is_empty() && port.is_none() {
                    return Err("That MCP URL is not valid.".into());
                }
                (host.to_ascii_lowercase(), port)
            }
            None => return Err("That MCP URL is not valid.".into()),
        }
    } else {
        match authority.rfind(':') {
            Some(idx) => (authority[..idx].to_ascii_lowercase(), Some(&authority[idx + 1..])),
            None => (authority.to_ascii_lowercase(), None),
        }
    };
    if host.is_empty() {
        return Err("That MCP URL is not valid.".into());
    }
    if scheme == "http" && host != "localhost" && host != "127.0.0.1" && host != "[::1]" {
        return Err("Use https://, or http:// only on this Mac (localhost).".into());
    }
    let port_suffix = match port {
        Some(p) => {
            if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
                return Err("That MCP URL has an invalid port.".into());
            }
            if (scheme == "https" && p == "443") || (scheme == "http" && p == "80") {
                String::new()
            } else {
                format!(":{p}")
            }
        }
        None => String::new(),
    };
    let path = if keep_query {
        if path_and_query.starts_with('/') {
            path_and_query.to_string()
        } else {
            format!("/{path_and_query}")
        }
    } else {
        let p = path_and_query.split('?').next().unwrap_or("/");
        if p.is_empty() {
            "/".to_string()
        } else {
            p.to_string()
        }
    };
    Ok(format!("{scheme}://{host}{port_suffix}{path}"))
}

fn check_oauth_secret_field(value: &str, label: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > MCP_OAUTH_TOKEN_LIMIT || trimmed.chars().any(char::is_control) {
        return Err(format!("Invalid MCP OAuth {label}."));
    }
    Ok(trimmed.to_string())
}

fn check_oauth_optional_field(value: Option<String>, limit: usize, label: &str) -> Result<Option<String>, String> {
    match value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
        None => Ok(None),
        Some(v) => {
            if v.len() > limit || v.chars().any(char::is_control) {
                return Err(format!("Invalid MCP OAuth {label}."));
            }
            Ok(Some(v))
        }
    }
}

fn mcp_oauth_read_locked() -> Result<std::collections::BTreeMap<String, McpOAuthCredential>, String> {
    #[cfg(test)]
    {
        return Ok(TEST_MCP_OAUTH_STORE.lock().map_err(|_| "Credential store lock failed")?.clone().unwrap_or_default());
    }
    #[cfg(not(test))]
    {
        match mcp_oauth_entry()?.get_password() {
            Ok(raw) => Ok(serde_json::from_str::<std::collections::BTreeMap<String, McpOAuthCredential>>(&raw).unwrap_or_default()),
            Err(keyring::Error::NoEntry) => Ok(Default::default()),
            Err(_) => Err("Could not read MCP OAuth tokens from the system credential store.".into()),
        }
    }
}

fn mcp_oauth_write_locked(tokens: &std::collections::BTreeMap<String, McpOAuthCredential>) -> Result<(), String> {
    #[cfg(test)]
    {
        *TEST_MCP_OAUTH_STORE.lock().map_err(|_| "Credential store lock failed")? = Some(tokens.clone());
    }
    #[cfg(not(test))]
    #[cfg(target_os = "macos")]
    {
        let entry = mcp_oauth_entry()?;
        if tokens.is_empty() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(_) => return Err("Could not clear MCP OAuth tokens.".into()),
            }
        } else {
            let raw = serde_json::to_string(tokens).map_err(|err| err.to_string())?;
            entry.set_password(&raw).map_err(|_| "Could not save the MCP OAuth token in the system credential store.".to_string())?;
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        return Err("Secure credential storage is unavailable on this platform".into());
    }
    if let Ok(mut cached) = MCP_OAUTH_TOKENS.lock() {
        *cached = Some(tokens.clone());
    }
    Ok(())
}

fn mcp_oauth_tokens_locked() -> Result<std::collections::BTreeMap<String, McpOAuthCredential>, String> {
    if let Some(known) = MCP_OAUTH_TOKENS.lock().ok().and_then(|cached| cached.clone()) {
        return Ok(known);
    }
    #[cfg(target_os = "macos")]
    let tokens = mcp_oauth_read_locked()?;
    #[cfg(not(target_os = "macos"))]
    let tokens: std::collections::BTreeMap<String, McpOAuthCredential> = return Err("Secure credential storage is unavailable on this platform".into());
    if let Ok(mut cached) = MCP_OAUTH_TOKENS.lock() {
        *cached = Some(tokens.clone());
    }
    Ok(tokens)
}

pub fn mcp_oauth_tokens_value() -> Result<std::collections::BTreeMap<String, McpOAuthCredential>, String> {
    if let Some(known) = MCP_OAUTH_TOKENS.lock().ok().and_then(|cached| cached.clone()) {
        return Ok(known);
    }
    let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "Credential store lock failed")?;
    mcp_oauth_tokens_locked()
}

fn mcp_oauth_status_list(tokens: &std::collections::BTreeMap<String, McpOAuthCredential>) -> Vec<McpOAuthStatus> {
    tokens
        .iter()
        .map(|(server_url, cred)| McpOAuthStatus {
            server_url: server_url.clone(),
            connected: true,
            expires_at: cred.expires_at,
            scope: cred.scope.clone(),
            has_refresh_token: cred.refresh_token.is_some(),
        })
        .collect()
}

pub fn mcp_oauth_save(server_url: &str, cred: McpOAuthCredential) -> Result<McpOAuthStatus, String> {
    let key = canonical_mcp_url(server_url, false)?;
    let token_endpoint = canonical_mcp_url(&cred.token_endpoint, true)?;
    let authorization_server = cred.authorization_server.as_deref().map(|v| canonical_mcp_url(v, false)).transpose()?;
    let normalized = McpOAuthCredential {
        access_token: check_oauth_secret_field(&cred.access_token, "access token")?,
        refresh_token: check_oauth_optional_field(cred.refresh_token, MCP_OAUTH_TOKEN_LIMIT, "refresh token")?,
        token_type: check_oauth_optional_field(cred.token_type, 64, "token type")?,
        expires_at: cred.expires_at,
        scope: check_oauth_optional_field(cred.scope, 2_048, "scope")?,
        client_id: check_oauth_optional_field(cred.client_id, 512, "client id")?,
        client_secret: check_oauth_optional_field(cred.client_secret, MCP_OAUTH_TOKEN_LIMIT, "client secret")?,
        token_endpoint,
        authorization_server,
    };
    let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "Credential store lock failed")?;
    let mut tokens = mcp_oauth_tokens_locked()?;
    if !tokens.contains_key(&key) && tokens.len() >= MCP_OAUTH_MAX_SERVERS {
        return Err("Sign out from an MCP server before connecting another.".into());
    }
    let status = McpOAuthStatus { server_url: key.clone(), connected: true, expires_at: normalized.expires_at, scope: normalized.scope.clone(), has_refresh_token: normalized.refresh_token.is_some() };
    tokens.insert(key, normalized);
    mcp_oauth_write_locked(&tokens)?;
    Ok(status)
}

pub fn mcp_oauth_remove(server_url: &str) -> Result<Vec<McpOAuthStatus>, String> {
    let key = canonical_mcp_url(server_url, false)?;
    let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "Credential store lock failed")?;
    let mut tokens = mcp_oauth_tokens_locked()?;
    tokens.remove(&key);
    mcp_oauth_write_locked(&tokens)?;
    Ok(mcp_oauth_status_list(&tokens))
}

#[tauri::command]
pub async fn mcp_oauth_status() -> Result<Vec<McpOAuthStatus>, String> {
    tauri::async_runtime::spawn_blocking(|| mcp_oauth_tokens_value().map(|tokens| mcp_oauth_status_list(&tokens))).await.map_err(|_| "Credential store task failed".to_string())?
}

#[tauri::command]
pub async fn mcp_oauth_disconnect(server_url: String) -> Result<Vec<McpOAuthStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || mcp_oauth_remove(&server_url)).await.map_err(|_| "Credential store task failed".to_string())?
}

/// Every account this app keeps under its keychain service.
#[cfg(any(target_os = "macos", test))]
const ACCOUNTS: &[&str] = &["muse-api-key", "workspace-grants", "agent-pins", "acp-isolation-consent", "provider-keys", "mcp-oauth-tokens"];

/// The reads and writes `carry_over` needs: the keychain in the app, a map in tests.
#[cfg(any(target_os = "macos", test))]
trait Vault {
    fn get(&self, service: &str, account: &str) -> Result<Option<String>, String>;
    fn set(&self, service: &str, account: &str, value: &str) -> Result<(), String>;
    fn delete(&self, service: &str, account: &str) -> Result<(), String>;
}

/// Preserve a legacy plaintext key without replacing an existing keychain item.
#[cfg(any(target_os = "macos", test))]
fn preserve_legacy_key(vault: &impl Vault, service: &str, value: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 8 * 1024 {
        return Err("The old API key could not be moved to the keychain.".into());
    }
    for account in ["muse-api-key", "muse-api-key-legacy"] {
        match vault.get(service, account)? {
            Some(existing) if existing == value => return Ok(()),
            Some(_) => continue,
            None => {
                vault.set(service, account, value)?;
                return if vault.get(service, account)?.as_deref() == Some(value) { Ok(()) } else { Err("The old API key could not be verified in the keychain.".into()) };
            }
        }
    }
    Err("The old API key could not be moved without replacing another keychain entry.".into())
}

/// One-time migration for settings written before provider keys used Keychain.
#[tauri::command]
pub async fn preserve_legacy_muse_key(value: String) -> Result<(), String> {
    if value.is_empty() || value.len() > 8 * 1024 {
        return Err("The old API key could not be moved to the keychain.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "Credential store lock failed")?;
        #[cfg(target_os = "macos")]
        {
            preserve_legacy_key(&Keychain, SERVICE, &value).map_err(|_| "The old API key could not be moved to the keychain.".into())
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = value;
            Err("Secure credential storage is unavailable on this platform".into())
        }
    })
    .await
    .map_err(|_| "Credential store task failed".to_string())?
}

/// Move every account from service `from` to `to`. A value already saved under
/// `to` wins. The old entry is deleted only once the new one reads back
/// intact, so a failure leaves it for the next launch. Returns the accounts
/// that could not be moved.
#[cfg(any(target_os = "macos", test))]
fn carry_over(vault: &impl Vault, from: &str, to: &str) -> Vec<&'static str> {
    let mut failed = Vec::new();
    for &account in ACCOUNTS {
        let moved = (|| {
            let Some(value) = vault.get(from, account)? else {
                return Ok(());
            };
            if vault.get(to, account)?.is_none() {
                vault.set(to, account, &value)?;
                if vault.get(to, account)?.as_deref() != Some(value.as_str()) {
                    return Err("the new entry did not read back".to_string());
                }
            }
            vault.delete(from, account)
        })();
        if moved.is_err() {
            failed.push(account);
        }
    }
    failed
}

#[cfg(target_os = "macos")]
struct Keychain;

#[cfg(target_os = "macos")]
impl Vault for Keychain {
    fn get(&self, service: &str, account: &str) -> Result<Option<String>, String> {
        match keyring::Entry::new(service, account).and_then(|entry| entry.get_password()) {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(err.to_string()),
        }
    }

    fn set(&self, service: &str, account: &str, value: &str) -> Result<(), String> {
        keyring::Entry::new(service, account).and_then(|entry| entry.set_password(value)).map_err(|err| err.to_string())
    }

    fn delete(&self, service: &str, account: &str) -> Result<(), String> {
        match keyring::Entry::new(service, account).and_then(|entry| entry.delete_credential()) {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(err.to_string()),
        }
    }
}

/// Move a Muse Code install's keychain entries (service `legacy::IDENTIFIER`)
/// to this app's service. Runs once at startup, before anything reads them;
/// macOS may ask the user to allow each read, since another app saved them.
pub fn carry_over_legacy_entries() -> Result<(), String> {
    let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "Credential store lock failed")?;
    #[cfg(target_os = "macos")]
    {
        let failed = carry_over(&Keychain, crate::legacy::IDENTIFIER, SERVICE);
        if failed.is_empty() {
            Ok(())
        } else {
            Err(format!("keychain entries not moved: {}", failed.join(", ")))
        }
    }
    #[cfg(not(target_os = "macos"))]
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // These tests intentionally race updates inside one fixture; separate
    // fixtures must not reset the shared fake keychain while another runs.
    static PROVIDER_FIXTURE_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn provider_keys_bind_to_their_address_and_never_leave_as_text() {
        let mut keys = std::collections::BTreeMap::new();
        assert!(apply_provider_change(&mut keys, "nope", Some("k".into()), None, None, None, false).is_err(), "unknown ids are refused");
        assert!(
            apply_provider_change(&mut keys, "custom-1", Some("k".into()), Some("https://llm.example/v1".into()), Some("Gateway".into()), Some("openai".into()), false).is_err(),
            "an unset custom id cannot be written directly"
        );
        assert!(apply_provider_change(&mut keys, "tavily", None, Some("https://evil.example".into()), None, None, false).is_err(), "a search provider's address is fixed");
        apply_provider_change(&mut keys, "tavily", Some("tvly-abcd1234".into()), None, None, None, false).expect("save a search key");
        assert!(provider_status(&keys).iter().any(|row| row.id == "tavily" && row.configured), "a search key is listed, masked");
        assert!(apply_provider_change(&mut keys, "bing", Some("k".into()), None, None, None, false).is_err(), "an unknown search provider is refused");
        keys.remove("tavily");
        assert!(apply_provider_change(&mut keys, "anthropic", None, None, None, None, false).is_err(), "a hosted provider needs a key");
        apply_provider_change(&mut keys, "anthropic", Some("sk-ant-abcd1234".into()), None, None, None, false).expect("save");
        assert!(apply_provider_change(&mut keys, "anthropic", None, Some("https://evil.example".into()), None, None, false).is_err(), "a hosted provider's address is fixed");
        assert!(apply_provider_change(&mut keys, "anthropic", None, None, Some("Renamed".into()), None, false).is_err(), "a hosted provider has no name");
        let status = provider_status(&keys);
        let anthropic = status.iter().find(|row| row.id == "anthropic").expect("row");
        assert_eq!(anthropic.key_hint.as_deref(), Some("••••1234"));
        assert!(!serde_json::to_string(&status).unwrap().contains("sk-ant"), "the status never carries the key");
        // Local servers need no key and may use plain http on this machine only.
        apply_provider_change(&mut keys, "ollama", None, Some("http://localhost:11500/v1".into()), None, None, false).expect("local");
        assert!(apply_provider_change(&mut keys, "lmstudio", None, Some("http://192.168.1.5:1234/v1".into()), None, None, false).is_err());
        apply_provider_change(&mut keys, "anthropic", None, None, None, None, true).expect("clear");
        assert!(!keys.contains_key("anthropic"));
        // NVIDIA NIM is a hosted provider like the others: a key, and no address of its own.
        apply_provider_change(&mut keys, "nvidia", Some("nvapi-abcd5678".into()), None, None, None, false).expect("nvidia");
        assert!(apply_provider_change(&mut keys, "nvidia", None, Some("https://nim.example/v1".into()), None, None, false).is_err(), "NIM's address is fixed");
        assert_eq!(provider_status(&keys).iter().find(|row| row.id == "nvidia").and_then(|row| row.key_hint.clone()).as_deref(), Some("••••5678"));
    }

    #[test]
    fn custom_providers_are_created_under_minted_ids_with_name_wire_and_address() {
        let mut keys = std::collections::BTreeMap::new();
        // Creating asks for a name, an API type and an address; the key is optional.
        assert!(apply_provider_change(&mut keys, "custom", None, Some("https://llm.example/v1".into()), None, None, false).is_err(), "a name is required");
        assert!(apply_provider_change(&mut keys, "custom", None, Some("https://llm.example/v1".into()), Some("Gateway".into()), None, false).is_err(), "an API type is required");
        assert!(apply_provider_change(&mut keys, "custom", None, None, Some("Gateway".into()), Some("openai".into()), false).is_err(), "an address is required");
        assert!(
            apply_provider_change(&mut keys, "custom", None, Some("https://llm.example/v1".into()), Some("A name that goes on far too long for a provider".into()), Some("openai".into()), false)
                .is_err(),
            "names are bounded"
        );
        assert!(apply_provider_change(&mut keys, "custom", None, Some("https://llm.example/v1".into()), Some("Gateway".into()), Some("grpc".into()), false).is_err(), "the API type is one of two");
        assert!(
            apply_provider_change(&mut keys, "custom", None, Some("https://user:pw@host/v1".into()), Some("Gateway".into()), Some("openai".into()), false).is_err(),
            "credentials in the URL are refused"
        );
        apply_provider_change(&mut keys, "custom", None, Some("https://llm.example/v1".into()), Some("Gateway".into()), Some("openai".into()), false).expect("keyless custom");
        let first = keys.get("custom-1").cloned().expect("minted id");
        assert_eq!((first.name.as_deref(), first.wire.as_deref(), first.base_url.as_deref()), (Some("Gateway"), Some("openai"), Some("https://llm.example/v1")));

        // A second custom provider lands under the next id.
        apply_provider_change(&mut keys, "custom", Some("sk-gw-2233".into()), Some("https://other.example/v1".into()), Some("Anthropic gateway".into()), Some("anthropic".into()), false)
            .expect("second custom");
        assert!(keys.contains_key("custom-2"));
        let rows = provider_status(&keys);
        let custom_rows: Vec<&ProviderStatus> = rows.iter().filter(|row| is_custom_provider(&row.id)).collect();
        assert_eq!(
            custom_rows.iter().map(|row| (row.id.as_str(), row.name.as_deref(), row.wire.as_deref(), row.configured)).collect::<Vec<_>>(),
            [("custom-1", Some("Gateway"), Some("openai"), true), ("custom-2", Some("Anthropic gateway"), Some("anthropic"), true),],
            "custom endpoints appear after the built-ins, in id order"
        );

        // A rename or retype alone keeps the key; changing the address without a
        // new key drops it, so a saved key is never re-pointed at another server.
        apply_provider_change(&mut keys, "custom-2", None, None, Some("Renamed".into()), Some("openai".into()), false).expect("rename and retype");
        assert_eq!(keys.get("custom-2").and_then(|row| row.name.clone()).as_deref(), Some("Renamed"));
        assert_eq!(keys.get("custom-2").and_then(|row| row.key.clone()).as_deref(), Some("sk-gw-2233"));
        apply_provider_change(&mut keys, "custom-2", None, Some("https://moved.example/v1".into()), None, None, false).expect("address change drops the key");
        assert_eq!(keys.get("custom-2").and_then(|row| row.key.clone()), None, "the old key is not re-pointed");
        assert_eq!(keys.get("custom-2").and_then(|row| row.base_url.clone()).as_deref(), Some("https://moved.example/v1"));

        // Removing one leaves the other.
        apply_provider_change(&mut keys, "custom-1", None, None, None, None, true).expect("clear");
        assert!(!keys.contains_key("custom-1") && keys.contains_key("custom-2"));
        assert_eq!(keys.get("custom-2").and_then(|row| row.base_url.clone()).as_deref(), Some("https://moved.example/v1"), "a clear targets one endpoint only");
    }

    fn reset_provider_test_store() {
        let _guard = CREDENTIAL_LOCK.lock().unwrap();
        *PROVIDER_KEYS.lock().unwrap() = None;
        *TEST_PROVIDER_STORE.lock().unwrap() = None;
        *PROVIDER_UPDATE_DELAY.lock().unwrap() = None;
    }

    #[tokio::test]
    // The fixture lock only serializes tests that share the global provider
    // store; the spawned tasks never take it, so holding it across the join
    // cannot deadlock and is what keeps other tests out until this one ends.
    #[allow(clippy::await_holding_lock)]
    async fn concurrent_provider_updates_do_not_lose_keys() {
        let _fixture = PROVIDER_FIXTURE_LOCK.lock().unwrap();
        reset_provider_test_store();
        *PROVIDER_UPDATE_DELAY.lock().unwrap() = Some(std::time::Duration::from_millis(50));
        let first = tokio::spawn(provider_key_set("anthropic".into(), Some("sk-ant".into()), None, None, None, None));
        let second = tokio::spawn(provider_key_set("openai".into(), Some("sk-openai".into()), None, None, None, None));
        let (first, second) = tokio::join!(first, second);
        first.unwrap().unwrap();
        second.unwrap().unwrap();
        let keys = provider_keys_value().unwrap();
        assert_eq!(keys.get("anthropic").and_then(|row| row.key.as_deref()), Some("sk-ant"));
        assert_eq!(keys.get("openai").and_then(|row| row.key.as_deref()), Some("sk-openai"));
        reset_provider_test_store();
    }

    #[tokio::test]
    // Holds the fixture lock across the join for the same reason as above.
    #[allow(clippy::await_holding_lock)]
    async fn concurrent_custom_creations_mint_distinct_ids() {
        let _fixture = PROVIDER_FIXTURE_LOCK.lock().unwrap();
        reset_provider_test_store();
        *PROVIDER_UPDATE_DELAY.lock().unwrap() = Some(std::time::Duration::from_millis(50));
        let first = tokio::spawn(provider_key_set("custom".into(), None, Some("https://one.example/v1".into()), Some("One".into()), Some("openai".into()), None));
        let second = tokio::spawn(provider_key_set("custom".into(), None, Some("https://two.example/v1".into()), Some("Two".into()), Some("anthropic".into()), None));
        let (first, second) = tokio::join!(first, second);
        first.unwrap().unwrap();
        second.unwrap().unwrap();
        let keys = provider_keys_value().unwrap();
        assert!(keys.contains_key("custom-1"));
        assert!(keys.contains_key("custom-2"));
        reset_provider_test_store();
    }

    #[test]
    fn a_pre_rename_custom_entry_migrates_to_a_minted_id() {
        let mut keys = std::collections::BTreeMap::new();
        keys.insert("custom".to_string(), ProviderCredential { key: Some("custom-key".into()), base_url: Some("https://llm.example/v1".into()), ..Default::default() });
        assert!(migrate_legacy_custom(&mut keys).expect("migrate"));
        let moved = keys.get("custom-1").cloned().expect("minted id");
        assert_eq!(moved.key.as_deref(), Some("custom-key"));
        assert_eq!(moved.base_url.as_deref(), Some("https://llm.example/v1"));
        assert_eq!((moved.name.as_deref(), moved.wire.as_deref()), (Some("Custom endpoint"), Some("openai")), "the pre-rename entry had no name or type");
        assert!(!keys.contains_key("custom"));
        assert!(!migrate_legacy_custom(&mut keys).expect("migrate again"), "migration is one-shot");
    }

    #[test]
    fn the_read_time_shaping_keeps_a_legacy_entry_long_enough_to_migrate_it() {
        let mut keys = std::collections::BTreeMap::new();
        keys.insert("custom".to_string(), ProviderCredential { key: Some("k".into()), base_url: Some("https://llm.example/v1".into()), ..Default::default() });
        keys.insert("attacker".to_string(), ProviderCredential::default());
        assert!(retain_known_and_migrate(&mut keys).expect("shape"), "the legacy entry migrates on read");
        assert!(keys.contains_key("custom-1"), "the saved endpoint survives the read");
        assert!(!keys.contains_key("attacker") && !keys.contains_key("custom"), "unknown ids and the sentinel do not");
    }

    /// An in-memory keychain. `broken` makes writes to one account fail.
    #[derive(Default)]
    struct MapVault {
        entries: std::cell::RefCell<std::collections::BTreeMap<(String, String), String>>,
        broken: Option<&'static str>,
    }

    impl MapVault {
        fn with(entries: &[(&str, &str, &str)]) -> Self {
            let vault = Self::default();
            for (service, account, value) in entries {
                vault.entries.borrow_mut().insert((service.to_string(), account.to_string()), value.to_string());
            }
            vault
        }

        fn value(&self, service: &str, account: &str) -> Option<String> {
            self.entries.borrow().get(&(service.to_string(), account.to_string())).cloned()
        }
    }

    impl Vault for MapVault {
        fn get(&self, service: &str, account: &str) -> Result<Option<String>, String> {
            Ok(self.value(service, account))
        }

        fn set(&self, service: &str, account: &str, value: &str) -> Result<(), String> {
            if self.broken == Some(account) {
                return Err("locked".into());
            }
            self.entries.borrow_mut().insert((service.to_string(), account.to_string()), value.to_string());
            Ok(())
        }

        fn delete(&self, service: &str, account: &str) -> Result<(), String> {
            self.entries.borrow_mut().remove(&(service.to_string(), account.to_string()));
            Ok(())
        }
    }

    #[test]
    fn carry_over_moves_every_entry_to_the_new_service() {
        let vault = MapVault::with(&[("old", "muse-api-key", "sk-1"), ("old", "workspace-grants", "{}"), ("old", "provider-keys", "{\"openai\":{}}"), ("old", "unrelated", "kept")]);
        assert!(carry_over(&vault, "old", "new").is_empty());
        assert_eq!(vault.value("new", "muse-api-key").as_deref(), Some("sk-1"));
        assert_eq!(vault.value("new", "workspace-grants").as_deref(), Some("{}"));
        assert_eq!(vault.value("new", "provider-keys").as_deref(), Some("{\"openai\":{}}"));
        assert_eq!(vault.value("old", "muse-api-key"), None, "a moved entry leaves the old service");
        assert_eq!(vault.value("new", "agent-pins"), None, "an absent entry is not invented");
        assert_eq!(vault.value("old", "unrelated").as_deref(), Some("kept"), "only this app's accounts move");
    }

    #[test]
    fn carry_over_keeps_a_newer_value_and_retries_a_failed_move() {
        let vault = MapVault { broken: Some("agent-pins"), ..MapVault::with(&[("old", "muse-api-key", "stale"), ("new", "muse-api-key", "current"), ("old", "agent-pins", "pins")]) };
        assert_eq!(carry_over(&vault, "old", "new"), ["agent-pins"]);
        assert_eq!(vault.value("new", "muse-api-key").as_deref(), Some("current"), "a value saved by this build wins");
        assert_eq!(vault.value("old", "muse-api-key"), None);
        assert_eq!(vault.value("old", "agent-pins").as_deref(), Some("pins"), "a failed copy keeps the original for the next launch");
    }

    #[test]
    fn old_plaintext_key_is_preserved_without_overwriting_existing_entries() {
        let vault = MapVault::with(&[("new", "muse-api-key", "newer")]);
        assert!(preserve_legacy_key(&vault, "new", "older").is_ok());
        assert_eq!(vault.value("new", "muse-api-key").as_deref(), Some("newer"));
        assert_eq!(vault.value("new", "muse-api-key-legacy").as_deref(), Some("older"));
        assert!(preserve_legacy_key(&vault, "new", "older").is_ok(), "migration is idempotent");
        assert!(preserve_legacy_key(&vault, "new", "another").is_err(), "never replace either existing key");
        let locked = MapVault { broken: Some("muse-api-key"), ..MapVault::default() };
        assert!(preserve_legacy_key(&locked, "new", "older").is_err());
    }

    #[test]
    fn mcp_oauth_tokens_bind_to_canonical_url_and_never_surface_secrets_in_status() {
        let _fixture = PROVIDER_FIXTURE_LOCK.lock().unwrap();
        {
            let _guard = CREDENTIAL_LOCK.lock().unwrap();
            *MCP_OAUTH_TOKENS.lock().unwrap() = None;
            *TEST_MCP_OAUTH_STORE.lock().unwrap() = None;
        }
        assert!(canonical_mcp_url("http://remote.example/mcp", false).is_err());
        assert!(canonical_mcp_url("https://user:pw@remote.example/mcp", false).is_err());
        assert_eq!(canonical_mcp_url("https://MCP.Example.com:443/v1?foo=bar#frag", false).unwrap(), "https://mcp.example.com/v1");
        assert_eq!(canonical_mcp_url("http://127.0.0.1:8080/mcp", false).unwrap(), "http://127.0.0.1:8080/mcp");

        let saved = mcp_oauth_save(
            "https://MCP.Example.com/mcp?unused=1",
            McpOAuthCredential {
                access_token: "oauth-access-secret".into(),
                refresh_token: Some("oauth-refresh-secret".into()),
                token_type: Some("Bearer".into()),
                expires_at: Some(1_800_000_000_000),
                scope: Some("read write".into()),
                client_id: Some("client-1".into()),
                client_secret: Some("client-secret-value".into()),
                token_endpoint: "https://auth.example.com/token".into(),
                authorization_server: Some("https://auth.example.com".into()),
            },
        )
        .unwrap();
        assert_eq!(saved.server_url, "https://mcp.example.com/mcp");
        assert!(saved.connected);
        assert!(saved.has_refresh_token);

        let all = mcp_oauth_tokens_value().unwrap();
        assert!(all.contains_key("https://mcp.example.com/mcp"));
        let status_json = serde_json::to_string(&mcp_oauth_status_list(&all)).unwrap();
        assert!(!status_json.contains("oauth-access-secret"));
        assert!(!status_json.contains("oauth-refresh-secret"));
        assert!(!status_json.contains("client-secret-value"));

        let remaining = mcp_oauth_remove("https://mcp.example.com/mcp").unwrap();
        assert!(remaining.is_empty());
        {
            let _guard = CREDENTIAL_LOCK.lock().unwrap();
            *MCP_OAUTH_TOKENS.lock().unwrap() = None;
            *TEST_MCP_OAUTH_STORE.lock().unwrap() = None;
        }
    }
}
