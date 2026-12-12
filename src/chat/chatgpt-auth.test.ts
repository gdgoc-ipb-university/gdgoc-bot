import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ChatGptAuthError,
  DYNAMIC_CLIENT,
  OPENAI_API,
  OPENAI_ISSUER,
  TOKEN_URL,
  authPaths,
  createChatGptAuth,
  ensureHostId,
  importCredentials,
  readCredentials,
  saveCredentials,
  signOut,
  type AuthPaths,
  type Credentials,
} from "./chatgpt-auth.ts";

const NOW = Date.parse("2026-12-12T03:00:00Z");
const CLIENT = "oaiapp_test";
const HOST = "urn:uuid:0b7c2f9e-3d41-4a8e-9c55-1f2e3d4c5b6a";
const SCOPES = ["chatgpt.tokens.use.direct", "email", "offline_access", "openid", "profile", "resource.invoke"];

interface Call {
  url: string;
  form: URLSearchParams | undefined;
}

/** OpenAI's sign-in server: the token endpoint answers from `tokens` in turn, the rest from `extra`. */
function fakeServer(tokens: (() => Response)[], extra: Record<string, () => Response> = {}) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, form: typeof init.body === "string" ? new URLSearchParams(init.body) : undefined });
    if (url === TOKEN_URL) {
      const next = tokens.shift();
      if (!next) throw new Error("no more token responses");
      return next();
    }
    const handler = extra[url];
    if (handler) return handler();
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, calls };
}

const tokenResponse = (body: Record<string, unknown> = {}) => () =>
  Response.json({ access_token: "access-2", refresh_token: "refresh-2", token_type: "Bearer", expires_in: 3600, scope: SCOPES.join(" "), ...body });

let paths: AuthPaths;
beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), "chatgpt-auth-"));
  paths = authPaths({ CHATGPT_AUTH_FILE: join(dir, "creds", "chatgpt-auth.json") });
});

const saved = (extra: Partial<Credentials> = {}): Credentials => ({
  email: "person@example.com",
  issuer: OPENAI_ISSUER,
  subject: "user-1",
  client_id: CLIENT,
  ext_agent_host_id: HOST,
  id_token: "id-1",
  access_token: "access-1",
  refresh_token: "refresh-1",
  token_type: "Bearer",
  expires_in: 3600,
  scopes: SCOPES,
  saved_at: new Date(NOW).toISOString(),
  ...extra,
});

async function rejection(promise: Promise<unknown>): Promise<ChatGptAuthError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ChatGptAuthError)) throw new Error(`expected a ChatGptAuthError, got ${String(error)}`);
  for (const secret of ["access-1", "refresh-1", "access-2", "refresh-2", "id-1"]) expect(error.message).not.toContain(secret);
  return error;
}

describe("the credential file", () => {
  it("is written owner-only, with nothing left beside it", async () => {
    await saveCredentials(paths.file, saved());
    expect((await stat(paths.file)).mode & 0o777).toBe(0o600);
    expect(await readdir(join(paths.file, ".."))).toEqual(["chatgpt-auth.json"]);
    expect(await readCredentials(paths.file)).toEqual(saved());
  });

  it("names a malformed record without echoing it", async () => {
    await saveCredentials(paths.file, saved());
    await writeFile(paths.file, JSON.stringify({ ...saved(), client_id: DYNAMIC_CLIENT }));
    const error = await rejection(readCredentials(paths.file));
    expect(error.message).toContain("no issued client id");
  });

  it("keeps one host id for the host's life", async () => {
    const first = await ensureHostId(paths.hostIdFile);
    expect(first.created).toBe(true);
    expect(first.id).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    expect(await ensureHostId(paths.hostIdFile)).toEqual({ id: first.id, created: false });
    expect((await stat(paths.hostIdFile)).mode & 0o777).toBe(0o600);
  });

  it("imports another computer's sign-in with this host's id", async () => {
    expect((await rejection(importCredentials(paths, JSON.stringify(saved()), "copy.json"))).kind).toBe("missing");
    const { id } = await ensureHostId(paths.hostIdFile);
    await importCredentials(paths, JSON.stringify(saved()), "copy.json");
    expect(await readCredentials(paths.file)).toEqual({ ...saved(), ext_agent_host_id: id });
    expect(id).not.toBe(HOST);
  });
});

