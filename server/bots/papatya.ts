import { wallToIso } from "../../shared/nar-parse";
import type { Reminder, RemindersCard } from "../../shared/types";
import { randomId, type Db } from "../db";
import type { LlmToolCall } from "../llm";
import type { BotTool, ToolContext, ToolResult } from "../features/types";
import { fmtWhen } from "../features/household-tools";
import { listAppleCalendar, syncSoon } from "../features/apple-sync";
import { listICloudCalendar, syncICloudSoon } from "../features/connections";

interface ReminderRow {
  id: string;
  personId: string;
  category: string | null;
  text: string;
  dueAt: string;
  repeat: string | null;
  done: number;
  kind: string | null;
  endAt: string | null;
  lastFiredAt: string | null;
  createdAt: string;
  updatedAt: string | null;
}

export function rowToReminder(row: ReminderRow): Reminder {
  return {
    id: row.id,
    personId: row.personId,
    category: row.category ?? "Allgemein",
    text: row.text,
    dueAt: row.dueAt,
    repeat: row.repeat === "daily" || row.repeat === "weekly" ? row.repeat : null,
    kind: row.kind === "event" ? "event" : "reminder",
    endAt: row.endAt ?? null,
    done: row.done === 1,
    createdAt: row.createdAt,
  };
}

export function listReminders(db: Db, personId: string): Reminder[] {
  const rows = db
    .prepare("SELECT * FROM reminders WHERE personId = ? ORDER BY done ASC, dueAt ASC")
    .all(personId) as ReminderRow[];
  return rows.map(rowToReminder);
}

/** Accepts ISO with offset, or a naive "YYYY-MM-DD[T ]HH:mm" read as Berlin wall time. */
export function parseDueAt(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    return Number.isNaN(new Date(s).getTime()) ? null : s;
  }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  return wallToIso(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
}

function parseRangeBound(raw: unknown, endOfDay: boolean): string | null {
  const value = str(raw);
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year = 0, month = 0, day = 0] = value.split("-").map(Number);
    return wallToIso(year, month, day, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0);
  }
  return parseDueAt(value);
}

// ---- German "when" for the reminders card -----------------------------------------
// fmtWhen comes from features/household-tools ("heute, 09:00" / "Fr, 20. Nov., 10:15").

/** The reminders card: groups by category, ordered by each group's soonest due time. */
export function remindersCard(
  db: Db,
  personId: string,
  now: Date,
  opts: { title?: string; changed?: RemindersCard["changed"] } = {},
): RemindersCard {
  const all = listReminders(db, personId);
  const nowMs = now.getTime();
  const overdue = all.filter((r) => !r.done && Date.parse(r.dueAt) < nowMs).length;
  const done = all.filter((r) => r.done).length;
  const groups = new Map<string, Reminder[]>();
  for (const r of all) {
    const label = r.category || "Allgemein";
    const list = groups.get(label) ?? [];
    list.push(r);
    groups.set(label, list);
  }
  const ordered = [...groups.entries()]
    .map(([label, reminders]) => ({
      label,
      reminders: [...reminders].sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt)),
    }))
    .sort((a, b) => Date.parse(a.reminders[0]!.dueAt) - Date.parse(b.reminders[0]!.dueAt));
  const parts = [`${all.length} Erinnerungen`];
  if (overdue) parts.push(`${overdue} überfällig`);
  if (done) parts.push(`${done} erledigt`);
  return {
    type: "reminders",
    title: opts.title ?? "Erinnerungen",
    summary: parts.join(" · "),
    groups: ordered,
    changed: opts.changed ?? [],
  };
}

// ---- tools ---------------------------------------------------------------------------

function ok(result: unknown, summary: string): ToolResult {
  return { result, summary };
}

