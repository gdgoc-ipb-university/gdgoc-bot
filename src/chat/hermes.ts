import { setTimeout as sleep } from "node:timers/promises";
import type { Logger } from "../log.ts";
import type { ChatWatch } from "./alerts.ts";
import type { Bridge, BridgeTurn } from "./bridge.ts";
import { ModelError, type AnswerOptions, type ChatModel, type ModelAnswer } from "./gemini.ts";
import type { ModelRequest } from "./prompt.ts";
import { TURN_BUDGET_MS } from "./turn.ts";

/**
 * The chat's model through a production Hermes Agent on the Google AI Ultra plan (#236, ADR 0032).
 * Only the model call goes to Hermes: each turn opens a capability on the bot's loopback endpoint
 * (#234), runs on `POST /v1/runs` with the turn id as its `session_id`, and Hermes's `gogo-tools`
 * plugin forwards every tool call back to the bot. The run is polled to its end, stopped at the
 * bot's own limits, and its session deleted. When Hermes can't answer and nothing was said yet,
 * the same request goes to ExosAI. Errors and logs name a reason, never Hermes's text, which may
 * quote the member.
 */

/** Why ExosAI answered instead: Hermes busy (its immediate 429), unreachable, signed out, out of quota, too slow, or failed otherwise. */
export type FallbackReason = "busy" | "unreachable" | "rejected" | "signin" | "quota" | "timeout" | "failed";

/** A run that hasn't started a message or reaction by then gives the turn to ExosAI, which has time left to answer. */
export const HERMES_SILENT_MS = 45_000;
/** After a failed sign-in, an API key Hermes rejected, or the plan's quota, turns go straight to ExosAI for this long. */
export const HERMES_REST_MS = 5 * 60_000;
/** A run that keeps going after the turn ended, its calls refused, is stopped after this. */
const ENDED_GRACE_MS = 10_000;
const POLL_MS = 250;
/** One request to the API server; the run itself is bounded by the turn's budget. */
const REQUEST_TIMEOUT_MS = 10_000;
/** Deleting a session can find it still busy right after a stop. */
const DELETE_ATTEMPTS = 5;
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);

export interface HermesOptions {
  /** `HERMES_API_URL`, on loopback, without a trailing slash. */
  url: string;
  /** The API server's key, sent as `Authorization: Bearer`. */
  apiKey: string;
  bridge: Bridge;
  /** ExosAI, which answers when Hermes can't. */
  fallback: ChatModel;
  log: Logger;
  /** Told of a failed sign-in, which posts once to the incident channel, and of each answer from Hermes. */
  watch?: ChatWatch | undefined;
  /** Replaced in tests. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
  pollMs?: number;
  budgetMs?: number;
  silentMs?: number;
}

export interface HermesModel extends ChatModel {
  /** Resolves once every session deletion started so far has finished; for tests. */
  settled(): Promise<void>;
}

/** Hermes couldn't answer and nothing was said: the turn may go to ExosAI. */
class Unanswered extends Error {
  readonly reason: FallbackReason;
  constructor(reason: FallbackReason) {
    super(`hermes did not answer: ${reason}`);
    this.reason = reason;
  }
}

/** What a failed run's error text says, by Google's words for a lost sign-in and a spent quota. Never logged. */
export function failureReason(text: string): FallbackReason {
  if (/invalid_grant|invalid_dpop_proof|reconnect|sign[ -]?in|authenticat|unauthori[sz]ed|\b40[13]\b|permission|not eligible/i.test(text)) return "signin";
  if (/\b429\b|quota|rate[ -]?limit|resource[ _]?exhausted|too many requests/i.test(text)) return "quota";
  return "failed";
}

