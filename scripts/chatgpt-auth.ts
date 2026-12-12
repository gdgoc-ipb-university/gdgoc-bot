/**
 * The ChatGPT plan's sign-in for the chat (#211, ADR 0028; docs/DEPLOY.md has the steps):
 *
 *   pnpm chatgpt-auth host-id            makes this host's id once, and prints it
 *   pnpm chatgpt-auth login [--new] [--consent] [--client-id <id>] [--port <n>]
 *                                        signs in through the browser on this computer
 *   pnpm chatgpt-auth import <file>      takes a sign-in made on another computer, with this host's id
 *   pnpm chatgpt-auth status             what is saved, never a token
 *   pnpm chatgpt-auth models             the account's models, for CHATGPT_MODEL
 *   pnpm chatgpt-auth check [--model <slug>]
 *                                        one small response, to see the plan answers
 *   pnpm chatgpt-auth logout             revokes the session and clears the tokens
 *
 * The file is CHATGPT_AUTH_FILE, by default ~/credentials/gdgoc-bot/chatgpt-auth.json, and the
 * host id `chatgpt-host-id` beside it. Exits 1 when the command failed, 2 when it was misused.
 */
import { spawn } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  ChatGptAuthError,
  DYNAMIC_CLIENT,
  PLAN_SCOPE,
  authPaths,
  createChatGptAuth,
  ensureHostId,
  expiresAt,
  importCredentials,
  readCredentials,
  readHostId,
  saveCredentials,
  signOut,
  withLock,
  type AuthPaths,
} from "../src/chat/chatgpt-auth.ts";
import { CALLBACK_PATH, CALLBACK_PORT, authorizeUrl, completeSignIn, newAttempt } from "../src/chat/chatgpt-signin.ts";
import { ChatGptError, createResponse, listModels } from "../src/chat/chatgpt-responses.ts";

/** How long `login` waits for the browser to come back. */
const LOGIN_WAIT_MS = 10 * 60_000;
const USAGE_URL = "https://chatgpt.com/settings/usage";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { new: { type: "boolean" }, consent: { type: "boolean" }, "client-id": { type: "string" }, port: { type: "string" }, model: { type: "string" } },
});
const [command, ...rest] = positionals;
const misuse = (message: string): never => {
  console.error(message);
  process.exit(2);
};

const paths: AuthPaths = (() => {
  try {
    return authPaths(process.env);
  } catch (error) {
    return misuse(error instanceof Error ? error.message : String(error));
  }
})();

try {
  switch (command) {
    case "host-id": {
      const { id, created } = await ensureHostId(paths.hostIdFile);
      console.log(`${created ? "Made" : "This host already has"} the host id ${id} (${paths.hostIdFile}).`);
      break;
    }
    case "login":
      await login();
      break;
    case "import": {
      const [file] = rest;
      if (!file) misuse("Usage: pnpm chatgpt-auth import <file>");
      const source = resolve(file as string);
      if (source === paths.file) misuse("That is this host's own credential file: import the copy you transferred.");
      const imported = await importCredentials(paths, await readFile(source, "utf8"), source);
      await rm(source);
      console.log(`Imported ${imported.email ?? "the account"}'s sign-in to ${paths.file}, with this host's id ${imported.ext_agent_host_id}, and deleted ${source}.`);
      console.log("Delete the file on the computer that signed in too: two copies of a rotating refresh token break each other.");
      break;
    }
    case "status":
      await status();
      break;
    case "models": {
      const configured = process.env.CHATGPT_MODEL?.trim();
      const models = await listModels({ auth: createChatGptAuth({ paths }) });
      if (models.length === 0) console.log("The account lists no models.");
      for (const { slug, name } of models) console.log(`${slug === configured ? "*" : " "} ${slug}${name === slug ? "" : `  (${name})`}`);
      if (configured && !models.some((model) => model.slug === configured)) console.log(`CHATGPT_MODEL=${configured} is not in the list.`);
      break;
    }
    case "check":
      await check();
      break;
    case "logout": {
      const revoked = await signOut(paths);
      console.log(
        revoked
          ? "Signed out: OpenAI revoked the session, and the tokens are cleared. The account, its client id and the host id stay for the next login."
          : "The tokens are cleared, but OpenAI did not confirm the revocation: disconnect the app in ChatGPT Settings to end the session.",
      );
      break;
    }
    default:
      misuse("Usage: pnpm chatgpt-auth host-id | login | import <file> | status | models | check | logout");
  }
} catch (error) {
  if (!(error instanceof ChatGptAuthError || error instanceof ChatGptError)) throw error;
  console.error(error.message);
  if (error instanceof ChatGptError && error.incident === "plan") console.error(`The plan's limit is reached; see ${USAGE_URL}.`);
  if ((error instanceof ChatGptError && error.incident === "eligibility") || (error instanceof ChatGptAuthError && error.kind === "plan")) {
    console.error("ChatGPT plan usage isn't allowed for this account or its workspace. A workspace admin may have to allow it; or sign in again with --consent.");
  }
  process.exitCode = 1;
}

