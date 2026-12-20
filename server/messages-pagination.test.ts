import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { addMessage } from "./bots/chat";
import { createInvite, openDb, type Db } from "./db";
import type { ChatMessage } from "../shared/types";

let db: Db;

beforeEach(() => {
  db = openDb(":memory:");
});

async function login(personId: string, app: ReturnType<typeof createApp>): Promise<string> {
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

function seedThread(personId: string, count: number): ChatMessage[] {
  const out: ChatMessage[] = [];
  const start = Date.parse("2025-01-01T08:00:00.000Z");
  for (let i = 0; i < count; i++) {
    out.push(
      addMessage(
        db,
        "lale",
        personId,
        i % 2 === 0 ? "user" : "assistant",
        `Nachricht ${i + 1}`,
        new Date(start + i * 60_000),
      ),
    );
  }
  return out;
}

describe("GET /api/bots/:botId/messages pagination", () => {
  it("keeps the old default at the latest 100 and honors smaller limits", async () => {
    const app = createApp(db);
    const cookie = await login("mama", app);
    const seeded = seedThread("mama", 120);

    const legacy = await app.request("/api/bots/lale/messages", authed(cookie));
    expect(legacy.status).toBe(200);
    const latest100 = (await legacy.json()) as ChatMessage[];
    expect(latest100.map((m) => m.id)).toEqual(seeded.slice(-100).map((m) => m.id));

    const limited = await app.request("/api/bots/lale/messages?limit=40", authed(cookie));
    expect(limited.status).toBe(200);
    const latest40 = (await limited.json()) as ChatMessage[];
    expect(latest40.map((m) => m.id)).toEqual(seeded.slice(-40).map((m) => m.id));
  });

  it("returns the page strictly older than before in ascending rowid order", async () => {
    const app = createApp(db);
    const cookie = await login("mama", app);
    const seeded = seedThread("mama", 90);
    const cursor = seeded[60]!;

    const res = await app.request(`/api/bots/lale/messages?before=${encodeURIComponent(cursor.id)}&limit=25`, authed(cookie));
    expect(res.status).toBe(200);
    const page = (await res.json()) as ChatMessage[];
    expect(page.map((m) => m.id)).toEqual(seeded.slice(35, 60).map((m) => m.id));
    expect(page).toHaveLength(25);
    expect(page.at(-1)?.id).toBe(seeded[59]!.id);
  });

  it("caps limit at 200", async () => {
    const app = createApp(db);
    const cookie = await login("mama", app);
    seedThread("mama", 205);

    const res = await app.request("/api/bots/lale/messages?limit=500", authed(cookie));
    expect(res.status).toBe(200);
    expect(((await res.json()) as ChatMessage[]).length).toBe(200);
  });

  it("rejects unknown cursors and cursors outside the same bot and person thread", async () => {
    const app = createApp(db);
    const cookie = await login("mama", app);
    const seeded = seedThread("mama", 5);
    const otherBot = addMessage(db, "reyhan", "mama", "user", "andere Unterhaltung", new Date());
    const otherPerson = addMessage(db, "lale", "deniz", "user", "andere Person", new Date());

    for (const cursor of ["gibtsnicht", otherBot.id, otherPerson.id]) {
      const res = await app.request(`/api/bots/lale/messages?before=${encodeURIComponent(cursor)}`, authed(cookie));
      expect(res.status).toBe(400);
    }

    const valid = await app.request(`/api/bots/lale/messages?before=${encodeURIComponent(seeded[1]!.id)}`, authed(cookie));
    expect(valid.status).toBe(200);
    expect(((await valid.json()) as ChatMessage[]).map((m) => m.id)).toEqual([seeded[0]!.id]);
  });

  it("rejects malformed limits", async () => {
    const app = createApp(db);
    const cookie = await login("mama", app);
    for (const limit of ["0", "-1", "abc", "1.5"]) {
      const res = await app.request(`/api/bots/lale/messages?limit=${encodeURIComponent(limit)}`, authed(cookie));
      expect(res.status).toBe(400);
    }
  });
});