function fail(message: string): ToolResult {
  return { result: { error: message }, summary: message };
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function reminderOf(db: Db, id: string): ReminderRow | undefined {
  return db.prepare("SELECT * FROM reminders WHERE id = ?").get(id) as ReminderRow | undefined;
}

function ownReminder(db: Db, id: string, personId: string): ReminderRow | undefined {
  const row = reminderOf(db, id);
  return row && row.personId === personId ? row : undefined;
}

const createReminderTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "create_reminder",
      description: "Legt eine neue Erinnerung für die Person an.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Worum geht es, z. B. „Tabletten nehmen“" },
          dueAt: {
            type: "string",
            description: "Zeitpunkt als ISO 8601 mit Europe/Berlin-Offset, z. B. 2026-11-22T08:00:00+01:00",
          },
          repeat: { type: "string", enum: ["daily", "weekly"], description: "Optional: wie oft sich die Erinnerung wiederholt" },
          kind: { type: "string", enum: ["reminder", "event"], description: "Optional: reminder für Erinnerungen, event für Termine im Kalender" },
          endAt: { type: "string", description: "Ende als ISO 8601 mit Europe/Berlin-Offset, nötig bei kind=event" },
          category: { type: "string", description: "Gruppierung, z. B. „Familie“, „Arzt“, „Haushalt“ (Standard: Allgemein)" },
        },
        required: ["text", "dueAt"],
      },
    },
  },
  label: "Erinnerung anlegen",
  async run(args, ctx) {
    const text = str(args.text);
    const dueAt = parseDueAt(args.dueAt);
    if (!text) return fail("text fehlt.");
    if (!dueAt) return fail("dueAt (ISO mit Offset) ist nötig.");
    const kind = args.kind === "event" ? "event" : "reminder";
    const endAt = kind === "event" ? parseDueAt(args.endAt) : null;
    if (kind === "event" && !endAt) return fail("endAt (ISO mit Offset) ist für Termine nötig.");
    if (endAt && Date.parse(endAt) <= Date.parse(dueAt)) return fail("endAt muss nach dueAt liegen.");
    const repeat = kind === "reminder" && (args.repeat === "daily" || args.repeat === "weekly") ? args.repeat : null;
    const category = str(args.category) || "Allgemein";
    const createdAt = ctx.now().toISOString();
    const id = randomId();
    ctx.db
      .prepare(
        "INSERT INTO reminders (id, personId, category, text, dueAt, repeat, done, kind, endAt, updatedAt, lastFiredAt, createdAt) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ?)",
      )
      .run(id, ctx.person.id, category, text, dueAt, repeat, kind, endAt, createdAt, createdAt);
    syncSoon(ctx.db, ctx.now);
    syncICloudSoon(ctx.db, ctx.person.id, ctx.now);
    const reminder = rowToReminder(reminderOf(ctx.db, id)!);
    const when = fmtWhen(dueAt, ctx.now());
    return ok(reminder, `„${text}“ am ${when} angelegt`);
  },
};

const listRemindersTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "list_reminders",
      description: "Listet die Erinnerungen der Person auf, gruppiert nach Kategorie.",
      parameters: { type: "object", properties: {} },
    },
  },
  label: "Erinnerungen auflisten",
  async run(_args, ctx) {
    const card = remindersCard(ctx.db, ctx.person.id, ctx.now());
    ctx.emitCard(card);
    return ok({ reminders: card.groups.flatMap((g) => g.reminders), summary: card.summary }, card.summary);
  },
};

const completeReminderTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "complete_reminder",
      description: "Markiert eine Erinnerung als erledigt.",
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    },
  },
  label: "Erinnerung erledigen",
  async run(args, ctx) {
    const id = str(args.id);
    const res = ctx.db.prepare("UPDATE reminders SET done = 1, updatedAt = ? WHERE id = ? AND personId = ?").run(ctx.now().toISOString(), id, ctx.person.id);
    if (!res.changes) return fail("Erinnerung nicht gefunden.");
    syncSoon(ctx.db, ctx.now);
    syncICloudSoon(ctx.db, ctx.person.id, ctx.now);
    return ok({ ok: true }, "Erledigt markiert");
  },
};

const deleteReminderTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "delete_reminder",
      description: "Löscht eine Erinnerung endgültig.",
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    },
  },
  label: "Erinnerung löschen",
  async run(args, ctx) {
    const id = str(args.id);
    const res = ctx.db.prepare("DELETE FROM reminders WHERE id = ? AND personId = ?").run(id, ctx.person.id);
    if (!res.changes) return fail("Erinnerung nicht gefunden.");
    syncSoon(ctx.db, ctx.now);
    syncICloudSoon(ctx.db, ctx.person.id, ctx.now);
    return ok({ ok: true }, "Gelöscht");
  },
};

const updateReminderTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "update_reminder",
      description: "Ändert eine Erinnerung: Text, Zeitpunkt, Erledigt-Status oder Kategorie.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          text: { type: "string" },
          dueAt: { type: "string", description: "ISO 8601 mit Europe/Berlin-Offset" },
          endAt: { type: "string", description: "Ende für Termine (kind=event), ISO 8601 mit Offset" },
          done: { type: "boolean" },
          category: { type: "string" },
        },
        required: ["id"],
      },
    },
  },
  label: "Erinnerung ändern",
  async run(args, ctx) {
    const id = str(args.id);
    const row = ownReminder(ctx.db, id, ctx.person.id);
    if (!row) return fail("Erinnerung nicht gefunden.");
    const now = ctx.now();
    const text = str(args.text) || row.text;
    const category = str(args.category) || row.category || "Allgemein";
    const done = typeof args.done === "boolean" ? (args.done ? 1 : 0) : row.done;
    let dueAt = row.dueAt;
    let dueChanged: { id: string; from: string; to: string } | null = null;
    if (args.dueAt !== undefined) {
      const parsed = parseDueAt(args.dueAt);
      if (!parsed) return fail("dueAt (ISO mit Offset) ist nötig.");
      if (parsed !== row.dueAt) {
        dueChanged = { id: row.id, from: fmtWhen(row.dueAt, now), to: fmtWhen(parsed, now) };
      }
      dueAt = parsed;
    }
    const isEvent = row.kind === "event";
    let endAt = isEvent ? row.endAt : null;
    if (args.endAt !== undefined) {
      if (!isEvent) return fail("endAt gibt es nur bei Terminen.");
      const parsed = parseDueAt(args.endAt);
      if (!parsed) return fail("endAt (ISO mit Offset) ist nötig.");
      endAt = parsed;
    }
    if (isEvent && (!endAt || Date.parse(endAt) <= Date.parse(dueAt))) {
      return fail("Für einen Termin muss endAt nach dueAt liegen.");
    }
    ctx.db
      .prepare("UPDATE reminders SET text = ?, dueAt = ?, done = ?, category = ?, endAt = ?, updatedAt = ? WHERE id = ?")
      .run(text, dueAt, done, category, endAt, now.toISOString(), row.id);
    syncSoon(ctx.db, ctx.now);
    syncICloudSoon(ctx.db, ctx.person.id, ctx.now);
    const card = remindersCard(ctx.db, ctx.person.id, now, { changed: dueChanged ? [dueChanged] : [] });
    ctx.emitCard(card);
    const bits: string[] = [];
    if (dueChanged) bits.push(`auf ${dueChanged.to} verschoben`);
    if (typeof args.done === "boolean") bits.push(args.done ? "als erledigt markiert" : "wieder geöffnet");
    if (str(args.text) && str(args.text) !== row.text) bits.push("Text geändert");
    if (str(args.category) && str(args.category) !== (row.category ?? "Allgemein")) bits.push(`Kategorie: ${category}`);
    return ok(
      { reminder: rowToReminder(reminderOf(ctx.db, row.id)!), changed: dueChanged },
      bits.length ? bits.join(", ") : "Erinnerung aktualisiert",
    );
  },
};

const listCalendarTool: BotTool = {
  def: {
    type: "function",
    function: {
      name: "list_calendar",
      description:
        "Liest Termine aus dem eigenen iCloud-Kalender der Person (Verbindungen → Apple Kalender). Liefert connected:false, wenn noch keiner verbunden ist.",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string", description: "Start als ISO 8601 oder YYYY-MM-DD" },
          to: { type: "string", description: "Ende als ISO 8601 oder YYYY-MM-DD" },
        },
        required: ["from", "to"],
      },
    },
  },
  label: "Kalender lesen",
  async run(args, ctx) {
    const from = parseRangeBound(args.from, false);
    const to = parseRangeBound(args.to, true);
    if (!from || !to) return fail("from und to (ISO oder Datum) sind nötig.");

    const listing = await listICloudCalendar(ctx.db, ctx.person.id, from, to);
    if (listing.connected) {
      if (listing.error && listing.events.length === 0) return fail(listing.error);
      const count = listing.events.length;
      return ok(
        { connected: true, events: listing.events, count, ...(listing.error ? { warning: listing.error } : {}) },
        `${count} ${count === 1 ? "Termin" : "Termine"} gelesen`,
      );
    }

    // Admin-Fallback: lokaler EventKit-Abgleich (Dieser Mac).
    if (ctx.person.role === "admin") {
      const calendar = await listAppleCalendar(ctx.db, ctx.person, from, to);
      if (calendar.ok) {
        const count = calendar.events.length;
        return ok({ connected: true, source: "mac", events: calendar.events, count }, `${count} ${count === 1 ? "Termin" : "Termine"} gelesen`);
      }
    }

    return ok(
      {
        connected: false,
        events: [],
        count: 0,
        hint: "Es ist kein eigener Kalender verbunden. Unter Einstellungen → Verbindungen kann die Person ihre Apple-ID und ein app-spezifisches Passwort eintragen.",
      },
      "Kein eigener Kalender verbunden",
    );
  },
};

export const PAPATYA_TOOLS: BotTool[] = [
  createReminderTool,
  listRemindersTool,
  listCalendarTool,
  completeReminderTool,
  deleteReminderTool,
  updateReminderTool,
];

// ---- v0.2 compatibility shim (chat.ts runner is being replaced by S1's tool loop) ----

function argsOf(call: LlmToolCall): Record<string, unknown> {
  try {
    const a = JSON.parse(call.function.arguments || "{}") as unknown;
    return typeof a === "object" && a !== null ? (a as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Runs one Papatya tool call against `personId`'s own reminders. Returns the tool message content. */
export async function runReminderTool(db: Db, personId: string, call: LlmToolCall): Promise<string> {
  const tool = PAPATYA_TOOLS.find((t) => t.def.function.name === call.function.name);
  if (!tool) return JSON.stringify({ error: `Unbekanntes Werkzeug: ${call.function.name}` });
  const ctx: ToolContext = {
    db,
    llm: null,
    now: () => new Date(),
    person: {
      id: personId,
      name: personId,
      role: "member",
      simpleMode: false,
      locale: "de",
      textSize: "normal",
    },
    botId: "papatya",
    emitCard: () => {},
  };
  try {
    const res = await tool.run(argsOf(call), ctx);
    return JSON.stringify(res.result);
  } catch (e) {
    return JSON.stringify({ error: e instanceof Error ? e.message : "Werkzeugfehler" });
  }
}

export { fmtWhen };
