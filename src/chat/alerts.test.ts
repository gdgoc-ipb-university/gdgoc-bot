import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { createIncidentPoster } from "../incident.ts";
import { createLogger } from "../log.ts";
import { ALERT_COOLDOWN_MS, ALERT_STREAK_GAP_MS, createChatAlerts, type Incident } from "./alerts.ts";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { createAnthropic, type AnthropicClient } from "./anthropic.ts";
import { ModelError } from "./gemini.ts";

const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/secret-webhook-token";
const KEY = "sk-ant-test-key";
const START = Date.UTC(2026, 10, 22, 16, 10, 5);

const KEY_REJECTED: Incident = { kind: "key", status: 401, type: "authentication_error" };
const BILLING: Incident = { kind: "billing", status: 402, type: "billing_error" };
const OVERLOADED: Incident = { kind: "busy", status: 529, type: "overloaded_error" };
const TIMEOUT: Incident = { kind: "connection", status: undefined, type: "timeout" };

/** The alerts with `fetch` stubbed and a clock the test moves; `posts` are the messages that went out. */
function setup(webhook: string | null = WEBHOOK) {
  let clock = START;
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    void url;
    void init;
    return new Response(null, { status: 204 });
  });
  const lines: string[] = [];
  const log = createLogger({ level: "debug", write: (line) => void lines.push(line) });
  const alerts = createChatAlerts({ provider: "anthropic", post: createIncidentPoster(webhook ?? undefined, log, fetcher), log, now: () => clock });
  const posts = () => fetcher.mock.calls.map(([, init]) => (JSON.parse(init?.body as string) as { content: string }).content);
  return { alerts, fetcher, posts, lines, advance: (ms: number) => void (clock += ms) };
}

describe("createChatAlerts", () => {
  it("posts a rejected key at once, in the site's format, with no mentions", async () => {
    const { alerts, fetcher, posts } = setup();
    alerts.failed(KEY_REJECTED);
    await alerts.settled();
    expect(posts()).toHaveLength(1);
    const [first, what, status, time, check] = posts()[0]!.split("\n");
    expect(first).toBe("**Gogo alert** · chat (Anthropic)");
    expect(what).toBe("Anthropic rejected the API key.");
    expect(status).toBe("Status: 401 authentication_error");
    expect(time).toBe("Time: 22 Nov 2026, 23:10:05 WIB");
    expect(check).toMatch(/^Check: `ANTHROPIC_API_KEY` in `~\/credentials\/gdgoc-bot\/env`/);
    expect(JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string)).toMatchObject({ allowed_mentions: { parse: [] } });
  });

  it("posts billing at once", async () => {
    const { alerts, posts } = setup();
    alerts.failed(BILLING);
    await alerts.settled();
    expect(posts()).toHaveLength(1);
    expect(posts()[0]).toContain("credits ran out or a spend limit was reached");
    expect(posts()[0]).toContain("Status: 402 billing_error");
  });

  it("posts overload and timeouts only once three calls in a row have failed", async () => {
    const { alerts, posts } = setup();
    alerts.failed(OVERLOADED);
    alerts.failed(OVERLOADED);
    alerts.failed(TIMEOUT);
    alerts.failed(TIMEOUT);
    await alerts.settled();
    expect(posts()).toEqual([]);

    alerts.failed(OVERLOADED);
    alerts.failed(TIMEOUT);
    await alerts.settled();
    expect(posts()).toHaveLength(2);
    expect(posts()[0]).toContain("Status: 529 overloaded_error");
    expect(posts()[1]).toContain("Status: no response timeout");
  });

  it("starts the count again after an answer, or after a long quiet", async () => {
    const { alerts, posts, advance } = setup();
    alerts.failed(OVERLOADED);
    alerts.failed(OVERLOADED);
    alerts.answered();
    alerts.failed(OVERLOADED);
    alerts.failed(OVERLOADED);
    advance(ALERT_STREAK_GAP_MS + 1);
    alerts.failed(OVERLOADED);
    await alerts.settled();
    expect(posts()).toEqual([]);
  });

  it("posts each kind at most once per cooldown", async () => {
    const { alerts, posts, advance } = setup();
    alerts.failed(KEY_REJECTED);
    alerts.failed(BILLING);
    for (let i = 0; i < 10; i += 1) {
      advance(60_000);
      alerts.failed(KEY_REJECTED);
      alerts.failed(BILLING);
      alerts.failed(OVERLOADED);
    }
    await alerts.settled();
    expect(posts().map((post) => post.split("\n")[1])).toEqual([
      "Anthropic rejected the API key.",
      expect.stringContaining("won't bill"),
      expect.stringContaining("keeps rate limiting"),
    ]);

    advance(ALERT_COOLDOWN_MS);
    alerts.failed(KEY_REJECTED);
    await alerts.settled();
    expect(posts()).toHaveLength(4);
  });

  it("says once that the chat recovered, and only after an alert", async () => {
    const { alerts, posts, advance } = setup();
    alerts.answered();
    alerts.failed(KEY_REJECTED);
    advance(90_000);
    alerts.answered();
    alerts.answered();
    await alerts.settled();
    expect(posts()).toHaveLength(2);
    expect(posts()[1]).toBe("**Gogo alert** · chat (Anthropic) · recovered: Anthropic answered again at 22 Nov 2026, 23:11:35 WIB, after the rejected key.");
  });

  it("does nothing but log when INCIDENT_WEBHOOK_URL is unset", async () => {
    const { alerts, fetcher, lines } = setup(null);
    expect(() => {
      alerts.failed(KEY_REJECTED);
      alerts.answered();
    }).not.toThrow();
    await alerts.settled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(lines.join("")).toContain("INCIDENT_WEBHOOK_URL isn't set");
  });
});

