import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "hono";
import { randomBytes } from "node:crypto";
import type { ConnectionStatus } from "../../shared/types";
import { getPerson, randomId, type Db } from "../db";
import { buildCalendarFeed, feedItemsFor } from "../feed";
import { buildSignedShortcut } from "../shortcut";
import { parseDueAt } from "../bots/papatya";
import { addColumn, type MigrateFeature, type RegisterFeature } from "./types";
import { getConnection, getConnectionByToken, upsertConnection } from "./connections";

// ---- migration -----------------------------------------------------------------

export const migrateRemindersBridge: MigrateFeature = (db) => {
  // The `connections` table itself is created by C1's migrateConnections.
  addColumn(db, "reminders", "exportedAt", "TEXT");
};

// ---- status (merged into GET /api/connections by C1) ---------------------------

function emptyStatus(kind: ConnectionStatus["kind"]): ConnectionStatus {
  return {
    kind,
    connected: false,
    account: null,
    readCalendarIds: [],
    writeCalendarId: null,
    calendars: [],
    lastSyncAt: null,
    lastError: null,
    lastSeenAt: null,
  };
}

export function reminderShortcutStatus(db: Db, personId: string): ConnectionStatus {
  const row = getConnection(db, personId, "reminders-shortcut");
  if (!row?.token) return emptyStatus("reminders-shortcut");
  return { ...emptyStatus("reminders-shortcut"), connected: true, lastSeenAt: row.lastSeenAt };
}

export function calendarFeedStatus(db: Db, personId: string): ConnectionStatus {
  const row = getConnection(db, personId, "calendar-feed");
  if (!row?.token) return emptyStatus("calendar-feed");
  return { ...emptyStatus("calendar-feed"), connected: true, lastSeenAt: row.lastSeenAt };
}

// ---- token helpers ---------------------------------------------------------------

function ensureToken(db: Db, personId: string, kind: string, rotate: boolean): string {
  const existing = getConnection(db, personId, kind);
  if (existing?.token && !rotate) return existing.token;
  const token = randomBytes(32).toString("base64url");
  upsertConnection(db, { personId, kind, token, lastError: null });
  return token;
}

function touchLastSeen(db: Db, personId: string, kind: string): void {
  upsertConnection(db, { personId, kind, lastSeenAt: new Date().toISOString() });
}

// ---- bridge token auth ----------------------------------------------------------

function bridgeToken(c: Context): string | null {
  const q = c.req.query("token");
  if (q) return q;
  const h = c.req.header("authorization");
  if (h?.toLowerCase().startsWith("bearer ")) return h.slice(7).trim();
  return null;
}

function bridgePerson(db: Db, c: Context, kind: string): { personId: string } | null {
  const token = bridgeToken(c);
  if (!token) return null;
  const row = getConnectionByToken(db, token);
  if (!row || row.kind !== kind) return null;
  touchLastSeen(db, row.personId, row.kind);
  return { personId: row.personId };
}

function bridgeErr(c: Context, status: 400 | 401 | 404 | 500, message: string) {
  return c.json({ error: message }, status);
}

