import { REACTIONS } from "./prompt.ts";

/**
 * The tools Gogo answers with (#155): it sends every message itself, quote-replies, reacts or
 * stays silent through them, while code keeps safety, pacing and limits. One registry, sent
 * unchanged with every answer and digest so the provider's prompt cache holds; a call a turn may
 * not make is refused by code with an error result rather than left out of the list. Only the
 * Anthropic client sends tools; it maps these to its own type.
 */

/** A JSON Schema for a tool's input, strict: every object closed, every field it knows listed. */
export interface InputSchema {
  type: "object";
  properties: Record<string, unknown>;
  required: string[];
  additionalProperties: false;
}

export interface ToolSpec {
  name: string;
  /** For the model, in Indonesian like the rest of its instructions. */
  description: string;
  input_schema: InputSchema;
}

/** The longest message Discord takes, so the longest bubble. */
export const MESSAGE_LIMIT = 2_000;

/** One message, one bubble, optionally quote-replying a message from the context. */
export const SEND_TOOL: ToolSpec = {
  name: "send_message",
  description:
    "Kirim satu pesan ke channel, thread, atau DM ini; satu panggilan satu bubble. Kata-katamu untuk orang di sini hanya sampai lewat alat ini: teks di luarnya tidak terlihat. Isi reply_to dengan id pesan dari percakapan untuk membalas pesan itu dengan kutipan.",
  input_schema: {
    type: "object",
    properties: {
      content: { type: "string", description: "Isi pesannya, paling panjang 2.000 karakter." },
      reply_to: { type: "string", description: 'Id pesan yang dibalas dengan kutipan, dari id="…" di percakapan, misalnya m3. Kosongkan untuk pesan biasa.' },
    },
    required: ["content"],
    additionalProperties: false,
  },
};

/** An emoji on a message from the context, the one being answered by default. */
export const REACT_TOOL: ToolSpec = {
  name: "react",
  description: "Beri reaksi emoji ke sebuah pesan, sebagai ganti kata-kata atau bersama kata-kata. Tanpa message_id, reaksinya ke pesan yang sedang kamu tanggapi.",
  input_schema: {
    type: "object",
    properties: {
      emoji: { type: "string", enum: [...REACTIONS], description: "Emojinya." },
      message_id: { type: "string", description: 'Id pesan yang diberi reaksi, dari id="…" di percakapan. Kosongkan untuk pesan yang sedang kamu tanggapi.' },
    },
    required: ["emoji"],
    additionalProperties: false,
  },
};

/** Ends the turn: after the last message, or with none at all. */
export const FINISH_TOOL: ToolSpec = {
  name: "finish_turn",
  description:
    "Akhiri giliranmu. Panggil di respons yang sama dengan pesan terakhirmu, atau tanpa pesan apa pun kalau memang tidak ada yang perlu dikatakan.",
  input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
};

/** What a tool call gives back to the model; `end` ends the turn after this round. */
export interface ToolResult {
  content: string;
  error?: boolean;
  end?: boolean;
}

export interface SendInput {
  content: string;
  replyTo?: string;
}

export interface ReactInput {
  emoji: (typeof REACTIONS)[number];
  messageId?: string;
}

/**
 * What a turn may do in Discord, which code carries out and checks (#155). `signal` ends a wait
 * before the action, never the action itself: what happened is never reported as timed out.
 */
export interface TurnActions {
  send(input: SendInput, signal: AbortSignal): Promise<ToolResult>;
  react(input: ReactInput, signal: AbortSignal): Promise<ToolResult>;
  finish(): ToolResult;
}

/** A refusal of malformed input that asks the model to call again. */
export function malformed(tool: string, why: string): ToolResult {
  return { content: `Input ${tool} tidak valid: ${why}. Panggil lagi dengan input yang benar.`, error: true };
}

/** `send_message`'s input, or why it's malformed. */
export function sendInput(input: unknown): SendInput | string {
  if (!isRecord(input)) return "input harus objek";
  const { content, reply_to: replyTo } = input;
  if (typeof content !== "string" || !content.trim()) return "content harus teks yang tidak kosong";
  if (replyTo !== undefined && replyTo !== null && typeof replyTo !== "string") return "reply_to harus teks id pesan";
  const target = typeof replyTo === "string" ? replyTo.trim() : "";
  return target ? { content, replyTo: target } : { content };
}

/** `react`'s input, or why it's malformed. */
export function reactInput(input: unknown): ReactInput | string {
  if (!isRecord(input)) return "input harus objek";
  const { emoji, message_id: messageId } = input;
  const chosen = REACTIONS.find((choice) => choice === emoji);
  if (!chosen) return `emoji harus salah satu dari ${REACTIONS.join(" ")}`;
  if (messageId !== undefined && messageId !== null && typeof messageId !== "string") return "message_id harus teks id pesan";
  const target = typeof messageId === "string" ? messageId.trim() : "";
  return target ? { emoji: chosen, messageId: target } : { emoji: chosen };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
