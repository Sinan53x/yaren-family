import type { Hono } from "hono";
import type { BotId, Card, Person } from "../../shared/types";
import type { Db } from "../db";
import type { Llm, LlmTool } from "../llm";

/** Hono env shared by createApp and every feature module (auth middleware sets "person"). */
export type AppEnv = { Variables: { person: Person } };

export interface FeatureDeps {
  db: Db;
  llm: Llm | null;
  now: () => Date;
}

/** A feature module registers its routes on the shared app. Auth already ran for /api/*. */
export type RegisterFeature = (app: Hono<AppEnv>, deps: FeatureDeps) => void;

/** A feature module's idempotent migration (CREATE TABLE IF NOT EXISTS, guarded ALTER TABLE). */
export type MigrateFeature = (db: Db) => void;

/** Context a bot tool runs in. emitCard streams a card to the client and stores it on the reply. */
export interface ToolContext {
  db: Db;
  llm: Llm | null;
  now: () => Date;
  person: Person;
  botId: BotId;
  emitCard: (card: Card) => void;
}

export interface ToolResult {
  /** JSON-serialisable result given back to the model. */
  result: unknown;
  /** One German line for the run step detail: "Tabletten · morgen 09:00 → angelegt". */
  summary: string;
}

/** A tool a chat bot can call. The runner (S1, server/bots/chat.ts) turns each call into a "befehl" step
 *  labelled `label` and passes the ToolResult back to the model. */
export interface BotTool {
  def: LlmTool;
  label: string; // German step label: "Erinnerung anlegen", "Wochenmenü speichern"
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;
}

/** Adds a column if missing (SQLite has no ADD COLUMN IF NOT EXISTS). */
export function addColumn(db: Db, table: string, column: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
