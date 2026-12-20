import type { MealItem, MealSlot, ParsedMeal, TimeSource } from "./types";

const TZ = "Europe/Berlin";

interface Wall {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

const dtf = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** Wall-clock parts of an instant in Europe/Berlin. */
function wallOf(ms: number): Wall {
  const p: Partial<Record<string, string>> = {};
  for (const part of dtf.formatToParts(new Date(ms))) p[part.type] = part.value;
  const h = Number(p.hour ?? 0);
  return {
    y: Number(p.year ?? 0),
    mo: Number(p.month ?? 1),
    d: Number(p.day ?? 1),
    h: h === 24 ? 0 : h,
    mi: Number(p.minute ?? 0),
    s: Number(p.second ?? 0),
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Europe/Berlin offset from UTC in minutes at a given instant. */
function offsetMinutesAt(ms: number): number {
  const w = wallOf(ms);
  return Math.round((Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - ms) / 60000);
}

function fmtOffset(min: number): string {
  const a = Math.abs(min);
  return `${min < 0 ? "-" : "+"}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

function isoFromWall(w: Wall, offsetMin: number): string {
  return `${w.y}-${pad(w.mo)}-${pad(w.d)}T${pad(w.h)}:${pad(w.mi)}:${pad(w.s)}${fmtOffset(offsetMin)}`;
}

export function isoFromInstant(ms: number): string {
  return isoFromWall(wallOf(ms), offsetMinutesAt(ms));
}

/** ISO string for a Berlin wall-clock time; resolves the UTC offset (DST-safe). */
export function wallToIso(y: number, mo: number, d: number, h: number, mi: number, s = 0): string {
  const base = Date.UTC(y, mo - 1, d, h, mi, s);
  let t = base;
  for (let i = 0; i < 3; i++) {
    const next = base - offsetMinutesAt(t) * 60000;
    if (next === t) break;
    t = next;
  }
  return isoFromWall({ y, mo, d, h, mi, s }, offsetMinutesAt(t));
}

function addDays(y: number, mo: number, d: number, delta: number) {
  const t = new Date(Date.UTC(y, mo - 1, d + delta));
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function slotOf(h: number, mi: number): MealSlot {
  const t = h * 60 + mi;
  if (t < 300 || t >= 1320) return "nacht";
  if (t < 690) return "fruehstueck"; // breakfast until 11:29: "2 Eier mit Brot um 11:00" is a late breakfast
  if (t < 870) return "mittag";
  if (t < 1050) return "nachmittag";
  return "abend";
}

const NUM_WORDS: Record<string, number> = {
  ein: 1, eine: 1, einer: 1, eines: 1, eins: 1, einem: 1, einen: 1,
  zwei: 2, drei: 3, vier: 4, fünf: 5, fuenf: 5, sechs: 6,
  sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12, zwoelf: 12,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  a: 1, an: 1,
};

function numOf(tok: string): number | null {
  if (/^\d+$/.test(tok)) return Number(tok);
  return NUM_WORDS[tok] ?? null;
}

function unitMs(unit: string): number | null {
  const u = unit.toLowerCase();
  if (u.startsWith("min")) return 60000;
  if (u.startsWith("sek") || u.startsWith("sec")) return 1000;
  if (u === "h" || u.startsWith("std") || u.startsWith("hr") || u.startsWith("hour")) return 3600000;
  if (u.startsWith("stunde")) return 3600000;
  return null;
}

/** Resolves "abends"/"morgens"/"nachmittags" style modifiers to a 0-23 hour. */
function modHour(h: number, mod: string): number {
  if (h < 0 || h > 23) return h;
  const m = mod.toLowerCase();
  if (m.startsWith("morgen") || m.startsWith("morning")) return h === 12 ? 0 : h;
  if (m.startsWith("nacht") || m.startsWith("night")) {
    if (h <= 5) return h;
    return h === 12 ? 0 : h < 12 ? h + 12 : h;
  }
  if (m.startsWith("mittag") || m.startsWith("nachmittag") || m.startsWith("after")) {
    return h === 12 ? 12 : h < 12 ? h + 12 : h;
  }
  return h === 12 ? 0 : h < 12 ? h + 12 : h;
}

// ---- phrase patterns (all matched against the lowercased input) ----

const RE_REL_NOW = /\b(?:gerade|eben|jetzt|now|just\s+now|right\s+now)\b/gi;
const RE_REL_VOR_HALB = /\bvor\s+(?:einer?\s+|ein\s+|eine\s+)?halben\s+stunde\b/gi;
const RE_REL_VOR = /\bvor\s+([a-zäöüß0-9]+)\s*(minuten?|stunden?|sekunden?|h|std)\b/gi;
const RE_REL_AGO = /\b([a-zäöüß0-9]+)\s*(minuten?|minutes?|mins?|stunden?|hours?|hrs?|sekunden?|seconds?|h)\s+ago\b/gi;
const RE_REL_AGO_HALF = /\bhalf\s+an?\s+hours?\s+ago\b/gi;
const RE_AMPM = /\b(?:at\s+|um\s+)?(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)\b/gi;
const RE_HALB = /\bhalb\s+([a-zäöüß0-9]+)\b/gi;
const RE_VIERTEL = /\bviertel\s+(nach|vor)\s+([a-zäöüß0-9]+)\b/gi;
const RE_UHR = /\b(?:um\s+|at\s+|gegen\s+)?([a-zäöüß0-9]+)\s*uhr\b(?:\s+(morgens|abends|nachmittags|mittags|vormittags|nachts))?/gi;
const RE_HMM = /\b(?:um\s+|at\s+|gegen\s+)?(\d{1,2})[:.](\d{2})\b(?!\.\d)/gi;
const RE_HOUR = /\b(?:um|at|gegen)\s+([a-zäöüß0-9]+)\b(?!\s*(?:uhr\b|[:.]\d|\d))/gi;
const RE_NH = /\b(\d{1,2})\s*h\b/gi;
const RE_MODHOUR = /\b(\d{1,2})\s*(abends?|morgens?|nachmittags?|mittags?|nachts|mornings?|evenings?|afternoons?|nights?)\b/gi;
const RE_DAY = /\b(day before yesterday|vorgestern|gestern|yesterday|heute|today)\b/gi;

// Slot words only fire when they read as a label, not as a food item ("2 Kaffee", "mit Kaffee").
// A leading slot preposition ("zum", "für", "for") is part of the match so it leaves `what` too.
const SLOT_PREP = "(?:zum|zur|beim|fürs?|fuers?|for)\\s+";
const SLOT_DEFS = [
  { re: new RegExp(`\\b(?:${SLOT_PREP})?(?:frühstück|fruehstueck|breakfast)\\b`, "gi"), h: 8, mi: 0 },
  { re: new RegExp(`\\b(?:${SLOT_PREP})?(?:mittagessen|mittag|mittags|lunch)\\b`, "gi"), h: 12, mi: 30 },
  // Plain "Kaffee" is a drink (often at breakfast), not a time; only "zum Kaffee"/"Kaffeezeit" mean the afternoon slot.
  { re: new RegExp(`\\b(?:${SLOT_PREP})?(?:kaffeezeit|nachmittag|afternoon)\\b|\\b(?:zum|beim)\\s+kaffee\\b`, "gi"), h: 15, mi: 30 },
  { re: new RegExp(`\\b(?:${SLOT_PREP})?(?:abendessen|abends|abend|dinner|evening|supper)\\b`, "gi"), h: 18, mi: 30 },
];

const FOOD_PREFIX = /(?:\d+|[+]|ein|eine|einen|einem|einer|eines|der|die|das|den|dem|des|my|a|an|the|some|two|three|four|five|six|seven|eight|nine|ten|elf|zwei|drei|vier|fünf|fuenf|sechs|sieben|acht|neun|zehn|mit|with)\s*$/i;

const EDGE_PUNCT = /^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu;
const LEAD_CONN = /^(?:und|and|with|mit|plus)\b[\s+,:;\-–—]*/i;
const TRAIL_CONN = /[\s,:;\-–—]*\b(?:und|and|with|mit|plus)$/i;

// Conversational wrappers only leave `what` at the edges; articles and
// prepositions inside the food description always stay.
const LEAD_WRAP = /^(?:(?:ich|wir|i|we)\s+)?(?:habe|hab(?:'?s)?|hatte|esse|esst|isst|trinke|trinkt|frühstücke|fruehstuecke|had|have|has|having|ate|eat|drank|drink)\b[\s,:;\-]*/i;
const LEAD_ADV = /^(?:nur|mal|noch|just|only)\b[\s,:;\-]*/i;
const TRAIL_VERB = /[\s,:;\-]*\b(?:gegessen|getrunken|gefrühstückt|gefruehstueckt|eaten|drunk)$/i;
const LEAD_ART = /^(?:einen|einem|einer|eines|ein|eine|der|die|das|den|dem|des|a|an|the)\b\s+/i;
const UNIT_NOUN = /^(?:stück|stueck|glas|gläser|tasse|teller|scheibe|schüssel|schuessel|becher|handvoll|portion|paar|bisschen|löffel|loeffel|cup|glass|slice|piece|bowl)\b/i;

// Leading quantity of an item: "2", "3 Scheiben", "eine Handvoll", "einer Banane".
// Number words and digits both count; indefinite articles count as 1 only when a
// unit noun follows or the name is a single word, so "Ein sehr langer Text"
// stays one name instead of qty "1".
const QTY_NUMBER = /^(?:\d+(?:[.,]\d+)?|ein|eine|einer|eines|einem|einen|zwei|drei|vier|f[üu]nf|sechs|sieben|acht|neun|zehn|elf|zw[öo]lf|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i;
const QTY_ARTICLE = /^(?:ein|eine|einer|eines|einem|einen|a|an)$/i;
const QTY_UNIT = /^(?:st[üu]ck|stueck|scheiben?|scheibchen|tassen?|gl[äa]ser|becher|teller|sch[üu]sseln?|schuesseln?|schalen?|handvoll|portion(?:en)?|paar|bissen?|tropfen|l[öo]ffel|loeffel|essl[öo]ffel|teel[öo]ffel|messl[öo]ffel|dosen?|packungen?|g|kg|mg|ml|cl|dl|l|liter|litern?|cups?|glasses|slices?|pieces?|bowls?)\b/i;

function cleanWhat(s: string): string {
  let t = s.replace(/\s+/g, " ").trim().replace(EDGE_PUNCT, "");
  let prev = "";
  while (prev !== t) {
    prev = t;
    t = t.replace(LEAD_CONN, "").replace(TRAIL_CONN, "").replace(EDGE_PUNCT, "").trim();
  }
  return t;
}

/** Strips lead verbs/adverbs, trailing participles, and (only after a lead
 *  verb, and never before a unit noun) a leading article, looping until stable. */
function stripEdgeFillers(s: string): string {
  let t = cleanWhat(s);
  let hadLeadVerb = false;
  let prev = "";
  while (prev !== t) {
    prev = t;
    const wrap = t.match(LEAD_WRAP);
    if (wrap) {
      hadLeadVerb = true;
      t = t.slice(wrap[0].length);
    }
    t = t.replace(LEAD_ADV, "").replace(TRAIL_VERB, "");
    const art = t.match(LEAD_ART);
    if (art && hadLeadVerb && !UNIT_NOUN.test(t.slice(art[0].length))) {
      t = t.slice(art[0].length);
    }
    t = cleanWhat(t);
  }
  return t;
}

function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function whatFrom(s: string): string {
  return cap(stripEdgeFillers(s));
}

/** One already-cleaned item segment → MealItem. A leading number or number word
 *  becomes a numeric qty ("zwei" → "2"); an indefinite article counts as 1 — but
 *  only when a unit follows ("eine Handvoll") or the name is a single word
 *  ("einer Banane"), so "Ein sehr langer Text" still stays one name. The unit
 *  word stays inside qty ("3 Scheiben"). Everything else keeps qty null. */
export function mealItemOf(segment: string): MealItem {
  const text = cap(cleanWhat(segment));
  const m = text.match(/^(\S+)\s+(.+)$/);
  if (!m || !QTY_NUMBER.test(m[1]!)) return { name: text, qty: null };
  const tok = m[1]!;
  const rest = m[2]!;
  const num = /^\d/.test(tok) ? tok : String(NUM_WORDS[tok.toLowerCase()] ?? "");
  const u = rest.match(/^(\S+)\s+(.+)$/);
  if (u && QTY_UNIT.test(u[1]!)) {
    return { name: cap(cleanWhat(u[2]!)), qty: `${num} ${u[1]}` };
  }
  if (QTY_ARTICLE.test(tok)) {
    if (/\s/.test(rest.trim())) return { name: text, qty: null };
    return { name: cap(cleanWhat(rest)), qty: "1" };
  }
  return { name: cap(cleanWhat(rest)), qty: num };
}

/** The rules item split: on ",", " und ", " and ", "+"; each part keeps its own qty. */
export function splitWhatItems(what: string): MealItem[] {
  return what
    .split(/\s*(?:,|\+|\band\b|\bund\b)\s*/i)
    .map(mealItemOf)
    .filter((item) => item.name !== "");
}

interface Hit {
  start: number;
  end: number;
  prio: number;
  kind: "explicit" | "relative";
  hour?: number;
  minute?: number;
  deltaMs?: number;
  ambiguous?: boolean;
}

/** Ambiguous hour ("um 7", "halb 8"): most recent past reading today; else literal. */
function resolveAmbiguous(h: number, mi: number, nowWall: Wall): { h: number; mi: number } {
  const nowMin = nowWall.h * 60 + nowWall.mi;
  const cands = [{ h, mi }];
  if (h >= 1 && h <= 11) cands.push({ h: h + 12, mi });
  const past = cands.filter((c) => c.h * 60 + c.mi <= nowMin);
  if (!past.length) return { h, mi };
  past.sort((a, b) => b.h * 60 + b.mi - (a.h * 60 + a.mi));
  return past[0]!;
}

function stripSpans(raw: string, spans: { start: number; end: number }[]): string {
  if (!spans.length) return raw;
  let s = raw;
  for (const { start, end } of [...spans].sort((a, b) => b.start - a.start)) {
    s = s.slice(0, start) + s.slice(end);
  }
  return s;
}

/**
 * Turns Mama's note into a meal entry, like her Apple Notes: "2 Eier mit Brot um 11:00".
 * Pure and deterministic, so it runs in the browser on every keystroke (feedforward chips)
 * and on the server when saving. Pi Durable can replace or refine it later behind the same signature.
 *
 * @param raw  the sentence as typed (German first, simple English too)
 * @param now  the current moment; tests pass a fixed Date
 *
 * Contract (see nar-parse.test.ts for the full table):
 *  - Times: "um 11:00", "11:00", "11.30", "11 Uhr", "um 11", "halb 12" (11:30), "viertel nach 8" (08:15),
 *    "viertel vor 9" (08:45), "7 Uhr abends" (19:00), "at 11", "11am", "7pm".
 *  - Relative: "gerade", "eben", "jetzt" → now; "vor 30 Minuten", "vor einer Stunde", "vor 2 Stunden".
 *  - Day: "heute" (default), "gestern", "vorgestern", "yesterday".
 *  - Slot words only (no time): Frühstück 08:00, Mittag/Mittagessen 12:30, Kaffee/Nachmittag 15:30,
 *    Abendessen/abends 18:30, timeSource "slot".
 *  - Nothing → now, timeSource "now".
 *  - `what` strips the time and day phrases and fillers ("hatte", "ich habe", "gegessen", "getrunken",
 *    "zum Frühstück", "had", "for breakfast") and trims punctuation; first letter is capitalised.
 *  - slot from the final local time: 05:00–11:29 fruehstueck, <14:30 mittag, <17:30 nachmittag, <22:00 abend, else (22:00–04:59) nacht.
 *  - eatenAt is formatted with the Europe/Berlin offset (e.g. "2026-11-21T11:00:00+01:00"), DST-correct.
 */
export function parseMeal(raw: string, now: Date): ParsedMeal {
  const nowMs = now.getTime();
  const low = raw.toLowerCase();
  const g = (m: RegExpExecArray, i: number) => m[i] ?? "";

  const hits: Hit[] = [];
  const spans: { start: number; end: number }[] = [];

  const scan = (
    re: RegExp,
    prio: number,
    kind: Hit["kind"],
    map: (m: RegExpExecArray) => Pick<Hit, "hour" | "minute" | "deltaMs" | "ambiguous"> | null,
  ) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(low))) {
      const v = map(m);
      if (v) {
        hits.push({ start: m.index, end: m.index + m[0].length, prio, kind, ...v });
        spans.push({ start: m.index, end: m.index + m[0].length });
      }
      if (m[0].length === 0) re.lastIndex++;
    }
  };

  // relative phrases (prio 10: they win over clock times when both appear)
  scan(RE_REL_NOW, 10, "relative", () => ({ deltaMs: 0 }));
  scan(RE_REL_VOR_HALB, 10, "relative", () => ({ deltaMs: 30 * 60000 }));
  scan(RE_REL_VOR, 10, "relative", (m) => {
    const n = numOf(g(m, 1));
    const u = unitMs(g(m, 2));
    return n === null || u === null ? null : { deltaMs: n * u };
  });
  scan(RE_REL_AGO, 10, "relative", (m) => {
    const n = numOf(g(m, 1));
    const u = unitMs(g(m, 2));
    return n === null || u === null ? null : { deltaMs: n * u };
  });
  scan(RE_REL_AGO_HALF, 10, "relative", () => ({ deltaMs: 30 * 60000 }));

  // explicit clock times; lower prio number wins when several match
  scan(RE_AMPM, 20, "explicit", (m) => {
    const h = Number(g(m, 1));
    if (h < 1 || h > 12) return null;
    const pm = g(m, 2).startsWith("p");
    return { hour: pm ? (h === 12 ? 12 : h + 12) : h === 12 ? 0 : h, minute: 0 };
  });
  scan(RE_HALB, 21, "explicit", (m) => {
    const n = numOf(g(m, 1));
    if (n === null || n < 1 || n > 12) return null;
    return { hour: n - 1, minute: 30, ambiguous: true };
  });
  scan(RE_VIERTEL, 22, "explicit", (m) => {
    const n = numOf(g(m, 2));
    if (n === null || n < 1 || n > 12) return null;
    return g(m, 1) === "nach"
      ? { hour: n, minute: 15, ambiguous: true }
      : { hour: n - 1, minute: 45, ambiguous: true };
  });
  scan(RE_UHR, 23, "explicit", (m) => {
    const n = numOf(g(m, 1));
    if (n === null || n > 23) return null;
    const mod = g(m, 2);
    if (mod) return { hour: modHour(n, mod), minute: 0 };
    return n >= 1 && n <= 12 ? { hour: n, minute: 0, ambiguous: true } : { hour: n, minute: 0 };
  });
  scan(RE_HMM, 24, "explicit", (m) => {
    const h = Number(g(m, 1));
    const mi = Number(g(m, 2));
    if (h > 23 || mi > 59) return null;
    return { hour: h, minute: mi };
  });
  scan(RE_HOUR, 25, "explicit", (m) => {
    const n = numOf(g(m, 1));
    if (n === null || n > 23) return null;
    return { hour: n, minute: 0, ambiguous: true };
  });
  scan(RE_NH, 25, "explicit", (m) => {
    const h = Number(g(m, 1));
    if (h > 23) return null;
    return { hour: h, minute: 0, ambiguous: true };
  });
  scan(RE_MODHOUR, 26, "explicit", (m) => {
    const h = Number(g(m, 1));
    if (h > 23) return null;
    return { hour: modHour(h, g(m, 2)), minute: 0 };
  });

  // day words
  let dayOffset = 0;
  RE_DAY.lastIndex = 0;
  let dm: RegExpExecArray | null;
  let firstDay = true;
  while ((dm = RE_DAY.exec(low))) {
    spans.push({ start: dm.index, end: dm.index + dm[0].length });
    if (firstDay) {
      const w = (dm[1] ?? "").toLowerCase();
      dayOffset = w.includes("before") || w.includes("vorgestern") ? -2 : w.includes("gestern") || w.includes("yesterday") ? -1 : 0;
      firstDay = false;
    }
    if (dm[0].length === 0) RE_DAY.lastIndex++;
  }

  hits.sort((a, b) => a.prio - b.prio || a.start - b.start);
  const best = hits[0];

  const nowWall = wallOf(nowMs);
  let eatenAt: string;
  let timeSource: TimeSource;
  let finalH = nowWall.h;
  let finalMi = nowWall.mi;
  let slotSpan: { start: number; end: number } | null = null;

  if (best?.kind === "relative") {
    timeSource = "relative";
    const ms = nowMs - (best.deltaMs ?? 0);
    const w = wallOf(ms);
    if (dayOffset !== 0) {
      const dt = addDays(w.y, w.mo, w.d, dayOffset);
      eatenAt = wallToIso(dt.y, dt.mo, dt.d, w.h, w.mi, w.s);
    } else {
      eatenAt = isoFromInstant(ms);
    }
    finalH = w.h;
    finalMi = w.mi;
  } else if (best?.kind === "explicit") {
    timeSource = "explicit";
    const dt = addDays(nowWall.y, nowWall.mo, nowWall.d, dayOffset);
    let h = best.hour ?? 0;
    let mi = best.minute ?? 0;
    if (best.ambiguous) {
      const r = resolveAmbiguous(h, mi, nowWall);
      h = r.h;
      mi = r.mi;
    }
    eatenAt = wallToIso(dt.y, dt.mo, dt.d, h, mi, 0);
    finalH = h;
    finalMi = mi;
  } else {
    const slot = findSlot(low);
    if (slot) {
      timeSource = "slot";
      const dt = addDays(nowWall.y, nowWall.mo, nowWall.d, dayOffset);
      eatenAt = wallToIso(dt.y, dt.mo, dt.d, slot.h, slot.mi, 0);
      finalH = slot.h;
      finalMi = slot.mi;
      slotSpan = slot.span;
    } else {
      timeSource = "now";
      if (dayOffset !== 0) {
        const dt = addDays(nowWall.y, nowWall.mo, nowWall.d, dayOffset);
        eatenAt = wallToIso(dt.y, dt.mo, dt.d, nowWall.h, nowWall.mi, nowWall.s);
      } else {
        eatenAt = isoFromInstant(nowMs);
      }
    }
  }

  // merge + remove spans; slot word only stripped when it supplied the time
  const base = mergeSpans(spans);
  const all = slotSpan ? mergeSpans([...base, slotSpan]) : base;
  const what = whatFrom(stripSpans(raw, all)) || whatFrom(stripSpans(raw, base));
  const items = what ? splitWhatItems(what) : [];

  return {
    what,
    items,
    source: "rules",
    kcal: null,
    eatenAt,
    timeSource,
    day: dayOffset === -2 ? "vorgestern" : dayOffset === -1 ? "gestern" : "heute",
    slot: slotOf(finalH, finalMi),
  };
}

function findSlot(low: string): { h: number; mi: number; span: { start: number; end: number } } | null {
  for (const def of SLOT_DEFS) {
    def.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = def.re.exec(low))) {
      if (!FOOD_PREFIX.test(low.slice(0, m.index))) {
        return { h: def.h, mi: def.mi, span: { start: m.index, end: m.index + m[0].length } };
      }
      if (m[0].length === 0) def.re.lastIndex++;
    }
  }
  return null;
}

function mergeSpans(spans: { start: number; end: number }[]) {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: { start: number; end: number }[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}
