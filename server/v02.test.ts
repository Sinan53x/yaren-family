import { describe, expect, it, beforeEach } from "vitest";
import { createApp } from "./app";
import { createInvite, openDb, type Db } from "./db";
import type { Llm, LlmMessage, LlmToolCall } from "./llm";
import type { ChatMessage, Meal, ParsedMeal, Reminder } from "../shared/types";

// Real parseMeal here (no mock): AI parse tests need the rules time/day/slot.

interface FakeOpts {
  json?: (messages: LlmMessage[]) => Promise<string>;
  chat?: (messages: LlmMessage[], round: number) => Promise<{ content: string | null; tool_calls?: LlmToolCall[] }>;
  stream?: (messages: LlmMessage[]) => AsyncGenerator<string>;
}

function fakeLlm(opts: FakeOpts = {}): Llm {
  let chatRound = 0;
  return {
    models: { fast: "fast-model", chat: "chat-model" },
    async json(_model, messages) {
      if (opts.json) return opts.json(messages);
      return JSON.stringify({
        what: "2 Spiegeleier",
        items: [{ name: "Spiegeleier", qty: "2" }],
      });
    },
    async chat(_model, messages) {
      const round = chatRound++;
      if (opts.chat) return { role: "assistant", ...(await opts.chat(messages, round)) };
      return { role: "assistant", content: "Hallo!" };
    },
    async *stream(_model, messages) {
      if (opts.stream) {
        yield* opts.stream(messages);
        return;
      }
      yield "Hallo";
      yield " Welt";
    },
  };
}

let db: Db;

function appWith(llm: Llm | null) {
  return createApp(db, { llm });
}

async function login(personId: string, app = appWith(null)): Promise<string> {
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
const jsonHeaders = (cookie: string) => ({ "content-type": "application/json", cookie });

interface SseEvent {
  event: string;
  data: unknown;
}

async function readSse(res: Response): Promise<SseEvent[]> {
  const text = await res.text();
  return text
    .split("\n\n")
    .map((frame) => frame.trim())
    .filter(Boolean)
    .map((frame) => {
      let event = "message";
      let data = "";
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      return { event, data: JSON.parse(data) as unknown };
    });
}

beforeEach(() => {
  db = openDb(":memory:");
});

describe("AI parse", () => {
  it("uses the LLM for what+items when ai:true", async () => {
    const app = appWith(fakeLlm());
    const cookie = await login("mama", app);
    const res = await app.request("/api/parse", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ raw: "2 Spiegeleier auf 3 Scheiben Sauerteigbrot um 11:00", ai: true }),
    });
    expect(res.status).toBe(200);
    const p = (await res.json()) as ParsedMeal;
    expect(p.source).toBe("ai");
    expect(p.what).toBe("2 Spiegeleier");
    expect(p.items).toEqual([{ name: "Spiegeleier", qty: "2" }]);
    expect(p.timeSource).toBe("explicit"); // time still comes from the rules parser
  });

  it("falls back to rules when the LLM fails", async () => {
    const llm = fakeLlm({
      json: async () => {
        throw new Error("timeout");
      },
    });
    const app = appWith(llm);
    const cookie = await login("mama", app);
    const res = await app.request("/api/parse", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ raw: "2 Eier mit Brot um 11:00", ai: true }),
    });
    const p = (await res.json()) as ParsedMeal;
    expect(p.source).toBe("rules");
    expect(p.items).toEqual([{ name: "Eier mit Brot", qty: "2" }]);
  });

  it("falls back when the LLM returns malformed JSON", async () => {
    const llm = fakeLlm({ json: async () => "das ist kein json" });
    const app = appWith(llm);
    const cookie = await login("mama", app);
    const res = await app.request("/api/parse", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ raw: "Apfel", ai: true }),
    });
    const p = (await res.json()) as ParsedMeal;
    expect(p.source).toBe("rules");
    expect(p.items).toEqual([{ name: "Apfel", qty: null }]);
  });
});

