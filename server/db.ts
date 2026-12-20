import { migrateFeatures } from "./features";
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Person, PersonId } from "../shared/types";

export type Db = Database.Database;

export const DB_PATH = "data/yaren.db";

const MIGRATIONS = `
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','member')),
  simpleMode INTEGER NOT NULL DEFAULT 0,
  locale TEXT NOT NULL DEFAULT 'de'
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  personId TEXT NOT NULL REFERENCES people(id),
  createdAt TEXT NOT NULL,
  expiresAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL,
  personId TEXT NOT NULL REFERENCES people(id),
  expiresAt TEXT NOT NULL,
  usedAt TEXT
);
CREATE TABLE IF NOT EXISTS meals (
  id TEXT PRIMARY KEY,
  personId TEXT NOT NULL REFERENCES people(id),
  raw TEXT NOT NULL,
  what TEXT NOT NULL,
  items TEXT NOT NULL,
  eatenAt TEXT NOT NULL,
  slot TEXT NOT NULL,
  timeSource TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT
);
CREATE INDEX IF NOT EXISTS idx_meals_person ON meals(personId, deletedAt);
CREATE INDEX IF NOT EXISTS idx_meals_person_eaten ON meals(personId, deletedAt, eatenAt);
CREATE INDEX IF NOT EXISTS idx_invites_code ON invites(code);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  botId TEXT NOT NULL,
  personId TEXT NOT NULL REFERENCES people(id),
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  text TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(botId, personId, createdAt);
CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  personId TEXT NOT NULL REFERENCES people(id),
  text TEXT NOT NULL,
  dueAt TEXT NOT NULL,
  repeat TEXT CHECK (repeat IN ('daily','weekly')),
  done INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reminders_person ON reminders(personId, done, dueAt);
`;

export function openDb(path: string = DB_PATH): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.exec(MIGRATIONS);
  migrateMealItems(db);
  migrateFeatures(db);
  seedPeople(db);
  return db;
}

/** v0.1 stored items as a JSON array of plain strings; v0.2 wants MealItem
 *  objects ({name, qty}). Convert leftovers once; new rows are already objects. */
function migrateMealItems(db: Db): void {
  const rows = db.prepare("SELECT id, items FROM meals").all() as { id: string; items: string }[];
  const update = db.prepare("UPDATE meals SET items = ? WHERE id = ?");
  for (const row of rows) {
    let items: unknown;
    try {
      items = JSON.parse(row.items);
    } catch {
      continue;
    }
    if (!Array.isArray(items) || !items.some((i) => typeof i === "string")) continue;
    const converted = items.map((i) =>
      typeof i === "string" ? { name: i, qty: null } : i
    );
    update.run(JSON.stringify(converted), row.id);
  }
}

function seedPeople(db: Db): void {
  const insert = db.prepare(
    "INSERT OR IGNORE INTO people (id, name, role, simpleMode, locale, textSize) VALUES (?, ?, ?, ?, ?, ?)"
  );
  insert.run("deniz", "Deniz", "admin", 0, "de", "normal");
  insert.run("mama", "Mama", "member", 1, "de", "gross");
}

export function randomId(): string {
  return randomBytes(12).toString("base64url");
}

export function personRowToPerson(row: {
  id: string;
  name: string;
  role: string;
  simpleMode: number;
  locale: string;
  textSize: string;
}): Person {
  return {
    id: row.id as PersonId,
    name: row.name,
    role: row.role as Person["role"],
    simpleMode: row.simpleMode === 1,
    locale: row.locale as Person["locale"],
    textSize: row.textSize as Person["textSize"],
  };
}

export function getPerson(db: Db, id: string): Person | null {
  const row = db.prepare("SELECT * FROM people WHERE id = ?").get(id) as
    | Parameters<typeof personRowToPerson>[0]
    | undefined;
  return row ? personRowToPerson(row) : null;
}

export function createSession(db: Db, personId: string, ttlMs: number): string {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare(
    "INSERT INTO sessions (token, personId, createdAt, expiresAt) VALUES (?, ?, ?, ?)"
  ).run(token, personId, new Date(now).toISOString(), new Date(now + ttlMs).toISOString());
  return token;
}

export function getSessionPerson(db: Db, token: string): Person | null {
  const row = db
    .prepare(
      `SELECT p.* FROM sessions s JOIN people p ON p.id = s.personId
       WHERE s.token = ? AND s.expiresAt > ?`
    )
    .get(token, new Date().toISOString()) as
    | (Parameters<typeof personRowToPerson>[0] & { expiresAt: string })
    | undefined;
  return row ? personRowToPerson(row) : null;
}

export function deleteSession(db: Db, token: string): void {
  db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
}

export interface Invite {
  id: string;
  token: string;
  code: string;
  personId: string;
  expiresAt: string;
  usedAt: string | null;
}

const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 400 * 24 * 60 * 60 * 1000;

export function sessionTtlMs(): number {
  return SESSION_TTL_MS;
}

function randomCode(db: Db): string {
  for (;;) {
    const code = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
    const clash = db.prepare("SELECT 1 FROM invites WHERE code = ?").get(code);
    if (!clash) return code;
  }
}

export function createInvite(db: Db, personId: string, ttlMs = INVITE_TTL_MS): Invite {
  const invite: Invite = {
    id: randomId(),
    token: randomBytes(24).toString("base64url"),
    code: randomCode(db),
    personId,
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    usedAt: null,
  };
  db.prepare(
    "INSERT INTO invites (id, token, code, personId, expiresAt, usedAt) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(invite.id, invite.token, invite.code, personId, invite.expiresAt, null);
  return invite;
}

export function getInviteByToken(db: Db, token: string): Invite | null {
  const row = db.prepare("SELECT * FROM invites WHERE token = ?").get(token) as
    | Invite
    | undefined;
  return row ?? null;
}

export function getInviteByCode(db: Db, code: string): Invite | null {
  const row = db.prepare("SELECT * FROM invites WHERE code = ?").get(code) as
    | Invite
    | undefined;
  return row ?? null;
}

export function markInviteUsed(db: Db, id: string): void {
  db.prepare("UPDATE invites SET usedAt = ? WHERE id = ?").run(
    new Date().toISOString(),
    id
  );
}

export function isInviteExpired(invite: Invite): boolean {
  return new Date(invite.expiresAt).getTime() <= Date.now();
}

export function isInviteUsable(invite: Invite): boolean {
  return invite.usedAt === null && !isInviteExpired(invite);
}