describe("the alerts on the ChatGPT plan (#211)", () => {
  function chatgpt() {
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      void url;
      void init;
      return new Response(null, { status: 204 });
    });
    const log = createLogger({ level: "error", write: () => undefined });
    const alerts = createChatAlerts({ provider: "chatgpt", post: createIncidentPoster(WEBHOOK, log, fetcher), log, now: () => START });
    const posts = () => fetcher.mock.calls.map(([, init]) => (JSON.parse(init?.body as string) as { content: string }).content);
    return { alerts, posts };
  }

  it("posts the plan limit and plan use not enabled at once, each in its own words, and the recovery as OpenAI's", async () => {
    const { alerts, posts } = chatgpt();
    alerts.failed({ kind: "plan", status: 429, type: "subscription_sharing_usage_limit_exceeded" });
    alerts.failed({ kind: "eligibility", status: 403, type: "subscription_sharing_user_not_eligible" });
    alerts.answered();
    await alerts.settled();
    const [plan, eligibility, recovered] = posts();
    expect(plan?.split("\n").slice(0, 3)).toEqual(["**Gogo alert** · chat (ChatGPT)", "The ChatGPT plan's usage limit was reached (plan limit).", "Status: 429 subscription_sharing_usage_limit_exceeded"]);
    expect(plan).toContain("https://chatgpt.com/settings/usage");
    expect(eligibility).toContain("ChatGPT plan use isn't enabled for the signed-in account or its workspace.");
    expect(recovered).toBe("**Gogo alert** · chat (ChatGPT) · recovered: OpenAI answered again at 22 Nov 2026, 23:10:05 WIB, after the plan limit and plan use not being enabled.");
  });

  it("posts nothing for a kind ChatGPT doesn't have", async () => {
    const { alerts, posts } = chatgpt();
    alerts.failed({ kind: "billing", status: 402, type: undefined });
    await alerts.settled();
    expect(posts()).toEqual([]);
  });
});