/** Accepts a JSON array or a newline/comma-joined string (what the Shortcut sends). */
function stringList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((x): x is string => typeof x === "string")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof raw === "string") {
    return raw
      .split(/[\r\n]+|,\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

async function readJson(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

// ---- guide fallback --------------------------------------------------------------

function publicBase(c: Context): string {
  const env = process.env.PUBLIC_URL?.trim();
  if (env) return env.replace(/\/+$/, "");
  return new URL(c.req.url).origin;
}

/** Guide steps in the client's shape ({title, detail}). */
function guideJson(base: string, token: string): { title: string; detail: string }[] {
  return guideSteps(base, token).map((detail, i) => ({ title: `Schritt ${i + 1}`, detail }));
}

function guideSteps(base: string, token: string): string[] {
  const bridge = `${base}/api/bridge/reminders?token=${token}`;
  return [
    "Öffne auf dem iPhone die App ›Kurzbefehle‹ und tippe auf ›+‹ (Neuer Shortcut).",
    `Füge die Aktion ›Wörterbuch‹ hinzu mit zwei Einträgen: ›base‹ = ${base} und ›token‹ = ${token}.`,
    `Baue die Abruf-Adresse ${bridge} in der Aktion ›URL laden‹ (Get Contents of URL), Methode GET.`,
    "Füge ›Wörterbuchwert‹ hinzu, Schlüssel ›add‹, Eingabe ist das Ergebnis von ›URL laden‹.",
    "Füge ›Wiederhole mit jedem‹ hinzu (Eingabe: ›Wörterbuchwert‹). Darin: ›Wörterbuchwert‹ für ›title‹, ›notes‹, ›dueAt‹ und ›id‹ (jeweils ›Repeat Item‹ als Eingabe), dann ›Neue Erinnerung‹ mit Titel, Notizen, Liste ›Yaren‹ und ›Erinnere mich‹ um ›dueAt‹. Hänge ›id‹ mit ›An Variable anhängen‹ an die Variable ›Yaren Exportiert‹.",
    "Nach der Wiederholung: ›Text‹ kombinieren (Trennzeichen: neue Zeile) über ›Yaren Exportiert‹, dann ›URL laden‹ POST auf " +
      `${base}/api/bridge/reminders/ack?token=${token} mit JSON-Text {"exported": <Text>}.`,
    "Füge ›Erinnerungen finden‹ hinzu: Liste ist ›Yaren‹ UND ›Ist erledigt‹ ist wahr. Wiederhole mit jedem: ›Erinnerungseigenschaft‹ Titel → ›An Variable anhängen‹ (›Yaren Erledigt‹). Danach ›Text kombinieren‹ und POST an " +
      `${base}/api/bridge/reminders/completed?token=${token} mit {"titles": <Text>}.`,
    "Zum Schluss ›Mitteilung‹ mit Titel ›Yaren‹ und Text ›Erinnerungen abgeglichen‹. Sichere den Shortcut als ›Yaren Erinnerungen‹.",
    "Führe ihn einmal aus und lege danach eine Automation an: ›Kurzbefehle‹ → ›Automation‹ → ›Täglich‹ oder ›Beim Öffnen von Erinnerungen‹ → ›Diesen Shortcut sofort ausführen‹.",
  ];
}

// ---- routes ---------------------------------------------------------------------

export const registerRemindersBridge: RegisterFeature = (app, { db }) => {
  // Public ICS feed, token-authenticated, outside /api so no session cookie is needed.
  app.get("/feed/:name", (c) => {
    const name = c.req.param("name");
    if (!name.endsWith(".ics")) return c.text("Nicht gefunden.", 404);
    const row = getConnectionByToken(db, name.slice(0, -4));
    if (!row || row.kind !== "calendar-feed") return c.text("Nicht gefunden.", 404);
    const person = getPerson(db, row.personId);
    const ics = buildCalendarFeed(feedItemsFor(db, row.personId), {
      calName: person ? `Yaren ${person.name}` : "Yaren",
    });
    return c.body(ics, 200, {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `inline; filename="yaren-${row.personId}.ics"`,
      "cache-control": "no-cache",
    });
  });

  // ---- bridge API (token auth, no cookie) ----
  app.get("/api/bridge/reminders", async (c) => {
    const auth = bridgePerson(db, c, "reminders-shortcut");
    if (!auth) return bridgeErr(c, 401, "Unbekannter Synchronisations-Schlüssel.");
    const rows = db
      .prepare(
        `SELECT id, text AS title, category, dueAt, exportedAt FROM reminders
         WHERE personId = ? AND done = 0 ORDER BY dueAt ASC`,
      )
      .all(auth.personId) as
      | { id: string; title: string; category: string | null; dueAt: string; exportedAt: string | null }[];
    const add = rows
      .filter((r) => !r.exportedAt)
      .map((r) => ({
        id: r.id,
        title: r.title,
        notes: r.category && r.category !== "Allgemein" ? r.category : "",
        dueAt: r.dueAt,
        listName: "Yaren",
      }));
    const complete = (
      db
        .prepare("SELECT id FROM reminders WHERE personId = ? AND done = 1 AND exportedAt IS NOT NULL")
        .all(auth.personId) as { id: string }[]
    ).map((r) => r.id);
    return c.json({ add, complete });
  });

  app.post("/api/bridge/reminders/ack", async (c) => {
    const auth = bridgePerson(db, c, "reminders-shortcut");
    if (!auth) return bridgeErr(c, 401, "Unbekannter Synchronisations-Schlüssel.");
    const body = await readJson(c);
    if (!body) return bridgeErr(c, 400, "Ungültige Anfrage.");
    const ids = stringList(body.exported);
    const now = new Date().toISOString();
    const mark = db.prepare(
      "UPDATE reminders SET exportedAt = ? WHERE id = ? AND personId = ? AND exportedAt IS NULL",
    );
    for (const id of ids) mark.run(now, id, auth.personId);
    return c.json({ ok: true, exported: ids.length });
  });

  app.post("/api/bridge/reminders/completed", async (c) => {
    const auth = bridgePerson(db, c, "reminders-shortcut");
    if (!auth) return bridgeErr(c, 401, "Unbekannter Synchronisations-Schlüssel.");
    const body = await readJson(c);
    if (!body) return bridgeErr(c, 400, "Ungültige Anfrage.");
    const ids = stringList(body.ids);
    const titles = stringList(body.titles);
    const now = new Date().toISOString();
    let changed = 0;
    if (ids.length) {
      const stmt = db.prepare(
        "UPDATE reminders SET done = 1, updatedAt = ? WHERE id = ? AND personId = ? AND done = 0",
      );
      for (const id of ids) changed += stmt.run(now, id, auth.personId).changes;
    }
    for (const title of titles) {
      changed += db
        .prepare(
          "UPDATE reminders SET done = 1, updatedAt = ? WHERE personId = ? AND done = 0 AND trim(text) = ?",
        )
        .run(now, auth.personId, title).changes;
    }
    return c.json({ ok: true, completed: changed });
  });

  app.post("/api/bridge/reminders/import", async (c) => {
    const auth = bridgePerson(db, c, "reminders-shortcut");
    if (!auth) return bridgeErr(c, 401, "Unbekannter Synchronisations-Schlüssel.");
    const body = await readJson(c);
    if (!body || !Array.isArray(body.items)) return bridgeErr(c, 400, "Ungültige Anfrage.");
    const now = new Date().toISOString();
    const exists = db.prepare(
      "SELECT 1 FROM reminders WHERE personId = ? AND text = ? AND dueAt = ? LIMIT 1",
    );
    const insert = db.prepare(
      `INSERT INTO reminders (id, personId, category, text, dueAt, repeat, done, kind, endAt, updatedAt, lastFiredAt, createdAt, exportedAt)
       VALUES (?, ?, 'Allgemein', ?, ?, NULL, ?, 'reminder', NULL, ?, NULL, ?, ?)`,
    );
    let imported = 0;
    let skipped = 0;
    for (const raw of body.items) {
      if (typeof raw !== "object" || raw === null) continue;
      const item = raw as Record<string, unknown>;
      const title = typeof item.title === "string" ? item.title.trim() : "";
      if (!title) continue;
      const dueAt = item.dueAt ? parseDueAt(item.dueAt) : now;
      const dueKey = dueAt ?? "";
      if (exists.get(auth.personId, title, dueKey)) {
        skipped++;
        continue;
      }
      insert.run(
        randomId(),
        auth.personId,
        title,
        dueAt,
        item.completed === true ? 1 : 0,
        now,
        now,
        now, // already lives in Apple Reminders: never export it back
      );
      imported++;
    }
    return c.json({ ok: true, imported, skipped });
  });

  // ---- install + guide (session auth via /api middleware) ----
  app.get("/api/connections/reminders-shortcut/install", async (c) => {
    const me = c.get("person");
    const token = ensureToken(db, me.id, "reminders-shortcut", true);
    const base = publicBase(c);
    const dir = await mkdtemp(join(tmpdir(), "yaren-install-"));
    const out = join(dir, "Yaren Erinnerungen.shortcut");
    try {
      await buildSignedShortcut({ baseUrl: base, token }, out);
      const bytes = await readFile(out);
      return c.body(bytes, 200, {
        "content-type": "application/octet-stream",
        "content-disposition": 'attachment; filename="Yaren Erinnerungen.shortcut"',
      });
    } catch {
      // Signing needs an iCloud-signed-in Mac. Without it, answer with the build guide (the client shows it).
      return c.json({ steps: guideJson(publicBase(c), token) });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  app.get("/api/connections/reminders-shortcut/guide", (c) => {
    const me = c.get("person");
    const token = ensureToken(db, me.id, "reminders-shortcut", false);
    return c.json({ steps: guideJson(publicBase(c), token) });
  });

  app.get("/api/connections/calendar-feed", (c) => {
    const me = c.get("person");
    const token = ensureToken(db, me.id, "calendar-feed", false);
    const base = publicBase(c).replace(/^https?:/, "webcal:");
    return c.json({ url: `${base}/feed/${token}.ics` });
  });
};
