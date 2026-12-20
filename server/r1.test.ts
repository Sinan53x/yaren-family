import { describe, expect, it, vi, afterEach } from "vitest";
import { createApp } from "./app";
import { createInvite, openDb, type Db } from "./db";
import type { Llm, LlmMessage, LlmToolCall } from "./llm";
import { createLlm } from "./llm";
import type { ChatMessage } from "../shared/types";
import { insertMenu } from "./features/household-tools";

interface SseEvent {
  event: string;
  data: unknown;
}

type ScriptedReply = { content?: string | null; tool_calls?: LlmToolCall[] };

function toolCall(name: string, args: Record<string, unknown>, id = `call_${name}`): LlmToolCall {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function fakeLlm(chatScript: ScriptedReply[], stream: (round: number) => AsyncGenerator<string>): Llm {
  let chatRound = 0;
  let streamRound = 0;
  return {
    models: { fast: "fast-model", chat: "chat-model" },
    async json() {
      return "{}";
    },
    async chat(_model, _messages) {
      const reply = chatScript[chatRound++] ?? { content: null };
      return { role: "assistant", content: reply.content ?? null, ...(reply.tool_calls ? { tool_calls: reply.tool_calls } : {}) };
    },
    stream(_model, _messages) {
      return stream(streamRound++);
    },
  };
}

async function login(db: Db, app: ReturnType<typeof createApp>, personId = "mama"): Promise<string> {
  const invite = createInvite(db, personId);
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: invite.code }),
  });
  expect(res.status).toBe(200);
  return res.headers.get("set-cookie")!.split(";")[0]!;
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

