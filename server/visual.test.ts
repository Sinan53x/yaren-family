import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { createInvite, openDb, type Db } from "./db";
import type { Llm, LlmMessage, LlmOpts, LlmTool, LlmToolCall } from "./llm";
import { BOT_TOOLS, TOOL_STEP_KIND } from "./bots/tools";
import {
  SHOW_VISUAL_TOOL,
  VISUAL_GUIDE_MAX_CHARS,
  VISUAL_GUIDE_TOOL,
  VISUAL_GUIDANCE,
  buildVisualGuide,
  clampVisualHeight,
  unwrapDocument,
  validateVisualHtml,
} from "./bots/visual";
import type { ToolContext } from "./features/types";
import type { Card, ChatMessage, RunStep, VisualCard } from "../shared/types";

// ---- fakes ----------------------------------------------------------------------------

interface ChatCall {
  model: string;
  messages: LlmMessage[];
  timeoutMs: number | undefined;
}
type ScriptedReply = { content?: string | null; tool_calls?: LlmToolCall[] } | Error;

function fakeLlm(script: ScriptedReply[] = [], streamChunks: string[] = ["Hier ist", " das Diagramm."]) {
  const chatCalls: ChatCall[] = [];
  const streamCalls: { model: string; messages: LlmMessage[] }[] = [];
  let round = 0;
  const llm: Llm = {
    models: { fast: "fast-model", chat: "chat-model" },
    async json() {
      return "{}";
    },
    async chat(model, messages, opts?: LlmOpts & { tools?: LlmTool[] }) {
      chatCalls.push({ model, messages: structuredClone(messages), timeoutMs: opts?.timeoutMs });
      const reply = script[round++] ?? { content: "" };
      if (reply instanceof Error) throw reply;
      return { role: "assistant", content: reply.content ?? null, ...(reply.tool_calls ? { tool_calls: reply.tool_calls } : {}) };
    },
    async *stream(model, messages) {
      streamCalls.push({ model, messages: structuredClone(messages) });
      for (const c of streamChunks) yield c;
    },
  };
  return { llm, chatCalls, streamCalls };
}

