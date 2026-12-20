import { berlinISO, dateKey, dayOffsetOf, timeHM, addDays, todayKey } from "../format";
import { intlLocale, tr } from "../i18n";

/** "heute, 18:30" · "gestern, 10:15" · "Fr., 20. Nov." (relative to today in Berlin). */
export function whenLabel(iso: string): string {
  const key = dateKey(iso);
  const off = dayOffsetOf(key);
  const t = timeHM(iso);
  if (off === 0) return `${tr({ de: "heute", en: "today", tr: "bugün" })}, ${t}`;
  if (off === -1) return `${tr({ de: "gestern", en: "yesterday", tr: "dün" })}, ${t}`;
  if (off === 1) return `${tr({ de: "morgen", en: "tomorrow", tr: "yarın" })}, ${t}`;
  const [y, m, d] = key.split("-").map(Number);
  const day = new Intl.DateTimeFormat(intlLocale(), {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y!, m! - 1, d!)));
  return `${day}, ${t}`;
}

/** "Sonntag" for a YYYY-MM-DD key. */
export function weekdayLong(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat(intlLocale(), { weekday: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(y!, m! - 1, d!)),
  );
}

/** Day of month without leading zero for a YYYY-MM-DD key. */
export function dayOfMonth(key: string): string {
  return String(Number(key.slice(8, 10)));
}

/** "dge.de" from a result URL; falls back to the raw string. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Only http(s) links are ever rendered as <a href>; search results are untrusted. */
export function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

const REL: Record<string, number> = {
  heute: 0,
  today: 0,
  "bugün": 0,
  gestern: -1,
  yesterday: -1,
  "dün": -1,
  vorgestern: -2,
  morgen: 1,
  tomorrow: 1,
  "yarın": 1,
  "übermorgen": 2,
};

/** RemindersCard.changed[].from is a display string ("gestern, 18:00"), not an instant.
 *  Resolve the forms the server writes back to an ISO due time; null when it can't be read. */
export function dueFromLabel(label: string): string | null {
  const s = label.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s;
  const m = s.toLowerCase().match(/^([a-zäöüß]+)\W+(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const off = REL[m[1]!];
  if (off === undefined) return null;
  return berlinISO(addDays(todayKey(), off), `${m[2]!.padStart(2, "0")}:${m[3]}`);
}

/** "3 Schritte" / "1 Schritt". */
export function stepsLabel(n: number): string {
  return n === 1
    ? tr({ de: "1 Schritt", en: "1 step", tr: "1 adım" })
    : tr({ de: `${n} Schritte`, en: `${n} steps`, tr: `${n} adım` });
}

/** "6 s" for pills, "6,2 s" for the inspector. */
export function secs(ms: number, decimals = false): string {
  const s = Math.max(0, ms) / 1000;
  if (!decimals) return `${Math.round(s)} s`;
  return `${s.toLocaleString(intlLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
}
