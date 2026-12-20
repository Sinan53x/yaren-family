import {
  TIME_ZONE,
  type BotId,
  type Card,
  type InboxAction,
  type InboxItem,
  type InboxKind,
  type MenuDay,
  type MenuDayTag,
  type PersonId,
  type ShoppingItem,
  type ShoppingList,
  type WeekMenu,
} from "../../shared/types";
import { wallToIso } from "../../shared/nar-parse";
import { randomId, type Db } from "../db";
import { berlinDate } from "../slot";
import type { BotTool, ToolResult } from "./types";

// ---- Berlin wall-clock helpers ------------------------------------------------

const wallFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

interface Wall {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

/** Wall-clock parts of an instant (ms or ISO) in Europe/Berlin. */
export function berlinWall(isoOrMs: string | number): Wall {
  const ms = typeof isoOrMs === "string" ? Date.parse(isoOrMs) : isoOrMs;
  const p: Partial<Record<string, string>> = {};
  for (const part of wallFmt.formatToParts(new Date(ms))) p[part.type] = part.value;
  const h = Number(p.hour ?? 0);
  return {
    y: Number(p.year ?? 0),
    mo: Number(p.month ?? 1),
    d: Number(p.day ?? 1),
    h: h === 24 ? 0 : h,
    mi: Number(p.minute ?? 0),
    s: Number(p.second ?? 0),
  };
}

/** "HH:mm" in Europe/Berlin. */
export function fmtTime(iso: string): string {
  const w = berlinWall(iso);
  return `${String(w.h).padStart(2, "0")}:${String(w.mi).padStart(2, "0")}`;
}

const WEEKDAYS_SHORT = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const MONTHS_SHORT = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];

function weekdayIndex(y: number, mo: number, d: number): number {
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

/** Adds whole days to an ISO instant, keeping the Berlin wall time (DST-safe). */
export function addDaysIso(iso: string, days: number): string {
  const w = berlinWall(iso);
  const t = new Date(Date.UTC(w.y, w.mo - 1, w.d + days));
  return wallToIso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), w.h, w.mi, w.s);
}

/** Short German "when": "heute, 18:00", "gestern, 09:00", "morgen, 08:00", else "Fr, 20. Nov., 18:00". */
export function fmtWhen(iso: string, now: Date): string {
  const w = berlinWall(iso);
  const n = berlinWall(now.getTime());
  const dayMs = 86_400_000;
  const diff = Math.round((Date.UTC(w.y, w.mo - 1, w.d) - Date.UTC(n.y, n.mo - 1, n.d)) / dayMs);
  const time = `${String(w.h).padStart(2, "0")}:${String(w.mi).padStart(2, "0")}`;
  if (diff === 0) return `heute, ${time}`;
  if (diff === -1) return `gestern, ${time}`;
  if (diff === 1) return `morgen, ${time}`;
  const wd = WEEKDAYS_SHORT[weekdayIndex(w.y, w.mo, w.d)]!;
  return `${wd}, ${w.d}. ${MONTHS_SHORT[w.mo - 1]}, ${time}`;
}

// ---- Menus ---------------------------------------------------------------------

