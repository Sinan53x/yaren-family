import type { Context } from "hono";
import { botById, isBotId } from "../../shared/bots";
import type {
  ActivityEntry,
  BotId,
  ChatMessage,
  Locale,
  ModelOption,
  Person,
  Prefs,
  RunStep,
  TextSize,
  UpdateMeRequest,
} from "../../shared/types";
import { getPerson, type Db } from "../db";
import { rowToMessage, type MessageRow } from "../bots/chat";
import { addColumn, type MigrateFeature, type RegisterFeature } from "./types";

export const DEFAULT_PINNED: BotId[] = ["nar", "papatya", "reyhan"];
export const MAX_PINNED = 3;
const DEFAULT_MODEL = "default";
const LOCALES: Locale[] = ["de", "en", "tr"];
const TEXT_SIZES: TextSize[] = ["normal", "gross", "sehr-gross"];

/** Curated models offered per bot. The first entry is the server's configured chat model (LLM_MODEL_CHAT). */
export function modelOptions(defaultModel?: string): ModelOption[] {
  return [
    { id: defaultModel?.trim() || DEFAULT_MODEL, label: "Standard", note: "schnell, Standard" },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "ausführlich und sorgfältig" },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "sehr schnell, kurze Antworten" },
  ];
}

interface PrefsRow {
  pinned: string;
  models: string;
  notifications: number;
}

function parseJson(raw: string, fallback: unknown): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/** A person's preferences, with defaults for anything not stored yet. Stored garbage is dropped, never thrown. */
export function getPrefs(db: Db, personId: string): Prefs {
  const row = db.prepare("SELECT pinned, models, notifications FROM prefs WHERE personId = ?").get(personId) as PrefsRow | undefined;
  if (!row) return { pinned: [...DEFAULT_PINNED], models: {}, notifications: false };
  const pinnedRaw = parseJson(row.pinned, DEFAULT_PINNED);
  const pinned = Array.isArray(pinnedRaw)
    ? pinnedRaw.filter((b): b is BotId => typeof b === "string" && isBotId(b)).slice(0, MAX_PINNED)
    : [...DEFAULT_PINNED];
  const modelsRaw = parseJson(row.models, {});
  const models: Prefs["models"] = {};
  if (typeof modelsRaw === "object" && modelsRaw !== null) {
    for (const [k, v] of Object.entries(modelsRaw)) if (isBotId(k) && typeof v === "string" && v) models[k] = v;
  }
  return { pinned, models, notifications: row.notifications === 1 };
}

function savePrefs(db: Db, personId: string, prefs: Prefs): void {
  db.prepare(
    `INSERT INTO prefs (personId, pinned, models, notifications) VALUES (?, ?, ?, ?)
     ON CONFLICT(personId) DO UPDATE SET pinned = excluded.pinned, models = excluded.models, notifications = excluded.notifications`
  ).run(personId, JSON.stringify(prefs.pinned), JSON.stringify(prefs.models), prefs.notifications ? 1 : 0);
}

export const migratePrefs: MigrateFeature = (db) => {
  const cols = db.prepare("PRAGMA table_info(people)").all() as { name: string }[];
  const hadTextSize = cols.some((c) => c.name === "textSize");
  addColumn(db, "people", "textSize", "TEXT NOT NULL DEFAULT 'normal'");
  // Existing installs: Mama (Einfach-Modus) starts with the larger text, once. Her later choice is never overwritten.
  if (!hadTextSize) db.prepare("UPDATE people SET textSize = 'gross' WHERE id = 'mama'").run();

  addColumn(db, "messages", "cards", "TEXT NOT NULL DEFAULT '[]'");
  addColumn(db, "messages", "steps", "TEXT NOT NULL DEFAULT '[]'");
  addColumn(db, "messages", "model", "TEXT");
  addColumn(db, "messages", "pinned", "INTEGER NOT NULL DEFAULT 0");

  db.exec(`
    CREATE TABLE IF NOT EXISTS prefs (
      personId TEXT PRIMARY KEY REFERENCES people(id),
      pinned TEXT NOT NULL,
      models TEXT NOT NULL DEFAULT '{}',
      notifications INTEGER NOT NULL DEFAULT 0
    );
  `);
};

function err(c: Context, status: 400 | 403 | 404, message: string) {
  return c.json({ error: message }, status);
}

