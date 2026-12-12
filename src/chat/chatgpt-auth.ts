import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * The ChatGPT plan's credentials (#211, ADR 0028), from OpenAI's docs only
 * (https://developers.openai.com/siwc/token-sharing-open-source): this host's id, the credential
 * file, its import from the computer that signed in, the sign-out, and the access token at run
 * time, refreshed under a lock so the bot and `pnpm eval:chat` never race a rotating refresh
 * token. The sign-in itself is in `chatgpt-signin.ts`. Nothing here logs, prints or puts a token
 * in an error.
 */

export const OPENAI_ISSUER = "https://auth.openai.com";
export const TOKEN_URL = `${OPENAI_ISSUER}/api/accounts/oauth/token`;
/** Where the revocation endpoint is named, as the sign-out docs ask. */
export const DISCOVERY_URL = `${OPENAI_ISSUER}/.well-known/openid-configuration`;
/** The `resource` of every authorization, exchange and refresh, and the API the tokens are for. */
export const OPENAI_API = "https://api.openai.com/v1";
/** The first registration's client id; never saved, never used to exchange a code. */
export const DYNAMIC_CLIENT = "dynamic_agent_client";
/** Without this scope granted, the sign-in is an identity only, and the plan can't be used. */
export const PLAN_SCOPE = "chatgpt.tokens.use.direct";
/** An access token lasts an hour; it is refreshed this long before it ends. */
export const REFRESH_MARGIN_MS = 5 * 60_000;
/** Per request to OpenAI's sign-in server. */
export const AUTH_TIMEOUT_MS = 15_000;
/** How long a refresh waits for another process's, and when a lock left by a crash is taken over. */
export const LOCK_WAIT_MS = 30_000;
export const LOCK_STALE_MS = 60_000;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The credential record of OpenAI's sign-in docs; the tokens are gone after a sign-out. */
export interface Credentials {
  email?: string;
  issuer: string;
  /** The ID token's validated `sub`. */
  subject: string;
  /** The issued client id, such as `oaiapp_…`. */
  client_id: string;
  /** The id of the host that holds this file: an import replaces it with the destination's. */
  ext_agent_host_id: string;
  id_token?: string;
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  /** Seconds after `saved_at`. */
  expires_in?: number;
  scopes: string[];
  /** When the token response came, ISO 8601 in UTC. */
  saved_at: string;
}

/**
 * - `missing`: no credential file, no host id, or signed out: sign in and import.
 * - `signed-out`: OpenAI no longer takes the refresh token: sign in again.
 * - `plan`: the sign-in doesn't allow ChatGPT plan usage (consent declined, or the workspace's policy).
 * - `denied`: the person declined in the browser.
 * - `client`: OpenAI doesn't know the client id.
 * - `unavailable`: OpenAI's sign-in server failed, timed out or couldn't be reached; or the lock stayed taken.
 * - `invalid`: something doesn't check out: the file, the callback, a token or a response.
 */
export type AuthErrorKind = "missing" | "signed-out" | "plan" | "denied" | "client" | "unavailable" | "invalid";

export class ChatGptAuthError extends Error {
  readonly kind: AuthErrorKind;

  constructor(kind: AuthErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ChatGptAuthError";
    this.kind = kind;
  }
}

export interface AuthPaths {
  /** `CHATGPT_AUTH_FILE`, by default `~/credentials/gdgoc-bot/chatgpt-auth.json`. */
  file: string;
  /** This host's id, beside the credentials, so an import never brings another host's. */
  hostIdFile: string;
  lockFile: string;
}

export function authPaths(env: Readonly<Record<string, string | undefined>>): AuthPaths {
  const file = env.CHATGPT_AUTH_FILE?.trim() || join(env.HOME?.trim() || homedir(), "credentials", "gdgoc-bot", "chatgpt-auth.json");
  if (!isAbsolute(file)) throw new ChatGptAuthError("invalid", "CHATGPT_AUTH_FILE is not an absolute path");
  return { file, hostIdFile: join(dirname(file), "chatgpt-host-id"), lockFile: `${file}.lock` };
}

const HOST_ID = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** This host's `ext_agent_host_id`, or undefined before `host-id` made one. */
export async function readHostId(file: string): Promise<string | undefined> {
  const text = await readFile(file, "utf8").catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  });
  if (text === undefined) return undefined;
  const id = text.trim();
  if (!HOST_ID.test(id)) throw new ChatGptAuthError("invalid", `${file} doesn't hold a urn:uuid host id`);
  return id;
}

