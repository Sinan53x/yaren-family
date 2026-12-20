import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { createApp } from "./app";
import { createInvite, getPerson, openDb, type Db } from "./db";
import { decryptSecret, encryptSecret } from "./crypto";
import { setCalDavClientFactory, type CalDavCalendar, type CalDavClient, type CalDavObject } from "./caldav";
import { getConnection, getConnectionByToken, syncICloudSoon } from "./features/connections";
import { PAPATYA_TOOLS } from "./bots/papatya";
import type { ToolContext } from "./features/types";
import type { ConnectionStatus, Person } from "../shared/types";

const NOW = new Date("2026-11-23T10:00:00+01:00");
const KEY = Buffer.alloc(32, 7).toString("base64");

const CAL_HOME = "https://caldav.icloud.com/123/calendars/home/";
const CAL_YAREN = "https://caldav.icloud.com/123/calendars/yaren/";
const CAL_TODO = "https://caldav.icloud.com/123/calendars/reminders/";

function fakeCalendars(): CalDavCalendar[] {
  return [
    { id: CAL_HOME, name: "Privat", color: "#ff0000", components: ["VEVENT", "VTODO"] },
    { id: CAL_YAREN, name: "Yaren", color: null, components: ["VEVENT"] },
    { id: CAL_TODO, name: "Erinnerungen", color: null, components: ["VTODO"] },
  ];
}

interface FakeCalls {
  created: { calendarId: string; ics: string; filename: string }[];
  updated: { url: string; etag: string | null; ics: string }[];
  deleted: { url: string; etag?: string | null }[];
}

function fakeClient(cals: CalDavCalendar[] = fakeCalendars(), events: CalDavObject[] = []): { client: CalDavClient; calls: FakeCalls } {
  const calls: FakeCalls = { created: [], updated: [], deleted: [] };
  const objects = new Map<string, CalDavObject>(events.map((o) => [o.url, o]));
  let n = 0;
  const client: CalDavClient = {
    async calendars() {
      return cals;
    },
    async events(calendarId) {
      return [...objects.values()].filter((o) => o.url.startsWith(calendarId));
    },
    async createEvent(calendarId, ics, filename) {
      calls.created.push({ calendarId, ics, filename });
      const url = `${calendarId}${filename}`;
      objects.set(url, { url, etag: `"e${++n}"`, ics });
      return { url, etag: `"e${n}"` };
    },
    async updateEvent(objUrl, etag, ics) {
      calls.updated.push({ url: objUrl, etag, ics });
      const obj = objects.get(objUrl);
      if (obj) objects.set(objUrl, { ...obj, etag: `"e${++n}"`, ics });
      return { etag: `"e${n}"` };
    },
    async deleteEvent(objUrl, etag) {
      calls.deleted.push({ url: objUrl, etag });
      objects.delete(objUrl);
    },
  };
  return { client, calls };
}

let db: Db;
let app: ReturnType<typeof createApp>;
let savedKey: string | undefined;
let factory: ReturnType<typeof fakeClient>;

beforeEach(() => {
  savedKey = process.env.CONNECTIONS_KEY;
  process.env.CONNECTIONS_KEY = KEY;
  db = openDb(":memory:");
  app = createApp(db, { now: () => NOW });
  factory = fakeClient();
  setCalDavClientFactory(async () => factory.client);
});

afterEach(() => {
  setCalDavClientFactory(null);
  if (savedKey === undefined) delete process.env.CONNECTIONS_KEY;
  else process.env.CONNECTIONS_KEY = savedKey;
});

async function login(personId: string): Promise<string> {
  const invite = createInvite(db, personId);
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: invite.code }),
  });
  expect(res.status).toBe(200);
  return res.headers.get("set-cookie")!.split(";")[0]!;
}

const authed = (cookie: string) => ({ headers: { cookie } });
const json = (cookie: string) => ({ "content-type": "application/json", cookie });

function person(id: string): Person {
  const p = getPerson(db, id);
  expect(p).not.toBeNull();
  return p!;
}

async function connect(cookie: string, email = "deniz@example.com", appPassword = "abcd-efgh-ijkl-mnop") {
  const res = await app.request("/api/connections/icloud-calendar", {
    method: "POST",
    headers: json(cookie),
    body: JSON.stringify({ email, appPassword }),
  });
  return res;
}

