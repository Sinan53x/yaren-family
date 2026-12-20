import type { Context } from "hono";
import { BOTS, botById } from "../../shared/bots";
import {
  type BotStatus,
  type Card,
  type ChatMessage,
  type ChatRole,
  type LibraryEntry,
  type PersonId,
  type RunStep,
} from "../../shared/types";
import { getPerson, type Db } from "../db";
import { berlinDate } from "../slot";
import { runChat, type ChatDeps } from "../bots/chat";
import { notifyPerson, registerPush } from "../push";
import { addColumn, type AppEnv, type MigrateFeature, type RegisterFeature } from "./types";
import { getActiveMealPlan } from "./reyhan";
import {
  addItemsToList,
  currentList,
  currentMenu,
  fmtTime,
  generateInboxItems,
  getInboxRow,
  getList,
  listInbox,
  listLists,
  listMenus,
  rowToInboxItem,
  touchList,
  type ShoppingItemInput,
} from "./household-tools";

const HOUSEHOLD_SCHEMA = `
CREATE TABLE IF NOT EXISTS menus (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  days TEXT NOT NULL,
  createdBy TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shopping_lists (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  botId TEXT NOT NULL DEFAULT 'reyhan',
  approvedBy TEXT,
  createdBy TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shopping_items (
  id TEXT PRIMARY KEY,
  listId TEXT NOT NULL REFERENCES shopping_lists(id),
  name TEXT NOT NULL,
  qty TEXT,
  category TEXT NOT NULL DEFAULT 'Sonstiges',
  checked INTEGER NOT NULL DEFAULT 0,
  addedBy TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shopping_items_list ON shopping_items(listId);
CREATE TABLE IF NOT EXISTS inbox (
  id TEXT PRIMARY KEY,
  personId TEXT NOT NULL,
  botId TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  card TEXT,
  actions TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  dedupe TEXT,
  pushedAt TEXT,
  createdAt TEXT NOT NULL,
  resolvedAt TEXT,
  resolution TEXT
);
CREATE INDEX IF NOT EXISTS idx_inbox_person ON inbox(personId, resolvedAt);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  personId TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  keys TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS push_log (
  key TEXT PRIMARY KEY,
  sentAt TEXT NOT NULL
);
`;

export const migrateHousehold: MigrateFeature = (db) => {
  db.exec(HOUSEHOLD_SCHEMA);
  addColumn(db, "reminders", "category", "TEXT NOT NULL DEFAULT 'Allgemein'");
  addColumn(db, "reminders", "lastFiredAt", "TEXT");
};

// ---- small helpers ---------------------------------------------------------------

