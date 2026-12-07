import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaImageBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaStopReason,
  BetaTextBlock,
  BetaTextBlockParam,
  BetaTool,
  BetaToolResultBlockParam,
  BetaToolUnion,
  BetaToolUseBlock,
  BetaUsage,
  BetaWebFetchTool20260318,
  BetaWebSearchTool20260209,
  MessageCreateParamsNonStreaming as BetaMessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ThinkingLevel } from "../config.ts";
import { memoryEditOf } from "./facts.ts";
import { MAX_OUTPUT_TOKENS, ModelError, type AnswerOptions, type ChatModel, type ModelAnswer, type WebUse } from "./gemini.ts";
import { FINISH_TOOL, MEMORY_TOOL as MEMORY, NOTE_TOOL as NOTE, REACT_TOOL, READ_TOOL, SEARCH_TOOL, SEND_TOOL, SITE_TOOL, THREAD_TOOL, TOOL_SPECS, malformed, reactInput, readInput, searchInput, sendInput, siteInput, threadInput, type ToolResult, type ToolSpec } from "./tools.ts";

/**
 * The chat's model on Anthropic's Messages API, Claude Sonnet by default (#86, #154), through
 * the official SDK's beta Messages endpoint, for the refusal fallback. Only this file knows
 * Anthropic's API. Errors name what went wrong, never the key, the request or Anthropic's
 * message, which may quote the member's text.
 */
/** Per attempt: a model that decides how much to think can take tens of seconds on a hard question (#154). */
export const ANTHROPIC_TIMEOUT_MS = 60_000;
/** The SDK tries once more after a 429, a 5xx, an overload or a lost connection. */
export const ANTHROPIC_MAX_RETRIES = 1;
/** A triage answer is one tag and maybe an emoji (#92). */
export const BRIEF_MAX_TOKENS = 16;
/** A digest writes a few facts with the memory tool, and no answer (#118). */
export const DIGEST_MAX_TOKENS = 1_024;
/**
 * Added to `max_tokens` when the model thinks, since thinking counts against it even when its
 * text isn't returned (#154): adaptive thinking at the model's own effort, or a model that
 * thinks on every request. Only the tokens used are billed.
 */
export const THINKING_MAX_TOKENS = 12_000;
/** The beta for `fallbacks` (#154): a request the model declines is retried on another model by Anthropic. */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** The models that take server-side fallback; on Haiku 5.5 a refusal is final. */
const FALLBACK_MODELS: ReadonlySet<string> = new Set(["claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-5", "claude-fable-5-1", "claude-fable-5-2"]);

/** Anthropic's tool, strict, so the model's input always matches its schema (#155). */
const toolOf = ({ name, description, input_schema }: ToolSpec): BetaTool => ({ name, description, input_schema: { ...input_schema }, strict: true });
/**
 * Every tool on every answer and digest, the same list, so the cached prefix is the same (#155):
 * a call a turn may not make is refused with an error result instead.
 */
export const TOOLS: readonly BetaTool[] = TOOL_SPECS.map(toolOf);
export const NOTE_TOOL = toolOf(NOTE);
export const MEMORY_TOOL = toolOf(MEMORY);
/** Changes to the community memory one answer may make (#118 review); calls past it are refused. */
export const MEMORY_EDITS_PER_ANSWER = 2;
/** And a digest, which reads a whole channel. */
export const MEMORY_EDITS_PER_DIGEST = 3;
/** A turn's bounds (#155): requests to the model, tool calls, and its time; each tool's waits end sooner. */
export const MAX_ROUNDS = 6;
export const MAX_CALLS = 8;
export const TURN_BUDGET_MS = 90_000;
/** Searches and page reads one request may make (#157); a turn makes at most `MAX_ROUNDS` requests. */
export const WEB_SEARCHES = 3;
export const WEB_READS = 3;
/** The most of a page the model reads, in tokens (#157). */
export const WEB_PAGE_TOKENS = 8_000;
/**
 * A turn with the web tools gets twice the time, and each of its requests this long (#157):
 * a search that filters its results runs code on Anthropic's side, and a few searches and
 * reads in one request can take most of a minute.
 */