type Validated<T> = { ok: true; value: T } | { ok: false; error: string };

/** Validates a PATCH /api/prefs body against the stored prefs. Pure, so tests can call it directly. */
export function applyPrefsPatch(current: Prefs, body: unknown, allowedModels: string[]): Validated<Prefs> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "Ungültige Anfrage." };
  const b = body as Record<string, unknown>;
  const next: Prefs = { pinned: [...current.pinned], models: { ...current.models }, notifications: current.notifications };

  if (b.pinned !== undefined) {
    if (!Array.isArray(b.pinned) || !b.pinned.every((x) => typeof x === "string" && isBotId(x))) {
      return { ok: false, error: "Angeheftet werden können nur vorhandene Helfer." };
    }
    if (new Set(b.pinned).size !== b.pinned.length) return { ok: false, error: "Ein Helfer kann nur einmal angeheftet werden." };
    if (b.pinned.length > MAX_PINNED) return { ok: false, error: `Du kannst höchstens ${MAX_PINNED} Helfer anheften.` };
    next.pinned = b.pinned as BotId[];
  }
  if (b.models !== undefined) {
    if (typeof b.models !== "object" || b.models === null || Array.isArray(b.models)) {
      return { ok: false, error: "Die Modelle sind ungültig." };
    }
    for (const [botId, model] of Object.entries(b.models)) {
      const bot = botById(botId);
      if (!bot) return { ok: false, error: `Unbekannter Helfer: ${botId}.` };
      if (model === null || model === "") {
        delete next.models[bot.id];
      } else if (typeof model === "string" && allowedModels.includes(model)) {
        next.models[bot.id] = model;
      } else {
        return { ok: false, error: "Dieses Modell steht nicht zur Auswahl." };
      }
    }
  }
  if (b.notifications !== undefined) {
    if (typeof b.notifications !== "boolean") return { ok: false, error: "Mitteilungen: ja oder nein." };
    next.notifications = b.notifications;
  }
  return { ok: true, value: next };
}

/** Validates a PATCH /api/me body. Returns only the fields to change. */
export function parseUpdateMe(body: unknown): Validated<UpdateMeRequest> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "Ungültige Anfrage." };
  const b = body as Record<string, unknown>;
  const out: UpdateMeRequest = {};
  if (b.locale !== undefined) {
    if (typeof b.locale !== "string" || !LOCALES.includes(b.locale as Locale)) return { ok: false, error: "Diese Sprache gibt es nicht." };
    out.locale = b.locale as Locale;
  }
  if (b.simpleMode !== undefined) {
    if (typeof b.simpleMode !== "boolean") return { ok: false, error: "Einfach-Modus: ja oder nein." };
    out.simpleMode = b.simpleMode;
  }
  if (b.textSize !== undefined) {
    if (typeof b.textSize !== "string" || !TEXT_SIZES.includes(b.textSize as TextSize)) return { ok: false, error: "Diese Textgröße gibt es nicht." };
    out.textSize = b.textSize as TextSize;
  }
  return { ok: true, value: out };
}