export function createHermes(options: HermesOptions): HermesModel {
  const { url, apiKey, bridge, fallback, log, watch, fetch = globalThis.fetch, now = Date.now } = options;
  const { pollMs = POLL_MS, budgetMs = TURN_BUDGET_MS, silentMs = HERMES_SILENT_MS } = options;
  const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
  const pending = new Set<Promise<void>>();
  let resting: { until: number; reason: FallbackReason } | undefined;

  const api = (path: string, init: RequestInit = {}, signal?: AbortSignal) =>
    fetch(`${url}${path}`, { ...init, headers, redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

  /** Stops the run if it's still going, then deletes its session; in the background, so the answer doesn't wait. */
  const cleanUp = (runId: string, sessionId: string, stop: boolean) => {
    const done: Promise<void> = (async () => {
      if (stop) await api(`/v1/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" }).catch(() => undefined);
      for (let attempt = 1; attempt <= DELETE_ATTEMPTS; attempt++) {
        const status = await api(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" }).then((response) => response.status, () => 0);
        if (status === 200 || status === 404) return;
        if (attempt === DELETE_ATTEMPTS) log.warn("could not delete a hermes session", { status });
        else await sleep(attempt * 500);
      }
    })().finally(() => pending.delete(done));
    pending.add(done);
  };

  async function run(request: ModelRequest, answering: AnswerOptions | undefined, turn: BridgeTurn, budget: AbortSignal): Promise<ModelAnswer> {
    const stopped = answering?.signal;
    const startedAt = now();
    let runId: string | undefined;
    let terminal = false;
    try {
      let created: Response;
      try {
        created = await api("/v1/runs", { method: "POST", body: JSON.stringify(runBody(request, turn.id)) }, stopped);
      } catch {
        if (stopped?.aborted) throw new ModelError("timeout", "was stopped", { provider: "hermes" });
        throw new Unanswered("unreachable");
      }
      // Hermes is running as many turns as it allows: busy, not down.
      if (created.status === 429) throw new Unanswered("busy");
      if (created.status === 401 || created.status === 403) throw new Unanswered("rejected");
      const json: unknown = await created.json().catch(() => undefined);
      if (created.status !== 202 || !isRecord(json) || typeof json.run_id !== "string") throw new Unanswered("failed");
      runId = json.run_id;

      let status: Record<string, unknown> = {};
      let endedAt: number | undefined;
      for (;;) {
        await sleep(pollMs);
        if (stopped?.aborted) throw new ModelError("timeout", "was stopped", { provider: "hermes" });
        const tools = turn.tools;
        if (budget.aborted || (tools.acted === 0 && now() - startedAt >= silentMs)) {
          if (tools.delivered > 0) throw new ModelError("timeout", "ran out of time for its turn", { provider: "hermes" });
          throw new Unanswered("timeout");
        }
        // An image still being made keeps the run going until it's back (#251), within the turn's time.
        if (turn.ended() && !turn.making()) endedAt ??= now();
        if (endedAt !== undefined && now() - endedAt >= ENDED_GRACE_MS) break;
        const polled: unknown = await api(`/v1/runs/${encodeURIComponent(runId)}`)
          .then((response): Promise<unknown> | undefined => (response.ok ? response.json() : undefined))
          .catch(() => undefined);
        // A missed poll is tried again until the turn's time runs out.
        if (!isRecord(polled)) continue;
        status = polled;
        if (typeof status.status === "string" && TERMINAL.has(status.status)) {
          terminal = true;
          break;
        }
      }

      const tools = turn.tools;
      if (terminal && status.status !== "completed") {
        const text = [status.error, status.output].filter((part) => typeof part === "string").join("\n");
        if (tools.delivered > 0 || tools.edits > 0) throw new ModelError("unavailable", `run ${String(status.status)} after acting`, { provider: "hermes" });
        throw new Unanswered(status.status === "failed" ? failureReason(text) : "failed");
      }
      const usage = isRecord(status.usage) ? status.usage : {};
      const runtime = isRecord(status.runtime) ? status.runtime : {};
      const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
      return {
        // Hermes's last words after finish_turn close the run; they're not for anyone (#155).
        text: tools.finished || typeof status.output !== "string" ? "" : status.output.trim(),
        finishReason: "STOP",
        promptTokens: count(usage.input_tokens),
        answerTokens: count(usage.output_tokens),
        thoughtTokens: undefined,
        cacheReadTokens: count(usage.cache_read_tokens),
        // The model that served the run; Hermes leaves it empty for some providers.
        model: typeof runtime.model === "string" && runtime.model ? runtime.model : "hermes",
        ...(tools.finished ? { finished: true } : {}),
        ...(tools.note !== undefined ? { note: tools.note } : {}),
      };
    } finally {
      // Without a run, Hermes has no session for the turn.
      if (runId !== undefined) cleanUp(runId, turn.id, !terminal);
    }
  }

  return {
    searchesWeb: () => false,

    async answer(request, answering) {
      let reason: FallbackReason;
      if (resting && now() < resting.until) reason = resting.reason;
      else {
        resting = undefined;
        const budget = AbortSignal.timeout(budgetMs);
        const turn = bridge.open({ request, options: answering, asker: answering?.scope?.asker, channel: answering?.scope?.channel, signal: budget });
        try {
          const answer = await run(request, answering, turn, budget);
          watch?.answered();
          return answer;
        } catch (error) {
          if (!(error instanceof Unanswered)) throw error;
          reason = error.reason;
          // Busy, a timeout or a lost connection pass by themselves; a lost sign-in needs someone on the host.
          if (reason === "signin") watch?.failed({ kind: "key", status: undefined, type: "signin" });
          if (reason === "signin" || reason === "quota" || reason === "rejected") resting = { until: now() + HERMES_REST_MS, reason };
          log.warn("hermes did not answer, so exosai answers", { reason, resting: resting !== undefined || undefined });
        } finally {
          turn.close();
        }
      }
      const answer = await fallback.answer(request, answering);
      return { ...answer, fallback: reason };
    },

    async settled() {
      await Promise.all([...pending]);
    },
  };
}

/** The run: the instructions, the earlier turns as history, and the current message with its images. */
function runBody(request: ModelRequest, sessionId: string): Record<string, unknown> {
  const history = request.turns.slice(0, -1).map((turn) => ({ role: turn.role === "model" ? "assistant" : "user", content: turn.text }));
  const last = request.turns.at(-1) ?? { role: "user" as const, text: "" };
  const images = last.images ?? [];
  const input = images.length
    ? [{ role: "user", content: [...images.map(({ mediaType, data }) => ({ type: "image_url", image_url: { url: `data:${mediaType};base64,${data}` } })), { type: "text", text: last.text }] }]
    : last.text;
  return { session_id: sessionId, instructions: request.system, conversation_history: history, input };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
