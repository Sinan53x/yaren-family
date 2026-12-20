import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Context } from "hono";
import { isoFromInstant, parseMeal } from "../shared/nar-parse";
import { BOTS, botById } from "../shared/bots";
import {
  type BotInfo,
  type CreateMealRequest,
  type Meal,
  type MealItem,
  type MealSlot,
  type ParseRequest,
  type Person,
  type SendMessageRequest,
  type TimeSource,
  type UpdateMealRequest,
  type UpdateReminderRequest,
} from "../shared/types";
import {
  createSession,
  deleteSession,
  getInviteByCode,
  getInviteByToken,
  getPerson,
  getSessionPerson,
  isInviteExpired,
  isInviteUsable,
  markInviteUsed,
  personRowToPerson,
  randomId,
  sessionTtlMs,
  type Db,
} from "./db";
import { berlinDate, slotFor } from "./slot";
import { aiItems } from "./nar-ai";
import type { Llm } from "./llm";
import { clearThread, messagesBefore, recentMessages, runChat, type ChatDeps } from "./bots/chat";
import { compressApiJson } from "./compress";
import { registerFeatures } from "./features";
import type { AppEnv as FeatureAppEnv } from "./features/types";
import { listReminders, parseDueAt, rowToReminder } from "./bots/papatya";

const COOKIE = "yaren_session";
const SESSION_MAX_AGE = Math.floor(sessionTtlMs() / 1000); // 400 days

interface SessionPerson {
  person: Person;
}

type AppEnv = { Variables: SessionPerson };

function err(c: Context, status: 400 | 401 | 403 | 404 | 429 | 500, message: string) {
  return c.json({ error: message }, status);
}

function isSecure(c: Context): boolean {
  if (c.req.url.startsWith("https:")) return true;
  const fwd = c.req.header("x-forwarded-proto");
  return fwd?.split(",")[0]?.trim() === "https";
}

function setSessionCookie(c: Context, token: string): void {
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_MAX_AGE,
    secure: isSecure(c),
  });
}

function clientIp(c: Context): string {
  // The reverse proxy appends the real client IP last; earlier entries are client-controlled.
  const fwd = c.req.header("x-forwarded-for");
  if (fwd) return fwd.split(",").at(-1)!.trim();
  return "unknown";
}

// ---- login rate limit: 5 tries per 10 minutes per IP, in memory ----
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_TRIES = 5;

function loginLimited(attempts: Map<string, number[]>, ip: string): boolean {
  const now = Date.now();
  const tries = (attempts.get(ip) ?? []).filter((t) => now - t < LOGIN_WINDOW_MS);
  attempts.set(ip, tries);
  return tries.length >= LOGIN_MAX_TRIES;
}

function recordLoginTry(attempts: Map<string, number[]>, ip: string): void {
  const tries = attempts.get(ip) ?? [];
  tries.push(Date.now());
  attempts.set(ip, tries);
}

// ---- helpers ----

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|([+-])(\d{2}):?(\d{2}))$/;

function isValidIso(iso: string): boolean {
  const m = ISO_RE.exec(iso);
  if (!m) return false;
  const [, year, month, day, hour, minute, second, , , , offsetHour, offsetMinute] = m;
  const y = Number(year);
  const mo = Number(month);
  const d = Number(day);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1] ?? 0;
  return (
    mo >= 1 &&
    mo <= 12 &&
    d >= 1 &&
    d <= daysInMonth &&
    Number(hour) <= 23 &&
    Number(minute) <= 59 &&
    Number(second ?? 0) <= 59 &&
    Number(offsetHour ?? 0) <= 23 &&
    Number(offsetMinute ?? 0) <= 59 &&
    !Number.isNaN(new Date(iso).getTime())
  );
}

function normalizeEatenAt(iso: string): string | null {
  if (!isValidIso(iso)) return null;
  return isoFromInstant(new Date(iso).getTime());
}

/** Tolerant reader for stored items: v0.1 rows may still hold plain strings. */
function normalizeItems(raw: unknown): MealItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((i): MealItem | null => {
      if (typeof i === "string") return i.trim() ? { name: i.trim(), qty: null } : null;
      if (typeof i === "object" && i !== null) {
        const o = i as Record<string, unknown>;
        if (typeof o.name === "string" && o.name.trim()) {
          return { name: o.name.trim(), qty: typeof o.qty === "string" && o.qty.trim() ? o.qty.trim() : null };
        }
      }
      return null;
    })
    .filter((i): i is MealItem => i !== null);
}