describe("meals with items", () => {
  it("creates a meal without items via the AI split", async () => {
    const app = appWith(fakeLlm());
    const cookie = await login("mama", app);
    const res = await app.request("/api/meals", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ raw: "2 Spiegeleier", eatenAt: "2026-11-21T08:00:00+01:00" }),
    });
    expect(res.status).toBe(201);
    const meal = (await res.json()) as Meal;
    expect(meal.what).toBe("2 Spiegeleier");
    expect(meal.items).toEqual([{ name: "Spiegeleier", qty: "2" }]);
  });

  it("keeps client-supplied items (and kcal) and skips the LLM", async () => {
    let jsonCalled = false;
    const llm = fakeLlm({
      json: async () => {
        jsonCalled = true;
        return "{}";
      },
    });
    const app = appWith(llm);
    const cookie = await login("mama", app);
    const items = [{ name: "Spiegeleier", qty: "2" }];
    const res = await app.request("/api/meals", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ raw: "2 Spiegeleier", items, kcal: 180, eatenAt: "2026-11-21T08:00:00+01:00" }),
    });
    expect(res.status).toBe(201);
    const meal = (await res.json()) as Meal;
    expect(meal.items).toEqual(items);
    expect(jsonCalled).toBe(false);
  });
});

describe("chat", () => {
  it("streams user → delta(s) → done and stores both messages", async () => {
    const app = appWith(fakeLlm());
    const cookie = await login("mama", app);
    const res = await app.request("/api/bots/lale/messages", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ text: "Wie entkalke ich die Maschine?" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = await readSse(res);
    expect(events.map((e) => e.event)).toEqual(["user", "delta", "delta", "done"]);
    const user = events[0]!.data as ChatMessage;
    expect(user.role).toBe("user");
    expect(user.botId).toBe("lale");
    expect(user.personId).toBe("mama");
    const done = events.at(-1)!.data as ChatMessage;
    expect(done.role).toBe("assistant");
    expect(done.text).toBe("Hallo Welt");

    const list = await app.request("/api/bots/lale/messages", authed(cookie));
    const msgs = (await list.json()) as ChatMessage[];
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("sends an error event when the LLM throws, keeping the user message", async () => {
    const llm = fakeLlm({
      stream: async function* () {
        throw new Error("boom");
      },
    });
    const app = appWith(llm);
    const cookie = await login("mama", app);
    const res = await app.request("/api/bots/lale/messages", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ text: "hallo" }),
    });
    const events = await readSse(res);
    expect(events[0]!.event).toBe("user");
    expect(events.at(-1)!.event).toBe("error");
    expect((events.at(-1)!.data as { error: string }).error).toContain("KI");

    const list = await app.request("/api/bots/lale/messages", authed(cookie));
    const msgs = (await list.json()) as ChatMessage[];
    expect(msgs.map((m) => m.role)).toEqual(["user"]);
  });

  it("sends an error event when no LLM is configured", async () => {
    const app = appWith(null);
    const cookie = await login("mama", app);
    const res = await app.request("/api/bots/reyhan/messages", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ text: "Plan eine Woche" }),
    });
    const events = await readSse(res);
    expect(events.map((e) => e.event)).toEqual(["user", "error"]);
  });

  it("404s for the diary bot and unknown bots, 400s for empty text", async () => {
    const app = appWith(fakeLlm());
    const cookie = await login("mama", app);
    for (const bot of ["nar", "unbekannt"]) {
      const res = await app.request(`/api/bots/${bot}/messages`, {
        method: "POST",
        headers: jsonHeaders(cookie),
        body: JSON.stringify({ text: "hi" }),
      });
      expect(res.status).toBe(404);
    }
    const empty = await app.request("/api/bots/lale/messages", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ text: "   " }),
    });
    expect(empty.status).toBe(400);
  });
});

describe("papatya tools", () => {
  it("creates a reminder via a tool call, then answers", async () => {
    const llm = fakeLlm({
      chat: async (_m, round) => {
        if (round === 0) {
          return {
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "create_reminder",
                  arguments: JSON.stringify({ text: "Tabletten nehmen", dueAt: "2026-11-23T08:00:00+01:00", repeat: "daily" }),
                },
              },
            ],
          };
        }
        return { content: "Alles klar, ich erinnere dich jeden Tag um 8 an deine Tabletten." };
      },
    });
    const app = appWith(llm);
    const cookie = await login("mama", app);
    const res = await app.request("/api/bots/papatya/messages", {
      method: "POST",
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ text: "Erinnere mich jeden Tag um 8 an meine Tabletten" }),
    });
    const events = await readSse(res);
    // v0.3: tool calls stream as `step` events before the answer.
    const names = events.map((e) => e.event);
    expect(names[0]).toBe("user");
    expect(names.at(-1)).toBe("done");
    expect(names).toContain("step");
    expect(names).toContain("delta");
    const answer = events
      .filter((e) => e.event === "delta")
      .map((e) => (e.data as { text: string }).text)
      .join("");
    // v0.3: after the tool loop the final answer is streamed (fake stream text).
    expect(answer.length).toBeGreaterThan(0);

    const reminders = (await (
      await app.request("/api/reminders", authed(cookie))
    ).json()) as Reminder[];
    expect(reminders).toHaveLength(1);
    expect(reminders[0]!.text).toBe("Tabletten nehmen");
    expect(reminders[0]!.repeat).toBe("daily");
    expect(reminders[0]!.personId).toBe("mama");
  });
});