/** Signs in through the browser, on a loopback listener; a returning account keeps its client id. */
async function login(): Promise<void> {
  const port = values.port === undefined ? CALLBACK_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) misuse("--port is not a port number from 1024 to 65535");
  const { id: hostId } = await ensureHostId(paths.hostIdFile);
  const previous = values.new ? undefined : await readCredentials(paths.file);
  const clientId = values["client-id"] ?? previous?.client_id ?? DYNAMIC_CLIENT;
  const attempt = newAttempt(clientId, port);

  const callback = Promise.withResolvers<URLSearchParams>();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", attempt.redirectUri);
    if (url.pathname !== CALLBACK_PATH) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end("Gogo: the sign-in came back. You can close this tab and return to the terminal.\n");
    callback.resolve(url.searchParams);
  });
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject).listen(port, "127.0.0.1", listening.resolve);
  await listening.promise;
  try {
    // No ID token hint: the address is printed, and a token never is.
    const url = authorizeUrl(attempt, { hostId, ...(previous?.email ? { loginHint: previous.email } : {}), ...(values.consent ? { consent: true } : {}) });
    console.log(`${clientId === DYNAMIC_CLIENT ? "Registering Gogo with" : `Signing in again with the client ${clientId} on`} this host's id ${hostId}. Open this address in the browser if it didn't open:\n\n${url}\n`);
    const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
    spawn(opener, [url], { detached: true, stdio: "ignore" }).on("error", () => undefined).unref();
    const timer = setTimeout(() => callback.reject(new ChatGptAuthError("invalid", `the browser didn't come back within ${LOGIN_WAIT_MS / 60_000} minutes`)), LOGIN_WAIT_MS);
    const query = await callback.promise.finally(() => clearTimeout(timer));
    const { credentials, plan } = await completeSignIn({ query, attempt, hostId, previous, fetch: globalThis.fetch });
    await withLock(paths.lockFile, () => saveCredentials(paths.file, credentials));
    console.log(`Signed in as ${credentials.email ?? credentials.subject}, client ${credentials.client_id}. Saved to ${paths.file}.`);
    if (!plan) throw new ChatGptAuthError("plan", `the sign-in was saved, but it doesn't grant ${PLAN_SCOPE}`);
    console.log("ChatGPT plan usage is allowed. Next: `pnpm chatgpt-auth models`, then `pnpm chatgpt-auth check --model <slug>`.");
  } finally {
    server.close();
  }
}

/** What is saved, by field: never a token. */
async function status(): Promise<void> {
  const hostId = await readHostId(paths.hostIdFile);
  const credentials = await readCredentials(paths.file);
  console.log(`Host id: ${hostId ?? `none yet; run host-id (${paths.hostIdFile})`}`);
  if (!credentials) {
    console.log(`Sign-in: none at ${paths.file}`);
    process.exitCode = 1;
    return;
  }
  const ends = expiresAt(credentials);
  const minutes = Math.round((ends - Date.now()) / 60_000);
  console.log(`Sign-in: ${paths.file}`);
  console.log(`Account: ${credentials.email ?? "(no email)"}, client ${credentials.client_id}`);
  console.log(`Its host id: ${credentials.ext_agent_host_id}${hostId && credentials.ext_agent_host_id !== hostId ? " (not this host's: import it rather than copy it)" : ""}`);
  console.log(`Plan usage: ${credentials.scopes.includes(PLAN_SCOPE) ? "allowed" : "not allowed"}`);
  console.log(`Access token: ${!credentials.access_token ? "none (signed out)" : minutes > 0 ? `valid for ${minutes} more minutes` : "expired; the next request refreshes it"}`);
  console.log(`Refresh token: ${credentials.refresh_token ? "saved" : "none"}; saved at ${credentials.saved_at}`);
  if (!credentials.access_token || !credentials.refresh_token || !credentials.scopes.includes(PLAN_SCOPE)) process.exitCode = 1;
}

/** One small response on the plan, through to `response.completed`. */
async function check(): Promise<void> {
  const model = values.model ?? process.env.CHATGPT_MODEL?.trim();
  if (!model) misuse("Set CHATGPT_MODEL or pass --model <slug>; `pnpm chatgpt-auth models` lists them.");
  const started = Date.now();
  const { output, usage, model: answered } = await createResponse(
    { model, instructions: "Answer with the word asked for, nothing else.", input: [{ role: "user", content: [{ type: "input_text", text: "Say exactly: OK" }] }] },
    { auth: createChatGptAuth({ paths }) },
  );
  const text = output
    .filter((item) => item.type === "message" && Array.isArray(item.content))
    .flatMap((item) => item.content as { type?: unknown; text?: unknown }[])
    .map((part) => (part.type === "output_text" && typeof part.text === "string" ? part.text : ""))
    .join("")
    .trim();
  console.log(`${answered ?? model} answered in ${Date.now() - started} ms: ${JSON.stringify(text.slice(0, 80))}; ${usage?.input_tokens ?? "?"} input and ${usage?.output_tokens ?? "?"} output tokens.`);
}
