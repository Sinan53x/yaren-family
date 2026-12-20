import { sendNotification, setVapidDetails } from "web-push";
import type { Context } from "hono";
import { randomId, type Db } from "./db";
import type { AppEnv, RegisterFeature } from "./features/types";
import { addDaysIso, generateInboxItems } from "./features/household-tools";
import { botById } from "../shared/bots";
import type { PersonId } from "../shared/types";

// ---- VAPID ------------------------------------------------------------------------

interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export function vapidConfig(env: NodeJS.ProcessEnv = process.env): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: env.VAPID_SUBJECT?.trim() || "mailto:yaren@localhost" };
}

let vapidReady = false;
function ensureVapid(): boolean {
  const v = vapidConfig();
  if (!v) return false;
  if (!vapidReady) {
    setVapidDetails(v.subject, v.publicKey, v.privateKey);
    vapidReady = true;
  }
  return true;
}

// ---- Sender ------------------------------------------------------------------------

export interface PushEndpoint {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
}

export interface PushSender {
  /** Resolves on 2xx; rejects with an error exposing `statusCode` on HTTP failures. */
  send(sub: PushEndpoint, payload: string): Promise<void>;
}

export function createWebPushSender(): PushSender | null {
  if (!ensureVapid()) return null;
  return {
    async send(sub, payload) {
      await sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, payload);
    },
  };
}

// Tests inject a fake sender; undefined means "use the real one (or none without VAPID)".
let senderOverride: PushSender | null | undefined;
export function setPushSender(sender: PushSender | null | undefined): void {
  senderOverride = sender;
}

function resolveSender(): PushSender | null {
  return senderOverride !== undefined ? senderOverride : createWebPushSender();
}

interface SubscriptionRow {
  id: string;
  personId: string;
  endpoint: string;
  keys: string;
}

function subscriptionsOf(db: Db, personId: string): PushEndpoint[] {
  const rows = db
    .prepare("SELECT endpoint, keys FROM push_subscriptions WHERE personId = ?")
    .all(personId) as { endpoint: string; keys: string }[];
  const out: PushEndpoint[] = [];
  for (const r of rows) {
    try {
      const keys = JSON.parse(r.keys) as { p256dh?: string; auth?: string };
      if (keys.p256dh && keys.auth) out.push({ endpoint: r.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } });
    } catch {
      /* skip malformed row */
    }
  }
  return out;
}

function statusCodeOf(e: unknown): number | null {
  const s = (e as { statusCode?: unknown; status?: unknown })?.statusCode ?? (e as { status?: unknown })?.status;
  return typeof s === "number" ? s : null;
}

/** Sends a payload to every device of `personId`; drops subscriptions the push service reports gone. */
export async function sendToPerson(db: Db, personId: PersonId, payload: PushPayload, sender: PushSender): Promise<number> {
  let sent = 0;
  for (const sub of subscriptionsOf(db, personId)) {
    try {
      await sender.send(sub, JSON.stringify(payload));
      sent++;
    } catch (e) {
      const code = statusCodeOf(e);
      if (code === 404 || code === 410) {
        db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(sub.endpoint);
      } else {
        console.error("Push send failed:", e instanceof Error ? e.message : e);
      }
    }
  }
  return sent;
}

/** Used by inbox actions (e.g. "Mama fragen"): push to a person's devices. No-op without a sender. */
export async function notifyPerson(db: Db, personId: PersonId, payload: PushPayload, sender?: PushSender | null): Promise<void> {
  const s = sender !== undefined ? sender : resolveSender();
  if (!s) return;
  await sendToPerson(db, personId, payload, s);
}

// ---- Routes --------------------------------------------------------------------------

function fail(c: Context<AppEnv>, status: 400 | 404 | 500, message: string) {
  return c.json({ error: message }, status);
}

export const registerPush: RegisterFeature = (app, deps) => {
  const { db } = deps;

  app.get("/api/push/key", (c) => {
    const v = vapidConfig();
    if (!v) return fail(c, 500, "Push ist nicht eingerichtet.");
    return c.json({ publicKey: v.publicKey });
  });

  app.post("/api/push/subscribe", async (c) => {
    let body: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, "Ungültige Anfrage.");
    }
    const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
    const p256dh = typeof body.keys?.p256dh === "string" ? body.keys.p256dh : "";
    const auth = typeof body.keys?.auth === "string" ? body.keys.auth : "";
    if (!endpoint.startsWith("https://") || !p256dh || !auth) {
      return fail(c, 400, "Das Abonnement ist unvollständig.");
    }
    const me = c.get("person");
    db.prepare(
      `INSERT INTO push_subscriptions (id, personId, endpoint, keys, createdAt) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET personId = excluded.personId, keys = excluded.keys`,
    ).run(randomId(), me.id, endpoint, JSON.stringify({ p256dh, auth }), new Date().toISOString());
    return c.body(null, 204);
  });

  app.delete("/api/push/subscribe", async (c) => {
    let body: { endpoint?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, "Ungültige Anfrage.");
    }
    const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
    if (!endpoint) return fail(c, 400, "Ungültige Anfrage.");
    db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND personId = ?").run(endpoint, c.get("person").id);
    return c.body(null, 204);
  });

  app.post("/api/push/test", async (c) => {
    const sender = resolveSender();
    if (!sender) return fail(c, 500, "Push ist nicht eingerichtet.");
    await sendToPerson(db, c.get("person").id, { title: "Yaren", body: "Mitteilungen sind an.", url: "/" }, sender);
    return c.body(null, 204);
  });
};

