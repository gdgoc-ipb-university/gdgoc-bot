import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ChatGptAuthError, DYNAMIC_CLIENT, OPENAI_API, OPENAI_ISSUER, PLAN_SCOPE, TOKEN_URL, type Credentials } from "./chatgpt-auth.ts";
import { AGENT_NAME, JWKS_URL, authorizeUrl, completeSignIn, newAttempt, type Attempt } from "./chatgpt-signin.ts";

const NOW = Date.parse("2026-12-12T03:00:00Z");
const CLIENT = "oaiapp_test";
const HOST = "urn:uuid:0b7c2f9e-3d41-4a8e-9c55-1f2e3d4c5b6a";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS = { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }] };

function jwt(claims: Record<string, unknown>, kid = "k1"): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${part({ alg: "RS256", kid })}.${part(claims)}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url")}`;
}

const idClaims = (nonce: string, extra: Record<string, unknown> = {}) => ({ iss: OPENAI_ISSUER, aud: CLIENT, sub: "user-1", email: "person@example.com", iat: NOW / 1000, exp: NOW / 1000 + 3600, nonce, ...extra });

/** OpenAI's sign-in server: the token endpoint answers `token` once, JWKS always. */
function fakeServer(token?: Record<string, unknown>) {
  const forms: URLSearchParams[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    if (url === JWKS_URL) return Response.json(JWKS);
    if (url === TOKEN_URL && token) {
      forms.push(new URLSearchParams(init.body as string));
      return Response.json({ access_token: "access-2", refresh_token: "refresh-2", token_type: "Bearer", expires_in: 3600, scope: "chatgpt.tokens.use.direct email offline_access openid profile resource.invoke", ...token });
    }
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, forms };
}

const callback = (attempt: Attempt, extra: Record<string, string> = { client_id: CLIENT }) => new URLSearchParams({ code: "code-1", state: attempt.state, ...extra });

async function rejection(promise: Promise<unknown>): Promise<ChatGptAuthError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ChatGptAuthError)) throw new Error(`expected a ChatGptAuthError, got ${String(error)}`);
  expect(error.message).not.toMatch(/access-2|refresh-2|code-1/);
  return error;
}

describe("the authorization request", () => {
  it("registers Gogo on the first sign-in, with PKCE S256 and the plan scopes", () => {
    const attempt = newAttempt(DYNAMIC_CLIENT);
    const url = new URL(authorizeUrl(attempt, { hostId: HOST }));
    expect(`${url.origin}${url.pathname}`).toBe("https://auth.openai.com/api/accounts/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: DYNAMIC_CLIENT,
      agent_name_hint: AGENT_NAME,
      ext_agent_host_id: HOST,
      response_type: "code",
      redirect_uri: "http://127.0.0.1:1455/auth/callback",
      scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
      resource: OPENAI_API,
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
    });
  });

  it("reuses the issued client id without the name hint on a later sign-in", () => {
    const query = new URL(authorizeUrl(newAttempt(CLIENT, 54321), { hostId: HOST, idTokenHint: "id-1", loginHint: "person@example.com", consent: true })).searchParams;
    expect(query.get("client_id")).toBe(CLIENT);
    expect(query.has("agent_name_hint")).toBe(false);
    expect(query.get("redirect_uri")).toBe("http://127.0.0.1:54321/auth/callback");
    expect(query.get("id_token_hint")).toBe("id-1");
    expect(query.get("login_hint")).toBe("person@example.com");
    expect(query.get("prompt")).toBe("consent");
  });
});

