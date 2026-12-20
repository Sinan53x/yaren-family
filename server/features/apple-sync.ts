import type { Context } from "hono";
import type { Person } from "../../shared/types";
import { runEventKit, type EventKitResult, type EventKitRunner } from "../apple";
import { personRowToPerson, type Db } from "../db";
import { addColumn, type AppEnv, type MigrateFeature, type RegisterFeature } from "./types";

export function directSyncEnabled(): boolean {
  return process.env.YAREN_DIRECT_SYNC === "1";
}

const APPLE_SYNC_SCHEMA = `
CREATE TABLE IF NOT EXISTS apple_sync_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  remindersByPerson TEXT NOT NULL DEFAULT '{}',
  calendarByPerson TEXT NOT NULL DEFAULT '{}',
  lastSyncAt TEXT,
  lastError TEXT
);
CREATE TABLE IF NOT EXISTS apple_links (
  kind TEXT NOT NULL CHECK (kind IN ('reminder', 'event')),
  localId TEXT NOT NULL,
  externalId TEXT NOT NULL,
  personId TEXT NOT NULL,
  syncedAt TEXT NOT NULL,
  PRIMARY KEY (kind, localId)
);
CREATE INDEX IF NOT EXISTS idx_apple_links_external ON apple_links(kind, externalId);
`;

export const migrateAppleSync: MigrateFeature = (db) => {
  addColumn(db, "reminders", "kind", "TEXT NOT NULL DEFAULT 'reminder'");
  addColumn(db, "reminders", "endAt", "TEXT");
  addColumn(db, "reminders", "updatedAt", "TEXT");
  db.exec(APPLE_SYNC_SCHEMA);
  db.prepare("UPDATE reminders SET updatedAt = createdAt WHERE updatedAt IS NULL").run();
};

type SyncKind = "reminder" | "event";

interface AppleSyncConfig {
  enabled: boolean;
  remindersByPerson: Record<string, string>;
  calendarByPerson: Record<string, string>;
  lastSyncAt: string | null;
  lastError: string | null;
}

interface AppleLink {
  kind: SyncKind;
  localId: string;
  externalId: string;
  personId: string;
  syncedAt: string;
}

interface ReminderSyncRow {
  id: string;
  personId: string;
  category: string | null;
  text: string;
  dueAt: string;
  repeat: string | null;
  done: number;
  kind: string | null;
  endAt: string | null;
  createdAt: string;
  updatedAt: string | null;
}

export interface ApplePersonStatus {
  id: string;
  name: string;
  reminderListId: string | null;
  calendarId: string | null;
  reminderListTitle: string | null;
  calendarTitle: string | null;
  source: string | null;
}

export interface AppleStatus {
  ok: true;
  helper: "built" | "missing";
  permissions: { reminders: string; calendars: string } | null;
  connected: boolean;
  enabled: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  remindersByPerson: Record<string, string>;
  calendarByPerson: Record<string, string>;
  people: ApplePersonStatus[];
}