function addEventReminder(personId: string, id: string, text: string, dueAt: string, extra: Partial<{ done: number; updatedAt: string; endAt: string | null }> = {}) {
  db.prepare(
    `INSERT INTO reminders (id, personId, category, text, dueAt, repeat, done, kind, endAt, updatedAt, lastFiredAt, createdAt)
     VALUES (?, ?, 'Allgemein', ?, ?, NULL, ?, 'event', ?, ?, NULL, ?)`,
  ).run(id, personId, text, dueAt, extra.done ?? 0, extra.endAt ?? null, extra.updatedAt ?? NOW.toISOString(), NOW.toISOString());
}

function toolCtx(p: Person): ToolContext {
  return { db, llm: null, now: () => NOW, person: p, botId: "papatya", emitCard: () => {} };
}

function tool(name: string) {
  const t = PAPATYA_TOOLS.find((x) => x.def.function.name === name);
  expect(t, `tool ${name}`).toBeDefined();
  return t!;
}

describe("crypto", () => {
  it("encrypts and decrypts secrets (AES-256-GCM)", () => {
    const enc = encryptSecret("secret-password", KEY);
    expect(enc).not.toContain("secret-password");
    expect(enc.split(".")).toHaveLength(3);
    expect(decryptSecret(enc, KEY)).toBe("secret-password");
    expect(() => decryptSecret(enc, Buffer.alloc(32, 9).toString("base64"))).toThrow();
    expect(() => decryptSecret(enc.replace(/.$/, "x"), KEY)).toThrow();
  });
});

describe("GET /api/connections", () => {
  it("returns one status per kind, all not connected initially", async () => {
    const cookie = await login("mama");
    const res = await app.request("/api/connections", authed(cookie));
    expect(res.status).toBe(200);
    const statuses = (await res.json()) as ConnectionStatus[];
    expect(statuses.map((s) => s.kind)).toEqual(["icloud-calendar", "reminders-shortcut", "calendar-feed"]);
    expect(statuses.every((s) => !s.connected)).toBe(true);
  });
});

describe("icloud-calendar connect", () => {
  it("verifies credentials, stores them encrypted and picks defaults", async () => {
    const cookie = await login("deniz");
    const res = await connect(cookie);
    expect(res.status).toBe(200);
    const status = (await res.json()) as ConnectionStatus;
    expect(status.connected).toBe(true);
    expect(status.account).toBe("deniz@example.com");
    // VTODO-only collection is excluded; "Yaren" is the write calendar.
    expect(status.calendars.map((c) => c.id)).toEqual([CAL_HOME, CAL_YAREN]);
    expect(status.writeCalendarId).toBe(CAL_YAREN);
    expect(status.readCalendarIds).toEqual([CAL_HOME, CAL_YAREN]);

    const row = getConnection(db, "deniz", "icloud-calendar")!;
    expect(row.secretEnc).toBeTruthy();
    expect(row.secretEnc).not.toContain("abcd-efgh-ijkl-mnop");
    expect(decryptSecret(row.secretEnc!)).toBe("abcd-efgh-ijkl-mnop");
  });

  it("rejects bad credentials with the German message", async () => {
    setCalDavClientFactory(async () => {
      throw Object.assign(new Error("Invalid credentials"), { status: 401 });
    });
    const cookie = await login("mama");
    const res = await connect(cookie, "mama@example.com");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(
      "Apple-ID oder app-spezifisches Passwort stimmt nicht.",
    );
    expect(getConnection(db, "mama", "icloud-calendar")).toBeNull();
  });

  it("is person-scoped: Mama never sees Deniz' connection", async () => {
    const deniz = await login("deniz");
    const mama = await login("mama");
    expect((await connect(deniz)).status).toBe(200);

    const mamaStatuses = (await (await app.request("/api/connections", authed(mama))).json()) as ConnectionStatus[];
    const mamaCal = mamaStatuses.find((s) => s.kind === "icloud-calendar")!;
    expect(mamaCal.connected).toBe(false);
    expect(mamaCal.account).toBeNull();

    // Mama connects her own account; Deniz' row is untouched.
    expect((await connect(mama, "mama@example.com")).status).toBe(200);
    const denizRow = getConnection(db, "deniz", "icloud-calendar")!;
    expect(denizRow.account).toBe("deniz@example.com");
    expect(decryptSecret(denizRow.secretEnc!)).toBe("abcd-efgh-ijkl-mnop");
  });
});