export const WEB_TURN_FACTOR = 2;
export const WEB_TIMEOUT_MS = 120_000;
/** Where the chapter is, so a search finds what is near it: never where the asker is. */
const CHAPTER_LOCATION = { type: "approximate", city: "Bogor", region: "West Java", country: "ID", timezone: "Asia/Jakarta" } as const;
/**
 * Anthropic's web search and page reading with dynamic filtering (#157), after the chat's own
 * tools, for a member's answer only. They run on Anthropic's side: their calls and results come
 * back in the response, and go back with it unchanged. Page reading is on `_20260318` (#189):
 * with `_20260209`, Sonnet 5.5 often called it directly with its input wrapped in `params`, which
 * Anthropic rejects as `invalid_tool_input`; its `response_inclusion` stays `full`, so the result
 * blocks the turn cites from come back. Search stays on `_20260209`: on `_20260318` the model
 * wrote citation markup into its messages in the live eval.
 */
export const WEB_SEARCH_TOOL: BetaWebSearchTool20260209 = { type: "web_search_20260209", name: "web_search", max_uses: WEB_SEARCHES, user_location: CHAPTER_LOCATION };
export const WEB_FETCH_TOOL: BetaWebFetchTool20260318 = { type: "web_fetch_20260318", name: "web_fetch", max_uses: WEB_READS, max_content_tokens: WEB_PAGE_TOKENS };
export const WEB_TOOLS: readonly BetaToolUnion[] = [WEB_SEARCH_TOOL, WEB_FETCH_TOOL];
/** A message's or reaction's waits, the writer's typing and another turn holding the channel among them. */
export const TOOL_TIMEOUT_MS = 60_000;
/** Reads of the channel one turn may make (#156); a call past them is refused. */
export const READS_PER_TURN = 2;
/** How long one read, or starting a thread, waits for Discord. */
export const READ_TIMEOUT_MS = 15_000;
/** Reads of the site one turn may make (#158): Tech League's guide and three categories' guidebooks at most (#207). */
export const SITE_READS_PER_TURN = 4;
/** Searches of the community memory one turn may make (#159). */
export const SEARCHES_PER_TURN = 3;
/** What the model reads back from a tool it may not use on this message. */
const CLOSED_TOOL = "Alat ini tidak tersedia di pesan ini.";
/** What the model reads back after writing the note. */
const NOTE_SAVED = "Catatan disimpan. Sekarang jawab pesannya sepenuhnya, termasuk pertanyaannya kalau ada; jangan hanya bilang sudah dicatat.";
/** After the note or a memory change, where the model sends its own messages: its words only reach anyone through send_message (#155). */
const THEN_SEND = " Kirim jawabanmu lewat send_message.";
/** After `finish_turn` where nothing can be sent, as in a digest. */
const FINISHED = "Giliran selesai.";
/** A call past the turn's calls or time: not run, and the turn ends. */
const SPENT = "Tidak dijalankan: giliran ini sudah sampai batasnya. Giliran selesai.";
/**
 * `finish_turn` beside a message refused for something the model can fix, such as a link it may not
 * give (#157): the turn goes on, so the message can be sent again.
 */
const NOT_FINISHED = "Belum selesai: ada pesan di respons ini yang tidak terkirim. Perbaiki seperti kata hasilnya dan kirim lagi, lalu panggil finish_turn.";
/** A call after one that stopped the turn in the same response, superseded or out of time: not run. */
const ENDED = "Tidak dijalankan: giliran sudah selesai.";
/** A tool that threw: a bug, which the model only hears of. */
const BROKEN = "Alat ini gagal dijalankan.";

/** Only the part of the SDK the chat uses, so tests can stand in for it. */
export interface AnthropicClient {
  beta: { messages: { create(body: BetaMessageCreateParamsNonStreaming, options?: { signal?: AbortSignal; timeout?: number }): Promise<BetaMessage> } };
}

export interface AnthropicOptions {
  apiKey: string;
  model: string;
  /**
   * Sent as `output_config.effort` with adaptive thinking; `auto` leaves the effort to the model,
   * and `minimal` thinks as little as the model allows. Unset, the model's own default.
   */
  thinkingLevel?: ThinkingLevel;
  /** Told of failures a person must fix and of every answer, for the incident alerts. */
  watch?: AnthropicWatch;
  /** Replaced in tests. */
  client?: AnthropicClient;
  /** A turn's time, `TURN_BUDGET_MS`, twice that with the web tools; shorter in tests. */
  turnMs?: number;
}

/** A failure someone has to look at: the key, the billing, a rate limit or overload that lasts, or the connection. */
export type IncidentKind = "key" | "billing" | "busy" | "connection";

