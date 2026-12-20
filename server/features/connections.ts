import type { Context } from "hono";
import type { CalendarInfo, ConnectionKind, ConnectionStatus } from "../../shared/types";
import {
  buildVEvent,
  calDavClientFor,
  isCalDavAuthError,
  parseVEvent,
  type CalDavClient,
} from "../caldav";
import { decryptSecret, encryptSecret } from "../crypto";
import type { Db } from "../db";
import type { AppEnv, MigrateFeature, RegisterFeature } from "./types";
import { directSyncEnabled } from "./apple-sync";

const CONNECTIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS connections (
  personId TEXT NOT NULL,
  kind TEXT NOT NULL,
  account TEXT,
  secretEnc TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  lastSyncAt TEXT,
  lastError TEXT,
  lastSeenAt TEXT,
  token TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY (personId, kind)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_connections_token ON connections(token) WHERE token IS NOT NULL;
CREATE TABLE IF NOT EXISTS connection_links (
  personId TEXT NOT NULL,
  localId TEXT NOT NULL,
  remoteUrl TEXT NOT NULL,
  etag TEXT,
  syncedAt TEXT,
  PRIMARY KEY (personId, localId)
);
`;

export const migrateConnections: MigrateFeature = (db) => {
  // kind/endAt/updatedAt on reminders come from migrateAppleSync, which runs first.
  db.exec(CONNECTIONS_SCHEMA);
};

// ---- shared table helpers (C2's reminders bridge uses the same table) ----------

export interface ConnectionRow {
  personId: string;
  kind: string;
  account: string | null;
  secretEnc: string | null;
  config: string;
  lastSyncAt: string | null;
  lastError: string | null;
  lastSeenAt: string | null;
  token: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ConnectionPatch {
  personId: string;
  kind: string;
  account?: string | null;
  secretEnc?: string | null;
  config?: Record<string, unknown> | string | null;
  lastSyncAt?: string | null;
  lastError?: string | null;
  lastSeenAt?: string | null;
  token?: string | null;
}

export function getConnection(db: Db, personId: string, kind: string): ConnectionRow | null {
  const row = db
    .prepare("SELECT * FROM connections WHERE personId = ? AND kind = ?")
    .get(personId, kind) as ConnectionRow | undefined;
  return row ?? null;
}

/** Inserts or merges a connection row. Undefined fields keep their stored value; null clears. */
export function upsertConnection(db: Db, patch: ConnectionPatch): void {
  const existing = getConnection(db, patch.personId, patch.kind);
  const now = new Date().toISOString();
  const config =
    patch.config === undefined
      ? (existing?.config ?? "{}")
      : typeof patch.config === "string"
        ? patch.config
        : JSON.stringify(patch.config ?? {});
  db.prepare(
    `INSERT OR REPLACE INTO connections
       (personId, kind, account, secretEnc, config, lastSyncAt, lastError, lastSeenAt, token, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    patch.personId,
    patch.kind,
    patch.account === undefined ? (existing?.account ?? null) : patch.account,
    patch.secretEnc === undefined ? (existing?.secretEnc ?? null) : patch.secretEnc,
    config,
    patch.lastSyncAt === undefined ? (existing?.lastSyncAt ?? null) : patch.lastSyncAt,
    patch.lastError === undefined ? (existing?.lastError ?? null) : patch.lastError,
    patch.lastSeenAt === undefined ? (existing?.lastSeenAt ?? null) : patch.lastSeenAt,
    patch.token === undefined ? (existing?.token ?? null) : patch.token,
    existing?.createdAt ?? now,
    now,
  );
}

export function getConnectionByToken(db: Db, token: string): ConnectionRow | null {
  if (!token) return null;
  const row = db.prepare("SELECT * FROM connections WHERE token = ?").get(token) as ConnectionRow | undefined;
  return row ?? null;
}

// ---- icloud-calendar config + status -------------------------------------------

