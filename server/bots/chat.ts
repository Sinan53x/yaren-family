import type { BotId, BotInfo, Card, ChatMessage, ChatRole, Person, RunStep } from "../../shared/types";
import { randomId, type Db } from "../db";
import { getPrefs } from "../features/prefs";
import type { BotTool, ToolContext } from "../features/types";
import type { Llm, LlmMessage, LlmTool, LlmToolCall } from "../llm";
import { reyhanLivingContext, reyhanMeals, systemPrompt } from "./prompts";
import { parseDueAt, rowToReminder } from "./papatya";
import { counterpartOf, fmtWhen, getList, getMenu } from "../features/household-tools";
import { BOT_TOOLS, TOOL_STEP_KIND } from "./tools";

export interface ChatDeps {
  db: Db;
  llm: Llm | null;
  now: () => Date;
}

export type SseSend = (event: string, data: unknown) => void;

export const CHAT_UNREACHABLE = "Die KI ist gerade nicht erreichbar.";

const HISTORY_LIMIT = 30;
const TOOL_ROUNDS = 8;
const TOOL_ROUND_TIMEOUT_MS = 40_000;
/** A round that writes a whole visual (SVG/HTML) runs on the answer model and needs longer. */
const VISUAL_ROUND_TIMEOUT_MS = 60_000;
const VISUAL_TOOL_NAMES = new Set(["visual_guide", "show_visual"]);
const TOOL_RESULT_MAX_CHARS = 12_000;
const GEDANKE_MAX = 140;
const FALLBACK_CLOSING = "Erledigt.";
const FALLBACK_INCOMPLETE = "Das konnte ich gerade nicht vollständig verarbeiten.";

export interface MessageRow {
  id: string;
  botId: string;
  personId: string;
  role: string;
  text: string;
  createdAt: string;
  cards: string;
  steps: string;
  model: string | null;
  pinned: number;
}

function parseArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

export function rowToMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    botId: row.botId as BotId,
    personId: row.personId,
    role: row.role as ChatRole,
    text: row.text,
    createdAt: row.createdAt,
    cards: parseArray<Card>(row.cards),
    steps: parseArray<RunStep>(row.steps),
    model: row.model,
    pinned: row.pinned === 1,
  };
}

export interface MessageExtras {
  cards?: Card[];
  steps?: RunStep[];
  model?: string | null;
}

export function addMessage(
  db: Db,
  botId: BotId,
  personId: string,
  role: ChatRole,
  text: string,
  now: Date,
  extras: MessageExtras = {},
): ChatMessage {
  const msg: ChatMessage = {
    id: randomId(),
    botId,
    personId,
    role,
    text,
    createdAt: now.toISOString(),
    cards: extras.cards ?? [],
    steps: extras.steps ?? [],
    model: extras.model ?? null,
    pinned: false,
  };
  db.prepare(
    "INSERT INTO messages (id, botId, personId, role, text, createdAt, cards, steps, model, pinned) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)"
  ).run(msg.id, botId, personId, role, text, msg.createdAt, JSON.stringify(msg.cards), JSON.stringify(msg.steps), msg.model);
  return msg;
}

/** Last `limit` messages of one person's thread with one bot, ascending. */
export function recentMessages(db: Db, botId: BotId, personId: string, limit: number): ChatMessage[] {
  const rows = db
    .prepare(
      "SELECT * FROM messages WHERE botId = ? AND personId = ? ORDER BY rowid DESC LIMIT ?"
    )
    .all(botId, personId, limit) as MessageRow[];
  return rows.reverse().map(rowToMessage);
}

/** Up to `limit` messages strictly older than `before`, ascending. Null means the cursor is not in this thread. */
export function messagesBefore(db: Db, botId: BotId, personId: string, before: string, limit: number): ChatMessage[] | null {
  const cursor = db
    .prepare("SELECT rowid FROM messages WHERE id = ? AND botId = ? AND personId = ?")
    .get(before, botId, personId) as { rowid: number } | undefined;
  if (!cursor) return null;
  const rows = db
    .prepare(
      "SELECT * FROM messages WHERE botId = ? AND personId = ? AND rowid < ? ORDER BY rowid DESC LIMIT ?"
    )
    .all(botId, personId, cursor.rowid, limit) as MessageRow[];
  return rows.reverse().map(rowToMessage);
}

export function clearThread(db: Db, botId: BotId, personId: string): void {
  db.prepare("DELETE FROM messages WHERE botId = ? AND personId = ?").run(botId, personId);
}

/** A compact note per shown visual, so a follow-up turn (e.g. from sendPrompt) knows what the person saw. */
function visualNotes(cards: Card[]): string {
  return cards.map((c) => (c.type === "visual" ? `\n[Visualisierung gezeigt: „${c.title}“]` : "")).join("");
}

function toLlmHistory(msgs: ChatMessage[]): LlmMessage[] {
  return msgs.map((m) => ({ role: m.role, content: m.text + visualNotes(m.cards) }));
}

/** First sentence of the model's reasoning, ≤140 chars. Null when there is nothing to say. */
export function firstSentence(reasoning: string | undefined): string | null {
  const flat = (reasoning ?? "").replace(/\s+/g, " ").trim();
  if (!flat) return null;
  // The models usually reason in English; the inspector is German-first, so show no thought rather than English.
  const english = (flat.match(/\b(the|user|we|need|asks?|should|answer|wants?|let.s|so|two|one|tomorrow|today|reminders?|create|then|also|with|for|is|are)\b/gi) ?? []).length;
  const german = (flat.match(/\b(der|die|das|und|ich|nicht|soll|für|mit|ist)\b/gi) ?? []).length;
  if (english >= 2 && english > german) return null;
  // Don't cut German dates ("Sonntag, 22. November") or ordinals at the period.
  const end = flat.search(/(?<!\d)[.!?](\s|$)/);
  const sentence = end === -1 ? flat : flat.slice(0, end + 1);
  return sentence.length <= GEDANKE_MAX ? sentence : `${sentence.slice(0, GEDANKE_MAX - 1).trimEnd()}…`;
}