export interface Incident {
  kind: IncidentKind;
  /** Anthropic's HTTP status, if it answered. */
  status: number | undefined;
  /** Anthropic's error type, such as `authentication_error`; for a connection, `timeout` or `connection`. */
  type: string | undefined;
}

/** Called without waiting; whatever it does, the member's reply goes out as before. */
export interface AnthropicWatch {
  failed(incident: Incident): void;
  /** Anthropic answered, a refusal included. */
  answered(): void;
}

/** Anthropic's stop reasons, as the chat reads Gemini's finish reasons. */
const FINISH: Record<BetaStopReason, string> = {
  end_turn: "STOP",
  stop_sequence: "STOP",
  max_tokens: "MAX_TOKENS",
  model_context_window_exceeded: "MAX_TOKENS",
  refusal: "SAFETY",
  tool_use: "TOOL_CALLS",
  pause_turn: "PAUSED",
  compaction: "PAUSED",
};

/** How a model answers with as little thinking as it allows (#154). */
export type Quiet = "between_tools" | "always" | "disabled";

/**
 * Claude Sonnet 5.5 turns thinking off with `between_tools` and refuses `disabled`; Opus 5.5,
 * Fable and Mythos think on every request and refuse both; the rest, Haiku 5.5 among them,
 * take `disabled` at effort `high` or below.
 */
export function quietOf(model: string): Quiet {
  if (model === "claude-sonnet-5-5") return "between_tools";
  if (/^claude-(?:opus-5-5|fable-|mythos-)/.test(model)) return "always";
  return "disabled";
}

type Thinking = Partial<Pick<BetaMessageCreateParamsNonStreaming, "thinking" | "output_config">>;

/**
 * The chat's thinking levels as Anthropic's: `auto` is adaptive thinking at the model's own
 * effort; `minimal` thinks as little as the model allows, at effort `low`; the rest are effort
 * levels with adaptive thinking.
 */
function thinkingOf(model: string, level: ThinkingLevel | undefined): Thinking {
  if (level === undefined) return {};
  if (level === "auto") return { thinking: { type: "adaptive" } };
  if (level !== "minimal") return { thinking: { type: "adaptive" }, output_config: { effort: level } };
  const low = { output_config: { effort: "low" as const } };
  const quiet = quietOf(model);
  if (quiet === "always") return low;
  return { thinking: { type: quiet }, ...low };
}

/** Whether the request lets the model think, which needs room in `max_tokens`. */
function thinks({ thinking }: Thinking): boolean {
  return thinking?.type !== "disabled" && thinking?.type !== "between_tools";
}

/**
 * `fallbacks: "default"` where the model takes it (#154): a request it declines is retried
 * server-side on the model Anthropic recommends for the refusal's category, `between_tools`
 * becoming `disabled` on a model without it. A refusal by every model still comes back as one.
 */
function fallbackOf(model: string): Partial<Pick<BetaMessageCreateParamsNonStreaming, "betas" | "fallbacks">> {
  return FALLBACK_MODELS.has(model) ? { betas: [FALLBACK_BETA], fallbacks: "default" } : {};
}

