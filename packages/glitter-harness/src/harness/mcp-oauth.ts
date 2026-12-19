import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { diagnostics } from "../redaction.js";

/**
 * OAuth 2.1 (Authorization Code + PKCE S256) for remote HTTP MCP servers.
 * Follows RFC 9728 (Protected Resource Metadata), RFC 8414 (Authorization Server
 * Metadata, with OIDC fallback), and RFC 7591 (Dynamic Client Registration).
 *
 * Tokens are held in memory only for the running process, registered with the
 * diagnostic redactor, and persisted natively in the OS keychain keyed by the
 * canonical resource URL so a token never leaves for a different server.
 */

const MAX_OAUTH_RESPONSE_BYTES = 512 * 1024;
const OAUTH_HTTP_TIMEOUT_MS = 15_000;
const OAUTH_FLOW_TIMEOUT_MS = 5 * 60 * 1000;

export type McpOAuthConfig = Readonly<{
  clientId?: string;
  clientSecret?: string;
  scopes?: readonly string[];
  authorizationServer?: string;
}>;

export type McpOAuthCredential = Readonly<{
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  expiresAt?: number;
  scope?: string;
  clientId?: string;
  clientSecret?: string;
  tokenEndpoint: string;
  authorizationServer?: string;
}>;

export type McpOAuthCredentials = Record<string, McpOAuthCredential>;

export type OAuthMetadata = Readonly<{
  resource: string;
  authorizationServer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scopesSupported?: readonly string[];
}>;

export class McpOAuthRequired extends Error {
  constructor(message: string, readonly serverName: string, readonly serverUrl: string) {
    super(message);
  }
}

export class McpOAuthInvalidGrant extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]" || lower === "::1";
}

/**
 * Canonical `scheme://host[:port]/path` identity for an MCP server URL.
 * Refuses plain HTTP on non-loopback hosts, userinfo, and control characters.
 */
export function canonicalMcpResourceUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error("Invalid MCP server URL.");
  let parsed: URL;
  try { parsed = new URL(trimmed); } catch { throw new Error("Invalid MCP server URL."); }
  if (parsed.username || parsed.password) throw new Error("MCP URLs cannot contain embedded credentials.");
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
    throw new Error("MCP OAuth requires https:// (or http://localhost).");
  }
  return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
}

/** Validate any OAuth metadata, authorization, token, or registration URL. */
export function safeOAuthUrl(raw: string, base?: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error("Invalid OAuth endpoint URL.");
  let parsed: URL;
  try { parsed = new URL(trimmed, base); } catch { throw new Error("Invalid OAuth endpoint URL."); }
  if (parsed.username || parsed.password) throw new Error("OAuth endpoint URLs cannot contain embedded credentials.");
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
    throw new Error("OAuth endpoints must use https:// (or http://localhost).");
  }
  return parsed.toString();
}

export function nativeMcpOAuthCredentials(raw: unknown): McpOAuthCredentials {
  if (!isRecord(raw)) return {};
  const out: McpOAuthCredentials = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue;
    let canonical: string;
    let tokenEndpoint: string;
    try {
      canonical = canonicalMcpResourceUrl(key);
      tokenEndpoint = safeOAuthUrl(str(value.tokenEndpoint));
    } catch { continue; }
    const accessToken = str(value.accessToken).trim();
    if (!accessToken) continue;
    const refreshToken = str(value.refreshToken).trim() || undefined;
    const clientSecret = str(value.clientSecret).trim() || undefined;
    diagnostics.rememberValues([accessToken, refreshToken, clientSecret].filter((item): item is string => Boolean(item)));
    let authorizationServer: string | undefined;
    const rawAuth = str(value.authorizationServer).trim();
    if (rawAuth) {
      try { authorizationServer = canonicalMcpResourceUrl(rawAuth); } catch { /* ignore invalid optional field */ }
    }
    out[canonical] = {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(str(value.tokenType).trim() ? { tokenType: str(value.tokenType).trim() } : {}),
      ...(typeof value.expiresAt === "number" && Number.isFinite(value.expiresAt) ? { expiresAt: value.expiresAt } : {}),
      ...(str(value.scope).trim() ? { scope: str(value.scope).trim() } : {}),
      ...(str(value.clientId).trim() ? { clientId: str(value.clientId).trim() } : {}),
      ...(clientSecret ? { clientSecret } : {}),
      tokenEndpoint,
      ...(authorizationServer ? { authorizationServer } : {}),
    };
  }
  return out;
}

