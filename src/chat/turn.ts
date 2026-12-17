import { memoryEditOf } from "./facts.ts";
import type { AnswerOptions } from "./gemini.ts";
import { FINISH_TOOL, MEMORY_TOOL, NOTE_TOOL, REACT_TOOL, READ_TOOL, SEARCH_TOOL, SEND_TOOL, SITE_TOOL, THREAD_TOOL, TOOL_SPECS, malformed, reactInput, readInput, searchInput, sendInput, siteInput, threadInput, type ToolResult } from "./tools.ts";

/**
 * A turn's tool calls (#155), the same whichever provider's model makes them: what each call
 * does, what a turn may use, and how a round of calls ends the turn or goes on. The provider's
 * client sends the calls' results back in its own API's shape.
 */

/** Changes to the community memory one answer may make (#118 review); calls past it are refused. */
export const MEMORY_EDITS_PER_ANSWER = 2;
/** And a digest, which reads a whole channel. */
export const MEMORY_EDITS_PER_DIGEST = 3;
/** A turn's bounds (#155): requests to the model, tool calls, and its time; each tool's waits end sooner. */
export const MAX_ROUNDS = 6;
export const MAX_CALLS = 8;
export const TURN_BUDGET_MS = 90_000;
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
export const CLOSED_TOOL = "Alat ini tidak tersedia di pesan ini.";
/** What the model reads back after writing the note. */
const NOTE_SAVED = "Catatan disimpan. Sekarang jawab pesannya sepenuhnya, termasuk pertanyaannya kalau ada; jangan hanya bilang sudah dicatat.";
/** After the note or a memory change, where the model sends its own messages: its words only reach anyone through send_message (#155). */
const THEN_SEND = " Kirim jawabanmu lewat send_message.";
/** After `finish_turn` where nothing can be sent, as in a digest. */
const FINISHED = "Giliran selesai.";
/** A call past the turn's calls or time: not run, and the turn ends. */
export const SPENT = "Tidak dijalankan: giliran ini sudah sampai batasnya. Giliran selesai.";
/**
 * `finish_turn` beside a message refused for something the model can fix, such as a link it may not
 * give (#157): the turn goes on, so the message can be sent again.
 */
export const NOT_FINISHED = "Belum selesai: ada pesan di respons ini yang tidak terkirim. Perbaiki seperti kata hasilnya dan kirim lagi, lalu panggil finish_turn.";
/** A call after one that stopped the turn in the same response, superseded or out of time: not run. */
export const ENDED = "Tidak dijalankan: giliran sudah selesai.";
/** A tool that threw: a bug, which the model only hears of. */
const BROKEN = "Alat ini gagal dijalankan.";