describe("bot and reminder isolation", () => {
  it("lists bots from the registry", async () => {
    const app = appWith(null);
    const cookie = await login("mama", app);
    const bots = (await (await app.request("/api/bots", authed(cookie))).json()) as { id: string; status: string }[];
    expect(bots.map((b) => b.id)).toEqual(["nar", "lale", "reyhan", "papatya", "suembuel"]);
    expect(bots.find((b) => b.id === "suembuel")!.status).toBe("live");
  });

  it("a member cannot read another person's thread or reminders", async () => {
    const app = appWith(fakeLlm());
    const deniz = await login("deniz", app);
    const mama = await login("mama", app);

    // Deniz chats with Lale; Mama's own thread stays empty.
    await app.request("/api/bots/lale/messages", {
      method: "POST",
      headers: jsonHeaders(deniz),
      body: JSON.stringify({ text: "Deniz' Frage" }),
    });
    const mamaThread = (await (
      await app.request("/api/bots/lale/messages", authed(mama))
    ).json()) as ChatMessage[];
    expect(mamaThread).toEqual([]);
    const denizThread = (await (
      await app.request("/api/bots/lale/messages", authed(deniz))
    ).json()) as ChatMessage[];
    expect(denizThread.length).toBeGreaterThan(0);

    // A reminder that belongs to Deniz is invisible and untouchable for Mama.
    db.prepare(
      "INSERT INTO reminders (id, personId, text, dueAt, repeat, done, createdAt) VALUES ('r-deniz', 'deniz', 'Termin von Deniz', '2026-11-23T10:00:00+01:00', NULL, 0, '2026-11-22T00:00:00+01:00')"
    ).run();
    const mamaReminders = (await (
      await app.request("/api/reminders", authed(mama))
    ).json()) as Reminder[];
    expect(mamaReminders).toEqual([]);

    const patch = await app.request("/api/reminders/r-deniz", {
      method: "PATCH",
      headers: jsonHeaders(mama),
      body: JSON.stringify({ done: true }),
    });
    expect(patch.status).toBe(403);
    const del = await app.request("/api/reminders/r-deniz", {
      method: "DELETE",
      headers: { cookie: mama },
    });
    expect(del.status).toBe(403);

    // Admin can still manage it.
    const adminPatch = await app.request("/api/reminders/r-deniz", {
      method: "PATCH",
      headers: jsonHeaders(deniz),
      body: JSON.stringify({ done: true }),
    });
    expect(adminPatch.status).toBe(200);
    expect(((await adminPatch.json()) as Reminder).done).toBe(true);
  });

  it("clears only my own thread", async () => {
    const app = appWith(fakeLlm());
    const deniz = await login("deniz", app);
    const mama = await login("mama", app);
    for (const cookie of [deniz, mama]) {
      await app.request("/api/bots/lale/messages", {
        method: "POST",
        headers: jsonHeaders(cookie),
        body: JSON.stringify({ text: "hallo" }),
      });
    }
    const del = await app.request("/api/bots/lale/messages", {
      method: "DELETE",
      headers: { cookie: mama },
    });
    expect(del.status).toBe(204);
    const mamaMsgs = (await (
      await app.request("/api/bots/lale/messages", authed(mama))
    ).json()) as ChatMessage[];
    expect(mamaMsgs).toEqual([]);
    const denizMsgs = (await (
      await app.request("/api/bots/lale/messages", authed(deniz))
    ).json()) as ChatMessage[];
    expect(denizMsgs.length).toBeGreaterThan(0);
  });
});
