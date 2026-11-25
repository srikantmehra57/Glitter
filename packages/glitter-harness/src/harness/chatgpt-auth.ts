import { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { CHATGPT_API_ROOT, type ChatGptStatus } from "../chatgpt-plan.js";
import { diagnostics } from "../redaction.js";
import type { ChatGptAuthorization } from "./providers.js";
import { ProviderError } from "./wire.js";

const ISSUER = "https://auth.openai.com";
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
const JWKS = `${ISSUER}/.well-known/jwks.json`;
const CALLBACK = "/auth/callback";
const NEW_CLIENT = "dynamic_agent_client";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const FLOW_TIMEOUT = 5 * 60_000;
const HTTP_TIMEOUT = 12_000;
const REFRESH_ERRORS = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);

type Tokens = { accessToken: string; refreshToken?: string; idToken: string; scopes: string[]; expiresAt: number; earliestRefreshAt: number };
type Account = { id: string; clientId: string; subject: string; email?: string; name?: string; tokens?: Tokens };
export type ChatGptVault = { hostId?: string; activeId: string | null; accounts: Account[]; welcomed?: boolean };
type PendingSignIn = {
  server: Server;
  timer: NodeJS.Timeout;
  controller: AbortController;
  used: boolean;
  committing: boolean;
};

type NativeChatGpt = {
  read(): Promise<ChatGptVault | null>;
  write(vault: ChatGptVault): Promise<void>;
  openBrowser(url: string): Promise<void>;
  changed(status: ChatGptStatus, firstPlanUse: boolean): void;
};

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown): string => typeof value === "string" ? value : "";
const random = () => randomBytes(32).toString("base64url");
const issuedClient = (value: string) => value !== NEW_CLIENT && /^[\x21-\x7e]{1,256}$/.test(value);
const hasPlan = (account: Account | undefined) => account?.tokens?.scopes.includes(PLAN_SCOPE) === true;
const reconnect = () => new ProviderError("Reconnect your ChatGPT account in Settings → Models & providers.", undefined, "CHATGPT_AUTH_REQUIRED");

function equal(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function rememberTokens(tokens: Tokens) {
  diagnostics.rememberValues([tokens.accessToken, tokens.idToken, ...(tokens.refreshToken ? [tokens.refreshToken] : [])]);
}

function reply(response: ServerResponse, status: number, message: string) {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
    connection: "close",
  }).end(message);
}

class TokenError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(`ChatGPT sign-in returned HTTP ${status}.`);
  }
}

/** The bundled bridge runs the loopback OAuth exchange. Rust opens the browser
 * and reads or writes the Keychain through a private stdio handshake. */
export class ChatGptAuth {
  private vault: ChatGptVault = { activeId: null, accounts: [] };
  private loading?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private pending?: PendingSignIn;
  private session?: { accountId: string; controller: AbortController; authorization: ChatGptAuthorization };
  private error: string | null = null;
  private unsaved = false;
  private retryClientId?: string;

  constructor(private readonly native: NativeChatGpt, private readonly fetchImpl: typeof fetch = fetch) {}