/** Makes this host's id once, a `urn:uuid:` of a random UUID, and keeps it for the host's life. */
export async function ensureHostId(file: string): Promise<{ id: string; created: boolean }> {
  const existing = await readHostId(file);
  if (existing) return { id: existing, created: false };
  const id = `urn:uuid:${randomUUID()}`;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  // `wx`: a host id made meanwhile by another process wins.
  const handle = await open(file, "wx", 0o600).catch((error: unknown) => {
    if (codeOf(error) === "EEXIST") return undefined;
    throw error;
  });
  if (!handle) return { id: (await readHostId(file)) as string, created: false };
  try {
    await handle.writeFile(`${id}\n`);
  } finally {
    await handle.close();
  }
  return { id, created: true };
}

/** Writes owner-only, all at once: a reader sees the old file or the new one, never half of one. */
export async function writeSecret(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await open(temp, "wx", 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/**
 * Runs `work` holding the lock file, which the bot and `pnpm eval:chat` share. A lock older than
 * `LOCK_STALE_MS` was left by a process that died, and is taken over.
 */
export async function withLock<T>(lockFile: string, work: () => Promise<T>, { waitMs = LOCK_WAIT_MS, staleMs = LOCK_STALE_MS } = {}): Promise<T> {
  const started = Date.now();
  await mkdir(dirname(lockFile), { recursive: true, mode: 0o700 });
  for (;;) {
    const handle = await open(lockFile, "wx", 0o600).catch((error: unknown) => {
      if (codeOf(error) === "EEXIST") return undefined;
      throw error;
    });
    if (handle) {
      await handle.writeFile(`${process.pid}\n`).finally(() => handle.close());
      break;
    }
    const age = await stat(lockFile).then((info) => Date.now() - info.mtimeMs, () => 0);
    if (age > staleMs) {
      await rm(lockFile, { force: true });
      continue;
    }
    if (Date.now() - started > waitMs) throw new ChatGptAuthError("unavailable", "another process kept the ChatGPT credential lock");
    await sleep(50 + Math.random() * 100);
  }
  try {
    return await work();
  } finally {
    await rm(lockFile, { force: true });
  }
}

export interface TokenResponse {
  access_token: string;
  refresh_token: string | undefined;
  id_token: string | undefined;
  token_type: string | undefined;
  expires_in: number;
  scope: string | undefined;
}

/** Refresh error codes that mean signing in again ([refresh errors](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery#refresh-errors)). */
const SIGNED_OUT = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);

/** A form-encoded POST to the token endpoint; its error is OAuth's `error` code, never its description. */
export async function tokenRequest(fetch: Fetch, form: Record<string, string>): Promise<TokenResponse> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) });
    body = await response.json().catch(() => undefined);
  } catch (cause) {
    throw new ChatGptAuthError("unavailable", "OpenAI's sign-in server couldn't be reached", { cause });
  }
  if (!response.ok) {
    const inner = isRecord(body) ? body.error : undefined;
    const code = typeof inner === "string" ? inner : isRecord(inner) && typeof inner.code === "string" ? inner.code : undefined;
    const detail = `OpenAI's token endpoint answered ${response.status}${code ? ` ${code}` : ""}`;
    if (response.status >= 500) throw new ChatGptAuthError("unavailable", detail);
    if (code === "invalid_client") throw new ChatGptAuthError("client", detail);
    if (code && SIGNED_OUT.has(code)) throw new ChatGptAuthError(form.grant_type === "refresh_token" ? "signed-out" : "invalid", detail);
    throw new ChatGptAuthError("invalid", detail);
  }
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  if (!isRecord(body) || !text(body.access_token) || typeof body.expires_in !== "number") throw new ChatGptAuthError("invalid", "OpenAI's token response has no access token or expiry");
  return {
    access_token: body.access_token as string,
    refresh_token: text(body.refresh_token),
    id_token: text(body.id_token),
    token_type: text(body.token_type),
    expires_in: body.expires_in,
    scope: text(body.scope),
  };
}