describe("icloud-calendar PATCH/DELETE", () => {
  it("updates read/write calendars and forgets on delete", async () => {
    const cookie = await login("deniz");
    await connect(cookie);

    const patch = await app.request("/api/connections/icloud-calendar", {
      method: "PATCH",
      headers: json(cookie),
      body: JSON.stringify({ readCalendarIds: [CAL_HOME], writeCalendarId: CAL_HOME }),
    });
    expect(patch.status).toBe(200);
    const status = (await patch.json()) as ConnectionStatus;
    expect(status.readCalendarIds).toEqual([CAL_HOME]);
    expect(status.writeCalendarId).toBe(CAL_HOME);

    const bad = await app.request("/api/connections/icloud-calendar", {
      method: "PATCH",
      headers: json(cookie),
      body: JSON.stringify({ readCalendarIds: ["https://evil.example/"] }),
    });
    expect(bad.status).toBe(400);

    const del = await app.request("/api/connections/icloud-calendar", { method: "DELETE", ...authed(cookie) });
    expect(del.status).toBe(204);
    expect(getConnection(db, "deniz", "icloud-calendar")).toBeNull();
    const after = (await (await app.request("/api/connections", authed(cookie))).json()) as ConnectionStatus[];
    expect(after.find((s) => s.kind === "icloud-calendar")!.connected).toBe(false);
  });
});

describe("icloud-calendar sync (VEVENT push)", () => {
  it("creates, updates and deletes remote events for kind=event reminders", async () => {
    const cookie = await login("deniz");
    await connect(cookie);
    addEventReminder("deniz", "e1", "Zahnarzt", "2026-11-24T09:00:00+01:00", { endAt: "2026-11-24T10:00:00+01:00" });

    const sync1 = await app.request("/api/connections/icloud-calendar/sync", { method: "POST", ...authed(cookie) });
    expect(sync1.status).toBe(200);
    expect(factory.calls.created).toHaveLength(1);
    expect(factory.calls.created[0]!.calendarId).toBe(CAL_YAREN);
    expect(factory.calls.created[0]!.ics).toContain("SUMMARY:Zahnarzt");
    expect(factory.calls.created[0]!.ics).toContain("DTSTART:20261124T080000Z");

    const link = db.prepare("SELECT * FROM connection_links WHERE personId = 'deniz' AND localId = 'e1'").get() as
      | { remoteUrl: string; etag: string | null }
      | undefined;
    expect(link?.remoteUrl).toBe(`${CAL_YAREN}yaren-e1.ics`);
    expect(link?.etag).toBe('"e1"');

    const status1 = (await sync1.json()) as ConnectionStatus;
    expect(status1.lastSyncAt).toBe(NOW.toISOString());
    expect(status1.lastError).toBeNull();

    // Unchanged → no new remote write.
    await app.request("/api/connections/icloud-calendar/sync", { method: "POST", ...authed(cookie) });
    expect(factory.calls.created).toHaveLength(1);
    expect(factory.calls.updated).toHaveLength(0);

    // Changed text/time → update with stored etag.
    db.prepare("UPDATE reminders SET text = 'Zahnarzt-Kontrolle', updatedAt = ? WHERE id = 'e1'").run(
      new Date(NOW.getTime() + 60_000).toISOString(),
    );
    await app.request("/api/connections/icloud-calendar/sync", { method: "POST", ...authed(cookie) });
    expect(factory.calls.updated).toHaveLength(1);
    expect(factory.calls.updated[0]!.url).toBe(link!.remoteUrl);
    expect(factory.calls.updated[0]!.etag).toBe('"e1"');
    expect(factory.calls.updated[0]!.ics).toContain("SUMMARY:Zahnarzt-Kontrolle");

    // Done → remote delete, link removed.
    db.prepare("UPDATE reminders SET done = 1 WHERE id = 'e1'").run();
    await app.request("/api/connections/icloud-calendar/sync", { method: "POST", ...authed(cookie) });
    expect(factory.calls.deleted).toHaveLength(1);
    expect(factory.calls.deleted[0]!.url).toBe(link!.remoteUrl);
    expect(db.prepare("SELECT COUNT(*) AS n FROM connection_links").get() as { n: number }).toMatchObject({ n: 0 });
  });

  it("records a German error when credentials break", async () => {
    const cookie = await login("deniz");
    await connect(cookie);
    setCalDavClientFactory(async () => {
      throw Object.assign(new Error("401"), { status: 401 });
    });
    addEventReminder("deniz", "e9", "Termin", "2026-11-24T09:00:00+01:00");
    const res = await app.request("/api/connections/icloud-calendar/sync", { method: "POST", ...authed(cookie) });
    const status = (await res.json()) as ConnectionStatus;
    expect(status.lastError).toBe("Apple-ID oder app-spezifisches Passwort stimmt nicht.");
  });
});

