import { IntentsBitField } from "discord.js";
import { describe, expect, it } from "vitest";
import { INTENTS, createClient } from "./client.ts";

describe("createClient", () => {
  it("asks for the three intents and no privileged one", async () => {
    const client = createClient();
    try {
      expect(new IntentsBitField(INTENTS).toArray()).toEqual(["Guilds", "GuildMessages", "DirectMessages"]);
      expect(client.options.intents.toArray()).toEqual(["Guilds", "GuildMessages", "DirectMessages"]);
      expect(client.options.allowedMentions).toEqual({ parse: [] });
    } finally {
      await client.destroy();
    }
  });
});
