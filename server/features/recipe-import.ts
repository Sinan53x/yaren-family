import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Context } from "hono";
import type {
  CreateDishRequest,
  Dish,
  DishEffort,
  DishIngredient,
  DishRating,
  DishSource,
  ImportRecipeResponse,
  RecipeStep,
  SlotAlternativeOption,
} from "../../shared/types";
import { randomId, type Db } from "../db";
import type { Llm, LlmMessage } from "../llm";
import { buildShareRecipeShortcut, buildTimerShortcut } from "../shortcut";
import type { AppEnv, RegisterFeature } from "./types";

const execFileAsync = promisify(execFile);

const HTML_MAX_BYTES = 2 * 1024 * 1024;
const SOCIAL_HTML_MAX_BYTES = 512 * 1024;
const TEXT_CAP = 12_000;
const YT_DLP_TIMEOUT_MS = 15_000;
const INGREDIENT_CATEGORIES = new Set(["Gemüse", "Milchprodukte", "Fleisch & Fisch", "Vorrat", "Sonstiges"]);
const EFFORTS = new Set<DishEffort>(["quick", "normal", "weekend"]);
const SOURCES = new Set<DishSource>(["manual", "reyhan", "instagram", "tiktok", "url", "nar"]);

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function cleanString(value: unknown, max = 600): string | null {
  if (typeof value !== "string") return null;
  const s = value.replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
}

function cleanMultiline(value: unknown, max = TEXT_CAP): string | null {
  if (typeof value !== "string") return null;
  const s = value.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return s ? s.slice(0, max) : null;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const normalized = value.trim().replace(",", ".");
    if (/^-?\d+(?:\.\d+)?$/.test(normalized)) {
      const n = Number(normalized);
      return Number.isFinite(n) ? n : null;
    }
    const fraction = /^(?:(\d+)\s+)?(-?\d+)\s*\/\s*(\d+)$/.exec(normalized);
    if (fraction) {
      const whole = Number(fraction[1] ?? 0);
      const numerator = Number(fraction[2]);
      const denominator = Number(fraction[3]);
      if (denominator) return whole + numerator / denominator;
    }
  }
  return null;
}

function minuteOrNull(value: unknown): number | null {
  const n = numberOrNull(value);
  if (n === null || n < 0 || n > 24 * 60) return null;
  return Math.round(n);
}

function jsonArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(text: string): JsonRecord {
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    const direct = asRecord(JSON.parse(stripped));
    if (direct) return direct;
  } catch {
    // fall through to the object slice
  }
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("LLM hat kein JSON-Objekt geliefert.");
  const parsed = asRecord(JSON.parse(stripped.slice(start, end + 1)));
  if (!parsed) throw new Error("LLM hat kein JSON-Objekt geliefert.");
  return parsed;
}

// ---- URL validation and SSRF guard ----------------------------------------------

export type UrlValidation = { ok: true; url: URL } | { ok: false; reason: string };

function ipv4Parts(host: string): number[] | null {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
  const parts = host.split(".").map(Number);
  return parts.every((p) => p >= 0 && p <= 255) ? parts : null;
}

function isForbiddenIp(host: string): boolean {
  const ipv4 = ipv4Parts(host);
  if (ipv4) {
    const [a = 0, b = 0] = ipv4;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  const ip = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (ip === "::1" || ip === "0:0:0:0:0:0:0:1") return true;
  if (ip === "::" || ip === "0:0:0:0:0:0:0:0") return true;
  if (ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80")) return true;
  const mapped = ip.match(/(?:0{0,4}:){5}ffff:(\d+\.\d+\.\d+\.\d+)$/);
  return mapped?.[1] ? isForbiddenIp(mapped[1]) : false;
}

/** Validates that a recipe URL is plain public HTTP(S), not a local/private target. */
export function validatePublicHttpUrl(raw: string): UrlValidation {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "Der Link ist ungültig." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "Nur http- und https-Links sind erlaubt." };
  }
  if (url.username || url.password) return { ok: false, reason: "Links mit Zugangsdaten sind nicht erlaubt." };
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || isForbiddenIp(host)) {
    return { ok: false, reason: "Lokale und private Adressen sind nicht erlaubt." };
  }
  return { ok: true, url };
}

export type RecipeSourceKind = "instagram" | "tiktok" | "url";

function sourceKind(url: URL): RecipeSourceKind {
  const host = url.hostname.toLowerCase();
  if (host === "instagram.com" || host.endsWith(".instagram.com") || host === "instagr.am" || host.endsWith(".instagr.am")) {
    return "instagram";
  }
  if (host === "tiktok.com" || host.endsWith(".tiktok.com") || host === "vt.tiktok.com") {
    return "tiktok";
  }
  return "url";
}

// ---- HTML extraction --------------------------------------------------------------