/** What a turn's tool calls may use and what they leave: the note, the memory's edits, whether it finished or ran late. */
export interface TurnTools {
  noteTool?: boolean | undefined;
  memoryTool?: boolean | undefined;
  digest?: boolean | undefined;
  /** Calls run so far, up to `MAX_CALLS`. */
  calls: number;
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

export function newTurn({ noteTool, memoryTool, digest }: Pick<TurnTools, "noteTool" | "memoryTool" | "digest">): TurnTools {
  return { noteTool, memoryTool, digest, calls: 0, edits: 0, reads: 0, siteReads: 0, searches: 0, note: undefined, finished: false, late: false, acted: 0, delivered: 0, sent: 0 };
}

/** One tool call as the provider's response gave it. */
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

/** OpenAI-format arguments: drop nulls for omitted fields, and let the tool reject malformed input. */
export function argumentsOf(text: unknown): unknown {
  try {
    const json: unknown = typeof text === "string" ? JSON.parse(text) : undefined;
    return isRecord(json) ? Object.fromEntries(Object.entries(json).filter(([, value]) => value !== null)) : json;
  } catch {
    return undefined;
  }
}

/** What goes back to the model for a call, by its id. */
export interface CallResult {
  id: string;
  content: string;
  error: boolean;
}

/**
 * Runs a round's calls in order, every one answered: past the turn's calls or time, a refusal that
 * ends it. `finish_turn` ends the turn after its round, its other calls still run; a superseded
 * turn, a wait that ran out or the limits stop it at once, the rest answered unrun. A finish beside
 * a refused message waits for it to be sent again (#157), within the turn's rounds and calls.
 */
export async function runRound(calls: readonly ToolCall[], turn: TurnTools, options: AnswerOptions | undefined, signal: AbortSignal | undefined): Promise<{ results: CallResult[]; ended: boolean }> {
  const results: CallResult[] = [];
  let ended = false;
  let stopped = false;
  let finishedAt: number | undefined;
  let refused = false;
  for (const call of calls) {
    let result: ToolResult = stopped ? { content: ENDED, error: true } : { content: SPENT, error: true, end: true };
    if (!stopped && !signal?.aborted && turn.calls < MAX_CALLS) {
      turn.calls++;
      result = await run(call, turn, options, signal);
    }
    results.push({ id: call.id, content: result.content, error: result.error === true });
    if (named(call.name) === FINISH_TOOL.name && result.end && !result.error) finishedAt = results.length - 1;
    // Refused for what the model can fix: anything but a superseded turn or one out of time, which end it.
    if (named(call.name) === SEND_TOOL.name && result.error && !result.end) refused = true;
    if (result.end) {
      ended = true;
      stopped ||= named(call.name) !== FINISH_TOOL.name || result.error === true;
    }
  }
  const finished = finishedAt !== undefined ? results[finishedAt] : undefined;
  if (finished && refused && !stopped) {
    results[finishedAt as number] = { ...finished, content: NOT_FINISHED, error: true };
    ended = false;
    turn.finished = false;
  }
  return { results, ended };
}

/** A tool call's name as the registry has it: one that differs only in case is the same tool. */
export function named(name: string): string {
  return TOOL_SPECS.find((spec) => spec.name.toLowerCase() === name.toLowerCase())?.name ?? name;
}

/**
 * Runs one tool call and says what came of it; never throws. Sending and reacting go to the
 * turn's actions, with a signal that ends their waits at the turn's time or the tool's, whichever
 * comes first; the note and the memory as before (#100, #118).
 */
async function run(call: ToolCall, turn: TurnTools, options: AnswerOptions | undefined, signal: AbortSignal | undefined): Promise<ToolResult> {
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
    switch (named(call.name)) {
      case SEND_TOOL.name: {
        const input = sendInput(call.input);
        if (typeof input === "string") return malformed(SEND_TOOL.name, input);
        if (!actions) return closed;
        const result = await timed((waits) => actions.send(input, waits));
        if (!result.error) turn.sent++;
        return result;
      }
      case REACT_TOOL.name: {
        const input = reactInput(call.input);
        if (typeof input === "string") return malformed(REACT_TOOL.name, input);
        return actions ? await timed((waits) => actions.react(input, waits)) : closed;
      }
      case FINISH_TOOL.name:
        turn.finished = true;
        return actions?.finish() ?? { content: FINISHED, end: true };
      case NOTE_TOOL.name: {
        if (!turn.noteTool) return closed;
        const input: unknown = call.input;
        if (!isRecord(input) || typeof input.note !== "string") return malformed(NOTE_TOOL.name, "note harus teks");
        turn.note = input.note;
        return { content: NOTE_SAVED + (actions ? THEN_SEND : "") };
      }
      case MEMORY_TOOL.name: {
        const remember = options?.remember;
        if (!turn.memoryTool || !remember) return closed;
        const edit = memoryEditOf(call.input);
        if (!edit) return malformed(MEMORY_TOOL.name, "action harus save atau update");
        const most = turn.digest ? MEMORY_EDITS_PER_DIGEST : MEMORY_EDITS_PER_ANSWER;
        if (++turn.edits > most) return { content: `Tidak diubah: paling banyak ${most} perubahan ingatan sekaligus. Jangan bilang sudah diingat.`, error: true };
        return { content: remember(edit) + (actions && !turn.digest ? THEN_SEND : "") };
      }
      case READ_TOOL.name: {
        const input = readInput(call.input);
        if (typeof input === "string") return malformed(READ_TOOL.name, input);
        if (!actions?.read) return closed;
        if (++turn.reads > READS_PER_TURN) return { content: `Tidak dibaca: paling banyak ${READS_PER_TURN} kali per giliran. Jawab dari yang sudah kamu baca.`, error: true };
        return await actions.read(input, AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(READ_TIMEOUT_MS)]));
      }
      case THREAD_TOOL.name: {
        const input = threadInput(call.input);
        if (typeof input === "string") return malformed(THREAD_TOOL.name, input);
        if (!actions?.thread) return closed;
        return await actions.thread(input, AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(READ_TIMEOUT_MS)]));
      }
      case SITE_TOOL.name: {
        const input = siteInput(call.input);
        if (typeof input === "string") return malformed(SITE_TOOL.name, input);
        if (!actions?.site) return closed;
        if (++turn.siteReads > SITE_READS_PER_TURN) return { content: `Tidak dibaca: paling banyak ${SITE_READS_PER_TURN} kali per giliran. Jawab dari yang sudah kamu baca.`, error: true };
        return await actions.site(input, AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(READ_TIMEOUT_MS)]));
      }
      case SEARCH_TOOL.name: {
        const input = searchInput(call.input);
        if (typeof input === "string") return malformed(SEARCH_TOOL.name, input);
        if (!actions?.search) return closed;
        if (++turn.searches > SEARCHES_PER_TURN) return { content: `Tidak dicari: paling banyak ${SEARCHES_PER_TURN} kali per giliran. Jawab dari yang sudah kamu temukan.`, error: true };
        return await actions.search(input, AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(READ_TIMEOUT_MS)]));
      }
      default:
        return { content: `Tidak ada alat ${call.name}. Alatmu: ${TOOL_SPECS.map((spec) => spec.name).join(", ")}.`, error: true };
    }
  } catch {
    return { content: BROKEN, error: true };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