export function createAnthropic({ apiKey, model, thinkingLevel, watch, client, turnMs = TURN_BUDGET_MS }: AnthropicOptions): ChatModel {
  const sdk: AnthropicClient = client ?? new Anthropic({ apiKey, timeout: ANTHROPIC_TIMEOUT_MS, maxRetries: ANTHROPIC_MAX_RETRIES });
  // A watcher that throws is a bug in the alerts, never a reason to fail the reply.
  const tell = (call: (watch: AnthropicWatch) => void) => {
    if (!watch) return;
    try {
      call(watch);
    } catch {
      // The alerts log their own failures.
    }
  };

  return {
    async answer({ system, turns, brief, stable, remembered, noteTool, memoryTool, digest, webTools }, options) {
      // Images go before the text of their turn (#110).
      const messages: BetaMessageParam[] = turns.map((turn) => ({
        role: turn.role === "model" ? "assistant" : "user",
        content: turn.images?.length
          ? [...turn.images.map((image): BetaImageBlockParam => ({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } })), { type: "text", text: turn.text }]
          : turn.text,
      }));
      // A triage decides in a few tokens, as quietly as the model allows, and never writes a note.
      const thinking = thinkingOf(model, brief || digest ? "minimal" : thinkingLevel);
      // A member's answer may search and read the web (#157); a triage or a digest never.
      const web = webTools === true && !brief && !digest;
      const body: BetaMessageCreateParamsNonStreaming = {
        model,
        max_tokens: (brief ? BRIEF_MAX_TOKENS : digest ? DIGEST_MAX_TOKENS : MAX_OUTPUT_TOKENS) + (thinks(thinking) ? THINKING_MAX_TOKENS : 0),
        system: cached(system, [stable, remembered]),
        messages,
        ...thinking,
        // An answer's later rounds read the conversation so far from the cache (#155).
        ...(brief ? {} : { tools: [...TOOLS, ...(web ? WEB_TOOLS : [])], ...(digest ? {} : { cache_control: { type: "ephemeral" as const } }) }),
        ...fallbackOf(model),
      };
      // The turn's time, and the chat's own cancellation, which ends it sooner.
      const limit = web ? WEB_TURN_FACTOR * turnMs : turnMs;
      const budget = AbortSignal.timeout(limit);
      const turn = brief ? options?.signal : options?.signal ? AbortSignal.any([options.signal, budget]) : budget;
      const tools: TurnTools = { noteTool, memoryTool, digest, edits: 0, reads: 0, siteReads: 0, searches: 0, note: undefined, finished: false, late: false, acted: 0, delivered: 0, sent: 0 };
      const responses: BetaMessage[] = [];
      const used: WebUse = { searches: [], reads: [], found: [], errors: [] };
      let calls = 0;
      try {
        for (const transcript = [...messages]; ; ) {
          const request = { ...(turn ? { signal: turn } : {}), ...(web ? { timeout: WEB_TIMEOUT_MS } : {}) };
          const message = await sdk.beta.messages.create({ ...body, messages: [...transcript] }, Object.keys(request).length > 0 ? request : undefined);
          responses.push(message);
          if (brief) break;
          // What the web brought back may be cited at once, by a message in this same round (#157).
          const found = webOf(message, used);
          if (found.length > 0) options?.cite?.(found);
          // A long search paused on Anthropic's side: the turn goes back as it came, with nothing after it, and resumes there.
          if (message.stop_reason === "pause_turn") {
            transcript.push({ role: "assistant", content: message.content });
            if (responses.length >= MAX_ROUNDS) break;
            continue;
          }
          // A first answer that ended with neither words nor a tool call is asked once more, counted as a request.
          if (!digest && responses.length === 1 && message.stop_reason === "end_turn" && !textOf(message)) continue;
          // Tools run only on a turn that stopped to call them: never on one cut short or refused.
          const uses = message.stop_reason === "tool_use" ? message.content.filter((block): block is BetaToolUseBlock => block.type === "tool_use") : [];
          if (uses.length === 0) break;
          // Every call gets a result, in order, all of a round's in one message; past the turn's calls or time, a refusal that ends it.
          // `finish_turn` ends the turn after its round, its other calls still run; a superseded turn, a wait that ran out or the
          // limits stop it at once, the rest answered unrun.
          const results: BetaToolResultBlockParam[] = [];
          let ended = false;
          let stopped = false;
          let finishedAt: number | undefined;
          let refused = false;
          for (const use of uses) {
            let result: ToolResult = stopped ? { content: ENDED, error: true } : { content: SPENT, error: true, end: true };
            if (!stopped && !turn?.aborted && calls < MAX_CALLS) {
              calls++;
              result = await run(use, tools, options, turn);
            }
            results.push({ type: "tool_result", tool_use_id: use.id, content: result.content, ...(result.error ? { is_error: true } : {}) });
            if (named(use.name) === FINISH_TOOL.name && result.end && !result.error) finishedAt = results.length - 1;
            // Refused for what the model can fix: anything but a superseded turn or one out of time, which end it.
            if (named(use.name) === SEND_TOOL.name && result.error && !result.end) refused = true;
            if (result.end) {
              ended = true;
              stopped ||= named(use.name) !== FINISH_TOOL.name || result.error === true;
            }
          }
          // A finish beside a refused message waits for it to be sent again (#157), within the turn's rounds and calls.
          const finished = finishedAt !== undefined ? results[finishedAt] : undefined;
          if (finished && refused && !stopped) {
            results[finishedAt as number] = { ...finished, content: NOT_FINISHED, is_error: true };
            ended = false;
            tools.finished = false;
          }
          // The turn goes back as it came, thinking and any `fallback` block in place, and its results after it.
          transcript.push({ role: "assistant", content: message.content }, { role: "user", content: results });
          // A digest has no one to answer: the facts are kept, and that's all.
          if (ended || digest || responses.length >= MAX_ROUNDS) break;
        }
      } catch (error) {
        // Anything but the SDK's own error is a bug here, and stays one.
        if (!(error instanceof Anthropic.AnthropicError)) throw error;
        // The turn ran out of time: no incident, as nothing is wrong with the key or Anthropic yet.
        if (budget.aborted && !options?.signal?.aborted && !brief) throw new ModelError("timeout", `did not finish its turn within ${limit} ms`, { provider: "anthropic" });
        // Cancelled by the chat: nothing went wrong.
        const incident = error instanceof Anthropic.APIUserAbortError ? undefined : incidentOf(error);
        if (incident) tell((watch) => watch.failed(incident));
        throw failure(error);
      }
      tell((watch) => watch.answered());
      // An action ran out of time before anything went out: the chat says it's busy rather than ask again. After
      // something went out, the turn just ends, and the chat keeps it.
      if (tools.late && tools.delivered === 0) throw new ModelError("timeout", "ran out of time waiting to send", { provider: "anthropic" });
      const last = responses.at(-1) as BetaMessage;
      // With no message sent, the last words it wrote are the answer, from whichever round (#155): a model that writes its
      // answer beside the note, a reaction or finish_turn still answers. After a message, they're for no one.
      const spoken = (calls > 0 || digest) && tools.sent === 0 ? [...responses].reverse().find((each) => textOf(each) && each.stop_reason !== "refusal") : undefined;
      const answer = { ...read(last, calls > 0 || digest), ...(spoken && last.stop_reason !== "refusal" ? { text: textOf(spoken) } : {}) };
      return {
        ...addUsage(answer, responses.slice(0, -1)),
        ...(tools.note !== undefined ? { note: tools.note } : {}),
        ...(tools.finished ? { finished: true } : {}),
        ...(responses.length > 1 ? { requests: responses.length } : {}),
        ...(used.searches.length + used.reads.length + used.found.length + used.errors.length > 0 ? { web: used } : {}),
      };
    },
  };
}