async function send(app: ReturnType<typeof createApp>, cookie: string, text: string, botId = "reyhan"): Promise<SseEvent[]> {
  const res = await app.request(`/api/bots/${botId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ text, clientRequestId: "r1-test-request" }),
  });
  expect(res.status).toBe(200);
  return readSse(res);
}

function count(db: Db, sql: string): number {
  return (db.prepare(sql).get() as { n: number }).n;
}

const SHOPPING_ARGS = {
  title: "Einkauf Test",
  items: [
    { name: "Hokkaido-Kürbis", qty: "1 großer", category: "Gemüse" },
    { name: "Linsen", qty: "500 g", category: "Vorrat" },
  ],
};

function shoppingCall(id = "call_save_shopping_list"): LlmToolCall {
  return toolCall("save_shopping_list", SHOPPING_ARGS, id);
}

describe("R1 idempotent chat retries", () => {
  it("keeps cards and does not repeat a list write or approval when the same request is retried after a post-write answer failure", async () => {
    const db = openDb(":memory:");
    const llm = fakeLlm(
      [{ content: null, tool_calls: [shoppingCall()] }, { content: null }],
      (() => {
        let first = true;
        return () =>
          (async function* () {
            if (first) {
              first = false;
              throw new Error("answer provider died after the write");
            }
            yield "Erledigt.";
          })();
      })(),
    );
    const app = createApp(db, { llm });
    const cookie = await login(db, app);
    const text = "Mach bitte die Einkaufsliste für das Menü";

    const firstEvents = await send(app, cookie, text);
    const retryEvents = await send(app, cookie, text);

    expect(firstEvents.at(-1)!.event).toBe("done");
    expect((firstEvents.at(-1)!.data as ChatMessage).cards.map((card) => card.type)).toEqual(["shopping"]);
    expect(retryEvents.at(-1)!.event).toBe("done");
    expect(count(db, "SELECT COUNT(*) AS n FROM shopping_lists")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM shopping_items")).toBe(2);
    expect(count(db, "SELECT COUNT(*) AS n FROM inbox WHERE kind = 'approve_list'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM messages WHERE role = 'user'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM messages WHERE role = 'assistant'")).toBe(1);
  });

  it("reuses an equivalent mutating call repeated in a later tool round", async () => {
    const db = openDb(":memory:");
    const llm = fakeLlm(
      [
        { content: null, tool_calls: [shoppingCall("first")] },
        { content: null, tool_calls: [shoppingCall("second")] },
        { content: null },
      ],
      () =>
        (async function* () {
          yield "Die Liste steht.";
        })(),
    );
    const app = createApp(db, { llm });
    const cookie = await login(db, app);

    const events = await send(app, cookie, "Mach die Einkaufsliste");

    expect(events.at(-1)!.event).toBe("done");
    expect(count(db, "SELECT COUNT(*) AS n FROM shopping_lists")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM shopping_items")).toBe(2);
    expect(count(db, "SELECT COUNT(*) AS n FROM inbox WHERE kind = 'approve_list'")).toBe(1);
  });

  it("serializes two concurrent copies of the same send and replays the completed turn once", async () => {
    const db = openDb(":memory:");
    const llm = fakeLlm(
      [{ content: null, tool_calls: [shoppingCall()] }, { content: null }],
      () =>
        (async function* () {
          await new Promise((resolve) => setTimeout(resolve, 5));
          yield "Erledigt.";
        })(),
    );
    const app = createApp(db, { llm });
    const cookie = await login(db, app);
    const text = "Bitte nur einmal anlegen";

    const [firstEvents, secondEvents] = await Promise.all([send(app, cookie, text), send(app, cookie, text)]);

    expect(firstEvents.at(-1)!.event).toBe("done");
    expect(secondEvents.at(-1)!.event).toBe("done");
    expect(count(db, "SELECT COUNT(*) AS n FROM shopping_lists")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM inbox WHERE kind = 'approve_list'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM messages WHERE role = 'user'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM messages WHERE role = 'assistant'")).toBe(1);
  });


  it("reuses the stored user message when a pre-write failure is retried", async () => {
    const db = openDb(":memory:");
    const llm = fakeLlm(
      [{ content: null }],
      (() => {
        let round = 0;
        return () =>
          (async function* () {
            round += 1;
            if (round === 1) throw new Error("provider unavailable before any work");
            yield "Jetzt bin ich da.";
          })();
      })(),
    );
    const app = createApp(db, { llm });
    const cookie = await login(db, app);
    const text = "Hallo Reyhan";

    const firstEvents = await send(app, cookie, text);
    const retryEvents = await send(app, cookie, text);

    expect(firstEvents.at(-1)!.event).toBe("error");
    expect(retryEvents.at(-1)!.event).toBe("done");
    expect(count(db, "SELECT COUNT(*) AS n FROM messages WHERE role = 'user'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM messages WHERE role = 'assistant'")).toBe(1);
  });


  it("reuses recent menu and reminder objects with the same person and title instead of writing duplicates", async () => {
    const db = openDb(":memory:");
    const nowIso = new Date().toISOString();
    insertMenu(
      db,
      {
        title: "Woche 48",
        subtitle: "1 Abendessen",
        days: [{ date: "2026-11-25", weekday: "Di", dish: "Kürbissuppe", time: null, tags: [], note: null }],
        createdBy: "mama",
      },
      nowIso,
    );
    db.prepare(
      `INSERT INTO reminders (id, personId, category, text, dueAt, repeat, done, kind, endAt, updatedAt, lastFiredAt, createdAt)
       VALUES ('existing-reminder', 'mama', 'Allgemein', 'Tabletten nehmen', '2026-11-25T08:00:00+01:00', NULL, 0, 'reminder', NULL, ?, NULL, ?)`,
    ).run(nowIso, nowIso);
    const llm = fakeLlm(
      [
        {
          content: null,
          tool_calls: [
            toolCall("save_week_menu", {
              title: "Woche 48",
              subtitle: "1 Abendessen",
              days: [{ date: "2026-11-25", dish: "Kürbissuppe" }],
            }, "menu-call"),
            toolCall("create_reminder", { text: "Tabletten nehmen", dueAt: "2026-11-25T08:00:00+01:00" }, "reminder-call"),
          ],
        },
        { content: null },
      ],
      () =>
        (async function* () {
          yield "Erledigt.";
        })(),
    );
    const app = createApp(db, { llm });
    const cookie = await login(db, app);

    const events = await send(app, cookie, "Speichere Woche und Erinnerung");

    expect(events.at(-1)!.event).toBe("done");
    expect(count(db, "SELECT COUNT(*) AS n FROM menus")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM reminders")).toBe(1);
    expect((events.at(-1)!.data as ChatMessage).cards.map((card) => card.type)).toContain("menu");
  });


  it("keeps malformed call envelopes and argument types as local tool errors while later valid calls still run", async () => {
    const db = openDb(":memory:");
    const incompleteEnvelope = {
      id: "broken-envelope",
      type: "function",
      function: { name: "save_shopping_list" },
    } as LlmToolCall;
    const wrongTypes = toolCall("save_week_menu", { title: 42, days: "not-an-array" }, "wrong-types");
    const llm = fakeLlm(
      [{ content: null, tool_calls: [incompleteEnvelope, wrongTypes, shoppingCall("valid-after-broken")] }, { content: null }],
      () =>
        (async function* () {
          yield "Die Liste steht.";
        })(),
    );
    const app = createApp(db, { llm });
    const cookie = await login(db, app);

    const events = await send(app, cookie, "Testkaputt, aber Liste bitte");

    expect(events.at(-1)!.event).toBe("done");
    expect(count(db, "SELECT COUNT(*) AS n FROM menus")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM shopping_lists")).toBe(1);
  });


  it("does not claim success when the round cap leaves a leaked write unexecuted", async () => {
    const db = openDb(":memory:");
    const dsmlPayload = `<|DSML|calls><|DSML|invoke name="save_shopping_list"><|DSML|parameter name="title" string="true">Einkauf Test</|DSML|parameter><|DSML|parameter name="items" string="false">${JSON.stringify(SHOPPING_ARGS.items).replace(/"/g, "&quot;")}</|DSML|parameter></|DSML|invoke></|DSML|calls>`;
    const llm = fakeLlm(
      Array.from({ length: 8 }, (_, index) => ({ content: null, tool_calls: [shoppingCall(`round-${index}`)] })),
      () =>
        (async function* () {
          yield dsmlPayload;
        })(),
    );
    const app = createApp(db, { llm });
    const cookie = await login(db, app);

    const events = await send(app, cookie, "Viel zu viele Runden");
    const done = events.at(-1)!.data as ChatMessage;

    expect(events.at(-1)!.event).toBe("done");
    expect(done.text).toContain("nicht vollständig");
    expect(done.text).not.toBe("Erledigt.");
    expect(count(db, "SELECT COUNT(*) AS n FROM shopping_lists")).toBe(1);
  });

});

