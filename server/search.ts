// Web search and page fetch for Sümbül. No API key: DuckDuckGo's HTML endpoint plus plain fetch.
// Everything here is injectable (`fetchFn`) so tests never touch the network.

import { execFile } from "node:child_process";
import { isIP } from "node:net";
import type { ResearchSource } from "../shared/types";

export type FetchFn = typeof fetch;

export interface SearchApi {
  webSearch(query: string): Promise<ResearchSource[]>;
  fetchPage(url: string): Promise<string>;
}

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const SEARCH_URL = "https://html.duckduckgo.com/html/?q=";
const BRAVE_URL = "https://search.brave.com/search?source=web&q=";
const MAX_RESULTS = 6;
const SEARCH_TIMEOUT_MS = 8_000;
const PAGE_TIMEOUT_MS = 6_000;
const PAGE_MAX_CHARS = 8_000;
const PAGE_MAX_BYTES = 1_500_000;
const MAX_REDIRECTS = 4;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  szlig: "ß",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  laquo: "«",
  raquo: "»",
  bdquo: "„",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  euro: "€",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
  });
}

function textOf(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

/** DuckDuckGo sometimes wraps targets as //duckduckgo.com/l/?uddg=<encoded>; unwrap those. */
function resolveHref(href: string): string | null {
  const raw = decodeEntities(href.trim());
  try {
    const u = new URL(raw, "https://duckduckgo.com");
    if (u.hostname.endsWith("duckduckgo.com") && u.pathname === "/l/") {
      const target = u.searchParams.get("uddg");
      return target ? new URL(target).toString() : null;
    }
    if (u.hostname.endsWith("duckduckgo.com")) return null; // ads (y.js) and internal links
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Pure parser for DuckDuckGo's HTML result page. Exported for tests. */
export function parseDuckDuckGo(html: string): ResearchSource[] {
  const out: ResearchSource[] = [];
  const seen = new Set<string>();
  const anchors = [...html.matchAll(/<a\b[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*>/g)];
  for (let i = 0; i < anchors.length && out.length < MAX_RESULTS; i++) {
    const a = anchors[i]!;
    const start = a.index!;
    const end = anchors[i + 1]?.index ?? html.length;
    const block = html.slice(start, end);
    const href = a[0].match(/\bhref="([^"]*)"/)?.[1];
    const url = href ? resolveHref(href) : null;
    if (!url || seen.has(url)) continue;
    const title = textOf(block.slice(a[0].length).split("</a>")[0] ?? "");
    const snippetMatch = block.match(/<(?:a|td|div)\b[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|td|div)>/);
    const snippet = snippetMatch ? textOf(snippetMatch[1]!) : "";
    if (!title) continue;
    seen.add(url);
    out.push({ title, url, snippet });
  }
  return out;
}

/** Pure parser for Brave Search's HTML result page (the fallback when DuckDuckGo blocks us). Exported for tests.
 *  Brave uses generated class names, so this only relies on the stable ones: data-type="web", search-snippet-title, content. */
export function parseBrave(html: string): ResearchSource[] {
  const out: ResearchSource[] = [];
  const seen = new Set<string>();
  for (const block of html.split(/data-type="web"/).slice(1)) {
    if (out.length >= MAX_RESULTS) break;
    const href = block.match(/<a\b[^>]*\bhref="(https?:\/\/[^"]+)"/)?.[1];
    const titleMatch = block.match(/<div\b[^>]*class="[^"]*\bsearch-snippet-title\b[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    if (!href || !titleMatch) continue;
    let url: string;
    try {
      url = new URL(decodeEntities(href)).toString();
    } catch {
      continue;
    }
    const title = textOf(titleMatch[1]!);
    if (!title || seen.has(url) || /(^|\.)brave\.com$/.test(new URL(url).hostname)) continue; // Brave's own promos
    const content = block.match(/<div\b[^>]*class="content\b[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
    // Brave prefixes the age ("vor 2 Wochen -") in its own span.
    const qa = block.match(/inline-qa-question[\s\S]*?<p>([\s\S]*?)<\/p>/)?.[1] ?? ""; // forum threads carry their text here
    const snippet = textOf(content.replace(/<span\b[^>]*class="t-secondary"[^>]*>[\s\S]*?<\/span>/, "") || qa).slice(0, 300);
    seen.add(url);
    out.push({ title, url, snippet });
  }
  return out;
}

async function timedFetch(fetchFn: FetchFn, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  return fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

async function searchEngine(
  fetchFn: FetchFn,
  name: string,
  url: string,
  parse: (html: string) => ResearchSource[],
  blocked: RegExp,
): Promise<ResearchSource[]> {
  const res = await timedFetch(
    fetchFn,
    url,
    { headers: { "user-agent": UA, "accept-language": "de-DE,de;q=0.9,en;q=0.6", accept: "text/html" } },
    SEARCH_TIMEOUT_MS,
  );
  if (!res.ok && res.status !== 202) throw new Error(`${name} hat mit ${res.status} geantwortet.`);
  const html = await res.text();
  const results = parse(html);
  if (!results.length && blocked.test(html)) throw new Error(`${name} blockiert gerade automatische Anfragen.`);
  return results;
}

/** DuckDuckGo's HTML endpoint first; Brave Search's result page when DuckDuckGo blocks, fails or finds nothing.
 *  Throws (German message) only when both fail; an empty array means both answered with no hits. */
export async function webSearch(query: string, fetchFn: FetchFn = fetch): Promise<ResearchSource[]> {
  const q = query.trim();
  if (!q) throw new Error("Die Suchanfrage ist leer.");
  const enc = encodeURIComponent(q);
  let ddgError: string | null = null;
  try {
    const results = await searchEngine(fetchFn, "DuckDuckGo", SEARCH_URL + enc, parseDuckDuckGo, /anomaly|captcha|unusual traffic/i);
    if (results.length) return results;
  } catch (e) {
    ddgError = e instanceof Error ? e.message : "DuckDuckGo hat nicht geantwortet.";
  }
  try {
    const results = await searchEngine(fetchFn, "Brave", BRAVE_URL + enc, parseBrave, /captcha|unusual traffic|rate limit/i);
    if (results.length || !ddgError) return results;
  } catch (e) {
    const braveError = e instanceof Error ? e.message : "Brave hat nicht geantwortet.";
    throw new Error(ddgError ? `${ddgError} ${braveError}` : braveError);
  }
  throw new Error(ddgError ?? "Keine Suchmaschine hat geantwortet.");
}

/** Hostnames a model-chosen URL must never reach: loopback, LAN, link-local, *.local, *.internal. */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan")) {
    return true;
  }
  const kind = isIP(h);
  if (kind === 4) {
    const [a = 0, b = 0] = h.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (kind === 6) {
    return h === "::1" || h === "::" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80") || h.startsWith("::ffff:");
  }
  return !h.includes("."); // single-label names resolve on the LAN
}

function assertPublicHttp(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Nur http(s)-Adressen können gelesen werden.");
  if (isPrivateHost(url.hostname)) throw new Error("Diese Adresse darf ich nicht abrufen.");
}

/** Readable text of an HTML document: no scripts/styles/nav chrome, entities decoded, whitespace collapsed. */
export function htmlToText(html: string): string {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|nav|footer|header|form)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ");
  return decodeEntities(body)
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Fetches a page and returns up to 8000 characters of text. 6 s timeout, redirects re-checked, no private hosts. */
export async function fetchPage(url: string, fetchFn: FetchFn = fetch): Promise<string> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new Error("Das ist keine gültige Adresse.");
  }
  const deadline = Date.now() + PAGE_TIMEOUT_MS;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertPublicHttp(target);
    const left = Math.max(500, deadline - Date.now());
    const res = await timedFetch(
      fetchFn,
      target.toString(),
      { redirect: "manual", headers: { "user-agent": UA, "accept-language": "de-DE,de;q=0.9,en;q=0.6", accept: "text/html,text/plain" } },
      left,
    );
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error("Die Seite leitet ins Leere weiter.");
      target = new URL(loc, target);
      continue;
    }
    if (!res.ok) throw new Error(`Die Seite hat mit ${res.status} geantwortet.`);
    const type = res.headers.get("content-type") ?? "";
    if (type && !/text\/|xml|json/i.test(type)) throw new Error("Diese Seite ist kein Text (zum Beispiel ein PDF oder Bild).");
    const raw = (await res.text()).slice(0, PAGE_MAX_BYTES);
    const text = /html|xml/i.test(type) || /^\s*<(!doctype|html)/i.test(raw) ? htmlToText(raw) : raw.trim();
    if (!text) throw new Error("Auf der Seite habe ich keinen Text gefunden.");
    return text.length > PAGE_MAX_CHARS ? text.slice(0, PAGE_MAX_CHARS) : text;
  }
  throw new Error("Die Seite leitet zu oft weiter.");
}