/** What a turn's tool calls may use and what they leave: the note, the memory's edits, whether it finished or ran late. */
interface TurnTools {
  noteTool?: boolean;
  memoryTool?: boolean;
  digest?: boolean;
  edits: number;
  /** Reads of the channel so far (#156). */
  reads: number;
  /** Reads of the site so far (#158). */
  siteReads: number;
  /** Searches of the community memory so far (#159). */
  searches: number;
  note: string | undefined;
  finished: boolean;
  late: boolean;
  /** Messages and reactions the model asked for, those that went out, and the messages among them. */
  acted: number;
  delivered: number;
  sent: number;
}

/** A tool call's name as the registry has it: one that differs only in case is the same tool. */
function named(name: string): string {
  return TOOL_SPECS.find((spec) => spec.name.toLowerCase() === name.toLowerCase())?.name ?? name;
}

/**
 * Runs one tool call and says what came of it; never throws. Sending and reacting go to the
 * turn's actions, with a signal that ends their waits at the turn's time or the tool's, whichever
 * comes first; the note and the memory as before (#100, #118).
 */
async function run(use: BetaToolUseBlock, turn: TurnTools, options: AnswerOptions | undefined, signal: AbortSignal | undefined): Promise<ToolResult> {
  const closed: ToolResult = { content: CLOSED_TOOL, error: true };
  const actions = options?.actions;
  /** An action's waits end at the turn's time or the tool's; one that ended its turn that way ran late, not superseded. */
  const timed = async (act: (waits: AbortSignal) => Promise<ToolResult>): Promise<ToolResult> => {
    const waits = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(TOOL_TIMEOUT_MS)]);
    turn.acted++;
    const result = await act(waits);
    if (!result.error) turn.delivered++;
    if (result.end && waits.aborted && !options?.signal?.aborted) turn.late = true;
    return result;
  };
  try {
    switch (named(use.name)) {
      case SEND_TOOL.name: {
        const input = sendInput(use.input);
        if (typeof input === "string") return malformed(SEND_TOOL.name, input);
        if (!actions) return closed;
        const result = await timed((waits) => actions.send(input, waits));
        if (!result.error) turn.sent++;
        return result;
      }
      case REACT_TOOL.name: {
        const input = reactInput(use.input);
        if (typeof input === "string") return malformed(REACT_TOOL.name, input);
        return actions ? await timed((waits) => actions.react(input, waits)) : closed;
      }
      case FINISH_TOOL.name:
        turn.finished = true;
        return actions?.finish() ?? { content: FINISHED, end: true };
      case NOTE.name: {
        if (!turn.noteTool) return closed;
        const input: unknown = use.input;
        if (!isRecord(input) || typeof input.note !== "string") return malformed(NOTE.name, "note harus teks");
        turn.note = input.note;
        return { content: NOTE_SAVED + (actions ? THEN_SEND : "") };
      }
      case MEMORY.name: {
        const remember = options?.remember;
        if (!turn.memoryTool || !remember) return closed;
        const edit = memoryEditOf(use.input);
        if (!edit) return malformed(MEMORY.name, "action harus save atau update");
        const most = turn.digest ? MEMORY_EDITS_PER_DIGEST : MEMORY_EDITS_PER_ANSWER;
        if (++turn.edits > most) return { content: `Tidak diubah: paling banyak ${most} perubahan ingatan sekaligus. Jangan bilang sudah diingat.`, error: true };
        return { content: remember(edit) + (actions && !turn.digest ? THEN_SEND : "") };
      }
      case READ_TOOL.name: {
        const input = readInput(use.input);
        if (typeof input === "string") return malformed(READ_TOOL.name, input);
        if (!actions?.read) return closed;
        if (++turn.reads > READS_PER_TURN) return { content: `Tidak dibaca: paling banyak ${READS_PER_TURN} kali per giliran. Jawab dari yang sudah kamu baca.`, error: true };
        return await actions.read(input, AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(READ_TIMEOUT_MS)]));
      }
      case THREAD_TOOL.name: {
        const input = threadInput(use.input);
        if (typeof input === "string") return malformed(THREAD_TOOL.name, input);
        if (!actions?.thread) return closed;
        return await actions.thread(input, AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(READ_TIMEOUT_MS)]));
      }
      case SITE_TOOL.name: {
        const input = siteInput(use.input);
        if (typeof input === "string") return malformed(SITE_TOOL.name, input);
        if (!actions?.site) return closed;
        if (++turn.siteReads > SITE_READS_PER_TURN) return { content: `Tidak dibaca: paling banyak ${SITE_READS_PER_TURN} kali per giliran. Jawab dari yang sudah kamu baca.`, error: true };
        return await actions.site(input, AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(READ_TIMEOUT_MS)]));
      }
      case SEARCH_TOOL.name: {
        const input = searchInput(use.input);
        if (typeof input === "string") return malformed(SEARCH_TOOL.name, input);
        if (!actions?.search) return closed;
        if (++turn.searches > SEARCHES_PER_TURN) return { content: `Tidak dicari: paling banyak ${SEARCHES_PER_TURN} kali per giliran. Jawab dari yang sudah kamu temukan.`, error: true };
        return await actions.search(input, AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(READ_TIMEOUT_MS)]));
      }
      default:
        return { content: `Tidak ada alat ${use.name}. Alatmu: ${TOOL_SPECS.map((spec) => spec.name).join(", ")}.`, error: true };
    }
  } catch {
    return { content: BROKEN, error: true };
  }
}