/** The record in a credential file, checked field by field; never echoes a value. */
export function credentialsOf(json: unknown, where: string): Credentials {
  const bad = (why: string) => new ChatGptAuthError("invalid", `${where} ${why}`);
  if (!isRecord(json)) throw bad("isn't a credential record");
  for (const field of ["issuer", "subject", "client_id", "ext_agent_host_id", "saved_at"] as const) {
    if (typeof json[field] !== "string" || !json[field]) throw bad(`has no ${field}`);
  }
  if (json.issuer !== OPENAI_ISSUER) throw bad("isn't from OpenAI's sign-in");
  if (json.client_id === DYNAMIC_CLIENT) throw bad("has no issued client id");
  if (!Array.isArray(json.scopes) || !json.scopes.every((scope) => typeof scope === "string")) throw bad("has no scopes");
  for (const field of ["email", "id_token", "access_token", "refresh_token", "token_type"] as const) {
    if (json[field] !== undefined && typeof json[field] !== "string") throw bad(`has a malformed ${field}`);
  }
  if (json.expires_in !== undefined && typeof json.expires_in !== "number") throw bad("has a malformed expires_in");
  if (Number.isNaN(Date.parse(json.saved_at as string))) throw bad("has a malformed saved_at");
  return json as unknown as Credentials;
}

/** The record at `file`, or undefined when there is none. */
export async function readCredentials(file: string): Promise<Credentials | undefined> {
  const text = await readFile(file, "utf8").catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  });
  if (text === undefined) return undefined;
  const json = parseJson(text);
  return credentialsOf(json, file);
}

export function saveCredentials(file: string, credentials: Credentials): Promise<void> {
  return writeSecret(file, `${JSON.stringify(credentials, null, 2)}\n`);
}

/** When the access token stops working, in ms; 0 without one. */
export function expiresAt(credentials: Credentials): number {
  return credentials.access_token && credentials.expires_in !== undefined ? Date.parse(credentials.saved_at) + credentials.expires_in * 1000 : 0;
}

/** What the bot and the CLI's `models` and `check` ask for a token. */
export interface ChatGptAuth {
  /** A current access token, refreshed first when it ends within `REFRESH_MARGIN_MS`. */
  token(): Promise<string>;
  /** After a 401 to `stale`: the token another process refreshed since, or a refresh now. */
  renew(stale: string): Promise<string>;
}

export function createChatGptAuth({ paths, fetch = globalThis.fetch, now = Date.now }: { paths: AuthPaths; fetch?: Fetch; now?: () => number }): ChatGptAuth {
  /** One refresh at a time in this process; other processes wait on the lock. */
  let refreshing: Promise<string> | undefined;

  const usable = async (): Promise<Credentials & { access_token: string; refresh_token: string }> => {
    const credentials = await readCredentials(paths.file);
    if (!credentials) throw new ChatGptAuthError("missing", `there is no ChatGPT sign-in at ${paths.file}: sign in and import it (docs/DEPLOY.md)`);
    if (!credentials.scopes.includes(PLAN_SCOPE)) throw new ChatGptAuthError("plan", "the ChatGPT sign-in doesn't allow plan usage: the consent was declined or the workspace doesn't allow it");
    if (!credentials.access_token || !credentials.refresh_token) throw new ChatGptAuthError("missing", "the ChatGPT sign-in was signed out: sign in and import it again");
    return credentials as Credentials & { access_token: string; refresh_token: string };
  };

  const refresh = (needed: (credentials: Credentials & { access_token: string }) => boolean): Promise<string> => {
    refreshing ??= withLock(paths.lockFile, async () => {
      // Another process may have refreshed while this one waited: its token is the one to use.
      const credentials = await usable();
      if (!needed(credentials)) return credentials.access_token;
      const tokens = await tokenRequest(fetch, { grant_type: "refresh_token", client_id: credentials.client_id, refresh_token: credentials.refresh_token, resource: OPENAI_API });
      // The access token, its expiry, the scopes and the rotated refresh token change together.
      const next: Credentials = {
        ...credentials,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token ?? credentials.refresh_token,
        ...(tokens.id_token ? { id_token: tokens.id_token } : {}),
        token_type: tokens.token_type ?? credentials.token_type ?? "Bearer",
        expires_in: tokens.expires_in,
        scopes: tokens.scope ? tokens.scope.split(/\s+/).filter(Boolean).sort() : credentials.scopes,
        saved_at: new Date(now()).toISOString(),
      };
      await saveCredentials(paths.file, next);
      if (!next.scopes.includes(PLAN_SCOPE)) throw new ChatGptAuthError("plan", "the refreshed ChatGPT sign-in no longer allows plan usage");
      return tokens.access_token;
    }).finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  };

  const soon = (credentials: Credentials) => now() >= expiresAt(credentials) - REFRESH_MARGIN_MS;

  return {
    async token() {
      const credentials = await usable();
      return soon(credentials) ? refresh(soon) : credentials.access_token;
    },
    renew(stale) {
      return refresh((credentials) => credentials.access_token === stale);
    },
  };
}