function cardTitle(card: Card): string {
  switch (card.type) {
    case "menu":
      return card.menu.title;
    case "shopping":
      return card.list.title;
    case "reminders":
      return card.title;
    case "meal":
      return card.meal.what;
    case "research":
      return card.query;
    case "dish":
      return card.title || card.dishes[0]?.name || "Gericht";
    case "visual":
      return card.title;
  }
}

/** Cards that show one living object (a menu, a list) are updated in place within a turn instead of stacking. */
export function cardKey(card: Card): string | null {
  switch (card.type) {
    case "menu":
      return `menu:${card.menu.id}`;
    case "shopping":
      return `shopping:${card.list.id}`;
    case "reminders":
      return `reminders:${card.title}`;
    case "visual":
      return `visual:${card.id}`;
    default:
      return null;
  }
}

function parseArgs(call: LlmToolCall): Record<string, unknown> | null {
  try {
    const a = JSON.parse(call.function.arguments || "{}") as unknown;
    return typeof a === "object" && a !== null && !Array.isArray(a) ? (a as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function hostOfUrl(v: string): string | null {
  if (!/^https?:\/\//i.test(v)) return null;
  try {
    return new URL(v).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function clip(line: string): string {
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** One short line for the step detail: the first one or two plain arguments. Visual markup never shows up. */
function argsSummary(name: string, args: Record<string, unknown>): string {
  if (name === "show_visual") {
    const caption = typeof args.caption === "string" ? args.caption.trim() : "";
    const title = typeof args.title === "string" ? args.title.trim() : "";
    return clip(caption || title);
  }
  if (name === "visual_guide") {
    return clip(Array.isArray(args.modules) ? args.modules.filter((m): m is string => typeof m === "string").join(", ") : "");
  }
  const parts: string[] = [];
  for (const v of Object.values(args)) {
    if (parts.length === 2) break;
    if (typeof v === "string" && v.trim()) parts.push(hostOfUrl(v.trim()) ?? v.trim());
    else if (typeof v === "number") parts.push(String(v));
  }
  return clip(parts.join(" · "));
}

function isErrorResult(result: unknown): boolean {
  return typeof result === "object" && result !== null && "error" in result;
}

function resultForModel(result: unknown): string {
  const json = JSON.stringify(result ?? null);
  return json.length > TOOL_RESULT_MAX_CHARS ? `${json.slice(0, TOOL_RESULT_MAX_CHARS)}…(gekürzt)` : json;
}

// ---- leaked tool-call markup ---------------------------------------------------------

const BAR = "[|｜]";
const TOOL_MARKUP_RE = new RegExp(`<\\/?${BAR}DSML${BAR}|<\\/?tool_call(?=[\\s>])|<\\/?function_calls(?=[\\s>])`, "i");
const MARKER_BASES = [
  "<|dsml|",
  "<｜dsml｜",
  "</|dsml|",
  "</｜dsml｜",
  "<tool_call",
  "</tool_call",
  "<function_calls",
  "</function_calls",
];

function markupIndex(text: string): number {
  return TOOL_MARKUP_RE.exec(text)?.index ?? -1;
}

/** Everything before the first tool-call marker. Leaked markup must never become user-visible text. */
function stripToolCallMarkup(text: string): string {
  const at = markupIndex(text);
  return at === -1 ? text : text.slice(0, at).trimEnd();
}

interface MarkerTag {
  start: number;
  end: number;
  closing: boolean;
  blockKey: string;
}

function markerTagAt(text: string, start: number): MarkerTag | null {
  const gt = text.indexOf(">", start + 1);
  if (gt === -1) return null;
  const raw = text.slice(start, gt + 1);
  const dsml = raw.match(/^<(\/?)[|｜]DSML[|｜]\s*([A-Za-z]+)?[^>]*>$/i);
  if (dsml) {
    const name = (dsml[2] ?? "").toLowerCase();
    return { start, end: gt + 1, closing: dsml[1] === "/", blockKey: `dsml:${name}` };
  }
  const tagged = raw.match(/^<(\/?)(tool_call|function_calls)(?:\s[^>]*)?>$/i);
  if (tagged) {
    return { start, end: gt + 1, closing: tagged[1] === "/", blockKey: tagged[2]!.toLowerCase() };
  }
  return null;
}

function closingMarkerRe(blockKey: string): RegExp {
  if (blockKey.startsWith("dsml:")) {
    const name = blockKey.slice(5).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`</[|｜]DSML[|｜]\\s*${name}\\s*>`, "i");
  }
  return new RegExp(`</${blockKey}\\s*>`, "i");
}

function couldBeMarkerStart(fragment: string): boolean {
  const lower = fragment.toLowerCase();
  if (!lower.startsWith("<")) return false;
  for (const base of MARKER_BASES) {
    if (base.startsWith(lower)) return true;
    if (!lower.startsWith(base)) continue;
    if (base.includes("dsml")) return true;
    const rest = lower.slice(base.length);
    if (rest === "" || /^\s/.test(rest) || rest === ">") return true;
  }
  return false;
}

function firstPossibleMarker(text: string, from: number): number {
  for (let at = text.indexOf("<", from); at !== -1; at = text.indexOf("<", at + 1)) {
    if (couldBeMarkerStart(text.slice(at))) return at;
  }
  return -1;
}

interface StreamFilterResult {
  text: string;
  malformed: boolean;
}

/** Incremental filter: forwards clean text, suppresses complete tool-call blocks and orphan closing tags,
 *  and resumes after a recognized closing boundary. Truncated blocks suppress the rest of the stream. */
class StreamMarkupFilter {
  private pending = "";
  private inside: string | null = null;
  private malformed = false;

  push(chunk: string): StreamFilterResult {
    this.pending += chunk;
    let out = "";
    let pos = 0;

    for (;;) {
      if (this.inside) {
        const close = closingMarkerRe(this.inside).exec(this.pending.slice(pos));
        if (!close) {
          this.pending = this.pending.slice(pos);
          return { text: out, malformed: this.malformed };
        }
        pos += close.index + close[0].length;
        this.inside = null;
        continue;
      }

      let found: MarkerTag | null = null;
      for (let at = this.pending.indexOf("<", pos); at !== -1; at = this.pending.indexOf("<", at + 1)) {
        const tag = markerTagAt(this.pending, at);
        if (tag) {
          found = tag;
          break;
        }
      }

      if (!found) {
        const hold = firstPossibleMarker(this.pending, pos);
        const safeEnd = hold === -1 ? this.pending.length : hold;
        out += this.pending.slice(pos, safeEnd);
        this.pending = this.pending.slice(safeEnd);
        return { text: out, malformed: this.malformed };
      }

      out += this.pending.slice(pos, found.start);
      pos = found.end;
      if (found.closing) continue;
      this.inside = found.blockKey;
    }
  }

  finish(): StreamFilterResult {
    if (this.inside) {
      this.malformed = true;
      this.pending = "";
      this.inside = null;
      return { text: "", malformed: true };
    }
    const pending = this.pending;
    this.pending = "";
    if (couldBeMarkerStart(pending) && pending.length >= 2) {
      this.malformed = true;
      return { text: "", malformed: true };
    }
    return { text: pending, malformed: this.malformed };
  }
}

function decodeEntities(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-f]+);/gi, (entity, body: string) => {
    const lower = body.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    const code = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    const valid = Number.isInteger(code) && code >= 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return valid ? String.fromCodePoint(code) : entity;
  });
}

function parseAttributes(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const attrRe = /([A-Za-z_:][\w:.-]*)\s*=\s*("[^"]*"|'[^']*')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw))) out[match[1]!.toLowerCase()] = decodeEntities(match[2]!.slice(1, -1));
  return out;
}

function normalizeToolArgs(raw: unknown): unknown {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return raw;
    }
  }
  return raw ?? {};
}

function leakedCall(name: string, args: unknown): LlmToolCall {
  return {
    id: `leaked_${randomId()}`,
    type: "function",
    function: { name, arguments: JSON.stringify(normalizeToolArgs(args) ?? {}) },
  };
}

function dsmlParameterValue(attrs: Record<string, string>, raw: string): unknown {
  const value = decodeEntities(raw).trim();
  const stringAttr = (attrs.string ?? "").toLowerCase();
  if (stringAttr === "false" || (!stringAttr && /^[[{"\-0-9tfn]/.test(value))) {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

function parseDsmlCalls(text: string): LlmToolCall[] {
  const calls: LlmToolCall[] = [];
  const invokeRe = new RegExp(`<${BAR}DSML${BAR}\\s*invoke\\s+([^>]*)>([\\s\\S]*?)<\\/${BAR}DSML${BAR}\\s*invoke\\s*>`, "gi");
  const paramRe = new RegExp(`<${BAR}DSML${BAR}\\s*parameter\\s+([^>]*)>([\\s\\S]*?)<\\/${BAR}DSML${BAR}\\s*parameter\\s*>`, "gi");
  let invoke: RegExpExecArray | null;
  while ((invoke = invokeRe.exec(text))) {
    const attrs = parseAttributes(invoke[1]!);
    const name = attrs.name?.trim();
    if (!name) continue;
    const args: Record<string, unknown> = {};
    let param: RegExpExecArray | null;
    paramRe.lastIndex = 0;
    while ((param = paramRe.exec(invoke[2]!))) {
      const paramAttrs = parseAttributes(param[1]!);
      if (paramAttrs.name) args[paramAttrs.name] = dsmlParameterValue(paramAttrs, param[2]!);
    }
    calls.push(leakedCall(name, args));
  }
  return calls;
}

function callsFromJson(value: unknown): LlmToolCall[] {
  if (Array.isArray(value)) return value.flatMap(callsFromJson);
  if (typeof value !== "object" || value === null) return [];
  const obj = value as Record<string, unknown>;
  if (Array.isArray(obj.tool_calls)) return obj.tool_calls.flatMap(callsFromJson);
  if (typeof obj.name === "string") return [leakedCall(obj.name, normalizeToolArgs(obj.arguments ?? obj.args ?? obj.parameters))];
  const fn = obj.function;
  if (typeof fn === "object" && fn !== null) {
    const f = fn as Record<string, unknown>;
    if (typeof f.name === "string") return [leakedCall(f.name, normalizeToolArgs(f.arguments ?? f.args ?? f.parameters))];
  }
  return [];
}

function parseXmlishCalls(text: string): LlmToolCall[] {
  const calls: LlmToolCall[] = [];
  const invokeRe = /<(?:invoke|function)\s+([^>]*)>([\s\S]*?)<\/(?:invoke|function)\s*>/gi;
  const paramRe = /<(?:parameter|param)\s+([^>]*)>([\s\S]*?)<\/(?:parameter|param)\s*>/gi;
  let invoke: RegExpExecArray | null;
  while ((invoke = invokeRe.exec(text))) {
    const attrs = parseAttributes(invoke[1]!);
    const name = attrs.name?.trim();
    if (!name) continue;
    const args: Record<string, unknown> = {};
    let param: RegExpExecArray | null;
    paramRe.lastIndex = 0;
    while ((param = paramRe.exec(invoke[2]!))) {
      const paramAttrs = parseAttributes(param[1]!);
      if (paramAttrs.name) args[paramAttrs.name] = dsmlParameterValue(paramAttrs, param[2]!);
    }
    calls.push(leakedCall(name, args));
  }
  return calls;
}

function parseTaggedCalls(text: string, tag: "tool_call" | "function_calls"): LlmToolCall[] {
  const calls: LlmToolCall[] = [];
  const blockRe = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}\\s*>`, "gi");
  let block: RegExpExecArray | null;
  while ((block = blockRe.exec(text))) {
    const body = decodeEntities(block[1]!).trim();
    if (body.startsWith("{") || body.startsWith("[")) {
      try {
        calls.push(...callsFromJson(JSON.parse(body) as unknown));
        continue;
      } catch {
        // Fall through to the XML-ish forms; malformed markup is still stripped before display.
      }
    }
    calls.push(...parseXmlishCalls(body));
  }
  return calls;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function canonicalArguments(raw: string): string {
  try {
    return stableStringify(JSON.parse(raw || "{}") as unknown);
  } catch {
    return raw;
  }
}

function completeToolCall(call: LlmToolCall): boolean {
  return (
    typeof call === "object" &&
    call !== null &&
    typeof call.id === "string" &&
    call.type === "function" &&
    typeof call.function === "object" &&
    call.function !== null &&
    typeof call.function.name === "string" &&
    typeof call.function.arguments === "string"
  );
}

function dedupeCalls(calls: LlmToolCall[]): LlmToolCall[] {
  const seen = new Set<string>();
  return calls.filter((call) => {
    if (!completeToolCall(call)) return false;
    const key = `${call.function.name}\n${canonicalArguments(call.function.arguments)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Parses tool calls a model leaked into content instead of using the structured tool-call channel. */
function parseLeakedToolCalls(content: string | null | undefined): LlmToolCall[] {
  if (!content || markupIndex(content) === -1) return [];
  return dedupeCalls([...parseDsmlCalls(content), ...parseTaggedCalls(content, "tool_call"), ...parseTaggedCalls(content, "function_calls")]);
}

function mergeCalls(structured: LlmToolCall[] | undefined, content: string | null | undefined): LlmToolCall[] {
  return dedupeCalls([...(structured ?? []), ...parseLeakedToolCalls(content)]);
}

/** Streams text deltas while suppressing tool-call markup, even when a marker is split across chunks. Returns the raw text. */
async function streamAnswerRaw(
  llm: Llm,
  model: string,
  thread: LlmMessage[],
  opts: { tools?: LlmTool[] },
  emit: (text: string) => void,
): Promise<{ raw: string; malformedMarkup: boolean }> {
  const filter = new StreamMarkupFilter();
  let raw = "";
  for await (const delta of llm.stream(model, thread, opts)) {
    raw += delta;
    const clean = filter.push(delta);
    if (clean.text) emit(clean.text);
  }
  const tail = filter.finish();
  if (tail.text) emit(tail.text);
  return { raw, malformedMarkup: tail.malformed };
}

/** Collects what the bot did and streams every change as a `step` event (same index = update). */
export class Run {
  readonly steps: RunStep[] = [];
  readonly cards: Card[] = [];
  private readonly clock = new Map<number, number>();
  /** cardKey → index of its "karte" step, so a repeat update of the same card refreshes that step. */
  private readonly cardSteps = new Map<string, number>();

  constructor(
    private readonly send: SseSend,
    private readonly now: () => Date,
  ) {}

  open(step: Pick<RunStep, "kind" | "label" | "detail">): number {
    const full: RunStep = { ...step, startedAt: this.now().toISOString(), ms: null, status: "running" };
    const index = this.steps.push(full) - 1;
    this.clock.set(index, performance.now());
    this.send("step", { index, step: full });
    return index;
  }

  close(index: number, patch: { detail?: string; status: "done" | "error" }): void {
    const step = this.steps[index]!;
    step.ms = Math.max(0, Math.round(performance.now() - (this.clock.get(index) ?? performance.now())));
    step.status = patch.status;
    if (patch.detail !== undefined) step.detail = patch.detail;
    this.send("step", { index, step });
  }

  /** A step that is over the moment it appears (a thought, data that was already read, a produced card). */
  instant(step: Pick<RunStep, "kind" | "label" | "detail">, status: "done" | "error" = "done"): void {
    const full: RunStep = { ...step, startedAt: this.now().toISOString(), ms: 0, status };
    const index = this.steps.push(full) - 1;
    this.send("step", { index, step: full });
  }

  emitCard = (card: Card): void => {
    const key = cardKey(card);
    const existing = key === null ? -1 : this.cards.findIndex((c) => cardKey(c) === key);
    this.send("card", card);
    if (existing === -1) {
      this.cards.push(card);
      // show_visual already emits its own "karte" step with caption/title; avoid duplicating it.
      if (card.type !== "visual") {
        this.instant({ kind: "karte", label: "Karte", detail: cardTitle(card) });
        if (key !== null) this.cardSteps.set(key, this.steps.length - 1);
      }
      return;
    }
    this.cards[existing] = card;
    const stepIndex = this.cardSteps.get(key!);
    const step = stepIndex === undefined ? undefined : this.steps[stepIndex];
    if (step && step.detail !== cardTitle(card)) {
      step.detail = cardTitle(card);
      this.send("step", { index: stepIndex, step });
    }
  };
}


const WRITE_DEDUPE_WINDOW_MS = 10 * 60 * 1000;
const CREATE_WRITE_TOOLS = new Set(["save_week_menu", "save_shopping_list", "add_shopping_items", "create_reminder"]);
const MUTATING_TOOLS = new Set([
  ...CREATE_WRITE_TOOLS,
  "complete_reminder",
  "delete_reminder",
  "update_reminder",
  "upsert_meal_slots",
  "update_meal_slot",
  "move_meal_slot",
  "swap_meal_slots",
  "delete_meal_slot",
  "log_actual_meal",
  "save_dish",
  "save_food_pref",
  "delete_food_pref",
  "reconcile_shopping_list",
]);

interface ReusedWrite {
  result: unknown;
  summary: string;
  card?: Card;
}

function withinWriteWindow(createdAt: string, now: Date): boolean {
  const created = Date.parse(createdAt);
  if (Number.isNaN(created)) return false;
  const delta = now.getTime() - created;
  return delta >= -60_000 && delta <= WRITE_DEDUPE_WINDOW_MS;
}

function strArg(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function reuseWeekMenu(db: Db, personId: string, args: Record<string, unknown>, now: Date): ReusedWrite | null {
  const title = strArg(args.title);
  if (!title) return null;
  const rows = db.prepare("SELECT id, title, createdAt FROM menus WHERE createdBy = ? ORDER BY rowid DESC").all(personId) as {
    id: string;
    title: string;
    createdAt: string;
  }[];
  const row = rows.find((r) => r.title.trim().toLowerCase() === title.toLowerCase() && withinWriteWindow(r.createdAt, now));
  if (!row) return null;
  const menu = getMenu(db, row.id);
  if (!menu) return null;
  return {
    result: { id: menu.id, title: menu.title, days: menu.days.length },
    summary: `Wochenmenü „${menu.title}“ mit ${menu.days.length} Tagen gespeichert`,
    card: { type: "menu", menu },
  };
}

function reuseShoppingList(db: Db, person: Person, args: Record<string, unknown>, now: Date): ReusedWrite | null {
  const title = strArg(args.title) || "Einkaufsliste";
  const rows = db.prepare("SELECT id, title, createdAt FROM shopping_lists WHERE createdBy = ? ORDER BY rowid DESC").all(person.id) as {
    id: string;
    title: string;
    createdAt: string;
  }[];
  const row = rows.find((r) => r.title.trim().toLowerCase() === title.toLowerCase() && withinWriteWindow(r.createdAt, now));
  if (!row) return null;
  const list = getList(db, row.id);
  if (!list) return null;
  const counterpart = counterpartOf(db, person.id);
  const card: Card = { type: "shopping", list };
  return {
    result: { id: list.id, title: list.title, items: list.items.length, approvalRequestedFrom: counterpart?.id ?? null },
    summary: `Einkaufsliste „${list.title}“ mit ${list.items.length} Artikeln angelegt`,
    card,
  };
}

function reuseReminder(db: Db, personId: string, args: Record<string, unknown>, now: Date): ReusedWrite | null {
  const text = strArg(args.text);
  const dueAt = parseDueAt(args.dueAt);
  if (!text || !dueAt) return null;
  const kind = args.kind === "event" ? "event" : "reminder";
  const endAt = kind === "event" ? parseDueAt(args.endAt) : null;
  const repeat = kind === "reminder" && (args.repeat === "daily" || args.repeat === "weekly") ? args.repeat : null;
  const category = strArg(args.category) || "Allgemein";
  const rows = db
    .prepare(
      `SELECT * FROM reminders
       WHERE personId = ? AND lower(trim(text)) = lower(?) AND dueAt = ? AND category = ?
         AND COALESCE(repeat, '') = COALESCE(?, '') AND COALESCE(kind, 'reminder') = ? AND COALESCE(endAt, '') = COALESCE(?, '')
       ORDER BY rowid DESC`,
    )
    .all(personId, text, dueAt, category, repeat, kind, endAt) as (Parameters<typeof rowToReminder>[0] & { createdAt: string })[];
  const row = rows.find((r) => withinWriteWindow(r.createdAt, now));
  if (!row) return null;
  const reminder = rowToReminder(row);
  return {
    result: reminder,
    summary: `„${text}“ am ${fmtWhen(dueAt, now)} angelegt`,
  };
}

function reuseRecentWrite(db: Db, person: Person, call: LlmToolCall, args: Record<string, unknown>, now: Date): ReusedWrite | null {
  if (!CREATE_WRITE_TOOLS.has(call.function.name)) return null;
  if (call.function.name === "save_week_menu") return reuseWeekMenu(db, person.id, args, now);
  if (call.function.name === "save_shopping_list") return reuseShoppingList(db, person, args, now);
  if (call.function.name === "create_reminder") return reuseReminder(db, person.id, args, now);
  return null;
}

function schemaTypeMatches(type: unknown, value: unknown): boolean {
  if (typeof type !== "string") return true;
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "integer") return Number.isInteger(value);
  if (type === "boolean") return typeof value === "boolean";
  if (type === "array") return Array.isArray(value);
  if (type === "object") return typeof value === "object" && value !== null && !Array.isArray(value);
  return true;
}

function validateSchemaValue(schema: Record<string, unknown>, value: unknown, path: string): string | null {
  if (!schemaTypeMatches(schema.type, value)) return `${path} hat den falschen Typ.`;
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => stableStringify(option) === stableStringify(value))) {
    return `${path} ist ungültig.`;
  }
  if (schema.type === "object" && typeof value === "object" && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const required = Array.isArray(schema.required) ? schema.required.filter((v): v is string => typeof v === "string") : [];
    for (const key of required) {
      if (!(key in obj)) return `${path ? `${path}.` : ""}${key} fehlt.`;
    }
    const properties = typeof schema.properties === "object" && schema.properties !== null ? (schema.properties as Record<string, unknown>) : {};
    for (const [key, raw] of Object.entries(properties)) {
      if (!(key in obj)) continue;
      const child = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
      const invalid = validateSchemaValue(child, obj[key], path ? `${path}.${key}` : key);
      if (invalid) return invalid;
    }
  }
  if (schema.type === "array" && Array.isArray(value) && typeof schema.items === "object" && schema.items !== null) {
    const itemSchema = schema.items as Record<string, unknown>;
    for (let index = 0; index < value.length; index++) {
      const invalid = validateSchemaValue(itemSchema, value[index], `${path}[${index}]`);
      if (invalid) return invalid;
    }
  }
  return null;
}

function validateToolArgs(tool: BotTool, args: Record<string, unknown>): string | null {
  return validateSchemaValue(tool.def.function.parameters, args, "");
}

interface ToolRunOutcome {
  content: string;
  saved: boolean;
}

async function runTool(
  tool: BotTool | undefined,
  call: LlmToolCall,
  run: Run,
  ctx: ToolContext,
  state: ToolLoopState,
): Promise<ToolRunOutcome> {
  const name = call.function.name;
  const args = parseArgs(call);
  const kind = TOOL_STEP_KIND[name] ?? "befehl";
  if (!tool) {
    run.instant({ kind, label: name, detail: "Unbekanntes Werkzeug" }, "error");
    return { content: JSON.stringify({ error: `Unbekanntes Werkzeug: ${name}` }), saved: false };
  }
  const shown = args ? argsSummary(name, args) : "";
  const index = run.open({ kind, label: tool.label, detail: shown });
  if (!args) {
    const error = "Die Argumente sind kein gültiges JSON-Objekt.";
    run.close(index, { detail: "Ungültige Argumente", status: "error" });
    return { content: JSON.stringify({ error }), saved: false };
  }
  const invalid = validateToolArgs(tool, args);
  if (invalid) {
    run.close(index, { detail: invalid, status: "error" });
    return { content: JSON.stringify({ error: invalid }), saved: false };
  }

  const mutates = MUTATING_TOOLS.has(name);
  const key = `${name}\n${canonicalArguments(call.function.arguments)}`;
  const detailWith = (summary: string) => (shown ? `${shown} → ${summary}` : summary);
  if (mutates) {
    const committed = state.committedWrites.get(key);
    if (committed) {
      run.close(index, { detail: detailWith("Bereits gespeichert"), status: "done" });
      return { content: committed.content, saved: true };
    }
    const reused = reuseRecentWrite(ctx.db, ctx.person, call, args, ctx.now());
    if (reused) {
      if (reused.card) run.emitCard(reused.card);
      run.close(index, { detail: detailWith(reused.summary), status: "done" });
      const content = resultForModel(reused.result);
      state.committedWrites.set(key, { content, summary: reused.summary });
      return { content, saved: true };
    }
  }

  try {
    const out = await tool.run(args, ctx);
    const failed = isErrorResult(out.result);
    // The visual tools summarise with their caption/title/modules, which the args line already shows.
    const detail = VISUAL_TOOL_NAMES.has(name) && !failed ? shown || out.summary : detailWith(out.summary);
    run.close(index, { detail, status: failed ? "error" : "done" });
    if (!failed && name === "visual_guide") {
      state.visualTurn = true;
      state.visualMode = true;
    }
    if (!failed && name === "show_visual") state.visualMode = false;
    const content = resultForModel(out.result);
    if (!failed && mutates) state.committedWrites.set(key, { content, summary: out.summary });
    return { content, saved: !failed && mutates };
  } catch (e) {
    const message = e instanceof Error ? e.message : "Werkzeugfehler";
    run.close(index, { detail: detailWith(message), status: "error" });
    return { content: JSON.stringify({ error: message }), saved: false };
  }
}

interface ToolLoopState {
  rounds: number;
  thoughtShown: boolean;
  savedWork: boolean;
  incompleteWork: boolean;
  committedWrites: Map<string, { content: string; summary: string }>;
  /** Sticky once visual_guide succeeds in a turn: keeps later rounds (e.g. a 2nd visual) on the answer model + 60 s timeout. */
  visualTurn: boolean;
  /** visual_guide succeeded and its show_visual hasn't landed yet: show the running "Wird gestaltet …" step. */
  visualMode: boolean;
}

async function executeAssistantCalls(
  thread: LlmMessage[],
  content: string | null,
  calls: LlmToolCall[],
  tools: BotTool[],
  run: Run,
  ctx: ToolContext,
  state: ToolLoopState,
): Promise<void> {
  const byName = new Map(tools.map((t) => [t.def.function.name, t]));
  thread.push({ role: "assistant", content: stripToolCallMarkup(content ?? "") || null, tool_calls: calls });
  for (const call of calls) {
    const result = await runTool(byName.get(call.function.name), call, run, ctx, state);
    if (result.saved) state.savedWork = true;
    thread.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: result.content });
  }
}

function isTimeout(e: unknown): boolean {
  return e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
}

/** A round after visual_guide: uses the answer model (better markup) with a longer timeout. Shows a running
 *  "Wird gestaltet …" step while awaiting the first visual (or a retry); an unavailable answer model falls back to the tool model. */
async function visualRound(
  llm: Llm,
  models: { tool: string; answer: string },
  thread: LlmMessage[],
  tools: BotTool[],
  run: Run,
  showStep: boolean,
): Promise<LlmMessage> {
  const index = showStep ? run.open({ kind: "karte", label: "Visualisierung", detail: "Wird gestaltet …" }) : null;
  const opts = { tools: tools.map((t) => t.def), timeoutMs: VISUAL_ROUND_TIMEOUT_MS };
  try {
    let msg: LlmMessage;
    try {
      msg = await llm.chat(models.answer, thread, opts);
    } catch (e) {
      if (isTimeout(e) || models.answer === models.tool) throw e;
      msg = await llm.chat(models.tool, thread, opts);
    }
    if (index !== null) run.close(index, { detail: "Gestaltet", status: "done" });
    return msg;
  } catch (e) {
    if (index !== null) run.close(index, { detail: "Gestaltung fehlgeschlagen", status: "error" });
    throw e;
  }
}

/** The shared tool loop: the fast model calls the bot's tools for up to TOOL_ROUNDS rounds. The thread comes
 *  back with the assistant/tool messages appended, ready for the final streamed answer. After a successful
 *  visual_guide, remaining rounds run on the answer model (see visualRound). */
async function toolRounds(
  llm: Llm,
  models: { tool: string; answer: string },
  thread: LlmMessage[],
  tools: BotTool[],
  run: Run,
  ctx: ToolContext,
  state: ToolLoopState,
): Promise<void> {
  for (;;) {
    if (state.rounds >= TOOL_ROUNDS) {
      state.incompleteWork = true;
      return;
    }
    let msg: LlmMessage;
    if (state.visualTurn) {
      try {
        msg = await visualRound(llm, models, thread, tools, run, state.visualMode);
      } catch {
        // Keep the turn alive: any visuals already streamed still get persisted and the model can answer in prose.
        state.incompleteWork = true;
        state.visualMode = false;
        state.visualTurn = false;
        return;
      }
    } else {
      msg = await llm.chat(models.tool, thread, { tools: tools.map((t) => t.def), timeoutMs: TOOL_ROUND_TIMEOUT_MS });
    }
    if (!state.thoughtShown) {
      state.thoughtShown = true;
      const thought = firstSentence(msg.reasoning);
      if (thought) run.instant({ kind: "gedanke", label: "Gedanke", detail: thought });
    }
    const calls = mergeCalls(msg.tool_calls, msg.content);
    if (!calls.length) return;
    state.rounds += 1;
    await executeAssistantCalls(thread, msg.content, calls, tools, run, ctx, state);
  }
}


const REQUEST_DEDUPE_WINDOW_MS = 10 * 60 * 1000;
const activeChats = new Map<string, Promise<void>>();

type MessageRowWithRowid = MessageRow & { rowid: number };

function withinRequestWindow(createdAt: string, now: Date): boolean {
  const created = Date.parse(createdAt);
  if (Number.isNaN(created)) return false;
  const delta = now.getTime() - created;
  return delta >= -60_000 && delta <= REQUEST_DEDUPE_WINDOW_MS;
}

function recentUserRow(db: Db, botId: BotId, personId: string, text: string, now: Date): MessageRowWithRowid | null {
  const rows = db
    .prepare("SELECT rowid, * FROM messages WHERE botId = ? AND personId = ? AND role = 'user' AND text = ? ORDER BY rowid DESC")
    .all(botId, personId, text) as MessageRowWithRowid[];
  return rows.find((row) => withinRequestWindow(row.createdAt, now)) ?? null;
}


function isThreadTail(db: Db, row: MessageRowWithRowid): boolean {
  const tail = db
    .prepare("SELECT rowid FROM messages WHERE botId = ? AND personId = ? ORDER BY rowid DESC LIMIT 1")
    .get(row.botId, row.personId) as { rowid: number } | undefined;
  return tail?.rowid === row.rowid;
}

function assistantAfter(db: Db, userRow: MessageRowWithRowid): ChatMessage | null {
  const row = db
    .prepare(
      `SELECT rowid, * FROM messages
       WHERE botId = ? AND personId = ? AND role = 'assistant' AND rowid > ?
       ORDER BY rowid ASC LIMIT 1`,
    )
    .get(userRow.botId, userRow.personId, userRow.rowid) as MessageRowWithRowid | undefined;
  if (!row) return null;
  const closerUser = db
    .prepare(
      `SELECT 1 FROM messages
       WHERE botId = ? AND personId = ? AND role = 'user' AND rowid > ? AND rowid < ?
       LIMIT 1`,
    )
    .get(userRow.botId, userRow.personId, userRow.rowid, row.rowid);
  return closerUser ? null : rowToMessage(row);
}

function replayAssistant(assistant: ChatMessage, send: SseSend): void {
  assistant.steps.forEach((step, index) => send("step", { index, step }));
  for (const card of assistant.cards) send("card", card);
  if (assistant.text) send("delta", { text: assistant.text });
  send("done", assistant);
}

function completedRequest(db: Db, botId: BotId, personId: string, text: string, now: Date): { user: ChatMessage; assistant: ChatMessage } | null {
  const userRow = recentUserRow(db, botId, personId, text, now);
  if (!userRow) return null;
  const assistant = assistantAfter(db, userRow);
  return assistant ? { user: rowToMessage(userRow), assistant } : null;
}

function chatRequestKey(botId: BotId, personId: string, text: string): string {
  return [botId, personId, text].join("\n");
}

/**
 * Handles POST /api/bots/:botId/messages after validation: stores the user message and emits the SSE contract
 *   user → (step | card)* → delta* → done | error.
 * Every chat bot runs the same loop: the fast model calls the tools in BOT_TOOLS[botId] (≤5 rounds), then the
 * bot's model (Prefs.models[botId], else the server's chat model) streams the answer.
 * Never throws; failures become an `error` event.
 */
export async function runChat(
  deps: ChatDeps,
  bot: BotInfo,
  person: Person,
  text: string,
  send: SseSend,
): Promise<void> {
  const key = chatRequestKey(bot.id, person.id, text);
  const active = activeChats.get(key);
  if (active) {
    await active.catch(() => {});
    const completed = completedRequest(deps.db, bot.id, person.id, text, deps.now());
    if (completed) {
      send("user", completed.user);
      replayAssistant(completed.assistant, send);
      return;
    }
  }

  const promise = runChatInner(deps, bot, person, text, send);
  activeChats.set(key, promise);
  try {
    await promise;
  } finally {
    if (activeChats.get(key) === promise) activeChats.delete(key);
  }
}

async function runChatInner(
  deps: ChatDeps,
  bot: BotInfo,
  person: Person,
  text: string,
  send: SseSend,
): Promise<void> {
  const completed = completedRequest(deps.db, bot.id, person.id, text, deps.now());
  if (completed) {
    send("user", completed.user);
    replayAssistant(completed.assistant, send);
    return;
  }

  const priorUserRow = recentUserRow(deps.db, bot.id, person.id, text, deps.now());
  const reusableUserRow = priorUserRow && isThreadTail(deps.db, priorUserRow) ? priorUserRow : null;
  const userMsg = reusableUserRow ? rowToMessage(reusableUserRow) : addMessage(deps.db, bot.id, person.id, "user", text, deps.now());
  send("user", userMsg);

  const llm = deps.llm;
  if (!llm) {
    send("error", { error: CHAT_UNREACHABLE });
    return;
  }

  const run = new Run(send, deps.now);
  const toolState: ToolLoopState = {
    rounds: 0,
    thoughtShown: false,
    savedWork: false,
    incompleteWork: false,
    committedWrites: new Map(),
    visualTurn: false,
    visualMode: false,
  };
  let answer = "";
  let usedModel = llm.models.chat ?? null;

  const persistAssistant = (finalText: string): ChatMessage | null => {
    // "Neues Gespräch" while the reply was still being written: don't bring the cleared thread back to life.
    if (!deps.db.prepare("SELECT 1 FROM messages WHERE id = ?").get(userMsg.id)) return null;
    return addMessage(deps.db, bot.id, person.id, "assistant", finalText, deps.now(), {
      cards: run.cards,
      steps: run.steps,
      model: usedModel,
    });
  };

  const finishCommittedWork = (): boolean => {
    if (!toolState.savedWork && run.cards.length === 0) return false;
    const base = stripToolCallMarkup(answer);
    let finalText = base.trim() ? base : FALLBACK_CLOSING;
    if (!base.trim()) {
      send("delta", { text: finalText });
    } else if (!/erledigt\.?\s*$/i.test(base)) {
      const suffix = `${base.endsWith("\n") ? "" : "\n\n"}${FALLBACK_CLOSING}`;
      finalText += suffix;
      send("delta", { text: suffix });
    }
    const done = persistAssistant(finalText);
    if (!done) {
      send("error", { error: "Das Gespräch wurde zurückgesetzt." });
      return true;
    }
    send("done", done);
    return true;
  };

  try {
    const now = deps.now();
    const answerModel = getPrefs(deps.db, person.id).models[bot.id] ?? llm.models.chat;
    const toolModel = llm.models.fast ?? llm.models.chat;
    if (!answerModel || !toolModel) {
      send("error", { error: CHAT_UNREACHABLE });
      return;
    }
    usedModel = answerModel;

    let mealsCtx: string | undefined;
    let livingCtx: string | undefined;
    if (bot.id === "reyhan") {
      const meals = reyhanMeals(deps.db, person, now);
      mealsCtx = meals.text;
      livingCtx = reyhanLivingContext(deps.db, now);
      run.instant({
        kind: "lesen",
        label: "Gelesen",
        detail: meals.count ? `Mahlzeiten der letzten 14 Tage (${meals.count}), Essensplan und Essensregeln` : "Essensplan und Essensregeln (noch keine Mahlzeiten)",
      });
    }

    const thread: LlmMessage[] = [
      { role: "system", content: systemPrompt(bot.id, person, now, mealsCtx, livingCtx) },
      ...toLlmHistory(recentMessages(deps.db, bot.id, person.id, HISTORY_LIMIT)),
    ];

    const tools = BOT_TOOLS[bot.id] ?? [];
    const ctx: ToolContext = { db: deps.db, llm, now: deps.now, person, botId: bot.id, emitCard: run.emitCard };
    let streamModel = answerModel;
    let malformedMarkup = false;
    const emitAnswer = (part: string): void => {
      answer += part;
      send("delta", { text: part });
    };

    for (;;) {
      if (tools.length) await toolRounds(llm, { tool: toolModel, answer: answerModel }, thread, tools, run, ctx, toolState);

      // Anthropic requires the tool definitions whenever the thread contains a tool exchange.
      const streamOpts = thread.some((m) => m.role === "tool") ? { tools: tools.map((t) => t.def) } : {};
      let streamed: { raw: string; malformedMarkup: boolean };
      try {
        streamed = await streamAnswerRaw(llm, streamModel, thread, streamOpts, emitAnswer);
      } catch (e) {
        // The picked model is unavailable (not in the plan, retired…) and nothing was sent yet: answer with the default.
        const fallback = llm.models.chat;
        if (answer || !fallback || fallback === streamModel) throw e;
        streamModel = fallback;
        usedModel = fallback;
        streamed = await streamAnswerRaw(llm, streamModel, thread, streamOpts, emitAnswer);
      }
      malformedMarkup ||= streamed.malformedMarkup;

      const streamedCalls = tools.length ? parseLeakedToolCalls(streamed.raw) : [];
      if (!streamedCalls.length || toolState.rounds >= TOOL_ROUNDS) {
        if (streamedCalls.length) toolState.incompleteWork = true;
        break;
      }
      toolState.rounds += 1;
      await executeAssistantCalls(thread, streamed.raw, streamedCalls, tools, run, ctx, toolState);
    }

    answer = stripToolCallMarkup(answer);
    const incomplete = malformedMarkup || toolState.incompleteWork;
    if (!answer.trim()) {
      answer = toolState.savedWork && !incomplete ? FALLBACK_CLOSING : FALLBACK_INCOMPLETE;
      send("delta", { text: answer });
    } else if (incomplete && !answer.includes(FALLBACK_INCOMPLETE)) {
      const suffix = `${answer.endsWith("\n") ? "" : "\n\n"}${FALLBACK_INCOMPLETE}`;
      answer += suffix;
      send("delta", { text: suffix });
    }
    const done = persistAssistant(answer);
    if (!done) {
      send("error", { error: "Das Gespräch wurde zurückgesetzt." });
      return;
    }
    send("done", done);
  } catch {
    if (finishCommittedWork()) return;
    send("error", { error: CHAT_UNREACHABLE });
  }
}