export interface AppleSyncResult {
  ok: boolean;
  skipped?: "disabled";
  pushed: number;
  pulled: number;
  deleted: number;
  error?: string;
  errors?: string[];
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function getConfig(db: Db): AppleSyncConfig {
  db.prepare(
    `INSERT OR IGNORE INTO apple_sync_config (id, enabled, remindersByPerson, calendarByPerson, lastSyncAt, lastError)
     VALUES (1, 0, '{}', '{}', NULL, NULL)`,
  ).run();
  const row = db
    .prepare("SELECT * FROM apple_sync_config WHERE id = 1")
    .get() as
    | {
        enabled: number;
        remindersByPerson: string;
        calendarByPerson: string;
        lastSyncAt: string | null;
        lastError: string | null;
      }
    | undefined;
  return {
    enabled: row?.enabled === 1,
    remindersByPerson: parseJson<Record<string, string>>(row?.remindersByPerson, {}),
    calendarByPerson: parseJson<Record<string, string>>(row?.calendarByPerson, {}),
    lastSyncAt: row?.lastSyncAt ?? null,
    lastError: row?.lastError ?? null,
  };
}

function saveConfig(db: Db, config: AppleSyncConfig): void {
  db.prepare(
    `INSERT OR REPLACE INTO apple_sync_config (id, enabled, remindersByPerson, calendarByPerson, lastSyncAt, lastError)
     VALUES (1, ?, ?, ?, ?, ?)`,
  ).run(
    config.enabled ? 1 : 0,
    JSON.stringify(config.remindersByPerson),
    JSON.stringify(config.calendarByPerson),
    config.lastSyncAt,
    config.lastError,
  );
}

function setConfigError(db: Db, error: string | null): void {
  const config = getConfig(db);
  config.lastError = error;
  saveConfig(db, config);
}

function allPeople(db: Db): Person[] {
  const rows = db.prepare("SELECT * FROM people ORDER BY rowid").all() as Parameters<typeof personRowToPerson>[0][];
  return rows.map(personRowToPerson);
}

function appleTitleForPerson(person: Person): string {
  return person.id === "deniz" ? "Yaren" : `Yaren – ${person.name}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord).filter((v): v is Record<string, unknown> => v !== null) : [];
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function asBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

function permissionAllowed(value: unknown): boolean {
  return value === "authorized" || value === "fullAccess";
}

function linkKind(kind: string): SyncKind | null {
  return kind === "reminder" || kind === "event" ? kind : null;
}

function allLinks(db: Db): AppleLink[] {
  const rows = db.prepare("SELECT * FROM apple_links").all() as {
    kind: string;
    localId: string;
    externalId: string;
    personId: string;
    syncedAt: string;
  }[];
  return rows
    .map((row) => ({ ...row, kind: linkKind(row.kind) }))
    .filter((row): row is AppleLink => row.kind !== null);
}

function getLink(db: Db, kind: SyncKind, localId: string): AppleLink | null {
  const row = db
    .prepare("SELECT * FROM apple_links WHERE kind = ? AND localId = ?")
    .get(kind, localId) as
    | { kind: string; localId: string; externalId: string; personId: string; syncedAt: string }
    | undefined;
  const kindValue = row ? linkKind(row.kind) : null;
  return row && kindValue ? { ...row, kind: kindValue } : null;
}

function upsertLink(db: Db, link: AppleLink): void {
  db.prepare(
    `INSERT OR REPLACE INTO apple_links (kind, localId, externalId, personId, syncedAt)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(link.kind, link.localId, link.externalId, link.personId, link.syncedAt);
}

function deleteLink(db: Db, kind: SyncKind, localId: string): void {
  db.prepare("DELETE FROM apple_links WHERE kind = ? AND localId = ?").run(kind, localId);
}

function reminderRows(db: Db): ReminderSyncRow[] {
  return db
    .prepare(
      `SELECT id, personId, category, text, dueAt, repeat, done, kind, endAt, createdAt, updatedAt
       FROM reminders ORDER BY createdAt ASC`,
    )
    .all() as ReminderSyncRow[];
}

function syncKindOf(row: ReminderSyncRow): SyncKind {
  return row.kind === "event" ? "event" : "reminder";
}

function eventEndAt(row: ReminderSyncRow): string {
  if (row.endAt && Date.parse(row.endAt) > Date.parse(row.dueAt)) return row.endAt;
  return new Date(Date.parse(row.dueAt) + 60 * 60 * 1000).toISOString();
}

function firstError(result: EventKitResult): string {
  return result.error ?? "Unbekannter Fehler";
}

export async function appleStatus(
  db: Db,
  runner: EventKitRunner = runEventKit,
): Promise<AppleStatus> {
  const config = getConfig(db);
  const statusResult = await runner("status", {});
  const helper: AppleStatus["helper"] = statusResult.ok || statusResult.error !== "not built" ? "built" : "missing";
  const permissions =
    statusResult.ok && asRecord(statusResult)
      ? {
          reminders: asString(statusResult.reminders) ?? "unknown",
          calendars: asString(statusResult.calendars) ?? "unknown",
        }
      : null;

  let reminderLists: Record<string, unknown>[] = [];
  let calendars: Record<string, unknown>[] = [];
  if (helper === "built") {
    const lists = await runner("lists", {});
    if (lists.ok) {
      reminderLists = asRecords(lists.reminderLists);
      calendars = asRecords(lists.calendars);
    }
  }

  const people = allPeople(db).map((person) => {
    const reminderListId = config.remindersByPerson[person.id] ?? null;
    const calendarId = config.calendarByPerson[person.id] ?? null;
    const reminderList = reminderLists.find((entry) => asString(entry.id) === reminderListId);
    const calendar = calendars.find((entry) => asString(entry.id) === calendarId);
    return {
      id: person.id,
      name: person.name,
      reminderListId,
      calendarId,
      reminderListTitle: reminderList ? asString(reminderList.title) : null,
      calendarTitle: calendar ? asString(calendar.title) : null,
      source: (calendar ?? reminderList) ? asString((calendar ?? reminderList)!.source) : null,
    } satisfies ApplePersonStatus;
  });

  const connected =
    config.enabled &&
    permissionAllowed(permissions?.reminders) &&
    permissionAllowed(permissions?.calendars);

  return {
    ok: true,
    helper,
    permissions,
    connected,
    enabled: config.enabled,
    lastSyncAt: config.lastSyncAt,
    lastError: config.lastError,
    remindersByPerson: config.remindersByPerson,
    calendarByPerson: config.calendarByPerson,
    people,
  };
}

interface RemoteReminder {
  externalId: string;
  completed: boolean;
  lastModified: string | null;
  completionDate: string | null;
}

function remoteReminder(value: Record<string, unknown>): RemoteReminder | null {
  const externalId = asString(value.externalId);
  if (!externalId) return null;
  return {
    externalId,
    completed: asBoolean(value.completed),
    lastModified: asString(value.lastModified) ?? asString(value.completionDate),
    completionDate: asString(value.completionDate),
  };
}

function localTimestamp(row: ReminderSyncRow): number {
  return Date.parse(row.updatedAt ?? row.createdAt ?? "") || 0;
}

function remoteTimestamp(remote: RemoteReminder): number {
  return Date.parse(remote.lastModified ?? remote.completionDate ?? "") || 0;
}

async function fetchRemoteReminders(
  config: AppleSyncConfig,
  runner: EventKitRunner,
): Promise<{ remote: Map<string, RemoteReminder>; errors: string[] }> {
  const remote = new Map<string, RemoteReminder>();
  const errors: string[] = [];
  const listIds = [...new Set(Object.values(config.remindersByPerson))];
  for (const listId of listIds) {
    const result = await runner("reminders.fetch", { listId });
    if (!result.ok) {
      errors.push(`Apple-Liste ${listId}: ${firstError(result)}`);
      continue;
    }
    for (const item of asRecords(result.reminders)) {
      const reminder = remoteReminder(item);
      if (reminder) remote.set(reminder.externalId, reminder);
    }
  }
  return { remote, errors };
}

function pullCompletions(
  db: Db,
  rows: ReminderSyncRow[],
  links: AppleLink[],
  remote: Map<string, RemoteReminder>,
  syncedAt: string,
): { pulled: number; errors: string[] } {
  const errors: string[] = [];
  let pulled = 0;
  const rowById = new Map(rows.map((row) => [row.id, row]));

  for (const link of links) {
    if (link.kind !== "reminder") continue;
    const row = rowById.get(link.localId);
    if (!row || row.done === 1 || syncKindOf(row) !== link.kind) continue;
    const apple = remote.get(link.externalId);
    if (!apple?.completed) continue;
    if (remoteTimestamp(apple) < localTimestamp(row)) continue;

    const stamp = apple.lastModified ?? apple.completionDate ?? syncedAt;
    db.prepare("UPDATE reminders SET done = 1, updatedAt = ? WHERE id = ?").run(stamp, row.id);
    row.done = 1;
    row.updatedAt = stamp;
    db.prepare("UPDATE apple_links SET syncedAt = ? WHERE kind = ? AND localId = ?").run(stamp, link.kind, link.localId);
    pulled += 1;
  }
  return { pulled, errors };
}

async function pushRows(
  db: Db,
  config: AppleSyncConfig,
  rows: ReminderSyncRow[],
  runner: EventKitRunner,
  syncedAt: string,
): Promise<{ pushed: number; errors: string[] }> {
  const errors: string[] = [];
  let pushed = 0;

  for (const row of rows) {
    const kind = syncKindOf(row);
    const link = getLink(db, kind, row.id);
    const localChangedAt = Date.parse(row.updatedAt ?? row.createdAt) || 0;
    const linkedAt = link ? Date.parse(link.syncedAt) || 0 : 0;
    if (link && localChangedAt <= linkedAt) continue;

    const input: Record<string, unknown> =
      kind === "reminder"
        ? {
            listId: config.remindersByPerson[row.personId],
            externalId: link?.externalId,
            title: row.text,
            due: row.dueAt,
            recurrence: row.repeat === "daily" || row.repeat === "weekly" ? row.repeat : null,
            completed: row.done === 1,
          }
        : {
            calendarId: config.calendarByPerson[row.personId],
            externalId: link?.externalId,
            title: row.text,
            start: row.dueAt,
            end: eventEndAt(row),
          };

    if (kind === "reminder" && !input.listId) continue;
    if (kind === "event" && !input.calendarId) continue;

    const command = kind === "reminder" ? "reminders.upsert" : "events.upsert";
    const result = await runner(command, input);
    const externalId = result.ok ? asString(result.externalId) : null;
    if (!result.ok || !externalId) {
      errors.push(`${row.text}: ${result.ok ? "externalId fehlt" : firstError(result)}`);
      continue;
    }
    upsertLink(db, {
      kind,
      localId: row.id,
      externalId,
      personId: row.personId,
      syncedAt,
    });
    pushed += 1;
  }

  return { pushed, errors };
}

async function deleteStaleLinks(
  db: Db,
  rows: ReminderSyncRow[],
  runner: EventKitRunner,
): Promise<{ deleted: number; errors: string[] }> {
  const errors: string[] = [];
  let deleted = 0;
  const rowById = new Map(rows.map((row) => [row.id, row]));

  for (const link of allLinks(db)) {
    const row = rowById.get(link.localId);
    if (row && syncKindOf(row) === link.kind) continue;

    const command = link.kind === "reminder" ? "reminders.delete" : "events.delete";
    const result = await runner(command, { externalId: link.externalId });
    if (!result.ok) {
      errors.push(`Apple-Objekt ${link.externalId}: ${firstError(result)}`);
      continue;
    }
    deleteLink(db, link.kind, link.localId);
    deleted += 1;
  }

  return { deleted, errors };
}

async function doSync(
  db: Db,
  now: () => Date,
  runner: EventKitRunner,
): Promise<AppleSyncResult> {
  const config = getConfig(db);
  const syncedAt = now().toISOString();
  if (!config.enabled) {
    return { ok: true, skipped: "disabled", pushed: 0, pulled: 0, deleted: 0 };
  }

  const status = await runner("status", {});
  if (!status.ok) {
    setConfigError(db, firstError(status));
    return { ok: false, pushed: 0, pulled: 0, deleted: 0, error: firstError(status) };
  }
  if (!permissionAllowed(status.reminders) || !permissionAllowed(status.calendars)) {
    const error = "Apple-Berechtigung fehlt.";
    setConfigError(db, error);
    return { ok: false, pushed: 0, pulled: 0, deleted: 0, error };
  }

  const rows = reminderRows(db);
  const links = allLinks(db);
  const remote = await fetchRemoteReminders(config, runner);
  const pull = pullCompletions(db, rows, links, remote.remote, syncedAt);
  const push = await pushRows(db, config, rows, runner, syncedAt);
  const remove = await deleteStaleLinks(db, rows, runner);
  const errors = [...remote.errors, ...push.errors, ...remove.errors];
  const ok = errors.length === 0;

  saveConfig(db, {
    ...config,
    lastSyncAt: ok || pull.pulled > 0 || push.pushed > 0 || remove.deleted > 0 ? syncedAt : config.lastSyncAt,
    lastError: ok ? null : errors[0] ?? null,
  });

  return {
    ok,
    pushed: push.pushed,
    pulled: pull.pulled,
    deleted: remove.deleted,
    error: ok ? undefined : errors[0],
    errors: ok ? undefined : errors,
  };
}

let activeSync: Promise<AppleSyncResult> | null = null;

export function syncAppleNow(
  db: Db,
  now: () => Date = () => new Date(),
  runner: EventKitRunner = runEventKit,
): Promise<AppleSyncResult> {
  if (activeSync) return activeSync;
  activeSync = doSync(db, now, runner).finally(() => {
    activeSync = null;
  });
  return activeSync;
}

let syncQueued = false;

export function syncSoon(db: Db, now: () => Date = () => new Date(), runner: EventKitRunner = runEventKit): void {
  if (!directSyncEnabled()) return;
  if (!getConfig(db).enabled) return;
  if (activeSync) {
    syncQueued = true;
    return;
  }
  void syncAppleNow(db, now, runner)
    .catch(() => {})
    .finally(() => {
      if (syncQueued) {
        syncQueued = false;
        syncSoon(db, now, runner);
      }
    });
}

export function startAppleSync(deps: { db: Db; now?: () => Date }): () => void {
  if (!directSyncEnabled()) return () => {};
  const now = deps.now ?? (() => new Date());
  const tick = () => {
    void syncAppleNow(deps.db, now).catch(() => {});
  };
  const timer = setInterval(tick, 2 * 60 * 1000);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function listAppleCalendar(
  db: Db,
  person: Person,
  from: string,
  to: string,
  runner: EventKitRunner = runEventKit,
): Promise<{ ok: boolean; events: Record<string, unknown>[]; error?: string }> {
  const config = getConfig(db);
  if (!config.enabled) {
    return { ok: false, events: [], error: "Apple Kalender ist nicht verbunden." };
  }

  const status = await runner("status", {});
  if (!status.ok) {
    return { ok: false, events: [], error: firstError(status) };
  }
  if (!permissionAllowed(status.calendars)) {
    return { ok: false, events: [], error: "Apple-Berechtigung fehlt." };
  }

  const input: Record<string, unknown> = { from, to };
  if (person.role !== "admin") {
    const calendarId = config.calendarByPerson[person.id];
    if (!calendarId) {
      return { ok: false, events: [], error: "Für dich ist kein Yaren-Kalender verbunden." };
    }
    input.calendarIds = [calendarId];
  }

  const result = await runner("events.list", input);
  if (!result.ok) {
    return { ok: false, events: [], error: firstError(result) };
  }
  return { ok: true, events: asRecords(result.events) };
}

export interface ConnectAppleResult {
  ok: boolean;
  error?: string;
  status?: AppleStatus;
}

export async function connectApple(
  db: Db,
  now: () => Date = () => new Date(),
  runner: EventKitRunner = runEventKit,
): Promise<ConnectAppleResult> {
  const request = await runner("request", {}, { timeoutMs: 250_000 });
  if (!request.ok) {
    return { ok: false, error: firstError(request) };
  }

  const people = allPeople(db);
  const remindersByPerson: Record<string, string> = {};
  const calendarByPerson: Record<string, string> = {};
  for (const person of people) {
    const title = appleTitleForPerson(person);
    const ensured = await runner("ensure", { reminderListTitle: title, calendarTitle: title });
    const reminderListId = ensured.ok ? asString(ensured.reminderListId) : null;
    const calendarId = ensured.ok ? asString(ensured.calendarId) : null;
    if (!reminderListId || !calendarId) {
      return { ok: false, error: ensured.ok ? "Apple-IDs fehlen" : firstError(ensured) };
    }
    remindersByPerson[person.id] = reminderListId;
    calendarByPerson[person.id] = calendarId;
  }

  const config = getConfig(db);
  saveConfig(db, {
    ...config,
    enabled: true,
    remindersByPerson,
    calendarByPerson,
    lastError: null,
  });
  await syncAppleNow(db, now, runner);
  return { ok: true, status: await appleStatus(db, runner) };
}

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

function requireAdmin(c: Context<AppEnv>) {
  const person = c.get("person");
  return person.role === "admin" ? null : fail(c, 403, "Das darf nur Deniz.");
}

export const registerAppleSync: RegisterFeature = (app, deps) => {
  const { db } = deps;

  app.get("/api/apple/status", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    return c.json(await appleStatus(db));
  });

  app.post("/api/apple/connect", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    const result = await connectApple(db, deps.now);
    if (!result.ok) return fail(c, 500, result.error ?? "Apple konnte nicht verbunden werden.");
    return c.json(result.status);
  });

  app.post("/api/apple/sync", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    const result = await syncAppleNow(db, deps.now);
    return c.json(result);
  });

  app.patch("/api/apple/config", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    const body = await readJson(c);
    if (!body || typeof body.enabled !== "boolean") return fail(c, 400, "enabled fehlt.");
    const config = getConfig(db);
    config.enabled = body.enabled;
    saveConfig(db, config);
    if (config.enabled) syncSoon(db, deps.now);
    return c.json(await appleStatus(db));
  });
};

