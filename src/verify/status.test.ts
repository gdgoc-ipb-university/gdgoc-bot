import { MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import { fakeInteraction } from "../commands/test-interaction.ts";
import { createLogger } from "../log.ts";
import { REFERENCES } from "../posts/references.ts";
import { createInteractionHandler } from "../interactions.ts";
import { LINK_PAGES, VERIFY_STATUS_ID, VERIFY_TEXT, createVerifyButton } from "./status.ts";

const press = (customId = VERIFY_STATUS_ID) =>
  fakeInteraction({ customId, isChatInputCommand: () => false, isButton: () => true, isModalSubmit: () => false });

describe("the Cek status button", () => {
  it("is the button the post's {action:cek-status} names", () => {
    expect(REFERENCES.action?.["cek-status"]).toBe(VERIFY_STATUS_ID);
  });

  it("answers only the presser that the status can't be checked yet, and how to link", async () => {
    const lines: string[] = [];
    const handle = createInteractionHandler([], createLogger({ write: (line) => lines.push(line) }), [createVerifyButton()]);
    const interaction = press();
    await handle(interaction);
    expect(interaction.reply).toHaveBeenCalledExactlyOnceWith({
      content: `${VERIFY_TEXT.unavailable}\n\n${VERIFY_TEXT.howToLink}`,
      flags: MessageFlags.Ephemeral,
    });
    expect(VERIFY_TEXT.howToLink).toContain(LINK_PAGES.member);
    expect(VERIFY_TEXT.howToLink).toContain(LINK_PAGES.participant);
    expect(lines.map((line) => JSON.parse(line) as unknown)).toMatchObject([{ msg: "command answered", command: "verifikasi", component: "button" }]);
  });
});
