import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { createApp } from "./app";
import { createInvite, openDb, type Db } from "./db";
import { buildCalendarFeed, icsUtc } from "./feed";
import { shortcutPlistXml } from "./shortcut";
import {
  calendarFeedStatus,
  reminderShortcutStatus,
} from "./features/reminders-bridge";
import { getConnection } from "./features/connections";
import type { Person } from "../shared/types";

let db: Db;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  db = openDb(":memory:");
  app = createApp(db);
});

function sessionCookie(setCookie: string | null): string {
  expect(setCookie).toBeTruthy();
  return setCookie!.split(";")[0]!;
}

async function login(personId: string): Promise<string> {
  const invite = createInvite(db, personId);
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: invite.code }),
  });
  expect(res.status).toBe(200);
  return sessionCookie(res.headers.get("set-cookie"));
}

function addReminder(personId: string, text: string, dueAt = "2026-11-24T09:00:00+01:00", done = 0) {
  const id = `r-${Math.random().toString(36).slice(2, 10)}`;
  db.prepare(
    `INSERT INTO reminders (id, personId, category, text, dueAt, repeat, done, kind, endAt, updatedAt, lastFiredAt, createdAt)
     VALUES (?, ?, 'Allgemein', ?, ?, NULL, ?, 'reminder', NULL, NULL, NULL, ?)`,
  ).run(id, personId, text, dueAt, done, new Date().toISOString());
  return id;
}