describe("tokens at run time", () => {
  it("uses a current token without asking OpenAI", async () => {
    await saveCredentials(paths.file, saved());
    const { fetch, calls } = fakeServer([]);
    expect(await createChatGptAuth({ paths, fetch, now: () => NOW + 30 * 60_000 }).token()).toBe("access-1");
    expect(calls).toEqual([]);
  });

  it("refreshes near the expiry and saves the rotated refresh token with the new access token", async () => {
    await saveCredentials(paths.file, saved());
    const { fetch, calls } = fakeServer([tokenResponse()]);
    const later = NOW + 58 * 60_000;
    expect(await createChatGptAuth({ paths, fetch, now: () => later }).token()).toBe("access-2");
    expect(Object.fromEntries(calls[0]?.form ?? [])).toEqual({ grant_type: "refresh_token", client_id: CLIENT, refresh_token: "refresh-1", resource: OPENAI_API });
    expect(await readCredentials(paths.file)).toMatchObject({ access_token: "access-2", refresh_token: "refresh-2", id_token: "id-1", saved_at: new Date(later).toISOString() });
    expect((await stat(paths.file)).mode & 0o777).toBe(0o600);
  });

  it("refreshes once when two processes find the token expiring together", async () => {
    await saveCredentials(paths.file, saved());
    const { fetch, calls } = fakeServer([tokenResponse()]);
    const later = () => NOW + 61 * 60_000;
    const [bot, evals] = [createChatGptAuth({ paths, fetch, now: later }), createChatGptAuth({ paths, fetch, now: later })];
    expect(await Promise.all([bot.token(), evals.token(), bot.token()])).toEqual(["access-2", "access-2", "access-2"]);
    expect(calls.filter((call) => call.url === TOKEN_URL)).toHaveLength(1);
  });

  it("after a 401, takes the token another process refreshed instead of refreshing again", async () => {
    await saveCredentials(paths.file, saved({ access_token: "access-2", refresh_token: "refresh-2" }));
    const { fetch, calls } = fakeServer([]);
    expect(await createChatGptAuth({ paths, fetch, now: () => NOW }).renew("access-1")).toBe("access-2");
    expect(calls).toEqual([]);
  });

  it("after a 401 to the current token, refreshes it", async () => {
    await saveCredentials(paths.file, saved());
    const { fetch } = fakeServer([tokenResponse()]);
    expect(await createChatGptAuth({ paths, fetch, now: () => NOW }).renew("access-1")).toBe("access-2");
  });

  it("says to sign in again when OpenAI refuses the refresh token, and keeps the file", async () => {
    await saveCredentials(paths.file, saved());
    const { fetch } = fakeServer([() => Response.json({ error: "refresh_token_reused", error_description: "refresh-1 was used" }, { status: 400 })]);
    const error = await rejection(createChatGptAuth({ paths, fetch, now: () => NOW + 2 * 3600_000 }).token());
    expect(error.kind).toBe("signed-out");
    expect(await readCredentials(paths.file)).toEqual(saved());
  });

  it("tells a missing sign-in, a signed-out one and one without plan usage apart", async () => {
    const auth = createChatGptAuth({ paths, fetch: fakeServer([]).fetch, now: () => NOW });
    expect((await rejection(auth.token())).kind).toBe("missing");
    await saveCredentials(paths.file, saved({ scopes: ["email", "openid", "profile"] }));
    expect((await rejection(auth.token())).kind).toBe("plan");
    await saveCredentials(paths.file, saved({ access_token: undefined, refresh_token: undefined }));
    expect((await rejection(auth.token())).kind).toBe("missing");
  });
});

describe("signing out", () => {
  const DISCOVERY = "https://auth.openai.com/.well-known/openid-configuration";
  const REVOKE = "https://auth.openai.com/api/accounts/oauth/revoke";

  it("revokes the refresh token, retrying a 5xx, then clears the tokens and keeps the registration", async () => {
    await saveCredentials(paths.file, saved());
    const answers = [new Response("", { status: 503 }), new Response("", { status: 200 })];
    const { fetch, calls } = fakeServer([], { [DISCOVERY]: () => Response.json({ revocation_endpoint: REVOKE }), [REVOKE]: () => answers.shift() as Response });
    expect(await signOut(paths, { fetch, retryMs: 1 })).toBe(true);
    const revokes = calls.filter((call) => call.url === REVOKE);
    expect(revokes).toHaveLength(2);
    expect(Object.fromEntries(revokes[0]?.form ?? [])).toEqual({ token: "refresh-1", token_type_hint: "refresh_token", client_id: CLIENT });
    const left = await readCredentials(paths.file);
    expect(left).toMatchObject({ client_id: CLIENT, subject: "user-1", ext_agent_host_id: HOST });
    expect(JSON.stringify(left)).not.toMatch(/access-1|refresh-1|id-1/);
  });

  it("clears the tokens and says so when the revocation isn't confirmed", async () => {
    await saveCredentials(paths.file, saved());
    const { fetch } = fakeServer([], { [DISCOVERY]: () => Response.json({ revocation_endpoint: REVOKE }), [REVOKE]: () => new Response("", { status: 400 }) });
    expect(await signOut(paths, { fetch, retryMs: 1 })).toBe(false);
    expect(await readFile(paths.file, "utf8")).not.toContain("refresh-1");
  });
});
