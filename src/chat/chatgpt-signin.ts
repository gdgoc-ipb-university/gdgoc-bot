import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, type JsonWebKey } from "node:crypto";
import { ChatGptAuthError, DYNAMIC_CLIENT, OPENAI_API, OPENAI_ISSUER, AUTH_TIMEOUT_MS, PLAN_SCOPE, tokenRequest, type Credentials, type Fetch } from "./chatgpt-auth.ts";

/**
 * Signing in with ChatGPT for plan usage (#211, ADR 0028), as OpenAI's sign-in docs describe it
 * (https://developers.openai.com/siwc/token-sharing-open-source/sign-in): the authorization
 * request with PKCE, state and nonce, the loopback callback, the code exchange, and the ID
 * token's check against OpenAI's published keys. The CLI's `login` runs it; saving the record
 * is the caller's.
 */

export const AUTHORIZE_URL = `${OPENAI_ISSUER}/api/accounts/authorize`;
export const JWKS_URL = `${OPENAI_ISSUER}/.well-known/jwks.json`;
/** `agent_name_hint` on the first registration: the app's name, the same on every host. */
export const AGENT_NAME = "Gogo";
export const SCOPES = ["openid", "profile", "email", "offline_access", "resource.invoke", PLAN_SCOPE] as const;
export const CALLBACK_PORT = 1455;
export const CALLBACK_PATH = "/auth/callback";
/** The clock difference an ID token's expiry allows, as in OpenAI's example. */
const CLOCK_SKEW_S = 5;

/** One authorization attempt's secrets, kept until its callback. */
export interface Attempt {
  /** `dynamic_agent_client` for a first registration, or the saved issued id. */
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  verifier: string;
}

export function newAttempt(clientId: string, port = CALLBACK_PORT): Attempt {
  const random = () => randomBytes(32).toString("base64url");
  return { clientId, redirectUri: `http://127.0.0.1:${port}${CALLBACK_PATH}`, state: random(), nonce: random(), verifier: random() };
}

export interface AuthorizeHints {
  hostId: string;
  /** For a returning account: its last ID token, which skips the account selector. Never logged. */
  idTokenHint?: string;
  loginHint?: string;
  /** `prompt=consent`, to grant plan usage after it was declined. */
  consent?: boolean;
}

/** The URL to open in the browser. With an ID token hint it is a secret: show it to the person only. */
export function authorizeUrl(attempt: Attempt, { hostId, idTokenHint, loginHint, consent }: AuthorizeHints): string {
  const query = new URLSearchParams({
    client_id: attempt.clientId,
    ...(attempt.clientId === DYNAMIC_CLIENT ? { agent_name_hint: AGENT_NAME } : {}),
    ext_agent_host_id: hostId,
    ...(idTokenHint ? { id_token_hint: idTokenHint } : {}),
    ...(loginHint ? { login_hint: loginHint } : {}),
    response_type: "code",
    redirect_uri: attempt.redirectUri,
    scope: SCOPES.join(" "),
    resource: OPENAI_API,
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
    ...(consent ? { prompt: "consent" } : {}),
  });
  // Spaces as %20, as each value is URL-encoded; a literal + is already %2B.
  return `${AUTHORIZE_URL}?${query.toString().replace(/\+/g, "%20")}`;
}

/** The callback's code and the client id to exchange it with, once its state matches this attempt. */
export function callbackResult(query: URLSearchParams, attempt: Attempt): { code: string; clientId: string } {
  const state = Buffer.from(query.get("state") ?? "");
  const expected = Buffer.from(attempt.state);
  if (state.length !== expected.length || !timingSafeEqual(state, expected)) throw new ChatGptAuthError("invalid", "the callback's state doesn't match this sign-in");
  const error = query.get("error");
  if (error === "access_denied") throw new ChatGptAuthError("denied", "the sign-in was declined in the browser, so ChatGPT plan usage isn't allowed");
  if (error) throw new ChatGptAuthError("invalid", `the sign-in failed: ${error.replace(/[^\w.-]/g, "").slice(0, 60)}`);
  const code = query.get("code");
  if (!code) throw new ChatGptAuthError("invalid", "the callback has no code");
  const issued = query.get("client_id") ?? undefined;
  if (attempt.clientId === DYNAMIC_CLIENT) {
    if (!issued || issued === DYNAMIC_CLIENT) throw new ChatGptAuthError("invalid", "the registration is incomplete: the callback has no issued client id");
    return { code, clientId: issued };
  }
  if (issued && issued !== attempt.clientId) throw new ChatGptAuthError("invalid", "the callback's client id isn't this account's registration");
  return { code, clientId: attempt.clientId };
}