export interface MenuRow {
  id: string;
  title: string;
  subtitle: string;
  days: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

const MENU_TAGS = new Set<MenuDayTag>(["vorgekocht", "heute", "kochtag"]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function rowToMenu(row: MenuRow): WeekMenu {
  let raw: unknown = [];
  try {
    raw = JSON.parse(row.days);
  } catch {
    /* keep empty */
  }
  const days: MenuDay[] = (Array.isArray(raw) ? raw : [])
    .map((d): MenuDay | null => {
      if (typeof d !== "object" || d === null) return null;
      const o = d as Record<string, unknown>;
      if (typeof o.date !== "string" || typeof o.dish !== "string" || !o.dish.trim()) return null;
      const tags = Array.isArray(o.tags) ? o.tags.filter((t): t is MenuDayTag => typeof t === "string" && MENU_TAGS.has(t as MenuDayTag)) : [];
      return {
        date: o.date,
        weekday: typeof o.weekday === "string" && o.weekday.trim() ? o.weekday.trim().slice(0, 2) : weekdayShort(o.date),
        dish: o.dish.trim(),
        time: typeof o.time === "string" && o.time.trim() ? o.time.trim() : null,
        tags,
        note: typeof o.note === "string" && o.note.trim() ? o.note.trim() : null,
      };
    })
    .filter((d): d is MenuDay => d !== null);
  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    days,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** "Mo"-style weekday for a YYYY-MM-DD date, in Europe/Berlin. */
export function weekdayShort(date: string): string {
  if (!DATE_RE.test(date)) return "";
  const fmt = new Intl.DateTimeFormat("de-DE", { timeZone: TIME_ZONE, weekday: "short" });
  return fmt.format(new Date(`${date}T12:00:00Z`)).replace(".", "").slice(0, 2);
}

export function listMenus(db: Db): WeekMenu[] {
  const rows = db.prepare("SELECT * FROM menus ORDER BY createdAt DESC, rowid DESC").all() as MenuRow[];
  return rows.map(rowToMenu);
}

export function getMenu(db: Db, id: string): WeekMenu | null {
  const row = db.prepare("SELECT * FROM menus WHERE id = ?").get(id) as MenuRow | undefined;
  return row ? rowToMenu(row) : null;
}

export function currentMenu(db: Db): WeekMenu | null {
  const row = db.prepare("SELECT * FROM menus ORDER BY createdAt DESC, rowid DESC LIMIT 1").get() as MenuRow | undefined;
  return row ? rowToMenu(row) : null;
}

export function insertMenu(
  db: Db,
  input: { title: string; subtitle: string; days: MenuDay[]; createdBy: PersonId },
  nowIso: string,
): WeekMenu {
  const id = randomId();
  db.prepare(
    "INSERT INTO menus (id, title, subtitle, days, createdBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(id, input.title, input.subtitle, JSON.stringify(input.days), input.createdBy, nowIso, nowIso);
  return getMenu(db, id)!;
}

// ---- Shopping lists -------------------------------------------------------------

export interface ShoppingItemRow {
  id: string;
  listId: string;
  name: string;
  qty: string | null;
  category: string;
  checked: number;
  addedBy: string;
  createdAt: string;
  origin?: string | null;
  normalizedName?: string | null;
  sourceLabel?: string | null;
}

export interface ShoppingListRow {
  id: string;
  title: string;
  botId: string;
  approvedBy: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export function rowToShoppingItem(row: ShoppingItemRow): ShoppingItem {
  return {
    id: row.id,
    name: row.name,
    qty: row.qty,
    category: row.category,
    checked: row.checked === 1,
    addedBy: row.addedBy as BotId | PersonId,
    origin: row.origin === "plan" ? "plan" : "manual",
    sourceLabel: typeof row.sourceLabel === "string" ? row.sourceLabel : null,
  };
}

export function itemsOfList(db: Db, listId: string): ShoppingItem[] {
  const rows = db
    .prepare("SELECT * FROM shopping_items WHERE listId = ? ORDER BY rowid ASC")
    .all(listId) as ShoppingItemRow[];
  return rows.map(rowToShoppingItem);
}

export function rowToList(row: ShoppingListRow, items?: ShoppingItem[]): ShoppingList {
  return {
    id: row.id,
    title: row.title,
    items: items ?? [],
    approvedBy: (row.approvedBy as PersonId | null) ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function listRowToList(db: Db, row: ShoppingListRow): ShoppingList {
  return rowToList(row, itemsOfList(db, row.id));
}

export function getList(db: Db, id: string): ShoppingList | null {
  const row = db.prepare("SELECT * FROM shopping_lists WHERE id = ?").get(id) as ShoppingListRow | undefined;
  return row ? listRowToList(db, row) : null;
}

export function currentList(db: Db): ShoppingList | null {
  const row = db
    .prepare("SELECT * FROM shopping_lists ORDER BY createdAt DESC, rowid DESC LIMIT 1")
    .get() as ShoppingListRow | undefined;
  return row ? listRowToList(db, row) : null;
}

export function listLists(db: Db): ShoppingList[] {
  const rows = db
    .prepare("SELECT * FROM shopping_lists ORDER BY createdAt DESC, rowid DESC")
    .all() as ShoppingListRow[];
  return rows.map((r) => listRowToList(db, r));
}

export function touchList(db: Db, listId: string, nowIso: string): void {
  db.prepare("UPDATE shopping_lists SET updatedAt = ? WHERE id = ?").run(nowIso, listId);
}

export interface ShoppingItemInput {
  name: string;
  qty?: string | null;
  category?: string;
}

/** Validates raw tool/route input into clean item inputs. Returns null on malformed shape. */
export function parseItemInputs(raw: unknown): ShoppingItemInput[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ShoppingItemInput[] = [];
  for (const it of raw) {
    if (typeof it !== "object" || it === null) return null;
    const o = it as Record<string, unknown>;
    if (typeof o.name !== "string" || !o.name.trim()) return null;
    out.push({
      name: o.name.trim(),
      qty: typeof o.qty === "string" && o.qty.trim() ? o.qty.trim() : null,
      category: typeof o.category === "string" && o.category.trim() ? o.category.trim() : "Sonstiges",
    });
  }
  return out;
}

/** Inserts items, skipping names already on the list (case-insensitive). Returns how many were added. */
export function addItemsToList(
  db: Db,
  listId: string,
  inputs: ShoppingItemInput[],
  addedBy: BotId | PersonId,
  nowIso: string,
): number {
  const existing = new Set(
    (db.prepare("SELECT name FROM shopping_items WHERE listId = ?").all(listId) as { name: string }[]).map((r) =>
      r.name.trim().toLowerCase(),
    ),
  );
  const insert = db.prepare(
    "INSERT INTO shopping_items (id, listId, name, qty, category, checked, addedBy, createdAt) VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
  );
  let added = 0;
  for (const input of inputs) {
    const key = input.name.toLowerCase();
    if (existing.has(key)) continue;
    existing.add(key);
    insert.run(randomId(), listId, input.name, input.qty ?? null, input.category ?? "Sonstiges", addedBy, nowIso);
    added++;
  }
  if (added) touchList(db, listId, nowIso);
  return added;
}

export function insertList(
  db: Db,
  input: { title: string; botId: BotId; createdBy: PersonId; approvedBy?: PersonId | null; items?: ShoppingItemInput[] },
  nowIso: string,
): ShoppingList {
  const id = randomId();
  db.prepare(
    "INSERT INTO shopping_lists (id, title, botId, approvedBy, createdBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(id, input.title, input.botId, input.approvedBy ?? null, input.createdBy, nowIso, nowIso);
  if (input.items?.length) addItemsToList(db, id, input.items, input.botId, nowIso);
  return getList(db, id)!;
}

// ---- Inbox -----------------------------------------------------------------------

export interface InboxRow {
  id: string;
  personId: string;
  botId: string;
  kind: string;
  title: string;
  body: string;
  card: string | null;
  actions: string;
  payload: string;
  dedupe: string | null;
  pushedAt: string | null;
  createdAt: string;
  resolvedAt: string | null;
  resolution: string | null;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function rowToInboxItem(row: InboxRow): InboxItem {
  return {
    id: row.id,
    personId: row.personId,
    botId: row.botId as BotId,
    kind: row.kind as InboxKind,
    title: row.title,
    body: row.body,
    card: parseJson<Card | null>(row.card, null),
    actions: parseJson<InboxAction[]>(row.actions, []),
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
    resolution: row.resolution,
  };
}

export interface InboxInsert {
  personId: PersonId;
  botId: BotId;
  kind: InboxKind;
  title: string;
  body: string;
  card?: Card | null;
  actions: InboxAction[];
  /** Kind-specific references (listId, reminderId, target, options, …). */
  payload?: Record<string, unknown>;
  /** When set, at most one inbox row per dedupe key is ever created. */
  dedupe?: string;
}

/** Creates an inbox item; returns null when the dedupe key already exists. */
export function createInboxItem(db: Db, input: InboxInsert, nowIso: string): InboxItem | null {
  if (input.dedupe) {
    const clash = db.prepare("SELECT 1 FROM inbox WHERE dedupe = ?").get(input.dedupe);
    if (clash) return null;
  }
  const id = randomId();
  db.prepare(
    `INSERT INTO inbox (id, personId, botId, kind, title, body, card, actions, payload, dedupe, pushedAt, createdAt, resolvedAt, resolution)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL)`,
  ).run(
    id,
    input.personId,
    input.botId,
    input.kind,
    input.title,
    input.body,
    input.card ? JSON.stringify(input.card) : null,
    JSON.stringify(input.actions),
    JSON.stringify(input.payload ?? {}),
    input.dedupe ?? null,
    nowIso,
  );
  const row = db.prepare("SELECT * FROM inbox WHERE id = ?").get(id) as InboxRow;
  return rowToInboxItem(row);
}

export function getInboxRow(db: Db, id: string): InboxRow | undefined {
  return db.prepare("SELECT * FROM inbox WHERE id = ?").get(id) as InboxRow | undefined;
}

/** Mine, unresolved first (newest first), then resolved items from the last 7 days. */
export function listInbox(db: Db, personId: PersonId, now: Date): InboxItem[] {
  const unresolved = db
    .prepare("SELECT * FROM inbox WHERE personId = ? AND resolvedAt IS NULL ORDER BY createdAt DESC")
    .all(personId) as InboxRow[];
  const cutoff = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const resolved = db
    .prepare(
      "SELECT * FROM inbox WHERE personId = ? AND resolvedAt IS NOT NULL AND resolvedAt >= ? ORDER BY resolvedAt DESC",
    )
    .all(personId, cutoff) as InboxRow[];
  return [...unresolved, ...resolved].map(rowToInboxItem);
}

// ---- Inbox generation (scheduler + GET /api/inbox) ---------------------------------

interface PersonLite {
  id: string;
  name: string;
  role: string;
  simpleMode: number;
}

function allPeople(db: Db): PersonLite[] {
  return db.prepare("SELECT id, name, role, simpleMode FROM people ORDER BY rowid ASC").all() as PersonLite[];
}

/** The person who should approve/decide instead of `creator`: prefer the opposite role, else anyone else. */
export function counterpartOf(db: Db, creatorId: PersonId): PersonLite | null {
  const me = allPeople(db).find((p) => p.id === creatorId);
  const others = allPeople(db).filter((p) => p.id !== creatorId);
  if (!others.length) return null;
  return others.find((p) => me && p.role !== me.role) ?? others[0]!;
}

interface ReminderLite {
  id: string;
  personId: string;
  text: string;
  dueAt: string;
  done: number;
}

const NUDGE_GAP_MS = 3 * 3_600_000;

/** Creates overdue-reminder and Nar-nudge inbox items. Idempotent via dedupe keys. */
export function generateInboxItems(db: Db, now: Date): void {
  const nowIso = now.toISOString();
  const nowMs = now.getTime();

  // Overdue reminders: past due by more than one hour and not done.
  const reminders = db
    .prepare("SELECT id, personId, text, dueAt, done FROM reminders WHERE done = 0")
    .all() as ReminderLite[];
  for (const r of reminders) {
    const dueMs = Date.parse(r.dueAt);
    if (Number.isNaN(dueMs) || nowMs - dueMs <= 3_600_000) continue;
    createInboxItem(
      db,
      {
        personId: r.personId as PersonId,
        botId: "papatya",
        kind: "overdue",
        title: r.text,
        body: `Fällig seit ${fmtWhen(r.dueAt, now)} — noch nicht erledigt?`,
        actions: [
          { id: "done", label: "Erledigt", style: "primary" },
          { id: "snooze", label: "+1 Std", style: "soft" },
          { id: "week", label: "Auf nächste Woche", style: "ghost" },
        ],
        payload: { reminderId: r.id },
        dedupe: `overdue:${r.id}`,
      },
      nowIso,
    );
  }

  // Nar nudges for simpleMode people: no meal in the last 3 h, once per day per slot.
  const w = berlinWall(nowMs);
  const minutes = w.h * 60 + w.mi;
  const slot = minutes >= 19 * 60 + 30 ? "abend" : minutes >= 14 * 60 ? "mittag" : null;
  if (slot) {
    const people = allPeople(db);
    const decider = people.find((p) => p.role === "admin") ?? null;
    for (const p of people) {
      if (!p.simpleMode) continue;
      const last = db
        .prepare("SELECT eatenAt FROM meals WHERE personId = ? AND deletedAt IS NULL ORDER BY eatenAt DESC LIMIT 1")
        .get(p.id) as { eatenAt: string } | undefined;
      if (last && nowMs - Date.parse(last.eatenAt) <= NUDGE_GAP_MS) continue;
      const target = decider && decider.id !== p.id ? decider : p;
      const mealWord = slot === "abend" ? "Abendessen" : "Mittagessen";
      const lastText = last ? `aß zuletzt um ${fmtTime(last.eatenAt)}` : "hat noch nichts gegessen";
      createInboxItem(
        db,
        {
          personId: target.id as PersonId,
          botId: "nar",
          kind: "nudge",
          title: `${mealWord} noch nicht eingetragen`,
          body: `${p.name} ${lastText} — es ist ${fmtTime(now.toISOString())}.`,
          actions: [
            { id: "ask", label: `${p.name} fragen`, style: "primary" },
            { id: "later", label: "Später", style: "ghost" },
          ],
          payload: { target: p.id, slot },
          dedupe: `nudge:${p.id}:${berlinDate(nowIso)}:${slot}`,
        },
        nowIso,
      );
    }
  }
}

// ---- Reyhan / Lale tools ------------------------------------------------------------

function ok(result: unknown, summary: string): ToolResult {
  return { result, summary };
}

function fail(message: string): ToolResult {
  return { result: { error: message }, summary: message };
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function parseMenuDays(raw: unknown): MenuDay[] | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  const days: MenuDay[] = [];
  for (const d of raw) {
    if (typeof d !== "object" || d === null) return null;
    const o = d as Record<string, unknown>;
    const date = str(o.date);
    const dish = str(o.dish);
    if (!DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`)) || !dish) return null;
    days.push({
      date,
      weekday: str(o.weekday).slice(0, 2) || weekdayShort(date),
      dish,
      time: str(o.time) || null,
      tags: Array.isArray(o.tags) ? o.tags.filter((t): t is MenuDayTag => typeof t === "string" && MENU_TAGS.has(t as MenuDayTag)) : [],
      note: str(o.note) || null,
    });
  }
  return days;
}

const saveWeekMenuTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "save_week_menu",
      description: "Speichert den Wochenplan (Abendessen pro Tag) und zeigt ihn als Karte.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "z. B. „16.–22. November“" },
          subtitle: { type: "string", description: "z. B. „7 Abendessen · ohne Schärfe · Kochtag Sonntag“" },
          days: {
            type: "array",
            description: "Ein Eintrag pro Tag",
            items: {
              type: "object",
              properties: {
                date: { type: "string", description: "YYYY-MM-DD" },
                dish: { type: "string" },
                time: { type: "string", description: "z. B. „18:30“" },
                tags: { type: "array", items: { type: "string", enum: ["vorgekocht", "heute", "kochtag"] } },
                note: { type: "string" },
              },
              required: ["date", "dish"],
            },
          },
        },
        required: ["title", "days"],
      },
    },
  },
  label: "Wochenmenü speichern",
  async run(args, ctx) {
    const title = str(args.title);
    const days = parseMenuDays(args.days);
    if (!title) return fail("title fehlt.");
    if (!days) return fail("days muss eine Liste mit date und dish enthalten.");
    const subtitle = str(args.subtitle);
    const nowIso = ctx.now().toISOString();
    let menu: WeekMenu | null = null;
    try {
      const { createMealPlan } = await import("./reyhan");
      const dates = days.map((day) => day.date).sort();
      const plan = createMealPlan(ctx.db, ctx.person.id, {
        title,
        subtitle,
        startDate: dates[0]!,
        endDate: dates.at(-1) ?? null,
        slots: days.map((day) => ({
          date: day.date,
          title: day.dish,
          time: day.time,
          note: day.note,
          tags: day.tags.filter((tag) => tag !== "heute"),
        })),
      });
      const menuId = `reyhan-plan-${plan.id}`;
      ctx.db.prepare("UPDATE menus SET days = ?, createdAt = ?, updatedAt = ? WHERE id = ?").run(
        JSON.stringify(days),
        nowIso,
        nowIso,
        menuId,
      );
      menu = getMenu(ctx.db, menuId);
    } catch {
      menu = null;
    }
    if (!menu) {
      menu = insertMenu(ctx.db, { title, subtitle, days, createdBy: ctx.person.id }, nowIso);
    }
    const card: Card = { type: "menu", menu };
    ctx.emitCard(card);
    return ok({ id: menu.id, title: menu.title, days: menu.days.length }, `Wochenmenü „${title}“ mit ${days.length} Tagen gespeichert`);
  },
};

const saveShoppingListTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "save_shopping_list",
      description: "Legt eine neue Einkaufsliste an, zeigt sie als Karte und bittet die andere Person um Freigabe.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "z. B. „Einkaufsliste KW 47“" },
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                qty: { type: "string", description: "z. B. „500 g“" },
                category: { type: "string", description: "z. B. „Gemüse“, „Milchprodukte“, „Vorrat“" },
              },
              required: ["name"],
            },
          },
        },
        required: ["title", "items"],
      },
    },
  },
  label: "Einkaufsliste anlegen",
  async run(args, ctx) {
    const title = str(args.title) || "Einkaufsliste";
    const items = parseItemInputs(args.items);
    if (!items?.length) return fail("items muss mindestens einen Eintrag mit name enthalten.");
    const nowIso = ctx.now().toISOString();
    const counterpart = counterpartOf(ctx.db, ctx.person.id);
    const list = insertList(
      ctx.db,
      {
        title,
        botId: ctx.botId,
        createdBy: ctx.person.id,
        approvedBy: counterpart ? null : ctx.person.id,
        items,
      },
      nowIso,
    );
    const card: Card = { type: "shopping", list };
    ctx.emitCard(card);
    if (counterpart) {
      createInboxItem(
        ctx.db,
        {
          personId: counterpart.id as PersonId,
          botId: ctx.botId,
          kind: "approve_list",
          title: "Einkaufsliste freigeben?",
          body: `${items.length} Artikel · ${ctx.person.name} hat sie erstellt.`,
          card,
          actions: [
            { id: "approve", label: "Freigeben", style: "primary" },
            { id: "later", label: "Später", style: "ghost" },
          ],
          payload: { listId: list.id },
          dedupe: `approve_list:${list.id}`,
        },
        nowIso,
      );
    }
    return ok(
      { id: list.id, title: list.title, items: list.items.length, approvalRequestedFrom: counterpart?.id ?? null },
      `Einkaufsliste „${title}“ mit ${list.items.length} Artikeln angelegt`,
    );
  },
};

const addShoppingItemsTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "add_shopping_items",
      description: "Fügt Artikel zur aktuellen Einkaufsliste hinzu (lege eine an, wenn es noch keine gibt).",
      parameters: {
        type: "object",
        properties: {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                qty: { type: "string" },
                category: { type: "string" },
              },
              required: ["name"],
            },
          },
        },
        required: ["items"],
      },
    },
  },
  label: "Artikel zur Einkaufsliste",
  async run(args, ctx) {
    const items = parseItemInputs(args.items);
    if (!items?.length) return fail("items muss mindestens einen Eintrag mit name enthalten.");
    const nowIso = ctx.now().toISOString();
    let list = currentList(ctx.db);
    if (!list) {
      list = insertList(
        ctx.db,
        { title: "Einkaufsliste", botId: ctx.botId, createdBy: ctx.person.id, approvedBy: ctx.person.id },
        nowIso,
      );
    }
    const added = addItemsToList(ctx.db, list.id, items, ctx.botId, nowIso);
    const fresh = getList(ctx.db, list.id)!;
    ctx.emitCard({ type: "shopping", list: fresh });
    return ok(
      { id: fresh.id, added, total: fresh.items.length },
      added ? `${added} Artikel zu „${fresh.title}“ hinzugefügt` : `Alle Artikel sind schon auf „${fresh.title}“`,
    );
  },
};

const getCurrentMenuTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "get_current_menu",
      description: "Liefert den aktuell gespeicherten Wochenplan (oder null).",
      parameters: { type: "object", properties: {} },
    },
  },
  label: "Wochenmenü lesen",
  async run(_args, ctx) {
    const menu = currentMenu(ctx.db);
    if (!menu) return ok({ menu: null }, "Noch kein Wochenmenü gespeichert");
    return ok({ menu }, `Wochenmenü „${menu.title}“ gelesen`);
  },
};

const getCurrentShoppingListTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "get_current_shopping_list",
      description: "Liefert die aktuelle Einkaufsliste (oder null).",
      parameters: { type: "object", properties: {} },
    },
  },
  label: "Einkaufsliste lesen",
  async run(_args, ctx) {
    const list = currentList(ctx.db);
    if (!list) return ok({ list: null }, "Noch keine Einkaufsliste");
    return ok({ list }, `Einkaufsliste „${list.title}“ mit ${list.items.length} Artikeln gelesen`);
  },
};

export const REYHAN_TOOLS: BotTool[] = [
  saveWeekMenuTool,
  saveShoppingListTool,
  addShoppingItemsTool,
  getCurrentMenuTool,
  getCurrentShoppingListTool,
];

/** Lale's only tool: add items to the shopping list (S1 wires it into BOT_TOOLS.lale). */
export const SHOPPING_ADD_TOOL: BotTool = addShoppingItemsTool;