/** The real implementation, with a replaceable fetch for tests. */
/** Brave's bot detection rejects Node's fetch (429) but accepts curl's TLS fingerprint, so production
 *  fetches of search.brave.com go through curl. Everything else uses fetch. */
export const curlFetch: FetchFn = (input) =>
  new Promise((resolve, reject) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    execFile(
      "curl",
      ["-sS", "-L", "--max-time", "8", "-A", UA, "-H", "accept-language: de-DE,de;q=0.9,en;q=0.6", "-w", "\n%{http_code}", url],
      { maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(new Error("Die Suche ist nicht erreichbar."));
        const cut = stdout.lastIndexOf("\n");
        resolve(new Response(stdout.slice(0, cut), { status: Number(stdout.slice(cut + 1)) || 502 }));
      },
    );
  });

const productionFetch: FetchFn = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  return new URL(url).hostname === "search.brave.com" ? curlFetch(input, init) : fetch(input, init);
};

/** Official Brave Search API (free tier) when BRAVE_API_KEY is set: the most reliable source. */
export async function braveApiSearch(query: string, key: string, fetchFn: FetchFn = fetch): Promise<ResearchSource[]> {
  const res = await fetchFn(
    `https://api.search.brave.com/res/v1/web/search?count=${MAX_RESULTS}&search_lang=de&q=${encodeURIComponent(query)}`,
    { headers: { accept: "application/json", "x-subscription-token": key }, signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) },
  );
  if (!res.ok) throw new Error(`Brave-API hat mit ${res.status} geantwortet.`);
  const body = (await res.json()) as { web?: { results?: { title: string; url: string; description?: string }[] } };
  return (body.web?.results ?? []).slice(0, MAX_RESULTS).map((r) => ({
    title: textOf(r.title),
    url: r.url,
    snippet: textOf(r.description ?? "").slice(0, 300),
  }));
}