let callSeq = 0;
function call(name: string, args: Record<string, unknown>): LlmToolCall {
  return { id: `call_${name}_${++callSeq}`, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

const SVG = `<svg width="100%" viewBox="0 0 680 200" role="img"><defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M2 1L8 5L2 9" fill="none" stroke="context-stroke"/></marker></defs><g class="node c-teal" role="button" tabindex="0" onclick="sendPrompt('Was passiert in der Lunge?')"><rect class="box" x="40" y="40" width="180" height="56"/><text class="th" x="130" y="68" text-anchor="middle">Lunge</text></g></svg>`;

const WIDGET = `<style>.out{font:14px var(--font-mono)}</style>
<div class="panel stack"><input type="range" id="r" min="0" max="10" value="5"><div class="out" id="o">5</div><button class="btn" id="reset">Zurücksetzen</button></div>
<script>const r=document.getElementById('r');const o=document.getElementById('o');r.addEventListener('input',()=>{o.textContent=r.value});document.getElementById('reset').onclick=()=>{r.value=5;o.textContent='5'};</script>`;

// ---- visual_guide -----------------------------------------------------------------------

describe("visual_guide", () => {
  const ctx = {} as ToolContext;

  it("always includes the base rules and only the requested module", () => {
    const { guide, modules } = buildVisualGuide(["diagram"]);
    expect(modules).toEqual(["diagram"]);
    expect(guide).toContain("# Visual rules (always)");
    expect(guide).toContain("sendPrompt");
    expect(guide).toContain("--primary-tint");
    expect(guide).toContain("c-teal");
    expect(guide).toContain('marker id="arrow"');
    expect(guide).not.toContain("# Interactive widget");
    expect(guide).not.toContain("chart.umd.min.js");
  });

  it("assembles several modules in canonical order without duplicates", () => {
    const { guide, modules } = buildVisualGuide(["chart", "diagram", "chart", "interactive", "diagram"]);
    expect(modules).toEqual(["diagram", "interactive", "chart"]);
    expect(guide.split("# Visual rules (always)").length).toBe(2);
    expect(guide.split("# Diagram (SVG)").length).toBe(2);
    expect(guide.indexOf("# Diagram")).toBeLessThan(guide.indexOf("# Interactive"));
    expect(guide.indexOf("# Interactive")).toBeLessThan(guide.indexOf("# Chart"));
    expect(guide).toContain("https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.umd.min.js");
  });

  it("stays well under the tool-result limit with every module", async () => {
    const out = await VISUAL_GUIDE_TOOL.run({ modules: ["diagram", "interactive", "chart", "comparison"] }, ctx);
    const result = out.result as { guide: string; modules: string[] };
    expect(result.modules).toEqual(["diagram", "interactive", "chart", "comparison"]);
    expect(result.guide).toContain(".grid-3");
    expect(result.guide.length).toBeLessThan(VISUAL_GUIDE_MAX_CHARS);
    expect(JSON.stringify(out.result).length).toBeLessThan(12_000);
    expect(out.summary).toBe("diagram, interactive, chart, comparison");
  });

  it("rejects unknown or empty modules", async () => {
    expect(((await VISUAL_GUIDE_TOOL.run({ modules: ["poster"] }, ctx)).result as { error: string }).error).toMatch(/modules/);
    expect(((await VISUAL_GUIDE_TOOL.run({ modules: [] }, ctx)).result as { error: string }).error).toMatch(/modules/);
    expect(((await VISUAL_GUIDE_TOOL.run({}, ctx)).result as { error: string }).error).toMatch(/modules/);
  });

  it("is registered on every chat bot with its step kinds", () => {
    for (const bot of ["papatya", "reyhan", "lale", "suembuel"] as const) {
      const names = (BOT_TOOLS[bot] ?? []).map((t) => t.def.function.name);
      expect(names).toContain("visual_guide");
      expect(names).toContain("show_visual");
      expect(new Set(names).size).toBe(names.length);
    }
    expect(TOOL_STEP_KIND.visual_guide).toBe("lesen");
    expect(TOOL_STEP_KIND.show_visual).toBe("karte");
  });
});

// ---- show_visual validation -----------------------------------------------------------------

describe("show_visual validation", () => {
  const rejected = (html: string) => {
    const v = validateVisualHtml(html);
    return v.ok ? null : v.error;
  };

  it("accepts an inline SVG and an interactive HTML+JS widget unchanged", () => {
    expect(validateVisualHtml(`  ${SVG}\n`)).toEqual({ ok: true, html: SVG });
    expect(validateVisualHtml(WIDGET)).toEqual({ ok: true, html: WIDGET });
  });

  it("unwraps an accidental full HTML document into a fragment", () => {
    const doc = `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>x</title><style>.a{color:var(--ink)}</style><link rel="stylesheet" href="https://fonts.example/a.css"><script src="https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.umd.min.js"></script></head><body class="x"><div class="a">Hallo</div><script>console.log(1)</script></body></html>`;
    const v = validateVisualHtml(doc);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.html).not.toMatch(/<!doctype|<html|<head|<body|<\/body|<\/html|<meta|<title/i);
    expect(v.html).toContain("<style>.a{color:var(--ink)}</style>");
    expect(v.html).toContain('<link rel="stylesheet"');
    expect(v.html).toContain('<script src="https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.umd.min.js"></script>');
    expect(v.html).toContain('<div class="a">Hallo</div><script>console.log(1)</script>');
    expect(v.html.indexOf("<style>")).toBeLessThan(v.html.indexOf('<div class="a">'));
  });

  it("unwraps a document without a head", () => {
    expect(unwrapDocument("<html><body><p>Hi</p></body></html>")).toBe("<p>Hi</p>");
    expect(unwrapDocument("<p>kein Dokument</p>")).toBe("<p>kein Dokument</p>");
  });

  it("rejects plain text and empty markup", () => {
    expect(rejected("Ein Diagramm über die Lunge")).toMatch(/kein HTML- oder SVG-Element/);
    expect(rejected("   ")).toMatch(/leer/);
    expect(rejected("3 < 4 und 5 > 2")).toMatch(/kein HTML/);
  });

  it("rejects viewport-height units in <style> blocks and style attributes", () => {
    expect(rejected("<style>.a{height:100vh}</style><div class=a></div>")).toMatch(/Viewport-Einheiten/);
    expect(rejected("<style>.a { min-height: 50dvh; }</style><div></div>")).toMatch(/Viewport/);
    expect(rejected("<style>.a{max-height:calc(100svh - 20px)}</style><div></div>")).toMatch(/Viewport/);
    expect(rejected("<style>.a{margin-top:-5lvh}</style><div></div>")).toMatch(/Viewport/);
    expect(rejected("<style>.a{width:.5vmax}</style><div></div>")).toMatch(/Viewport/);
    expect(rejected("<style>.a{height:10vb}</style><div></div>")).toMatch(/Viewport/);
    expect(rejected(`<div style="height: 80vh">x</div>`)).toMatch(/Viewport/);
    expect(rejected(`<div style='padding:1rem;min-height:40svh'>x</div>`)).toMatch(/Viewport/);
  });

  it("has no false positives on prose, identifiers, viewBox, comments or inert playground code", () => {
    expect(rejected(SVG)).toBeNull();
    expect(rejected(`<p>Die Lunge hat 300 Mio. Bläschen, ca. 100vh-Regel in Prosa</p>`)).toBeNull();
    expect(rejected(`<style>/* never 100vh */ .vh-box{height:260px} #r2vh{color:red}</style><div class="vh-box" id="r2vh"></div>`)).toBeNull();
    expect(rejected(`<div style="width:100vw;height:260px">x</div>`)).toBeNull();
    expect(rejected(`<script>const h = "100vh";</script><div></div>`)).toBeNull();
    expect(rejected(`<div class="panel"><textarea><body><div style="height:100vh">Beispiel</div></body></textarea></div>`)).toBeNull();
    expect(rejected(`<pre class="code-box">&lt;body&gt;height: 100vh;&lt;/body&gt;</pre>`)).toBeNull();
  });

  it("rejects position:fixed and meta refresh", () => {
    expect(rejected("<style>.bar{position:fixed;bottom:0}</style><div class=bar></div>")).toMatch(/position: fixed/);
    expect(rejected(`<div style="position: fixed; top: 0">x</div>`)).toMatch(/position: fixed/);
    expect(rejected(`<meta http-equiv="refresh" content="0;url=https://evil.example"><div>x</div>`)).toMatch(/refresh/);
  });

  it("rejects height:100% on html/body but not on ordinary elements", () => {
    expect(rejected("<style>html { height: 100% }</style><div></div>")).toMatch(/height: 100%/);
    expect(rejected("<style>html, body { margin:0; height:100%; }</style><div></div>")).toMatch(/height: 100%/);
    expect(rejected("<style>body{min-height:100%}</style><div></div>")).toMatch(/height: 100%/);
    expect(rejected("<style>.wrap{height:100%} body{margin:0}</style><div class=wrap></div>")).toBeNull();
  });

  it("clamps the height hint, accepts decimals/numeric strings, and ignores non-finite values", () => {
    expect(clampVisualHeight(40)).toBe(120);
    expect(clampVisualHeight(5000)).toBe(1600);
    expect(clampVisualHeight(320.4)).toBe(320);
    expect(clampVisualHeight("300")).toBe(300);
    expect(clampVisualHeight(Number.NaN)).toBeUndefined();
    expect(clampVisualHeight(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(clampVisualHeight("abc")).toBeUndefined();
  });

  it("emits a VisualCard and returns the guidance", async () => {
    const cards: Card[] = [];
    const ctx = { emitCard: (c: Card) => cards.push(c) } as unknown as ToolContext;
    const out = await SHOW_VISUAL_TOOL.run({ title: "  Atmung  ", html: SVG, height: 20, caption: "Weg der Luft" }, ctx);
    expect(cards).toHaveLength(1);
    const card = cards[0] as VisualCard;
    expect(card).toEqual({ type: "visual", id: card.id, title: "Atmung", html: SVG, height: 120, caption: "Weg der Luft" });
    expect(out.result).toEqual({ ok: true, id: card.id, title: "Atmung", guidance: VISUAL_GUIDANCE });
    expect(out.summary).toBe("Weg der Luft");

    const bare = await SHOW_VISUAL_TOOL.run({ title: "Ohne", html: WIDGET }, ctx);
    expect(cards[1]).not.toHaveProperty("height");
    expect(cards[1]).not.toHaveProperty("caption");
    expect(bare.summary).toBe("Ohne");
  });

  it("rejects bad titles and invalid markup without emitting a card", async () => {
    const cards: Card[] = [];
    const ctx = { emitCard: (c: Card) => cards.push(c) } as unknown as ToolContext;
    expect(((await SHOW_VISUAL_TOOL.run({ title: " ", html: SVG }, ctx)).result as { error: string }).error).toMatch(/title/);
    expect(((await SHOW_VISUAL_TOOL.run({ title: "x".repeat(121), html: SVG }, ctx)).result as { error: string }).error).toMatch(/title/);
    expect(((await SHOW_VISUAL_TOOL.run({ title: "Hoch", html: `<div style="height:100vh"></div>` }, ctx)).result as { error: string }).error).toMatch(
      /Viewport/,
    );
    expect(cards).toEqual([]);
  });
});

// ---- end-to-end chat -----------------------------------------------------------------------

let db: Db;
const savedTools = { ...BOT_TOOLS };

beforeEach(() => {
  db = openDb(":memory:");
});
afterEach(() => {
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
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ text }),
  });
  expect(res.status).toBe(200);
  return readSse(res);
}