export function parseWwwAuthenticateBearer(header: string | null): { resourceMetadata?: string; scope?: string; error?: string } {
  if (!header) return {};
  const match = /\bBearer\b\s*(.*)$/i.exec(header);
  if (!match) return {};
  const body = match[1] ?? "";
  const out: { resourceMetadata?: string; scope?: string; error?: string } = {};
  for (const param of body.matchAll(/([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^,\s]+))/g)) {
    const key = param[1]?.toLowerCase();
    const val = (param[2] ?? param[3] ?? "").trim();
    if (!val) continue;
    if (key === "resource_metadata") out.resourceMetadata = val;
    else if (key === "scope") out.scope = val;
    else if (key === "error") out.error = val;
  }
  return out;
}

async function readBoundedJson(response: Response, label: string): Promise<Record<string, unknown>> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_OAUTH_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`${label} exceeded the ${MAX_OAUTH_RESPONSE_BYTES}-byte limit.`);
  }
  if (!response.body) return {};
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > MAX_OAUTH_RESPONSE_BYTES) throw new Error(`${label} exceeded the ${MAX_OAUTH_RESPONSE_BYTES}-byte limit.`);
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const text = Buffer.concat(chunks, received).toString("utf8");
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error(`${label} did not return valid JSON.`); }
  if (!isRecord(parsed)) throw new Error(`${label} returned an invalid response shape.`);
  return parsed;
}

async function fetchMetadataJson(url: string, fetchImpl: typeof fetch): Promise<Record<string, unknown> | null> {
  const response = await fetchImpl(url, {
    method: "GET",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
  });
  if (response.status === 404 || response.status === 405) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  try {
    return await readBoundedJson(response, `OAuth metadata at ${url}`);
  } catch {
    return null;
  }
}