interface CalendarConfig {
  readCalendarIds: string[];
  writeCalendarId: string | null;
  calendars: CalendarInfo[];
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function calendarConfig(row: ConnectionRow | null): CalendarConfig {
  const cfg = parseJson<Partial<CalendarConfig>>(row?.config, {});
  return {
    readCalendarIds: Array.isArray(cfg.readCalendarIds)
      ? cfg.readCalendarIds.filter((id): id is string => typeof id === "string")
      : [],
    writeCalendarId: typeof cfg.writeCalendarId === "string" ? cfg.writeCalendarId : null,
    calendars: Array.isArray(cfg.calendars)
      ? cfg.calendars.filter(
          (c): c is CalendarInfo =>
            typeof c === "object" && c !== null && typeof (c as CalendarInfo).id === "string",
        )
      : [],
  };
}

function supportsVEvent(cal: { components?: string[] }): boolean {
  const components = cal.components ?? [];
  return components.length === 0 || components.includes("VEVENT");
}

function isYarenCalendar(cal: CalendarInfo): boolean {
  return cal.name.trim().toLowerCase() === "yaren";
}

/** Default write target: the calendar named "Yaren", else the first VEVENT-capable one. */
function defaultWriteCalendar(calendars: CalendarInfo[]): string | null {
  const named = calendars.find(isYarenCalendar);
  if (named) return named.id;
  return calendars[0]?.id ?? null;
}

function toCalendarInfo(cals: { id: string; name: string; color: string | null; components: string[] }[]): CalendarInfo[] {
  return cals
    .filter(supportsVEvent)
    .map((c) => ({ id: c.id, name: c.name, color: c.color }));
}

function emptyStatus(kind: ConnectionKind): ConnectionStatus {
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

function calendarStatus(row: ConnectionRow | null): ConnectionStatus {
  if (!row) return emptyStatus("icloud-calendar");
  const cfg = calendarConfig(row);
  return {
    kind: "icloud-calendar",
    connected: Boolean(row.secretEnc),
    account: row.account,
    readCalendarIds: cfg.readCalendarIds,
    writeCalendarId: cfg.writeCalendarId,
    calendars: cfg.calendars,
    lastSyncAt: row.lastSyncAt,
    lastError: row.lastError,
    lastSeenAt: row.lastSeenAt,
  };
}

// ---- C2 bridge kinds (reminders-shortcut, calendar-feed) ------------------------
// C2 lands in parallel in server/features/reminders-bridge.ts. Until it exists the
// two kinds still appear, as "not connected".

type BridgeStatusFn = (db: Db, personId: string) => ConnectionStatus | Promise<ConnectionStatus>;

async function bridgeStatuses(db: Db, personId: string): Promise<ConnectionStatus[]> {
  let mod: { reminderShortcutStatus?: BridgeStatusFn; calendarFeedStatus?: BridgeStatusFn };
  try {
    const specifier: string = "./reminders-bridge";
    mod = (await import(specifier)) as typeof mod;
  } catch {
    mod = {};
  }
  const kinds: [ConnectionKind, BridgeStatusFn | undefined][] = [
    ["reminders-shortcut", mod.reminderShortcutStatus],
    ["calendar-feed", mod.calendarFeedStatus],
  ];
  const out: ConnectionStatus[] = [];
  for (const [kind, fn] of kinds) {
    if (typeof fn !== "function") {
      out.push(emptyStatus(kind));
      continue;
    }
    try {
      out.push(await fn(db, personId));
    } catch {
      out.push(emptyStatus(kind));
    }
  }
  return out;
}

// ---- CalDAV sync: push kind="event" reminders as VEVENTs -------------------------

interface LinkRow {
  localId: string;
  remoteUrl: string;
  etag: string | null;
  syncedAt: string | null;
}

interface EventRow {
  id: string;
  text: string;
  dueAt: string;
  endAt: string | null;
  done: number;
  category: string | null;
  updatedAt: string | null;
  createdAt: string;
}

export interface ICloudSyncResult {
  ok: boolean;
  skipped?: "not-connected" | "no-write-calendar";
  pushed: number;
  updated: number;
  deleted: number;
  error?: string;
}

function eventEndAt(row: EventRow): string {
  if (row.endAt && Date.parse(row.endAt) > Date.parse(row.dueAt)) return row.endAt;
  return new Date(Date.parse(row.dueAt) + 3600_000).toISOString();
}

function eventIcs(personId: string, row: EventRow): string {
  return buildVEvent({
    uid: `yaren-${personId}-${row.id}@yaren`,
    title: row.text,
    startIso: row.dueAt,
    endIso: eventEndAt(row),
    description: `Yaren · ${row.category ?? "Allgemein"}`,
  });
}

function eventRows(db: Db, personId: string): EventRow[] {
  return db
    .prepare(
      `SELECT id, text, dueAt, endAt, done, category, updatedAt, createdAt
       FROM reminders WHERE personId = ? AND kind = 'event' ORDER BY dueAt ASC`,
    )
    .all(personId) as EventRow[];
}

function linkRows(db: Db, personId: string): Map<string, LinkRow> {
  const rows = db
    .prepare("SELECT localId, remoteUrl, etag, syncedAt FROM connection_links WHERE personId = ?")
    .all(personId) as LinkRow[];
  return new Map(rows.map((r) => [r.localId, r]));
}

function upsertLink(db: Db, personId: string, localId: string, remoteUrl: string, etag: string | null, syncedAt: string): void {
  db.prepare(
    `INSERT OR REPLACE INTO connection_links (personId, localId, remoteUrl, etag, syncedAt)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(personId, localId, remoteUrl, etag, syncedAt);
}

function deleteLink(db: Db, personId: string, localId: string): void {
  db.prepare("DELETE FROM connection_links WHERE personId = ? AND localId = ?").run(personId, localId);
}

export async function syncICloudCalendar(
  db: Db,
  personId: string,
  now: () => Date = () => new Date(),
  clientFactory: ((email: string, appPassword: string) => Promise<CalDavClient>) | null = null,
): Promise<ICloudSyncResult> {
  const row = getConnection(db, personId, "icloud-calendar");
  if (!row?.secretEnc) return { ok: true, skipped: "not-connected", pushed: 0, updated: 0, deleted: 0 };
  const cfg = calendarConfig(row);
  if (!cfg.writeCalendarId) return { ok: true, skipped: "no-write-calendar", pushed: 0, updated: 0, deleted: 0 };

  const syncedAt = now().toISOString();
  const finish = (result: ICloudSyncResult): ICloudSyncResult => {
    upsertConnection(db, {
      personId,
      kind: "icloud-calendar",
      lastSyncAt: result.ok || result.pushed + result.updated + result.deleted > 0 ? syncedAt : row.lastSyncAt,
      lastError: result.ok ? null : (result.error ?? "Unbekannter Fehler"),
    });
    return result;
  };

  let client: CalDavClient;
  try {
    const password = decryptSecret(row.secretEnc);
    client = await (clientFactory ?? ((e, p) => calDavClientFor(e, p)))(row.account ?? "", password);
  } catch (e) {
    const error = isCalDavAuthError(e)
      ? "Apple-ID oder app-spezifisches Passwort stimmt nicht."
      : "iCloud Kalender konnte nicht erreicht werden.";
    return finish({ ok: false, pushed: 0, updated: 0, deleted: 0, error });
  }

  const errors: string[] = [];
  let pushed = 0;
  let updated = 0;
  let deleted = 0;

  const rows = eventRows(db, personId);
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const links = linkRows(db, personId);

  // Links whose reminder is gone (or done) → delete the remote VEVENT.
  for (const [localId, link] of links) {
    const reminder = rowById.get(localId);
    if (reminder && reminder.done !== 1) continue;
    try {
      await client.deleteEvent(link.remoteUrl, link.etag);
      deleteLink(db, personId, localId);
      deleted += 1;
    } catch (e) {
      errors.push(`Termin ${localId}: ${e instanceof Error ? e.message : "löschen fehlgeschlagen"}`);
    }
  }

  for (const reminder of rows) {
    if (reminder.done === 1) continue; // handled above via its link
    const link = links.get(reminder.id);
    const changedAt = Date.parse(reminder.updatedAt ?? reminder.createdAt) || 0;
    const syncedAtMs = link ? Date.parse(link.syncedAt ?? "") || 0 : 0;
    if (link && changedAt <= syncedAtMs) continue;

    const ics = eventIcs(personId, reminder);
    try {
      if (!link) {
        const created = await client.createEvent(cfg.writeCalendarId, ics, `yaren-${reminder.id}.ics`);
        if (!created.url) throw new Error("Kalender hat keine Adresse geliefert.");
        upsertLink(db, personId, reminder.id, created.url, created.etag, syncedAt);
        pushed += 1;
      } else {
        const res = await client.updateEvent(link.remoteUrl, link.etag, ics);
        upsertLink(db, personId, reminder.id, link.remoteUrl, res.etag ?? link.etag, syncedAt);
        updated += 1;
      }
    } catch (e) {
      errors.push(`Termin ${reminder.text}: ${e instanceof Error ? e.message : "Sync fehlgeschlagen"}`);
    }
  }

  const ok = errors.length === 0;
  return finish({
    ok,
    pushed,
    updated,
    deleted,
    error: ok ? undefined : errors[0],
  });
}

const runningSync = new Set<string>();
const queuedSync = new Set<string>();

/** Fire-and-forget variant for bot tools and reminder writes; no-ops without a connection. */
export function syncICloudSoon(db: Db, personId: string, now: () => Date = () => new Date()): void {
  if (!directSyncEnabled()) return;
  const row = getConnection(db, personId, "icloud-calendar");
  if (!row?.secretEnc) return;
  if (runningSync.has(personId)) {
    queuedSync.add(personId);
    return;
  }
  runningSync.add(personId);
  void syncICloudCalendar(db, personId, now)
    .catch(() => {})
    .finally(() => {
      runningSync.delete(personId);
      if (queuedSync.delete(personId)) syncICloudSoon(db, personId, now);
    });
}

// ---- read path for Papatya's list_calendar ---------------------------------------

export interface ICloudEvent {
  id: string;
  calendar: string;
  title: string;
  start: string;
  end: string | null;
}

export interface ICloudListing {
  connected: boolean;
  events: ICloudEvent[];
  error?: string;
}

export async function listICloudCalendar(
  db: Db,
  personId: string,
  fromIso: string,
  toIso: string,
  clientFactory: ((email: string, appPassword: string) => Promise<CalDavClient>) | null = null,
): Promise<ICloudListing> {
  const row = getConnection(db, personId, "icloud-calendar");
  if (!row?.secretEnc) return { connected: false, events: [] };
  const cfg = calendarConfig(row);
  if (cfg.readCalendarIds.length === 0) return { connected: true, events: [] };

  let client: CalDavClient;
  try {
    const password = decryptSecret(row.secretEnc);
    client = await (clientFactory ?? ((e, p) => calDavClientFor(e, p)))(row.account ?? "", password);
  } catch (e) {
    const error = isCalDavAuthError(e)
      ? "Apple-ID oder app-spezifisches Passwort stimmt nicht."
      : "iCloud Kalender konnte nicht erreicht werden.";
    return { connected: true, events: [], error };
  }

  const nameById = new Map(cfg.calendars.map((c) => [c.id, c.name]));
  const events: ICloudEvent[] = [];
  const errors: string[] = [];
  for (const calendarId of cfg.readCalendarIds) {
    try {
      const objects = await client.events(calendarId, fromIso, toIso);
      for (const obj of objects) {
        const parsed = parseVEvent(obj.ics);
        if (!parsed || parsed.cancelled || !parsed.start) continue;
        events.push({
          id: `${obj.url}#${parsed.uid ?? obj.url}`,
          calendar: nameById.get(calendarId) ?? "Kalender",
          title: parsed.title,
          start: parsed.start,
          end: parsed.end,
        });
      }
    } catch (e) {
      errors.push(e instanceof Error ? e.message : "Kalender konnte nicht gelesen werden");
    }
  }
  events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return { connected: true, events, error: errors.length ? errors.join("; ") : undefined };
}