async function installShortcut(cookie: string): Promise<{ token: string; body: string }> {
  const prev = process.env.YAREN_SHORTCUT_UNSIGNED;
  process.env.YAREN_SHORTCUT_UNSIGNED = "1";
  try {
    const res = await app.request("/api/connections/reminders-shortcut/install", {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    const row = getConnection(db, "mama", "reminders-shortcut");
    expect(row?.token).toBeTruthy();
    return { token: row!.token!, body };
  } finally {
    if (prev === undefined) delete process.env.YAREN_SHORTCUT_UNSIGNED;
    else process.env.YAREN_SHORTCUT_UNSIGNED = prev;
  }
}

describe("reminders bridge", () => {
  it("installs a signed shortcut file carrying the personal token", async () => {
    const cookie = await login("mama");
    const { token, body } = await installShortcut(cookie);
    expect(body).toContain("WFWorkflowActions");
    expect(body).toContain("is.workflow.actions.addnewreminder");
    expect(body).toContain(token);
    expect(body).toContain("?token=");
    expect(body).toContain("/api/bridge/reminders");
    expect(res_hint(body)).toContain("Yaren Erinnerungen");
  });

  it("serves add/complete over the token without a session cookie", async () => {
    const cookie = await login("mama");
    const { token } = await installShortcut(cookie);
    const open = addReminder("mama", "Tabletten nehmen");
    addReminder("mama", "Schon erledigt", undefined, 1);
    addReminder("deniz", "Nicht für Mama");

    const res = await app.request(`/api/bridge/reminders?token=${token}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      add: { id: string; title: string; notes: string; dueAt: string; listName: string }[];
      complete: string[];
    };
    expect(body.add.map((a) => a.id)).toEqual([open]);
    expect(body.add[0]).toMatchObject({ title: "Tabletten nehmen", listName: "Yaren" });
    expect(body.complete).toEqual([]);

    // Bearer auth works too, and a wrong token is rejected.
    const bearer = await app.request("/api/bridge/reminders", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(bearer.status).toBe(200);
    const bad = await app.request("/api/bridge/reminders?token=wrong");
    expect(bad.status).toBe(401);
  });

  it("acks exported ids so they are not sent again", async () => {
    const cookie = await login("mama");
    const { token } = await installShortcut(cookie);
    const id = addReminder("mama", "Einkaufen");

    const ack = await app.request("/api/bridge/reminders/ack?token=" + token, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ exported: [id] }),
    });
    expect(ack.status).toBe(200);

    const res = await app.request(`/api/bridge/reminders?token=${token}`);
    const body = (await res.json()) as { add: unknown[] };
    expect(body.add).toEqual([]);
    const exportedAt = db.prepare("SELECT exportedAt FROM reminders WHERE id = ?").get(id) as {
      exportedAt: string | null;
    };
    expect(exportedAt.exportedAt).toBeTruthy();
  });

  it("marks completions by title and reports them in complete", async () => {
    const cookie = await login("mama");
    const { token } = await installShortcut(cookie);
    const id = addReminder("mama", "Treppe putzen");
    db.prepare("UPDATE reminders SET exportedAt = ? WHERE id = ?").run(
      new Date().toISOString(),
      id,
    );

    const res = await app.request("/api/bridge/reminders/completed?token=" + token, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ titles: "Treppe putzen" }), // string form, like the Shortcut sends
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { completed: number }).completed).toBe(1);

    const done = db.prepare("SELECT done FROM reminders WHERE id = ?").get(id) as { done: number };
    expect(done.done).toBe(1);

    const list = await app.request(`/api/bridge/reminders?token=${token}`);
    const body = (await list.json()) as { complete: string[] };
    expect(body.complete).toEqual([id]);
  });

  it("imports Apple-side reminders and dedupes by title + due", async () => {
    const cookie = await login("mama");
    const { token } = await installShortcut(cookie);

    const res = await app.request("/api/bridge/reminders/import?token=" + token, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        items: [
          { title: "Vom Apple", dueAt: "2026-11-25T18:00:00+01:00" },
          { title: "Vom Apple", dueAt: "2026-11-25T18:00:00+01:00" },
          { title: "Ohne Datum" },
        ],
      }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean; imported: number; skipped: number })).toMatchObject({
      imported: 2,
      skipped: 1,
    });

    // Imported rows are pre-marked exported so the shortcut never pushes them back.
    const rows = db.prepare("SELECT text, exportedAt FROM reminders WHERE personId = 'mama'").all() as {
      text: string;
      exportedAt: string | null;
    }[];
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.exportedAt)).toBe(true);
  });

  it("updates lastSeenAt on every bridge call", async () => {
    const cookie = await login("mama");
    const { token } = await installShortcut(cookie);
    await app.request(`/api/bridge/reminders?token=${token}`);
    const status = reminderShortcutStatus(db, "mama");
    expect(status.connected).toBe(true);
    expect(status.lastSeenAt).toBeTruthy();
  });
});

describe("calendar feed", () => {
  it("returns a webcal url and serves ICS without a session", async () => {
    const cookie = await login("mama");
    addReminder("mama", "Milch kaufen", "2026-11-24T09:00:00+01:00");
    const doneId = addReminder("mama", "Erledigt", undefined, 1);
    void doneId;

    const res = await app.request("/api/connections/calendar-feed", { headers: { cookie } });
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(url).toMatch(/^webcal:\/\/.*\/feed\/.+\.ics$/);

    const token = url.split("/feed/")[1]!.replace(/\.ics$/, "");
    const feed = await app.request(`/feed/${token}.ics`);
    expect(feed.status).toBe(200);
    const ics = await feed.text();
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("SUMMARY:Milch kaufen");
    expect(ics).toContain("VALARM");
    expect(ics).not.toContain("SUMMARY:Erledigt");

    const bad = await app.request("/feed/nope.ics");
    expect(bad.status).toBe(404);
    expect(calendarFeedStatus(db, "mama").connected).toBe(true);
  });
});

describe("shortcut plist", () => {
  it("builds a plist with the expected actions", () => {
    const xml = shortcutPlistXml({ baseUrl: "https://yaren.test", token: "tok123" });
    for (const id of [
      "is.workflow.actions.downloadurl",
      "is.workflow.actions.getvalueforkey",
      "is.workflow.actions.repeat.each",
      "is.workflow.actions.addnewreminder",
      "is.workflow.actions.filter.reminders",
      "is.workflow.actions.properties.reminders",
      "is.workflow.actions.notification",
      "is.workflow.actions.text.combine",
      "is.workflow.actions.appendvariable",
    ]) {
      expect(xml).toContain(id);
    }
    expect(xml).toContain("Yaren");
    expect(xml).toContain("WFWorkflowIcon");
  });
});

describe("ics", () => {
  it("formats VEVENTs for events and reminders", () => {
    const ics = buildCalendarFeed([
      { id: "a", text: "Arzt, morgen", dueAt: "2026-11-24T09:00:00+01:00", endAt: "2026-11-24T09:30:00+01:00", kind: "event", done: 0 },
      { id: "b", text: "Tabletten", dueAt: "2026-11-24T08:00:00+01:00", endAt: null, kind: "reminder", done: 0 },
    ]);
    expect(ics).toContain("DTSTART:20261124T080000Z");
    expect(ics).toContain("DTEND:20261124T071500Z");
    expect(ics).toContain("VALARM");
    expect(icsUtc("2026-11-24T09:00:00+01:00")).toBe("20261124T080000Z");
  });
});

function res_hint(body: string): string {
  const m = body.match(/<key>WFWorkflowName<\/key>\s*<string>([^<]*)<\/string>/);
  return m?.[1] ?? "";
}