describe("completing a sign-in", () => {
  it("exchanges the code with the issued client id and returns a checked record", async () => {
    const attempt = newAttempt(DYNAMIC_CLIENT);
    const { fetch, forms } = fakeServer({ id_token: jwt(idClaims(attempt.nonce)) });
    const { credentials, plan } = await completeSignIn({ query: callback(attempt), attempt, hostId: HOST, fetch, now: () => NOW });
    expect(plan).toBe(true);
    expect(forms.map((form) => Object.fromEntries(form))).toEqual([
      { grant_type: "authorization_code", client_id: CLIENT, code: "code-1", code_verifier: attempt.verifier, redirect_uri: attempt.redirectUri, resource: OPENAI_API },
    ]);
    expect(credentials).toMatchObject({ email: "person@example.com", subject: "user-1", client_id: CLIENT, ext_agent_host_id: HOST, access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600, saved_at: "2026-12-12T03:00:00.000Z" });
    expect(credentials.scopes).toContain(PLAN_SCOPE);
  });

  it("refuses a callback for another attempt before reading anything else", async () => {
    const attempt = newAttempt(DYNAMIC_CLIENT);
    const error = await rejection(completeSignIn({ query: new URLSearchParams({ state: "other", error: "access_denied" }), attempt, hostId: HOST, fetch: fakeServer().fetch }));
    expect(error.kind).toBe("invalid");
  });

  it("stops on a declined consent, and on a registration without an issued client id", async () => {
    const attempt = newAttempt(DYNAMIC_CLIENT);
    const { fetch } = fakeServer();
    expect((await rejection(completeSignIn({ query: callback(attempt, { error: "access_denied" }), attempt, hostId: HOST, fetch }))).kind).toBe("denied");
    expect((await rejection(completeSignIn({ query: callback(attempt, {}), attempt, hostId: HOST, fetch }))).message).toContain("no issued client id");
  });

  it("refuses a returning sign-in whose callback names another client", async () => {
    const attempt = newAttempt(CLIENT);
    expect((await rejection(completeSignIn({ query: callback(attempt, { client_id: "oaiapp_other" }), attempt, hostId: HOST, fetch: fakeServer().fetch }))).kind).toBe("invalid");
  });

  it.each([
    ["another nonce", (nonce: string) => jwt(idClaims(`${nonce}x`)), "another nonce"],
    ["another audience", (nonce: string) => jwt(idClaims(nonce, { aud: "oaiapp_other" })), "another client"],
    ["another issuer", (nonce: string) => jwt(idClaims(nonce, { iss: "https://example.com" })), "another issuer"],
    ["an expiry in the past", (nonce: string) => jwt(idClaims(nonce, { exp: NOW / 1000 - 60 })), "expired"],
    ["an unknown key", (nonce: string) => jwt(idClaims(nonce), "k2"), "doesn't publish"],
    [
      "a changed payload",
      (nonce: string) => {
        const [head, , signature] = jwt(idClaims(nonce)).split(".");
        return `${head}.${Buffer.from(JSON.stringify(idClaims(nonce, { sub: "user-2" }))).toString("base64url")}.${signature}`;
      },
      "wrong signature",
    ],
  ])("refuses an ID token with %s", async (_, token, why) => {
    const attempt = newAttempt(DYNAMIC_CLIENT);
    const error = await rejection(completeSignIn({ query: callback(attempt), attempt, hostId: HOST, fetch: fakeServer({ id_token: token(attempt.nonce) }).fetch, now: () => NOW }));
    expect(error.kind).toBe("invalid");
    expect(error.message).toContain(why);
  });

  it("says when plan usage wasn't granted", async () => {
    const attempt = newAttempt(DYNAMIC_CLIENT);
    const { fetch } = fakeServer({ id_token: jwt(idClaims(attempt.nonce)), scope: "openid profile email", refresh_token: undefined });
    const { plan, credentials } = await completeSignIn({ query: callback(attempt), attempt, hostId: HOST, fetch, now: () => NOW });
    expect(plan).toBe(false);
    expect(credentials.scopes).toEqual(["email", "openid", "profile"]);
  });

  it("refuses another person on a saved registration", async () => {
    const attempt = newAttempt(CLIENT);
    const previous = { issuer: OPENAI_ISSUER, subject: "user-1", client_id: CLIENT, ext_agent_host_id: HOST, scopes: [], saved_at: new Date(NOW).toISOString() } satisfies Credentials;
    const { fetch } = fakeServer({ id_token: jwt(idClaims(attempt.nonce, { sub: "user-2" })) });
    expect((await rejection(completeSignIn({ query: callback(attempt), attempt, hostId: HOST, previous, fetch, now: () => NOW }))).message).toContain("another account");
  });
});
