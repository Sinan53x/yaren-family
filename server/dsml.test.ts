import { describe, expect, it } from "vitest";
import { createApp } from "./app";
import { createInvite, openDb, type Db } from "./db";
import type { Llm, LlmMessage, LlmOpts, LlmTool, LlmToolCall } from "./llm";
import type { Card, ChatMessage } from "../shared/types";

type ScriptedReply = { content?: string | null; reasoning?: string; tool_calls?: LlmToolCall[] };

interface SseEvent {
  event: string;
  data: unknown;
}

interface Fake {
  llm: Llm;
  chatCalls: { model: string; messages: LlmMessage[] }[];
  streamCalls: { model: string; messages: LlmMessage[] }[];
}

function fakeLlm(chatScript: ScriptedReply[], streamScript: string[][]): Fake {
  const chatCalls: Fake["chatCalls"] = [];
  const streamCalls: Fake["streamCalls"] = [];
  let chatRound = 0;
  let streamRound = 0;
  const llm: Llm = {
    models: { fast: "fast-model", chat: "chat-model" },
    async json() {
      return "{}";
    },
    async chat(model, messages, _opts?: LlmOpts & { tools?: LlmTool[] }) {
      chatCalls.push({ model, messages: structuredClone(messages) });
      const reply = chatScript[chatRound++] ?? { content: null };
      return {
        role: "assistant",
        content: reply.content ?? null,
        ...(reply.reasoning ? { reasoning: reply.reasoning } : {}),
        ...(reply.tool_calls ? { tool_calls: reply.tool_calls } : {}),
      };
    },
    async *stream(model, messages) {
      streamCalls.push({ model, messages: structuredClone(messages) });
      for (const chunk of streamScript[streamRound++] ?? ["Fertig."]) yield chunk;
    },
  };
  return { llm, chatCalls, streamCalls };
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

async function send(app: ReturnType<typeof createApp>, cookie: string, text = "Plan mir ein Wochenmenü und mach die Einkaufsliste"): Promise<SseEvent[]> {
  const res = await app.request("/api/bots/reyhan/messages", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ text }),
  });
  expect(res.status).toBe(200);
  return readSse(res);
}

function dsml(name: string, params: [string, string, boolean][], fullwidth = false): string {
  const bar = fullwidth ? "｜" : "|";
  const pad = fullwidth ? " " : "";
  const open = (tag: string) => `<${bar}DSML${bar}${pad}${tag}>`;
  const close = (tag: string) => `</${bar}DSML${bar}${pad}${tag}>`;
  const body = params
    .map(([param, value, isString]) => `<${bar}DSML${bar}${pad}parameter name="${param}" string="${isString}">${value}</${bar}DSML${bar}${pad}parameter>`)
    .join("\n");
  return `${open("calls")}\n<${bar}DSML${bar}invoke name="${name}">\n${body}\n${close("invoke")}\n${close("calls")}`;
}

const DAYS = JSON.stringify([
  { date: "2026-11-25", dish: "Kürbissuppe" },
  { date: "2026-11-26", dish: "Linsen mit Reis" },
]);
const ITEMS = JSON.stringify([
  { name: "Hokkaido-Kürbis", qty: "1 großer", category: "Gemüse & Obst" },
  { name: "Linsen", qty: "500 g", category: "Vorrat" },
]);

function menuDsml(fullwidth = false): string {
  return dsml(
    "save_week_menu",
    [
      ["title", "25.11. - 01.12.", true],
      ["subtitle", "2 Abendessen", true],
      ["days", DAYS, false],
    ],
    fullwidth,
  );
}

function shoppingDsml(fullwidth = false): string {
  return dsml(
    "save_shopping_list",
    [
      ["title", "Einkauf 25.11. - 01.12.", true],
      ["items", ITEMS, false],
    ],
    fullwidth,
  );
}

function count(db: Db, table: "menus" | "shopping_lists" | "shopping_items"): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function deltaText(events: SseEvent[]): string {
  return events.filter((e) => e.event === "delta").map((e) => (e.data as { text: string }).text).join("");
}