function decodeEntities(text: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity[0] === "#") {
      const hex = entity[1]?.toLowerCase() === "x";
      const n = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    return named[entity.toLowerCase()] ?? whole;
  });
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of tag.matchAll(/([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    out[(match[1] ?? "").toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return out;
}

function metaContent(html: string, wanted: string): string | null {
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(match[0]);
    if ((a.property ?? a.name)?.toLowerCase() === wanted.toLowerCase()) {
      const content = cleanString(a.content, 2_000);
      if (content) return content;
    }
  }
  return null;
}

function jsonLdBlocks(html: string): unknown[] {
  const blocks: unknown[] = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const type = attrs(match[1] ?? "").type?.trim().toLowerCase();
    if (type !== "application/ld+json") continue;
    const body = (match[2] ?? "").replace(/<!--|-->|\s*\/\/\s*$/g, "").trim();
    if (!body) continue;
    try {
      blocks.push(JSON.parse(body));
    } catch {
      // Invalid JSON-LD should not make the whole import fail.
    }
  }
  return blocks;
}

function recipeType(value: unknown): boolean {
  if (typeof value === "string") return value.toLowerCase() === "recipe";
  return Array.isArray(value) && value.some(recipeType);
}

function findRecipeNode(node: unknown, depth = 0): JsonRecord | null {
  if (depth > 5 || node === null || node === undefined) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findRecipeNode(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const obj = asRecord(node);
  if (!obj) return null;
  if (recipeType(obj["@type"])) return obj;
  for (const key of ["@graph", "mainEntity", "itemListElement"]) {
    const found = findRecipeNode(obj[key], depth + 1);
    if (found) return found;
  }
  return null;
}

/** Returns the first schema.org Recipe object embedded as JSON-LD in a HTML page. */
export function extractRecipeJsonLd(html: string): JsonRecord | null {
  for (const block of jsonLdBlocks(html)) {
    const recipe = findRecipeNode(block);
    if (recipe) return recipe;
  }
  return null;
}

function instructionText(value: unknown, depth = 0): string[] {
  if (depth > 5) return [];
  if (typeof value === "string") {
    const s = cleanString(value, 1_000);
    return s ? [s] : [];
  }
  if (Array.isArray(value)) return value.flatMap((v) => instructionText(v, depth + 1));
  const obj = asRecord(value);
  if (!obj) return [];
  if (typeof obj.text === "string") return instructionText(obj.text, depth + 1);
  for (const key of ["itemListElement", "steps"]) {
    const nested = instructionText(obj[key], depth + 1);
    if (nested.length) return nested;
  }
  return [];
}

/** Converts a schema.org Recipe object into compact plain text for the LLM. */
export function recipeTextFromJsonLd(recipe: JsonRecord): string {
  const lines: string[] = [];
  const name = cleanString(recipe.name, 300);
  if (name) lines.push(`Name: ${name}`);
  const authorValue = Array.isArray(recipe.author) ? recipe.author[0] : recipe.author;
  const authorObj = asRecord(authorValue);
  const author = cleanString(typeof authorValue === "string" ? authorValue : authorObj?.name, 200);
  if (author) lines.push(`Autor: ${author}`);
  const description = cleanString(recipe.description, 2_000);
  if (description) lines.push(`Beschreibung: ${description}`);
  const ingredients = (Array.isArray(recipe.recipeIngredient) ? recipe.recipeIngredient : [])
    .map((i) => cleanString(i, 300))
    .filter((i): i is string => Boolean(i));
  if (ingredients.length) lines.push("Zutaten:", ...ingredients.map((i) => `- ${i}`));
  const steps = instructionText(recipe.recipeInstructions);
  if (steps.length) lines.push("Schritte:", ...steps.map((s, i) => `${i + 1}. ${s}`));
  return lines.join("\n").slice(0, TEXT_CAP);
}

/** Strips scripts, styles and tags into readable recipe text, capped for the LLM prompt. */
export function htmlToText(html: string): string {
  const withoutNoise = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  return decodeEntities(
    withoutNoise
      .replace(/<\/?(?:p|div|li|ul|ol|br|h[1-6]|section|article|tr)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, TEXT_CAP);
}

function hasRecipeMaterial(text: string): boolean {
  if (text.trim().length < 80) return false;
  return /\b(?:zutat|zutaten|ingredient|rezept|recipe|el|tl|g|gramm|ml|tasse|pris[ea])\b/i.test(text) || text.split("\n").length >= 6;
}

// ---- guarded fetching and yt-dlp ----------------------------------------------------

async function readLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new Error("Die Seite ist zu groß.");
    return buf.toString("utf8");
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error("Die Seite ist zu groß.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

async function fetchPublicText(
  initialUrl: string,
  opts: { timeoutMs: number; maxBytes: number; fetchFn?: typeof fetch },
): Promise<{ text: string; finalUrl: string }> {
  const fetchFn = opts.fetchFn ?? fetch;
  let current = initialUrl;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const valid = validatePublicHttpUrl(current);
    if (!valid.ok) throw new Error(valid.reason);
    const res = await fetchFn(current, {
      redirect: "manual",
      headers: {
        "user-agent": "yaren/0.2 (family meal planner)",
        accept: "text/html,application/xhtml+xml,application/json;q=0.8,*/*;q=0.5",
      },
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get("location");
      if (!location) throw new Error(`HTTP ${res.status} ohne Weiterleitungsziel.`);
      current = new URL(location, current).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { text: await readLimited(res, opts.maxBytes), finalUrl: current };
  }
  throw new Error("Zu viele Weiterleitungen.");
}

let ytDlpCache: string | null | undefined;

async function ytDlpPath(): Promise<string | null> {
  if (ytDlpCache !== undefined) return ytDlpCache;
  for (const candidate of ["yt-dlp", "/opt/homebrew/bin/yt-dlp", "/usr/local/bin/yt-dlp"]) {
    try {
      await execFileAsync(candidate, ["--version"], { timeout: 1_500 });
      ytDlpCache = candidate;
      return candidate;
    } catch {
      // try the next location
    }
  }
  ytDlpCache = null;
  return null;
}

interface SocialMetadata {
  title: string | null;
  author: string | null;
  text: string;
}

function captionTextFromPayload(payload: string): string | null {
  const trimmed = payload.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      const json = asRecord(JSON.parse(trimmed));
      const events = Array.isArray(json?.events) ? json.events : [];
      const text = events
        .flatMap((event) => {
          const obj = asRecord(event);
          const segs = Array.isArray(obj?.segs) ? obj.segs : [];
          return segs.map((seg) => cleanString(asRecord(seg)?.utf8, 500) ?? "");
        })
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      return text ? text.slice(0, 6_000) : null;
    } catch {
      return null;
    }
  }
  const lines = trimmed
    .replace(/<[^>]+>/g, " ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) =>
      line &&
      !line.startsWith("WEBVTT") &&
      !line.startsWith("NOTE") &&
      !line.startsWith("STYLE") &&
      !/^\d+$/.test(line) &&
      !line.includes("-->"),
    );
  const text = lines.join(" ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 6_000) : null;
}

function captionCandidates(data: JsonRecord): string[] {
  const urls: string[] = [];
  for (const rootKey of ["subtitles", "automatic_captions"]) {
    const root = asRecord(data[rootKey]);
    if (!root) continue;
    const entries = Object.entries(root).sort(([a], [b]) => {
      const rank = (lang: string) => (lang.startsWith("de") ? 0 : lang.startsWith("en") ? 1 : lang.startsWith("tr") ? 2 : 3);
      return rank(a) - rank(b) || a.localeCompare(b);
    });
    for (const [, tracks] of entries) {
      if (!Array.isArray(tracks)) continue;
      const sorted = [...tracks].sort((a, b) => {
        const extA = cleanString(asRecord(a)?.ext, 10) ?? "";
        const extB = cleanString(asRecord(b)?.ext, 10) ?? "";
        const rank = (ext: string) => (ext === "vtt" ? 0 : ext === "json3" ? 1 : 2);
        return rank(extA) - rank(extB);
      });
      for (const track of sorted.slice(0, 1)) {
        const url = cleanString(asRecord(track)?.url, 2_000);
        if (url) urls.push(url);
      }
      if (urls.length >= 2) return urls;
    }
  }
  return urls;
}

async function captionText(data: JsonRecord, fetchFn?: typeof fetch): Promise<string | null> {
  for (const url of captionCandidates(data)) {
    try {
      const file = await fetchPublicText(url, { timeoutMs: 5_000, maxBytes: 512 * 1024, fetchFn });
      const text = captionTextFromPayload(file.text);
      if (text && text.length >= 30) return text;
    } catch {
      // Captions are a bonus source; missing or blocked caption files never fail the import.
    }
  }
  return null;
}

async function ytDlpMetadata(url: string, fetchFn?: typeof fetch): Promise<SocialMetadata | null> {
  const bin = await ytDlpPath();
  if (!bin) return null;
  try {
    const result = await execFileAsync(bin, ["--dump-single-json", "--no-download", "--no-playlist", url], {
      timeout: YT_DLP_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
    const data = asRecord(JSON.parse(String(result.stdout)));
    if (!data) return null;
    const title = cleanString(data.title, 500);
    const author = cleanString(data.uploader ?? data.channel ?? data.creator, 300);
    const pieces = [title, author ? `von ${author}` : null, cleanMultiline(data.description, 8_000)];
    for (const key of ["caption", "subtitle", "subtitles_text", "automatic_caption_text"]) {
      const text = cleanMultiline(data[key], 6_000);
      if (text) pieces.push(text);
    }
    const captions = await captionText(data, fetchFn);
    if (captions) pieces.push(captions);
    const text = pieces.filter((p): p is string => Boolean(p)).join("\n\n").slice(0, TEXT_CAP);
    return text ? { title, author, text } : null;
  } catch {
    return null;
  }
}

export interface SourceExtractionSuccess {
  ok: true;
  kind: RecipeSourceKind;
  url: string;
  finalUrl: string;
  title: string | null;
  author: string | null;
  text: string;
}

export interface SourceExtractionFailure {
  ok: false;
  kind: RecipeSourceKind;
  url: string;
  needsFallback: true;
  fallbackReason: string;
}

export type SourceExtraction = SourceExtractionSuccess | SourceExtractionFailure;

const SOCIAL_FALLBACK =
  "Instagram/TikTok hat den Link blockiert oder keine Beschreibung geliefert. Füge einfach die Videobeschreibung oder einen Screenshot ein.";

export interface ExtractSourceOptions {
  fetchFn?: typeof fetch;
  allowYtDlp?: boolean;
}

/** Fetches a social or web recipe link into plain recipe text, with SSRF and fallback guards. */
export async function extractSourceFromUrl(rawUrl: string, opts: ExtractSourceOptions = {}): Promise<SourceExtraction> {
  const valid = validatePublicHttpUrl(rawUrl);
  if (!valid.ok) {
    return { ok: false, kind: "url", url: rawUrl, needsFallback: true, fallbackReason: valid.reason };
  }
  const url = valid.url;
  const kind = sourceKind(url);

  if (kind === "instagram" || kind === "tiktok") {
    const pieces: string[] = [];
    let title: string | null = null;
    let author: string | null = null;
    const useYtDlp = opts.allowYtDlp ?? process.env.YAREN_RECIPE_YTDLP !== "0";
    if (useYtDlp) {
      const yt = await ytDlpMetadata(url.toString(), opts.fetchFn);
      if (yt) {
        title = yt.title;
        author = yt.author;
        pieces.push(yt.text);
      }
    }
    if (!hasRecipeMaterial(pieces.join("\n"))) {
      try {
        const page = await fetchPublicText(url.toString(), {
          timeoutMs: 8_000,
          maxBytes: SOCIAL_HTML_MAX_BYTES,
          fetchFn: opts.fetchFn,
        });
        const jsonLd = extractRecipeJsonLd(page.text);
        if (jsonLd) pieces.unshift(recipeTextFromJsonLd(jsonLd));
        const ogTitle = metaContent(page.text, "og:title");
        const ogDescription = metaContent(page.text, "og:description") ?? metaContent(page.text, "description");
        title ??= ogTitle;
        if (ogTitle) pieces.push(ogTitle);
        if (ogDescription) pieces.push(ogDescription);
      } catch {
        // Social networks often answer with a login wall or block bots. The fallback below handles that.
      }
    }
    const text = pieces.filter(Boolean).join("\n\n").slice(0, TEXT_CAP);
    if (hasRecipeMaterial(text)) {
      return { ok: true, kind, url: url.toString(), finalUrl: url.toString(), title, author, text };
    }
    return { ok: false, kind, url: url.toString(), needsFallback: true, fallbackReason: SOCIAL_FALLBACK };
  }

  try {
    const page = await fetchPublicText(url.toString(), {
      timeoutMs: 10_000,
      maxBytes: HTML_MAX_BYTES,
      fetchFn: opts.fetchFn,
    });
    const jsonLd = extractRecipeJsonLd(page.text);
    const text = jsonLd ? recipeTextFromJsonLd(jsonLd) : htmlToText(page.text);
    if (!text.trim()) {
      return {
        ok: false,
        kind,
        url: url.toString(),
        needsFallback: true,
        fallbackReason: "Auf der Seite wurde kein lesbares Rezept gefunden. Füge den Rezepttext einfach direkt ein.",
      };
    }
    const authorValue = jsonLd?.author;
    const authorObj = asRecord(Array.isArray(authorValue) ? authorValue[0] : authorValue);
    const author = cleanString(typeof authorValue === "string" ? authorValue : authorObj?.name, 300);
    return {
      ok: true,
      kind,
      url: url.toString(),
      finalUrl: page.finalUrl,
      title: cleanString(jsonLd?.name, 300) ?? metaContent(page.text, "og:title"),
      author,
      text,
    };
  } catch {
    return {
      ok: false,
      kind,
      url: url.toString(),
      needsFallback: true,
      fallbackReason: "Der Link konnte gerade nicht gelesen werden. Füge den Rezepttext einfach direkt ein.",
    };
  }
}

// ---- LLM extraction and normalization -------------------------------------------

function normalizeEffort(value: unknown, prepMinutes: number | null, cookMinutes: number | null): DishEffort {
  if (typeof value === "string" && EFFORTS.has(value as DishEffort)) return value as DishEffort;
  const total = (prepMinutes ?? 0) + (cookMinutes ?? 0);
  if (total > 0 && total <= 35) return "quick";
  if (total >= 90) return "weekend";
  return "normal";
}

function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of value) {
    const tag = cleanString(item, 40)?.toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length === 10) break;
  }
  return tags;
}

function normalizeIngredients(value: unknown): Omit<DishIngredient, "position">[] {
  if (!Array.isArray(value)) return [];
  const out: Omit<DishIngredient, "position">[] = [];
  for (const item of value.slice(0, 80)) {
    const obj = asRecord(item);
    if (!obj) continue;
    const name = cleanString(obj.name, 160);
    if (!name) continue;
    let quantity = numberOrNull(obj.quantity);
    if (quantity !== null && (quantity < 0 || quantity > 100_000)) quantity = null;
    const unit = cleanString(obj.unit, 30);
    const categoryRaw = cleanString(obj.category, 80) ?? "Sonstiges";
    const category = INGREDIENT_CATEGORIES.has(categoryRaw) ? categoryRaw : "Sonstiges";
    const display =
      cleanString(obj.display, 220) ??
      ([quantity !== null ? String(quantity).replace(".", ",") : null, unit].filter(Boolean).join(" ") || null);
    out.push({
      name,
      quantity,
      unit,
      display,
      category,
      ...(obj.optional === true ? { optional: true } : {}),
    });
  }
  return out;
}

function normalizeStepIngredients(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => cleanString(v, 120)).filter((v): v is string => Boolean(v)).slice(0, 20);
}

function normalizeSteps(value: unknown): RecipeStep[] {
  if (!Array.isArray(value)) return [];
  const steps: RecipeStep[] = [];
  for (const [index, item] of value.slice(0, 50).entries()) {
    const obj = asRecord(item);
    if (!obj) continue;
    const instruction = cleanString(obj.instruction ?? obj.text ?? obj.title, 1_200);
    if (!instruction) continue;
    const order = steps.length + 1;
    const timerSecondsRaw = numberOrNull(obj.timerSeconds ?? obj.timer_seconds);
    const timerMinutes = numberOrNull(obj.timerMinutes ?? obj.timer_minutes);
    let timerSeconds = timerSecondsRaw !== null ? Math.round(timerSecondsRaw) : timerMinutes !== null ? Math.round(timerMinutes * 60) : null;
    if (timerSeconds !== null && (timerSeconds <= 0 || timerSeconds > 6 * 60 * 60)) timerSeconds = null;
    const durationMinute = minuteOrNull(obj.durationMinute ?? obj.durationMinutes) ?? (timerSeconds !== null ? Math.max(1, Math.ceil(timerSeconds / 60)) : null);
    steps.push({
      id: cleanString(obj.id, 80) ?? `step-${order}`,
      order,
      track: cleanString(obj.track, 60) ?? "Vorbereitung",
      title: cleanString(obj.title, 180) ?? `Schritt ${order}`,
      instruction,
      parallelHint: cleanString(obj.parallelHint ?? obj.parallel_hint, 300),
      ingredients: normalizeStepIngredients(obj.ingredients),
      timerSeconds,
      timerLabel: timerSeconds !== null ? cleanString(obj.timerLabel ?? obj.timer_label, 100) : null,
      startMinute: minuteOrNull(obj.startMinute ?? obj.start_minute),
      durationMinute,
    });
  }
  return steps;
}

export interface SanitizeRecipeFallback {
  name?: string;
  source?: DishSource;
  sourceUrl?: string | null;
  sourceAuthor?: string | null;
}

/** Normalizes malformed or partial LLM JSON into a safe CreateDishRequest. */
export function sanitizeExtractedRecipe(rawValue: unknown, fallback: SanitizeRecipeFallback = {}): CreateDishRequest {
  const raw = asRecord(rawValue) ?? {};
  const prepMinutes = minuteOrNull(raw.prepMinutes ?? raw.prep_minutes ?? raw.preparationMinutes);
  const cookMinutes = minuteOrNull(raw.cookMinutes ?? raw.cook_minutes ?? raw.cookingMinutes);
  const servingsRaw = numberOrNull(raw.servings ?? raw.portions);
  const servings = servingsRaw !== null && servingsRaw > 0 ? Math.max(1, Math.min(12, Math.round(servingsRaw))) : 2;
  const sourceRaw = cleanString(raw.source, 40);
  const source = sourceRaw && SOURCES.has(sourceRaw as DishSource) ? (sourceRaw as DishSource) : fallback.source ?? "manual";
  return {
    name: cleanString(raw.name ?? raw.title, 220) ?? fallback.name ?? "Neues Rezept",
    description: cleanString(raw.description, 1_000) ?? "",
    servings,
    prepMinutes,
    cookMinutes,
    effort: normalizeEffort(raw.effort, prepMinutes, cookMinutes),
    tags: normalizeTags(raw.tags),
    source,
    sourceUrl: cleanString(raw.sourceUrl, 1_000) ?? fallback.sourceUrl ?? null,
    sourceAuthor: cleanString(raw.sourceAuthor, 300) ?? fallback.sourceAuthor ?? null,
    ingredients: normalizeIngredients(raw.ingredients),
    steps: normalizeSteps(raw.steps),
  };
}

const RECIPE_SYSTEM = `Du verwandelst Rezeptmaterial aus Links, Bildunterschriften, Webseiten oder Screenshots in ein strukturiertes deutsches Familienrezept.
Antworte ausschließlich mit einem gültigen JSON-Objekt, ohne Markdown und ohne Erklärtext.

Schema:
{
  "name": string,
  "description": string,
  "servings": number,
  "prepMinutes": number | null,
  "cookMinutes": number | null,
  "effort": "quick" | "normal" | "weekend",
  "tags": string[],
  "sourceAuthor": string | null,
  "ingredients": [
    {"quantity": number | null, "unit": string | null, "name": string, "display": string | null, "category": "Gemüse" | "Milchprodukte" | "Fleisch & Fisch" | "Vorrat" | "Sonstiges", "optional": boolean}
  ],
  "steps": [
    {"id": string, "order": number, "track": string, "title": string, "instruction": string, "parallelHint": string | null, "ingredients": string[], "timerSeconds": number | null, "timerLabel": string | null, "startMinute": number | null, "durationMinute": number | null}
  ]
}

Regeln:
- Schreibe alle Texte auf Deutsch, kurz und küchentauglich.
- Mengen exakt übernehmen. quantity ist immer eine Zahl oder null, unit zum Beispiel g, ml, EL, TL, Stk oder null.
- Wenn keine Menge erkennbar ist, quantity und unit auf null setzen und display als vernünftigen Text formulieren.
- servings ist 2, wenn nichts angegeben ist.
- steps sind für einen geführten Kochmodus gedacht. Zerlege die Arbeit in klare parallele Spuren wie Vorbereitung, Topf, Pfanne, Ofen und Finish.
- Wenn zwei Arbeiten gleichzeitig laufen können, setze startMinute und durationMinute so, dass sie sich sinnvoll überlappen. Beispiel: Wasser und Pasta im Topf ab Minute 0, Hähnchen in der Pfanne ab Minute 2.
- parallelHint erklärt kurz, womit dieser Schritt parallel läuft, sonst null.
- timerSeconds nur für echte Warte- oder Garzeiten, mit kurzem timerLabel wie Pasta oder Hähnchen.
- ingredients in einem Schritt enthalten nur die Namen der dort verwendeten Zutaten.
- Erfinde keine exakten Mengen, wenn die Quelle sie nicht nennt. Bei sichtbarem Rezepttext auf einem Screenshot transkribiere ihn zuerst gedanklich und strukturiere ihn dann.`;

export interface RecipeLlmInput {
  text?: string;
  imageDataUrl?: string;
  sourceUrl?: string | null;
  sourceKind?: DishSource;
  sourceAuthor?: string | null;
  fallbackName?: string;
}

export interface RecipeLlmEnv {
  llm?: Llm | null;
  fetchFn?: typeof fetch;
  vision?: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
  };
}

function llmUserText(input: RecipeLlmInput): string {
  const meta = [
    input.sourceUrl ? `Quelle: ${input.sourceUrl}` : null,
    input.sourceAuthor ? `Autor: ${input.sourceAuthor}` : null,
  ]
    .filter(Boolean)
    .join("\n");
  return `${meta ? `${meta}\n\n` : ""}Rezeptmaterial:\n${input.text ?? ""}`.slice(0, 16_000);
}

function visionContentText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  return content
    .map((part) => {
      const obj = asRecord(part);
      return obj?.type === "text" && typeof obj.text === "string" ? obj.text : "";
    })
    .join("");
}