describe("Papatya list_calendar", () => {
  it("returns connected:false with a hint when nothing is connected", async () => {
    const res = await tool("list_calendar").run({ from: "2026-11-24", to: "2026-11-25" }, toolCtx(person("mama")));
    const out = res.result as { connected: boolean; events: unknown[]; hint?: string };
    expect(out.connected).toBe(false);
    expect(out.events).toEqual([]);
    expect(out.hint).toContain("Verbindungen");
  });

  it("reads events through the person's own CalDAV connection", async () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:abc-1",
      "DTSTAMP:20261120T000000Z",
      "DTSTART:20261124T090000Z",
      "DTEND:20261124T100000Z",
      "SUMMARY:Zahnarzt",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    factory = fakeClient(fakeCalendars(), [{ url: `${CAL_HOME}obj1.ics`, etag: '"x"', ics }]);
    setCalDavClientFactory(async () => factory.client);

    const cookie = await login("deniz");
    await connect(cookie);

    const res = await tool("list_calendar").run({ from: "2026-11-24", to: "2026-11-25" }, toolCtx(person("deniz")));
    const out = res.result as { connected: boolean; events: { title: string; start: string; calendar: string }[] };
    expect(out.connected).toBe(true);
    expect(out.events).toHaveLength(1);
    expect(out.events[0]).toMatchObject({ title: "Zahnarzt", start: "2026-11-24T09:00:00Z", calendar: "Privat" });
  });
});

describe("shared helpers for C2", () => {
  it("getConnectionByToken finds rows by personal token", () => {
    db.prepare(
      `INSERT INTO connections (personId, kind, account, secretEnc, config, createdAt, updatedAt, token)
       VALUES ('mama', 'reminders-shortcut', NULL, NULL, '{}', '2026-11-23T00:00:00Z', '2026-11-23T00:00:00Z', 'tok123')`,
    ).run();
    expect(getConnectionByToken(db, "tok123")?.personId).toBe("mama");
    expect(getConnectionByToken(db, "nope")).toBeNull();
    expect(getConnectionByToken(db, "")).toBeNull();
  });
});

describe("automatic icloud push gate", () => {
  it("does not push in the background while YAREN_DIRECT_SYNC is unset, and does when it is 1", async () => {
    const saved = process.env.YAREN_DIRECT_SYNC;
    delete process.env.YAREN_DIRECT_SYNC;
    try {
      const cookie = await login("deniz");
      await connect(cookie);
      addEventReminder("deniz", "gate-e1", "Zahnarzt", "2026-11-24T09:00:00+01:00", { endAt: "2026-11-24T10:00:00+01:00" });

      syncICloudSoon(db, "deniz", () => NOW);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(factory.calls.created).toHaveLength(0);

      process.env.YAREN_DIRECT_SYNC = "1";
      syncICloudSoon(db, "deniz", () => NOW);
      for (let i = 0; i < 20 && factory.calls.created.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(factory.calls.created).toHaveLength(1);
    } finally {
      if (saved === undefined) delete process.env.YAREN_DIRECT_SYNC;
      else process.env.YAREN_DIRECT_SYNC = saved;
    }
  });
});