  get authorization() { return this.session?.authorization; }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => {});
    return run;
  }

  load(): Promise<void> {
    return this.loading ??= this.native.read().then((saved) => {
      if (!saved) return;
      for (const account of saved.accounts) if (account.tokens) rememberTokens(account.tokens);
      this.setVault(saved);
    }).catch((error: unknown) => {
      this.loading = undefined;
      throw error;
    });
  }

  async status(): Promise<ChatGptStatus> {
    await this.load();
    return this.summary();
  }

  private summary(): ChatGptStatus {
    const labels = this.vault.accounts.map((account) => account.email || account.name || "ChatGPT account");
    return {
      activeId: this.vault.activeId,
      accounts: this.vault.accounts.map((account, index) => ({
        id: account.id,
        label: labels.filter((label) => label === labels[index]).length > 1 ? `${labels[index]} · Account ${index + 1}` : labels[index]!,
        signedIn: Boolean(account.tokens),
        planEnabled: hasPlan(account),
      })),
      pending: Boolean(this.pending),
      error: this.error,
    };
  }

  private setVault(vault: ChatGptVault, reauthorized = false) {
    this.vault = vault;
    const account = vault.accounts.find(({ id }) => id === vault.activeId);
    if (!reauthorized && account?.id === this.session?.accountId && hasPlan(account)) return;
    this.session?.controller.abort(reconnect());
    this.session = undefined;
    if (!account || !hasPlan(account)) return;
    const controller = new AbortController();
    const authorization = {
      id: randomUUID(),
      signal: controller.signal,
      accessToken: () => this.serial(() => this.accessToken(account.id, controller.signal)),
    };
    this.session = { accountId: account.id, controller, authorization };
  }

  private async flush() {
    if (!this.unsaved) return;
    await this.native.write(this.vault);
    this.unsaved = false;
  }

  async start(accountId?: string, consent = false): Promise<ChatGptStatus> {
    return this.serial(async () => {
      await this.load();
      await this.flush();
      if (this.pending) return this.summary();
      const account = this.vault.accounts.find(({ id }) => id === accountId);
      if (accountId && !account) throw new Error("That ChatGPT account is no longer saved.");
      if (!this.vault.hostId) {
        const next = { ...this.vault, hostId: `urn:uuid:${randomUUID()}` };
        await this.native.write(next);
        this.vault = next;
      }
      this.error = null;
      const clientId = account?.clientId ?? this.retryClientId;
      this.retryClientId = undefined;
      const state = random();
      const nonce = random();
      const verifier = random();
      const codeChallenge = createHash("sha256").update(verifier).digest("base64url");
      const controller = new AbortController();
      let redirectUri = "";
      const server = createServer({ headersTimeout: 5000, requestTimeout: 5000, connectionsCheckingInterval: 1000 }, (request, response) => {
        const origin = new URL(redirectUri);
        const target = request.url ?? "";
        if (request.method !== "GET" || request.headers.host !== origin.host || !target.startsWith(`${CALLBACK}?`)) {
          reply(response, 404, "This is the Glitter sign-in callback.");
          return;
        }
        const query = new URLSearchParams(target.slice(CALLBACK.length + 1));
        if (query.getAll("state").length !== 1 || !equal(query.get("state") ?? "", state) || attempt.used || this.pending !== attempt) {
          reply(response, 400, "This address does not match an active sign-in in Glitter.");
          return;
        }
        attempt.used = true;
        void this.serial(async () => {
          let firstPlanUse = false;
          try {
            controller.signal.throwIfAborted();
            const failure = query.get("error");
            if (failure) throw new Error(failure === "access_denied" ? "ChatGPT sign-in was declined." : "ChatGPT could not authorize this sign-in. Try again.");
            const code = query.get("code") ?? "";
            const returnedId = query.get("client_id");
            const issuedId = clientId ?? returnedId ?? "";
            if (!code || query.getAll("code").length !== 1 || query.getAll("client_id").length > 1 || !issuedClient(issuedId) || (returnedId !== null && returnedId !== issuedId)) {
              throw new Error("ChatGPT did not return a valid sign-in registration. Try again.");
            }
            diagnostics.rememberValues([code, verifier, state, nonce]);
            const payload = await this.requestTokens({ grant_type: "authorization_code", code, client_id: issuedId, code_verifier: verifier, redirect_uri: redirectUri, resource: CHATGPT_API_ROOT }, controller.signal).catch((error: unknown) => {
              if (error instanceof TokenError && error.code === "invalid_grant" && !account) this.retryClientId = issuedId;
              throw error;
            });
            const tokens = this.tokens(payload);
            const identity = await this.verifyIdentity(tokens.idToken, issuedId, nonce, controller.signal);
            const existing = this.vault.accounts.find((entry) => entry.clientId === issuedId);
            if (existing && existing.subject !== identity.subject) throw new Error("ChatGPT returned a different account. Choose the saved account or add a new one.");
            controller.signal.throwIfAborted();
            attempt.committing = true;
            clearTimeout(attempt.timer);
            const saved = { id: existing?.id ?? randomUUID(), clientId: issuedId, ...identity, tokens };
            const accounts = existing ? this.vault.accounts.map((entry) => entry.id === saved.id ? saved : entry) : [...this.vault.accounts, saved];
            firstPlanUse = !this.vault.welcomed && hasPlan(saved);
            const next = { ...this.vault, activeId: saved.id, accounts, welcomed: this.vault.welcomed || firstPlanUse };
            await this.native.write(next);
            this.setVault(next, true);
            reply(response, 200, "Signed in to Glitter. You can close this tab and return to the app.");
          } catch (error) {
            firstPlanUse = false;
            if (this.pending === attempt) this.error = error instanceof Error ? error.message : "Could not finish ChatGPT sign-in.";
            reply(response, 400, "ChatGPT sign-in did not complete. Return to Glitter for details.");
          } finally {
            this.finish(attempt, firstPlanUse);
          }
        });
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); });
      }).catch(() => { throw new Error("Glitter could not open a local ChatGPT sign-in listener."); });
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        throw new Error("Glitter could not open a local ChatGPT sign-in listener.");
      }
      redirectUri = `http://127.0.0.1:${address.port}${CALLBACK}`;
      const timer = setTimeout(() => this.stopAttempt("ChatGPT sign-in expired. Try again."), FLOW_TIMEOUT);
      timer.unref();
      const attempt = { server, timer, controller, used: false, committing: false };
      this.pending = attempt;
      server.on("error", () => this.stopAttempt("The local ChatGPT sign-in listener closed. Try again."));
      const url = new URL(AUTHORIZE);
      url.search = new URLSearchParams({
        client_id: clientId ?? NEW_CLIENT,
        ...(!clientId ? { agent_name_hint: "Glitter" } : {}),
        ...(account?.tokens?.idToken ? { id_token_hint: account.tokens.idToken } : {}),
        ...(account?.email ? { login_hint: account.email } : {}),
        ...(consent ? { prompt: "consent" } : {}),
        ext_agent_host_id: this.vault.hostId!, response_type: "code", redirect_uri: redirectUri,
        scope: SCOPES, resource: CHATGPT_API_ROOT, state, nonce, code_challenge_method: "S256", code_challenge: codeChallenge,
      }).toString();
      try {
        await this.native.openBrowser(url.toString());
      } catch (error) {
        this.stopAttempt("Could not open the browser for ChatGPT sign-in.");
        throw error;
      }
      this.native.changed(this.summary(), false);
      return this.summary();
    });
  }

  private finish(attempt: PendingSignIn, firstPlanUse = false) {
    if (this.pending !== attempt) return;
    this.pending = undefined;
    clearTimeout(attempt.timer);
    attempt.server.close();
    this.native.changed(this.summary(), firstPlanUse);
  }

  private stopAttempt(error: string | null) {
    const attempt = this.pending;
    if (!attempt || attempt.committing) return;
    this.error = error;
    attempt.controller.abort();
    this.finish(attempt);
    attempt.server.closeAllConnections();
  }

  async cancel(): Promise<ChatGptStatus> {
    this.stopAttempt(null);
    return this.status();
  }

  async signOut(accountId: string): Promise<ChatGptStatus> {
    return this.serial(async () => {
      await this.load();
      const account = this.vault.accounts.find(({ id }) => id === accountId);
      if (!account?.tokens) return this.summary();
      this.stopAttempt(null);
      const cleared = this.clearTokens(account);
      // Stop using the session immediately, even if remote revocation fails.
      this.setVault(cleared);
      this.unsaved = true;
      this.error = null;
      try {
        if (account.tokens.refreshToken) await this.revoke(account.clientId, account.tokens.refreshToken);
      } catch {
        this.error = "Signed out locally. Open ChatGPT settings to disconnect Glitter if you want to end the remote session.";
      } finally {
        try { await this.flush(); } finally { this.native.changed(this.summary(), false); }
      }
      return this.summary();
    });
  }

  private clearTokens(account: Account): ChatGptVault {
    const { tokens: _tokens, ...saved } = account;
    return {
      ...this.vault,
      activeId: this.vault.activeId === account.id ? null : this.vault.activeId,
      accounts: this.vault.accounts.map((entry) => entry.id === account.id ? saved : entry),
    };
  }

  private async accessToken(accountId: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    await this.flush();
    const account = this.vault.accounts.find(({ id }) => id === accountId);
    const tokens = account?.tokens;
    if (!account || !tokens || !hasPlan(account)) throw reconnect();
    const now = Date.now();
    if (now < tokens.expiresAt && (!tokens.refreshToken || now < Math.max(tokens.earliestRefreshAt, tokens.expiresAt - 60_000))) return tokens.accessToken;
    if (!tokens.refreshToken) return this.expire(account);
    let refreshed: Tokens;
    try {
      const payload = await this.requestTokens({ grant_type: "refresh_token", client_id: account.clientId, refresh_token: tokens.refreshToken, resource: CHATGPT_API_ROOT }, signal);
      refreshed = this.tokens(payload, tokens);
    } catch (error) {
      if (error instanceof TokenError && REFRESH_ERRORS.has(error.code)) return this.expire(account);
      if (error instanceof TokenError && error.code === "invalid_client") throw reconnect();
      if (Date.now() < tokens.expiresAt) return tokens.accessToken;
      throw new ProviderError("Could not renew the ChatGPT session. Try again in a moment.", undefined, "SERVER");
    }
    const next = { ...this.vault, accounts: this.vault.accounts.map((entry) => entry.id === accountId ? { ...entry, tokens: refreshed } : entry) };
    this.setVault(next);
    // The server rotates refresh tokens. Hold the replacement in memory until
    // Keychain accepts it, so a failed local write cannot replay the old token.
    this.unsaved = true;
    try { await this.flush(); } finally { if (!this.session) this.native.changed(this.summary(), false); }
    signal.throwIfAborted();
    return refreshed.accessToken;
  }

  private async expire(account: Account): Promise<never> {
    this.setVault(this.clearTokens(account));
    this.unsaved = true;
    this.error = "Your ChatGPT sign-in expired. Continue with your saved account to reconnect.";
    try { await this.flush(); } finally { this.native.changed(this.summary(), false); }
    throw reconnect();
  }

  private async requestTokens(values: Record<string, string>, signal: AbortSignal): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(TOKEN, {
      method: "POST", redirect: "error", headers: { accept: "application/json" }, body: new URLSearchParams(values),
      signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]),
    }).catch(() => { throw new Error("Could not reach ChatGPT to exchange credentials. Try again."); });
    const payload = record(await response.json().catch(() => null));
    if (!response.ok) throw new TokenError(string(payload.error), response.status);
    return payload;
  }

  private tokens(payload: Record<string, unknown>, previous?: Tokens): Tokens {
    const accessToken = string(payload.access_token);
    const refreshToken = string(payload.refresh_token);
    // The original verified ID token is retained as a hint. Refresh authenticates
    // the registration through its own rotating token, without a new nonce.
    const idToken = previous?.idToken ?? string(payload.id_token);
    const expiresIn = payload.expires_in;
    if (!accessToken || !idToken || (previous && !refreshToken) || string(payload.token_type).toLowerCase() !== "bearer" || typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new Error("ChatGPT returned incomplete credentials. Sign in again.");
    }
    const scopes = typeof payload.scope === "string" ? payload.scope.split(/\s+/).filter(Boolean) : previous?.scopes ?? [];
    const earliest = payload.earliest_refresh_at;
    const earliestRefreshAt = typeof earliest === "number" ? earliest * 1000 : Date.parse(string(earliest)) || 0;
    const tokens = { accessToken, idToken, ...(refreshToken ? { refreshToken } : {}), scopes, expiresAt: Date.now() + expiresIn * 1000, earliestRefreshAt };
    rememberTokens(tokens);
    return tokens;
  }

  private async verifyIdentity(token: string, clientId: string, nonce: string, signal: AbortSignal): Promise<Pick<Account, "subject" | "email" | "name">> {
    const invalid = new Error("Glitter could not verify the ChatGPT account. Sign in again.");
    const parts = token.split(".");
    if (token.length > 16_384 || parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) throw invalid;
    const [encodedHeader, encodedClaims, signature] = parts as [string, string, string];
    try {
      const header = record(JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8")));
      if (header.alg !== "RS256" || typeof header.kid !== "string" || "crit" in header) throw invalid;
      const response = await this.fetchImpl(JWKS, { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]) });
      if (!response.ok) throw invalid;
      const { keys } = record(await response.json());
      const key = (Array.isArray(keys) ? keys.map(record) : []).find((row) => row.kid === header.kid && row.kty === "RSA" && row.alg === "RS256" && row.use === "sig");
      if (!key || typeof key.n !== "string" || typeof key.e !== "string") throw invalid;
      const publicKey = createPublicKey({ key: { kty: "RSA", n: key.n, e: key.e }, format: "jwk" });
      if (!verify("RSA-SHA256", Buffer.from(`${encodedHeader}.${encodedClaims}`), publicKey, Buffer.from(signature, "base64url"))) throw invalid;
      const claims = record(JSON.parse(Buffer.from(encodedClaims, "base64url").toString("utf8")));
      const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      const now = Math.floor(Date.now() / 1000);
      const subject = string(claims.sub);
      if (claims.iss !== ISSUER || !audiences.includes(clientId) || ((audiences.length > 1 || claims.azp !== undefined) && claims.azp !== clientId)
        || !subject || typeof claims.exp !== "number" || claims.exp <= now || typeof claims.iat !== "number" || claims.iat > now + 5
        || (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > now + 5)) || !equal(string(claims.nonce), nonce)) throw invalid;
      return { subject, email: string(claims.email).slice(0, 254) || undefined, name: string(claims.name).slice(0, 100) || undefined };
    } catch { throw invalid; }
  }

  private async revoke(clientId: string, token: string) {
    const discovery = await this.fetchImpl(DISCOVERY, { redirect: "error", signal: AbortSignal.timeout(HTTP_TIMEOUT) });
    if (!discovery.ok) throw new Error("ChatGPT sign-out discovery failed.");
    const metadata = record(await discovery.json());
    const endpoint = new URL(string(metadata.revocation_endpoint));
    if (metadata.issuer !== ISSUER || endpoint.origin !== ISSUER || endpoint.username || endpoint.password) throw new Error("Invalid ChatGPT sign-out endpoint.");
    for (let attempt = 0; attempt < 2; ++attempt) {
      const response = await this.fetchImpl(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(HTTP_TIMEOUT),
        body: new URLSearchParams({ token, token_type_hint: "refresh_token", client_id: clientId }),
      }).catch(() => null);
      if (response?.ok) return;
      if (response && response.status < 500) break;
      if (attempt === 0) await delay(500);
    }
    throw new Error("ChatGPT sign-out was not confirmed.");
  }
}