export async function discoverOAuthMetadata(options: {
  serverUrl: string;
  wwwAuthenticate?: string | null;
  configuredAuthServer?: string;
  fetchImpl?: typeof fetch;
}): Promise<OAuthMetadata> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const resource = canonicalMcpResourceUrl(options.serverUrl);
  const parsedServer = new URL(resource);
  const challenge = parseWwwAuthenticateBearer(options.wwwAuthenticate ?? null);

  let authorizationServer = options.configuredAuthServer ? safeOAuthUrl(options.configuredAuthServer) : "";
  let scopesSupported: string[] | undefined;

  if (!authorizationServer) {
    const resourceCandidates: string[] = [];
    if (challenge.resourceMetadata) {
      resourceCandidates.push(safeOAuthUrl(challenge.resourceMetadata, resource));
    } else {
      const path = parsedServer.pathname === "/" ? "" : parsedServer.pathname;
      if (path) resourceCandidates.push(`${parsedServer.origin}/.well-known/oauth-protected-resource${path}`);
      resourceCandidates.push(`${parsedServer.origin}/.well-known/oauth-protected-resource`);
    }
    for (const candidate of resourceCandidates) {
      const meta = await fetchMetadataJson(candidate, fetchImpl);
      if (!meta) continue;
      if (typeof meta.resource === "string" && meta.resource.trim()) {
        const declaredResource = canonicalMcpResourceUrl(meta.resource);
        const prefix = declaredResource.endsWith("/") ? declaredResource : `${declaredResource}/`;
        if (declaredResource !== resource && !resource.startsWith(prefix)) {
          throw new Error(`Protected resource metadata at ${candidate} describes "${declaredResource}", not "${resource}".`);
        }
      }
      if (Array.isArray(meta.authorization_servers)) {
        const first = meta.authorization_servers.find((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
        if (first) authorizationServer = safeOAuthUrl(first);
      }
      if (Array.isArray(meta.scopes_supported)) {
        scopesSupported = meta.scopes_supported.filter((s): s is string => typeof s === "string" && s.trim().length > 0);
      }
      if (authorizationServer) break;
    }
  }

  if (!authorizationServer) authorizationServer = parsedServer.origin;
  const parsedAuth = new URL(authorizationServer);
  const authPath = parsedAuth.pathname.replace(/\/+$/, "");
  const authCandidates = authPath && authPath !== "/"
    ? [
        `${parsedAuth.origin}/.well-known/oauth-authorization-server${authPath}`,
        `${parsedAuth.origin}/.well-known/openid-configuration${authPath}`,
        `${parsedAuth.origin}${authPath}/.well-known/openid-configuration`,
      ]
    : [
        `${parsedAuth.origin}/.well-known/oauth-authorization-server`,
        `${parsedAuth.origin}/.well-known/openid-configuration`,
      ];

  let authMeta: Record<string, unknown> | null = null;
  for (const candidate of authCandidates) {
    authMeta = await fetchMetadataJson(candidate, fetchImpl);
    if (authMeta) break;
  }
  if (!authMeta) {
    throw new Error(`Could not discover OAuth authorization metadata for ${resource}.`);
  }
  const authorizationEndpoint = safeOAuthUrl(str(authMeta.authorization_endpoint));
  const tokenEndpoint = safeOAuthUrl(str(authMeta.token_endpoint));
  const registrationRaw = str(authMeta.registration_endpoint).trim();
  const registrationEndpoint = registrationRaw ? safeOAuthUrl(registrationRaw) : undefined;

  if (Array.isArray(authMeta.code_challenge_methods_supported)) {
    const methods = authMeta.code_challenge_methods_supported.map((entry) => str(entry));
    if (!methods.includes("S256")) {
      throw new Error(`The authorization server for ${resource} does not advertise PKCE S256 support.`);
    }
  }
  if (!scopesSupported && Array.isArray(authMeta.scopes_supported)) {
    scopesSupported = authMeta.scopes_supported.filter((s): s is string => typeof s === "string" && s.trim().length > 0);
  }

  return {
    resource,
    authorizationServer: canonicalMcpResourceUrl(authorizationServer),
    authorizationEndpoint,
    tokenEndpoint,
    ...(registrationEndpoint ? { registrationEndpoint } : {}),
    ...(scopesSupported?.length ? { scopesSupported } : {}),
  };
}

async function registerDynamicClient(registrationEndpoint: string, redirectUri: string, fetchImpl: typeof fetch): Promise<{ clientId: string; clientSecret?: string }> {
  const response = await fetchImpl(registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "Glitter",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
    signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
  });
  const payload = await readBoundedJson(response, "OAuth client registration");
  if (!response.ok) {
    throw new Error(`OAuth client registration failed (${response.status}): ${str(payload.error_description || payload.error || "request rejected")}.`);
  }
  const clientId = str(payload.client_id).trim();
  if (!clientId || clientId.length > 512) throw new Error("OAuth client registration did not return a valid client_id.");
  const clientSecret = str(payload.client_secret).trim() || undefined;
  if (clientSecret) diagnostics.rememberValues([clientSecret]);
  return { clientId, ...(clientSecret ? { clientSecret } : {}) };
}

function tokenResponseToCredential(
  payload: Record<string, unknown>,
  defaults: { tokenEndpoint: string; authorizationServer?: string; clientId?: string; clientSecret?: string; fallbackRefreshToken?: string; fallbackScope?: string },
): McpOAuthCredential {
  const accessToken = str(payload.access_token).trim();
  if (!accessToken) throw new Error("The OAuth server did not return an access_token.");
  const refreshToken = str(payload.refresh_token).trim() || defaults.fallbackRefreshToken;
  diagnostics.rememberValues([accessToken, refreshToken, defaults.clientSecret].filter((v): v is string => Boolean(v)));
  const expiresIn = typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in) && payload.expires_in > 0
    ? payload.expires_in
    : undefined;
  const expiresAt = expiresIn != null ? Date.now() + expiresIn * 1000 : undefined;
  const tokenType = str(payload.token_type).trim() || "Bearer";
  const scope = str(payload.scope).trim() || defaults.fallbackScope;
  return {
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    tokenType,
    ...(expiresAt != null ? { expiresAt } : {}),
    ...(scope ? { scope } : {}),
    ...(defaults.clientId ? { clientId: defaults.clientId } : {}),
    ...(defaults.clientSecret ? { clientSecret: defaults.clientSecret } : {}),
    tokenEndpoint: defaults.tokenEndpoint,
    ...(defaults.authorizationServer ? { authorizationServer: defaults.authorizationServer } : {}),
  };
}