describe("R1 provider stream boundaries", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function responseChunks(parts: string[]): Response {
    const encoded = parts.map((part) => new TextEncoder().encode(part));
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of encoded) controller.enqueue(part);
          controller.close();
        },
      }),
      { status: 200 },
    );
  }

  async function collect(llm: Llm, model: string): Promise<string> {
    let text = "";
    for await (const delta of llm.stream(model, [{ role: "user", content: "Hallo" }])) text += delta;
    return text;
  }

  it("reads OpenAI-compatible CRLF frames even when the frame separator is split across network chunks", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        responseChunks([
          'data: {"choices":[{"delta":{"content":"Hal"}}]}\r',
          '\n\r\n',
          'data: {"choices":[{"delta":{"content":"lo"}}]}\r\n\r\n',
          'data: [DONE]\r\n\r\n',
        ]),
    );
    const llm = createLlm({ LLM_BASE_URL: "https://llm.example/v1", LLM_API_KEY: "k" })!;
    await expect(collect(llm, "openai/x")).resolves.toBe("Hallo");
  });

  it("throws an OpenAI-compatible provider error event instead of treating it as an empty success", async () => {
    vi.stubGlobal(
      "fetch",
      async () => responseChunks(['event: error\ndata: {"error":{"message":"Modell überlastet"}}\n\n']),
    );
    const llm = createLlm({ LLM_BASE_URL: "https://llm.example/v1", LLM_API_KEY: "k" })!;
    await expect(collect(llm, "openai/x")).rejects.toThrow("Modell überlastet");
  });

  it("treats EOF after an OpenAI-compatible delta but before [DONE] as an interrupted stream", async () => {
    vi.stubGlobal(
      "fetch",
      async () => responseChunks(['data: {"choices":[{"delta":{"content":"Hal"}}]}\n\n']),
    );
    const llm = createLlm({ LLM_BASE_URL: "https://llm.example/v1", LLM_API_KEY: "k" })!;
    await expect(collect(llm, "openai/x")).rejects.toThrow(/vorzeitig|unterbrochen/i);
  });

  it("treats EOF before Anthropic message_stop as an interrupted stream", async () => {
    vi.stubGlobal(
      "fetch",
      async () => responseChunks(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hal"}}\n\n']),
    );
    const llm = createLlm({ LLM_BASE_URL: "https://llm.example/v1", LLM_API_KEY: "k" })!;
    await expect(collect(llm, "claude-haiku-5-5")).rejects.toThrow(/vorzeitig|unterbrochen/i);
  });
});