function updatePerson(db: Db, id: string, patch: UpdateMeRequest): Person {
  const sets: string[] = [];
  const values: (string | number)[] = [];
  if (patch.locale !== undefined) (sets.push("locale = ?"), values.push(patch.locale));
  if (patch.simpleMode !== undefined) (sets.push("simpleMode = ?"), values.push(patch.simpleMode ? 1 : 0));
  if (patch.textSize !== undefined) (sets.push("textSize = ?"), values.push(patch.textSize));
  if (sets.length) db.prepare(`UPDATE people SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
  return getPerson(db, id)!;
}

interface ActivityRow extends MessageRow {
  request: string | null;
}

function parseSteps(raw: string): RunStep[] {
  const v = parseJson(raw, []);
  return Array.isArray(v) ? (v as RunStep[]) : [];
}

export function totalMs(steps: RunStep[]): number | null {
  if (!steps.length || steps.some((s) => s.ms === null)) return null;
  return steps.reduce((sum, s) => sum + (s.ms ?? 0), 0);
}

/** Runs of assistant messages that did something (have steps), newest first. */
export function activityFor(db: Db, opts: { personId: string | null; botId: BotId | null }, limit = 50): ActivityEntry[] {
  const where = ["m.role = 'assistant'", "m.steps != '[]'"];
  const params: (string | number)[] = [];
  if (opts.personId) (where.push("m.personId = ?"), params.push(opts.personId));
  if (opts.botId) (where.push("m.botId = ?"), params.push(opts.botId));
  const rows = db
    .prepare(
      `SELECT m.*, (SELECT u.text FROM messages u WHERE u.botId = m.botId AND u.personId = m.personId AND u.role = 'user' AND u.rowid < m.rowid ORDER BY u.rowid DESC LIMIT 1) AS request
       FROM messages m WHERE ${where.join(" AND ")} ORDER BY m.rowid DESC LIMIT ?`
    )
    .all(...params, limit) as ActivityRow[];
  return rows.map((r) => {
    const steps = parseSteps(r.steps);
    return {
      messageId: r.id,
      botId: r.botId as BotId,
      personId: r.personId,
      request: (r.request ?? "").slice(0, 120),
      steps,
      model: r.model,
      createdAt: r.createdAt,
      totalMs: totalMs(steps),
    };
  });
}

export const registerPrefs: RegisterFeature = (app, { db, llm }) => {
  const options = () => modelOptions(llm?.models.chat);

  app.get("/api/models", (c) => c.json(options()));

  app.get("/api/prefs", (c) => c.json(getPrefs(db, c.get("person").id)));

  app.patch("/api/prefs", async (c) => {
    const me = c.get("person");
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return err(c, 400, "Ungültige Anfrage.");
    }
    const result = applyPrefsPatch(getPrefs(db, me.id), body, options().map((m) => m.id));
    if (!result.ok) return err(c, 400, result.error);
    savePrefs(db, me.id, result.value);
    return c.json(getPrefs(db, me.id));
  });

  app.patch("/api/me", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return err(c, 400, "Ungültige Anfrage.");
    }
    const parsed = parseUpdateMe(body);
    if (!parsed.ok) return err(c, 400, parsed.error);
    return c.json(updatePerson(db, c.get("person").id, parsed.value));
  });

  app.patch("/api/people/:id", async (c) => {
    if (c.get("person").role !== "admin") return err(c, 403, "Das darf nur Deniz.");
    const id = c.req.param("id");
    if (!getPerson(db, id)) return err(c, 404, "Person nicht gefunden.");
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return err(c, 400, "Ungültige Anfrage.");
    }
    const parsed = parseUpdateMe(body);
    if (!parsed.ok) return err(c, 400, parsed.error);
    return c.json(updatePerson(db, id, parsed.value));
  });

  // Pin a request ("Angeheftet" above the thread). User messages of my own thread only.
  app.patch("/api/bots/:botId/messages/:id", async (c) => {
    const me = c.get("person");
    const bot = botById(c.req.param("botId"));
    if (!bot || bot.kind !== "chat" || bot.status !== "live") return err(c, 404, "Bot nicht gefunden.");
    const row = db
      .prepare("SELECT * FROM messages WHERE id = ? AND botId = ? AND personId = ?")
      .get(c.req.param("id"), bot.id, me.id) as MessageRow | undefined;
    if (!row) return err(c, 404, "Nachricht nicht gefunden.");
    let body: { pinned?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return err(c, 400, "Ungültige Anfrage.");
    }
    if (typeof body.pinned !== "boolean") return err(c, 400, "Angeheftet: ja oder nein.");
    if (row.role !== "user") return err(c, 400, "Angeheftet werden können nur deine eigenen Anfragen.");
    db.prepare("UPDATE messages SET pinned = ? WHERE id = ?").run(body.pinned ? 1 : 0, row.id);
    const updated = db.prepare("SELECT * FROM messages WHERE id = ?").get(row.id) as MessageRow;
    return c.json(rowToMessage(updated) satisfies ChatMessage);
  });

  app.get("/api/activity", (c) => {
    const me = c.get("person");
    const botParam = c.req.query("botId");
    if (botParam !== undefined && botParam !== "" && !isBotId(botParam)) return err(c, 400, "Unbekannter Helfer.");
    const botId = botParam && isBotId(botParam) ? botParam : null;
    const family = me.role === "admin" && c.req.query("all") === "1";
    return c.json(activityFor(db, { personId: family ? null : me.id, botId }));
  });
};
