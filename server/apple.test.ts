import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { createInvite, getPerson, openDb, type Db } from "./db";
import type { EventKitResult, EventKitRunner } from "./apple";
import { connectApple, listAppleCalendar, syncAppleNow, syncSoon } from "./features/apple-sync";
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

function authed(cookie: string) {
  return { headers: { cookie } };
}

function enableApple(
  remindersByPerson: Record<string, string> = { deniz: "list-deniz", mama: "list-mama" },
  calendarByPerson: Record<string, string> = { deniz: "cal-deniz", mama: "cal-mama" },
): void {
  db.prepare(
    `INSERT OR REPLACE INTO apple_sync_config (id, enabled, remindersByPerson, calendarByPerson, lastSyncAt, lastError)
     VALUES (1, 1, ?, ?, NULL, NULL)`,
  ).run(JSON.stringify(remindersByPerson), JSON.stringify(calendarByPerson));
}

function addReminder(id: string, personId = "deniz", done = 0): void {
  db.prepare(
    `INSERT INTO reminders (id, personId, category, text, dueAt, repeat, done, kind, endAt, updatedAt, lastFiredAt, createdAt)
     VALUES (?, ?, 'Allgemein', 'Tabletten nehmen', '2026-11-23T09:00:00+01:00', NULL, ?, 'reminder', NULL, '2026-11-22T09:00:00+01:00', NULL, '2026-11-22T09:00:00+01:00')`,
  ).run(id, personId, done);
}

function addEvent(id: string, personId = "deniz"): void {
  db.prepare(
    `INSERT INTO reminders (id, personId, category, text, dueAt, repeat, done, kind, endAt, updatedAt, lastFiredAt, createdAt)
     VALUES (?, ?, 'Familie', 'Zahnarzt', '2026-11-23T10:00:00+01:00', NULL, 0, 'event', '2026-11-23T11:00:00+01:00', '2026-11-22T09:00:00+01:00', NULL, '2026-11-22T09:00:00+01:00')`,
  ).run(id, personId);
}

function addLink(kind: "reminder" | "event", localId: string, externalId: string, personId = "deniz"): void {
  db.prepare(
    "INSERT OR REPLACE INTO apple_links (kind, localId, externalId, personId, syncedAt) VALUES (?, ?, ?, ?, '2026-11-22T10:00:00+01:00')",
  ).run(kind, localId, externalId, personId);
}

function fakeRunner(handlers: Partial<Record<string, (input: Record<string, unknown>) => EventKitResult>> = {}): {
  runner: EventKitRunner;
  calls: { command: string; input: Record<string, unknown> }[];
} {
  const calls: { command: string; input: Record<string, unknown> }[] = [];
  const runner: EventKitRunner = async (command, input = {}) => {
    calls.push({ command, input });
    const handler = handlers[command];
    if (handler) return handler(input);
    switch (command) {
      case "status":
        return { ok: true, reminders: "fullAccess", calendars: "fullAccess" };
      case "reminders.fetch":
        return { ok: true, reminders: [] };
      case "events.list":
        return { ok: true, events: [] };
      default:
        return { ok: true };
    }
  };
  return { runner, calls };
}