// ---- routes -----------------------------------------------------------------------

const KINDS = new Set<ConnectionKind>(["icloud-calendar", "reminders-shortcut", "calendar-feed"]);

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

export const registerConnections: RegisterFeature = (app, deps) => {
  const { db } = deps;

  app.get("/api/connections", async (c) => {
    const me = c.get("person");
    const statuses: ConnectionStatus[] = [
      calendarStatus(getConnection(db, me.id, "icloud-calendar")),
      ...(await bridgeStatuses(db, me.id)),
    ];
    return c.json(statuses);
  });

  app.post("/api/connections/icloud-calendar", async (c) => {
    const me = c.get("person");
    const body = await readJson(c);
    const email = typeof body?.email === "string" ? body.email.trim() : "";
    const appPassword = typeof body?.appPassword === "string" ? body.appPassword.trim() : "";
    if (!email || !appPassword) {
      return fail(c, 400, "Bitte Apple-ID und app-spezifisches Passwort angeben.");
    }

    let calendars;
    try {
      const client = await calDavClientFor(email, appPassword);
      calendars = await client.calendars();
    } catch (e) {
      if (isCalDavAuthError(e)) {
        return fail(c, 400, "Apple-ID oder app-spezifisches Passwort stimmt nicht.");
      }
      return fail(c, 400, "iCloud Kalender konnte nicht erreicht werden. Bitte später erneut versuchen.");
    }

    const infos = toCalendarInfo(calendars);
    if (infos.length === 0) {
      return fail(c, 400, "In diesem iCloud-Konto wurden keine Kalender mit Terminen gefunden.");
    }

    const writeCalendarId = defaultWriteCalendar(infos);
    upsertConnection(db, {
      personId: me.id,
      kind: "icloud-calendar",
      account: email,
      secretEnc: encryptSecret(appPassword),
      config: {
        readCalendarIds: infos.map((cal) => cal.id),
        writeCalendarId,
        calendars: infos,
      },
      lastSyncAt: null,
      lastError: null,
    });
    return c.json(calendarStatus(getConnection(db, me.id, "icloud-calendar")));
  });

  app.patch("/api/connections/icloud-calendar", async (c) => {
    const me = c.get("person");
    const row = getConnection(db, me.id, "icloud-calendar");
    if (!row?.secretEnc) return fail(c, 404, "iCloud Kalender ist nicht verbunden.");
    const body = await readJson(c);
    if (!body) return fail(c, 400, "Ungültige Anfrage.");

    const cfg = calendarConfig(row);
    const knownIds = new Set(cfg.calendars.map((cal) => cal.id));

    if (body.readCalendarIds !== undefined) {
      if (
        !Array.isArray(body.readCalendarIds) ||
        !body.readCalendarIds.every((id) => typeof id === "string" && knownIds.has(id))
      ) {
        return fail(c, 400, "Unbekannter Kalender.");
      }
      cfg.readCalendarIds = [...new Set(body.readCalendarIds as string[])];
    }
    if (body.writeCalendarId !== undefined) {
      if (body.writeCalendarId === null) {
        cfg.writeCalendarId = defaultWriteCalendar(cfg.calendars);
      } else if (typeof body.writeCalendarId === "string" && knownIds.has(body.writeCalendarId)) {
        cfg.writeCalendarId = body.writeCalendarId;
      } else {
        return fail(c, 400, "Unbekannter Kalender.");
      }
    }

    upsertConnection(db, {
      personId: me.id,
      kind: "icloud-calendar",
      config: {
        readCalendarIds: cfg.readCalendarIds,
        writeCalendarId: cfg.writeCalendarId,
        calendars: cfg.calendars,
      },
    });
    return c.json(calendarStatus(getConnection(db, me.id, "icloud-calendar")));
  });

  app.delete("/api/connections/:kind", (c) => {
    const me = c.get("person");
    const kind = c.req.param("kind");
    if (!KINDS.has(kind as ConnectionKind)) return fail(c, 404, "Unbekannte Verbindung.");
    db.prepare("DELETE FROM connections WHERE personId = ? AND kind = ?").run(me.id, kind);
    if (kind === "icloud-calendar") {
      db.prepare("DELETE FROM connection_links WHERE personId = ?").run(me.id);
    }
    return c.body(null, 204);
  });

  app.post("/api/connections/icloud-calendar/sync", async (c) => {
    const me = c.get("person");
    if (!getConnection(db, me.id, "icloud-calendar")?.secretEnc) {
      return fail(c, 404, "iCloud Kalender ist nicht verbunden.");
    }
    await syncICloudCalendar(db, me.id, deps.now);
    return c.json(calendarStatus(getConnection(db, me.id, "icloud-calendar")));
  });
};