/**
 * Brings a credential file signed in on another computer to this host, with this host's id in
 * place of the other's ([self-hosted VMs](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)).
 */
export async function importCredentials(paths: AuthPaths, text: string, source: string): Promise<Credentials> {
  const hostId = await readHostId(paths.hostIdFile);
  if (!hostId) throw new ChatGptAuthError("missing", `this host has no id yet at ${paths.hostIdFile}: run host-id first`);
  const imported = credentialsOf(parseJson(text), source);
  if (!imported.access_token || !imported.refresh_token) throw new ChatGptAuthError("missing", `${source} is signed out: sign in again before copying it`);
  const credentials = { ...imported, ext_agent_host_id: hostId };
  await withLock(paths.lockFile, () => saveCredentials(paths.file, credentials));
  return credentials;
}

/** Revocation's tries after a 5xx or a lost connection, as the sign-out docs ask. */
const REVOKE_TRIES = 3;

/**
 * Signs out: revokes the refresh token at OpenAI's revocation endpoint, then clears the tokens
 * and keeps the account, its client id and the host id for a later sign-in. Returns whether
 * OpenAI confirmed the revocation; when not, the tokens are cleared anyway.
 */
export async function signOut(paths: AuthPaths, { fetch = globalThis.fetch, retryMs = 1_000 }: { fetch?: Fetch; retryMs?: number } = {}): Promise<boolean> {
  return withLock(paths.lockFile, async () => {
    const credentials = await readCredentials(paths.file);
    if (!credentials) throw new ChatGptAuthError("missing", `there is no ChatGPT sign-in at ${paths.file}`);
    const revoked = credentials.refresh_token ? await revoke(credentials.client_id, credentials.refresh_token, fetch, retryMs) : true;
    const kept: Credentials = { ...credentials };
    delete kept.access_token;
    delete kept.refresh_token;
    delete kept.id_token;
    delete kept.expires_in;
    await saveCredentials(paths.file, kept);
    return revoked;
  });
}

async function revoke(clientId: string, refreshToken: string, fetch: Fetch, retryMs: number): Promise<boolean> {
  const request = async (url: string, init: RequestInit = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) });
  for (let attempt = 1; attempt <= REVOKE_TRIES; attempt++) {
    try {
      const discovery: unknown = await (await request(DISCOVERY_URL, { headers: { accept: "application/json" } })).json();
      const endpoint = isRecord(discovery) && typeof discovery.revocation_endpoint === "string" ? discovery.revocation_endpoint : undefined;
      if (!endpoint?.startsWith(`${OPENAI_ISSUER}/`)) return false;
      const response = await request(endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: refreshToken, token_type_hint: "refresh_token", client_id: clientId }).toString(),
      });
      if (response.ok) return true;
      if (response.status < 500) return false;
    } catch {
      // A lost connection is tried again, like a 5xx.
    }
    if (attempt < REVOKE_TRIES) await sleep(retryMs * attempt);
  }
  return false;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function codeOf(error: unknown): unknown {
  return isRecord(error) ? error.code : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
