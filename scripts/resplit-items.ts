// Re-run the AI food split on stored meals (items only; raw, what and times stay untouched).
// Usage: npx tsx scripts/resplit-items.ts
import { openDb } from "../server/db";
import { createLlm } from "../server/llm";
import { aiItems } from "../server/nar-ai";

process.loadEnvFile(".env");
const llm = createLlm(process.env);
if (!llm) throw new Error("LLM not configured");
const db = openDb();
const rows = db.prepare("SELECT id, what FROM meals WHERE deletedAt IS NULL").all() as { id: string; what: string }[];
const update = db.prepare("UPDATE meals SET items = ? WHERE id = ?");
for (const row of rows) {
  const r = await aiItems(llm, row.what);
  if (!r.ai) {
    console.log(`skip (AI failed): ${row.what}`);
    continue;
  }
  update.run(JSON.stringify(r.items), row.id);
  console.log(`${row.what}\n  → ${r.items.map((i) => (i.qty ? `${i.qty} ${i.name}` : i.name)).join(" · ")}`);
}