function expectNoMarkup(events: SseEvent[]): void {
  const serialized = JSON.stringify(events.map((e) => e.data));
  expect(serialized).not.toContain("DSML");
  expect(serialized).not.toContain("｜DSML｜");
  expect(serialized).not.toContain("<tool_call>");
  expect(serialized).not.toContain("<function_calls>");
}

describe("leaked tool-call markup", () => {
  it("parses DSML leaked in non-streaming rounds, in both bar variants, and saves menu plus list", async () => {
    const db = openDb(":memory:");
    const fake = fakeLlm([{ content: menuDsml() }, { content: shoppingDsml(true) }, { content: null }], [["Menü und Einkaufsliste stehen."]]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login(db, app);

    const events = await send(app, cookie);
    const done = events.at(-1)!.data as ChatMessage;

    expect(fake.chatCalls).toHaveLength(3);
    expect(fake.streamCalls).toHaveLength(1);
    expect(count(db, "menus")).toBe(1);
    expect(count(db, "shopping_lists")).toBe(1);
    expect(count(db, "shopping_items")).toBe(2);
    expect(events.filter((e) => e.event === "card").map((e) => (e.data as Card).type)).toEqual(["menu", "shopping"]);
    expect(done.text).toBe("Menü und Einkaufsliste stehen.");
    expectNoMarkup(events);
  });

  it("stops a streamed answer at a split DSML marker, executes the call, then continues the loop", async () => {
    const db = openDb(":memory:");
    const payload = shoppingDsml();
    const fake = fakeLlm(
      [{ content: null }, { content: null }],
      [
        ["Ich bereite alles vor. ", payload.slice(0, 5), payload.slice(5, 40), payload.slice(40), " Prosa danach."],
        ["Die Einkaufsliste steht."],
      ],
    );
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login(db, app);

    const events = await send(app, cookie);
    const done = events.at(-1)!.data as ChatMessage;

    expect(fake.streamCalls).toHaveLength(2);
    expect(count(db, "shopping_lists")).toBe(1);
    expect(count(db, "shopping_items")).toBe(2);
    expect(deltaText(events)).toBe("Ich bereite alles vor.  Prosa danach.Die Einkaufsliste steht.");
    expect(done.text).toBe("Ich bereite alles vor.  Prosa danach.Die Einkaufsliste steht.");
    expect(deltaText(events)).toContain("Prosa danach");
    expectNoMarkup(events);
  });

  it("parses tool_call JSON and function_calls invoke forms as real tool calls", async () => {
    const db = openDb(":memory:");
    const toolCall = `<tool_call>${JSON.stringify({
      name: "save_week_menu",
      arguments: { title: "25.11. - 01.12.", subtitle: "2 Abendessen", days: JSON.parse(DAYS) },
    })}</tool_call>`;
    const functionCalls = `<function_calls><invoke name="save_shopping_list"><parameter name="title" string="true">Einkauf</parameter><parameter name="items" string="false">${ITEMS}</parameter></invoke></function_calls>`;
    const fake = fakeLlm([{ content: toolCall }, { content: functionCalls }, { content: null }], [["Fertig."]]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login(db, app);

    const events = await send(app, cookie);

    expect(count(db, "menus")).toBe(1);
    expect(count(db, "shopping_lists")).toBe(1);
    expect(count(db, "shopping_items")).toBe(2);
    expect((events.at(-1)!.data as ChatMessage).text).toBe("Fertig.");
    expectNoMarkup(events);
  });

  it("never shows malformed tool markup and closes with a short German line instead of a blank bubble", async () => {
    const db = openDb(":memory:");
    const malformed = '<|DSML|calls><|DSML|invoke name="save_shopping_list">';
    const fake = fakeLlm([{ content: null }], [[malformed]]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login(db, app);

    const events = await send(app, cookie);
    const done = events.at(-1)!.data as ChatMessage;

    expect(done.text).toBe("Das konnte ich gerade nicht vollständig verarbeiten.");
    expect(deltaText(events)).toBe("Das konnte ich gerade nicht vollständig verarbeiten.");
    expect(count(db, "shopping_lists")).toBe(0);
    expectNoMarkup(events);
  });


  it("keeps visible deltas equal to the saved answer at every split position of every supported marker", async () => {
    const toolCallPayload = `<tool_call>${JSON.stringify({
      name: "save_shopping_list",
      arguments: { title: "Einkauf", items: JSON.parse(ITEMS) },
    })}</tool_call>`;
    const functionCallsPayload = `<function_calls><invoke name="save_shopping_list"><parameter name="title" string="true">Einkauf</parameter><parameter name="items" string="false">${ITEMS}</parameter></invoke></function_calls>`;
    const payloads = [shoppingDsml(), shoppingDsml(true), toolCallPayload, functionCallsPayload];

    for (const payload of payloads) {
      for (let cut = 0; cut <= payload.length; cut++) {
        const db = openDb(":memory:");
        const fake = fakeLlm(
          [{ content: null }, { content: null }],
          [
            ["A", payload.slice(0, cut), payload.slice(cut), "B"],
            ["C"],
          ],
        );
        const app = createApp(db, { llm: fake.llm });
        const cookie = await login(db, app);

        const events = await send(app, cookie);
        const done = events.at(-1)!.data as ChatMessage;

        expect(count(db, "shopping_lists")).toBe(1);
        expect(deltaText(events)).toBe(done.text);
        expect(done.text).toBe("ABC");
        expectNoMarkup(events);
      }
    }
  });

  it("drops orphan closing tags at every split boundary without dropping the prose after them", async () => {
    for (const closing of ["</function_calls>", "</|DSML|calls>"]) {
      for (let cut = 1; cut < closing.length; cut++) {
        const db = openDb(":memory:");
        const fake = fakeLlm([{ content: null }], [["Antwort", closing.slice(0, cut), closing.slice(cut), " weiter"]]);
        const app = createApp(db, { llm: fake.llm });
        const cookie = await login(db, app);

        const events = await send(app, cookie);
        const done = events.at(-1)!.data as ChatMessage;

        expect(deltaText(events)).toBe("Antwort weiter");
        expect(done.text).toBe("Antwort weiter");
        expectNoMarkup(events);
      }
    }
  });

  it("treats a malformed numeric entity as a local tool error and still runs a valid call after it", async () => {
    const db = openDb(":memory:");
    const malformedMenu = dsml(
      "save_week_menu",
      [
        ["title", "Kaputte Daten", true],
        ["days", "&#1114112;", false],
      ],
    );
    const fake = fakeLlm([{ content: `${malformedMenu}\n${shoppingDsml()}` }, { content: null }], [["Die Liste steht."]]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login(db, app);

    const events = await send(app, cookie);

    expect(events.at(-1)!.event).toBe("done");
    expect(count(db, "menus")).toBe(0);
    expect(count(db, "shopping_lists")).toBe(1);
    expectNoMarkup(events);
  });

  it("recognizes an in-block closing tag split just before its final bracket", async () => {
    const db = openDb(":memory:");
    const payload = shoppingDsml();
    const closing = "</|DSML|calls>";
    const closeStart = payload.lastIndexOf(closing);
    expect(closeStart).toBeGreaterThan(0);
    const cut = closeStart + closing.length - 1;
    const fake = fakeLlm(
      [{ content: null }, { content: null }],
      [
        [payload.slice(0, cut), payload.slice(cut), " Danach sichtbar."],
        ["Die Einkaufsliste steht."],
      ],
    );
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login(db, app);

    const events = await send(app, cookie);

    expect(count(db, "shopping_lists")).toBe(1);
    expect(deltaText(events)).toContain("Danach sichtbar.");
    expect(deltaText(events)).toContain("Die Einkaufsliste steht.");
    expectNoMarkup(events);
  });

});