export async function refreshMcpOAuthToken(options: {
  serverUrl: string;
  credential: McpOAuthCredential;
  fetchImpl?: typeof fetch;
}): Promise<McpOAuthCredential> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const { credential } = options;
  if (!credential.refreshToken) throw new McpOAuthInvalidGrant("No refresh token is stored.");
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: credential.refreshToken,
    resource: canonicalMcpResourceUrl(options.serverUrl),
  });
  if (credential.clientId) form.set("client_id", credential.clientId);
  if (credential.clientSecret) form.set("client_secret", credential.clientSecret);
  const response = await fetchImpl(safeOAuthUrl(credential.tokenEndpoint), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: form.toString(),
    signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
  });
  let payload: Record<string, unknown> = {};
  try { payload = await readBoundedJson(response, "OAuth token refresh"); } catch { /* error body may not be JSON */ }
  if (!response.ok) {
    const code = str(payload.error);
    const detail = str(payload.error_description || code || `HTTP ${response.status}`);
    if (response.status === 400 || response.status === 401 || code === "invalid_grant" || code === "invalid_token") {
      throw new McpOAuthInvalidGrant(`OAuth refresh failed (${detail}).`);
    }
    throw new Error(`OAuth refresh failed (${detail}).`);
  }
  return tokenResponseToCredential(payload, {
    tokenEndpoint: credential.tokenEndpoint,
    authorizationServer: credential.authorizationServer,
    clientId: credential.clientId,
    clientSecret: credential.clientSecret,
    fallbackRefreshToken: credential.refreshToken,
    fallbackScope: credential.scope,
  });
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function callbackPage(title: string, detail: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="font-family:-apple-system,system-ui,sans-serif;max-width:460px;margin:64px auto;padding:0 20px;line-height:1.5"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(detail)}</p></body></html>`;
}

type PendingFlow = {
  server: Server;
  timer: ReturnType<typeof setTimeout>;
  close: () => void;
};

export class McpOAuthManager {
  private readonly pending = new Map<string, PendingFlow>();

  async startFlow(options: {
    serverName: string;
    serverUrl: string;
    oauthConfig?: McpOAuthConfig;
    fetchImpl?: typeof fetch;
    onTokenSaved: (serverUrl: string, credential: McpOAuthCredential) => Promise<void> | void;
    onFlowFailed?: (serverName: string, message: string) => void;
  }): Promise<{ authorizeUrl: string; serverUrl: string }> {
    const fetchImpl = options.fetchImpl ?? fetch;
    const serverUrl = canonicalMcpResourceUrl(options.serverUrl);
    this.cancel(serverUrl);

    // Probe the MCP endpoint without credentials to read any RFC 9728 WWW-Authenticate hint.
    let wwwAuthenticate: string | null = null;
    try {
      const probe = await fetchImpl(serverUrl, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Glitter Harness", version: "0.1.0" } } }),
        signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
      });
      wwwAuthenticate = probe.headers.get("www-authenticate");
      await probe.body?.cancel().catch(() => {});
    } catch { /* fall back to standard well-known paths */ }

    const metadata = await discoverOAuthMetadata({
      serverUrl,
      wwwAuthenticate,
      configuredAuthServer: options.oauthConfig?.authorizationServer,
      fetchImpl,
    });

    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    const expectedState = randomBytes(24).toString("base64url");

    let settled = false;
    let closeServer = () => {};
    let redirectUri = "";
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
        return;
      }
      const state = url.searchParams.get("state");
      if (state !== expectedState) {
        res.writeHead(400, { "content-type": "text/html; charset=utf-8" }).end(callbackPage("Authorization mismatch", "This callback state did not match an active Glitter sign-in request."));
        return;
      }
      if (settled) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(callbackPage("Already completed", "You may close this tab and return to Glitter."));
        return;
      }
      settled = true;
      const err = url.searchParams.get("error");
      const errDesc = url.searchParams.get("error_description");
      const code = url.searchParams.get("code");
      if (err || !code) {
        const message = errDesc || err || "The authorization server did not return a code.";
        res.writeHead(400, { "content-type": "text/html; charset=utf-8" }).end(callbackPage("Sign-in cancelled", message));
        closeServer();
        options.onFlowFailed?.(options.serverName, `${options.serverName} sign-in was not completed: ${message}`);
        return;
      }
      void (async () => {
        try {
          const form = new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: redirectUri,
            client_id: clientId,
            code_verifier: codeVerifier,
            resource: serverUrl,
          });
          if (clientSecret) form.set("client_secret", clientSecret);
          const tokenRes = await fetchImpl(metadata.tokenEndpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
            body: form.toString(),
            signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
          });
          const payload = await readBoundedJson(tokenRes, "OAuth token exchange");
          if (!tokenRes.ok) {
            throw new Error(str(payload.error_description || payload.error || `HTTP ${tokenRes.status}`));
          }
          const credential = tokenResponseToCredential(payload, {
            tokenEndpoint: metadata.tokenEndpoint,
            authorizationServer: metadata.authorizationServer,
            clientId,
            clientSecret,
          });
          await options.onTokenSaved(serverUrl, credential);
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(callbackPage("Signed in to MCP server", `${options.serverName} is now authorized. You can close this tab and return to Glitter.`));
        } catch (error) {
          const reason = messageOf(error);
          res.writeHead(500, { "content-type": "text/html; charset=utf-8" }).end(callbackPage("Sign-in failed", reason));
          options.onFlowFailed?.(options.serverName, `${options.serverName} OAuth token exchange failed: ${reason}`);
        } finally {
          closeServer();
        }
      })();
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });

    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    if (!port) {
      server.close();
      throw new Error("Could not open a local OAuth callback port.");
    }
    redirectUri = `http://127.0.0.1:${port}/callback`;

    let clientId = options.oauthConfig?.clientId?.trim() ?? "";
    let clientSecret = options.oauthConfig?.clientSecret?.trim() || undefined;
    if (!clientId) {
      if (!metadata.registrationEndpoint) {
        server.close();
        throw new Error(`${options.serverName} does not support dynamic client registration. Add oauth.clientId in .glitter/mcp.json or configure an Authorization header.`);
      }
      try {
        const registered = await registerDynamicClient(metadata.registrationEndpoint, redirectUri, fetchImpl);
        clientId = registered.clientId;
        clientSecret = registered.clientSecret;
      } catch (error) {
        server.close();
        throw error;
      }
    }

    const timer = setTimeout(() => {
      closeServer();
    }, OAUTH_FLOW_TIMEOUT_MS);
    timer.unref?.();

    closeServer = () => {
      clearTimeout(timer);
      const active = this.pending.get(serverUrl);
      if (active?.server === server) this.pending.delete(serverUrl);
      try { server.closeAllConnections?.(); } catch { /* ignore */ }
      try { server.close(); } catch { /* ignore */ }
    };
    this.pending.set(serverUrl, { server, timer, close: closeServer });

    const authorize = new URL(metadata.authorizationEndpoint);
    authorize.searchParams.set("response_type", "code");
    authorize.searchParams.set("client_id", clientId);
    authorize.searchParams.set("redirect_uri", redirectUri);
    authorize.searchParams.set("code_challenge", codeChallenge);
    authorize.searchParams.set("code_challenge_method", "S256");
    authorize.searchParams.set("state", expectedState);
    authorize.searchParams.set("resource", serverUrl);
    const challengeScope = parseWwwAuthenticateBearer(wwwAuthenticate).scope;
    const scope = options.oauthConfig?.scopes?.length
      ? options.oauthConfig.scopes.join(" ")
      : challengeScope || metadata.scopesSupported?.join(" ");
    if (scope) authorize.searchParams.set("scope", scope);

    return { authorizeUrl: authorize.toString(), serverUrl };
  }

  cancel(serverUrl: string) {
    this.pending.get(serverUrl)?.close();
  }

  close() {
    for (const flow of [...this.pending.values()]) flow.close();
    this.pending.clear();
  }
}
