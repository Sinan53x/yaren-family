import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app";
import { createInvite, openDb, type Db } from "./db";
import { createLlm, fromAnthropic, isAnthropicModel, toAnthropic, type Llm, type LlmMessage, type LlmOpts, type LlmTool, type LlmToolCall } from "./llm";
import { BOT_TOOLS } from "./bots/tools";
import { firstSentence } from "./bots/chat";
import { suembuelTools } from "./bots/suembuel";
import { languageRule } from "./bots/prompts";
import { createSearch, fetchPage, htmlToText, isPrivateHost, parseBrave, parseDuckDuckGo, webSearch, type SearchApi } from "./search";
import { applyPrefsPatch, modelOptions } from "./features/prefs";
import type { BotTool } from "./features/types";
import type { ActivityEntry, Card, ChatMessage, ModelOption, Person, Prefs, ResearchSource, RunStep } from "../shared/types";

// ---- fakes ----------------------------------------------------------------------------

interface ChatCall {
  model: string;
  messages: LlmMessage[];
  tools: LlmTool[] | undefined;
}
interface StreamCall {
  model: string;
  messages: LlmMessage[];
}
type ScriptedReply = { content?: string | null; reasoning?: string; tool_calls?: LlmToolCall[] };

interface Fake {
  llm: Llm;
  chatCalls: ChatCall[];
  streamCalls: StreamCall[];
}

function fakeLlm(script: ScriptedReply[] = [], streamChunks: string[] = ["Hallo", " Welt"]): Fake {
  const chatCalls: ChatCall[] = [];
  const streamCalls: StreamCall[] = [];
  let round = 0;
  const llm: Llm = {
    models: { fast: "fast-model", chat: "chat-model" },
    async json() {
      return "{}";
    },
    async chat(model, messages, opts?: LlmOpts & { tools?: LlmTool[] }) {
      chatCalls.push({ model, messages: structuredClone(messages), tools: opts?.tools });
      const reply = script[round++] ?? { content: "" };
      return { role: "assistant", content: reply.content ?? null, ...(reply.reasoning ? { reasoning: reply.reasoning } : {}), ...(reply.tool_calls ? { tool_calls: reply.tool_calls } : {}) };
    },
    async *stream(model, messages) {
      streamCalls.push({ model, messages: structuredClone(messages) });
      for (const c of streamChunks) yield c;
    },
  };
  return { llm, chatCalls, streamCalls };
}