function fail(c: Context<AppEnv>, status: 400 | 403 | 404 | 500, message: string) {
  return c.json({ error: message }, status);
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function hasColumn(db: Db, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === column);
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// ---- Bot status lines ---------------------------------------------------------------

const SLOT_LABELS: Record<string, string> = {
  fruehstueck: "Frühstück",
  mittag: "Mittagessen",
  nachmittag: "Nachmittag",
  abend: "Abendessen",
  nacht: "Spät",
};

interface MealLiteRow {
  eatenAt: string;
  what: string;
  slot: string;
}

interface ReminderStatusRow {
  text: string;
  dueAt: string;
  done: number;
}

interface MessageStatusRow {
  text: string;
  role: string;
}

function narStatus(db: Db, personId: PersonId, now: Date): { lastActivityAt: string | null; status: string | null } {
  const last = db
    .prepare("SELECT eatenAt, what, slot FROM meals WHERE personId = ? AND deletedAt IS NULL ORDER BY eatenAt DESC LIMIT 1")
    .get(personId) as MealLiteRow | undefined;
  if (!last) return { lastActivityAt: null, status: "Heute noch nichts eingetragen" };
  const today = berlinDate(now.toISOString()) === berlinDate(last.eatenAt);
  const status = today
    ? `${SLOT_LABELS[last.slot] ?? "Mahlzeit"} um ${fmtTime(last.eatenAt)} eingetragen`
    : `Zuletzt ${fmtWhenShort(last.eatenAt, now)}`;
  return { lastActivityAt: last.eatenAt, status };
}

function fmtWhenShort(iso: string, now: Date): string {
  const diff = Math.round((Date.parse(berlinDate(iso)) - Date.parse(berlinDate(now.toISOString()))) / 86_400_000);
  // Date.parse on YYYY-MM-DD is UTC; both sides same convention → day diff.
  const time = fmtTime(iso);
  if (diff === 0) return `heute, ${time}`;
  if (diff === -1) return `gestern, ${time}`;
  if (diff === 1) return `morgen, ${time}`;
  return fmtTime(iso);
}

function botStatusLine(db: Db, botId: string, personId: PersonId, now: Date): { lastActivityAt: string | null; status: string | null } {
  if (botId === "nar") return narStatus(db, personId, now);
  const last = db
    .prepare("SELECT createdAt, text, role FROM messages WHERE botId = ? AND personId = ? ORDER BY rowid DESC LIMIT 1")
    .get(botId, personId) as (MessageStatusRow & { createdAt: string }) | undefined;
  const lastActivityAt = last?.createdAt ?? null;

  if (botId === "papatya") {
    const next = db
      .prepare("SELECT text, dueAt, done FROM reminders WHERE personId = ? AND done = 0 ORDER BY dueAt ASC LIMIT 1")
      .get(personId) as ReminderStatusRow | undefined;
    if (!next) return { lastActivityAt, status: "Keine offenen Erinnerungen" };
    const overdue = Date.parse(next.dueAt) < now.getTime();
    return {
      lastActivityAt,
      status: `${overdue ? "Überfällig" : "Nächste"}: ${next.text} ${fmtTime(next.dueAt)}`,
    };
  }
  if (botId === "reyhan") {
    const today = berlinDate(now.toISOString());
    const plan = getActiveMealPlan(db, today);
    if (plan) {
      const priority: Record<string, number> = { abend: 0, mittag: 1, fruehstueck: 2, snack: 3 };
      const slot = plan.slots
        .filter((item) => item.date === today)
        .sort((a, b) => (priority[a.slot] ?? 4) - (priority[b.slot] ?? 4) || a.position - b.position)[0];
      if (slot) {
        const reality = slot.status === "improvised" || slot.status === "skipped" || slot.status === "ate_out";
        return { lastActivityAt, status: `Heute: ${reality ? slot.actualText ?? slot.title : slot.title}` };
      }
      return { lastActivityAt, status: `Essensplan: ${plan.title}` };
    }
    const menu = currentMenu(db);
    if (!menu) return { lastActivityAt, status: "Kein Wochenmenü" };
    const todayDay = menu.days.find((d) => d.date === today);
    return { lastActivityAt, status: todayDay ? `Heute: ${todayDay.dish}` : `Wochenmenü: ${menu.title}` };
  }
  // lale / suembuel: start of the last answer.
  const lastAnswer = db
    .prepare("SELECT text FROM messages WHERE botId = ? AND personId = ? AND role = 'assistant' ORDER BY rowid DESC LIMIT 1")
    .get(botId, personId) as MessageStatusRow | undefined;
  const text = lastAnswer?.text.trim().replace(/\s+/g, " ") ?? "";
  const status = text ? (text.length > 60 ? `${text.slice(0, 60)}…` : text) : null;
  return { lastActivityAt, status };
}

// ---- Library -------------------------------------------------------------------------

interface LibraryMessageRow {
  id: string;
  botId: string;
  personId: string;
  role: string;
  text: string;
  createdAt: string;
  cards?: string | null;
  steps?: string | null;
  model?: string | null;
  pinned?: number | null;
}

function rowToChatMessage(row: LibraryMessageRow): ChatMessage {
  return {
    id: row.id,
    botId: row.botId as ChatMessage["botId"],
    personId: row.personId,
    role: row.role as ChatRole,
    text: row.text,
    createdAt: row.createdAt,
    cards: parseJson<Card[]>(row.cards, []),
    steps: parseJson<RunStep[]>(row.steps, []),
    model: row.model ?? null,
    pinned: row.pinned === 1,
  };
}

function researchCards(row: LibraryMessageRow): { query: string } | null {
  const cards = parseJson<Card[]>(row.cards, []);
  const research = cards.find((c) => c.type === "research");
  return research && research.type === "research" ? { query: research.query } : null;
}

// ---- registration ---------------------------------------------------------------------

export const registerHousehold: RegisterFeature = (app, deps) => {
  const { db, llm, now } = deps;
  const chatDeps: ChatDeps = { db, llm, now };

  registerPush(app, deps);

  // ---- menus ----
  app.get("/api/menus/current", (c) => {
    const menu = currentMenu(db);
    return menu ? c.json(menu) : c.json(null);
  });

  app.get("/api/menus", (c) => c.json(listMenus(db)));

  // ---- shopping ----
  app.get("/api/shopping/current", (c) => {
    const list = currentList(db);
    return list ? c.json(list) : c.json(null);
  });

  app.get("/api/shopping", (c) => c.json(listLists(db)));

  app.patch("/api/shopping/:listId/items/:itemId", async (c) => {
    const list = getList(db, c.req.param("listId"));
    if (!list) return fail(c, 404, "Liste nicht gefunden.");
    const itemId = c.req.param("itemId");
    const item = list.items.find((i) => i.id === itemId);
    if (!item) return fail(c, 404, "Artikel nicht gefunden.");
    const body = await readJson(c);
    if (!body) return fail(c, 400, "Ungültige Anfrage.");
    const checked = typeof body.checked === "boolean" ? (body.checked ? 1 : 0) : item.checked ? 1 : 0;
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : item.name;
    let qty = item.qty;
    if (body.qty === null) qty = null;
    else if (typeof body.qty === "string" && body.qty.trim()) qty = body.qty.trim();
    db.prepare("UPDATE shopping_items SET checked = ?, name = ?, qty = ? WHERE id = ?").run(
      checked,
      name,
      qty,
      itemId,
    );
    touchList(db, list.id, now().toISOString());
    return c.json(getList(db, list.id)!);
  });

  app.post("/api/shopping/:listId/items", async (c) => {
    const list = getList(db, c.req.param("listId"));
    if (!list) return fail(c, 404, "Liste nicht gefunden.");
    const body = await readJson(c);
    if (!body || typeof body.name !== "string" || !body.name.trim()) {
      return fail(c, 400, "Bitte einen Artikelnamen angeben.");
    }
    const input: ShoppingItemInput = {
      name: body.name.trim(),
      qty: typeof body.qty === "string" && body.qty.trim() ? body.qty.trim() : null,
      category: typeof body.category === "string" && body.category.trim() ? body.category.trim() : "Sonstiges",
    };
    addItemsToList(db, list.id, [input], c.get("person").id, now().toISOString());
    return c.json(getList(db, list.id)!);
  });

  app.delete("/api/shopping/:listId/items/:itemId", (c) => {
    const list = getList(db, c.req.param("listId"));
    if (!list) return fail(c, 404, "Liste nicht gefunden.");
    const res = db.prepare("DELETE FROM shopping_items WHERE id = ? AND listId = ?").run(
      c.req.param("itemId"),
      list.id,
    );
    if (!res.changes) return fail(c, 404, "Artikel nicht gefunden.");
    touchList(db, list.id, now().toISOString());
    return c.json(getList(db, list.id)!);
  });

  // ---- inbox ----
  app.get("/api/inbox", (c) => {
    const me = c.get("person");
    generateInboxItems(db, now());
    return c.json(listInbox(db, me.id, now()));
  });

  app.post("/api/inbox/:id/resolve", async (c) => {
    const me = c.get("person");
    const row = getInboxRow(db, c.req.param("id"));
    if (!row) return fail(c, 404, "Nicht gefunden.");
    if (row.personId !== me.id) return fail(c, 403, "Das entscheidet eine andere Person.");
    const item = rowToInboxItem(row);
    if (item.resolvedAt) return c.json(item);
    const body = await readJson(c);
    const action = typeof body?.action === "string" ? body.action.trim() : "";
    if (!action) return fail(c, 400, "Bitte eine Aktion angeben.");
    const payload = parseJson<Record<string, unknown>>(row.payload, {});
    const nowIso = now().toISOString();

    if (item.kind === "approve_list" && action === "approve") {
      const listId = typeof payload.listId === "string" ? payload.listId : null;
      if (listId) {
        db.prepare("UPDATE shopping_lists SET approvedBy = ? WHERE id = ?").run(me.id, listId);
      }
    } else if (item.kind === "overdue") {
      const reminderId = typeof payload.reminderId === "string" ? payload.reminderId : null;
      if (reminderId) {
        if (action === "done") {
          db.prepare("UPDATE reminders SET done = 1 WHERE id = ? AND personId = ?").run(reminderId, me.id);
        } else {
          const days = action === "week" ? 7 : action === "snooze" ? 0 : null;
          if (days !== null) {
            const r = db.prepare("SELECT dueAt FROM reminders WHERE id = ? AND personId = ?").get(reminderId, me.id) as
              | { dueAt: string }
              | undefined;
            if (r) {
              const ms = Date.parse(r.dueAt) + (days === 7 ? 7 * 86_400_000 : 3_600_000);
              db.prepare("UPDATE reminders SET dueAt = ? WHERE id = ?").run(new Date(ms).toISOString(), reminderId);
            }
          }
        }
      }
    } else if (item.kind === "question") {
      // The chosen answer is posted into that bot's thread; the bot replies via runChat.
      const options =
        typeof payload.options === "object" && payload.options !== null
          ? (payload.options as Record<string, string>)
          : {};
      const answer = options[action] ?? (typeof payload.answer === "string" ? payload.answer : action);
      const person = getPerson(db, item.personId);
      const bot = botById(item.botId);
      if (person && bot && bot.kind === "chat" && bot.status === "live") {
        try {
          await runChat(chatDeps, bot, person, answer, () => {});
        } catch {
          /* the item still resolves; the thread just misses the exchange */
        }
      }
      // TODO(S1): if runChat's signature changes, adapt this call.
    } else if (item.kind === "nudge" && action === "ask") {
      const target = typeof payload.target === "string" ? payload.target : item.personId;
      await notifyPerson(db, target as PersonId, {
        title: "Nar",
        body: "Wie war dein Tag? Was hast du gegessen?",
        url: "/nar",
      });
    }

    db.prepare("UPDATE inbox SET resolvedAt = ?, resolution = ? WHERE id = ?").run(nowIso, action, item.id);
    return c.json(rowToInboxItem(getInboxRow(db, item.id)!));
  });

  // ---- library ----
  app.get("/api/library", (c) => {
    const me = c.get("person");
    const entries: LibraryEntry[] = [];
    for (const menu of listMenus(db)) {
      entries.push({
        id: menu.id,
        kind: "menu",
        botId: "reyhan",
        title: menu.title,
        subtitle: menu.subtitle,
        createdAt: menu.createdAt,
      });
    }
    for (const list of listLists(db)) {
      const row = db.prepare("SELECT botId FROM shopping_lists WHERE id = ?").get(list.id) as { botId: string } | undefined;
      entries.push({
        id: list.id,
        kind: "shopping",
        botId: (row?.botId as LibraryEntry["botId"]) ?? "reyhan",
        title: list.title,
        subtitle: `${list.items.length} Artikel`,
        createdAt: list.createdAt,
      });
    }
    if (hasColumn(db, "messages", "cards")) {
      const rows = db
        .prepare("SELECT * FROM messages WHERE personId = ? AND role = 'assistant' ORDER BY rowid DESC LIMIT 200")
        .all(me.id) as LibraryMessageRow[];
      for (const row of rows) {
        const research = researchCards(row);
        if (!research) continue;
        entries.push({
          id: row.id,
          kind: "research",
          botId: row.botId as LibraryEntry["botId"],
          title: row.text.slice(0, 80),
          subtitle: research.query,
          createdAt: row.createdAt,
        });
      }
    }
    entries.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return c.json(entries);
  });

  app.get("/api/library/research/:messageId", (c) => {
    const me = c.get("person");
    if (!hasColumn(db, "messages", "cards")) return fail(c, 404, "Nicht gefunden.");
    const row = db
      .prepare("SELECT * FROM messages WHERE id = ? AND personId = ?")
      .get(c.req.param("messageId"), me.id) as LibraryMessageRow | undefined;
    if (!row || row.role !== "assistant" || !researchCards(row)) return fail(c, 404, "Nicht gefunden.");
    return c.json(rowToChatMessage(row));
  });

  // ---- bot status ----
  app.get("/api/bots/status", (c) => {
    const me = c.get("person");
    const out: BotStatus[] = BOTS.map((bot) => {
      if (bot.status === "soon") return { botId: bot.id, lastActivityAt: null, status: null };
      const { lastActivityAt, status } = botStatusLine(db, bot.id, me.id, now());
      return { botId: bot.id, lastActivityAt, status };
    });
    return c.json(out);
  });
};
