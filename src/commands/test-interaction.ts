import { MessageFlags, PermissionFlagsBits, PermissionsBitField, type ChatInputCommandInteraction } from "discord.js";
import { vi } from "vitest";

/** A slash command interaction with only what the handlers use, for tests. */
export function fakeInteraction(overrides: Record<string, unknown> = {}) {
  const fake = {
    commandName: "ping",
    createdTimestamp: 1_000_000,
    replied: false,
    deferred: false,
    client: { ws: { ping: 42 } },
    isChatInputCommand: () => true,
    isButton: () => false,
    isModalSubmit: () => false,
    reply: vi.fn(async () => {
      fake.replied = true;
      return { resource: { message: { createdTimestamp: 1_000_180 } } };
    }),
    ephemeral: null as boolean | null,
    deferReply: vi.fn(async (options: { flags?: number } = {}) => {
      fake.deferred = true;
      fake.ephemeral = ((options.flags ?? 0) & MessageFlags.Ephemeral) !== 0;
    }),
    // As discord.js: an update leaves `ephemeral` unset, and an edit or a follow-up counts as replied.
    deferUpdate: vi.fn(async () => {
      fake.deferred = true;
    }),
    editReply: vi.fn<(options: unknown) => Promise<undefined>>(async () => {
      fake.replied = true;
      return undefined;
    }),
    deleteReply: vi.fn(async () => undefined),
    followUp: vi.fn(async () => {
      fake.replied = true;
      return undefined;
    }),
    ...overrides,
  };
  return fake as typeof fake & ChatInputCommandInteraction;
}

/** A caller in the server; discord.js gives cached members a role manager, others a list of ids. */
export function memberInteraction(options: { staff?: boolean; roles?: string[]; rolesAsIds?: boolean; commandName?: string } = {}) {
  const roles = options.roles ?? [];
  return fakeInteraction({
    commandName: options.commandName ?? "profil",
    memberPermissions: new PermissionsBitField(options.staff ? [PermissionFlagsBits.ManageGuild] : []),
    member: { roles: options.rolesAsIds ? roles : { cache: new Map(roles.map((id) => [id, {}])) } },
  });
}