/** Final state of every step (later `step` events with the same index replace earlier ones). */
function finalSteps(events: SseEvent[]): RunStep[] {
  const steps: RunStep[] = [];
  for (const e of events) {
    if (e.event !== "step") continue;
    const { index, step } = e.data as { index: number; step: RunStep };
    steps[index] = step;
  }
  return steps;
}

describe("visual chat flow", () => {
  it("visual_guide → show_visual → short reply: streams, persists and reloads the VisualCard", async () => {
    const fake = fakeLlm([
      { content: null, tool_calls: [call("visual_guide", { modules: ["diagram"] })] },
      { content: null, tool_calls: [call("show_visual", { title: "Atmung", html: SVG, caption: "Weg der Luft", height: 240 })] },
      { content: "" },
    ]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "Erklär mir die Atmung");

    const cards = events.filter((e) => e.event === "card").map((e) => e.data as VisualCard);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ type: "visual", title: "Atmung", html: SVG, caption: "Weg der Luft", height: 240 });

    // Raw markup never leaks into step details, in any intermediate or final state.
    for (const e of events.filter((ev) => ev.event === "step")) {
      const { step } = e.data as { step: RunStep };
      expect(step.detail).not.toContain("<svg");
      expect(step.detail).not.toContain("sendPrompt");
    }
    const steps = finalSteps(events);
    expect(steps.map((s) => `${s.kind}:${s.label}:${s.detail}:${s.status}`)).toEqual([
      "lesen:Gestaltungsregeln:diagram:done",
      "karte:Visualisierung:Gestaltet:done",
      "karte:Visualisierung:Weg der Luft:done",
    ]);
    expect(steps.every((s) => s.status !== "running")).toBe(true);

    const done = events.at(-1)!;
    expect(done.event).toBe("done");
    const msg = done.data as ChatMessage;
    expect(msg.text).toBe("Hier ist das Diagramm.");
    expect(msg.cards).toEqual(cards);

    const row = db.prepare("SELECT cards FROM messages WHERE id = ?").get(msg.id) as { cards: string };
    expect(JSON.parse(row.cards)).toEqual(cards);
    const thread = (await (await app.request("/api/bots/lale/messages", { headers: { cookie } })).json()) as ChatMessage[];
    expect(thread.at(-1)!.cards).toEqual(cards);
  });

  it("keeps two visuals from one turn, in order", async () => {
    const fake = fakeLlm([
      { content: null, tool_calls: [call("visual_guide", { modules: ["diagram", "chart"] })] },
      {
        content: null,
        tool_calls: [
          call("show_visual", { title: "Ablauf", html: SVG }),
          call("show_visual", { title: "Werte", html: `<svg viewBox="0 0 680 120"><rect width="10" height="10"/></svg>` }),
        ],
      },
      { content: "" },
    ]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "Zeig mir zwei Bilder");
    const streamed = events.filter((e) => e.event === "card").map((e) => (e.data as VisualCard).title);
    expect(streamed).toEqual(["Ablauf", "Werte"]);
    const msg = events.at(-1)!.data as ChatMessage;
    expect(msg.cards.map((c) => (c as VisualCard).title)).toEqual(["Ablauf", "Werte"]);
    expect(new Set(msg.cards.map((c) => (c as VisualCard).id)).size).toBe(2);
  });

  it("tells the next turn which visual was shown", async () => {
    const first = fakeLlm([
      { content: null, tool_calls: [call("visual_guide", { modules: ["diagram"] })] },
      { content: null, tool_calls: [call("show_visual", { title: "Atmung", html: SVG })] },
      { content: "" },
    ]);
    const app1 = createApp(db, { llm: first.llm });
    const cookie = await login("mama", app1);
    await send(app1, cookie, "lale", "Erklär mir die Atmung");

    const second = fakeLlm([{ content: "" }], ["Über die Bläschen."]);
    const app2 = createApp(db, { llm: second.llm });
    await send(app2, cookie, "lale", "Was passiert in der Lunge?");
    const history = second.chatCalls[0]!.messages;
    const assistant = history.find((m) => m.role === "assistant")!;
    expect(assistant.content).toBe("Hier ist das Diagramm.\n[Visualisierung gezeigt: „Atmung“]");
    const users = history.filter((m) => m.role === "user").map((m) => m.content);
    expect(users).toEqual(["Erklär mir die Atmung", "Was passiert in der Lunge?"]);
  });

  it("keeps later rounds on the answer model with a longer timeout once visual_guide succeeds (multi-visual turns)", async () => {
    const fake = fakeLlm([
      { content: null, tool_calls: [call("visual_guide", { modules: ["diagram", "interactive"] })] },
      { content: null, tool_calls: [call("show_visual", { title: "Diagramm", html: SVG })] },
      { content: null, tool_calls: [call("show_visual", { title: "Regler", html: WIDGET })] },
      { content: "" },
    ]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "Zeig mir Diagramm und Regler");
    expect(fake.chatCalls.map((c) => `${c.model}@${c.timeoutMs}`)).toEqual([
      "fast-model@40000",
      "chat-model@60000",
      "chat-model@60000",
      "chat-model@60000",
    ]);
    expect(fake.streamCalls.map((c) => c.model)).toEqual(["chat-model"]);
    expect(events.filter((e) => e.event === "card")).toHaveLength(2);
  });

  it("without visual_guide, every round stays on the fast model", async () => {
    const fake = fakeLlm([{ content: null, tool_calls: [call("show_visual", { title: "Direkt", html: SVG })] }, { content: "" }]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "Zeig");
    expect(fake.chatCalls.map((c) => `${c.model}@${c.timeoutMs}`)).toEqual(["fast-model@40000", "fast-model@40000"]);
    expect(finalSteps(events).map((s) => s.detail)).not.toContain("Wird gestaltet …");
  });

  it("degrades gracefully when a visual round times out, preserving earlier visuals and streaming the reply", async () => {
    const timeout = Object.assign(new Error("timeout"), { name: "TimeoutError" });
    const fake = fakeLlm([
      { content: null, tool_calls: [call("visual_guide", { modules: ["diagram"] })] },
      { content: null, tool_calls: [call("show_visual", { title: "Erstes", html: SVG })] },
      timeout,
    ]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "Erklär");
    const done = events.at(-1)!;
    expect(done.event).toBe("done");
    const msg = done.data as ChatMessage;
    expect(msg.cards).toHaveLength(1);
    expect((msg.cards[0] as VisualCard).title).toBe("Erstes");
    // Reloading confirms the already-emitted visual survived in SQLite.
    const thread = (await (await app.request("/api/bots/lale/messages", { headers: { cookie } })).json()) as ChatMessage[];
    expect(thread.at(-1)!.cards).toHaveLength(1);
  });

  it("closes the design step with an error when the first visual round times out", async () => {
    const timeout = Object.assign(new Error("timeout"), { name: "TimeoutError" });
    const fake = fakeLlm([{ content: null, tool_calls: [call("visual_guide", { modules: ["diagram"] })] }, timeout]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "Erklär");
    expect(events.at(-1)!.event).toBe("done");
    const design = finalSteps(events).find((s) => s.label === "Visualisierung")!;
    expect(design.status).toBe("error");
    expect(fake.chatCalls).toHaveLength(2);
  });

  it("falls back to the fast model when the picked answer model is unavailable", async () => {
    const fake = fakeLlm([
      { content: null, tool_calls: [call("visual_guide", { modules: ["diagram"] })] },
      new Error("LLM-Fehler 404: model not found"),
      { content: null, tool_calls: [call("show_visual", { title: "Atmung", html: SVG })] },
      { content: "" },
    ]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "Erklär");
    expect(fake.chatCalls.map((c) => c.model)).toEqual(["fast-model", "chat-model", "fast-model", "chat-model"]);
    expect(events.filter((e) => e.event === "card")).toHaveLength(1);
    expect(finalSteps(events).find((s) => s.label === "Visualisierung")!.status).toBe("done");
  });

  it("a rejected visual lets the model retry, still on the answer model", async () => {
    const fake = fakeLlm([
      { content: null, tool_calls: [call("visual_guide", { modules: ["diagram"] })] },
      { content: null, tool_calls: [call("show_visual", { title: "Hoch", html: `<div style="height:100vh">x</div>` })] },
      { content: null, tool_calls: [call("show_visual", { title: "Hoch", html: `<div style="height:260px">x</div>` })] },
      { content: "" },
    ]);
    const app = createApp(db, { llm: fake.llm });
    const cookie = await login("mama", app);
    const events = await send(app, cookie, "lale", "Zeig");
    expect(fake.chatCalls.map((c) => c.model)).toEqual(["fast-model", "chat-model", "chat-model", "chat-model"]);
    const toolMsg = fake.chatCalls[2]!.messages.at(-1)!;
    expect(toolMsg.role).toBe("tool");
    expect(toolMsg.content).toMatch(/Viewport/);
    expect(events.filter((e) => e.event === "card")).toHaveLength(1);
    expect(finalSteps(events).every((s) => s.status !== "running")).toBe(true);
  });
});