/**
 * Checks an ID token as the sign-in docs ask: an RS256 signature by a key in OpenAI's JWKS, the
 * issuer, the audience (the issued client id), the expiry and this attempt's nonce.
 */
export async function verifyIdToken(idToken: string, { clientId, nonce, fetch, now = Date.now }: { clientId: string; nonce: string; fetch: Fetch; now?: () => number }): Promise<{ subject: string; email: string | undefined }> {
  const bad = (why: string) => new ChatGptAuthError("invalid", `the ID token ${why}`);
  const [head, body, signature, ...rest] = idToken.split(".");
  if (!head || !body || !signature || rest.length > 0) throw bad("isn't a JWT");
  const header = parseSegment(head);
  const claims = parseSegment(body);
  if (!isRecord(header) || !isRecord(claims)) throw bad("isn't a JWT");
  if (header.alg !== "RS256") throw bad("isn't signed with RS256");

  let keys: unknown;
  try {
    const response = await fetch(JWKS_URL, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) });
    if (!response.ok) throw new ChatGptAuthError("unavailable", `OpenAI's JWKS answered ${response.status}`);
    keys = await response.json();
  } catch (cause) {
    if (cause instanceof ChatGptAuthError) throw cause;
    throw new ChatGptAuthError("unavailable", "OpenAI's JWKS couldn't be read", { cause });
  }
  const listed: unknown[] = isRecord(keys) && Array.isArray(keys.keys) ? keys.keys : [];
  const jwk = listed.find((key) => isRecord(key) && key.kid === header.kid && key.kty === "RSA");
  if (!jwk) throw bad("is signed by a key OpenAI doesn't publish");
  let signed: boolean;
  try {
    signed = verify("RSA-SHA256", Buffer.from(`${head}.${body}`), createPublicKey({ key: jwk as JsonWebKey, format: "jwk" }), Buffer.from(signature, "base64url"));
  } catch {
    throw bad("is signed by a key that can't be read");
  }
  if (!signed) throw bad("has a wrong signature");

  const seconds = now() / 1000;
  if (claims.iss !== OPENAI_ISSUER) throw bad("has another issuer");
  const audience: unknown[] = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(clientId)) throw bad("is for another client");
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S < seconds) throw bad("has expired");
  if (typeof claims.iat !== "number") throw bad("has no issue time");
  if (claims.nonce !== nonce) throw bad("has another nonce");
  if (typeof claims.sub !== "string" || !claims.sub) throw bad("has no subject");
  return { subject: claims.sub, email: typeof claims.email === "string" ? claims.email : undefined };
}

export interface SignIn {
  credentials: Credentials;
  /** Whether `chatgpt.tokens.use.direct` was granted; without it, nothing may be asked of the plan. */
  plan: boolean;
}

/**
 * Finishes a sign-in from its callback: the code exchanged, the ID token checked, and, for a
 * returning account, the same person as before. The caller saves the record.
 */
export async function completeSignIn({ query, attempt, hostId, previous, fetch, now = Date.now }: { query: URLSearchParams; attempt: Attempt; hostId: string; previous?: Credentials | undefined; fetch: Fetch; now?: () => number }): Promise<SignIn> {
  const { code, clientId } = callbackResult(query, attempt);
  const tokens = await tokenRequest(fetch, { grant_type: "authorization_code", client_id: clientId, code, code_verifier: attempt.verifier, redirect_uri: attempt.redirectUri, resource: OPENAI_API });
  if (!tokens.id_token) throw new ChatGptAuthError("invalid", "OpenAI's token response has no ID token");
  const { subject, email } = await verifyIdToken(tokens.id_token, { clientId, nonce: attempt.nonce, fetch, now });
  if (previous && previous.client_id === clientId && previous.subject !== subject) throw new ChatGptAuthError("invalid", "this is another account than the saved one: sign in with --new to replace it");
  // The token response's scopes decide, not the callback's.
  const scopes = (tokens.scope ?? "").split(/\s+/).filter(Boolean).sort();
  const plan = scopes.includes(PLAN_SCOPE);
  if (plan && !tokens.refresh_token) throw new ChatGptAuthError("invalid", "OpenAI's token response has no refresh token");
  const credentials: Credentials = {
    ...(email ? { email } : {}),
    issuer: OPENAI_ISSUER,
    subject,
    client_id: clientId,
    ext_agent_host_id: hostId,
    id_token: tokens.id_token,
    access_token: tokens.access_token,
    ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
    token_type: tokens.token_type ?? "Bearer",
    expires_in: tokens.expires_in,
    scopes,
    saved_at: new Date(now()).toISOString(),
  };
  return { credentials, plan };
}

/** A JWT segment's JSON, or undefined. */
function parseSegment(segment: string): unknown {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