/** The SDK's error as a kind. Most specific first: a timeout is a connection error, and both are API errors. */
export function failure(error: InstanceType<typeof Anthropic.AnthropicError>): ModelError {
  const extra = { provider: "anthropic" };
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new ModelError("timeout", `did not answer within ${ANTHROPIC_TIMEOUT_MS} ms`, { ...extra, cause: error });
  if (error instanceof Anthropic.APIConnectionError) return new ModelError("network", "could not be reached", { ...extra, cause: error });
  if (!(error instanceof Anthropic.APIError)) return new ModelError("invalid", "failed before an answer", extra);

  // Not the SDK's error as the cause: its message carries Anthropic's, which may quote the request.
  const status: unknown = error.status;
  const kind: unknown = error.type;
  const type = typeof kind === "string" ? ` ${kind}` : "";
  const answered = { ...extra, status: typeof status === "number" ? status : undefined };
  const detail = `answered ${answered.status ?? "an error"}${type}`;

  // Out of credits or over a spend limit: nothing answers until someone acts, so rest for the day rather than ask again and again.
  if (isBilling(error)) return new ModelError("quota", detail, { ...answered, daily: true });
  if (error instanceof Anthropic.RateLimitError) {
    const seconds = Number(error.headers.get("retry-after"));
    return new ModelError("quota", detail, { ...answered, retryAfterMs: seconds > 0 ? seconds * 1000 : undefined });
  }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return new ModelError("unauthorized", detail, answered);
  if (error instanceof Anthropic.RequestTimeoutError || error instanceof Anthropic.GatewayTimeoutError) return new ModelError("timeout", detail, answered);
  if (error instanceof Anthropic.InternalServerError) return new ModelError("unavailable", detail, answered);
  return new ModelError("request", detail, answered);
}