/** Validates client-supplied items (POST /api/meals). Returns null when malformed. */
function validItems(raw: unknown): MealItem[] | null {
  if (!Array.isArray(raw)) return null;
  const items = normalizeItems(raw);
  return items.length === raw.length ? items : null;
}

interface MealRow {
  id: string;
  personId: string;
  raw: string;
  what: string;
  items: string;
  eatenAt: string;
  slot: string;
  timeSource: string;
  kcal: number | null;
  via: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

const MEAL_VIA = new Set(["text", "photo", "barcode", "voice"]);

function rowToMeal(row: MealRow): Meal {
  return {
    id: row.id,
    personId: row.personId,
    raw: row.raw,
    what: row.what,
    items: normalizeItems(JSON.parse(row.items)),
    eatenAt: row.eatenAt,
    slot: row.slot as MealSlot,
    timeSource: row.timeSource as TimeSource,
    kcal: typeof row.kcal === "number" && Number.isFinite(row.kcal) ? row.kcal : null,
    via: MEAL_VIA.has(row.via) ? (row.via as Meal["via"]) : "text",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function getMealRow(db: Db, id: string): MealRow | undefined {
  return db.prepare("SELECT * FROM meals WHERE id = ?").get(id) as MealRow | undefined;
}

function shiftIsoDate(date: string, days: number): string {
  const [year = 0, month = 0, day = 0] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export interface AppDeps {
  llm?: Llm | null;
  now?: () => Date;
}

export function createApp(db: Db, deps: AppDeps = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const loginAttempts = new Map<string, number[]>();
  const llm = deps.llm ?? null;
  const now = deps.now ?? (() => new Date());
  const chatDeps: ChatDeps = { db, llm, now };

  app.use("/api/*", compressApiJson());

  // ---- auth ----
  app.use("/api/*", async (c, next) => {
    if (
      c.req.path === "/api/login" ||
      c.req.path === "/api/logout" ||
      c.req.path.startsWith("/api/bridge/")
    )
      return next();
    const token = getCookie(c, COOKIE);
    const person = token ? getSessionPerson(db, token) : null;
    if (!person) return err(c, 401, "Bitte zuerst anmelden.");
    c.set("person", person);
    await next();
  });

  app.use("/api/*", async (c, next) => {
    const person = c.get("person");
    if (person) c.header("x-yaren-person", person.id);
    await next();
  });

  // ---- session / invite ----
  app.get("/join/:token", (c) => {
    const invite = getInviteByToken(db, c.req.param("token"));
    if (!invite || isInviteExpired(invite)) {
      return err(c, 401, "Dieser Link ist abgelaufen.");
    }
    const token = createSession(db, invite.personId, sessionTtlMs());
    setSessionCookie(c, token);
    return c.redirect("/");
  });

  app.post("/api/login", async (c) => {
    const ip = clientIp(c);
    if (loginLimited(loginAttempts, ip)) {
      return err(c, 429, "Zu viele Versuche. Bitte warte ein paar Minuten.");
    }
    recordLoginTry(loginAttempts, ip);
    let body: { code?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return err(c, 400, "Ungültige Anfrage.");
    }
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!/^\d{6}$/.test(code)) return err(c, 401, "Der Code stimmt nicht.");
    const invite = getInviteByCode(db, code);
    if (!invite || !isInviteUsable(invite)) {
      return err(c, 401, "Der Code stimmt nicht oder ist abgelaufen.");
    }
    const token = createSession(db, invite.personId, sessionTtlMs());
    markInviteUsed(db, invite.id);
    setSessionCookie(c, token);
    const person = getPerson(db, invite.personId);
    return c.json(person);
  });

  app.post("/api/logout", (c) => {
    const token = getCookie(c, COOKIE);
    if (token) deleteSession(db, token);
    deleteCookie(c, COOKIE, { path: "/" });
    return c.body(null, 204);
  });

  // ---- me / people ----
  app.get("/api/me", (c) => c.json(c.get("person")));

  app.get("/api/people", (c) => {
    const me = c.get("person");
    if (me.role === "admin") {
      const rows = db.prepare("SELECT * FROM people").all() as Parameters<
        typeof personRowToPerson
      >[0][];
      return c.json(rows.map(personRowToPerson));
    }
    return c.json([me]);
  });

  // ---- meals ----
  app.get("/api/meals", (c) => {
    const me = c.get("person");
    const requested = c.req.query("personId");
    const personId = requested || me.id;
    if (personId !== me.id && me.role !== "admin") {
      return err(c, 403, "Das darf Mama nicht sehen.");
    }
    const date = c.req.query("date");
    if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return err(c, 400, "Datum muss die Form YYYY-MM-DD haben.");
    }
    const rows = (
      date
        ? db
            .prepare(
              "SELECT * FROM meals WHERE personId = ? AND deletedAt IS NULL AND eatenAt >= ? AND eatenAt < ? ORDER BY eatenAt ASC"
            )
            .all(personId, shiftIsoDate(date, -1), shiftIsoDate(date, 2))
        : db
            .prepare(
              "SELECT * FROM meals WHERE personId = ? AND deletedAt IS NULL ORDER BY eatenAt ASC"
            )
            .all(personId)
    ) as MealRow[];
    const meals = rows
      .map(rowToMeal)
      .filter((m) => !date || berlinDate(m.eatenAt) === date)
      .sort((a, b) => Date.parse(a.eatenAt) - Date.parse(b.eatenAt));
    return c.json(meals);
  });

  app.post("/api/meals", async (c) => {
    const me = c.get("person");
    let body: CreateMealRequest;
    try {
      body = await c.req.json();
    } catch {
      return err(c, 400, "Ungültige Anfrage.");
    }
    if (typeof body.raw !== "string" || body.raw.trim() === "") {
      return err(c, 400, "Bitte sag, was du gegessen hast.");
    }
    let parsed;
    try {
      parsed = parseMeal(body.raw, now());
    } catch {
      return err(c, 500, "Das konnte gerade nicht verstanden werden.");
    }

    let personId = me.id;
    const requestedPerson =
      typeof body.personId === "string" && body.personId.trim() !== ""
        ? body.personId
        : undefined;
    if (requestedPerson !== undefined && requestedPerson !== me.id) {
      if (me.role !== "admin") return err(c, 403, "Das darf Mama nicht.");
      if (!getPerson(db, requestedPerson)) return err(c, 404, "Person nicht gefunden.");
      personId = requestedPerson;
    }

    const baseWhat = typeof body.what === "string" && body.what.trim() !== "" ? body.what : parsed.what;
    let what = baseWhat;
    let eatenAt = parsed.eatenAt;
    if (body.eatenAt !== undefined) {
      const normalized = typeof body.eatenAt === "string" ? normalizeEatenAt(body.eatenAt) : null;
      if (!normalized) return err(c, 400, "Die Uhrzeit ist ungültig.");
      eatenAt = normalized;
    }
    if (body.via !== undefined && (typeof body.via !== "string" || !MEAL_VIA.has(body.via))) {
      return err(c, 400, "Die Quelle ist ungültig.");
    }
    const via = (body.via as Meal["via"] | undefined) ?? "text";
    if (
      body.kcal !== undefined &&
      body.kcal !== null &&
      (typeof body.kcal !== "number" || !Number.isFinite(body.kcal) || body.kcal < 0)
    ) {
      return err(c, 400, "Die Kalorien sind ungültig.");
    }
    const kcalFromBody =
      typeof body.kcal === "number" && Number.isFinite(body.kcal) && body.kcal >= 0
        ? Math.round(body.kcal)
        : null;
    let items: MealItem[];
    let aiKcal: number | null = null;
    if (body.items !== undefined) {
      const supplied = validItems(body.items);
      if (!supplied) return err(c, 400, "Die Lebensmittel sind ungültig.");
      items = supplied;
    } else {
      // No client-side items: the server splits them itself (AI, rules on failure).
      const ai = await aiItems(llm, baseWhat);
      items = ai.items;
      aiKcal = ai.kcal;
      if (typeof body.what !== "string" || body.what.trim() === "") what = ai.what;
    }
    // kcal: the client's estimate wins; otherwise the AI split's estimate; when the
    // client sent items but no kcal, recompute the estimate for this meal.
    const kcal =
      kcalFromBody ??
      aiKcal ??
      (body.kcal === undefined ? (await aiItems(llm, baseWhat)).kcal : null);
    const slot = slotFor(eatenAt);
    const ts = now().toISOString();
    const id = randomId();
    db.prepare(
      `INSERT INTO meals (id, personId, raw, what, items, eatenAt, slot, timeSource, kcal, via, createdAt, updatedAt, deletedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    ).run(
      id,
      personId,
      body.raw,
      what,
      JSON.stringify(items),
      eatenAt,
      slot,
      parsed.timeSource,
      kcal,
      via,
      ts,
      ts
    );
    return c.json(rowToMeal(getMealRow(db, id)!), 201);
  });

  app.patch("/api/meals/:id", async (c) => {
    const me = c.get("person");
    const row = getMealRow(db, c.req.param("id"));
    if (!row || row.deletedAt !== null) return err(c, 404, "Nicht gefunden.");
    if (row.personId !== me.id && me.role !== "admin") {
      return err(c, 403, "Das darf Mama nicht ändern.");
    }
    let body: UpdateMealRequest;
    try {
      body = await c.req.json();
    } catch {
      return err(c, 400, "Ungültige Anfrage.");
    }
    const whatChanged = typeof body.what === "string" && body.what.trim() !== "" && body.what !== row.what;
    const what = whatChanged ? body.what!.trim() : row.what;
    let eatenAt = row.eatenAt;
    if (body.eatenAt !== undefined) {
      const normalized = typeof body.eatenAt === "string" ? normalizeEatenAt(body.eatenAt) : null;
      if (!normalized) return err(c, 400, "Die Uhrzeit ist ungültig.");
      eatenAt = normalized;
    }
    // A changed `what` re-runs the item split (AI, rules on failure) and the kcal estimate.
    let itemsJson = row.items;
    let kcal = row.kcal;
    if (whatChanged) {
      const ai = await aiItems(llm, what);
      itemsJson = JSON.stringify(ai.items);
      kcal = ai.ai ? ai.kcal : row.kcal; // keep the old estimate when the AI split fell back
    }
    db.prepare(
      "UPDATE meals SET what = ?, items = ?, eatenAt = ?, slot = ?, kcal = ?, updatedAt = ? WHERE id = ?"
    ).run(what, itemsJson, eatenAt, slotFor(eatenAt), kcal, now().toISOString(), row.id);
    return c.json(rowToMeal(getMealRow(db, row.id)!));
  });

  app.delete("/api/meals/:id", (c) => {
    const me = c.get("person");
    const row = getMealRow(db, c.req.param("id"));
    if (!row || row.deletedAt !== null) return err(c, 404, "Nicht gefunden.");
    if (row.personId !== me.id && me.role !== "admin") {
      return err(c, 403, "Das darf Mama nicht löschen.");
    }
    db.prepare("UPDATE meals SET deletedAt = ? WHERE id = ?").run(
      new Date().toISOString(),
      row.id
    );
    return c.body(null, 204);
  });

  app.post("/api/meals/:id/restore", (c) => {
    const me = c.get("person");
    const row = getMealRow(db, c.req.param("id"));
    if (!row) return err(c, 404, "Nicht gefunden.");
    if (row.personId !== me.id && me.role !== "admin") {
      return err(c, 403, "Das darf Mama nicht wiederherstellen.");
    }
    db.prepare("UPDATE meals SET deletedAt = NULL WHERE id = ?").run(row.id);
    return c.json(rowToMeal(getMealRow(db, row.id)!));
  });

  // ---- parse ----
  app.post("/api/parse", async (c) => {
    let body: ParseRequest;
    try {
      body = await c.req.json();
    } catch {
      return err(c, 400, "Ungültige Anfrage.");
    }
    if (typeof body.raw !== "string" || body.raw.trim() === "") {
      return err(c, 400, "Bitte einen Text eingeben.");
    }
    try {
      const parsed = parseMeal(body.raw, now());
      if (body.ai !== true) return c.json(parsed);
      // ai: time/day/slot stay from rules; what+items come from the LLM (rules on failure).
      const ai = await aiItems(llm, parsed.what);
      return c.json({
        ...parsed,
        what: ai.what,
        items: ai.items,
        kcal: ai.kcal,
        source: ai.ai ? "ai" : "rules",
      });
    } catch {
      return err(c, 500, "Das konnte gerade nicht verstanden werden.");
    }
  });

  // ---- bots ----
  app.get("/api/bots", (c) => c.json(BOTS));

  function liveChatBot(id: string): BotInfo | null {
    const bot = botById(id);
    return bot && bot.kind === "chat" && bot.status === "live" ? bot : null;
  }

  app.get("/api/bots/:botId/messages", (c) => {
    const bot = liveChatBot(c.req.param("botId"));
    if (!bot) return err(c, 404, "Bot nicht gefunden.");
    const limitRaw = c.req.query("limit");
    let limit = 100;
    if (limitRaw !== undefined) {
      if (!/^\d+$/.test(limitRaw)) return err(c, 400, "Das Limit ist ungültig.");
      limit = Math.min(200, Number(limitRaw));
      if (limit < 1) return err(c, 400, "Das Limit ist ungültig.");
    }
    const personId = c.get("person").id;
    const before = c.req.query("before");
    if (before !== undefined) {
      const page = before ? messagesBefore(db, bot.id, personId, before, limit) : null;
      if (!page) return err(c, 400, "Der Verlaufszeiger ist unbekannt.");
      return c.json(page);
    }
    return c.json(recentMessages(db, bot.id, personId, limit));
  });

  app.post("/api/bots/:botId/messages", async (c) => {
    const bot = liveChatBot(c.req.param("botId"));
    if (!bot) return err(c, 404, "Bot nicht gefunden.");
    let body: SendMessageRequest;
    try {
      body = await c.req.json();
    } catch {
      return err(c, 400, "Ungültige Anfrage.");
    }
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) return err(c, 400, "Bitte eine Nachricht eingeben.");
    if (text.length > 4000) return err(c, 400, "Die Nachricht ist zu lang.");

    const person = c.get("person");
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: string, data: unknown) => {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        };
        try {
          await runChat(chatDeps, bot, person, text, send);
        } catch {
          send("error", { error: "Ein Fehler ist aufgetreten." });
        } finally {
          controller.close();
        }
      },
    });
    return c.body(stream, 200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      "x-accel-buffering": "no",
    });
  });

  app.delete("/api/bots/:botId/messages", (c) => {
    const bot = liveChatBot(c.req.param("botId"));
    if (!bot) return err(c, 404, "Bot nicht gefunden.");
    clearThread(db, bot.id, c.get("person").id);
    return c.body(null, 204);
  });

  // ---- reminders ----
  app.get("/api/reminders", (c) => c.json(listReminders(db, c.get("person").id)));

  app.patch("/api/reminders/:id", async (c) => {
    const me = c.get("person");
    const row = db.prepare("SELECT * FROM reminders WHERE id = ?").get(c.req.param("id")) as
      | Parameters<typeof rowToReminder>[0]
      | undefined;
    if (!row) return err(c, 404, "Nicht gefunden.");
    if (row.personId !== me.id && me.role !== "admin") {
      return err(c, 403, "Das darf Mama nicht ändern.");
    }
    let body: UpdateReminderRequest;
    try {
      body = await c.req.json();
    } catch {
      return err(c, 400, "Ungültige Anfrage.");
    }
    const done = typeof body.done === "boolean" ? (body.done ? 1 : 0) : row.done;
    const text = typeof body.text === "string" && body.text.trim() !== "" ? body.text.trim() : row.text;
    let dueAt = row.dueAt;
    if (body.dueAt !== undefined) {
      const parsed = parseDueAt(body.dueAt);
      if (!parsed) return err(c, 400, "Der Zeitpunkt ist ungültig.");
      dueAt = parsed;
    }
    db.prepare("UPDATE reminders SET done = ?, text = ?, dueAt = ? WHERE id = ?").run(
      done,
      text,
      dueAt,
      row.id
    );
    const updated = db.prepare("SELECT * FROM reminders WHERE id = ?").get(row.id) as
      | Parameters<typeof rowToReminder>[0];
    return c.json(rowToReminder(updated));
  });

  app.delete("/api/reminders/:id", (c) => {
    const me = c.get("person");
    const row = db.prepare("SELECT personId FROM reminders WHERE id = ?").get(c.req.param("id")) as
      | { personId: string }
      | undefined;
    if (!row) return err(c, 404, "Nicht gefunden.");
    if (row.personId !== me.id && me.role !== "admin") {
      return err(c, 403, "Das darf Mama nicht löschen.");
    }
    db.prepare("DELETE FROM reminders WHERE id = ?").run(c.req.param("id"));
    return c.body(null, 204);
  });

  // ---- v0.3 feature modules (server/features/*) ----
  registerFeatures(app as unknown as Hono<FeatureAppEnv>, { db, llm, now });

  app.onError((e, c) => {
    if (e instanceof Error && e.message.includes("not implemented")) {
      return err(c, 500, "Der Parser ist noch nicht bereit.");
    }
    console.error(e);
    return err(c, 500, "Ein Fehler ist aufgetreten.");
  });

  return app;
}
