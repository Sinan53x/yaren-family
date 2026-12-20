import { TIME_ZONE, type Meal, type MealSlot } from "../../shared/types";
import { intlLocale } from "./i18n";

const dtfParts = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function berlinParts(d: Date) {
  const out: Record<string, string> = {};
  for (const p of dtfParts.formatToParts(d)) {
    if (p.type === "literal") continue;
    out[p.type] = p.type === "hour" && p.value === "24" ? "00" : p.value;
  }
  return out;
}

/** "11:00" in Europe/Berlin */
export function timeHM(iso: string): string {
  const p = berlinParts(new Date(iso));
  return `${p.hour}:${p.minute}`;
}

/** "2026-11-21" in Europe/Berlin */
export function dateKey(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  const p = berlinParts(d);
  return `${p.year}-${p.month}-${p.day}`;
}

/** "Samstag, 21. November" */
export function dayLabel(d: Date): string {
  return new Intl.DateTimeFormat(intlLocale(), {
    timeZone: TIME_ZONE,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(d);
}

export function todayKey(): string {
  return dateKey(new Date());
}

export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + n));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/** Days between Berlin-today and key: 0 = today, -1 = yesterday, +1 = tomorrow. */
export function dayOffsetOf(key: string): number {
  return Math.round(
    (Date.parse(`${key}T00:00:00Z`) - Date.parse(`${todayKey()}T00:00:00Z`)) / 86400000,
  );
}

/** "Heute" / "Gestern" / weekday short, relative to today in Berlin */
export function relDayLabel(key: string): string {
  const diff = dayOffsetOf(key);
  if (diff === 0) return "Heute";
  if (diff === -1) return "Gestern";
  if (diff === -2) return "Vorgestern";
  if (diff === 1) return "Morgen";
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("de-DE", { weekday: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(y!, m! - 1, d!)),
  );
}

function offsetMs(tz: string, date: Date): number {
  const p = berlinParts(date);
  const asUTC = Date.UTC(
    Number(p.year), Number(p.month) - 1, Number(p.day),
    Number(p.hour), Number(p.minute), Number(p.second),
  );
  return asUTC - Math.floor(date.getTime() / 1000) * 1000;
}

/** Build an ISO string with the Europe/Berlin offset, e.g. "2026-11-21T11:00:00+01:00". */
export function berlinISO(dateKeyStr: string, timeStr: string): string {
  const guess = Date.parse(`${dateKeyStr}T${timeStr}:00Z`);
  let off = offsetMs(TIME_ZONE, new Date(guess));
  const instant = new Date(guess - off);
  off = offsetMs(TIME_ZONE, instant); // refine once for DST edges
  const finalDate = new Date(guess - off);
  const p = berlinParts(finalDate);
  const totalMin = Math.round(off / 60000);
  const sign = totalMin < 0 ? "-" : "+";
  const abs = Math.abs(totalMin);
  const oh = String(Math.floor(abs / 60)).padStart(2, "0");
  const om = String(abs % 60).padStart(2, "0");
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00${sign}${oh}:${om}`;
}

/** ISO string with the Europe/Berlin offset for an arbitrary instant. */
export function isoFromDate(d: Date): string {
  const off = offsetMs(TIME_ZONE, d);
  const p = berlinParts(d);
  const totalMin = Math.round(off / 60000);
  const sign = totalMin < 0 ? "-" : "+";
  const abs = Math.abs(totalMin);
  const oh = String(Math.floor(abs / 60)).padStart(2, "0");
  const om = String(abs % 60).padStart(2, "0");
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${sign}${oh}:${om}`;
}

/** Meal slot derived from the local (Berlin) time of an ISO timestamp.
 *  Same boundaries as shared/nar-parse.ts and server/slot.ts:
 *  05:00–11:29 Frühstück, <14:30 Mittag, <17:30 Nachmittag, <22:00 Abend, sonst Nacht. */
export function slotOf(iso: string): MealSlot {
  const p = berlinParts(new Date(iso));
  const mins = Number(p.hour) * 60 + Number(p.minute);
  if (mins < 300 || mins >= 1320) return "nacht";
  if (mins < 690) return "fruehstueck";
  if (mins < 870) return "mittag";
  if (mins < 1050) return "nachmittag";
  return "abend";
}

export const SLOT_ORDER: MealSlot[] = ["fruehstueck", "mittag", "nachmittag", "abend", "nacht"];

/** Group header labels for the Tagesübersicht card. */
export const SLOT_GROUP: Record<MealSlot, string> = {
  fruehstueck: "Frühstück",
  mittag: "Mittag",
  nachmittag: "Nachmittag",
  abend: "Abend",
  nacht: "Nacht",
};

/** Short meal names for subtitles like "Mittagessen um 12:40 eingetragen". */
export const SLOT_NAME: Record<MealSlot, string> = {
  fruehstueck: "Frühstück",
  mittag: "Mittagessen",
  nachmittag: "Kaffee",
  abend: "Abendessen",
  nacht: "Snack",
};

export function mealsBySlot(meals: Meal[]): { slot: MealSlot; meals: Meal[] }[] {
  return SLOT_ORDER.map((slot) => ({
    slot,
    meals: meals.filter((m) => m.slot === slot),
  })).filter((g) => g.meals.length > 0);
}