/**
 * The failures the incident alerts report, or none for one that is the request's own,
 * such as a 400 for a prompt Anthropic won't take. Most specific first, as in `failure`.
 */
export function incidentOf(error: InstanceType<typeof Anthropic.AnthropicError>): Incident | undefined {
  if (error instanceof Anthropic.APIConnectionTimeoutError) return { kind: "connection", status: undefined, type: "timeout" };
  if (error instanceof Anthropic.APIConnectionError) return { kind: "connection", status: undefined, type: "connection" };
  if (!(error instanceof Anthropic.APIError)) return undefined;
  const status: unknown = error.status;
  const kind: unknown = error.type;
  const answered = { status: typeof status === "number" ? status : undefined, type: typeof kind === "string" ? kind : undefined };
  if (isBilling(error)) return { kind: "billing", ...answered };
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return { kind: "key", ...answered };
  if (error instanceof Anthropic.RequestTimeoutError || error instanceof Anthropic.GatewayTimeoutError) return { kind: "connection", ...answered };
  if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.InternalServerError) return { kind: "busy", ...answered };
  return undefined;
}

/** Spend limits whose 429 carries no `retry-after` and fails until someone acts ([rate limits](https://platform.claude.com/docs/en/api/rate-limits)). */
const SPEND_LIMIT_CODES = new Set(["enforced_spend_limit_reached", "contract_spend_limit_reached"]);

/**
 * Whether Anthropic won't bill the request ([errors](https://platform.claude.com/docs/en/api/errors)):
 * a 402 `billing_error`; a 429 for the tier's or the contract's spend limit, told apart by
 * `error.details.error_code`; or a 400 `invalid_request_error` for a spend limit the chapter
 * set itself, which Anthropic's docs tell apart only by the message's start, "You have
 * reached your specified (workspace) API usage limits". An account out of prepaid credits
 * is told "Your credit balance is too low to access the Anthropic API"; the docs don't give
 * its status, so it is matched on the message alone. Nothing else is read from the message.
 */
function isBilling(error: InstanceType<typeof Anthropic.AnthropicError>): boolean {
  if (!(error instanceof Anthropic.APIError)) return false;
  if (error instanceof Anthropic.PaymentRequiredError) return true;
  const code = errorCode(error.error);
  if (code && SPEND_LIMIT_CODES.has(code)) return true;
  const message = errorMessage(error.error) ?? "";
  if (error instanceof Anthropic.BadRequestError && message.startsWith("You have reached your specified")) return true;
  return message.startsWith("Your credit balance is too low");
}

/** `error.message` of Anthropic's error body, `{ type: "error", error: { type, message, details } }`. */
function errorMessage(body: unknown): string | undefined {
  const inner = isRecord(body) && isRecord(body.error) ? body.error : undefined;
  return inner && typeof inner.message === "string" ? inner.message : undefined;
}

/** `error.details.error_code` of Anthropic's error body, `{ type: "error", error: { type, message, details } }`. */
function errorCode(body: unknown): string | undefined {
  const inner = isRecord(body) && isRecord(body.error) ? body.error : undefined;
  const details = inner && isRecord(inner.details) ? inner.details : undefined;
  return details && typeof details.error_code === "string" ? details.error_code : undefined;
}

/**
 * What one response did on the web (#157), added to `used`: the queries and addresses the model
 * sent, whether it called the tools itself or from the code that filters their results, and
 * the links and error codes that came back. Returns the links that came back.
 */
