import { TIME_ZONE, type MealSlot } from "../shared/types";

const timeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const dateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Local Europe/Berlin date (YYYY-MM-DD) of an ISO timestamp. */
export function berlinDate(iso: string): string {
  return dateFmt.format(new Date(iso));
}

/** Meal slot from the final local time, same rule as shared/nar-parse.ts. */
export function slotFor(iso: string): MealSlot {
  const parts = timeFmt.formatToParts(new Date(iso));
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const mins = hour * 60 + minute;
  if (mins < 5 * 60) return "nacht";
  if (mins < 11 * 60 + 30) return "fruehstueck";
  if (mins < 14 * 60 + 30) return "mittag";
  if (mins < 17 * 60 + 30) return "nachmittag";
  if (mins < 22 * 60) return "abend";
  return "nacht";
}