/** German Wikipedia search: always reachable, the last fallback so Sümbül still has real sources. */
export async function wikiSearch(query: string, fetchFn: FetchFn = fetch): Promise<ResearchSource[]> {
  const res = await fetchFn(
    `https://de.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=5&srsearch=${encodeURIComponent(query)}`,
    { headers: { "user-agent": "Yaren/0.3 (family assistant)" }, signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) },
  );
  if (!res.ok) throw new Error(`Wikipedia hat mit ${res.status} geantwortet.`);
  const body = (await res.json()) as { query?: { search?: { title: string; snippet: string }[] } };
  return (body.query?.search ?? []).map((r) => ({
    title: `${r.title} – Wikipedia`,
    url: `https://de.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
    snippet: textOf(r.snippet).slice(0, 300),
  }));
}

/** Tavily (free tier, built for LLM agents) when TAVILY_API_KEY is set: the preferred source. */
export async function tavilySearch(query: string, key: string, fetchFn: FetchFn = fetch): Promise<ResearchSource[]> {
  const res = await fetchFn("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, max_results: MAX_RESULTS, search_depth: "basic", include_answer: false }),
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Tavily hat mit ${res.status} geantwortet.`);
  const body = (await res.json()) as { results?: { title: string; url: string; content?: string }[] };
  return (body.results ?? []).slice(0, MAX_RESULTS).map((r) => ({
    title: textOf(r.title),
    url: r.url,
    snippet: textOf(r.content ?? "").slice(0, 300),
  }));
}

/** Production search chain: Tavily (if keyed) → Brave API (if keyed) → DuckDuckGo → Brave HTML (via curl) → Wikipedia. */
async function searchChain(q: string): Promise<ResearchSource[]> {
  const tavily = process.env.TAVILY_API_KEY;
  if (tavily) {
    try {
      const r = await tavilySearch(q, tavily);
      if (r.length) return r;
    } catch {
      /* fall through */
    }
  }
  const key = process.env.BRAVE_API_KEY;
  if (key) {
    try {
      const r = await braveApiSearch(q, key);
      if (r.length) return r;
    } catch {
      /* fall through to the scrapers */
    }
  }
  let found: ResearchSource[] = [];
  try {
    found = await webSearch(q, productionFetch);
  } catch {
    /* fall through to Wikipedia */
  }
  if (found.length >= 3) return found;
  // Too few web hits: top up with Wikipedia so the answer has real sources to cite.
  const wiki = await wikiSearch(q).catch(() => [] as ResearchSource[]);
  const seen = new Set(found.map((r) => r.url));
  return [...found, ...wiki.filter((w) => !seen.has(w.url))].slice(0, MAX_RESULTS);
}

export function createSearch(fetchFn?: FetchFn): SearchApi {
  return {
    webSearch: (q) => (fetchFn ? webSearch(q, fetchFn) : searchChain(q)),
    fetchPage: (u) => fetchPage(u, fetchFn ?? fetch),
  };
}
