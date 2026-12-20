// Smoke test against the real configured LLM provider (.env).
// Run: npx tsx scripts/llm-smoke.ts
import { parseMeal } from "../shared/nar-parse";
import type { Person } from "../shared/types";
import { aiItems } from "../server/nar-ai";
import { systemPrompt } from "../server/bots/prompts";
import { createLlm } from "../server/llm";

try {
  process.loadEnvFile(".env");
} catch {
  // handled below
}

const llm = createLlm(process.env);
if (!llm) {
  console.error("LLM nicht konfiguriert: .env fehlt oder LLM_BASE_URL/LLM_API_KEY sind leer.");
  process.exit(1);
}

const deniz: Person = { id: "deniz", name: "Deniz", role: "admin", simpleMode: false, locale: "de", textSize: "normal" };

// 1) Nar AI parse
const raw = "2 Spiegel Eier auf 3 Scheiben Sauerteig Brot mit Butter Frischkäse und Salami drauf dazu Oliven";
const parsed = parseMeal(raw, new Date());
console.log(`\n== Nar ==\nraw:    ${raw}\nrules:  what="${parsed.what}" items=${JSON.stringify(parsed.items)}`);
const ai = await aiItems(llm, parsed.what);
console.log(`ai:     what="${ai.what}" kcal=${ai.kcal} ai=${ai.ai}`);
for (const item of ai.items) console.log(`        - ${item.qty ? `${item.qty} ` : ""}${item.name}`);

// 2) Lale chat (streaming)
console.log(`\n== Lale ==`);
const system = systemPrompt("lale", deniz, new Date());
const model = llm.models.chat;
if (!model) {
  console.error("LLM_MODEL_CHAT fehlt in .env");
  process.exit(1);
}
process.stdout.write("Lale: ");
let acc = "";
for await (const delta of llm.stream(model, [
  { role: "system", content: system },
  { role: "user", content: "Wie entkalke ich am besten eine Espressomaschine?" },
])) {
  acc += delta;
  process.stdout.write(delta);
}
console.log(`\n\n(fertig, ${acc.length} Zeichen)`);
