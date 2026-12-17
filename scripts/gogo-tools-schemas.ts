import { writeFileSync } from "node:fs";
import { gogoToolSchemas } from "../src/chat/tools.ts";

// Writes the schemas the gogo-tools Hermes plugin declares (#235), from the bot's own tool specs.
const file = new URL("../hermes/gogo-tools/tools.json", import.meta.url);
writeFileSync(file, `${JSON.stringify(gogoToolSchemas(), null, 2)}\n`);
console.log(`Wrote ${file.pathname}.`);