async function extractRecipeFromImage(input: RecipeLlmInput, env: RecipeLlmEnv): Promise<CreateDishRequest> {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(input.imageDataUrl ?? "");
  if (!match) throw new Error("Das Bildformat ist ungültig.");
  const baseUrl = (env.vision?.baseUrl ?? process.env.LLM_BASE_URL)?.trim().replace(/\/+$/, "");
  const apiKey = (env.vision?.apiKey ?? process.env.LLM_API_KEY)?.trim();
  const model = (env.vision?.model ?? process.env.LLM_MODEL_VISION ?? process.env.LLM_MODEL_CHAT)?.trim();
  if (!baseUrl || !apiKey || !model) throw new Error("Die Bilderkennung ist nicht eingerichtet.");
  const fetchFn = env.fetchFn ?? fetch;
  const res = await fetchFn(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: RECIPE_SYSTEM },
        {
          role: "user",
          content: [
            { type: "text", text: "Lies das Rezept auf diesem Bild und strukturiere es." },
            { type: "image_url", image_url: { url: input.imageDataUrl } },
          ],
        },
      ],
      response_format: { type: "json_object" },
    }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) throw new Error(`Vision-Fehler ${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
  const text = visionContentText(data.choices?.[0]?.message?.content);
  if (!text) throw new Error("Die Bilderkennung hat keine Antwort geliefert.");
  return sanitizeExtractedRecipe(parseJsonObject(text), {
    name: input.fallbackName,
    source: input.sourceKind,
    sourceUrl: input.sourceUrl ?? null,
    sourceAuthor: input.sourceAuthor ?? null,
  });
}

/** Extracts a sanitized recipe from text/caption/HTML-derived text or a data-url image. */
export async function extractRecipeWithLlm(input: RecipeLlmInput, env: RecipeLlmEnv): Promise<CreateDishRequest> {
  if (input.imageDataUrl) return extractRecipeFromImage(input, env);
  const text = cleanMultiline(input.text, 15_000);
  if (!text) throw new Error("Es gibt keinen Rezepttext zum Lesen.");
  const llm = env.llm ?? null;
  const model = llm?.models.fast ?? llm?.models.chat;
  if (!llm || !model) throw new Error("Die Rezepterkennung ist nicht eingerichtet.");
  const messages: LlmMessage[] = [
    { role: "system", content: RECIPE_SYSTEM },
    { role: "user", content: llmUserText({ ...input, text }) },
  ];
  const raw = await llm.json(model, messages, { timeoutMs: 20_000 });
  return sanitizeExtractedRecipe(parseJsonObject(raw), {
    name: input.fallbackName,
    source: input.sourceKind,
    sourceUrl: input.sourceUrl ?? null,
    sourceAuthor: input.sourceAuthor ?? null,
  });
}

// ---- SQLite row mapping ------------------------------------------------------------

function normalizeName(s: string): string {
  return s.normalize("NFKC").toLocaleLowerCase("de-DE").trim().replace(/\s+/g, " ");
}

function tableExists(db: Db, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function tableColumns(db: Db, table: string): Set<string> {
  if (!tableExists(db, table)) return new Set();
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function insertDynamic(db: Db, table: string, values: Record<string, unknown>): void {
  const cols = tableColumns(db, table);
  const keys = Object.keys(values).filter((k) => cols.has(k));
  if (!keys.length) return;
  db.prepare(
    `INSERT INTO ${quoteIdent(table)} (${keys.map(quoteIdent).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
  ).run(...keys.map((k) => values[k]));
}

function updateDynamic(db: Db, table: string, values: Record<string, unknown>, where: string, params: unknown[]): void {
  const cols = tableColumns(db, table);
  const keys = Object.keys(values).filter((k) => cols.has(k));
  if (!keys.length) return;
  db.prepare(`UPDATE ${quoteIdent(table)} SET ${keys.map((k) => `${quoteIdent(k)} = ?`).join(", ")} WHERE ${where}`).run(
    ...keys.map((k) => values[k]),
    ...params,
  );
}

function parseTags(row: JsonRecord): string[] {
  return jsonArray(row.tagsJson ?? row.tags)
    .map((t) => cleanString(t, 40))
    .filter((t): t is string => Boolean(t));
}

function dishIngredients(db: Db, dishId: string, row?: JsonRecord): DishIngredient[] {
  if (tableExists(db, "dish_ingredients")) {
    const rows = db.prepare("SELECT * FROM dish_ingredients WHERE dishId = ? ORDER BY position ASC, rowid ASC").all(dishId) as JsonRecord[];
    return rows.map((r, index) => {
      const quantity = numberOrNull(r.quantity);
      const unit = cleanString(r.unit, 30);
      const name = cleanString(r.name, 160) ?? "Zutat";
      return {
        position: typeof r.position === "number" ? r.position : index,
        name,
        quantity,
        unit,
        display: cleanString(r.display, 220) ?? ([quantity !== null ? String(quantity).replace(".", ",") : null, unit].filter(Boolean).join(" ") || null),
        category: cleanString(r.category, 80) ?? "Sonstiges",
        ...(r.optional === 1 || r.optional === true ? { optional: true } : {}),
      };
    });
  }
  return normalizeIngredients(jsonArray(row?.ingredientsJson)).map((ingredient, position) => ({ ...ingredient, position }));
}

function dishRatings(db: Db, dishId: string): DishRating[] {
  if (!tableExists(db, "dish_ratings")) return [];
  const rows = db.prepare("SELECT * FROM dish_ratings WHERE dishId = ?").all(dishId) as JsonRecord[];
  return rows
    .map((r) => ({
      personId: cleanString(r.personId, 100) ?? "",
      rating: Math.max(1, Math.min(5, Math.round(numberOrNull(r.rating) ?? 0))),
      note: cleanString(r.note, 500),
      updatedAt: cleanString(r.updatedAt, 80) ?? "",
    }))
    .filter((r) => r.personId && r.rating > 0);
}

function rowToDish(db: Db, row: JsonRecord): Dish {
  const id = cleanString(row.id, 100) ?? "";
  const sourceRaw = cleanString(row.source, 40);
  const effortRaw = cleanString(row.effort, 40);
  const prepMinutes = minuteOrNull(row.prepMinutes);
  const cookMinutes = minuteOrNull(row.cookMinutes);
  return {
    id,
    name: cleanString(row.name, 220) ?? "Rezept",
    description: cleanString(row.description, 1_000) ?? "",
    tags: parseTags(row),
    effort: effortRaw && EFFORTS.has(effortRaw as DishEffort) ? (effortRaw as DishEffort) : "normal",
    prepMinutes,
    cookMinutes,
    servings: Math.max(1, Math.min(12, Math.round(numberOrNull(row.servings) ?? 2))),
    source: sourceRaw && SOURCES.has(sourceRaw as DishSource) ? (sourceRaw as DishSource) : "manual",
    sourceUrl: cleanString(row.sourceUrl, 1_000),
    sourceAuthor: cleanString(row.sourceAuthor, 300),
    favorite: row.favorite === 1 || row.favorite === true,
    timesCooked: Math.max(0, Math.round(numberOrNull(row.timesCooked) ?? 0)),
    lastCookedAt: cleanString(row.lastCookedAt, 80),
    notes: cleanString(row.notes, 2_000),
    ingredients: dishIngredients(db, id, row),
    steps: normalizeSteps(jsonArray(row.stepsJson ?? row.steps)),
    ratings: dishRatings(db, id),
    createdBy: cleanString(row.createdBy, 100) ?? "",
    createdAt: cleanString(row.createdAt, 80) ?? "",
    updatedAt: cleanString(row.updatedAt, 80) ?? "",
  };
}

function activeDishClause(db: Db): string {
  return tableColumns(db, "dishes").has("archivedAt") ? " AND archivedAt IS NULL" : "";
}

function dishRow(db: Db, id: string): JsonRecord | undefined {
  if (!tableExists(db, "dishes")) return undefined;
  return db.prepare(`SELECT * FROM dishes WHERE id = ?${activeDishClause(db)}`).get(id) as JsonRecord | undefined;
}

function insertDishIngredients(db: Db, dishId: string, ingredients: Omit<DishIngredient, "position">[]): void {
  if (!tableExists(db, "dish_ingredients")) return;
  db.prepare("DELETE FROM dish_ingredients WHERE dishId = ?").run(dishId);
  ingredients.forEach((ingredient, position) => {
    insertDynamic(db, "dish_ingredients", {
      id: randomId(),
      dishId,
      position,
      name: ingredient.name,
      normalizedName: normalizeName(ingredient.name),
      quantity: ingredient.quantity,
      unit: ingredient.unit,
      display: ingredient.display,
      category: ingredient.category,
      optional: ingredient.optional === true ? 1 : 0,
    });
  });
}

function dishValues(recipe: CreateDishRequest, personId: string, nowIso: string, existing?: JsonRecord): Record<string, unknown> {
  const existingFavorite = existing?.favorite === 1 || existing?.favorite === true;
  return {
    name: recipe.name,
    normalizedName: normalizeName(recipe.name),
    description: recipe.description ?? "",
    tags: JSON.stringify(recipe.tags ?? []),
    tagsJson: JSON.stringify(recipe.tags ?? []),
    effort: recipe.effort ?? "normal",
    prepMinutes: recipe.prepMinutes ?? null,
    cookMinutes: recipe.cookMinutes ?? null,
    servings: recipe.servings ?? 2,
    source: recipe.source ?? "manual",
    sourceUrl: recipe.sourceUrl ?? null,
    sourceAuthor: recipe.sourceAuthor ?? null,
    favorite: recipe.favorite === true || (recipe.favorite === undefined && existingFavorite) ? 1 : 0,
    notes: recipe.notes ?? null,
    steps: JSON.stringify(recipe.steps ?? []),
    stepsJson: JSON.stringify(recipe.steps ?? []),
    createdBy: existing ? (existing.createdBy ?? personId) : personId,
    createdAt: existing ? (existing.createdAt ?? nowIso) : nowIso,
    updatedAt: nowIso,
  };
}

/** Inserts or updates a dish by source URL/name and replaces its ingredient rows transactionally. */
export function upsertRecipeDish(db: Db, recipe: CreateDishRequest, personId: string, nowIso: string): Dish {
  if (!tableExists(db, "dishes")) throw new Error("Die Gerichte-Tabelle ist noch nicht eingerichtet.");
  const cols = tableColumns(db, "dishes");
  let existing: JsonRecord | undefined;
  if (recipe.sourceUrl && cols.has("sourceUrl")) {
    existing = db
      .prepare(`SELECT * FROM dishes WHERE sourceUrl = ?${activeDishClause(db)} ORDER BY updatedAt DESC LIMIT 1`)
      .get(recipe.sourceUrl) as JsonRecord | undefined;
  }
  if (!existing) {
    if (cols.has("normalizedName")) {
      existing = db
        .prepare(`SELECT * FROM dishes WHERE normalizedName = ?${activeDishClause(db)} ORDER BY updatedAt DESC LIMIT 1`)
        .get(normalizeName(recipe.name)) as JsonRecord | undefined;
    } else {
      existing = db.prepare("SELECT * FROM dishes WHERE lower(name) = lower(?) ORDER BY updatedAt DESC LIMIT 1").get(recipe.name) as JsonRecord | undefined;
    }
  }
  const id = cleanString(existing?.id, 100) ?? randomId();
  const values = dishValues(recipe, personId, nowIso, existing);
  const tx = db.transaction(() => {
    if (existing) {
      const updates = { ...values };
      delete updates.createdBy;
      delete updates.createdAt;
      updateDynamic(db, "dishes", updates, "id = ?", [id]);
    } else {
      insertDynamic(db, "dishes", { id, ...values, favorite: recipe.favorite === true ? 1 : 0 });
    }
    insertDishIngredients(db, id, recipe.ingredients ?? []);
  });
  tx();
  const row = dishRow(db, id);
  if (!row) throw new Error("Das Gericht konnte nicht gespeichert werden.");
  return rowToDish(db, row);
}

// ---- alternatives -------------------------------------------------------------------

function optionFromDish(dish: Dish, why: string): SlotAlternativeOption {
  return {
    dishId: dish.id,
    name: dish.name,
    why,
    effort: dish.effort,
    prepMinutes: dish.prepMinutes,
    cookMinutes: dish.cookMinutes,
    tags: dish.tags,
    ingredients: dish.ingredients.map(({ position: _position, ...ingredient }) => ingredient),
    saved: true,
  };
}

function allDishes(db: Db): Dish[] {
  if (!tableExists(db, "dishes")) return [];
  const rows = db.prepare(`SELECT * FROM dishes WHERE 1 = 1${activeDishClause(db)} ORDER BY updatedAt DESC LIMIT 300`).all() as JsonRecord[];
  return rows.map((row) => rowToDish(db, row));
}

function dishScore(dish: Dish, nowMs: number): number {
  let score = 0;
  if (dish.favorite) score += 100;
  if (!dish.lastCookedAt) score += 45;
  else {
    const ageDays = Math.max(0, (nowMs - Date.parse(dish.lastCookedAt)) / 86_400_000);
    score += Math.min(35, ageDays / 2);
  }
  if (dish.effort === "quick") score += 15;
  else if (dish.effort === "normal") score += 5;
  const total = (dish.prepMinutes ?? 0) + (dish.cookMinutes ?? 0);
  if (total > 0 && total <= 35) score += 10;
  score += Math.min(10, dish.timesCooked);
  return score;
}

function dishWhy(dish: Dish): string {
  if (dish.favorite && !dish.lastCookedAt) return "Favorit im Haus und noch nicht als Gericht gekocht.";
  if (dish.favorite) return "Favorit im Haus und zuletzt nicht sehr oft geplant.";
  if (!dish.lastCookedAt) return "Schon in eurer Sammlung und wurde noch nicht gekocht.";
  return "Passt in die Woche und war zuletzt nicht im Plan.";
}

const FALLBACK_OPTIONS: SlotAlternativeOption[] = [
  {
    dishId: null,
    name: "Schnelle Gemüsepfanne mit Reis",
    why: "Schnell, flexibel und gut für Reste aus dem Kühlschrank.",
    effort: "quick",
    prepMinutes: 10,
    cookMinutes: 15,
    tags: ["schnell", "veggie", "reste"],
    ingredients: [
      { quantity: 300, unit: "g", name: "Gemüse", display: "300 g Gemüse", category: "Gemüse" },
      { quantity: 150, unit: "g", name: "Reis", display: "150 g Reis", category: "Vorrat" },
    ],
    saved: false,
  },
  {
    dishId: null,
    name: "Ofengemüse mit Feta",
    why: "Wenig aktive Arbeit, der Ofen übernimmt den Rest.",
    effort: "normal",
    prepMinutes: 10,
    cookMinutes: 30,
    tags: ["veggie", "ofen"],
    ingredients: [
      { quantity: 600, unit: "g", name: "Ofengemüse", display: "600 g Ofengemüse", category: "Gemüse" },
      { quantity: 150, unit: "g", name: "Feta", display: "150 g Feta", category: "Milchprodukte" },
    ],
    saved: false,
  },
  {
    dishId: null,
    name: "Rote Linsen mit Joghurt",
    why: "Preiswert, sättigend und fast komplett aus dem Vorrat.",
    effort: "quick",
    prepMinutes: 5,
    cookMinutes: 20,
    tags: ["schnell", "vorrat", "veggie"],
    ingredients: [
      { quantity: 250, unit: "g", name: "Rote Linsen", display: "250 g Rote Linsen", category: "Vorrat" },
      { quantity: 150, unit: "g", name: "Joghurt", display: "150 g Joghurt", category: "Milchprodukte" },
    ],
    saved: false,
  },
];

function normalizeAlternative(value: unknown): SlotAlternativeOption | null {
  const obj = asRecord(value);
  if (!obj) return null;
  const name = cleanString(obj.name, 180);
  if (!name) return null;
  const prepMinutes = minuteOrNull(obj.prepMinutes);
  const cookMinutes = minuteOrNull(obj.cookMinutes);
  return {
    dishId: null,
    name,
    why: cleanString(obj.why, 300) ?? "Frischer Vorschlag von Reyhan.",
    effort: normalizeEffort(obj.effort, prepMinutes, cookMinutes),
    prepMinutes,
    cookMinutes,
    tags: normalizeTags(obj.tags),
    ingredients: normalizeIngredients(obj.ingredients),
    saved: false,
  };
}

function foodPrefs(db: Db): string[] {
  if (!tableExists(db, "household_food_prefs")) return [];
  const rows = db.prepare("SELECT text FROM household_food_prefs ORDER BY createdAt ASC LIMIT 30").all() as { text?: unknown }[];
  return rows.map((r) => cleanString(r.text, 200)).filter((r): r is string => Boolean(r));
}

async function llmAlternatives(
  llm: Llm | null,
  context: { slotTitle: string; date: string | null; planned: string[]; library: string[]; prefs: string[] },
): Promise<SlotAlternativeOption[]> {
  const model = llm?.models.fast ?? llm?.models.chat;
  if (!llm || !model) return [];
  const prompt = `Schlage 2 konkrete, abwechslungsreiche Alternativen für diesen Essensslot vor.
Slot: ${context.slotTitle}${context.date ? ` am ${context.date}` : ""}
Bereits geplant: ${context.planned.join(", ") || "nichts"}
Vorhandene Gerichte im Haushalt: ${context.library.join(", ") || "keine"}
Haushaltsregeln und Vetos: ${context.prefs.join("; ") || "keine"}

Antworte nur als JSON: {"options":[{...}]}. Jede Option hat name, why, effort ("quick"|"normal"|"weekend"), prepMinutes, cookMinutes, tags und ingredients als [{"quantity":number|null,"unit":string|null,"name":string,"display":string|null,"category":"Gemüse"|"Milchprodukte"|"Fleisch & Fisch"|"Vorrat"|"Sonstiges"}]. Berücksichtige Vetos strikt. Keine Gerichte, die schon geplant sind.`;
  try {
    const raw = await llm.json(model, [
      { role: "system", content: "Du bist Reyhan, eine praktische deutsche Essensplanerin. Antworte nur mit gültigem JSON." },
      { role: "user", content: prompt },
    ]);
    const parsed = parseJsonObject(raw);
    return (Array.isArray(parsed.options) ? parsed.options : []).map(normalizeAlternative).filter((o): o is SlotAlternativeOption => Boolean(o));
  } catch {
    return [];
  }
}

/** Builds exactly three varied alternatives, deterministic library-first when the LLM is unavailable. */
export async function buildSlotAlternatives(db: Db, planId: string, slotId: string, llm: Llm | null, nowMs = Date.now()): Promise<SlotAlternativeOption[]> {
  if (!tableExists(db, "meal_slots")) return [];
  const slots = db.prepare("SELECT * FROM meal_slots WHERE planId = ?").all(planId) as JsonRecord[];
  const slot = slots.find((s) => s.id === slotId);
  const plannedIds = new Set(slots.map((s) => cleanString(s.dishId, 100)).filter((s): s is string => Boolean(s)));
  const plannedNames = new Set(slots.map((s) => cleanString(s.title, 200)?.toLowerCase()).filter((s): s is string => Boolean(s)));
  const dishes = allDishes(db).filter((dish) => !plannedIds.has(dish.id) && !plannedNames.has(dish.name.toLowerCase()));
  const library = dishes
    .sort((a, b) => dishScore(b, nowMs) - dishScore(a, nowMs) || a.name.localeCompare(b.name, "de"))
    .map((dish) => optionFromDish(dish, dishWhy(dish)));
  const suggestions = await llmAlternatives(llm, {
    slotTitle: cleanString(slot?.title, 200) ?? "Abendessen",
    date: cleanString(slot?.date, 30),
    planned: [...plannedNames],
    library: dishes.map((d) => d.name).slice(0, 30),
    prefs: foodPrefs(db),
  });

  const out: SlotAlternativeOption[] = [];
  const used = new Set<string>();
  const push = (option: SlotAlternativeOption | undefined): void => {
    if (!option || out.length >= 3) return;
    const key = option.name.toLowerCase();
    if (used.has(key) || plannedNames.has(key)) return;
    used.add(key);
    out.push(option);
  };

  push(library[0]);
  push(library[1]);
  push(suggestions[0]);
  if (out.length < 3) push(suggestions[1]);
  for (const option of library.slice(2)) push(option);
  for (const option of FALLBACK_OPTIONS) push(option);
  let index = 1;
  while (out.length < 3) {
    push({ ...FALLBACK_OPTIONS[0]!, name: `Schnelle Restepfanne ${index}`, dishId: null, saved: false });
    index++;
  }
  return out.slice(0, 3);
}

// ---- routes ---------------------------------------------------------------------------

async function readJson(c: Context<AppEnv>): Promise<JsonRecord | null> {
  try {
    const body = await c.req.json();
    return asRecord(body);
  } catch {
    return null;
  }
}

function fail(c: Context<AppEnv>, status: 400 | 404 | 413 | 500 | 502 | 503, message: string) {
  return c.json({ error: message }, status);
}

function publicBase(c: Context<AppEnv>): string {
  const env = process.env.PUBLIC_URL?.trim();
  if (env) return env.replace(/\/+$/, "");
  return new URL(c.req.url).origin;
}

function saveGeneratedRecipeToDish(db: Db, dishId: string, generated: CreateDishRequest, nowIso: string): Dish | null {
  const row = dishRow(db, dishId);
  if (!row) return null;
  const existingCount = tableExists(db, "dish_ingredients")
    ? ((db.prepare("SELECT COUNT(*) AS count FROM dish_ingredients WHERE dishId = ?").get(dishId) as { count: number }).count ?? 0)
    : 0;
  const tx = db.transaction(() => {
    updateDynamic(
      db,
      "dishes",
      {
        steps: JSON.stringify(generated.steps ?? []),
        stepsJson: JSON.stringify(generated.steps ?? []),
        prepMinutes: minuteOrNull(row.prepMinutes) ?? generated.prepMinutes ?? null,
        cookMinutes: minuteOrNull(row.cookMinutes) ?? generated.cookMinutes ?? null,
        updatedAt: nowIso,
      },
      "id = ?",
      [dishId],
    );
    if (existingCount === 0 && generated.ingredients?.length) insertDishIngredients(db, dishId, generated.ingredients);
  });
  tx();
  const updated = dishRow(db, dishId);
  return updated ? rowToDish(db, updated) : null;
}

export const registerRecipeImport: RegisterFeature = (app, deps) => {
  const { db, llm, now } = deps;

  app.post("/api/reyhan/import-recipe", async (c) => {
    const body = await readJson(c);
    if (!body) return fail(c, 400, "Ungültige Anfrage.");
    const url = cleanString(body.url, 2_000);
    const pastedText = cleanMultiline(body.text, 15_000);
    const rawImageDataUrl = typeof body.imageDataUrl === "string" ? body.imageDataUrl.trim() : null;
    if (rawImageDataUrl && rawImageDataUrl.length > 12 * 1024 * 1024) {
      return fail(c, 413, "Das Bild ist zu groß.");
    }
    const imageDataUrl = rawImageDataUrl && rawImageDataUrl.length ? rawImageDataUrl : null;
    const save = body.save === true;
    if (!url && !pastedText && !imageDataUrl) {
      return fail(c, 400, "Bitte einen Link, Text oder ein Bild senden.");
    }

    let text = pastedText ?? "";
    let kind: DishSource = url ? "url" : imageDataUrl && !pastedText ? "manual" : "manual";
    let sourceUrl: string | null = null;
    let sourceAuthor: string | null = null;
    let fallbackName: string | undefined;

    if (url) {
      const extracted = await extractSourceFromUrl(url, { fetchFn: fetch });
      if (!extracted.ok) {
        const response: ImportRecipeResponse = { needsFallback: true, fallbackReason: extracted.fallbackReason };
        return c.json(response);
      }
      kind = extracted.kind;
      sourceUrl = extracted.finalUrl;
      sourceAuthor = extracted.author;
      fallbackName = extracted.title ?? undefined;
      text = [pastedText, extracted.text].filter(Boolean).join("\n\n");
    }

    if (!text && !imageDataUrl) {
      const response: ImportRecipeResponse = {
        needsFallback: true,
        fallbackReason: "Es wurde kein Rezepttext gefunden. Füge die Beschreibung oder einen Screenshot ein.",
      };
      return c.json(response);
    }

    let recipe: CreateDishRequest;
    try {
      recipe = await extractRecipeWithLlm(
        {
          text,
          ...(imageDataUrl ? { imageDataUrl } : {}),
          sourceUrl,
          sourceKind: kind,
          sourceAuthor,
          ...(fallbackName ? { fallbackName } : {}),
        },
        { llm, fetchFn: fetch },
      );
    } catch {
      return fail(c, 502, "Das Rezept konnte gerade nicht erkannt werden.");
    }

    if (!save) return c.json<ImportRecipeResponse>({ preview: recipe });
    if (!tableExists(db, "dishes")) return fail(c, 503, "Die Gerichte sind noch nicht eingerichtet.");
    try {
      const dish = upsertRecipeDish(db, recipe, c.get("person").id, now().toISOString());
      return c.json<ImportRecipeResponse>({ dish });
    } catch {
      return fail(c, 500, "Das Gericht konnte nicht gespeichert werden.");
    }
  });

  app.post("/api/reyhan/dishes/:dishId/steps", async (c) => {
    if (!tableExists(db, "dishes")) return fail(c, 404, "Gericht nicht gefunden.");
    const dishId = c.req.param("dishId");
    const row = dishRow(db, dishId);
    if (!row) return fail(c, 404, "Gericht nicht gefunden.");
    const dish = rowToDish(db, row);
    if (dish.steps.length) return c.json(dish);
    const dishCols = tableColumns(db, "dishes");
    if (!dishCols.has("stepsJson") && !dishCols.has("steps")) return fail(c, 503, "Rezeptschritte sind noch nicht eingerichtet.");

    const ingredients = dish.ingredients
      .map((i) => [i.quantity !== null ? String(i.quantity) : null, i.unit, i.name].filter(Boolean).join(" "))
      .join("\n");
    const material = `Rezeptname: ${dish.name}\nBeschreibung: ${dish.description || "keine"}\nNotizen: ${dish.notes || "keine"}\nZutaten:\n${ingredients || "keine gespeichert"}\n\nErzeuge passende Zutaten, falls keine gespeichert sind, und einen vollständigen parallelen Kochablauf.`;
    try {
      const generated = await extractRecipeWithLlm(
        {
          text: material,
          sourceKind: dish.source,
          sourceUrl: dish.sourceUrl,
          sourceAuthor: dish.sourceAuthor,
          fallbackName: dish.name,
        },
        { llm, fetchFn: fetch },
      );
      if (!generated.steps?.length) return fail(c, 502, "Reyhan konnte keine Kochschritte erzeugen.");
      generated.name = dish.name;
      const updated = saveGeneratedRecipeToDish(db, dishId, generated, now().toISOString());
      if (!updated) return fail(c, 500, "Die Schritte konnten nicht gespeichert werden.");
      return c.json(updated);
    } catch {
      return fail(c, 502, "Reyhan konnte keine Kochschritte erzeugen.");
    }
  });

  app.post("/api/reyhan/plans/:planId/slots/:slotId/alternatives", async (c) => {
    if (!tableExists(db, "meal_plans") || !tableExists(db, "meal_slots")) return fail(c, 404, "Plan nicht gefunden.");
    const planId = c.req.param("planId");
    const slotId = c.req.param("slotId");
    const plan = db.prepare("SELECT id FROM meal_plans WHERE id = ?").get(planId) as { id?: string } | undefined;
    if (!plan) return fail(c, 404, "Plan nicht gefunden.");
    const slot = db.prepare("SELECT id FROM meal_slots WHERE id = ? AND planId = ?").get(slotId, planId) as { id?: string } | undefined;
    if (!slot) return fail(c, 404, "Slot nicht gefunden.");
    const options = await buildSlotAlternatives(db, planId, slotId, llm, now().getTime());
    return c.json({ options });
  });

  app.get("/api/reyhan/shortcuts/timer.shortcut", async (c) => {
    try {
      const bytes = await buildTimerShortcut();
      return c.body(new Uint8Array(bytes), 200, {
        "content-type": "application/octet-stream",
        "content-disposition": 'attachment; filename="Yaren Timer.shortcut"',
      });
    } catch {
      return fail(c, 500, "Der Kurzbefehl konnte nicht erzeugt werden.");
    }
  });

  app.get("/api/reyhan/shortcuts/share-recipe.shortcut", async (c) => {
    try {
      const bytes = await buildShareRecipeShortcut(publicBase(c));
      return c.body(new Uint8Array(bytes), 200, {
        "content-type": "application/octet-stream",
        "content-disposition": 'attachment; filename="An Reyhan senden.shortcut"',
      });
    } catch {
      return fail(c, 500, "Der Kurzbefehl konnte nicht erzeugt werden.");
    }
  });
};