function call(name: string, args: Record<string, unknown>, id = `call_${name}`): LlmToolCall {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function fakeTool(name: string, label: string, run: BotTool["run"]): BotTool {
  return {
    label,
    def: { type: "function", function: { name, description: name, parameters: { type: "object", properties: {} } } },
    run,
  };
}

function fakeSearch(overrides: Partial<SearchApi> = {}): SearchApi & { queries: string[]; pages: string[] } {
  const queries: string[] = [];
  const pages: string[] = [];
  return {
    queries,
    pages,
    async webSearch(q) {
      queries.push(q);
      return [
        { title: "Vitamin D – Wikipedia", url: "https://de.wikipedia.org/wiki/Vitamin_D", snippet: "Vitamin D ist ein Prohormon." },
        { title: "DGE: Vitamin D", url: "https://www.dge.de/vitamin-d", snippet: "20 Mikrogramm pro Tag." },
      ] satisfies ResearchSource[];
    },
    async fetchPage(url) {
      pages.push(url);
      return "Seitentext über Vitamin D.";
    },
    ...overrides,
  };
}

// ---- app helpers ----------------------------------------------------------------------

let db: Db;
const savedTools = { ...BOT_TOOLS };

beforeEach(() => {
  db = openDb(":memory:");
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of Object.keys(BOT_TOOLS)) delete BOT_TOOLS[k as keyof typeof BOT_TOOLS];
  Object.assign(BOT_TOOLS, savedTools);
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

const jsonHeaders = (cookie: string) => ({ "content-type": "application/json", cookie });
const authed = (cookie: string) => ({ headers: { cookie } });
const patch = (cookie: string, body: unknown) => ({ method: "PATCH", headers: jsonHeaders(cookie), body: JSON.stringify(body) });

interface SseEvent {
  event: string;
  data: unknown;
}

async function readSse(res: Response): Promise<SseEvent[]> {
  const text = await res.text();
  return text
    .split("\n\n")
    .map((f) => f.trim())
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

async function send(app: ReturnType<typeof createApp>, cookie: string, botId: string, text: string): Promise<SseEvent[]> {
  const res = await app.request(`/api/bots/${botId}/messages`, {
    method: "POST",
    headers: jsonHeaders(cookie),
    body: JSON.stringify({ text }),
  });
  expect(res.status).toBe(200);
  return readSse(res);
}

const stepOf = (e: SseEvent) => e.data as { index: number; step: RunStep };

const MENU_CARD: Card = {
  type: "menu",
  menu: {
    id: "m1",
    title: "23.–29. November",
    subtitle: "7 Abendessen",
    days: [],
    createdBy: "mama",
    createdAt: "2026-11-22T10:00:00.000Z",
    updatedAt: "2026-11-22T10:00:00.000Z",
  },
};

// ---- the generic tool loop ------------------------------------------------------------

describe("generic tool loop", () => {
  function menuTool(): BotTool {
    return fakeTool("save_week_menu", "Wochenmenü speichern", async (args, ctx) => {
      ctx.emitCard(MENU_CARD);
      return { result: { ok: true, saved: args.title }, summary: "7 Tage gespeichert" };
    });
  }

  it("emits user → lesen → gedanke → befehl running → card → karte → befehl done → delta → done", async () => {
    BOT_TOOLS.reyhan = [menuTool()];
    const fake = fakeLlm(
      [
        {
          content: null,
          reasoning: "Ich plane sieben Abendessen ohne Schärfe. Danach speichere ich sie.",
          tool_calls: [call("save_week_menu", { title: "23.–29. November" })],
        },
        { content: "Fertig." },
      ],
      ["Das ", "Menü steht."],
    );
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "reyhan", "Plan mir ein Wochenmenü");

    expect(events.map((e) => e.event)).toEqual([
      "user",
      "step", // lesen
      "step", // gedanke
      "step", // befehl running
      "card",
      "step", // karte
      "step", // befehl done
      "delta",
      "delta",
      "done",
    ]);
    const steps = events.filter((e) => e.event === "step").map(stepOf);
    expect(steps.map((s) => `${s.index}:${s.step.kind}:${s.step.status}`)).toEqual([
      "0:lesen:done",
      "1:gedanke:done",
      "2:befehl:running",
      "3:karte:done",
      "2:befehl:done",
    ]);
    expect(steps[1]!.step.detail).toBe("Ich plane sieben Abendessen ohne Schärfe.");
    expect(steps[2]!.step.label).toBe("Wochenmenü speichern");
    expect(steps[2]!.step.ms).toBeNull();
    expect(steps[4]!.step.ms).toBeGreaterThanOrEqual(0);
    expect(steps[4]!.step.detail).toBe("23.–29. November → 7 Tage gespeichert");
    expect(steps[3]!.step.detail).toBe("23.–29. November");
    expect(events.find((e) => e.event === "card")!.data).toEqual(MENU_CARD);
  });

  it("stores cards, steps and the model on the assistant message, and returns them from the thread", async () => {
    BOT_TOOLS.reyhan = [menuTool()];
    const fake = fakeLlm([{ content: null, tool_calls: [call("save_week_menu", { title: "x" })] }, { content: "ok" }]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "reyhan", "Plan");
    const done = events.at(-1)!.data as ChatMessage;
    expect(done.model).toBe("chat-model");
    expect(done.cards).toEqual([MENU_CARD]);
    expect(done.steps.map((s) => s.kind)).toEqual(["lesen", "befehl", "karte"]);
    expect(done.steps.every((s) => s.status === "done" && s.ms !== null)).toBe(true);
    expect(done.pinned).toBe(false);

    const thread = (await (await app.request("/api/bots/reyhan/messages", authed(cookie))).json()) as ChatMessage[];
    expect(thread.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(thread[1]).toEqual(done);
    expect(thread[0]!.cards).toEqual([]);
    expect(thread[0]!.model).toBeNull();
  });

  it("calls the tool rounds with the fast model and the tool defs, then streams with the chat model", async () => {
    BOT_TOOLS.lale = [fakeTool("add_shopping_items", "Auf die Liste", async () => ({ result: { ok: true }, summary: "ok" }))];
    const fake = fakeLlm([{ content: null, tool_calls: [call("add_shopping_items", {})] }, { content: "" }]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    await send(app, cookie, "lale", "Setz Milch auf die Liste");
    expect(fake.chatCalls.map((c) => c.model)).toEqual(["fast-model", "fast-model"]);
    expect(fake.chatCalls[0]!.tools!.map((t) => t.function.name)).toEqual(["add_shopping_items"]);
    expect(fake.streamCalls.map((c) => c.model)).toEqual(["chat-model"]);
    // The streamed answer sees the tool exchange.
    const roles = fake.streamCalls[0]!.messages.map((m) => m.role);
    expect(roles).toEqual(["system", "user", "assistant", "tool"]);
  });

  it("stops after 8 tool rounds and still streams an answer", async () => {
    let runs = 0;
    BOT_TOOLS.lale = [fakeTool("loop", "Schleife", async () => ((runs += 1), { result: { n: runs }, summary: `Lauf ${runs}` }))];
    const endless = Array.from({ length: 10 }, () => ({ content: null, tool_calls: [call("loop", {})] }));
    const fake = fakeLlm(endless);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "los");
    expect(fake.chatCalls).toHaveLength(8);
    expect(runs).toBe(8);
    expect(events.at(-1)!.event).toBe("done");
  });

  it("marks a failing tool as an error step and tells the model", async () => {
    BOT_TOOLS.lale = [
      fakeTool("boom", "Kaputt", async () => {
        throw new Error("Datenbank weg");
      }),
      fakeTool("soft", "Weich", async () => ({ result: { error: "Nicht gefunden." }, summary: "nichts gefunden" })),
    ];
    const fake = fakeLlm([
      { content: null, tool_calls: [call("boom", {}), call("soft", {}, "c2"), call("nope", {}, "c3")] },
      { content: "" },
    ]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "los");
    const done = events.at(-1)!.data as ChatMessage;
    expect(done.steps.map((s) => `${s.label}:${s.status}`)).toEqual(["Kaputt:error", "Weich:error", "nope:error"]);
    expect(done.steps[0]!.detail).toBe("Datenbank weg");
    const toolMsgs = fake.chatCalls[1]!.messages.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content!));
    expect(toolMsgs).toEqual([{ error: "Datenbank weg" }, { error: "Nicht gefunden." }, { error: "Unbekanntes Werkzeug: nope" }]);
  });

  it("emits no gedanke step when the model gives no reasoning, and the old Lale event order still holds", async () => {
    BOT_TOOLS.lale = [];
    const app = createApp(db, { llm: fakeLlm().llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "Hallo");
    expect(events.map((e) => e.event)).toEqual(["user", "delta", "delta", "done"]);
  });

  it("keeps the user message and sends an error event when the answer stream fails", async () => {
    const llm = fakeLlm().llm;
    llm.stream = async function* () {
      throw new Error("boom");
    };
    const app = createApp(db, { llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "Hallo");
    expect(events.at(-1)!.event).toBe("error");
    const thread = (await (await app.request("/api/bots/lale/messages", authed(cookie))).json()) as ChatMessage[];
    expect(thread.map((m) => m.role)).toEqual(["user"]);
  });

  it("firstSentence cuts at the first sentence and at 140 chars", () => {
    expect(firstSentence("Erst das. Dann das.")).toBe("Erst das.");
    expect(firstSentence("  \n ")).toBeNull();
    expect(firstSentence(undefined)).toBeNull();
    expect(firstSentence("Heute ist Sonntag, 22. November. Danach mehr.")).toBe("Heute ist Sonntag, 22. November.");
    expect(firstSentence("The user asks what we should plan. Then more.")).toBeNull();
    const long = firstSentence("x".repeat(300))!;
    expect(long).toHaveLength(140);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("Reyhan reads the meals", () => {
  it("emits a lesen step with the real meal count", async () => {
    const ts = "2026-11-20T12:00:00.000Z";
    for (const [i, what] of ["Linsensuppe", "Reis mit Gemüse"].entries()) {
      db.prepare(
        "INSERT INTO meals (id, personId, raw, what, items, eatenAt, slot, timeSource, createdAt, updatedAt, deletedAt) VALUES (?, 'mama', ?, ?, '[]', ?, 'mittag', 'now', ?, ?, NULL)"
      ).run(`meal${i}`, what, what, ts, ts, ts);
    }
    BOT_TOOLS.reyhan = [];
    const fake = fakeLlm();
    const app = createApp(db, { llm: fake.llm, now: () => new Date("2026-11-22T10:00:00.000Z") });
    const cookie = await login("deniz", app); // admin → Mama's meals
    const events = await send(app, cookie, "reyhan", "Was koche ich?");
    const lesen = events.filter((e) => e.event === "step").map(stepOf)[0]!.step;
    expect(lesen.kind).toBe("lesen");
    expect(lesen.detail).toContain("(2)");
    expect(fake.streamCalls[0]!.messages[0]!.content).toContain("Linsensuppe");
  });
});

// ---- models & prefs -------------------------------------------------------------------

describe("models", () => {
  it("GET /api/models lists the curated options, Standard first", async () => {
    const app = createApp(db, { llm: fakeLlm().llm });
    const cookie = await login("mama", app);
    const models = (await (await app.request("/api/models", authed(cookie))).json()) as ModelOption[];
    expect(models.map((m) => m.label)).toEqual(["Standard", "Claude Sonnet 5.5", "Claude Haiku 5.5"]);
    expect(models[0]!.id).toBe("chat-model"); // the configured default
    expect(models.every((m) => m.note.length > 0)).toBe(true);
    expect(modelOptions()[0]!.id).toBe("default");
  });

  it("answers with the model picked in Prefs.models[botId], per person", async () => {
    BOT_TOOLS.lale = [];
    const fake = fakeLlm();
    const app = createApp(db, { llm: fake.llm });
    const mama = await login("mama", app);
    const deniz = await login("deniz", app);
    const res = await app.request("/api/prefs", patch(mama, { models: { lale: "claude-sonnet-5-5" } }));
    expect(res.status).toBe(200);

    const mamaDone = (await send(app, mama, "lale", "Hallo")).at(-1)!.data as ChatMessage;
    expect(mamaDone.model).toBe("claude-sonnet-5-5");
    const denizDone = (await send(app, deniz, "lale", "Hallo")).at(-1)!.data as ChatMessage;
    expect(denizDone.model).toBe("chat-model");
    expect(fake.streamCalls.map((c) => c.model)).toEqual(["claude-sonnet-5-5", "chat-model"]);
  });
});

describe("model fallback", () => {
  it("answers with the default model when the picked one is unavailable, and stores the model that answered", async () => {
    BOT_TOOLS.lale = [];
    const fake = fakeLlm();
    const real = fake.llm.stream.bind(fake.llm);
    fake.llm.stream = async function* (model, messages, opts) {
      if (model === "claude-haiku-5-5") throw new Error("LLM-Fehler 403: MODEL_NOT_IN_PLAN");
      yield* real(model, messages, opts);
    };
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    await app.request("/api/prefs", patch(cookie, { models: { lale: "claude-haiku-5-5" } }));
    const events = await send(app, cookie, "lale", "Hallo");
    const done = events.at(-1)!.data as ChatMessage;
    expect(done.text).toBe("Hallo Welt");
    expect(done.model).toBe("chat-model");
  });
});

describe("prefs", () => {
  it("returns defaults, and each person has their own", async () => {
    const app = createApp(db, { llm: null });
    const mama = await login("mama", app);
    const deniz = await login("deniz", app);
    const defaults = (await (await app.request("/api/prefs", authed(mama))).json()) as Prefs;
    expect(defaults).toEqual({ pinned: ["nar", "papatya", "reyhan"], models: {}, notifications: false });
    await app.request("/api/prefs", patch(mama, { pinned: ["lale", "nar"], notifications: true }));
    const m = (await (await app.request("/api/prefs", authed(mama))).json()) as Prefs;
    const s = (await (await app.request("/api/prefs", authed(deniz))).json()) as Prefs;
    expect(m).toEqual({ pinned: ["lale", "nar"], models: {}, notifications: true });
    expect(s.pinned).toEqual(["nar", "papatya", "reyhan"]);
  });

  it("rejects more than 3 pinned, duplicates, unknown bots, unknown models, wrong types", async () => {
    const app = createApp(db, { llm: null });
    const cookie = await login("mama", app);
    const bad: unknown[] = [
      { pinned: ["nar", "lale", "reyhan", "papatya"] },
      { pinned: ["nar", "nar"] },
      { pinned: ["nar", "gibtsnicht"] },
      { pinned: "nar" },
      { models: { lale: "irgendein/modell" } },
      { models: { gibtsnicht: "claude-sonnet-5-5" } },
      { models: [] },
      { notifications: "ja" },
      [],
    ];
    for (const body of bad) {
      const res = await app.request("/api/prefs", patch(cookie, body));
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(((await res.json()) as { error: string }).error.length).toBeGreaterThan(0);
    }
    const after = (await (await app.request("/api/prefs", authed(cookie))).json()) as Prefs;
    expect(after.pinned).toEqual(["nar", "papatya", "reyhan"]);
  });

  it("merges models and removes an override with null", () => {
    const allowed = modelOptions().map((m) => m.id);
    const a = applyPrefsPatch({ pinned: [], models: { lale: allowed[1]! }, notifications: false }, { models: { reyhan: allowed[2]! } }, allowed);
    expect(a).toEqual({ ok: true, value: { pinned: [], models: { lale: allowed[1], reyhan: allowed[2] }, notifications: false } });
    const b = applyPrefsPatch(a.ok ? a.value : (undefined as never), { models: { lale: null } }, allowed);
    expect(b.ok && b.value.models).toEqual({ reyhan: allowed[2] });
  });

  it("PATCH /api/me changes my language, Einfach-Modus and text size, and validates", async () => {
    const app = createApp(db, { llm: null });
    const cookie = await login("deniz", app);
    const res = await app.request("/api/me", patch(cookie, { locale: "tr", simpleMode: true, textSize: "sehr-gross" }));
    expect(res.status).toBe(200);
    const me = (await res.json()) as Person;
    expect(me).toMatchObject({ id: "deniz", locale: "tr", simpleMode: true, textSize: "sehr-gross" });
    expect(((await (await app.request("/api/me", authed(cookie))).json()) as Person).locale).toBe("tr");
    for (const body of [{ locale: "fr" }, { simpleMode: "ja" }, { textSize: "riesig" }]) {
      expect((await app.request("/api/me", patch(cookie, body))).status).toBe(400);
    }
  });

  it("only an admin may PATCH /api/people/:id", async () => {
    const app = createApp(db, { llm: null });
    const deniz = await login("deniz", app);
    const mama = await login("mama", app);
    expect((await app.request("/api/people/deniz", patch(mama, { locale: "en" }))).status).toBe(403);
    const ok = await app.request("/api/people/mama", patch(deniz, { textSize: "sehr-gross", locale: "tr" }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ id: "mama", textSize: "sehr-gross", locale: "tr" });
    expect((await app.request("/api/people/niemand", patch(deniz, { locale: "en" }))).status).toBe(404);
  });

  it("seeds Mama with text size gross and Deniz with normal", async () => {
    const app = createApp(db, { llm: null });
    const mama = (await (await app.request("/api/me", authed(await login("mama", app)))).json()) as Person;
    const deniz = (await (await app.request("/api/me", authed(await login("deniz", app)))).json()) as Person;
    expect(mama.textSize).toBe("gross");
    expect(deniz.textSize).toBe("normal");
  });

  it("migrates an existing database once: Mama gets gross, later choices survive a reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-s1-"));
    try {
      const path = join(dir, "yaren.db");
      const first = openDb(path);
      first.prepare("UPDATE people SET textSize = 'normal' WHERE id = 'mama'").run();
      first.close();
      const second = openDb(path);
      expect((second.prepare("SELECT textSize FROM people WHERE id = 'mama'").get() as { textSize: string }).textSize).toBe("normal");
      const cols = (second.prepare("PRAGMA table_info(messages)").all() as { name: string }[]).map((c) => c.name);
      expect(cols).toEqual(expect.arrayContaining(["cards", "steps", "model", "pinned"]));
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---- locale ---------------------------------------------------------------------------

describe("locale in the prompt", () => {
  it("tells the bot to answer in the person's language", async () => {
    BOT_TOOLS.lale = [];
    const fake = fakeLlm();
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("deniz", app);
    const systemOf = (i: number) => fake.streamCalls[i]!.messages[0]!.content!;

    await send(app, cookie, "lale", "eins");
    expect(systemOf(0)).toContain(languageRule("de"));
    expect(systemOf(0)).toContain("Antworte auf Deutsch.");

    await app.request("/api/me", patch(cookie, { locale: "en" }));
    await send(app, cookie, "lale", "zwei");
    expect(systemOf(1)).toContain("Antworte auf Englisch");
    expect(systemOf(1)).not.toContain("Antworte auf Deutsch.");

    await app.request("/api/me", patch(cookie, { locale: "tr" }));
    await send(app, cookie, "lale", "drei");
    expect(systemOf(2)).toContain("Antworte auf Türkisch");
    expect(systemOf(2).endsWith("Son kural: cevabının tamamını Türkçe yaz.")).toBe(true);
    expect(systemOf(1).endsWith("Final rule: write your whole answer in English.")).toBe(true);
    expect(systemOf(0)).not.toContain("Final rule");
  });
});

// ---- pinning --------------------------------------------------------------------------

describe("pinning", () => {
  it("pins and unpins my own user message; assistant and foreign messages are refused", async () => {
    BOT_TOOLS.lale = [];
    const app = createApp(db, { llm: fakeLlm().llm });
    const mama = await login("mama", app);
    const deniz = await login("deniz", app);
    const events = await send(app, mama, "lale", "Merk dir das");
    const user = events[0]!.data as ChatMessage;
    const assistant = events.at(-1)!.data as ChatMessage;

    const pin = await app.request(`/api/bots/lale/messages/${user.id}`, patch(mama, { pinned: true }));
    expect(pin.status).toBe(200);
    expect(((await pin.json()) as ChatMessage).pinned).toBe(true);
    const thread = (await (await app.request("/api/bots/lale/messages", authed(mama))).json()) as ChatMessage[];
    expect(thread.map((m) => m.pinned)).toEqual([true, false]);

    const unpin = await app.request(`/api/bots/lale/messages/${user.id}`, patch(mama, { pinned: false }));
    expect(((await unpin.json()) as ChatMessage).pinned).toBe(false);

    expect((await app.request(`/api/bots/lale/messages/${assistant.id}`, patch(mama, { pinned: true }))).status).toBe(400);
    expect((await app.request(`/api/bots/lale/messages/${user.id}`, patch(deniz, { pinned: true }))).status).toBe(404);
    expect((await app.request(`/api/bots/reyhan/messages/${user.id}`, patch(mama, { pinned: true }))).status).toBe(404);
    expect((await app.request(`/api/bots/lale/messages/${user.id}`, patch(mama, { pinned: "ja" }))).status).toBe(400);
    expect((await app.request(`/api/bots/nar/messages/${user.id}`, patch(mama, { pinned: true }))).status).toBe(404);
  });
});

// ---- activity -------------------------------------------------------------------------

describe("activity", () => {
  async function runs() {
    BOT_TOOLS.reyhan = [fakeTool("save_week_menu", "Wochenmenü speichern", async (_a, ctx) => (ctx.emitCard(MENU_CARD), { result: {}, summary: "ok" }))];
    BOT_TOOLS.lale = [];
    const fake = fakeLlm([
      { content: null, reasoning: "Ich speichere das Menü.", tool_calls: [call("save_week_menu", {})] },
      { content: "" },
    ]);
    const app = createApp(db, { llm: fake.llm });
    const mama = await login("mama", app);
    const deniz = await login("deniz", app);
    await send(app, mama, "reyhan", "Plan mir die Woche, bitte ohne Schärfe");
    await send(app, mama, "lale", "Hallo"); // no steps → not an activity
    await send(app, deniz, "reyhan", "Nur Deniz' Anfrage");
    return { app, mama, deniz };
  }

  it("lists my runs with the request, steps, model and total, newest first, without step-less replies", async () => {
    const { app, mama } = await runs();
    const list = (await (await app.request("/api/activity", authed(mama))).json()) as ActivityEntry[];
    expect(list).toHaveLength(1);
    const e = list[0]!;
    expect(e).toMatchObject({ botId: "reyhan", personId: "mama", request: "Plan mir die Woche, bitte ohne Schärfe", model: "chat-model" });
    expect(e.steps.map((s) => s.kind)).toEqual(["lesen", "gedanke", "befehl", "karte"]);
    expect(e.totalMs).toBe(e.steps.reduce((sum, s) => sum + (s.ms ?? 0), 0));
    expect(e.messageId).toBeTruthy();
  });

  it("filters by bot, rejects unknown bots, and shows the family only to an admin with all=1", async () => {
    const { app, mama, deniz } = await runs();
    expect(((await (await app.request("/api/activity?botId=lale", authed(mama))).json()) as ActivityEntry[])).toEqual([]);
    expect(((await (await app.request("/api/activity?botId=reyhan", authed(mama))).json()) as ActivityEntry[])).toHaveLength(1);
    expect((await app.request("/api/activity?botId=gibtsnicht", authed(mama))).status).toBe(400);

    const family = (await (await app.request("/api/activity?all=1", authed(deniz))).json()) as ActivityEntry[];
    expect(family.map((e) => e.personId).sort()).toEqual(["deniz", "mama"]);
    const memberAll = (await (await app.request("/api/activity?all=1", authed(mama))).json()) as ActivityEntry[];
    expect(memberAll.map((e) => e.personId)).toEqual(["mama"]);
  });
});

// ---- Sümbül ---------------------------------------------------------------------------

describe("Sümbül", () => {
  it("searches once, emits suche + karte steps and a research card, then answers", async () => {
    const search = fakeSearch();
    BOT_TOOLS.suembuel = suembuelTools(search);
    const fake = fakeLlm(
      [
        { content: null, tool_calls: [call("web_search", { query: "Vitamin D Winter Bedarf" })] },
        { content: "" },
      ],
      ["Etwa 20 µg [2]."],
    );
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "suembuel", "Wie viel Vitamin D im Winter?");

    expect(search.queries).toEqual(["Vitamin D Winter Bedarf"]);
    const card = events.find((e) => e.event === "card")!.data as Card;
    expect(card).toMatchObject({ type: "research", query: "Vitamin D Winter Bedarf" });
    expect(card.type === "research" && card.sources.map((s) => s.url)).toEqual([
      "https://de.wikipedia.org/wiki/Vitamin_D",
      "https://www.dge.de/vitamin-d",
    ]);
    const done = events.at(-1)!.data as ChatMessage;
    expect(done.steps.map((s) => [s.kind, s.label, s.detail])).toEqual([
      ["suche", "Websuche", "Vitamin D Winter Bedarf → 2 Treffer"],
      ["karte", "Karte", "Vitamin D Winter Bedarf"],
    ]);
    expect(done.cards).toEqual([card]);
    expect(done.text).toBe("Etwa 20 µg [2].");
    // The tool result handed to the model numbers the sources.
    const toolMsg = JSON.parse(fake.chatCalls[1]!.messages.find((m) => m.role === "tool")!.content!) as { sources: { n: number; site: string }[] };
    expect(toolMsg.sources.map((s) => [s.n, s.site])).toEqual([[1, "de.wikipedia.org"], [2, "dge.de"]]);
    // The prompt demands numbered citations and honesty.
    expect(fake.chatCalls[0]!.messages[0]!.content).toContain("[1]");
  });

  it("read_page emits a lesen step; a second search in the same answer is refused", async () => {
    const search = fakeSearch();
    BOT_TOOLS.suembuel = suembuelTools(search);
    const fake = fakeLlm([
      {
        content: null,
        tool_calls: [
          call("web_search", { query: "a" }, "c1"),
          call("web_search", { query: "b" }, "c2"),
          call("read_page", { url: "https://www.dge.de/vitamin-d" }, "c3"),
        ],
      },
      { content: "" },
    ]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const done = (await send(app, cookie, "suembuel", "frage")).at(-1)!.data as ChatMessage;
    expect(search.queries).toEqual(["a"]);
    expect(search.pages).toEqual(["https://www.dge.de/vitamin-d"]);
    expect(done.cards).toHaveLength(1);
    expect(done.steps.map((s) => `${s.kind}:${s.status}`)).toEqual(["suche:done", "karte:done", "suche:error", "lesen:done"]);
    expect(done.steps[3]!.detail).toContain("dge.de gelesen");
  });

  it("says honestly when the search fails: error step, no card, and the model is told not to invent", async () => {
    const search = fakeSearch({
      async webSearch() {
        throw new Error("Die Suchmaschine blockiert gerade automatische Anfragen.");
      },
    });
    BOT_TOOLS.suembuel = suembuelTools(search);
    const fake = fakeLlm([{ content: null, tool_calls: [call("web_search", { query: "x" })] }, { content: "" }], ["Die Suche hat nicht geklappt."]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "suembuel", "frage");
    expect(events.some((e) => e.event === "card")).toBe(false);
    const done = events.at(-1)!.data as ChatMessage;
    expect(done.cards).toEqual([]);
    expect(done.steps).toHaveLength(1);
    expect(done.steps[0]).toMatchObject({ kind: "suche", status: "error" });
    expect(done.steps[0]!.detail).toContain("Suche fehlgeschlagen");
    const toolMsg = JSON.parse(fake.chatCalls[1]!.messages.find((m) => m.role === "tool")!.content!) as { error: string };
    expect(toolMsg.error).toContain("blockiert");
    expect(toolMsg.error).toContain("erfinde nichts");
  });

  it("an empty result is reported as an error too", async () => {
    BOT_TOOLS.suembuel = suembuelTools(fakeSearch({ webSearch: async () => [] }));
    const fake = fakeLlm([{ content: null, tool_calls: [call("web_search", { query: "x" })] }, { content: "" }]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const done = (await send(app, cookie, "suembuel", "frage")).at(-1)!.data as ChatMessage;
    expect(done.steps[0]).toMatchObject({ kind: "suche", status: "error" });
    expect(done.cards).toEqual([]);
  });
});

// ---- search.ts ------------------------------------------------------------------------

const DDG_HTML = `
<div class="result results_links results_links_deep web-result">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fde.wikipedia.org%2Fwiki%2FVitamin_D&amp;rut=abc">Vitamin D &amp; Sonne – <b>Wikipedia</b></a></h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fde.wikipedia.org%2Fwiki%2FVitamin_D">Vitamin D ist ein <b>Prohormon</b>.</a>
</div>
<div class="result result--ad">
  <h2 class="result__title"><a class="result__a" href="https://duckduckgo.com/y.js?ad_provider=x">Anzeige</a></h2>
</div>
<div class="result">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="https://www.dge.de/vitamin-d/">DGE</a></h2>
  <a class="result__snippet" href="https://www.dge.de/vitamin-d/">20 Mikrogramm&nbsp;pro Tag.</a>
</div>
<div class="result">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="https://www.dge.de/vitamin-d/">DGE doppelt</a></h2>
</div>`;

describe("search.ts", () => {
  it("parses DuckDuckGo results: unwraps redirects, drops ads and duplicates, decodes entities", () => {
    expect(parseDuckDuckGo(DDG_HTML)).toEqual([
      { title: "Vitamin D & Sonne – Wikipedia", url: "https://de.wikipedia.org/wiki/Vitamin_D", snippet: "Vitamin D ist ein Prohormon." },
      { title: "DGE", url: "https://www.dge.de/vitamin-d/", snippet: "20 Mikrogramm pro Tag." },
    ]);
  });

  it("returns at most 6 results", () => {
    const many = Array.from({ length: 10 }, (_, i) => `<a class="result__a" href="https://example${i}.org/">T${i}</a>`).join("");
    expect(parseDuckDuckGo(many)).toHaveLength(6);
  });

  it("webSearch queries the HTML endpoint with a browser user agent", async () => {
    let seen: { url: string; ua: string | null } | null = null;
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen = { url, ua: new Headers(init?.headers).get("user-agent") };
      return new Response(DDG_HTML, { status: 200 });
    }) as unknown as typeof fetch;
    const results = await webSearch("Vitamin D Winter", fetchFn);
    expect(results).toHaveLength(2);
    expect(seen!.url).toBe("https://html.duckduckgo.com/html/?q=Vitamin%20D%20Winter");
    expect(seen!.ua).toContain("Mozilla/5.0");
  });

  it("webSearch fails loudly on HTTP errors and on a bot check", async () => {
    const http = (async () => new Response("nope", { status: 503 })) as unknown as typeof fetch;
    await expect(webSearch("x", http)).rejects.toThrow("503");
    const blocked = (async () => new Response("<html>anomaly detected</html>", { status: 200 })) as unknown as typeof fetch;
    await expect(webSearch("x", blocked)).rejects.toThrow("blockiert");
    const nothing = (async () => new Response("<html>nichts</html>", { status: 200 })) as unknown as typeof fetch;
    expect(await webSearch("x", nothing)).toEqual([]);
    await expect(webSearch("   ", http)).rejects.toThrow("leer");
  });

  const BRAVE_HTML = `<div class="snippet svelte-x" data-pos="1" data-type="web" data-keynav="true"><div class="result-wrapper"><a href="https://www.dge.de/vitamin-d/?a=1&amp;b=2" target="_self" class="l1"><cite>dge.de</cite><div class="title search-snippet-title line-clamp-1 svelte-y" title="x">Vitamin D &amp; <strong>mehr</strong> – DGE</div></a><div class="generic-snippet"><div class="content desktop-default-regular t-primary"><span class="t-secondary">vor 2 Wochen -</span> <!---->20 Mikrogramm&nbsp;pro <strong>Tag</strong>.<!----></div></div></div></div>
<div class="snippet" data-pos="2" data-type="web"><a href="https://example.org/a"><div class="title search-snippet-title">Direkt</div></a></div>
<div class="snippet" data-pos="3" data-type="web"><a href="https://example.org/a"><div class="title search-snippet-title">Doppelt</div></a></div>
<div class="snippet" data-pos="4" data-type="web"><div class="title search-snippet-title">Ohne Link</div></div>`;

  it("parses Brave results: link, title, snippet without the age prefix, no duplicates", () => {
    expect(parseBrave(BRAVE_HTML)).toEqual([
      { title: "Vitamin D & mehr – DGE", url: "https://www.dge.de/vitamin-d/?a=1&b=2", snippet: "20 Mikrogramm pro Tag." },
      { title: "Direkt", url: "https://example.org/a", snippet: "" },
    ]);
  });

  it("webSearch falls back to Brave when DuckDuckGo blocks, and fails honestly when both do", async () => {
    const urls: string[] = [];
    const fallback = (async (url: string) => {
      urls.push(url);
      return new Response(url.includes("duckduckgo") ? "<html>anomaly</html>" : BRAVE_HTML, { status: url.includes("duckduckgo") ? 202 : 200 });
    }) as unknown as typeof fetch;
    const results = await webSearch("Vitamin D", fallback);
    expect(results.map((r) => r.url)).toEqual(["https://www.dge.de/vitamin-d/?a=1&b=2", "https://example.org/a"]);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain("search.brave.com/search?source=web&q=Vitamin%20D");

    const bothDown = (async (url: string) =>
      new Response(url.includes("duckduckgo") ? "<html>anomaly</html>" : "Fehler", { status: url.includes("duckduckgo") ? 202 : 500 })) as unknown as typeof fetch;
    await expect(webSearch("x", bothDown)).rejects.toThrow(/DuckDuckGo blockiert.*Brave hat mit 500/);
  });

  it("htmlToText drops scripts, styles and tags and decodes entities", () => {
    const text = htmlToText("<html><head><style>p{}</style><script>evil()</script></head><body><nav>Menü</nav><h1>Titel</h1><p>Eins&nbsp;&amp; zwei.</p><p>Drei</p></body></html>");
    expect(text).toBe("Titel\nEins & zwei.\nDrei");
  });

  it("fetchPage returns text, capped at 8000 chars", async () => {
    const fetchFn = (async () =>
      new Response(`<html><body><p>${"a".repeat(20_000)}</p></body></html>`, { status: 200, headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    const text = await fetchPage("https://example.org/", fetchFn);
    expect(text).toHaveLength(8000);
  });

  it("fetchPage refuses private hosts, odd schemes, redirects into the LAN, and non-text", async () => {
    const never = (async () => {
      throw new Error("must not fetch");
    }) as unknown as typeof fetch;
    for (const url of ["http://localhost:4310/api/me", "http://192.168.1.5/", "http://127.0.0.1/", "http://[::1]/", "http://nas/", "file:///etc/passwd", "ftp://example.org/"]) {
      await expect(fetchPage(url, never), url).rejects.toThrow();
    }
    const redirect = (async () => new Response(null, { status: 302, headers: { location: "http://10.0.0.1/admin" } })) as unknown as typeof fetch;
    await expect(fetchPage("https://example.org/", redirect)).rejects.toThrow("nicht abrufen");
    const pdf = (async () => new Response("%PDF", { status: 200, headers: { "content-type": "application/pdf" } })) as unknown as typeof fetch;
    await expect(fetchPage("https://example.org/a.pdf", pdf)).rejects.toThrow("kein Text");
    await expect(fetchPage("kein url", never)).rejects.toThrow("gültige Adresse");
  });

  it("fetchPage follows a public redirect", async () => {
    const hops: string[] = [];
    const fetchFn = (async (url: string) => {
      hops.push(url);
      if (url === "https://example.org/a") return new Response(null, { status: 301, headers: { location: "/b" } });
      return new Response("Hallo Welt", { status: 200, headers: { "content-type": "text/plain" } });
    }) as unknown as typeof fetch;
    expect(await fetchPage("https://example.org/a", fetchFn)).toBe("Hallo Welt");
    expect(hops).toEqual(["https://example.org/a", "https://example.org/b"]);
  });

  it("isPrivateHost classifies loopback, LAN and public hosts", () => {
    for (const h of ["localhost", "foo.local", "10.1.2.3", "172.16.0.1", "192.168.0.9", "169.254.1.1", "100.64.0.1", "::1", "nas"]) expect(isPrivateHost(h), h).toBe(true);
    for (const h of ["example.org", "8.8.8.8", "172.32.0.1", "www.dge.de"]) expect(isPrivateHost(h), h).toBe(false);
  });

  it("createSearch wires both functions to the given fetch", async () => {
    const api = createSearch((async () => new Response(DDG_HTML, { status: 200 })) as unknown as typeof fetch);
    expect(await api.webSearch("x")).toHaveLength(2);
  });
});

// ---- llm.ts ---------------------------------------------------------------------------

describe("llm.ts: Claude through the Anthropic Messages shape", () => {
  const tool: LlmTool = { type: "function", function: { name: "create_reminder", description: "d", parameters: { type: "object", properties: { text: { type: "string" } } } } };
  const thread: LlmMessage[] = [
    { role: "system", content: "Du bist Papatya." },
    { role: "user", content: "Erinnere mich" },
    { role: "assistant", content: null, tool_calls: [call("create_reminder", { text: "Tabletten" }, "t1"), call("create_reminder", { text: "Arzt" }, "t2")] },
    { role: "tool", tool_call_id: "t1", name: "create_reminder", content: '{"ok":1}' },
    { role: "tool", tool_call_id: "t2", name: "create_reminder", content: '{"ok":2}' },
  ];

  it("routes only claude-* models to /messages", () => {
    expect(isAnthropicModel("claude-sonnet-5-5")).toBe(true);
    expect(isAnthropicModel("other/model-x")).toBe(false);
    expect(isAnthropicModel("gpt-6.1-sol")).toBe(false);
  });

  it("converts a tool exchange into tool_use / tool_result blocks and lifts the system prompt", () => {
    expect(toAnthropic(thread)).toEqual({
      system: "Du bist Papatya.",
      messages: [
        { role: "user", content: "Erinnere mich" },
        {
          role: "assistant",
          content: [
            { type: "tool_use", id: "t1", name: "create_reminder", input: { text: "Tabletten" } },
            { type: "tool_use", id: "t2", name: "create_reminder", input: { text: "Arzt" } },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "t1", content: '{"ok":1}' },
            { type: "tool_result", tool_use_id: "t2", content: '{"ok":2}' },
          ],
        },
      ],
    });
  });

  it("converts response blocks into text, tool calls and reasoning", () => {
    expect(
      fromAnthropic([
        { type: "thinking", thinking: "Ich lege es an." },
        { type: "text", text: "Moment." },
        { type: "tool_use", id: "t9", name: "create_reminder", input: { text: "x" } },
      ]),
    ).toEqual({
      role: "assistant",
      content: "Moment.",
      tool_calls: [{ id: "t9", type: "function", function: { name: "create_reminder", arguments: '{"text":"x"}' } }],
      reasoning: "Ich lege es an.",
    });
    expect(fromAnthropic([{ type: "text", text: "Hi" }])).toEqual({ role: "assistant", content: "Hi" });
  });

  it("chat() posts Claude models to /messages and others to /chat/completions, with Bearer auth", async () => {
    const seen: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown>, headers: new Headers(init.headers) });
      return new Response(
        JSON.stringify(url.endsWith("/messages") ? { content: [{ type: "text", text: "ok" }] } : { choices: [{ message: { content: "ok", reasoning: "Weil." } }] }),
        { status: 200 },
      );
    });
    const llm = createLlm({ LLM_BASE_URL: "https://llm.example/v1/", LLM_API_KEY: "k" })!;
    const claude = await llm.chat("claude-haiku-5-5", thread, { tools: [tool] });
    const other = await llm.chat("other/x", thread);
    expect(claude.content).toBe("ok");
    expect(other).toMatchObject({ content: "ok", reasoning: "Weil." });
    expect(seen.map((s) => s.url)).toEqual(["https://llm.example/v1/messages", "https://llm.example/v1/chat/completions"]);
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer k");
    expect(seen[0]!.headers.get("anthropic-version")).toBeTruthy();
    expect(seen[0]!.body).toMatchObject({ model: "claude-haiku-5-5", system: "Du bist Papatya.", tools: [{ name: "create_reminder", input_schema: tool.function.parameters }] });
    expect(seen[0]!.body.max_tokens).toBeGreaterThan(0);
    expect(seen[1]!.headers.get("anthropic-version")).toBeNull();
  });

  it("stream() reads Claude text deltas and sends tool_choice none when tools are given", async () => {
    let body: Record<string, unknown> = {};
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      body = JSON.parse(init.body as string) as Record<string, unknown>;
      const sse = [
        'event: message_start\ndata: {"type":"message_start"}',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hal"}}',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"nein"}}',
        'event: message_stop\ndata: {"type":"message_stop"}',
      ].join("\n\n") + "\n\n";
      return new Response(sse, { status: 200 });
    });
    const llm = createLlm({ LLM_BASE_URL: "https://llm.example/v1", LLM_API_KEY: "k" })!;
    let text = "";
    for await (const d of llm.stream("claude-sonnet-5-5", thread, { tools: [tool] })) text += d;
    expect(text).toBe("Hallo");
    expect(body).toMatchObject({ stream: true, tool_choice: { type: "none" } });
  });

  it("stream() passes tools with tool_choice none for OpenAI-compatible models too", async () => {
    let body: Record<string, unknown> = {};
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      body = JSON.parse(init.body as string) as Record<string, unknown>;
      return new Response('data: {"choices":[{"delta":{"content":"Ha"}}]}\n\ndata: {"choices":[{"delta":{"content":"llo"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
    });
    const llm = createLlm({ LLM_BASE_URL: "https://llm.example/v1", LLM_API_KEY: "k" })!;
    let text = "";
    for await (const d of llm.stream("other/x", thread, { tools: [tool] })) text += d;
    expect(text).toBe("Hallo");
    expect(body).toMatchObject({ stream: true, tool_choice: "none" });
    expect((body.tools as LlmTool[])[0]!.function.name).toBe("create_reminder");
  });

  it("an Anthropic stream error event throws", async () => {
    vi.stubGlobal("fetch", async () => new Response('event: error\ndata: {"type":"error","error":{"message":"überlastet"}}\n\n', { status: 200 }));
    const llm = createLlm({ LLM_BASE_URL: "https://llm.example/v1", LLM_API_KEY: "k" })!;
    await expect((async () => { for await (const _ of llm.stream("claude-haiku-5-5", [{ role: "user", content: "x" }])) void _; })()).rejects.toThrow("überlastet");
  });
});