describe("apple sync", () => {
  it("pushes new Yaren reminders to the mapped Apple list", async () => {
    enableApple();
    addReminder("r1");
    const { runner, calls } = fakeRunner({
      "reminders.upsert": (input) => ({ ok: true, externalId: input.externalId ?? "ext-r1" }),
    });

    const result = await syncAppleNow(db, () => new Date("2026-11-23T10:00:00+01:00"), runner);

    expect(result.ok).toBe(true);
    expect(result.pushed).toBe(1);
    const upsert = calls.find((call) => call.command === "reminders.upsert");
    expect(upsert?.input).toMatchObject({
      listId: "list-deniz",
      title: "Tabletten nehmen",
      due: "2026-11-23T09:00:00+01:00",
      completed: false,
    });
    const link = db.prepare("SELECT * FROM apple_links WHERE kind = 'reminder' AND localId = 'r1'").get() as
      | { externalId: string }
      | undefined;
    expect(link?.externalId).toBe("ext-r1");

    const second = await syncAppleNow(db, () => new Date("2026-11-23T10:05:00+01:00"), runner);
    expect(second.ok).toBe(true);
    expect(second.pushed).toBe(0);
    expect(calls.filter((call) => call.command === "reminders.upsert")).toHaveLength(1);
  });

  it("connects by ensuring one list and calendar per person", async () => {
    const { runner, calls } = fakeRunner({
      ensure: (input) => ({
        ok: true,
        reminderListId: `list-${input.reminderListTitle}`,
        calendarId: `cal-${input.calendarTitle}`,
      }),
    });

    const result = await connectApple(db, () => new Date("2026-11-23T10:00:00+01:00"), runner);

    expect(result.ok).toBe(true);
    expect(calls[0]?.command).toBe("request");
    const ensured = calls.filter((call) => call.command === "ensure").map((call) => call.input.reminderListTitle);
    expect(ensured).toEqual(["Yaren", "Yaren – Mama"]);
    const config = db.prepare("SELECT enabled, remindersByPerson, calendarByPerson FROM apple_sync_config WHERE id = 1").get() as
      | { enabled: number; remindersByPerson: string; calendarByPerson: string }
      | undefined;
    expect(config?.enabled).toBe(1);
    expect(JSON.parse(config!.remindersByPerson)).toMatchObject({ deniz: "list-Yaren", mama: "list-Yaren – Mama" });
    expect(result.status?.connected).toBe(true);
  });

  it("pulls Apple completion back into Yaren", async () => {
    enableApple();
    addReminder("r1");
    addLink("reminder", "r1", "ext-r1");
    const { runner } = fakeRunner({
      "reminders.fetch": () => ({
        ok: true,
        reminders: [
          {
            externalId: "ext-r1",
            title: "Tabletten nehmen",
            due: "2026-11-23T09:00:00+01:00",
            completed: true,
            lastModified: "2026-11-23T09:30:00+01:00",
          },
        ],
      }),
      "reminders.upsert": (input) => ({ ok: true, externalId: input.externalId ?? "ext-r1" }),
    });

    const result = await syncAppleNow(db, () => new Date("2026-11-23T10:00:00+01:00"), runner);

    expect(result.ok).toBe(true);
    expect(result.pulled).toBe(1);
    const row = db.prepare("SELECT done, updatedAt FROM reminders WHERE id = 'r1'").get() as
      | { done: number; updatedAt: string }
      | undefined;
    expect(row?.done).toBe(1);
    expect(row?.updatedAt).toBe("2026-11-23T09:30:00+01:00");
  });

  it("deletes the Apple object when the Yaren reminder is gone", async () => {
    enableApple();
    addReminder("r1");
    addLink("reminder", "r1", "ext-r1");
    db.prepare("DELETE FROM reminders WHERE id = 'r1'").run();
    const { runner, calls } = fakeRunner();

    const result = await syncAppleNow(db, () => new Date("2026-11-23T10:00:00+01:00"), runner);

    expect(result.ok).toBe(true);
    expect(result.deleted).toBe(1);
    expect(calls.some((call) => call.command === "reminders.delete" && call.input.externalId === "ext-r1")).toBe(true);
    expect(db.prepare("SELECT COUNT(*) AS n FROM apple_links").get() as { n: number }).toMatchObject({ n: 0 });
  });

  it("pushes Termine to the mapped Apple calendar", async () => {
    enableApple();
    addEvent("e1");
    const { runner, calls } = fakeRunner({
      "events.upsert": (input) => ({ ok: true, externalId: input.externalId ?? "ext-e1" }),
    });

    const result = await syncAppleNow(db, () => new Date("2026-11-23T12:00:00+01:00"), runner);

    expect(result.ok).toBe(true);
    expect(result.pushed).toBe(1);
    const upsert = calls.find((call) => call.command === "events.upsert");
    expect(upsert?.input).toMatchObject({
      calendarId: "cal-deniz",
      title: "Zahnarzt",
      start: "2026-11-23T10:00:00+01:00",
      end: "2026-11-23T11:00:00+01:00",
    });
    const link = db.prepare("SELECT * FROM apple_links WHERE kind = 'event' AND localId = 'e1'").get() as
      | { externalId: string }
      | undefined;
    expect(link?.externalId).toBe("ext-e1");
  });
});

describe("apple routes", () => {
  it("requires admin for status, connect, sync and config", async () => {
    const mama = await login("mama");

    for (const [method, path, body] of [
      ["GET", "/api/apple/status", undefined],
      ["POST", "/api/apple/connect", {}],
      ["POST", "/api/apple/sync", {}],
      ["PATCH", "/api/apple/config", { enabled: false }],
    ] as const) {
      const res = await app.request(path, {
        method,
        headers: { "content-type": "application/json", ...authed(mama).headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe("Das darf nur Deniz.");
    }
  });

  it("returns status for admin without requiring a person list", async () => {
    const deniz = await login("deniz");
    const res = await app.request("/api/apple/status", authed(deniz));
    expect(res.status).toBe(200);
    const status = (await res.json()) as { ok: boolean; people: Person[] };
    expect(status.ok).toBe(true);
    expect(status.people.map((p) => p.id).sort()).toEqual(["deniz", "mama"]);
  });
});

describe("apple calendar reads", () => {
  it("limits members to their own Yaren calendar and lets admins read all", async () => {
    enableApple();
    const { runner, calls } = fakeRunner({
      "events.list": () => ({ ok: true, events: [{ externalId: "ev-1", title: "Zahnarzt" }] }),
    });
    const mama = getPerson(db, "mama")!;
    const deniz = getPerson(db, "deniz")!;
    const from = "2026-11-23T00:00:00+01:00";
    const to = "2026-11-24T00:00:00+01:00";

    const memberResult = await listAppleCalendar(db, mama, from, to, runner);
    const adminResult = await listAppleCalendar(db, deniz, from, to, runner);
    const memberCall = calls.filter((call) => call.command === "events.list")[0];
    const adminCall = calls.filter((call) => call.command === "events.list")[1];

    expect(memberResult.ok).toBe(true);
    expect(adminResult.ok).toBe(true);
    expect(memberCall?.input.calendarIds).toEqual(["cal-mama"]);
    expect(adminCall?.input.calendarIds).toBeUndefined();
  });
});

describe("automatic apple sync gate", () => {
  it("does not start the EventKit push while YAREN_DIRECT_SYNC is unset, and does when it is 1", async () => {
    const saved = process.env.YAREN_DIRECT_SYNC;
    delete process.env.YAREN_DIRECT_SYNC;
    try {
      enableApple();
      addReminder("gate-r1");
      const { runner, calls } = fakeRunner();

      syncSoon(db, () => new Date("2026-11-23T10:00:00+01:00"), runner);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(calls).toHaveLength(0);

      process.env.YAREN_DIRECT_SYNC = "1";
      syncSoon(db, () => new Date("2026-11-23T10:00:00+01:00"), runner);
      for (let i = 0; i < 20 && calls.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(calls[0]?.command).toBe("status");
    } finally {
      if (saved === undefined) delete process.env.YAREN_DIRECT_SYNC;
      else process.env.YAREN_DIRECT_SYNC = saved;
    }
  });
});