// ---- Scheduler -------------------------------------------------------------------------

interface ReminderRow {
  id: string;
  personId: string;
  text: string;
  dueAt: string;
  repeat: string | null;
  done: number;
  lastFiredAt: string | null;
}

/** Adds `days` to an ISO instant, keeping the Berlin wall time (DST-safe). */
function addRepeat(iso: string, days: number): string {
  return addDaysIso(iso, days);
}

/** Claims a dedupe key in push_log; false when it was already sent. */
function claimPush(db: Db, key: string, nowIso: string): boolean {
  const res = db.prepare("INSERT OR IGNORE INTO push_log (key, sentAt) VALUES (?, ?)").run(key, nowIso);
  return res.changes > 0;
}

/** Fires due reminders once per occurrence and rolls daily/weekly schedules forward. */
export async function fireDueReminders(db: Db, now: Date, sender: PushSender | null): Promise<number> {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const rows = db.prepare("SELECT * FROM reminders").all() as ReminderRow[];
  let fired = 0;
  for (const r of rows) {
    const dueMs = Date.parse(r.dueAt);
    if (Number.isNaN(dueMs) || dueMs > nowMs) continue;
    const isRepeat = r.repeat === "daily" || r.repeat === "weekly";
    const occurrenceFired = r.lastFiredAt === r.dueAt;
    if (!r.done && !occurrenceFired && sender) {
      const key = `reminder:${r.id}:${r.dueAt}`;
      if (claimPush(db, key, nowIso)) {
        await sendToPerson(
          db,
          r.personId as PersonId,
          { title: "Papatya erinnert", body: r.text, url: "/bot/papatya" },
          sender,
        );
        fired++;
      }
    }
    if (isRepeat) {
      // Roll the schedule forward past `now`; the new occurrence starts undone.
      const step = r.repeat === "daily" ? 1 : 7;
      let cursor = r.dueAt;
      let guard = 0;
      do {
        cursor = addRepeat(cursor, step);
        guard++;
      } while (Date.parse(cursor) <= nowMs && guard < 3700);
      db.prepare("UPDATE reminders SET dueAt = ?, done = 0, lastFiredAt = ? WHERE id = ?").run(
        cursor,
        r.dueAt,
        r.id,
      );
    } else if (!occurrenceFired) {
      // Once-only reminder: mark this occurrence as fired (done stays untouched so it can go overdue).
      db.prepare("UPDATE reminders SET lastFiredAt = ? WHERE id = ?").run(r.dueAt, r.id);
    }
  }
  return fired;
}

/** Pushes every unresolved, not-yet-pushed inbox item to its owner's devices. */
export async function pushNewInboxItems(db: Db, now: Date, sender: PushSender | null): Promise<number> {
  if (!sender) return 0;
  const rows = db
    .prepare("SELECT * FROM inbox WHERE resolvedAt IS NULL AND pushedAt IS NULL")
    .all() as { id: string; personId: string; botId: string; title: string; body: string }[];
  let pushed = 0;
  for (const row of rows) {
    const botName = botById(row.botId)?.name ?? "Yaren";
    const body = row.body ? `${row.title} — ${row.body}` : row.title;
    await sendToPerson(db, row.personId as PersonId, { title: botName, body: body.slice(0, 200), url: "/inbox" }, sender);
    db.prepare("UPDATE inbox SET pushedAt = ? WHERE id = ?").run(now.toISOString(), row.id);
    pushed++;
  }
  return pushed;
}

export interface PushTickResult {
  remindersFired: number;
  inboxPushed: number;
}

/** One scheduler pass: fire due reminders, generate inbox items, push new ones. */
export async function pushTick(db: Db, now: Date, sender?: PushSender | null): Promise<PushTickResult> {
  const s = sender !== undefined ? sender : resolveSender();
  const remindersFired = await fireDueReminders(db, now, s);
  generateInboxItems(db, now);
  const inboxPushed = await pushNewInboxItems(db, now, s);
  return { remindersFired, inboxPushed };
}

/** Starts the 60 s scheduler. Returns a stop function. Never called from tests. */
export function startPushScheduler(opts: {
  db: Db;
  now?: () => Date;
  intervalMs?: number;
  sender?: PushSender | null;
}): () => void {
  const now = opts.now ?? (() => new Date());
  const run = () => {
    pushTick(opts.db, now(), opts.sender).catch((e) => console.error("Push-Scheduler:", e));
  };
  run();
  const timer = setInterval(run, opts.intervalMs ?? 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