function webOf(message: BetaMessage, used: WebUse): string[] {
  const found: string[] = [];
  for (const block of Array.isArray(message.content) ? message.content : []) {
    if (block.type === "server_tool_use") {
      const input: unknown = block.input;
      if (block.name === "web_search" && isRecord(input) && typeof input.query === "string") used.searches.push(input.query);
      if (block.name === "web_fetch" && isRecord(input) && typeof input.url === "string") used.reads.push(input.url);
    } else if (block.type === "web_search_tool_result") {
      if (Array.isArray(block.content)) found.push(...block.content.map((result) => result.url).filter((url) => typeof url === "string"));
      else used.errors.push(block.content.error_code);
    } else if (block.type === "web_fetch_tool_result") {
      if (block.content.type === "web_fetch_result") found.push(block.content.url);
      else used.errors.push(block.content.error_code);
    }
  }
  used.found.push(...found);
  return found;
}

/** The message's text blocks, without thinking or `fallback` blocks. */
function textOf(message: BetaMessage): string {
  return (Array.isArray(message.content) ? message.content : [])
    .filter((block): block is BetaTextBlock => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("")
    .trim();
}

/** The answer's text blocks, without thinking, with the stop reason and the tokens; `empty` allows no text, after a note. */
function read(message: BetaMessage, empty = false): ModelAnswer {
  const extra = { provider: "anthropic", status: 200 };
  const finishReason = message.stop_reason ? (FINISH[message.stop_reason] ?? message.stop_reason.toUpperCase()) : undefined;
  if (message.stop_reason === "refusal") throw new ModelError("blocked", "refused to answer", extra);
  const text = textOf(message);
  if (!text && !empty) throw new ModelError("invalid", `answered without text${finishReason ? `: ${finishReason}` : ""}`, extra);

  const usage = isRecord(message.usage) ? (message.usage as Partial<BetaUsage>) : {};
  const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
  const input = count(usage.input_tokens);
  const cacheReadTokens = count(usage.cache_read_input_tokens);
  const cacheWriteTokens = count(usage.cache_creation_input_tokens);
  const cached = (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0);
  const output = count(usage.output_tokens);
  const thoughts = count(usage.output_tokens_details?.thinking_tokens);
  return {
    text,
    finishReason,
    promptTokens: input === undefined ? undefined : input + cached,
    answerTokens: output !== undefined && thoughts !== undefined ? output - thoughts : output,
    thoughtTokens: thoughts,
    cacheReadTokens,
    cacheWriteTokens,
    model: typeof message.model === "string" ? message.model : undefined,
  };
}

/** The answer's tokens with those of the turn's earlier requests added, so a run counts them all. */
function addUsage(answer: ModelAnswer, earlier: readonly BetaMessage[]): ModelAnswer {
  return earlier.reduce((sum, each) => {
    const usage = isRecord(each.usage) ? (each.usage as Partial<BetaUsage>) : {};
    const plus = (a: number | undefined, b: unknown) => (a === undefined ? a : a + (typeof b === "number" ? b : 0));
    const cached = (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
    return {
      ...sum,
      promptTokens: plus(sum.promptTokens, (usage.input_tokens ?? 0) + cached),
      answerTokens: plus(sum.answerTokens, (usage.output_tokens ?? 0) - (usage.output_tokens_details?.thinking_tokens ?? 0)),
      thoughtTokens: plus(sum.thoughtTokens, usage.output_tokens_details?.thinking_tokens),
      cacheReadTokens: plus(sum.cacheReadTokens, usage.cache_read_input_tokens),
      cacheWriteTokens: plus(sum.cacheWriteTokens, usage.cache_creation_input_tokens),
    };
  }, answer);
}

/**
 * The system prompt with a cache breakpoint after its stable start, the instructions and the
 * knowledge, so a request within five minutes of the last reads them from Anthropic's cache;
 * and one after the community memory (#118), so a changed fact leaves the first in the cache.
 */
function cached(system: string, breakpoints: readonly (number | undefined)[]): string | BetaTextBlockParam[] {
  const cuts = breakpoints.filter((at): at is number => at !== undefined && at > 0 && at <= system.length).sort((a, b) => a - b);
  if (cuts.length === 0) return system;
  const blocks: BetaTextBlockParam[] = [];
  let from = 0;
  for (const at of cuts) {
    if (at <= from) continue;
    blocks.push({ type: "text", text: system.slice(from, at), cache_control: { type: "ephemeral" } });
    from = at;
  }
  const rest = system.slice(from);
  if (rest.trim()) blocks.push({ type: "text", text: rest });
  return blocks;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
