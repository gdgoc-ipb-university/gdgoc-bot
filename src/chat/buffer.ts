/** A message the chat saw in one of its channels or threads, masked like a question. */
export interface Seen {
  id: string;
  /** The writer's Discord user id, named only when a request is built. */
  author: string;
  /** Written by the bot itself. */
  self: boolean;
  at: number;
  /** The id of the message it replies to. */
  replyTo: string | undefined;
  text: string;
}

/** Messages kept per channel or thread: enough to follow a conversation, few enough to send. */
export const BUFFER_SIZE = 30;

/**
 * The last messages of each chat channel and thread, in memory only (ADR 0007): a restart
 * forgets them, a deleted message leaves at once, and the chat's purge drops old ones.
 */
export function createBuffer(size = BUFFER_SIZE) {
  const conversations = new Map<string, Seen[]>();

  return {
    add(conversation: string, seen: Seen): void {
      const kept = (conversations.get(conversation) ?? []).filter((other) => other.id !== seen.id);
      kept.push(seen);
      kept.sort((a, b) => a.at - b.at);
      conversations.set(conversation, kept.slice(-size));
    },

    /** An edited message keeps its place with its new text; one left without text is forgotten. */
    edit(conversation: string, id: string, text: string): void {
      const seen = conversations.get(conversation)?.find((other) => other.id === id);
      if (seen && text) seen.text = text;
      else if (seen) this.forget(conversation, [id]);
    },

    /** What it keeps of a message, if it does. */
    text(conversation: string, id: string): string | undefined {
      return conversations.get(conversation)?.find((other) => other.id === id)?.text;
    },

    forget(conversation: string, ids: readonly string[]): void {
      const kept = conversations.get(conversation)?.filter((seen) => !ids.includes(seen.id));
      if (kept) conversations.set(conversation, kept);
    },

    /** The channels and threads with messages kept. */
    conversations(): string[] {
      return [...conversations.keys()];
    },

    /** The conversation's messages from `since` on, the oldest first. */
    recent(conversation: string, since: number): Seen[] {
      return (conversations.get(conversation) ?? []).filter((seen) => seen.at >= since);
    },

    /** Drops every message from before `before`, and says how many. */
    purge(before: number): number {
      let dropped = 0;
      for (const [conversation, seen] of conversations) {
        const kept = seen.filter((message) => message.at >= before);
        dropped += seen.length - kept.length;
        if (kept.length > 0) conversations.set(conversation, kept);
        else conversations.delete(conversation);
      }
      return dropped;
    },
  };
}

export type Buffer = ReturnType<typeof createBuffer>;