describe("the alerts on Hermes (#236)", () => {
  function hermes() {
    let clock = START;
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      void url;
      void init;
      return new Response(null, { status: 204 });
    });
    const log = createLogger({ level: "error", write: () => undefined });
    const alerts = createChatAlerts({ provider: "hermes", post: createIncidentPoster(WEBHOOK, log, fetcher), log, now: () => clock });
    const posts = () => fetcher.mock.calls.map(([, init]) => (JSON.parse(init?.body as string) as { content: string }).content);
    const wait = (ms: number) => void (clock += ms);
    return { alerts, posts, wait };
  }

  it("posts refused credentials once per outage, past the cooldown, then again after Hermes answered", async () => {
    const { alerts, posts, wait } = hermes();
    const signin: Incident = { kind: "key", status: undefined, type: "signin" };
    alerts.failed(signin);
    wait(3 * ALERT_COOLDOWN_MS);
    alerts.failed(signin);
    await alerts.settled();
    expect(posts()).toHaveLength(1);
    expect(posts()[0]?.split("\n").slice(0, 3)).toEqual([
      "**Gogo alert** · chat (Hermes)",
      "The provider behind Hermes's model doesn't accept Hermes's credentials: the API key is missing, rejected or disabled, or a plan's sign-in expired or was revoked.",
      "Status: no response signin",
    ]);
    // The key first; the Codex sign-in only for a plan (#291).
    expect(posts()[0]).toMatch(/Check: the API key in `\/srv\/gogo-hermes\/\.env`.+Anthropic Console.+Only if Hermes is back on a plan such as Codex, sign in again/);
    expect(posts()[0]).toContain("Until then ExosAI answers members");
    alerts.answered();
    alerts.failed(signin);
    await alerts.settled();
    expect(posts()).toHaveLength(3);
    expect(posts()[1]).toBe("**Gogo alert** · chat (Hermes) · recovered: Hermes answered again at 23 Nov 2026, 00:40:05 WIB, after the key or sign-in problem.");
    expect(posts()[2]).toContain("doesn't accept Hermes's credentials");
  });

  it("posts a lost plan once per outage, pointing away from signing in again, then that Hermes recovered", async () => {
    const { alerts, posts, wait } = hermes();
    const plan: Incident = { kind: "plan", status: undefined, type: "plan" };
    alerts.failed(plan);
    wait(3 * ALERT_COOLDOWN_MS);
    alerts.failed(plan);
    await alerts.settled();
    expect(posts()).toHaveLength(1);
    expect(posts()[0]?.split("\n").slice(0, 3)).toEqual([
      "**Gogo alert** · chat (Hermes)",
      "The plan behind Hermes's model ended or no longer allows it: the seat or its plan ended, the workspace refused access, or the account or workspace was deactivated (plan ended).",
      "Status: no response plan",
    ]);
    expect(posts()[0]).toContain("Check: the seat's plan and workspace. Signing in again won't help: move Hermes to another model or provider, or roll the chat back, as in docs/DEPLOY.md (\"Chat through Hermes\").");
    alerts.answered();
    await alerts.settled();
    expect(posts()[1]).toBe("**Gogo alert** · chat (Hermes) · recovered: Hermes answered again at 23 Nov 2026, 00:40:05 WIB, after the plan ending.");
  });

  it("points at Billing and the spend limits when the provider won't bill, without naming it as Hermes's provider (#291)", async () => {
    const { alerts, posts } = hermes();
    alerts.failed({ kind: "billing", status: undefined, type: "billing" });
    await alerts.settled();
    const [what, , , check] = posts()[0]?.split("\n").slice(1) ?? [];
    expect(what).toBe("The provider behind Hermes's model won't bill the chat's requests: the credits ran out or a spend limit was reached.");
    expect(check).toMatch(/Billing and the spend limits in the Anthropic Console, or .+whichever provider Hermes uses.+ExosAI answers members/);
  });
});

describe("the alerts on the Anthropic model", () => {
  const request = { system: "Kamu Gogo.", turns: [{ role: "user" as const, text: "<pesan>\nKapan final Tech League?\n</pesan>" }] };
  const answer = { id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "Hai!", citations: null }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 2 } } as unknown as BetaMessage;

  function model(results: (BetaMessage | Error)[], fetcher: typeof fetch) {
    const log = createLogger({ level: "error", write: () => undefined });
    const alerts = createChatAlerts({ provider: "anthropic", post: createIncidentPoster(WEBHOOK, log, fetcher), log });
    const client: AnthropicClient = {
      beta: {
        messages: {
          create: async () => {
            const next = results.shift();
            if (next instanceof Error) throw next;
            return next!;
          },
        },
      },
    };
    return { chat: createAnthropic({ apiKey: KEY, model: "claude-haiku-5-5", client, watch: alerts }), alerts };
  }

  it("posts a refused key and the recovery, and the member's error and answer are as before", async () => {
    const bodies: string[] = [];
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(init?.body as string);
      return new Response(null, { status: 204 });
    });
    const refused = Anthropic.APIError.generate(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, undefined, new Headers());
    const { chat, alerts } = model([refused, answer], fetcher);

    await expect(chat.answer(request)).rejects.toMatchObject({ kind: "unauthorized" });
    expect((await chat.answer(request)).text).toBe("Hai!");
    await alerts.settled();
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      for (const secret of [KEY, "Tech League", "x-api-key"]) expect(body).not.toContain(secret);
    }
  });

  it("answers without waiting for a webhook that hangs or fails", async () => {
    const hanging = vi.fn(() => new Promise<Response>(() => undefined));
    const refused = Anthropic.APIError.generate(402, { type: "error", error: { type: "billing_error", message: "billing" } }, undefined, new Headers());
    const { chat } = model([refused], hanging);
    await expect(chat.answer(request)).rejects.toBeInstanceOf(ModelError);
    expect(hanging).toHaveBeenCalledOnce();

    const broken = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const second = model([refused, answer], broken);
    await expect(second.chat.answer(request)).rejects.toMatchObject({ kind: "quota", daily: true });
    expect((await second.chat.answer(request)).text).toBe("Hai!");
    await second.alerts.settled();
  });
});
